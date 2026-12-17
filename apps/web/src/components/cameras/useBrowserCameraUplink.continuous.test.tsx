// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  BrowserCameraContinuousStreamError,
  BrowserCameraUplinkError,
  openBrowserCameraContinuousStream,
  type BrowserCameraContinuousStreamSession,
  type BrowserCameraContinuousWebSocketLike,
  type BrowserCameraUplinkClient,
} from '@smartsite/api-client';
import {
  BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS,
  decodeContinuousBrowserFrame,
} from '@smartsite/contracts/browser-camera-uplink';
import { useBrowserCameraUplink } from './useBrowserCameraUplink';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const LEASE_ID = '33333333-3333-4333-8333-333333333333';
const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

function installFakeWebcam() {
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'cam-1' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'cam-1', label: 'Cam 1' }]),
    },
  });
  return { stream, track };
}

function makeLeaseStart() {
  return {
    schemaVersion: '1.0.0' as const,
    leaseId: LEASE_ID,
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    state: 'ACTIVE' as const,
    leaseExpiresAt: '2026-12-01T12:00:15.000Z',
    maxFrameBytes: 130_000,
    maxWidth: 640,
    maxHeight: 480,
    recommendedIntervalMs: 667,
  };
}

describe('useBrowserCameraUplink continuous WSS transport', () => {
  beforeEach(() => {
    installFakeWebcam();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalMediaDevices)
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  it('streams frames at ~15 FPS over continuous WSS with zero HTTP uploadFrame calls and closes WS on stop', async () => {
    const sentSeqs: number[] = [];
    let closed = false;
    const closeSpy = vi.fn(() => {
      closed = true;
    });
    const session: BrowserCameraContinuousStreamSession = {
      ready: {
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 67,
      },
      get closed() {
        return closed;
      },
      closeError: null,
      sendFrame: vi.fn(async (frame) => {
        sentSeqs.push(frame.sequence);
        return {
          type: 'ack' as const,
          v: 1 as const,
          sequence: frame.sequence,
          receivedAt: '2026-12-01T10:00:00.067Z',
          recommendedIntervalMs: 67,
        };
      }),
      close: closeSpy,
    };

    const client: BrowserCameraUplinkClient = {
      status: vi.fn(),
      start: vi.fn().mockResolvedValue(makeLeaseStart()),
      uploadFrame: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
      openContinuousStream: vi.fn().mockResolvedValue(session),
    };
    const frameEncoder = vi.fn().mockResolvedValue({
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });
    const onRevoked = vi.fn();

    const { result } = renderHook(() =>
      useBrowserCameraUplink({
        apiUrl: 'https://api.smartsite.test',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        supported: true,
        canWrite: true,
        cameraInactive: false,
        onRevoked,
        client,
        frameEncoder,
      }),
    );

    const videoEl = document.createElement('video');
    result.current.videoRef.current = videoEl;

    await act(async () => {
      await result.current.start();
    });

    await waitFor(() => expect(sentSeqs.length).toBeGreaterThanOrEqual(2));
    expect(result.current.transportMode).toBe('wss');
    expect(result.current.intervalMs).toBe(67);
    expect(sentSeqs[0]).toBe(1);
    expect(sentSeqs[1]).toBe(2);
    expect(client.uploadFrame).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.stop('USER_STOPPED');
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(client.stop).toHaveBeenCalledTimes(1);
    expect(onRevoked).not.toHaveBeenCalled();
  });

  it('falls back seamlessly to HTTP POST /frames when WSS is unavailable and preserves monotonic sequence on mid-stream failover', async () => {
    const stamps: string[] = [];
    let closed = false;
    let calls = 0;
    const session: BrowserCameraContinuousStreamSession = {
      ready: {
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 67,
      },
      get closed() {
        return closed;
      },
      closeError: null,
      sendFrame: vi.fn(async (frame) => {
        stamps.push(frame.capturedAt);
        calls += 1;
        if (calls === 1) {
          return {
            type: 'ack' as const,
            v: 1 as const,
            sequence: frame.sequence,
            receivedAt: '2026-12-01T10:00:00.067Z',
            recommendedIntervalMs: 67,
          };
        }
        closed = true;
        throw new BrowserCameraContinuousStreamError(
          'CONTINUOUS_INGEST_UNAVAILABLE',
          'worker lost',
        );
      }),
      close: vi.fn(() => {
        closed = true;
      }),
    };

    const httpSeqs: number[] = [];
    const client: BrowserCameraUplinkClient = {
      status: vi.fn(),
      start: vi.fn().mockResolvedValue(makeLeaseStart()),
      uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => {
        stamps.push(frame.capturedAt);
        httpSeqs.push(frame.sequence);
        return {
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: '2026-12-01T10:00:00.500Z',
          leaseExpiresAt: '2026-12-01T10:00:10.500Z',
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        };
      }),
      stop: vi.fn().mockResolvedValue(undefined),
      openContinuousStream: vi.fn().mockResolvedValue(session),
    };
    const frameEncoder = vi.fn().mockResolvedValue({
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });

    const { result, unmount } = renderHook(() =>
      useBrowserCameraUplink({
        apiUrl: 'https://api.smartsite.test',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        supported: true,
        canWrite: true,
        cameraInactive: false,
        onRevoked: vi.fn(),
        client,
        frameEncoder,
      }),
    );

    result.current.videoRef.current = document.createElement('video');
    await act(async () => {
      await result.current.start();
    });

    await waitFor(() => expect(httpSeqs.length).toBeGreaterThanOrEqual(1));
    expect(result.current.transportMode).toBe('http-fallback');
    // Seq 1 succeeded on WSS, seq 2 failed on WSS, HTTP fallback continues strictly monotonically (seq >= 3)
    expect(httpSeqs[0]).toBeGreaterThanOrEqual(3);
    const serverStart = Date.parse('2026-12-01T12:00:00.000Z');
    expect(stamps.length).toBeGreaterThanOrEqual(3);
    for (const stamp of stamps) {
      expect(Date.parse(stamp)).toBeGreaterThanOrEqual(serverStart);
      expect(Date.parse(stamp)).toBeLessThan(serverStart + 15_000);
    }
    unmount();
  });

  it('expires monitor fallback while HTTP is stuck and recovers on the same capture', async () => {
    vi.useFakeTimers();
    try {
      const { track } = installFakeWebcam();
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        stop: vi.fn().mockResolvedValue(undefined),
        uploadFrame: vi.fn(async (_api, _token, _site, _camera, frame) => {
          if (frame.sequence > 1) await blocked;
          return {
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: '2026-12-01T10:00:00.500Z',
            leaseExpiresAt: '2026-12-01T10:00:10.500Z',
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          };
        }),
      };
      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder: async () => ({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG }),
        }),
      );
      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(result.current.framesUploaded).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10001);
      });
      expect(result.current.uplinkStalled).toBe(true);
      expect(track.stop).not.toHaveBeenCalled();
      await act(async () => {
        release();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(result.current.framesUploaded).toBeGreaterThan(1);
      expect(result.current.uplinkStalled).toBe(false);
      expect(client.start).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])(
    'retries continuous WSS after FRAME_STALE on the same lease unless stopped (%s)',
    async (stopBeforeRetry) => {
      vi.useFakeTimers({ now: Date.parse('2026-12-08T05:00:00.000Z') });
      try {
        const { track } = installFakeWebcam();
        const sent: Array<{ sequence: number; capturedAt: string }> = [];
        const fallback: number[] = [];
        let firstClosed = false;
        let secondClosed = false;
        const ready = {
          type: 'ready' as const,
          v: 1 as const,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        };
        const first: BrowserCameraContinuousStreamSession = {
          ready,
          get closed() {
            return firstClosed;
          },
          closeError: null,
          sendFrame: vi.fn(async (frame) => {
            sent.push({ sequence: frame.sequence, capturedAt: frame.capturedAt });
            throw new BrowserCameraContinuousStreamError('FRAME_STALE', 'Delayed image rejected');
          }),
          close: vi.fn(() => {
            firstClosed = true;
          }),
        };
        const second: BrowserCameraContinuousStreamSession = {
          ready,
          get closed() {
            return secondClosed;
          },
          closeError: null,
          sendFrame: vi.fn(async (frame) => {
            sent.push({ sequence: frame.sequence, capturedAt: frame.capturedAt });
            return {
              type: 'ack' as const,
              v: 1 as const,
              sequence: frame.sequence,
              receivedAt: new Date().toISOString(),
              recommendedIntervalMs: 67,
            };
          }),
          close: vi.fn(() => {
            secondClosed = true;
          }),
        };
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          stop: vi.fn().mockResolvedValue(undefined),
          uploadFrame: vi.fn(async (_api, _token, _site, _camera, frame) => {
            fallback.push(frame.sequence);
            return {
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date().toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
              recommendedIntervalMs: 667,
            };
          }),
          openContinuousStream: vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second),
        };
        const onRevoked = vi.fn();
        const { result, unmount } = renderHook(() =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: 'tok',
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            client,
            frameEncoder: async () => ({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG }),
          }),
        );
        result.current.videoRef.current = document.createElement('video');
        await act(async () => {
          await result.current.start();
          await vi.advanceTimersByTimeAsync(100);
        });
        expect(result.current.transportMode).toBe('http-fallback');
        expect(fallback.length).toBeGreaterThan(0);
        if (stopBeforeRetry)
          await act(async () => {
            await result.current.stop();
          });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_100);
        });
        expect(client.openContinuousStream).toHaveBeenCalledTimes(stopBeforeRetry ? 1 : 2);
        expect(client.start).toHaveBeenCalledTimes(1);
        expect(onRevoked).not.toHaveBeenCalled();
        if (!stopBeforeRetry) {
          expect(result.current.transportMode).toBe('wss');
          expect(client.openContinuousStream).toHaveBeenLastCalledWith(
            'https://api.smartsite.test',
            'tok',
            SITE_ID,
            CAMERA_ID,
            LEASE_ID,
            expect.any(AbortSignal),
            expect.any(Function),
          );
          expect(sent[1]!.sequence).toBeGreaterThan(Math.max(...fallback));
          expect(Date.parse(sent[1]!.capturedAt)).toBeGreaterThan(Date.parse(sent[0]!.capturedAt));
          expect(track.stop).not.toHaveBeenCalled();
          await act(async () => {
            await result.current.stop();
          });
        }
        const opensAfterStop = vi.mocked(client.openContinuousStream!).mock.calls.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(35_000);
        });
        expect(client.openContinuousStream).toHaveBeenCalledTimes(opensAfterStop);
        unmount();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { stopDuringRefresh: false, rejectFreshFrame: false },
    { stopDuringRefresh: true, rejectFreshFrame: false },
    { stopDuringRefresh: false, rejectFreshFrame: true },
  ])(
    'captures fresh pixels after a slow HTTP token refresh with bounded authorization ($stopDuringRefresh, $rejectFreshFrame)',
    async ({ stopDuringRefresh, rejectFreshFrame }) => {
      vi.useFakeTimers({ now: Date.parse('2026-12-08T06:00:00.000Z') });
      try {
        installFakeWebcam();
        const uploads: Array<{ sequence: number; capturedAt: string; jpegBytes: Uint8Array }> = [];
        const frameEncoder = vi.fn(async () => ({
          width: 320,
          height: 240,
          jpegBytes: SAMPLE_JPEG.slice(),
        }));
        const refreshAccessToken = vi.fn(async () => {
          await new Promise((resolve) => setTimeout(resolve, 2100));
          return 'tok-new';
        });
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          stop: vi.fn().mockResolvedValue(undefined),
          uploadFrame: vi.fn(async (_api, token, _site, _camera, frame) => {
            uploads.push(frame);
            if (uploads.length === 1) throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
            expect(token).toBe('tok-new');
            if (rejectFreshFrame) throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
            return {
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date().toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
            };
          }),
        };
        const { result, unmount } = renderHook(() =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: 'tok-old',
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked: vi.fn(),
            client,
            frameEncoder,
            refreshAccessToken,
          }),
        );
        result.current.videoRef.current = document.createElement('video');
        await act(async () => {
          await result.current.start();
          await vi.advanceTimersByTimeAsync(100);
        });
        expect(uploads).toHaveLength(1);
        expect(refreshAccessToken).toHaveBeenCalledTimes(1);
        if (stopDuringRefresh) {
          await act(async () => {
            await result.current.stop();
          });
        }
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2100);
        });
        if (stopDuringRefresh) {
          expect(uploads).toHaveLength(1);
        } else {
          expect(uploads.length).toBeGreaterThanOrEqual(2);
          expect(uploads[1]!.sequence).toBeGreaterThan(uploads[0]!.sequence);
          expect(
            Date.parse(uploads[1]!.capturedAt) - Date.parse(uploads[0]!.capturedAt),
          ).toBeGreaterThanOrEqual(2100);
          expect(uploads[1]!.jpegBytes).not.toBe(uploads[0]!.jpegBytes);
          expect(frameEncoder.mock.calls.length).toBeGreaterThanOrEqual(2);
          if (rejectFreshFrame) {
            expect(result.current.phase).toBe('revoked');
            await act(async () => {
              await vi.advanceTimersByTimeAsync(5_000);
            });
            expect(uploads).toHaveLength(2);
            expect(refreshAccessToken).toHaveBeenCalledTimes(1);
          } else {
            await act(async () => {
              await result.current.stop();
            });
          }
        }
        unmount();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('fails closed immediately on WSS REVOKED without falling back to HTTP POST', async () => {
    const client: BrowserCameraUplinkClient = {
      status: vi.fn(),
      start: vi.fn().mockResolvedValue(makeLeaseStart()),
      uploadFrame: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
      openContinuousStream: vi
        .fn()
        .mockRejectedValue(new BrowserCameraContinuousStreamError('REVOKED', 'session revoked')),
    };
    const onRevoked = vi.fn();

    const { result } = renderHook(() =>
      useBrowserCameraUplink({
        apiUrl: 'https://api.smartsite.test',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        supported: true,
        canWrite: true,
        cameraInactive: false,
        onRevoked,
        client,
        frameEncoder: vi.fn().mockResolvedValue({
          width: 320,
          height: 240,
          jpegBytes: SAMPLE_JPEG,
        }),
      }),
    );

    result.current.videoRef.current = document.createElement('video');
    await act(async () => {
      await result.current.start();
    });

    expect(result.current.phase).toBe('revoked');
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(client.uploadFrame).not.toHaveBeenCalled();
  });

  it('reacts immediately to inter-frame WSS REVOKED without becoming a zombie stream or falling back to HTTP', async () => {
    let closed = false;
    let closeError: BrowserCameraContinuousStreamError | null = null;
    let remoteOnClose: ((err: BrowserCameraContinuousStreamError) => void) | undefined;
    const session: BrowserCameraContinuousStreamSession = {
      ready: {
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 500, // Long inter-frame sleep so revocation arrives while idle
      },
      get closed() {
        return closed;
      },
      get closeError() {
        return closeError;
      },
      sendFrame: vi.fn(async (frame) => ({
        type: 'ack' as const,
        v: 1 as const,
        sequence: frame.sequence,
        receivedAt: '2026-12-01T10:00:00.067Z',
        recommendedIntervalMs: 500,
      })),
      close: vi.fn(() => {
        closed = true;
      }),
    };

    const client: BrowserCameraUplinkClient = {
      status: vi.fn(),
      start: vi.fn().mockResolvedValue(makeLeaseStart()),
      uploadFrame: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
      openContinuousStream: vi.fn(async (_api, _tok, _site, _cam, _lease, _signal, onClose) => {
        remoteOnClose = onClose;
        return session;
      }),
    };
    const onRevoked = vi.fn();

    const { result } = renderHook(() =>
      useBrowserCameraUplink({
        apiUrl: 'https://api.smartsite.test',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        supported: true,
        canWrite: true,
        cameraInactive: false,
        onRevoked,
        client,
        frameEncoder: vi.fn().mockResolvedValue({
          width: 320,
          height: 240,
          jpegBytes: SAMPLE_JPEG,
        }),
      }),
    );

    result.current.videoRef.current = document.createElement('video');
    await act(async () => {
      await result.current.start();
    });

    await waitFor(() => expect(session.sendFrame).toHaveBeenCalledTimes(1));
    expect(result.current.transportMode).toBe('wss');

    // Simulate inter-frame server REVOKED while sleeping between frames (pendingAck === null)
    act(() => {
      closed = true;
      closeError = new BrowserCameraContinuousStreamError('REVOKED', 'revoked mid-sleep');
      remoteOnClose?.(closeError);
    });

    await waitFor(() => expect(result.current.phase).toBe('revoked'));
    expect(result.current.transportMode).toBe('idle');
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(client.uploadFrame).not.toHaveBeenCalled();
  });

  it('sustains >= 25 fps on 30 fps input under mocked 80ms WAN RTT with bounded pipelining, latest-only drops, and clean mid-flight REVOKED teardown', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-02T10:00:00.000Z') });
    try {
      const { track } = installFakeWebcam();

      class DelayedRttFakeWebSocket implements BrowserCameraContinuousWebSocketLike {
        readyState = 0;
        binaryType = 'arraybuffer';
        closeCalls = 0;
        readonly receivedSeqs: number[] = [];
        readonly capturedAtMs: number[] = [];
        maxObservedInFlight = 0;
        inFlightNow = 0;
        rttMs = 80;
        revokeOnSeq: number | null = null;
        private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
        private readonly timers = new Set<ReturnType<typeof setTimeout>>();

        constructor(readonly url: string) {
          this.schedule(0, () => {
            if (this.readyState === 3) return;
            this.readyState = 1;
            this.emit('open');
          });
        }

        private schedule(delayMs: number, fn: () => void) {
          const id = setTimeout(() => {
            this.timers.delete(id);
            fn();
          }, delayMs);
          this.timers.add(id);
        }

        addEventListener(type: string, listener: (event: unknown) => void): void {
          const set = this.listeners.get(type) ?? new Set();
          set.add(listener);
          this.listeners.set(type, set);
        }

        removeEventListener(type: string, listener: (event: unknown) => void): void {
          this.listeners.get(type)?.delete(listener);
        }

        send(data: string | Uint8Array): void {
          if (this.readyState !== 1) return;
          if (typeof data === 'string') {
            const parsed = JSON.parse(data) as { type?: string };
            if (parsed.type === 'auth') {
              this.schedule(1, () => {
                if (this.readyState !== 1) return;
                const readyPayload: Record<string, unknown> = {
                  type: 'ready',
                  v: 1,
                  leaseId: LEASE_ID,
                  maxFrameBytes: 130_000,
                  targetIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
                };
                if (BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS <= 34) {
                  readyPayload.maxInFlight = 3;
                }
                this.emit('message', { data: JSON.stringify(readyPayload) });
              });
            }
            return;
          }

          const decoded = decodeContinuousBrowserFrame(data);
          this.inFlightNow += 1;
          if (this.inFlightNow > this.maxObservedInFlight) {
            this.maxObservedInFlight = this.inFlightNow;
          }
          const halfRtt = Math.floor(this.rttMs / 2);
          this.schedule(halfRtt, () => {
            if (this.readyState !== 1) return;
            if (this.revokeOnSeq !== null && decoded.header.sequence >= this.revokeOnSeq) {
              this.schedule(halfRtt, () => {
                if (this.readyState !== 1) return;
                this.emit('message', {
                  data: JSON.stringify({
                    type: 'error',
                    v: 1,
                    code: 'REVOKED',
                    message: 'session revoked mid-pipeline',
                  }),
                });
                this.close();
              });
              return;
            }
            this.receivedSeqs.push(decoded.header.sequence);
            this.capturedAtMs.push(Date.parse(decoded.header.capturedAt));
            this.schedule(this.rttMs - halfRtt, () => {
              this.inFlightNow = Math.max(0, this.inFlightNow - 1);
              if (this.readyState !== 1) return;
              this.emit('message', {
                data: JSON.stringify({
                  type: 'ack',
                  v: 1,
                  sequence: decoded.header.sequence,
                  receivedAt: new Date(Date.now()).toISOString(),
                  recommendedIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
                }),
              });
            });
          });
        }

        close(): void {
          this.closeCalls += 1;
          this.readyState = 3;
          for (const id of this.timers) clearTimeout(id);
          this.timers.clear();
        }

        private emit(type: string, event: unknown = {}): void {
          for (const listener of [...(this.listeners.get(type) ?? [])]) {
            listener(event);
          }
        }
      }

      let fakeSocket: DelayedRttFakeWebSocket | null = null;
      const onRevoked = vi.fn();
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn((apiUrl, token, siteId, cameraId, leaseId, signal, onClose) =>
          openBrowserCameraContinuousStream({
            apiUrl,
            token,
            siteId,
            cameraId,
            leaseId,
            signal,
            onClose,
            webSocketFactory: (url) => {
              fakeSocket = new DelayedRttFakeWebSocket(url);
              return fakeSocket;
            },
          }),
        ),
      };
      const frameEncoder = vi.fn().mockResolvedValue({
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });

      const { result } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked,
          client,
          frameEncoder,
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        const startPromise = result.current.start();
        await vi.advanceTimersByTimeAsync(10);
        await startPromise;
      });

      expect(result.current.transportMode).toBe('wss');
      // Warm up 100ms, then measure steady-state ACKed FPS over 1,000ms at mocked 80ms WAN RTT
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const uploadedAtWindowStart = result.current.framesUploaded;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      const steadyAckedPerSec = result.current.framesUploaded - uploadedAtWindowStart;
      // Record measured steady-state FPS under mocked 80ms WAN RTT for evidence logs
      console.info(
        `[task04-web-rtt80] measured_fps=${steadyAckedPerSec} maxObservedInFlight=${fakeSocket!.maxObservedInFlight} totalFrames=${fakeSocket!.receivedSeqs.length}`,
      );

      expect(steadyAckedPerSec).toBeGreaterThanOrEqual(25);
      expect(fakeSocket!.maxObservedInFlight).toBeLessThanOrEqual(3);
      expect(fakeSocket!.maxObservedInFlight).toBeGreaterThanOrEqual(2);
      // Verify strict monotonic sequence and non-decreasing capturedAt timestamps
      for (let i = 1; i < fakeSocket!.receivedSeqs.length; i += 1) {
        expect(fakeSocket!.receivedSeqs[i]!).toBeGreaterThan(fakeSocket!.receivedSeqs[i - 1]!);
        expect(fakeSocket!.capturedAtMs[i]!).toBeGreaterThanOrEqual(
          fakeSocket!.capturedAtMs[i - 1]!,
        );
      }

      // Spike RTT to 160ms so 3-in-flight saturates -> must drop stale ticks (latest-only), never >3 in-flight
      fakeSocket!.rttMs = 160;
      const droppedBeforeSpike = result.current.framesDropped;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(fakeSocket!.maxObservedInFlight).toBeLessThanOrEqual(3);
      expect(result.current.framesDropped).toBeGreaterThan(droppedBeforeSpike);

      // Trigger mid-flight REVOKED while frames are in flight -> immediate fail-closed, 1x onRevoked, 0 HTTP fallback
      fakeSocket!.rttMs = 80;
      const nextSeq = fakeSocket!.receivedSeqs[fakeSocket!.receivedSeqs.length - 1]! + 1;
      fakeSocket!.revokeOnSeq = nextSeq;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });

      expect(result.current.phase).toBe('revoked');
      expect(result.current.transportMode).toBe('idle');
      expect(onRevoked).toHaveBeenCalledTimes(1);
      expect(track.stop).toHaveBeenCalled();
      expect(client.uploadFrame).not.toHaveBeenCalled();
      const seqsAfterRevoke = fakeSocket!.receivedSeqs.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(fakeSocket!.receivedSeqs.length).toBe(seqsAfterRevoke);
    } finally {
      vi.useRealTimers();
    }
  });

  it('paces continuous WSS dispatches uniformly without ~700ms bursts/silence under mocked 800ms RTT', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-08T06:00:00.000Z') });
    try {
      installFakeWebcam();
      const dispatches: Array<{ atMs: number; seq: number; capturedAtMs: number }> = [];
      let inFlightNow = 0;
      let maxObservedInFlight = 0;
      let closed = false;
      const timers = new Set<ReturnType<typeof setTimeout>>();

      const session: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
          maxInFlight: 3,
        },
        get closed() {
          return closed;
        },
        closeError: null,
        sendFrame: vi.fn(
          (frame) =>
            new Promise<{
              type: 'ack';
              v: 1;
              sequence: number;
              receivedAt: string;
              recommendedIntervalMs: number;
            }>((resolve) => {
              inFlightNow += 1;
              maxObservedInFlight = Math.max(maxObservedInFlight, inFlightNow);
              dispatches.push({
                atMs: performance.now(),
                seq: frame.sequence,
                capturedAtMs: Date.parse(frame.capturedAt),
              });
              const timerId = setTimeout(() => {
                timers.delete(timerId);
                inFlightNow = Math.max(0, inFlightNow - 1);
                resolve({
                  type: 'ack' as const,
                  v: 1 as const,
                  sequence: frame.sequence,
                  receivedAt: new Date(Date.now()).toISOString(),
                  recommendedIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
                });
              }, 800);
              timers.add(timerId);
            }),
        ),
        close: vi.fn(() => {
          closed = true;
          for (const id of timers) clearTimeout(id);
          timers.clear();
        }),
      };

      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn().mockResolvedValue(session),
      };
      const frameEncoder = vi.fn().mockResolvedValue({
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });

      const { result } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder,
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
      });
      expect(result.current.transportMode).toBe('wss');

      const sessionStartMs = performance.now();
      const warmupMs = 2_000;
      const steadyWindowMs = 4_000;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(warmupMs + steadyWindowMs);
      });

      const postWarmup = dispatches.filter((d) => d.atMs - sessionStartMs >= warmupMs);
      const gapsMs = postWarmup
        .slice(1)
        .map((d, idx) => Math.round(d.atMs - postWarmup[idx]!.atMs));
      const minGapMs = Math.min(...gapsMs);
      const maxGapMs = Math.max(...gapsMs);
      console.info(
        `[rtt800-cadence] total=${dispatches.length} postWarmup=${postWarmup.length} minGapMs=${minGapMs} maxGapMs=${maxGapMs} maxInFlight=${maxObservedInFlight}`,
      );

      expect(maxObservedInFlight).toBeLessThanOrEqual(3);
      // Do not exceed window3 / RTT budget over the 4s steady measurement window (+1 boundary frame)
      expect(postWarmup.length).toBeLessThanOrEqual(Math.ceil((steadyWindowMs / 800) * 3) + 1);
      expect(postWarmup.length).toBeGreaterThanOrEqual(12);
      // Uniform steady-state cadence around 800/3 ~= 267ms: no ~33ms bursts and no ~700ms silence gaps
      expect(minGapMs).toBeGreaterThanOrEqual(200);
      expect(maxGapMs).toBeLessThanOrEqual(350);

      for (let i = 1; i < dispatches.length; i += 1) {
        expect(dispatches[i]!.seq).toBe(dispatches[i - 1]!.seq + 1);
        expect(dispatches[i]!.capturedAtMs).toBeGreaterThanOrEqual(dispatches[i - 1]!.capturedAtMs);
      }

      await act(async () => {
        await result.current.stop('USER_STOPPED');
      });
      const countAtStop = dispatches.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(dispatches.length).toBe(countAtStop);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tears down cleanly with zero leaked sends or timers on unmount while 3 frames are in flight', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-02T10:05:00.000Z') });
    try {
      const { track } = installFakeWebcam();
      const sentSeqs: number[] = [];
      let closeCalls = 0;
      const pendingRejects: Array<(err: Error) => void> = [];
      let closed = false;

      const session: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 33,
          maxInFlight: 3,
        },
        get closed() {
          return closed;
        },
        closeError: null,
        sendFrame: vi.fn((frame, signal) => {
          sentSeqs.push(frame.sequence);
          return new Promise<
            Awaited<ReturnType<BrowserCameraContinuousStreamSession['sendFrame']>>
          >((_resolve, reject) => {
            pendingRejects.push(reject);
            signal?.addEventListener(
              'abort',
              () => reject(new BrowserCameraContinuousStreamError('CLOSED', 'aborted')),
              { once: true },
            );
          });
        }),
        close: vi.fn(() => {
          closed = true;
          closeCalls += 1;
          while (pendingRejects.length > 0) {
            pendingRejects.shift()!(new BrowserCameraContinuousStreamError('CLOSED', 'closed'));
          }
        }),
      };

      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn().mockResolvedValue(session),
      };

      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(75);
      });

      // Exactly 3 frames are now in-flight awaiting ACK
      expect(sentSeqs).toEqual([1, 2, 3]);

      unmount();
      expect(closeCalls).toBe(1);
      expect(track.stop).toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      // Zero additional frames dispatched and zero HTTP fallback calls after unmount
      expect(sentSeqs).toEqual([1, 2, 3]);
      expect(client.uploadFrame).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('isolates encoding and in-flight state per session so deferred old encode completion and late old ACK rejection cannot clobber a restarted session', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-02T10:10:00.000Z') });
    try {
      installFakeWebcam();

      const deferredEncodes: Array<{
        resolve: (val: { width: number; height: number; jpegBytes: Uint8Array }) => void;
      }> = [];
      const frameEncoder = vi.fn(
        () =>
          new Promise<{ width: number; height: number; jpegBytes: Uint8Array }>((resolve) => {
            deferredEncodes.push({ resolve });
          }),
      );

      type AckMsg = Awaited<ReturnType<BrowserCameraContinuousStreamSession['sendFrame']>>;
      const session1PendingRejects: Array<(err: Error) => void> = [];
      const session1Sent: number[] = [];
      let session1Closed = false;
      const session1: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 33,
          maxInFlight: 3,
        },
        get closed() {
          return session1Closed;
        },
        closeError: null,
        sendFrame: vi.fn((frame) => {
          session1Sent.push(frame.sequence);
          return new Promise<AckMsg>((_resolve, reject) => {
            session1PendingRejects.push(reject);
          });
        }),
        close: vi.fn(() => {
          session1Closed = true;
        }),
      };

      const session2Sent: number[] = [];
      let session2Closed = false;
      const session2: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 33,
          maxInFlight: 3,
        },
        get closed() {
          return session2Closed;
        },
        closeError: null,
        sendFrame: vi.fn((frame) => {
          session2Sent.push(frame.sequence);
          if (session2Sent.length > 3) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError('RATE_LIMITED', 'window exceeded'),
            );
          }
          return new Promise<AckMsg>(() => {
            // Stay pending to saturate maxInFlight = 3
          });
        }),
        close: vi.fn(() => {
          session2Closed = true;
        }),
      };

      let openCount = 0;
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(async () => {
          openCount += 1;
          return openCount === 1 ? session1 : session2;
        }),
      };

      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder,
        }),
      );

      result.current.videoRef.current = document.createElement('video');

      // 1. Start Session 1: encode #1 resolves -> frame 1 in flight on session1;
      //    tick 2 starts encode #2 which stays deferred across stop/restart.
      await act(async () => {
        await result.current.start();
      });
      expect(deferredEncodes).toHaveLength(1);
      await act(async () => {
        deferredEncodes[0]!.resolve({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG });
        await Promise.resolve();
      });
      expect(session1Sent).toEqual([1]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(35);
      });
      expect(deferredEncodes).toHaveLength(2); // Old encode #2 is now pending

      // 2. Stop Session 1 and immediately restart Session 2 while old encode #2 and old ACK #1 are still pending
      await act(async () => {
        await result.current.stop('USER_STOPPED');
        await result.current.start();
      });
      expect(deferredEncodes).toHaveLength(3); // New encode #3 started in Session 2

      // 3. Old encode #2 from Session 1 completes while Session 2's encode #3 is STILL pending:
      //    must NOT clear Session 2's encoding lock or trigger a parallel encode #4!
      await act(async () => {
        deferredEncodes[1]!.resolve({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG });
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(session2Sent).toEqual([]);
      expect(frameEncoder).toHaveBeenCalledTimes(3); // Only #1, #2 (old), #3 (new) — zero parallel #4!

      // 4. Fill Session 2 to maxInFlight = 3 (resolve encode #3, #4, #5)
      await act(async () => {
        deferredEncodes[2]!.resolve({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG });
        await vi.advanceTimersByTimeAsync(35);
      });
      expect(session2Sent).toEqual([1]);
      expect(deferredEncodes).toHaveLength(4);

      await act(async () => {
        deferredEncodes[3]!.resolve({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG });
        await vi.advanceTimersByTimeAsync(35);
      });
      expect(session2Sent).toEqual([1, 2]);
      expect(deferredEncodes).toHaveLength(5);

      await act(async () => {
        deferredEncodes[4]!.resolve({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG });
        await Promise.resolve();
      });
      expect(session2Sent).toEqual([1, 2, 3]);

      // 5. Late ACK rejection from old Session 1 arrives AFTER Session 2 saturated maxInFlight = 3:
      //    must NOT decrement Session 2's inFlightCount or allow a 4th in-flight send (RATE_LIMITED)!
      await act(async () => {
        session1PendingRejects[0]!(new BrowserCameraContinuousStreamError('CLOSED', 'late close'));
        await vi.advanceTimersByTimeAsync(120);
      });
      // Saturation must prevent even starting another encode. A deferred sixth
      // encode would otherwise hide the extra send allowed by a corrupted count.
      expect(frameEncoder).toHaveBeenCalledTimes(5);
      expect(session2Sent).toEqual([1, 2, 3]);
      expect(result.current.transportMode).toBe('wss');
      expect(client.uploadFrame).not.toHaveBeenCalled();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('continues periodic WSS upgrade probes with 30s-capped backoff past 3 failures and upgrades on the same lease once AI becomes available without overlapping probes', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:15:00.000Z') });
    try {
      installFakeWebcam();

      const probeTimestamps: number[] = [];
      const probeLeaseIds: string[] = [];
      let concurrentProbes = 0;
      let maxConcurrentProbes = 0;
      let deferredSlowProbeReject: ((err: Error) => void) | null = null;

      const wssSeqs: number[] = [];
      let wssClosed = false;
      const upgradedSession: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        },
        get closed() {
          return wssClosed;
        },
        closeError: null,
        sendFrame: vi.fn(async (frame) => {
          wssSeqs.push(frame.sequence);
          return {
            type: 'ack' as const,
            v: 1 as const,
            sequence: frame.sequence,
            receivedAt: new Date(Date.now()).toISOString(),
            recommendedIntervalMs: 67,
          };
        }),
        close: vi.fn(() => {
          wssClosed = true;
        }),
      };

      const httpSeqs: number[] = [];
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => {
          httpSeqs.push(frame.sequence);
          return {
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          };
        }),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn((_api, _tok, _site, _cam, leaseId) => {
          probeTimestamps.push(Date.now());
          probeLeaseIds.push(leaseId);
          const callIndex = probeTimestamps.length;
          concurrentProbes += 1;
          maxConcurrentProbes = Math.max(maxConcurrentProbes, concurrentProbes);

          // Call 1 (initial) + 6 bootstrap probes (5s x 6) + 10s + 20s backoff calls fail immediately
          if (callIndex <= 9) {
            concurrentProbes -= 1;
            return Promise.reject(
              new BrowserCameraContinuousStreamError(
                'CONTINUOUS_INGEST_UNAVAILABLE',
                'no active worker generation yet',
              ),
            );
          }
          // Call 10 (at +30s cap, past bootstrap & legacy 3-attempt cap) stays in-flight to verify non-overlap
          if (callIndex === 10) {
            return new Promise<BrowserCameraContinuousStreamSession>((_resolve, reject) => {
              deferredSlowProbeReject = (err) => {
                concurrentProbes -= 1;
                reject(err);
              };
            });
          }
          // Call 11 (at +30s after call 10 rejects) succeeds on the same lease
          concurrentProbes -= 1;
          return Promise.resolve(upgradedSession);
        }),
      };

      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-1',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
      });

      // Initial open failed -> HTTP fallback active
      expect(result.current.transportMode).toBe('http-fallback');
      expect(probeTimestamps).toHaveLength(1);

      // 6 bootstrap probes (5s x 6) + 10s + 20s backoff probes fail before hitting the 30s cap
      for (const [expectedCountAfterDelay, delayMs] of [
        [2, 5_000],
        [3, 5_000],
        [4, 5_000],
        [5, 5_000],
        [6, 5_000],
        [7, 5_000],
        [8, 10_000],
        [9, 20_000],
      ] as const) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(delayMs);
        });
        expect(probeTimestamps).toHaveLength(expectedCountAfterDelay);
      }

      // Call 10 MUST fire at +30s (capped, not 40s and not stopped)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(29_999);
      });
      expect(probeTimestamps).toHaveLength(9);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(probeTimestamps).toHaveLength(10);
      expect(deferredSlowProbeReject).not.toBeNull();

      // While call 10 is still in-flight for 45s, NO overlapping second probe may start
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      expect(probeTimestamps).toHaveLength(10);
      expect(maxConcurrentProbes).toBe(1);

      // Reject slow probe (call 10) -> next probe (call 11) must wait 30s capped backoff, then succeed
      await act(async () => {
        deferredSlowProbeReject!(
          new BrowserCameraContinuousStreamError(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'still starting worker',
          ),
        );
        await Promise.resolve();
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(29_999);
      });
      expect(probeTimestamps).toHaveLength(10);
      expect(result.current.transportMode).toBe('http-fallback');

      const lastHttpSeqBeforeUpgrade = httpSeqs[httpSeqs.length - 1]!;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(probeTimestamps).toHaveLength(11);
      expect(result.current.transportMode).toBe('wss');
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(probeLeaseIds.every((id) => id === LEASE_ID)).toBe(true);
      expect(maxConcurrentProbes).toBe(1);

      // Verify exact deltas: 6 x 5s bootstrap, 10s, 20s, 30s, then 30s after slow probe settled (45s + 30s)
      const observedDeltas = probeTimestamps.slice(1).map((ts, idx) => ts - probeTimestamps[idx]!);
      expect(observedDeltas).toEqual([
        5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 10_000, 20_000, 30_000, 75_000,
      ]);

      // WSS continues monotonically from HTTP fallback sequence and stops HTTP uploads
      const httpCountAtUpgrade = httpSeqs.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(wssSeqs.length).toBeGreaterThanOrEqual(2);
      expect(wssSeqs[0]!).toBeGreaterThan(lastHttpSeqBeforeUpgrade);
      expect(httpSeqs.length).toBe(httpCountAtUpgrade);

      // No further upgrade probes scheduled once WSS is active
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(probeTimestamps).toHaveLength(11);

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels periodic WSS upgrade timers and aborts in-flight probes on stop, logout, and scope change after >3 failures', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:20:00.000Z') });
    try {
      const runPastThreeFailures = async (
        onFourthProbe: (
          signal: AbortSignal | undefined,
        ) => Promise<BrowserCameraContinuousStreamSession>,
      ) => {
        installFakeWebcam();
        let openCalls = 0;
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          })),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn((_api, _tok, _site, _cam, _lease, signal) => {
            openCalls += 1;
            if (openCalls <= 9) {
              return Promise.reject(
                new BrowserCameraContinuousStreamError(
                  'CONTINUOUS_INGEST_UNAVAILABLE',
                  'no worker',
                ),
              );
            }
            return onFourthProbe(signal);
          }),
        };

        const rendered = renderHook(
          (props: { token: string; cameraId: string }) =>
            useBrowserCameraUplink({
              apiUrl: 'https://api.smartsite.test',
              token: props.token,
              siteId: SITE_ID,
              cameraId: props.cameraId,
              supported: true,
              canWrite: true,
              cameraInactive: false,
              onRevoked: vi.fn(),
              client,
              frameEncoder: vi.fn().mockResolvedValue({
                width: 320,
                height: 240,
                jpegBytes: SAMPLE_JPEG,
              }),
            }),
          { initialProps: { token: 'tok-1', cameraId: CAMERA_ID } },
        );

        rendered.result.current.videoRef.current = document.createElement('video');
        await act(async () => {
          await rendered.result.current.start();
          await vi.advanceTimersByTimeAsync(6 * 5_000 + 10_000 + 20_000);
        });
        expect(openCalls).toBe(9);
        return { ...rendered, client, getOpenCalls: () => openCalls };
      };

      // (a) Stop aborts in-flight probe #10 (at 30s cap) and closes any late-resolving session with zero future probes
      let stopProbeSignal: AbortSignal | undefined;
      let resolveLateSession: ((session: BrowserCameraContinuousStreamSession) => void) | null =
        null;
      const lateClose = vi.fn();
      const caseStop = await runPastThreeFailures((signal) => {
        stopProbeSignal = signal;
        return new Promise((resolve) => {
          resolveLateSession = resolve;
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(caseStop.getOpenCalls()).toBe(10);
      expect(stopProbeSignal?.aborted).toBe(false);

      await act(async () => {
        await caseStop.result.current.stop('USER_STOPPED');
      });
      expect(stopProbeSignal?.aborted).toBe(true);
      await act(async () => {
        resolveLateSession!({
          ready: {
            type: 'ready',
            v: 1,
            leaseId: LEASE_ID,
            maxFrameBytes: 130_000,
            targetIntervalMs: 67,
          },
          closed: false,
          closeError: null,
          sendFrame: vi.fn(),
          close: lateClose,
        });
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(lateClose).toHaveBeenCalledTimes(1);
      expect(caseStop.getOpenCalls()).toBe(10);
      caseStop.unmount();

      // (b) Logout (token cleared) cancels pending 30s upgrade timer
      const caseLogout = await runPastThreeFailures(() => new Promise(() => {}));
      caseLogout.rerender({ token: '', cameraId: CAMERA_ID });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(caseLogout.getOpenCalls()).toBe(9);
      caseLogout.unmount();

      // (c) Scope change (cameraId changes) aborts in-flight probe #10 and cancels future probes
      let scopeProbeSignal: AbortSignal | undefined;
      const caseScope = await runPastThreeFailures((signal) => {
        scopeProbeSignal = signal;
        return new Promise(() => {});
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(caseScope.getOpenCalls()).toBe(10);
      expect(scopeProbeSignal?.aborted).toBe(false);

      caseScope.rerender({
        token: 'tok-1',
        cameraId: '44444444-4444-4444-8444-444444444444',
      });
      expect(scopeProbeSignal?.aborted).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(caseScope.getOpenCalls()).toBe(10);
      caseScope.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry WSS upgrades on terminal auth/denied errors and preserves token rotation guard on UNAUTHORIZED', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:25:00.000Z') });
    try {
      // (a) Terminal FORBIDDEN after >3 transient failures revokes and stops retrying
      installFakeWebcam();
      const onRevokedDenied = vi.fn();
      let deniedCalls = 0;
      const deniedClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: new Date(Date.now()).toISOString(),
          leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        })),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(() => {
          deniedCalls += 1;
          if (deniedCalls <= 4) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'no worker'),
            );
          }
          return Promise.reject(
            new BrowserCameraContinuousStreamError('FORBIDDEN', 'role revoked'),
          );
        }),
      };

      const deniedHook = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-1',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: onRevokedDenied,
          client: deniedClient,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );
      deniedHook.result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await deniedHook.result.current.start();
        await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 20_000 + 30_000);
      });
      expect(deniedCalls).toBe(5);
      expect(deniedHook.result.current.phase).toBe('revoked');
      expect(onRevokedDenied).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(deniedCalls).toBe(5);
      deniedHook.unmount();

      // (b) UNAUTHORIZED after token rotation tok-1 -> tok-2 does NOT call refreshAccessToken and retries with tok-2
      installFakeWebcam();
      const refreshAccessToken = vi.fn().mockResolvedValue('tok-should-not-be-used');
      const seenTokens: string[] = [];
      let rejectProbe4Unauthorized: ((err: Error) => void) | null = null;
      const rotatedSession: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        },
        closed: false,
        closeError: null,
        sendFrame: vi.fn(async (frame) => ({
          type: 'ack' as const,
          v: 1 as const,
          sequence: frame.sequence,
          receivedAt: new Date(Date.now()).toISOString(),
          recommendedIntervalMs: 67,
        })),
        close: vi.fn(),
      };
      const rotatedClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: new Date(Date.now()).toISOString(),
          leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        })),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn((_api, tok) => {
          seenTokens.push(tok);
          if (seenTokens.length <= 4) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'no worker'),
            );
          }
          if (seenTokens.length === 5) {
            return new Promise<BrowserCameraContinuousStreamSession>((_resolve, reject) => {
              rejectProbe4Unauthorized = reject;
            });
          }
          return Promise.resolve(rotatedSession);
        }),
      };

      const rotatedHook = renderHook(
        (props: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: props.token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked: vi.fn(),
            refreshAccessToken,
            client: rotatedClient,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'tok-1' } },
      );
      rotatedHook.result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await rotatedHook.result.current.start();
        await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 20_000 + 30_000);
      });
      expect(seenTokens).toEqual(['tok-1', 'tok-1', 'tok-1', 'tok-1', 'tok-1']);

      // Rotate token to tok-2 while probe #4 is in-flight, then fail probe #4 with UNAUTHORIZED
      rotatedHook.rerender({ token: 'tok-2' });
      await act(async () => {
        rejectProbe4Unauthorized!(
          new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'expired tok-1'),
        );
        await Promise.resolve();
      });
      expect(refreshAccessToken).not.toHaveBeenCalled();

      // Scheduled retry after token rotation connects with tok-2 and upgrades to WSS
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(seenTokens).toEqual(['tok-1', 'tok-1', 'tok-1', 'tok-1', 'tok-1', 'tok-2']);
      expect(rotatedHook.result.current.transportMode).toBe('wss');
      rotatedHook.unmount();

      // (c) Terminal UNAUTHORIZED without refresh revokes immediately and does not retry
      installFakeWebcam();
      const onRevokedUnauth = vi.fn();
      let unauthCalls = 0;
      const unauthClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: new Date(Date.now()).toISOString(),
          leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        })),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(() => {
          unauthCalls += 1;
          if (unauthCalls <= 4) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'no worker'),
            );
          }
          return Promise.reject(
            new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'token revoked'),
          );
        }),
      };
      const unauthHook = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-expired',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: onRevokedUnauth,
          client: unauthClient,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );
      unauthHook.result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await unauthHook.result.current.start();
        await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 20_000 + 30_000);
      });
      expect(unauthCalls).toBe(5);
      expect(unauthHook.result.current.phase).toBe('revoked');
      expect(onRevokedUnauth).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(unauthCalls).toBe(5);
      unauthHook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('proactively reconnects active WSS on token rotation while preserving lease and webcam stream, aborts stale probes, and ignores stale REVOKED from old sockets', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:30:00.000Z') });
    try {
      const { track } = installFakeWebcam();

      type CloseCb = (err: BrowserCameraContinuousStreamError) => void;
      interface MockWsRecord {
        token: string;
        leaseId: string;
        signal: AbortSignal | undefined;
        onClose: CloseCb | undefined;
        sentSeqs: number[];
        closed: boolean;
        close: ReturnType<typeof vi.fn>;
        session: BrowserCameraContinuousStreamSession;
      }

      const records: MockWsRecord[] = [];
      let resolvePendingSession2: ((session: BrowserCameraContinuousStreamSession) => void) | null =
        null;
      const createMockRecord = (
        tok: string,
        leaseId: string,
        signal: AbortSignal | undefined,
        onClose: CloseCb | undefined,
      ): MockWsRecord => {
        const sentSeqs: number[] = [];
        let closed = false;
        const close = vi.fn(() => {
          closed = true;
        });
        const session: BrowserCameraContinuousStreamSession = {
          ready: {
            type: 'ready',
            v: 1,
            leaseId,
            maxFrameBytes: 130_000,
            targetIntervalMs: 67,
          },
          get closed() {
            return closed;
          },
          closeError: null,
          sendFrame: vi.fn(async (frame) => {
            sentSeqs.push(frame.sequence);
            return {
              type: 'ack' as const,
              v: 1 as const,
              sequence: frame.sequence,
              receivedAt: new Date(Date.now()).toISOString(),
              recommendedIntervalMs: 67,
            };
          }),
          close,
        };
        const record: MockWsRecord = {
          token: tok,
          leaseId,
          signal,
          onClose,
          sentSeqs,
          get closed() {
            return closed;
          },
          close,
          session,
        };
        records.push(record);
        return record;
      };

      const refreshAccessToken = vi.fn().mockResolvedValue('tok-unused');
      const onRevoked = vi.fn();
      const uploadFrame = vi.fn(async (_api, _tok, _site, _cam, frame) => ({
        schemaVersion: '1.0.0' as const,
        leaseId: LEASE_ID,
        sequence: frame.sequence,
        acceptedAt: new Date(Date.now()).toISOString(),
        leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
        width: frame.width,
        height: frame.height,
        byteLength: frame.jpegBytes.byteLength,
        recommendedIntervalMs: 667,
      }));
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame,
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn((_api, tok, _site, _cam, leaseId, signal, onClose) => {
          const rec = createMockRecord(tok, leaseId, signal, onClose);
          // 2nd connect (tok-2) stays pending briefly so we can verify aborting stale probe on rapid rotation to tok-3
          if (records.length === 2) {
            return new Promise<BrowserCameraContinuousStreamSession>((resolve) => {
              resolvePendingSession2 = resolve;
            });
          }
          return Promise.resolve(rec.session);
        }),
      };

      const { result, rerender, unmount } = renderHook(
        (props: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: props.token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            refreshAccessToken,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'tok-1' } },
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(150);
      });

      expect(records).toHaveLength(1);
      expect(records[0]!.token).toBe('tok-1');
      expect(records[0]!.sentSeqs.length).toBeGreaterThanOrEqual(2);
      const lastSeqOnTok1 = records[0]!.sentSeqs[records[0]!.sentSeqs.length - 1]!;

      // 1. App refreshes JWT proactively tok-1 -> tok-2: old WS closes, new connect starts with tok-2 (same lease, same MediaStream)
      rerender({ token: 'tok-2' });
      await act(async () => {
        await Promise.resolve();
      });
      expect(records[0]!.close).toHaveBeenCalledTimes(1);
      expect(records).toHaveLength(2);
      expect(records[1]!.token).toBe('tok-2');
      expect(records[1]!.leaseId).toBe(LEASE_ID);
      expect(records[1]!.signal?.aborted).toBe(false);
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
      expect(track.stop).not.toHaveBeenCalled();

      // 2. Rapid rotation tok-2 -> tok-3 while tok-2 probe is still in-flight: aborts tok-2 probe and opens exactly one tok-3 session
      rerender({ token: 'tok-3' });
      await act(async () => {
        await Promise.resolve();
      });
      expect(records[1]!.signal?.aborted).toBe(true);
      expect(records).toHaveLength(3);
      expect(records[2]!.token).toBe('tok-3');
      expect(records[2]!.leaseId).toBe(LEASE_ID);

      // Late resolution of aborted tok-2 probe must immediately close session 2 without displacing tok-3
      await act(async () => {
        resolvePendingSession2!(records[1]!.session);
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(records[1]!.close).toHaveBeenCalledTimes(1);
      expect(records[2]!.close).not.toHaveBeenCalled();
      expect(result.current.transportMode).toBe('wss');
      expect(result.current.phase).toBe('uploading');
      expect(records[2]!.sentSeqs.length).toBeGreaterThanOrEqual(2);
      expect(records[2]!.sentSeqs[0]!).toBeGreaterThan(lastSeqOnTok1);

      // 3. Stale REVOKED & UNAUTHORIZED arriving late from old tok-1 / tok-2 sockets MUST NOT revoke active tok-3 session
      act(() => {
        records[0]!.onClose?.(
          new BrowserCameraContinuousStreamError('REVOKED', 'old JWT expired at 15m'),
        );
        records[1]!.onClose?.(
          new BrowserCameraContinuousStreamError('REVOKED', 'aborted probe closed'),
        );
        records[0]!.onClose?.(
          new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'old JWT expired'),
        );
      });
      const seqCountBeforeLateClose = records[2]!.sentSeqs.length;
      const httpUploadsAfterTok3Active = uploadFrame.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(onRevoked).not.toHaveBeenCalled();
      expect(refreshAccessToken).not.toHaveBeenCalled();
      expect(result.current.phase).toBe('uploading');
      expect(result.current.transportMode).toBe('wss');
      expect(records[2]!.close).not.toHaveBeenCalled();
      expect(records[2]!.sentSeqs.length).toBeGreaterThan(seqCountBeforeLateClose);
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(uploadFrame).toHaveBeenCalledTimes(httpUploadsAfterTok3Active);
      expect(track.stop).not.toHaveBeenCalled();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still revokes immediately when genuine REVOKED arrives on the current rotated WSS token', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:35:00.000Z') });
    try {
      const { track } = installFakeWebcam();

      const closeCallbacks: Array<(err: BrowserCameraContinuousStreamError) => void> = [];
      const seenTokens: string[] = [];
      const makeSession = (): BrowserCameraContinuousStreamSession => {
        let closed = false;
        return {
          ready: {
            type: 'ready',
            v: 1,
            leaseId: LEASE_ID,
            maxFrameBytes: 130_000,
            targetIntervalMs: 67,
          },
          get closed() {
            return closed;
          },
          closeError: null,
          sendFrame: vi.fn(async (frame) => ({
            type: 'ack' as const,
            v: 1 as const,
            sequence: frame.sequence,
            receivedAt: new Date(Date.now()).toISOString(),
            recommendedIntervalMs: 67,
          })),
          close: vi.fn(() => {
            closed = true;
          }),
        };
      };

      const onRevoked = vi.fn();
      const uploadFrame = vi.fn(async (_api, _tok, _site, _cam, frame) => ({
        schemaVersion: '1.0.0' as const,
        leaseId: LEASE_ID,
        sequence: frame.sequence,
        acceptedAt: new Date(Date.now()).toISOString(),
        leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
        width: frame.width,
        height: frame.height,
        byteLength: frame.jpegBytes.byteLength,
        recommendedIntervalMs: 667,
      }));
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame,
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(async (_api, tok, _site, _cam, _lease, _signal, onClose) => {
          seenTokens.push(tok);
          if (onClose) closeCallbacks.push(onClose);
          return makeSession();
        }),
      };

      const { result, rerender, unmount } = renderHook(
        (props: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: props.token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'tok-1' } },
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(seenTokens).toEqual(['tok-1']);

      // Rotate to tok-2 -> proactive reconnect opens WS #2 with tok-2
      rerender({ token: 'tok-2' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(seenTokens).toEqual(['tok-1', 'tok-2']);
      expect(result.current.transportMode).toBe('wss');

      // Genuine REVOKED on current active session (tok-2) MUST revoke and stop without fallback or retries
      const uploadsBeforeRevoke = uploadFrame.mock.calls.length;
      act(() => {
        closeCallbacks[1]?.(
          new BrowserCameraContinuousStreamError('REVOKED', 'current session revoked'),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(result.current.phase).toBe('revoked');
      expect(result.current.transportMode).toBe('idle');
      expect(onRevoked).toHaveBeenCalledTimes(1);
      expect(track.stop).toHaveBeenCalled();
      expect(uploadFrame).toHaveBeenCalledTimes(uploadsBeforeRevoke);
      expect(seenTokens).toEqual(['tok-1', 'tok-2']);

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps HTTP fallback renewing the active lease with the rotated token across a >10s delayed WSS reconnect and seamlessly resumes WSS on the same lease', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:40:00.000Z') });
    try {
      const { track } = installFakeWebcam();

      const makeSession = (sentSeqs: number[]): BrowserCameraContinuousStreamSession => {
        let closed = false;
        return {
          ready: {
            type: 'ready',
            v: 1,
            leaseId: LEASE_ID,
            maxFrameBytes: 130_000,
            targetIntervalMs: 67,
          },
          get closed() {
            return closed;
          },
          closeError: null,
          sendFrame: vi.fn(async (frame) => {
            sentSeqs.push(frame.sequence);
            return {
              type: 'ack' as const,
              v: 1 as const,
              sequence: frame.sequence,
              receivedAt: new Date(Date.now()).toISOString(),
              recommendedIntervalMs: 67,
            };
          }),
          close: vi.fn(() => {
            closed = true;
          }),
        };
      };

      const ws1Seqs: number[] = [];
      const ws2Seqs: number[] = [];
      const ws1 = makeSession(ws1Seqs);
      const ws2 = makeSession(ws2Seqs);
      let resolveDelayedWs2: ((session: BrowserCameraContinuousStreamSession) => void) | null =
        null;
      const openTokens: string[] = [];

      const httpUploads: Array<{ token: string; leaseId: string; sequence: number; at: number }> =
        [];
      const onRevoked = vi.fn();
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, tok, _site, _cam, frame) => {
          httpUploads.push({
            token: tok,
            leaseId: frame.leaseId,
            sequence: frame.sequence,
            at: Date.now(),
          });
          return {
            schemaVersion: '1.0.0' as const,
            leaseId: frame.leaseId,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          };
        }),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn((_api, tok) => {
          openTokens.push(tok);
          if (openTokens.length === 1) {
            return Promise.resolve(ws1);
          }
          return new Promise<BrowserCameraContinuousStreamSession>((resolve) => {
            resolveDelayedWs2 = resolve;
          });
        }),
      };

      const { result, rerender, unmount } = renderHook(
        (props: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: props.token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'tok-1' } },
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(ws1Seqs.length).toBeGreaterThanOrEqual(2);
      const lastWs1Seq = ws1Seqs[ws1Seqs.length - 1]!;

      // Rotate token tok-1 -> tok-2 while rotated WSS handshake stalls for 12s (> 10s sliding lease TTL)
      rerender({ token: 'tok-2' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });

      expect(openTokens).toEqual(['tok-1', 'tok-2']);
      expect(ws1.close).toHaveBeenCalledTimes(1);
      expect(result.current.transportMode).toBe('http-fallback');
      expect(result.current.phase).toBe('uploading');
      // HTTP fallback must keep renewing the same lease with tok-2 continuously across the 12s stall
      expect(httpUploads.length).toBeGreaterThanOrEqual(15);
      expect(httpUploads.every((u) => u.token === 'tok-2' && u.leaseId === LEASE_ID)).toBe(true);
      expect(httpUploads[0]!.sequence).toBeGreaterThan(lastWs1Seq);
      for (let i = 1; i < httpUploads.length; i += 1) {
        expect(httpUploads[i]!.sequence).toBeGreaterThan(httpUploads[i - 1]!.sequence);
        expect(httpUploads[i]!.at - httpUploads[i - 1]!.at).toBeLessThan(2_000);
      }

      // Delayed rotated WSS handshake finally resolves -> seamlessly switches back to WSS on the same lease
      const httpCountAtResume = httpUploads.length;
      const lastHttpSeq = httpUploads[httpUploads.length - 1]!.sequence;
      await act(async () => {
        resolveDelayedWs2!(ws2);
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(result.current.transportMode).toBe('wss');
      expect(ws2Seqs.length).toBeGreaterThanOrEqual(2);
      expect(ws2Seqs[0]!).toBeGreaterThan(lastHttpSeq);
      expect(httpUploads.length).toBe(httpCountAtResume);
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
      expect(track.stop).not.toHaveBeenCalled();
      expect(onRevoked).not.toHaveBeenCalled();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not clobber a newly opened rotated WSS session when active WSS UNAUTHORIZED resolves after WebSession.accept() triggers proactive rotation', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:45:00.000Z') });
    try {
      const { track } = installFakeWebcam();

      type CloseCb = (err: BrowserCameraContinuousStreamError) => void;
      interface MockWsRecord {
        token: string;
        leaseId: string;
        signal: AbortSignal | undefined;
        onClose: CloseCb | undefined;
        sentSeqs: number[];
        closed: boolean;
        close: ReturnType<typeof vi.fn>;
        rejectInFlight: ((err: Error) => void) | null;
        session: BrowserCameraContinuousStreamSession;
      }

      const records: MockWsRecord[] = [];
      let holdS1Frame = false;

      const createMockRecord = (
        tok: string,
        leaseId: string,
        signal: AbortSignal | undefined,
        onClose: CloseCb | undefined,
      ): MockWsRecord => {
        const sentSeqs: number[] = [];
        let closed = false;
        const close = vi.fn(() => {
          closed = true;
        });
        const record: MockWsRecord = {
          token: tok,
          leaseId,
          signal,
          onClose,
          sentSeqs,
          get closed() {
            return closed;
          },
          close,
          rejectInFlight: null,
          session: {
            ready: {
              type: 'ready',
              v: 1,
              leaseId,
              maxFrameBytes: 130_000,
              targetIntervalMs: 67,
            },
            get closed() {
              return closed;
            },
            closeError: null,
            sendFrame: vi.fn((frame) => {
              sentSeqs.push(frame.sequence);
              if (holdS1Frame && records[0]?.session === record.session) {
                return new Promise<
                  Awaited<ReturnType<BrowserCameraContinuousStreamSession['sendFrame']>>
                >((_resolve, reject) => {
                  record.rejectInFlight = reject;
                });
              }
              return Promise.resolve({
                type: 'ack' as const,
                v: 1 as const,
                sequence: frame.sequence,
                receivedAt: new Date(Date.now()).toISOString(),
                recommendedIntervalMs: 67,
              });
            }),
            close,
          },
        };
        records.push(record);
        return record;
      };

      const tokenHolder: { update: (nextToken: string) => void } = { update: () => {} };
      const onRevoked = vi.fn();
      const refreshAccessToken = vi.fn(async () => {
        // Simulates WebSession.refresh() -> this.accept(response) updating React token prop
        // right before resolving the access token.
        tokenHolder.update('tok-2');
        return 'tok-2';
      });
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: new Date(Date.now()).toISOString(),
          leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        })),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(async (_api, tok, _site, _cam, leaseId, signal, onClose) => {
          const rec = createMockRecord(tok, leaseId, signal, onClose);
          return rec.session;
        }),
      };

      const { result, rerender, unmount } = renderHook(
        (props: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: props.token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            refreshAccessToken,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'tok-1' } },
      );
      tokenHolder.update = (nextToken: string) => {
        rerender({ token: nextToken });
      };

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(150);
      });

      expect(records).toHaveLength(1);
      expect(records[0]!.token).toBe('tok-1');
      expect(records[0]!.sentSeqs.length).toBeGreaterThanOrEqual(2);

      // Next frame remains in flight so closeSocket fires BOTH sendFrame rejection and onClose
      holdS1Frame = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(70);
      });
      expect(records[0]!.rejectInFlight).not.toBeNull();
      const lastS1Seq = records[0]!.sentSeqs[records[0]!.sentSeqs.length - 1]!;

      await act(async () => {
        const err = new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'access token expired');
        records[0]!.rejectInFlight!(err);
        records[0]!.onClose?.(err);
        await vi.advanceTimersByTimeAsync(150);
      });

      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(records).toHaveLength(2);
      expect(records[1]!.token).toBe('tok-2');
      expect(records[1]!.leaseId).toBe(LEASE_ID);
      expect(records[1]!.close).not.toHaveBeenCalled();
      expect(result.current.transportMode).toBe('wss');
      expect(result.current.phase).toBe('uploading');
      expect(records[1]!.sentSeqs.length).toBeGreaterThanOrEqual(1);
      expect(records[1]!.sentSeqs[0]!).toBeGreaterThan(lastS1Seq);
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(client.stop).not.toHaveBeenCalled();
      expect(track.stop).not.toHaveBeenCalled();
      expect(onRevoked).not.toHaveBeenCalled();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores stale UNAUTHORIZED upgrade probe refresh completion after rotated WSS S2 is already active', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:50:00.000Z') });
    try {
      const { track } = installFakeWebcam();

      interface MockWsRecord {
        token: string;
        leaseId: string;
        sentSeqs: number[];
        close: ReturnType<typeof vi.fn>;
        session: BrowserCameraContinuousStreamSession;
      }

      const records: MockWsRecord[] = [];
      let resolveDeferredRefresh!: (token: string) => void;
      const deferredRefresh = new Promise<string>((resolve) => {
        resolveDeferredRefresh = resolve;
      });
      let connectCount = 0;

      const makeRecord = (tok: string, leaseId: string): MockWsRecord => {
        const sentSeqs: number[] = [];
        let closed = false;
        const close = vi.fn(() => {
          closed = true;
        });
        const rec: MockWsRecord = {
          token: tok,
          leaseId,
          sentSeqs,
          close,
          session: {
            ready: {
              type: 'ready',
              v: 1,
              leaseId,
              maxFrameBytes: 130_000,
              targetIntervalMs: 67,
            },
            get closed() {
              return closed;
            },
            closeError: null,
            sendFrame: vi.fn(async (frame) => {
              sentSeqs.push(frame.sequence);
              return {
                type: 'ack' as const,
                v: 1 as const,
                sequence: frame.sequence,
                receivedAt: new Date(Date.now()).toISOString(),
                recommendedIntervalMs: 67,
              };
            }),
            close,
          },
        };
        records.push(rec);
        return rec;
      };

      const onRevoked = vi.fn();
      const refreshAccessToken = vi.fn(() => deferredRefresh);
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: new Date(Date.now()).toISOString(),
          leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        })),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(async (_api, tok, _site, _cam, leaseId) => {
          connectCount += 1;
          if (connectCount === 1) {
            throw new BrowserCameraContinuousStreamError(
              'CONTINUOUS_INGEST_UNAVAILABLE',
              'ai worker starting',
            );
          }
          if (connectCount === 2 && tok === 'tok-1') {
            throw new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'expired tok-1');
          }
          return makeRecord(tok, leaseId).session;
        }),
      };

      const { result, rerender, unmount } = renderHook(
        (props: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: props.token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            refreshAccessToken,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'tok-1' } },
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        // Probe #1 fails with UNAUTHORIZED after 5s backoff -> calls pending refreshAccessToken('tok-1')
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(connectCount).toBe(2);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(result.current.transportMode).toBe('http-fallback');

      // While old probe's refresh is still in flight, token prop rotates to tok-2 and replacement WSS S2 connects after 5s backoff
      rerender({ token: 'tok-2' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_150);
      });
      expect(records).toHaveLength(1);
      expect(records[0]!.token).toBe('tok-2');
      expect(result.current.transportMode).toBe('wss');
      const s2SeqsBeforeLateRefresh = records[0]!.sentSeqs.length;

      // Late completion of stale probe's refreshAccessToken('tok-1') must NOT close S2 or downgrade to HTTP fallback
      await act(async () => {
        resolveDeferredRefresh('tok-2');
        await vi.advanceTimersByTimeAsync(200);
      });

      expect(records[0]!.close).not.toHaveBeenCalled();
      expect(result.current.transportMode).toBe('wss');
      expect(result.current.phase).toBe('uploading');
      expect(records[0]!.sentSeqs.length).toBeGreaterThan(s2SeqsBeforeLateRefresh);
      expect(records[0]!.leaseId).toBe(LEASE_ID);
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(track.stop).not.toHaveBeenCalled();
      expect(onRevoked).not.toHaveBeenCalled();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps lease and stays signed in across transient 503 refresh failure on WSS UNAUTHORIZED, then recovers WSS and still revokes on terminal 401 refresh', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T13:55:00.000Z') });
    try {
      // (a) Transient 503 during WSS UNAUTHORIZED refresh falls back to HTTP without sign-out and recovers to WSS on subsequent refresh
      const { track } = installFakeWebcam();

      type CloseCb = (err: BrowserCameraContinuousStreamError) => void;
      const closeCallbacks: CloseCb[] = [];
      const openTokens: string[] = [];
      const httpUploadTokens: string[] = [];
      let s2Closed = false;
      const s2Close = vi.fn(() => {
        s2Closed = true;
      });

      let rejectPendingHttpTok1: ((err: Error) => void) | null = null;
      let refreshAttempt = 0;
      const tokenPropHolder: { update: (nextToken: string) => void } = { update: () => {} };
      const onRevoked = vi.fn();
      const refreshAccessToken = vi.fn(async () => {
        refreshAttempt += 1;
        if (refreshAttempt === 1) {
          throw new ApiError('http', 'Service Unavailable', 503);
        }
        tokenPropHolder.update('tok-2');
        return 'tok-2';
      });

      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, tok, _site, _cam, frame) => {
          httpUploadTokens.push(tok);
          if (tok === 'tok-1') {
            return await new Promise<never>((_resolve, reject) => {
              rejectPendingHttpTok1 = reject;
            });
          }
          return {
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          };
        }),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(async (_api, tok, _site, _cam, _lease, _signal, onClose) => {
          openTokens.push(tok);
          if (onClose) closeCallbacks.push(onClose);
          const isSecond = tok === 'tok-2';
          let localClosed = false;
          return {
            ready: {
              type: 'ready' as const,
              v: 1 as const,
              leaseId: LEASE_ID,
              maxFrameBytes: 130_000,
              targetIntervalMs: 67,
            },
            get closed() {
              return isSecond ? s2Closed : localClosed;
            },
            closeError: null,
            sendFrame: vi.fn(async (frame) => ({
              type: 'ack' as const,
              v: 1 as const,
              sequence: frame.sequence,
              receivedAt: new Date(Date.now()).toISOString(),
              recommendedIntervalMs: 67,
            })),
            close: isSecond
              ? s2Close
              : vi.fn(() => {
                  localClosed = true;
                }),
          };
        }),
      };

      const { result, rerender, unmount } = renderHook(
        (props: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: props.token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            refreshAccessToken,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'tok-1' } },
      );
      tokenPropHolder.update = (nextToken: string) => {
        rerender({ token: nextToken });
      };

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(openTokens).toEqual(['tok-1']);
      expect(result.current.transportMode).toBe('wss');

      // WSS receives UNAUTHORIZED; 1st refresh fails with transient 503
      // -> falls back to HTTP without calling onRevoked, keeping lease active;
      await act(async () => {
        closeCallbacks[0]!(new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'jwt expired'));
        await vi.advanceTimersByTimeAsync(50);
      });

      expect(refreshAttempt).toBe(1);
      expect(onRevoked).not.toHaveBeenCalled();
      expect(result.current.phase).toBe('uploading');
      expect(result.current.transportMode).toBe('http-fallback');
      expect(track.stop).not.toHaveBeenCalled();
      expect(client.stop).not.toHaveBeenCalled();
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(rejectPendingHttpTok1).not.toBeNull();

      // Next HTTP frame returns 401 -> 2nd refresh returns tok-2 -> HTTP succeeds & useEffect schedules 5s WSS upgrade
      await act(async () => {
        rejectPendingHttpTok1!(new BrowserCameraUplinkError(401, 'UNAUTHORIZED'));
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_100);
      });

      expect(refreshAttempt).toBe(2);
      expect(httpUploadTokens).toContain('tok-1');
      expect(httpUploadTokens).toContain('tok-2');
      expect(openTokens).toEqual(['tok-1', 'tok-2']);
      expect(s2Close).not.toHaveBeenCalled();
      expect(result.current.transportMode).toBe('wss');
      expect(result.current.phase).toBe('uploading');
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(onRevoked).not.toHaveBeenCalled();
      expect(track.stop).not.toHaveBeenCalled();
      unmount();

      // (b) Terminal 401 from refreshAccessToken on WSS UNAUTHORIZED revokes immediately
      const { track: termTrack } = installFakeWebcam();
      const termOnRevoked = vi.fn();
      const termCloseCallbacks: CloseCb[] = [];
      const termClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(async (_api, _tok, _site, _cam, _lease, _signal, onClose) => {
          if (onClose) termCloseCallbacks.push(onClose);
          let localClosed = false;
          return {
            ready: {
              type: 'ready' as const,
              v: 1 as const,
              leaseId: LEASE_ID,
              maxFrameBytes: 130_000,
              targetIntervalMs: 67,
            },
            get closed() {
              return localClosed;
            },
            closeError: null,
            sendFrame: vi.fn(async (frame) => ({
              type: 'ack' as const,
              v: 1 as const,
              sequence: frame.sequence,
              receivedAt: new Date(Date.now()).toISOString(),
              recommendedIntervalMs: 67,
            })),
            close: vi.fn(() => {
              localClosed = true;
            }),
          };
        }),
      };

      const termHook = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-revoked',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: termOnRevoked,
          refreshAccessToken: vi.fn().mockRejectedValue(new ApiError('http', 'Unauthorized', 401)),
          client: termClient,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );
      termHook.result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await termHook.result.current.start();
        await vi.advanceTimersByTimeAsync(100);
      });

      await act(async () => {
        termCloseCallbacks[0]!(
          new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'session revoked'),
        );
        await Promise.resolve();
      });

      expect(termHook.result.current.phase).toBe('revoked');
      expect(termOnRevoked).toHaveBeenCalledTimes(1);
      expect(termTrack.stop).toHaveBeenCalled();
      expect(termClient.uploadFrame).not.toHaveBeenCalled();
      termHook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconnects WSS within <= 5s when AI becomes ready at t+25s during startup HTTP fallback, then escalates to 30s-capped backoff if bootstrap budget exhausts', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T22:35:37.012Z') });
    try {
      // (a) Trace reproduction: 2s handshake timeout while AI port opens at t+25s
      installFakeWebcam();
      const t0 = Date.now();
      const aiReadyAtMs = t0 + 25_000;
      const probeStartedAt: number[] = [];
      const probeLeaseIds: string[] = [];
      let concurrentProbes = 0;
      let maxConcurrentProbes = 0;
      let upgradedAtMs: number | null = null;

      const wssSeqs: number[] = [];
      let wssClosed = false;
      const upgradedSession: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        },
        get closed() {
          return wssClosed;
        },
        closeError: null,
        sendFrame: vi.fn(async (frame) => {
          wssSeqs.push(frame.sequence);
          return {
            type: 'ack' as const,
            v: 1 as const,
            sequence: frame.sequence,
            receivedAt: new Date(Date.now()).toISOString(),
            recommendedIntervalMs: 67,
          };
        }),
        close: vi.fn(() => {
          wssClosed = true;
        }),
      };

      const httpSeqs: number[] = [];
      const startupClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => {
          httpSeqs.push(frame.sequence);
          return {
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          };
        }),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn((_api, _tok, _site, _cam, leaseId, signal) => {
          const startedAt = Date.now();
          probeStartedAt.push(startedAt);
          probeLeaseIds.push(leaseId);
          concurrentProbes += 1;
          maxConcurrentProbes = Math.max(maxConcurrentProbes, concurrentProbes);

          if (startedAt >= aiReadyAtMs) {
            concurrentProbes -= 1;
            upgradedAtMs = startedAt;
            return Promise.resolve(upgradedSession);
          }

          return new Promise<BrowserCameraContinuousStreamSession>((_resolve, reject) => {
            const onAbort = () => {
              clearTimeout(failTimer);
              concurrentProbes = Math.max(0, concurrentProbes - 1);
            };
            const failTimer = setTimeout(() => {
              signal?.removeEventListener('abort', onAbort);
              concurrentProbes = Math.max(0, concurrentProbes - 1);
              reject(
                new BrowserCameraContinuousStreamError(
                  'CONTINUOUS_INGEST_UNAVAILABLE',
                  'No active assigned AI host for this browser capture lease',
                ),
              );
            }, 2_000);
            signal?.addEventListener('abort', onAbort, { once: true });
          });
        }),
      };

      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-1',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client: startupClient,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        const startPromise = result.current.start();
        await vi.advanceTimersByTimeAsync(2_000);
        await startPromise;
      });

      expect(result.current.transportMode).toBe('http-fallback');

      // Advance to t+24s: still on HTTP fallback uploading frames while waiting for AI port
      await act(async () => {
        await vi.advanceTimersByTimeAsync(22_000);
      });
      expect(httpSeqs.length).toBeGreaterThanOrEqual(1);
      expect(result.current.transportMode).toBe('http-fallback');

      // Within <= 5_000ms after AI becomes ready at t+25_000ms (i.e. by t+30_000ms), WSS MUST upgrade
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(upgradedAtMs).not.toBeNull();
      expect(upgradedAtMs! - aiReadyAtMs).toBeLessThanOrEqual(5_000);
      expect(result.current.transportMode).toBe('wss');
      expect(startupClient.start).toHaveBeenCalledTimes(1);
      expect(probeLeaseIds.every((id) => id === LEASE_ID)).toBe(true);
      expect(maxConcurrentProbes).toBe(1);

      const httpCountAtUpgrade = httpSeqs.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(wssSeqs.length).toBeGreaterThanOrEqual(2);
      expect(httpSeqs.length).toBe(httpCountAtUpgrade);
      unmount();

      // (b) When bootstrap budget (6 x 5s) exhausts, subsequent probes back off 10s -> 20s -> 30s
      installFakeWebcam();
      const budgetProbeTimes: number[] = [];
      let budgetConcurrent = 0;
      let budgetMaxConcurrent = 0;
      let budgetWssClosed = false;
      const budgetSession: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        },
        get closed() {
          return budgetWssClosed;
        },
        closeError: null,
        sendFrame: vi.fn(async (frame) => ({
          type: 'ack' as const,
          v: 1 as const,
          sequence: frame.sequence,
          receivedAt: new Date(Date.now()).toISOString(),
          recommendedIntervalMs: 67,
        })),
        close: vi.fn(() => {
          budgetWssClosed = true;
        }),
      };
      const budgetClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: new Date(Date.now()).toISOString(),
          leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        })),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(() => {
          budgetProbeTimes.push(Date.now());
          budgetConcurrent += 1;
          budgetMaxConcurrent = Math.max(budgetMaxConcurrent, budgetConcurrent);
          budgetConcurrent -= 1;
          if (budgetProbeTimes.length <= 9) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError(
                'CONTINUOUS_INGEST_UNAVAILABLE',
                'ai still booting',
              ),
            );
          }
          return Promise.resolve(budgetSession);
        }),
      };

      const budgetHook = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-1',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client: budgetClient,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );
      budgetHook.result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await budgetHook.result.current.start();
      });

      const expectedDeltas = [5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 10_000, 20_000, 30_000];
      for (const deltaMs of expectedDeltas) {
        const prevCount = budgetProbeTimes.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(deltaMs - 1);
        });
        expect(budgetProbeTimes).toHaveLength(prevCount);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(budgetProbeTimes).toHaveLength(prevCount + 1);
      }

      expect(budgetHook.result.current.transportMode).toBe('wss');
      expect(budgetMaxConcurrent).toBe(1);
      expect(budgetClient.start).toHaveBeenCalledTimes(1);
      budgetHook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps normal exponential backoff (5s -> 10s -> 20s -> 30s) without bootstrap probes after WSS once succeeded and later dropped', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T22:40:00.000Z') });
    try {
      installFakeWebcam();

      const probeTimes: number[] = [];
      let concurrentProbes = 0;
      let maxConcurrentProbes = 0;
      let onCloseFirstSession: ((err: BrowserCameraContinuousStreamError) => void) | undefined;
      let firstClosed = false;
      let recoveredClosed = false;

      const makeSession = (
        getClosed: () => boolean,
        setClosed: () => void,
      ): BrowserCameraContinuousStreamSession => ({
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        },
        get closed() {
          return getClosed();
        },
        closeError: null,
        sendFrame: vi.fn(async (frame) => ({
          type: 'ack' as const,
          v: 1 as const,
          sequence: frame.sequence,
          receivedAt: new Date(Date.now()).toISOString(),
          recommendedIntervalMs: 67,
        })),
        close: vi.fn(setClosed),
      });

      const firstSession = makeSession(
        () => firstClosed,
        () => {
          firstClosed = true;
        },
      );
      const recoveredSession = makeSession(
        () => recoveredClosed,
        () => {
          recoveredClosed = true;
        },
      );

      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          sequence: frame.sequence,
          acceptedAt: new Date(Date.now()).toISOString(),
          leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
          width: frame.width,
          height: frame.height,
          byteLength: frame.jpegBytes.byteLength,
          recommendedIntervalMs: 667,
        })),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn((_api, _tok, _site, _cam, _lease, _signal, onClose) => {
          probeTimes.push(Date.now());
          concurrentProbes += 1;
          maxConcurrentProbes = Math.max(maxConcurrentProbes, concurrentProbes);
          concurrentProbes -= 1;

          if (probeTimes.length === 1) {
            onCloseFirstSession = onClose;
            return Promise.resolve(firstSession);
          }
          if (probeTimes.length <= 5) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError(
                'CONTINUOUS_INGEST_UNAVAILABLE',
                'worker restarting',
              ),
            );
          }
          return Promise.resolve(recoveredSession);
        }),
      };

      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-1',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(result.current.transportMode).toBe('wss');
      expect(probeTimes).toHaveLength(1);

      // Remote drop on established WSS session -> falls back to HTTP without bootstrap probes
      await act(async () => {
        firstClosed = true;
        onCloseFirstSession!(
          new BrowserCameraContinuousStreamError(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'worker restarting',
          ),
        );
        await Promise.resolve();
      });
      expect(result.current.transportMode).toBe('http-fallback');

      for (const expectedDelayMs of [5_000, 10_000, 20_000, 30_000, 30_000]) {
        const countBefore = probeTimes.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(expectedDelayMs - 1);
        });
        expect(probeTimes).toHaveLength(countBefore);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(probeTimes).toHaveLength(countBefore + 1);
      }

      expect(result.current.transportMode).toBe('wss');
      expect(client.start).toHaveBeenCalledTimes(1);
      expect(maxConcurrentProbes).toBe(1);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  function makeReauthSession(opts: {
    supportsReauth?: true;
    reauth?: BrowserCameraContinuousStreamSession['reauth'];
    sentSeqs?: number[];
  }) {
    let closed = false;
    const sentSeqs = opts.sentSeqs ?? [];
    const closeSpy = vi.fn(() => {
      closed = true;
    });
    const session: BrowserCameraContinuousStreamSession = {
      ready: {
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 67,
        ...(opts.supportsReauth ? { supportsReauth: true as const } : {}),
      },
      get closed() {
        return closed;
      },
      closeError: null,
      sendFrame: vi.fn(async (frame) => {
        sentSeqs.push(frame.sequence);
        return {
          type: 'ack' as const,
          v: 1 as const,
          sequence: frame.sequence,
          receivedAt: new Date(Date.now()).toISOString(),
          recommendedIntervalMs: 67,
        };
      }),
      ...(opts.reauth ? { reauth: opts.reauth } : {}),
      close: closeSpy,
    };
    return {
      session,
      closeSpy,
      sentSeqs,
      markClosed: () => {
        closed = true;
      },
    };
  }

  function mountReauthUplinkHook(
    client: BrowserCameraUplinkClient,
    onRevoked = vi.fn(),
    refreshAccessToken?: (failedToken: string) => Promise<string>,
  ) {
    const hook = renderHook(
      (props: { token: string }) =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: props.token,
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked,
          ...(refreshAccessToken ? { refreshAccessToken } : {}),
          client,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      { initialProps: { token: 'tok-1' } },
    );
    hook.result.current.videoRef.current = document.createElement('video');
    return hook;
  }

  it('renews token in-band via session.reauth on capable socket without close/HTTP-fallback/lease-change, adopts only after matching ACK, and serializes/coalesces overlaps', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-07T12:00:00.000Z') });
    try {
      const { track } = installFakeWebcam();
      let onRemoteClose: ((err: BrowserCameraContinuousStreamError) => void) | undefined;
      const reauthRequests: Array<{
        token: string;
        signal: AbortSignal | undefined;
        resolve: () => void;
      }> = [];
      const rec = makeReauthSession({
        supportsReauth: true,
        reauth: vi.fn((nextToken, signal) => {
          return new Promise<void>((resolve) => {
            reauthRequests.push({ token: nextToken, signal, resolve });
          });
        }),
      });
      const onRevoked = vi.fn();
      const refreshAccessToken = vi.fn().mockResolvedValue('tok-unused-refresh');
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        uploadFrame: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        openContinuousStream: vi.fn(async (_api, _tok, _site, _cam, _lease, _sig, onClose) => {
          onRemoteClose = onClose;
          return rec.session;
        }),
      };

      const { result, rerender, unmount } = mountReauthUplinkHook(
        client,
        onRevoked,
        refreshAccessToken,
      );
      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(150);
      });
      const seqBefore = rec.sentSeqs[rec.sentSeqs.length - 1]!;

      // Rotate tok-1 -> tok-2 on capable socket: sends reauth, keeps socket/lease/stream active
      rerender({ token: 'tok-2' });
      await act(async () => {
        await Promise.resolve();
      });
      expect(reauthRequests).toHaveLength(1);
      expect(reauthRequests[0]!.token).toBe('tok-2');
      expect(reauthRequests[0]!.signal).toBeInstanceOf(AbortSignal);
      expect(rec.closeSpy).not.toHaveBeenCalled();
      expect(client.openContinuousStream).toHaveBeenCalledTimes(1);
      expect(client.uploadFrame).not.toHaveBeenCalled();

      // Frames keep streaming while reauth is in flight; overlapping tok-3 -> tok-4 serialize & coalesce
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      const seqDuringReauth = rec.sentSeqs[rec.sentSeqs.length - 1]!;
      expect(seqDuringReauth).toBeGreaterThan(seqBefore);

      rerender({ token: 'tok-2' });
      rerender({ token: 'tok-3' });
      rerender({ token: 'tok-4' });
      await act(async () => {
        await Promise.resolve();
      });
      expect(reauthRequests.map((r) => r.token)).toEqual(['tok-2']);

      // Complete tok-2 ACK at t+150ms (< 1000ms cooldown): must NOT issue 2nd reauth yet; frames continue on ACKed tok-2
      await act(async () => {
        reauthRequests[0]!.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(reauthRequests.map((r) => r.token)).toEqual(['tok-2']);

      // Newer rotation during cooldown wait overwrites older queued candidate tok-4 -> tok-5.
      // Cooldown must anchor to reauth_ack completion (t+150ms), so 999ms after ACK must NOT send yet.
      rerender({ token: 'tok-5' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS - 1);
      });
      expect(reauthRequests.map((r) => r.token)).toEqual(['tok-2']);
      const seqDuringCooldown = rec.sentSeqs[rec.sentSeqs.length - 1]!;
      expect(seqDuringCooldown).toBeGreaterThan(seqDuringReauth);
      expect(rec.closeSpy).not.toHaveBeenCalled();
      expect(client.openContinuousStream).toHaveBeenCalledTimes(1);
      expect(client.uploadFrame).not.toHaveBeenCalled();

      // Exact cooldown deadline after ACK (+1ms => ACK + 1000ms): sends ONLY newest 'tok-5'
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(reauthRequests.map((r) => r.token)).toEqual(['tok-2', 'tok-5']);
      await act(async () => {
        reauthRequests[1]!.resolve();
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(rec.sentSeqs[rec.sentSeqs.length - 1]!).toBeGreaterThan(seqDuringCooldown);
      expect(rec.closeSpy).not.toHaveBeenCalled();
      expect(client.openContinuousStream).toHaveBeenCalledTimes(1);
      expect(client.uploadFrame).not.toHaveBeenCalled();
      expect(client.start).toHaveBeenCalledTimes(1);

      // Post-ACK adoption check: subsequent REVOKED matches adopted tok-5 and fails closed
      await act(async () => {
        rec.markClosed();
        onRemoteClose!(new BrowserCameraContinuousStreamError('REVOKED', 'session revoked'));
        await Promise.resolve();
      });
      expect(onRevoked).toHaveBeenCalledTimes(1);
      expect(track.stop).toHaveBeenCalledTimes(1);
      expect(refreshAccessToken).not.toHaveBeenCalled();
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles in-band reauth revocation, stale abort/stop races, non-terminal reauth failure fallback, and legacy server compatibility', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-07T12:10:00.000Z') });
    try {
      // (a) Terminal REVOKED / FORBIDDEN from session.reauth fails closed immediately with 0 fallback
      for (const terminalCode of ['REVOKED', 'FORBIDDEN'] as const) {
        const { track } = installFakeWebcam();
        const rec = makeReauthSession({
          supportsReauth: true,
          reauth: vi
            .fn()
            .mockRejectedValueOnce(new BrowserCameraContinuousStreamError(terminalCode, 'denied')),
        });
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn().mockResolvedValue(rec.session),
        };
        const hook = mountReauthUplinkHook(client, onRevoked);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(80);
        });
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(onRevoked).toHaveBeenCalledTimes(1);
        expect(track.stop).toHaveBeenCalledTimes(1);
        expect(client.uploadFrame).not.toHaveBeenCalled();
        expect(client.openContinuousStream).toHaveBeenCalledTimes(1);
        expect(hook.result.current.phase).toBe('revoked');
        hook.unmount();
      }

      // (b) Stop while reauth is in flight aborts signal and ignores late rejection
      {
        installFakeWebcam();
        let capturedSignal: AbortSignal | undefined;
        let rejectPending!: (err: Error) => void;
        const rec = makeReauthSession({
          supportsReauth: true,
          reauth: vi.fn((_tok, signal) => {
            capturedSignal = signal;
            return new Promise<void>((_resolve, reject) => {
              rejectPending = reject;
            });
          }),
        });
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn().mockResolvedValue(rec.session),
        };
        const hook = mountReauthUplinkHook(client, onRevoked);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(80);
        });
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await Promise.resolve();
        });
        expect(capturedSignal?.aborted).toBe(false);
        await act(async () => {
          await hook.result.current.stop('USER_STOPPED');
        });
        expect(capturedSignal?.aborted).toBe(true);
        await act(async () => {
          rejectPending(new BrowserCameraContinuousStreamError('REVOKED', 'late stale reject'));
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(onRevoked).not.toHaveBeenCalled();
        expect(hook.result.current.phase).toBe('stopped');
        hook.unmount();
      }

      // (c) Non-terminal reauth failure falls back to HTTP + WSS reconnect without revoking
      {
        const { track } = installFakeWebcam();
        const s1 = makeReauthSession({
          supportsReauth: true,
          reauth: vi
            .fn()
            .mockRejectedValueOnce(
              new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'timeout'),
            ),
        });
        const s2 = makeReauthSession({ supportsReauth: true });
        const openTokens: string[] = [];
        const httpTokens: string[] = [];
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(async (_api, tok, _site, _cam, frame) => {
            httpTokens.push(tok);
            return {
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date(Date.now()).toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
              recommendedIntervalMs: 667,
            };
          }),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn(async (_api, tok) => {
            openTokens.push(tok);
            return openTokens.length === 1 ? s1.session : s2.session;
          }),
        };
        const hook = mountReauthUplinkHook(client, onRevoked);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(80);
        });
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
          await vi.advanceTimersByTimeAsync(5_100);
        });
        expect(onRevoked).not.toHaveBeenCalled();
        expect(track.stop).not.toHaveBeenCalled();
        expect(client.start).toHaveBeenCalledTimes(1);
        expect(httpTokens).toContain('tok-2');
        expect(openTokens).toEqual(['tok-1', 'tok-2']);
        expect(hook.result.current.transportMode).toBe('wss');
        hook.unmount();
      }

      // (d) Legacy server (ready without supportsReauth, even if reauth method exists) uses reconnect fallback and never calls reauth
      {
        installFakeWebcam();
        const legacyReauthSpy = vi.fn();
        const s1 = makeReauthSession({ reauth: legacyReauthSpy });
        const s2 = makeReauthSession({});
        const openTokens: string[] = [];
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          })),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn(async (_api, tok) => {
            openTokens.push(tok);
            return openTokens.length === 1 ? s1.session : s2.session;
          }),
        };
        const hook = mountReauthUplinkHook(client);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(80);
        });
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(80);
        });
        expect(legacyReauthSpy).not.toHaveBeenCalled();
        expect(s1.closeSpy).toHaveBeenCalledTimes(1);
        expect(openTokens).toEqual(['tok-1', 'tok-2']);
        expect(client.start).toHaveBeenCalledTimes(1);
        hook.unmount();
      }

      // (e) Stop during cooldown wait cancels pending queued follow-up timer
      {
        installFakeWebcam();
        const reauthTokens: string[] = [];
        let resolveFirst!: () => void;
        const rec = makeReauthSession({
          supportsReauth: true,
          reauth: vi.fn((nextToken) => {
            reauthTokens.push(nextToken);
            if (reauthTokens.length === 1) {
              return new Promise<void>((resolve) => {
                resolveFirst = resolve;
              });
            }
            return Promise.resolve();
          }),
        });
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn().mockResolvedValue(rec.session),
        };
        const hook = mountReauthUplinkHook(client, onRevoked);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(80);
        });
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(150);
        });
        hook.rerender({ token: 'tok-3' });
        await act(async () => {
          resolveFirst();
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(reauthTokens).toEqual(['tok-2']);
        await act(async () => {
          await hook.result.current.stop('USER_STOPPED');
          await vi.advanceTimersByTimeAsync(BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS + 500);
        });
        expect(reauthTokens).toEqual(['tok-2']);
        expect(onRevoked).not.toHaveBeenCalled();
        hook.unmount();
      }

      // (f) WSS RATE_LIMITED close falls back to HTTP and schedules bounded WSS upgrade (no immediate bypass)
      {
        installFakeWebcam();
        let onRemoteClose1: ((err: BrowserCameraContinuousStreamError) => void) | undefined;
        const s1 = makeReauthSession({ supportsReauth: true });
        const s2 = makeReauthSession({ supportsReauth: true });
        const openTokens: string[] = [];
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          })),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn(async (_api, tok, _site, _cam, _lease, _sig, onClose) => {
            openTokens.push(tok);
            if (openTokens.length === 1) {
              onRemoteClose1 = onClose;
              return s1.session;
            }
            return s2.session;
          }),
        };
        const hook = mountReauthUplinkHook(client, onRevoked);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(80);
        });
        await act(async () => {
          s1.markClosed();
          onRemoteClose1!(new BrowserCameraContinuousStreamError('RATE_LIMITED', 'too frequent'));
          await Promise.resolve();
        });
        expect(hook.result.current.transportMode).toBe('http-fallback');
        await act(async () => {
          await vi.advanceTimersByTimeAsync(4_999);
        });
        expect(openTokens).toEqual(['tok-1']);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(openTokens).toEqual(['tok-1', 'tok-1']);
        expect(hook.result.current.transportMode).toBe('wss');
        expect(client.start).toHaveBeenCalledTimes(1);
        expect(onRevoked).not.toHaveBeenCalled();
        hook.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores stale aborted session1 reauth settlement even when session2 has an in-flight reauth for the same token string and a queued follow-up', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-07T12:20:00.000Z') });
    try {
      for (const staleOutcome of ['resolve', 'reject'] as const) {
        installFakeWebcam();
        let onRemoteClose1: ((err: BrowserCameraContinuousStreamError) => void) | undefined;
        let signal1: AbortSignal | undefined;
        let resolveS1!: () => void;
        let rejectS1!: (err: Error) => void;
        const s1 = makeReauthSession({
          supportsReauth: true,
          reauth: vi.fn((_tok, signal) => {
            signal1 = signal;
            return new Promise<void>((resolve, reject) => {
              resolveS1 = resolve;
              rejectS1 = reject;
            });
          }),
        });
        const s2ReauthRequests: Array<{
          token: string;
          signal: AbortSignal | undefined;
          resolve: () => void;
        }> = [];
        const s2 = makeReauthSession({
          supportsReauth: true,
          reauth: vi.fn((nextToken, signal) => {
            return new Promise<void>((resolve) => {
              s2ReauthRequests.push({ token: nextToken, signal, resolve });
            });
          }),
        });

        let openCount = 0;
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => ({
            schemaVersion: '1.0.0' as const,
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date(Date.now()).toISOString(),
            leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
            recommendedIntervalMs: 667,
          })),
          stop: vi.fn().mockResolvedValue(undefined),
          openContinuousStream: vi.fn(async (_api, _tok, _site, _cam, _lease, _sig, onClose) => {
            openCount += 1;
            if (openCount === 1) {
              onRemoteClose1 = onClose;
              return s1.session;
            }
            return s2.session;
          }),
        };

        const hook = mountReauthUplinkHook(client, onRevoked);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(80);
        });

        // session1 starts in-flight reauth for 'tok-2', then drops before ACK.
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await Promise.resolve();
        });
        expect(signal1?.aborted).toBe(false);

        await act(async () => {
          s1.markClosed();
          onRemoteClose1!(
            new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'drop'),
          );
          await Promise.resolve();
        });
        expect(signal1?.aborted).toBe(true);
        expect(hook.result.current.transportMode).toBe('http-fallback');

        // Rotate to 'tok-1b' before upgrade reconnect so session2 opens with 'tok-1b'.
        hook.rerender({ token: 'tok-1b' });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(openCount).toBe(2);
        expect(hook.result.current.transportMode).toBe('wss');

        // session2 starts its own in-flight reauth('tok-2'), and 'tok-3' is queued behind it.
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await Promise.resolve();
        });
        expect(s2ReauthRequests.map((r) => r.token)).toEqual(['tok-2']);
        expect(s2ReauthRequests[0]!.signal?.aborted).toBe(false);

        hook.rerender({ token: 'tok-3' });
        await act(async () => {
          await Promise.resolve();
        });

        // Stale session1 reauth('tok-2') finally settles while session2 reauth('tok-2') is pending.
        await act(async () => {
          if (staleOutcome === 'resolve') {
            resolveS1();
          } else {
            rejectS1(new BrowserCameraContinuousStreamError('REVOKED', 'stale session1'));
          }
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(onRevoked).not.toHaveBeenCalled();
        expect(s2.closeSpy).not.toHaveBeenCalled();
        expect(s2ReauthRequests[0]!.signal?.aborted).toBe(false);

        // Newer rotation while session2 'tok-2' is still pending must stay serialized (no concurrent 2nd reauth).
        hook.rerender({ token: 'tok-4' });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(150);
        });
        expect(s2ReauthRequests.map((r) => r.token)).toEqual(['tok-2']);

        // Resolve session2 'tok-2' ACK -> latest queued 'tok-4' fires ONLY after ACK + 1000ms cooldown.
        await act(async () => {
          s2ReauthRequests[0]!.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS - 1);
        });
        expect(s2ReauthRequests.map((r) => r.token)).toEqual(['tok-2']);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(s2ReauthRequests.map((r) => r.token)).toEqual(['tok-2', 'tok-4']);

        await act(async () => {
          s2ReauthRequests[1]!.resolve();
          await Promise.resolve();
        });
        expect(onRevoked).not.toHaveBeenCalled();
        expect(s2.closeSpy).not.toHaveBeenCalled();
        expect(client.start).toHaveBeenCalledTimes(1);
        hook.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains an in-flight slow-WAN HTTP fallback upload before switching to ready WSS without >2s capture gaps, sequence reuse, or concurrent uploaders, and still falls back on later WS loss', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-08T16:40:00.000Z') });
    try {
      installFakeWebcam();
      const delivered: Array<{
        transport: 'http' | 'wss';
        sequence: number;
        capturedAtMs: number;
        startedAtMs: number;
        completedAtMs: number;
      }> = [];
      let abortedHttpUploads = 0;
      let activeHttpUploaders = 0;
      let activeWssUploaders = 0;
      let maxConcurrentTransports = 0;
      let httpCompletedDuringHandoverAtMs: number | null = null;
      let firstWssDispatchedAtMs: number | null = null;
      let wssOnClose: ((err: BrowserCameraContinuousStreamError) => void) | undefined;
      let wssClosed = false;

      const makeWssSession = (): BrowserCameraContinuousStreamSession => ({
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        },
        get closed() {
          return wssClosed;
        },
        closeError: null,
        sendFrame: vi.fn((frame) => {
          const startedAtMs = Date.now();
          if (firstWssDispatchedAtMs === null) {
            firstWssDispatchedAtMs = startedAtMs;
          }
          activeWssUploaders += 1;
          const activeTransportKinds =
            (activeHttpUploaders > 0 ? 1 : 0) + (activeWssUploaders > 0 ? 1 : 0);
          maxConcurrentTransports = Math.max(maxConcurrentTransports, activeTransportKinds);
          return new Promise<
            Awaited<ReturnType<BrowserCameraContinuousStreamSession['sendFrame']>>
          >((resolve) => {
            setTimeout(() => {
              activeWssUploaders = Math.max(0, activeWssUploaders - 1);
              const completedAtMs = Date.now();
              delivered.push({
                transport: 'wss',
                sequence: frame.sequence,
                capturedAtMs: Date.parse(frame.capturedAt),
                startedAtMs,
                completedAtMs,
              });
              resolve({
                type: 'ack' as const,
                v: 1 as const,
                sequence: frame.sequence,
                receivedAt: new Date(completedAtMs).toISOString(),
                recommendedIntervalMs: 67,
              });
            }, 40);
          });
        }),
        close: vi.fn(() => {
          wssClosed = true;
        }),
      });

      let openCalls = 0;
      let readyResolvedAtMs: number | null = null;
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        stop: vi.fn().mockResolvedValue(undefined),
        uploadFrame: vi.fn((_api, _tok, _site, _cam, frame, signal) => {
          const startedAtMs = Date.now();
          activeHttpUploaders += 1;
          const activeTransportKinds =
            (activeHttpUploaders > 0 ? 1 : 0) + (activeWssUploaders > 0 ? 1 : 0);
          maxConcurrentTransports = Math.max(maxConcurrentTransports, activeTransportKinds);
          return new Promise<Awaited<ReturnType<BrowserCameraUplinkClient['uploadFrame']>>>(
            (resolve, reject) => {
              const onAbort = () => {
                clearTimeout(timer);
                abortedHttpUploads += 1;
                activeHttpUploaders = Math.max(0, activeHttpUploaders - 1);
                reject(new DOMException('Aborted', 'AbortError'));
              };
              const timer = setTimeout(() => {
                signal.removeEventListener('abort', onAbort);
                activeHttpUploaders = Math.max(0, activeHttpUploaders - 1);
                const completedAtMs = Date.now();
                if (readyResolvedAtMs !== null && httpCompletedDuringHandoverAtMs === null) {
                  httpCompletedDuringHandoverAtMs = completedAtMs;
                }
                delivered.push({
                  transport: 'http',
                  sequence: frame.sequence,
                  capturedAtMs: Date.parse(frame.capturedAt),
                  startedAtMs,
                  completedAtMs,
                });
                resolve({
                  schemaVersion: '1.0.0' as const,
                  leaseId: LEASE_ID,
                  sequence: frame.sequence,
                  acceptedAt: new Date(completedAtMs).toISOString(),
                  leaseExpiresAt: new Date(completedAtMs + 10_000).toISOString(),
                  width: frame.width,
                  height: frame.height,
                  byteLength: frame.jpegBytes.byteLength,
                });
              }, 1_400);
              signal.addEventListener('abort', onAbort, { once: true });
            },
          );
        }),
        openContinuousStream: vi.fn((_api, _tok, _site, _cam, _lease, signal, onClose) => {
          openCalls += 1;
          if (openCalls === 1) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError(
                'CONTINUOUS_INGEST_UNAVAILABLE',
                'worker still starting',
              ),
            );
          }
          // Delayed WSS ready (+1800ms, mirroring WAN post-connect auth + lease heartbeat + ready)
          return new Promise<BrowserCameraContinuousStreamSession>((resolve, reject) => {
            const onAbort = () => {
              clearTimeout(readyTimer);
              reject(new BrowserCameraContinuousStreamError('CLOSED', 'aborted'));
            };
            const readyTimer = setTimeout(() => {
              signal?.removeEventListener('abort', onAbort);
              readyResolvedAtMs = Date.now();
              wssOnClose = onClose;
              resolve(makeWssSession());
            }, 1_800);
            signal?.addEventListener('abort', onAbort, { once: true });
          });
        }),
      };

      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-1',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
      });
      expect(result.current.transportMode).toBe('http-fallback');

      // Advance through startup HTTP fallback (1.4s WAN RTT), 5s bootstrap probe, 1.8s delayed ready (t=6800ms),
      // bridge HTTP completion (t=7000ms), and initial continuous WSS frames.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_500);
      });

      expect(readyResolvedAtMs).not.toBeNull();
      // Prove exact causality first: every consecutive server-delivered frame across handover must stay <= 2000ms
      const deliveredGapsMs = delivered
        .slice(1)
        .map((frame, idx) => frame.capturedAtMs - delivered[idx]!.capturedAtMs);
      expect(deliveredGapsMs.length).toBeGreaterThanOrEqual(5);
      expect(Math.max(...deliveredGapsMs)).toBeLessThanOrEqual(2_000);
      expect(Math.min(...deliveredGapsMs)).toBeGreaterThanOrEqual(0);
      expect(abortedHttpUploads).toBe(0);
      expect(maxConcurrentTransports).toBe(1);
      expect(result.current.transportMode).toBe('wss');

      const httpDelivered = delivered.filter((frame) => frame.transport === 'http');
      const wssDelivered = delivered.filter((frame) => frame.transport === 'wss');
      expect(httpDelivered.length).toBeGreaterThanOrEqual(5);
      expect(wssDelivered.length).toBeGreaterThanOrEqual(3);

      // First WSS frame starts immediately after the in-flight HTTP bridge frame completes (no gratuitous silence)
      expect(httpCompletedDuringHandoverAtMs).not.toBeNull();
      expect(firstWssDispatchedAtMs).not.toBeNull();
      expect(firstWssDispatchedAtMs!).toBeGreaterThanOrEqual(httpCompletedDuringHandoverAtMs!);
      expect(firstWssDispatchedAtMs! - httpCompletedDuringHandoverAtMs!).toBeLessThanOrEqual(50);

      // Strictly contiguous monotonic sequences (no dropped bridge frame, no sequence reuse) and <= 2000ms capture gap
      for (let i = 1; i < delivered.length; i += 1) {
        expect(delivered[i]!.sequence).toBe(delivered[i - 1]!.sequence + 1);
        const captureGapMs = delivered[i]!.capturedAtMs - delivered[i - 1]!.capturedAtMs;
        expect(captureGapMs).toBeGreaterThanOrEqual(0);
        expect(captureGapMs).toBeLessThanOrEqual(2_000);
      }

      // No extra HTTP uploads while WSS stays active
      const httpCountAfterHandover = httpDelivered.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      expect(delivered.filter((frame) => frame.transport === 'http').length).toBe(
        httpCountAfterHandover,
      );

      // Post-handover WS disconnect cleanly falls back to HTTP with strictly higher sequence & monotonic capturedAt
      const lastWssBeforeDrop = delivered[delivered.length - 1]!;
      await act(async () => {
        wssClosed = true;
        wssOnClose!(
          new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'ws dropped'),
        );
        await vi.advanceTimersByTimeAsync(1_500);
      });
      expect(result.current.transportMode).toBe('http-fallback');
      const postDropHttp = delivered.filter(
        (frame) => frame.transport === 'http' && frame.sequence > lastWssBeforeDrop.sequence,
      );
      expect(postDropHttp.length).toBeGreaterThanOrEqual(1);
      expect(postDropHttp[0]!.capturedAtMs).toBeGreaterThanOrEqual(lastWssBeforeDrop.capturedAtMs);
      expect(maxConcurrentTransports).toBe(1);

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents concurrent HTTP+WSS uploaders when server commits an in-flight HTTP frame and preserves monotonic capturedAt across backward clock steps at handover', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-01T12:00:00.000Z') });
    try {
      installFakeWebcam();
      let resolveInFlightHttp!: () => void;
      let httpSignal: AbortSignal | undefined;
      let httpCommitActive = false;
      let overlapObserved = false;
      const recorded: Array<{ transport: 'http' | 'wss'; sequence: number; capturedAtMs: number }> =
        [];

      let wssClosed = false;
      const wssSession: BrowserCameraContinuousStreamSession = {
        ready: {
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 67,
        },
        get closed() {
          return wssClosed;
        },
        closeError: null,
        sendFrame: vi.fn(async (frame) => {
          if (httpCommitActive) {
            overlapObserved = true;
          }
          recorded.push({
            transport: 'wss',
            sequence: frame.sequence,
            capturedAtMs: Date.parse(frame.capturedAt),
          });
          return {
            type: 'ack' as const,
            v: 1 as const,
            sequence: frame.sequence,
            receivedAt: new Date(Date.now()).toISOString(),
            recommendedIntervalMs: 67,
          };
        }),
        close: vi.fn(() => {
          wssClosed = true;
        }),
      };

      let openCalls = 0;
      let resolveWssReady!: (session: BrowserCameraContinuousStreamSession) => void;
      let httpUploadCount = 0;
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeLeaseStart()),
        stop: vi.fn().mockResolvedValue(undefined),
        uploadFrame: vi.fn((_api, _tok, _site, _cam, frame, signal) => {
          httpUploadCount += 1;
          if (httpUploadCount < 8) {
            recorded.push({
              transport: 'http',
              sequence: frame.sequence,
              capturedAtMs: Date.parse(frame.capturedAt),
            });
            return Promise.resolve({
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date(Date.now()).toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
            });
          }
          // Frame 8 starts at t=4669ms (331ms elapsed at t=5000ms WSS ready — fresh bridge frame)
          httpSignal = signal;
          httpCommitActive = true;
          const frame8CapturedAtMs = Date.parse(frame.capturedAt);
          return new Promise<Awaited<ReturnType<BrowserCameraUplinkClient['uploadFrame']>>>(
            (resolve) => {
              resolveInFlightHttp = () => {
                httpCommitActive = false;
                recorded.push({
                  transport: 'http',
                  sequence: frame.sequence,
                  capturedAtMs: frame8CapturedAtMs,
                });
                resolve({
                  schemaVersion: '1.0.0' as const,
                  leaseId: LEASE_ID,
                  sequence: frame.sequence,
                  acceptedAt: new Date(Date.now()).toISOString(),
                  leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
                  width: frame.width,
                  height: frame.height,
                  byteLength: frame.jpegBytes.byteLength,
                });
              };
            },
          );
        }),
        openContinuousStream: vi.fn(() => {
          openCalls += 1;
          if (openCalls === 1) {
            return Promise.reject(
              new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'booting'),
            );
          }
          return new Promise<BrowserCameraContinuousStreamSession>((resolve) => {
            resolveWssReady = resolve;
          });
        }),
      };

      const { result, unmount } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.smartsite.test',
          token: 'tok-1',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder: vi.fn().mockResolvedValue({
            width: 320,
            height: 240,
            jpegBytes: SAMPLE_JPEG,
          }),
        }),
      );

      result.current.videoRef.current = document.createElement('video');
      await act(async () => {
        await result.current.start();
        // Frames 1..7 complete on 667ms cadence; frame 8 starts at t=4669ms and is still in flight at t=5000ms WSS probe
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(httpUploadCount).toBe(8);
      expect(httpCommitActive).toBe(true);

      // WSS ready arrives while HTTP frame 8 is committing; step wall-clock strictly behind frame 8's capturedAt (t=4669ms -> t=4400ms)
      vi.setSystemTime(Date.now() - 600);
      await act(async () => {
        resolveWssReady(wssSession);
        await Promise.resolve();
        await Promise.resolve();
      });

      // Must NOT overlap HTTP commit with WSS sendFrame and must NOT abort in-flight HTTP frame 8
      expect(overlapObserved).toBe(false);
      expect(httpSignal?.aborted).toBe(false);
      expect(wssSession.sendFrame).not.toHaveBeenCalled();

      // Once HTTP frame 8 commits, WSS immediately takes over with strictly monotonic sequence and elapsed time independent of wall-clock rollback
      await act(async () => {
        resolveInFlightHttp();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(overlapObserved).toBe(false);
      expect(result.current.transportMode).toBe('wss');
      expect(result.current.framesUploaded).toBeGreaterThanOrEqual(9);
      const httpFrames = recorded.filter((item) => item.transport === 'http');
      const wssFrames = recorded.filter((item) => item.transport === 'wss');
      expect(httpFrames.map((item) => item.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(wssFrames[0]!.sequence).toBe(9);
      expect(wssFrames[0]!.capturedAtMs).toBeGreaterThan(httpFrames[7]!.capturedAtMs);
      expect(wssFrames[0]!.capturedAtMs).toBe(Date.parse('2026-12-01T12:00:05.000Z'));
      expect(wssFrames[0]!.capturedAtMs).toBeGreaterThan(Date.now());
      expect(httpUploadCount).toBe(8);

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails closed immediately on stop, REVOKED, or scope change during handover drain and resumes HTTP cleanly on transient WSS drop during drain', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-08T16:50:00.000Z') });
    try {
      const setupPendingHandover = async () => {
        const { track } = installFakeWebcam();
        let httpUploadCalls = 0;
        let inFlightHttpSignal: AbortSignal | undefined;
        let resolveInFlightHttp!: () => void;
        let rejectInFlightHttp!: (err: Error) => void;
        let openCalls = 0;
        let wssOnClose: ((err: BrowserCameraContinuousStreamError) => void) | undefined;
        let pendingSessionClosed = false;
        const pendingSessionClose = vi.fn(() => {
          pendingSessionClosed = true;
        });
        const pendingSendFrame = vi.fn(async (frame: { sequence: number }) => ({
          type: 'ack' as const,
          v: 1 as const,
          sequence: frame.sequence,
          receivedAt: new Date(Date.now()).toISOString(),
          recommendedIntervalMs: 67,
        }));
        const pendingSession: BrowserCameraContinuousStreamSession = {
          ready: {
            type: 'ready',
            v: 1,
            leaseId: LEASE_ID,
            maxFrameBytes: 130_000,
            targetIntervalMs: 67,
          },
          get closed() {
            return pendingSessionClosed;
          },
          closeError: null,
          sendFrame: pendingSendFrame,
          close: pendingSessionClose,
        };
        let recoveredClosed = false;
        const recoveredSendFrame = vi.fn(async (frame: { sequence: number }) => ({
          type: 'ack' as const,
          v: 1 as const,
          sequence: frame.sequence,
          receivedAt: new Date(Date.now()).toISOString(),
          recommendedIntervalMs: 67,
        }));
        const recoveredSession: BrowserCameraContinuousStreamSession = {
          ready: {
            type: 'ready',
            v: 1,
            leaseId: LEASE_ID,
            maxFrameBytes: 130_000,
            targetIntervalMs: 67,
          },
          get closed() {
            return recoveredClosed;
          },
          closeError: null,
          sendFrame: recoveredSendFrame,
          close: vi.fn(() => {
            recoveredClosed = true;
          }),
        };

        const httpSeqs: number[] = [];
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          stop: vi.fn().mockResolvedValue(undefined),
          uploadFrame: vi.fn((_api, _tok, _site, _cam, frame, signal) => {
            httpUploadCalls += 1;
            if (httpUploadCalls === 8) {
              inFlightHttpSignal = signal;
              return new Promise<Awaited<ReturnType<BrowserCameraUplinkClient['uploadFrame']>>>(
                (resolve, reject) => {
                  resolveInFlightHttp = () => {
                    httpSeqs.push(frame.sequence);
                    resolve({
                      schemaVersion: '1.0.0' as const,
                      leaseId: LEASE_ID,
                      sequence: frame.sequence,
                      acceptedAt: new Date(Date.now()).toISOString(),
                      leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
                      width: frame.width,
                      height: frame.height,
                      byteLength: frame.jpegBytes.byteLength,
                    });
                  };
                  rejectInFlightHttp = reject;
                  signal.addEventListener(
                    'abort',
                    () => reject(new DOMException('Aborted', 'AbortError')),
                    { once: true },
                  );
                },
              );
            }
            httpSeqs.push(frame.sequence);
            return Promise.resolve({
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date(Date.now()).toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
            });
          }),
          openContinuousStream: vi.fn((_api, _tok, _site, _cam, _lease, _signal, onClose) => {
            openCalls += 1;
            if (openCalls === 1) {
              return Promise.reject(
                new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'boot'),
              );
            }
            if (openCalls === 2) {
              wssOnClose = onClose;
              return Promise.resolve(pendingSession);
            }
            return Promise.resolve(recoveredSession);
          }),
        };

        const rendered = renderHook(
          (props: { cameraId: string }) =>
            useBrowserCameraUplink({
              apiUrl: 'https://api.smartsite.test',
              token: 'tok-1',
              siteId: SITE_ID,
              cameraId: props.cameraId,
              supported: true,
              canWrite: true,
              cameraInactive: false,
              onRevoked,
              client,
              frameEncoder: vi.fn().mockResolvedValue({
                width: 320,
                height: 240,
                jpegBytes: SAMPLE_JPEG,
              }),
            }),
          { initialProps: { cameraId: CAMERA_ID } },
        );
        rendered.result.current.videoRef.current = document.createElement('video');
        await act(async () => {
          await rendered.result.current.start();
          // Frames 1..7 complete on 667ms cadence; frame 8 starts at t=4669ms and is still in flight at t=5000ms WSS probe
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(openCalls).toBe(2);
        expect(inFlightHttpSignal?.aborted).toBe(false);
        expect(pendingSendFrame).not.toHaveBeenCalled();

        return {
          ...rendered,
          track,
          client,
          onRevoked,
          httpSeqs,
          pendingSessionClose,
          pendingSendFrame,
          recoveredSendFrame,
          getHttpSignal: () => inFlightHttpSignal,
          getWssOnClose: () => wssOnClose,
          markPendingClosed: () => {
            pendingSessionClosed = true;
          },
          resolveInFlightHttp: () => resolveInFlightHttp(),
          rejectInFlightHttp: (err: Error) => rejectInFlightHttp(err),
        };
      };

      // (a) Explicit stop during handover drain aborts HTTP, closes pending WSS, emits 0 WSS/HTTP frames
      {
        const ctx = await setupPendingHandover();
        await act(async () => {
          await ctx.result.current.stop('USER_STOPPED');
          await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(ctx.getHttpSignal()?.aborted).toBe(true);
        expect(ctx.pendingSessionClose).toHaveBeenCalled();
        expect(ctx.pendingSendFrame).not.toHaveBeenCalled();
        expect(ctx.httpSeqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(ctx.client.stop).toHaveBeenCalledTimes(1);
        ctx.unmount();
      }

      // (b) Terminal REVOKED on pending WSS during drain fails closed immediately & aborts HTTP
      {
        const ctx = await setupPendingHandover();
        await act(async () => {
          ctx.markPendingClosed();
          ctx.getWssOnClose()?.(
            new BrowserCameraContinuousStreamError('REVOKED', 'revoked during handover'),
          );
          await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(ctx.getHttpSignal()?.aborted).toBe(true);
        expect(ctx.pendingSessionClose).toHaveBeenCalled();
        expect(ctx.pendingSendFrame).not.toHaveBeenCalled();
        expect(ctx.onRevoked).toHaveBeenCalledTimes(1);
        expect(ctx.track.stop).toHaveBeenCalled();
        expect(ctx.result.current.phase).toBe('revoked');
        expect(ctx.httpSeqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
        ctx.unmount();
      }

      // (c) Scope change (cameraId changes) and direct unmount during drain abort HTTP, close pending WSS, 0 cross-session frames
      {
        const ctx = await setupPendingHandover();
        ctx.rerender({ cameraId: '44444444-4444-4444-8444-444444444444' });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(ctx.getHttpSignal()?.aborted).toBe(true);
        expect(ctx.pendingSessionClose).toHaveBeenCalled();
        expect(ctx.pendingSendFrame).not.toHaveBeenCalled();
        expect(ctx.httpSeqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
        ctx.unmount();
      }
      {
        const ctx = await setupPendingHandover();
        ctx.unmount();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_000);
        });
        expect(ctx.getHttpSignal()?.aborted).toBe(true);
        expect(ctx.pendingSessionClose).toHaveBeenCalled();
        expect(ctx.pendingSendFrame).not.toHaveBeenCalled();
        expect(ctx.httpSeqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
      }

      // (d) Transient WSS close during drain does NOT abort in-flight HTTP, resumes HTTP fallback immediately, and upgrades on retry
      {
        const ctx = await setupPendingHandover();
        await act(async () => {
          ctx.markPendingClosed();
          ctx.getWssOnClose()?.(
            new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'dropped'),
          );
          await Promise.resolve();
        });
        expect(ctx.getHttpSignal()?.aborted).toBe(false);
        expect(ctx.pendingSessionClose).toHaveBeenCalled();
        expect(ctx.onRevoked).not.toHaveBeenCalled();
        expect(ctx.result.current.transportMode).toBe('http-fallback');

        // Advance past 667ms interval from frame 8 start (4669ms -> 5500ms) before frame 8 completes -> resumes immediately (Web #476)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
          ctx.resolveInFlightHttp();
          await vi.advanceTimersByTimeAsync(100);
        });
        expect(ctx.httpSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(ctx.pendingSendFrame).not.toHaveBeenCalled();

        // Next scheduled 5s probe connects recoveredSession with strictly higher monotonic sequence
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_100);
        });
        expect(ctx.result.current.transportMode).toBe('wss');
        expect(ctx.recoveredSendFrame).toHaveBeenCalled();
        const firstRecoveredSeq = (ctx.recoveredSendFrame.mock.calls[0]![0] as { sequence: number })
          .sequence;
        expect(firstRecoveredSeq).toBeGreaterThan(Math.max(...ctx.httpSeqs));
        ctx.unmount();
      }

      // (e) Token rotation during handover drain on a reauth-capable WSS session runs in-band reauth after HTTP drains with zero duplicate probes
      {
        installFakeWebcam();
        let httpCalls = 0;
        let httpSignal: AbortSignal | undefined;
        let resolveHttp8!: () => void;
        const reauthTokens: string[] = [];
        const wssSeqs: number[] = [];
        const reauthSession = makeReauthSession({
          supportsReauth: true,
          sentSeqs: wssSeqs,
          reauth: vi.fn(async (nextTok) => {
            reauthTokens.push(nextTok);
          }),
        });
        let openCalls = 0;
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          stop: vi.fn().mockResolvedValue(undefined),
          uploadFrame: vi.fn((_api, _tok, _site, _cam, frame, signal) => {
            httpCalls += 1;
            if (httpCalls === 8) {
              httpSignal = signal;
              return new Promise<Awaited<ReturnType<BrowserCameraUplinkClient['uploadFrame']>>>(
                (resolve) => {
                  resolveHttp8 = () =>
                    resolve({
                      schemaVersion: '1.0.0' as const,
                      leaseId: LEASE_ID,
                      sequence: frame.sequence,
                      acceptedAt: new Date(Date.now()).toISOString(),
                      leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
                      width: frame.width,
                      height: frame.height,
                      byteLength: frame.jpegBytes.byteLength,
                    });
                },
              );
            }
            return Promise.resolve({
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date(Date.now()).toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
            });
          }),
          openContinuousStream: vi.fn(() => {
            openCalls += 1;
            if (openCalls === 1) {
              return Promise.reject(
                new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'boot'),
              );
            }
            return Promise.resolve(reauthSession.session);
          }),
        };

        const hook = mountReauthUplinkHook(client);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(openCalls).toBe(2);
        expect(httpSignal?.aborted).toBe(false);

        // Rotate tok-1 -> tok-2 while HTTP seq=8 is draining
        hook.rerender({ token: 'tok-2' });
        await act(async () => {
          await Promise.resolve();
        });
        expect(openCalls).toBe(2);
        expect(httpSignal?.aborted).toBe(false);
        expect(reauthSession.closeSpy).not.toHaveBeenCalled();

        // HTTP seq=8 completes -> WSS takes over with seq=9 and reauths in-band with tok-2
        await act(async () => {
          resolveHttp8();
          await vi.advanceTimersByTimeAsync(100);
        });
        expect(hook.result.current.transportMode).toBe('wss');
        expect(openCalls).toBe(2);
        expect(reauthTokens).toEqual(['tok-2']);
        expect(wssSeqs[0]).toBe(9);
        hook.unmount();
      }

      // (f) If WSS becomes ready while HTTP fallback is still encoding (before uploadFrame), yield directly to WSS without launching a new HTTP POST
      {
        installFakeWebcam();
        let encodeCalls = 0;
        let resolveSlowEncode8!: (frame: {
          width: number;
          height: number;
          jpegBytes: Uint8Array;
        }) => void;
        const frameEncoder = vi.fn(() => {
          encodeCalls += 1;
          if (encodeCalls === 8) {
            return new Promise<{ width: number; height: number; jpegBytes: Uint8Array }>(
              (resolve) => {
                resolveSlowEncode8 = resolve;
              },
            );
          }
          return Promise.resolve({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG });
        });
        const httpSeqs: number[] = [];
        const wssSeqs: number[] = [];
        const wssRec = makeReauthSession({ sentSeqs: wssSeqs });
        let openCalls = 0;
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          stop: vi.fn().mockResolvedValue(undefined),
          uploadFrame: vi.fn(async (_api, _tok, _site, _cam, frame) => {
            httpSeqs.push(frame.sequence);
            return {
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date(Date.now()).toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
            };
          }),
          openContinuousStream: vi.fn(() => {
            openCalls += 1;
            if (openCalls === 1) {
              return Promise.reject(
                new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'boot'),
              );
            }
            return Promise.resolve(wssRec.session);
          }),
        };

        const { result, unmount } = renderHook(() =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: 'tok-1',
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked: vi.fn(),
            client,
            frameEncoder,
          }),
        );
        result.current.videoRef.current = document.createElement('video');
        await act(async () => {
          await result.current.start();
          // Frames 1..7 upload on 667ms cadence; frame 8 starts encoding at t=4669ms and is still encoding at t=5000ms WSS probe
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(httpSeqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(encodeCalls).toBe(8);

        // Slow HTTP encode #8 resolves -> skips HTTP uploadFrame and immediately yields seq=8 to WSS
        await act(async () => {
          resolveSlowEncode8({ width: 320, height: 240, jpegBytes: SAMPLE_JPEG });
          await vi.advanceTimersByTimeAsync(100);
        });
        expect(httpSeqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(result.current.transportMode).toBe('wss');
        expect(wssSeqs[0]).toBe(8);
        unmount();
      }

      // (g) HTTP 401 refresh during drain on a legacy (non-reauth) WSS session keeps HTTP fallback alive with zero leaked countMissedSlot drops while rotated WSS reconnects
      {
        installFakeWebcam();
        let httpCalls = 0;
        let rejectHttp8Unauthorized!: (err: Error) => void;
        const httpUploads: Array<{ token: string; sequence: number }> = [];
        const legacySession = makeReauthSession({});
        const rotatedWssSeqs: number[] = [];
        const rotatedSession = makeReauthSession({ sentSeqs: rotatedWssSeqs });
        let openCalls = 0;
        let resolveRotatedWss!: (session: BrowserCameraContinuousStreamSession) => void;
        const refreshAccessToken = vi.fn().mockResolvedValue('tok-2');
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          stop: vi.fn().mockResolvedValue(undefined),
          uploadFrame: vi.fn((_api, tok, _site, _cam, frame) => {
            httpCalls += 1;
            if (httpCalls === 8) {
              return new Promise<Awaited<ReturnType<BrowserCameraUplinkClient['uploadFrame']>>>(
                (_resolve, reject) => {
                  rejectHttp8Unauthorized = reject;
                },
              );
            }
            httpUploads.push({ token: tok, sequence: frame.sequence });
            return Promise.resolve({
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date(Date.now()).toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
            });
          }),
          openContinuousStream: vi.fn((_api, tok) => {
            openCalls += 1;
            if (openCalls === 1) {
              return Promise.reject(
                new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'boot'),
              );
            }
            if (openCalls === 2) {
              return Promise.resolve(legacySession.session);
            }
            expect(tok).toBe('tok-2');
            return new Promise<BrowserCameraContinuousStreamSession>((resolve) => {
              resolveRotatedWss = resolve;
            });
          }),
        };

        const hook = mountReauthUplinkHook(client, vi.fn(), refreshAccessToken);
        await act(async () => {
          await hook.result.current.start();
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(openCalls).toBe(2);

        // HTTP seq=8 fails with 401 during drain -> refresh returns tok-2 -> legacy tok-1 WSS closes and probes with tok-2
        const dropsBefore401 = hook.result.current.framesDropped;
        await act(async () => {
          rejectHttp8Unauthorized(new BrowserCameraUplinkError(401, 'UNAUTHORIZED'));
          await vi.advanceTimersByTimeAsync(2_200);
        });
        expect(refreshAccessToken).toHaveBeenCalledTimes(1);
        expect(legacySession.closeSpy).toHaveBeenCalledTimes(1);
        expect(openCalls).toBe(3);
        expect(hook.result.current.transportMode).toBe('http-fallback');
        // HTTP fallback loop MUST stay alive with tok-2 uploads and ZERO leaked countMissedSlot drops while rotated WSS connects
        const postRefreshHttp = httpUploads.filter((u) => u.token === 'tok-2');
        expect(postRefreshHttp.length).toBeGreaterThanOrEqual(2);
        expect(hook.result.current.framesDropped).toBe(dropsBefore401);

        // Rotated WSS resolves -> takes over cleanly with strictly higher monotonic sequence
        const lastHttpSeq = httpUploads[httpUploads.length - 1]!.sequence;
        await act(async () => {
          resolveRotatedWss(rotatedSession.session);
          await vi.advanceTimersByTimeAsync(150);
        });
        expect(hook.result.current.transportMode).toBe('wss');
        expect(rotatedWssSeqs[0]).toBeGreaterThan(lastHttpSeq);
        hook.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds handover drain for a stalled HTTP upload at 1800ms and fences stale HTTP 409/401/200 settlements so they cannot kill, revoke, or regress live WSS', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-08T16:55:00.000Z') });
    try {
      for (const staleOutcome of [
        {
          kind: 'error' as const,
          error: new BrowserCameraUplinkError(409, 'HTTP_ERROR', 'sequence must strictly increase'),
        },
        {
          kind: 'error' as const,
          error: new BrowserCameraUplinkError(401, 'UNAUTHORIZED', 'stale token'),
        },
        { kind: 'late200' as const },
      ]) {
        const { track } = installFakeWebcam();
        let httpCalls = 0;
        let stalledHttpSignal: AbortSignal | undefined;
        let resolveStalledHttpLate!: (
          receipt: Awaited<ReturnType<BrowserCameraUplinkClient['uploadFrame']>>,
        ) => void;
        let rejectStalledHttpLate!: (err: Error) => void;
        const wssSeqs: number[] = [];
        const wssRec = makeReauthSession({ sentSeqs: wssSeqs });
        let openCalls = 0;
        const onRevoked = vi.fn();

        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          stop: vi.fn().mockResolvedValue(undefined),
          uploadFrame: vi.fn((_api, _tok, _site, _cam, frame, signal) => {
            httpCalls += 1;
            if (httpCalls === 8) {
              // Stalled HTTP frame 8 starts at t=4669ms and ignores client abort (e.g., server responds late with 409/401/200)
              stalledHttpSignal = signal;
              return new Promise<Awaited<ReturnType<BrowserCameraUplinkClient['uploadFrame']>>>(
                (resolve, reject) => {
                  resolveStalledHttpLate = resolve;
                  rejectStalledHttpLate = reject;
                },
              );
            }
            return Promise.resolve({
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: frame.sequence,
              acceptedAt: new Date(Date.now()).toISOString(),
              leaseExpiresAt: new Date(Date.now() + 10_000).toISOString(),
              width: frame.width,
              height: frame.height,
              byteLength: frame.jpegBytes.byteLength,
            });
          }),
          openContinuousStream: vi.fn(() => {
            openCalls += 1;
            if (openCalls === 1) {
              return Promise.reject(
                new BrowserCameraContinuousStreamError('CONTINUOUS_INGEST_UNAVAILABLE', 'boot'),
              );
            }
            return Promise.resolve(wssRec.session);
          }),
        };

        const { result, unmount } = renderHook(() =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: 'tok-1',
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 320,
              height: 240,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        );
        result.current.videoRef.current = document.createElement('video');

        await act(async () => {
          await result.current.start();
          // Frame 8 starts at t=4669ms; WSS probe #2 becomes ready at t=5000ms (remaining drain budget = 1469ms -> t=6469ms)
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(openCalls).toBe(2);
        expect(stalledHttpSignal?.aborted).toBe(false);
        expect(wssSeqs).toEqual([]);

        // Just before bounded deadline (t=6468ms): still draining cleanly
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_460);
        });
        expect(stalledHttpSignal?.aborted).toBe(false);
        expect(wssSeqs).toEqual([]);

        // Crossing 1800ms bounded drain deadline: aborts stalled HTTP and immediately starts fresh WSS
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100);
        });
        expect(stalledHttpSignal?.aborted).toBe(true);
        expect(result.current.transportMode).toBe('wss');
        expect(wssSeqs.length).toBeGreaterThanOrEqual(1);
        expect(wssSeqs[0]).toBe(9);

        // Late HTTP 409/401/200 arriving AFTER WSS is live MUST be fenced and NEVER kill, revoke, or regress live WSS
        const seqCountBeforeLate = wssSeqs.length;
        const framesUploadedBeforeLate = result.current.framesUploaded;
        const lastAcceptedAtBeforeLate = result.current.lastAcceptedAt;
        await act(async () => {
          if (staleOutcome.kind === 'error') {
            rejectStalledHttpLate(staleOutcome.error);
          } else {
            resolveStalledHttpLate({
              schemaVersion: '1.0.0' as const,
              leaseId: LEASE_ID,
              sequence: 8,
              acceptedAt: '2026-12-08T16:55:00.000Z',
              leaseExpiresAt: '2026-12-08T16:55:10.000Z',
              width: 320,
              height: 240,
              byteLength: SAMPLE_JPEG.byteLength,
            });
          }
          await vi.advanceTimersByTimeAsync(200);
        });
        expect(result.current.phase).toBe('uploading');
        expect(result.current.transportMode).toBe('wss');
        expect(result.current.issue).toBeNull();
        expect(result.current.framesUploaded).toBeGreaterThanOrEqual(framesUploadedBeforeLate);
        expect(result.current.lastAcceptedAt).not.toBe('2026-12-08T16:55:00.000Z');
        if (lastAcceptedAtBeforeLate) {
          expect(Date.parse(result.current.lastAcceptedAt!)).toBeGreaterThanOrEqual(
            Date.parse(lastAcceptedAtBeforeLate),
          );
        }
        expect(wssRec.closeSpy).not.toHaveBeenCalled();
        expect(client.stop).not.toHaveBeenCalled();
        expect(onRevoked).not.toHaveBeenCalled();
        expect(track.stop).not.toHaveBeenCalled();
        expect(wssSeqs.length).toBeGreaterThan(seqCountBeforeLate);

        unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('tears down cleanly with issue VIEW_DIMENSIONS_CHANGED on WSS mid-stream and handshake rejections without LEASE_HELD, HTTP fallback, or retry loops', async () => {
    vi.useFakeTimers();
    try {
      for (const stage of ['handshake', 'mid-stream'] as const) {
        const { track } = installFakeWebcam();
        let openCalls = 0;
        const closeSpy = vi.fn();
        const uploadFrame = vi.fn();
        const stop = vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0' as const,
          leaseId: LEASE_ID,
          state: 'STOPPED' as const,
          stoppedAt: '2026-12-09T05:30:05.000Z',
        });
        const onRevoked = vi.fn();
        const client: BrowserCameraUplinkClient = {
          status: vi.fn(),
          start: vi.fn().mockResolvedValue(makeLeaseStart()),
          uploadFrame,
          stop,
          openContinuousStream: vi
            .fn()
            .mockImplementation(async (_a, _t, _s, _c, _l, _sig, onClose) => {
              openCalls += 1;
              if (stage === 'handshake') {
                throw new BrowserCameraContinuousStreamError(
                  'VIEW_DIMENSIONS_CHANGED',
                  'Frame dimensions changed',
                );
              }
              let closed = false;
              const err = new BrowserCameraContinuousStreamError(
                'VIEW_DIMENSIONS_CHANGED',
                'Frame dimensions changed from 640x480 to 270x480',
              );
              const session: BrowserCameraContinuousStreamSession = {
                ready: {
                  type: 'ready',
                  v: 1,
                  leaseId: LEASE_ID,
                  maxFrameBytes: 130_000,
                  targetIntervalMs: 33,
                },
                get closed() {
                  return closed;
                },
                get closeError() {
                  return closed ? err : null;
                },
                sendFrame: vi.fn().mockImplementation(() => {
                  closed = true;
                  onClose?.(err);
                  return Promise.reject(err);
                }),
                close: () => {
                  closed = true;
                  closeSpy();
                },
              };
              return session;
            }),
        };

        const { result, unmount } = renderHook(() =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.smartsite.test',
            token: 'tok-view-dim',
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked,
            client,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 270,
              height: 480,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        );
        result.current.videoRef.current = document.createElement('video');

        await act(async () => {
          await result.current.start();
          await vi.advanceTimersByTimeAsync(100);
        });

        expect(result.current.phase).toBe('error');
        expect(result.current.issue).toBe('VIEW_DIMENSIONS_CHANGED');
        expect(result.current.transportMode).toBe('idle');
        expect(track.stop).toHaveBeenCalledTimes(1);
        expect(stop).toHaveBeenCalledWith(
          'https://api.smartsite.test',
          'tok-view-dim',
          SITE_ID,
          CAMERA_ID,
          { leaseId: LEASE_ID, reason: 'CLIENT_ERROR' },
          { keepalive: false },
        );
        expect(onRevoked).not.toHaveBeenCalled();

        // Advance time well past bootstrap/backoff retry intervals -> MUST NOT fall back to HTTP or reconnect WSS
        await act(async () => {
          await vi.advanceTimersByTimeAsync(35_000);
        });
        expect(uploadFrame).not.toHaveBeenCalled();
        expect(openCalls).toBe(1);
        expect(result.current.phase).toBe('error');
        expect(result.current.issue).toBe('VIEW_DIMENSIONS_CHANGED');

        unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
