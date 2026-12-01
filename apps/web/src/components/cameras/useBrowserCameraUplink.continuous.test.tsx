// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserCameraContinuousStreamError,
  type BrowserCameraContinuousStreamSession,
  type BrowserCameraUplinkClient,
} from '@smartsite/api-client';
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
    unmount();
  });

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
});
