// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BrowserCameraUplinkClient,
  CameraSourceClient,
  SourceHost,
} from '@smartsite/api-client';
import type { BrowserCameraUplinkStatusResponse } from '@smartsite/contracts/browser-camera-uplink';
import { BrowserCameraUplinkError } from '@smartsite/api-client';
import i18n from '../../i18n';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import { useBrowserCameraUplink } from './useBrowserCameraUplink';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SITE_ID = '99999999-9999-4999-8999-999999999999';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_CAMERA_ID = '88888888-8888-4888-8888-888888888888';
const LEASE_ID = '33333333-3333-4333-8333-333333333333';
const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function makeHost(browserCameraSupported = false): SourceHost {
  return {
    id: 'host-a',
    label: 'Site Edge A',
    available: true,
    capabilities: {
      sourceKinds: ['WEBCAM', 'RTSP', 'VIDEO'],
      webcams: [{ id: 'webcam0', label: 'USB Cam 0' }],
      videos: [{ id: 'demo1', label: 'Demo clip' }],
      browserCameraSupported,
      applySupported: true,
      configurationResumeSupported: false,
      sourceRevision: 1,
    },
  };
}

function makeStatusResponse(
  supported: boolean,
  overrides: Partial<BrowserCameraUplinkStatusResponse> = {},
): BrowserCameraUplinkStatusResponse {
  return {
    schemaVersion: '1.0.0',
    supported,
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    state: 'IDLE',
    activeLeaseId: null,
    ownedByCurrentUser: false,
    lastSequence: null,
    lastFrameCapturedAt: null,
    leaseExpiresAt: null,
    width: null,
    height: null,
    ...overrides,
  };
}

function makeFakeStream() {
  const listeners = new Map<string, Set<() => void>>();
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'local-cam-1' }),
    addEventListener: vi.fn((event: string, cb: () => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(cb);
      listeners.set(event, set);
    }),
    removeEventListener: vi.fn((event: string, cb: () => void) => {
      listeners.get(event)?.delete(cb);
    }),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  return {
    stream,
    track,
    triggerEnded: () => {
      listeners.get('ended')?.forEach((cb) => cb());
    },
  };
}

function makeStartResponse(overrides: Partial<{ recommendedIntervalMs: number }> = {}) {
  return {
    schemaVersion: '1.0.0' as const,
    leaseId: LEASE_ID,
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    state: 'ACTIVE' as const,
    leaseExpiresAt: '2026-11-26T12:00:15.000Z',
    maxFrameBytes: 130_000,
    maxWidth: 640,
    maxHeight: 480,
    recommendedIntervalMs: overrides.recommendedIntervalMs ?? 667,
  };
}

function renderPanel(options: {
  browserCameraSupported: boolean;
  hostBrowserCapability?: boolean;
  hosts?: SourceHost[];
  cameraStatus?: 'ACTIVE' | 'INACTIVE';
  uplinkClient?: BrowserCameraUplinkClient;
  onUnauthorized?: () => void;
  onOpenRegions?: () => void;
  encodeFrame?: () => Promise<{ width: number; height: number; jpegBytes: Uint8Array }>;
  queryClient?: QueryClient;
  setupKey?: readonly unknown[];
  siteId?: string;
  cameraId?: string;
}) {
  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const targetSiteId = options.siteId ?? SITE_ID;
  const targetCameraId = options.cameraId ?? CAMERA_ID;
  const sourceClient: CameraSourceClient = {
    hosts: vi
      .fn()
      .mockResolvedValue(options.hosts ?? [makeHost(options.hostBrowserCapability ?? false)]),
    probe: vi.fn(),
  };
  const resolvedUplinkClient: BrowserCameraUplinkClient = options.uplinkClient ?? {
    status: vi.fn().mockResolvedValue(
      makeStatusResponse(options.browserCameraSupported, {
        siteId: targetSiteId,
        cameraId: targetCameraId,
      }),
    ),
    start: vi.fn(),
    uploadFrame: vi.fn(),
    stop: vi.fn(),
  };
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={targetSiteId}
          camera={{
            id: targetCameraId,
            name: 'Cổng chính A',
            configurationVersion: 1,
            status: options.cameraStatus ?? 'ACTIVE',
          }}
          setupKey={options.setupKey ?? ['camera-setup']}
          canWrite={true}
          onUnauthorized={options.onUnauthorized ?? vi.fn()}
          onOpenRegions={options.onOpenRegions}
          client={sourceClient}
          browserUplinkClient={resolvedUplinkClient}
          browserUplinkFrameEncoder={options.encodeFrame}
        />
      </QueryClientProvider>,
    ),
  };
}

describe('CameraSourceSetupPanel capability-gated browser camera uplink', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await i18n.changeLanguage('vi');
  });

  it('shows a pending capability check instead of declaring a usable browser camera unsupported', async () => {
    let resolveStatus!: (value: BrowserCameraUplinkStatusResponse) => void;
    const client: BrowserCameraUplinkClient = {
      status: vi.fn(
        () =>
          new Promise<BrowserCameraUplinkStatusResponse>((resolve) => {
            resolveStatus = resolve;
          }),
      ),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };
    renderPanel({ browserCameraSupported: true, uplinkClient: client });
    const option = await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i });
    expect(option.closest('label')?.textContent).toContain('Đang kiểm tra');
    expect(option.closest('label')?.textContent).not.toContain('Chưa hỗ trợ');
    await act(async () => {
      resolveStatus(makeStatusResponse(true));
    });
    await waitFor(() => expect(option.closest('label')?.textContent).toContain('Từ trình duyệt'));
    expect(client.start).not.toHaveBeenCalled();
  });

  describe('capture deadline cadence', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    async function startCapture(uploadMs: number, rateLimited = false) {
      const fake = makeFakeStream();
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: vi.fn().mockResolvedValue(fake.stream),
          enumerateDevices: vi.fn().mockResolvedValue([]),
        },
      });
      const fakeVideo = {
        play: vi.fn().mockResolvedValue(undefined),
        srcObject: null,
      } as unknown as HTMLVideoElement;
      const captureTimes: number[] = [];
      let activeUploads = 0;
      let maxActiveUploads = 0;
      let uploadSignal: AbortSignal | undefined;
      const client: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeStartResponse()),
        stop: vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          state: 'STOPPED',
          stoppedAt: '2026-11-26T12:00:05.000Z',
        }),
        uploadFrame: async (_url, _token, _site, _camera, frame, signal) => {
          uploadSignal = signal;
          activeUploads++;
          maxActiveUploads = Math.max(maxActiveUploads, activeUploads);
          await new Promise((resolve) => setTimeout(resolve, uploadMs));
          activeUploads--;
          if (rateLimited && frame.sequence === 1)
            throw new BrowserCameraUplinkError(429, 'RATE_LIMITED');
          return {
            schemaVersion: '1.0.0',
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: new Date().toISOString(),
            leaseExpiresAt: '2026-11-26T12:00:15.000Z',
            width: frame.width,
            height: frame.height,
            byteLength: frame.jpegBytes.byteLength,
          };
        },
      };
      const { result } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.example.test',
          token: 'test-token',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client,
          frameEncoder: async () => {
            captureTimes.push(performance.now());
            return { width: 640, height: 480, jpegBytes: SAMPLE_JPEG };
          },
        }),
      );
      result.current.videoRef.current = fakeVideo;
      await act(async () => {
        await result.current.start();
      });
      return {
        result,
        captureTimes,
        maxActiveUploads: () => maxActiveUploads,
        signal: () => uploadSignal,
      };
    }

    it('captures after a 700ms upload completes without waiting for the 1334ms interval tick', async () => {
      const capture = await startCapture(700);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(699);
      });
      expect(capture.captureTimes).toEqual([0]);
      expect(capture.result.current.framesDropped).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2);
      });
      expect(capture.captureTimes).toHaveLength(2);
      expect(capture.captureTimes[1]).toBeGreaterThanOrEqual(700);
      expect(capture.captureTimes[1]).toBeLessThanOrEqual(701);
      expect(capture.maxActiveUploads()).toBe(1);
    });

    it('keeps rapid uploads bounded by the recommended 667ms cadence despite wall clock changes', async () => {
      const capture = await startCapture(20);
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(666);
      });
      expect(capture.captureTimes).toEqual([0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(capture.captureTimes).toEqual([0, 667]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(667);
      });
      expect(capture.captureTimes).toEqual([0, 667, 1334]);
      expect(capture.result.current.framesDropped).toBe(0);
    });

    it('waits a minimum cadence after a slow 429 instead of immediately retrying', async () => {
      const capture = await startCapture(700, true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(700);
      });
      expect(capture.result.current.issue).toBe('RATE_LIMITED');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(666);
      });
      expect(capture.captureTimes).toEqual([0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(capture.captureTimes).toEqual([0, 1367]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(700);
      });
      expect(capture.result.current.issue).toBeNull();
      expect(capture.maxActiveUploads()).toBe(1);
    });

    it('rounds fractional remaining time up so timer truncation cannot exceed the cadence cap', async () => {
      const capture = await startCapture(20);
      vi.spyOn(performance, 'now').mockReturnValueOnce(20.4);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(666);
      });
      expect(capture.captureTimes).toEqual([0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(capture.captureTimes).toEqual([0, 667]);
    });

    it('never reschedules when an aborted in-flight upload settles after stop', async () => {
      const capture = await startCapture(700);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
        await capture.result.current.stop();
      });
      expect(capture.signal()?.aborted).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(capture.captureTimes).toEqual([0]);
      expect(capture.result.current.framesUploaded).toBe(0);
      expect(capture.result.current.framesDropped).toBe(0);
      expect(capture.result.current.phase).toBe('stopped');
    });
  });

  it('stays strictly unavailable and never calls getUserMedia when scoped browser-uplink status reports supported=false even if host caps claim true', async () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });
    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(makeStatusResponse(false)),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };

    renderPanel({
      browserCameraSupported: false,
      hostBrowserCapability: true,
      uplinkClient,
    });
    const browserRadio = await screen.findByRole('radio', {
      name: /Camera laptop \/ USB trên máy này/i,
    });
    fireEvent.click(browserRadio);

    await waitFor(() => {
      expect(uplinkClient.status).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('camera-source-browser-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('camera-source-browser-uplink')).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(uplinkClient.start).not.toHaveBeenCalled();
  });

  it('streams frames via Backend lease without AI-machine selector when scoped browser-uplink status reports supported=true and cleans up on pagehide', async () => {
    const fake = makeFakeStream();
    const getUserMedia = vi.fn().mockResolvedValue(fake.stream);
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: 'videoinput', deviceId: 'local-cam-1', label: 'Laptop HD Webcam' },
      { kind: 'videoinput', deviceId: 'local-cam-2', label: 'External USB Cam' },
    ]);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(makeStatusResponse(true)),
      start: vi.fn().mockResolvedValue(makeStartResponse()),
      uploadFrame: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        sequence: 1,
        acceptedAt: '2026-11-26T12:00:00.100Z',
        leaseExpiresAt: '2026-11-26T12:00:10.100Z',
        width: 640,
        height: 480,
        byteLength: SAMPLE_JPEG.byteLength,
      }),
      stop: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        state: 'STOPPED',
        stoppedAt: '2026-11-26T12:00:05.000Z',
      }),
    };
    const onOpenRegions = vi.fn();

    renderPanel({
      browserCameraSupported: true,
      uplinkClient,
      onOpenRegions,
      encodeFrame: vi.fn().mockResolvedValue({
        width: 640,
        height: 480,
        jpegBytes: SAMPLE_JPEG,
      }),
    });

    const browserRadio = await screen.findByRole('radio', {
      name: /Camera laptop \/ USB trên máy này/i,
    });
    fireEvent.click(browserRadio);

    // Must not request permission until explicit user click, and must not show host selector.
    expect(screen.getByTestId('camera-source-browser-uplink')).toBeTruthy();
    expect(screen.queryByTestId('camera-source-connection-details')).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));

    await waitFor(() => {
      expect(uplinkClient.start).toHaveBeenCalledTimes(1);
      expect(uplinkClient.uploadFrame).toHaveBeenCalledTimes(1);
    });

    // Status pill honestly says browser feed uploading, never claiming AI LIVE.
    expect(
      screen.getByTestId('camera-source-connection-status').getAttribute('data-connection-status'),
    ).toBe('browser-uploading');
    expect(screen.getByTestId('browser-uplink-honest-note')).toBeTruthy();
    expect(screen.getByTestId('browser-uplink-regions-btn')).toBeTruthy();
    fireEvent.click(screen.getByTestId('browser-uplink-regions-btn'));
    expect(onOpenRegions).toHaveBeenCalledTimes(1);

    // pagehide must stop tracks and send keepalive stop immediately.
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });

    await waitFor(() => {
      expect(fake.track.stop).toHaveBeenCalled();
      expect(uplinkClient.stop).toHaveBeenCalledWith(
        'https://api.example.test',
        'test-token',
        SITE_ID,
        CAMERA_ID,
        { leaseId: LEASE_ID, reason: 'PAGE_HIDDEN' },
        { keepalive: true },
      );
    });
  });

  it('releases webcam tracks and surfaces honest conflict on 409 LEASE_HELD, and revokes on 401', async () => {
    const fake = makeFakeStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(fake.stream),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    const onUnauthorized = vi.fn();
    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(makeStatusResponse(true)),
      start: vi
        .fn()
        .mockRejectedValueOnce(new BrowserCameraUplinkError(409, 'LEASE_HELD'))
        .mockRejectedValueOnce(new BrowserCameraUplinkError(401, 'UNAUTHORIZED')),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };

    renderPanel({
      browserCameraSupported: true,
      uplinkClient,
      onUnauthorized,
    });

    fireEvent.click(
      await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }),
    );
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('browser-uplink-lease-held')).toBeTruthy();
    });
    expect(fake.track.stop).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).not.toHaveBeenCalled();

    // Second attempt receives 401 -> stops tracks and revokes session.
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
    expect(fake.track.stop).toHaveBeenCalledTimes(2);
  });

  it('blocks browser uplink start when camera is INACTIVE and stops stream on track ended or source switch', async () => {
    const fake = makeFakeStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(fake.stream),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(makeStatusResponse(true)),
      start: vi.fn().mockResolvedValue(makeStartResponse()),
      uploadFrame: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        sequence: 1,
        acceptedAt: '2026-11-26T12:00:00.100Z',
        leaseExpiresAt: '2026-11-26T12:00:10.100Z',
        width: 640,
        height: 480,
        byteLength: SAMPLE_JPEG.byteLength,
      }),
      stop: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        state: 'STOPPED',
        stoppedAt: '2026-11-26T12:00:05.000Z',
      }),
    };

    const inactiveRender = renderPanel({
      browserCameraSupported: true,
      cameraStatus: 'INACTIVE',
      uplinkClient,
    });
    fireEvent.click(
      await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }),
    );
    expect(screen.getByTestId('browser-uplink-inactive-notice')).toBeTruthy();
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );
    inactiveRender.unmount();

    // Active camera -> start -> hardware disconnect triggers TRACK_ENDED teardown
    renderPanel({
      browserCameraSupported: true,
      cameraStatus: 'ACTIVE',
      uplinkClient,
      encodeFrame: vi.fn().mockResolvedValue({
        width: 640,
        height: 480,
        jpegBytes: SAMPLE_JPEG,
      }),
    });
    fireEvent.click(
      await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }),
    );
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('browser-uplink-stop-btn')).toBeTruthy();
    });

    await act(async () => {
      fake.triggerEnded();
    });
    await waitFor(() => {
      expect(screen.getByTestId('browser-uplink-error')).toBeTruthy();
      expect(uplinkClient.stop).toHaveBeenCalledWith(
        'https://api.example.test',
        'test-token',
        SITE_ID,
        CAMERA_ID,
        { leaseId: LEASE_ID, reason: 'TRACK_ENDED' },
        { keepalive: true },
      );
    });

    // Restart then switch radio to RTSP -> sends SOURCE_SWITCHED stop
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('browser-uplink-stop-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('radio', { name: /Camera IP \/ RTSP/i }));
    await waitFor(() => {
      expect(uplinkClient.stop).toHaveBeenCalledWith(
        'https://api.example.test',
        'test-token',
        SITE_ID,
        CAMERA_ID,
        { leaseId: LEASE_ID, reason: 'SOURCE_SWITCHED' },
        { keepalive: false },
      );
    });
  });

  it('drops overlapping frame ticks when previous upload is still in flight (bounded 1-in-flight backpressure)', async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeStream();
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: vi.fn().mockResolvedValue(fake.stream),
          enumerateDevices: vi.fn().mockResolvedValue([]),
        },
      });
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

      let resolveFirstUpload!: (value: {
        schemaVersion: '1.0.0';
        leaseId: string;
        sequence: number;
        acceptedAt: string;
        leaseExpiresAt: string;
        width: number;
        height: number;
        byteLength: number;
      }) => void;
      const uploadFrame = vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFirstUpload = resolve;
          }),
      );
      const uplinkClient: BrowserCameraUplinkClient = {
        status: vi.fn().mockResolvedValue(makeStatusResponse(true)),
        start: vi.fn().mockResolvedValue(makeStartResponse({ recommendedIntervalMs: 500 })),
        uploadFrame,
        stop: vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          state: 'STOPPED',
          stoppedAt: '2026-11-26T12:00:05.000Z',
        }),
      };

      renderPanel({
        browserCameraSupported: true,
        uplinkClient,
        encodeFrame: vi.fn().mockResolvedValue({
          width: 640,
          height: 480,
          jpegBytes: SAMPLE_JPEG,
        }),
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      fireEvent.click(screen.getByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }));
      await act(async () => {
        fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
        await vi.advanceTimersByTimeAsync(10);
      });

      expect(uploadFrame).toHaveBeenCalledTimes(1);

      // Two interval ticks while upload #1 is still pending must NOT queue parallel uploads.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      expect(uploadFrame).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('browser-uplink-telemetry').textContent).toContain('2');

      // Resolving upload #1 allows next tick to proceed cleanly.
      await act(async () => {
        resolveFirstUpload({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          sequence: 1,
          acceptedAt: '2026-11-26T12:00:01.000Z',
          leaseExpiresAt: '2026-11-26T12:00:11.000Z',
          width: 640,
          height: 480,
          byteLength: SAMPLE_JPEG.byteLength,
        });
        await vi.advanceTimersByTimeAsync(550);
      });
      expect(uploadFrame).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('immediately stops capture, timer, and lease when scoped capability, write permission, or camera active state is lost mid-stream', async () => {
    const fake = makeFakeStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(fake.stream),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    const encodeFrame = vi.fn().mockResolvedValue({
      width: 640,
      height: 480,
      jpegBytes: SAMPLE_JPEG,
    });
    const receipt = {
      schemaVersion: '1.0.0' as const,
      leaseId: LEASE_ID,
      sequence: 1,
      acceptedAt: '2026-11-26T12:00:00.100Z',
      leaseExpiresAt: '2026-11-26T12:00:10.100Z',
      width: 640,
      height: 480,
      byteLength: SAMPLE_JPEG.byteLength,
    };
    const statusFn = vi
      .fn<BrowserCameraUplinkClient['status']>()
      .mockResolvedValueOnce(makeStatusResponse(true))
      .mockResolvedValueOnce(makeStatusResponse(false))
      .mockResolvedValueOnce(makeStatusResponse(true))
      .mockRejectedValueOnce(new BrowserCameraUplinkError(503, 'HTTP_ERROR'));
    const uplinkClient: BrowserCameraUplinkClient = {
      status: statusFn,
      start: vi.fn().mockResolvedValue(makeStartResponse()),
      uploadFrame: vi.fn().mockResolvedValue(receipt),
      stop: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        state: 'STOPPED',
        stoppedAt: '2026-11-26T12:00:05.000Z',
      }),
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hostsFn = vi.fn<CameraSourceClient['hosts']>().mockResolvedValue([makeHost(false)]);

    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 1', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['cap-loss']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={{ hosts: hostsFn, probe: vi.fn() }}
          browserUplinkClient={uplinkClient}
          browserUplinkFrameEncoder={encodeFrame}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(
      await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }),
    );
    fireEvent.click(await screen.findByTestId('browser-uplink-start-btn'));
    await waitFor(() => expect(uplinkClient.uploadFrame).toHaveBeenCalledTimes(1));

    // 1) Scoped browser-uplink status turns false mid-stream -> stops tracks and releases lease immediately.
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['cap-loss', 'camera-browser-uplink-status', SITE_ID, CAMERA_ID],
      });
    });
    await waitFor(() => {
      expect(fake.track.stop).toHaveBeenCalledTimes(1);
      expect(uplinkClient.stop).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('camera-source-browser-unavailable')).toBeTruthy();

    // 2) Restore scoped capability, restart, then camera becomes INACTIVE -> tears down active stream + lease.
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['cap-loss', 'camera-browser-uplink-status', SITE_ID, CAMERA_ID],
      });
    });
    await waitFor(() => expect(screen.getByTestId('browser-uplink-start-btn')).toBeTruthy());
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => expect(uplinkClient.uploadFrame).toHaveBeenCalledTimes(2));

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 1', configurationVersion: 1, status: 'INACTIVE' }}
          setupKey={['cap-loss']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={{ hosts: hostsFn, probe: vi.fn() }}
          browserUplinkClient={uplinkClient}
          browserUplinkFrameEncoder={encodeFrame}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(fake.track.stop).toHaveBeenCalledTimes(2);
      expect(uplinkClient.stop).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId('browser-uplink-inactive-notice')).toBeTruthy();

    // 3) Re-activate camera, restart, then lose canWrite permission -> stops tracks + calls AUTH_REVOKED stop.
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 1', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['cap-loss']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={{ hosts: hostsFn, probe: vi.fn() }}
          browserUplinkClient={uplinkClient}
          browserUplinkFrameEncoder={encodeFrame}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => expect(uplinkClient.uploadFrame).toHaveBeenCalledTimes(3));

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 1', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['cap-loss']}
          canWrite={false}
          onUnauthorized={vi.fn()}
          client={{ hosts: hostsFn, probe: vi.fn() }}
          browserUplinkClient={uplinkClient}
          browserUplinkFrameEncoder={encodeFrame}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(fake.track.stop).toHaveBeenCalledTimes(3);
      expect(uplinkClient.stop).toHaveBeenCalledTimes(3);
      expect(uplinkClient.stop).toHaveBeenLastCalledWith(
        'https://api.example.test',
        'test-token',
        SITE_ID,
        CAMERA_ID,
        { leaseId: LEASE_ID, reason: 'AUTH_REVOKED' },
        { keepalive: false },
      );
    });

    // 4) Restore write, restart, then scoped status query fails (isError with retained data) -> stops tracks + lease.
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 1', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['cap-loss']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={{ hosts: hostsFn, probe: vi.fn() }}
          browserUplinkClient={uplinkClient}
          browserUplinkFrameEncoder={encodeFrame}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => expect(uplinkClient.uploadFrame).toHaveBeenCalledTimes(4));

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['cap-loss', 'camera-browser-uplink-status', SITE_ID, CAMERA_ID],
      });
    });
    await waitFor(() => {
      expect(fake.track.stop).toHaveBeenCalledTimes(4);
      expect(uplinkClient.stop).toHaveBeenCalledTimes(4);
    });
    expect(screen.getByTestId('camera-source-browser-unavailable')).toBeTruthy();
  });

  it('prevents stale in-flight finally from clearing new generation lock and guards concurrent or cancelled start()', async () => {
    vi.useFakeTimers();
    try {
      const stream1 = makeFakeStream();
      const stream2 = makeFakeStream();
      const stream3 = makeFakeStream();
      let resolveGums: Array<(stream: MediaStream) => void> = [];
      const getUserMedia = vi.fn().mockImplementation(
        () =>
          new Promise<MediaStream>((resolve) => {
            resolveGums.push(resolve);
          }),
      );
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
      });

      const fakeVideo = {
        play: vi.fn().mockResolvedValue(undefined),
        srcObject: null as MediaStream | null,
      } as unknown as HTMLVideoElement;

      let resolveGen1Encode!: (frame: {
        width: number;
        height: number;
        jpegBytes: Uint8Array;
      }) => void;
      let encodeCall = 0;
      const frameEncoder = vi.fn().mockImplementation(() => {
        encodeCall += 1;
        if (encodeCall === 1) {
          return new Promise((resolve) => {
            resolveGen1Encode = resolve;
          });
        }
        return Promise.resolve({ width: 640, height: 480, jpegBytes: SAMPLE_JPEG });
      });

      let resolveGen2Upload!: (receipt: {
        schemaVersion: '1.0.0';
        leaseId: string;
        sequence: number;
        acceptedAt: string;
        leaseExpiresAt: string;
        width: number;
        height: number;
        byteLength: number;
      }) => void;
      const uploadFrame = vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveGen2Upload = resolve;
          }),
      );

      const LEASE_2 = '44444444-4444-4444-8444-444444444444';
      const uplinkClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi
          .fn()
          .mockResolvedValueOnce(makeStartResponse({ recommendedIntervalMs: 500 }))
          .mockResolvedValueOnce({
            ...makeStartResponse({ recommendedIntervalMs: 500 }),
            leaseId: LEASE_2,
          }),
        uploadFrame,
        stop: vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          state: 'STOPPED',
          stoppedAt: '2026-11-26T12:00:05.000Z',
        }),
      };

      const { result } = renderHook(() =>
        useBrowserCameraUplink({
          apiUrl: 'https://api.example.test',
          token: 'test-token',
          siteId: SITE_ID,
          cameraId: CAMERA_ID,
          supported: true,
          canWrite: true,
          cameraInactive: false,
          onRevoked: vi.fn(),
          client: uplinkClient,
          frameEncoder,
        }),
      );
      result.current.videoRef.current = fakeVideo;

      // 1) Concurrent double-start before getUserMedia settles: superseded stream1 must release immediately.
      let p1!: Promise<void>;
      let p2!: Promise<void>;
      await act(async () => {
        p1 = result.current.start();
        p2 = result.current.start();
        await vi.advanceTimersByTimeAsync(1);
      });
      await act(async () => {
        resolveGums[0]?.(stream1.stream);
        resolveGums[1]?.(stream2.stream);
        await Promise.all([p1, p2]);
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(stream1.track.stop).toHaveBeenCalledTimes(1);
      expect(uplinkClient.start).toHaveBeenCalledTimes(1);
      // Gen 1 frameEncoder is still hanging on tick #1 (`encodeCall === 1`).
      expect(frameEncoder).toHaveBeenCalledTimes(1);

      // 2) Stop gen 1 and restart gen 2; gen 2 upload #1 is pending.
      await act(async () => {
        await result.current.stop('USER_STOPPED', false);
        const p3 = result.current.start();
        await vi.advanceTimersByTimeAsync(1);
        resolveGums[2]?.(stream3.stream);
        await p3;
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(uploadFrame).toHaveBeenCalledTimes(1);

      // Now stale gen 1 encoder resolves while gen 2 upload is STILL in flight: must NOT clear gen 2's inFlight lock.
      await act(async () => {
        resolveGen1Encode({ width: 640, height: 480, jpegBytes: SAMPLE_JPEG });
        await vi.advanceTimersByTimeAsync(550);
      });
      expect(uploadFrame).toHaveBeenCalledTimes(1);
      expect(result.current.framesDropped).toBe(1);

      // Resolving gen 2 upload allows next tick cleanly.
      await act(async () => {
        resolveGen2Upload({
          schemaVersion: '1.0.0',
          leaseId: LEASE_2,
          sequence: 1,
          acceptedAt: '2026-11-26T12:00:01.000Z',
          leaseExpiresAt: '2026-11-26T12:00:11.000Z',
          width: 640,
          height: 480,
          byteLength: SAMPLE_JPEG.byteLength,
        });
        await vi.advanceTimersByTimeAsync(550);
      });
      expect(uploadFrame).toHaveBeenCalledTimes(2);

      // 3) Calling stop('SOURCE_SWITCHED') while getUserMedia is pending in 'starting' cancels startup cleanly.
      resolveGums = [];
      await act(async () => {
        await result.current.stop('USER_STOPPED', false);
      });
      const stream4 = makeFakeStream();
      let p4!: Promise<void>;
      await act(async () => {
        p4 = result.current.start();
        await vi.advanceTimersByTimeAsync(1);
        await result.current.stop('SOURCE_SWITCHED', false);
        resolveGums[0]?.(stream4.stream);
        await p4;
      });
      expect(stream4.track.stop).toHaveBeenCalledTimes(1);
      expect(uplinkClient.start).toHaveBeenCalledTimes(2);
      expect(result.current.phase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers transient 429 RATE_LIMITED banner on next accepted frame, rotates token via latest ref without restarting lease, and tears down cleanly when token is cleared', async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeStream();
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: vi.fn().mockResolvedValue(fake.stream),
          enumerateDevices: vi.fn().mockResolvedValue([]),
        },
      });
      const fakeVideo = {
        play: vi.fn().mockResolvedValue(undefined),
        srcObject: null as MediaStream | null,
      } as unknown as HTMLVideoElement;

      const uplinkClient: BrowserCameraUplinkClient = {
        status: vi.fn(),
        start: vi.fn().mockResolvedValue(makeStartResponse({ recommendedIntervalMs: 500 })),
        uploadFrame: vi
          .fn()
          .mockRejectedValueOnce(new BrowserCameraUplinkError(429, 'RATE_LIMITED'))
          .mockImplementation(async (_api, _tok, _site, _cam, frame) => ({
            schemaVersion: '1.0.0',
            leaseId: LEASE_ID,
            sequence: frame.sequence,
            acceptedAt: '2026-11-26T12:00:01.000Z',
            leaseExpiresAt: '2026-11-26T12:00:11.000Z',
            width: 640,
            height: 480,
            byteLength: SAMPLE_JPEG.byteLength,
          })),
        stop: vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          state: 'STOPPED',
          stoppedAt: '2026-11-26T12:00:05.000Z',
        }),
      };

      const { result, rerender } = renderHook(
        ({ token }: { token: string }) =>
          useBrowserCameraUplink({
            apiUrl: 'https://api.example.test',
            token,
            siteId: SITE_ID,
            cameraId: CAMERA_ID,
            supported: true,
            canWrite: true,
            cameraInactive: false,
            onRevoked: vi.fn(),
            client: uplinkClient,
            frameEncoder: vi.fn().mockResolvedValue({
              width: 640,
              height: 480,
              jpegBytes: SAMPLE_JPEG,
            }),
          }),
        { initialProps: { token: 'token-1' } },
      );
      result.current.videoRef.current = fakeVideo;

      await act(async () => {
        await result.current.start();
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(result.current.issue).toBe('RATE_LIMITED');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(550);
      });
      expect(result.current.issue).toBeNull();
      expect(result.current.framesUploaded).toBe(2);

      // Same-session token rotation uses the new token on subsequent frames without stopping or restarting the lease.
      rerender({ token: 'token-2' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(550);
      });
      expect(fake.track.stop).not.toHaveBeenCalled();
      expect(uplinkClient.start).toHaveBeenCalledTimes(1);
      expect(uplinkClient.stop).not.toHaveBeenCalled();
      expect(uplinkClient.uploadFrame).toHaveBeenLastCalledWith(
        'https://api.example.test',
        'token-2',
        SITE_ID,
        CAMERA_ID,
        expect.objectContaining({ leaseId: LEASE_ID }),
        expect.any(AbortSignal),
      );
      expect(result.current.phase).toBe('uploading');

      // Clearing the token (logout) tears down tracks and stops the lease cleanly using the last valid token.
      rerender({ token: '' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fake.track.stop).toHaveBeenCalledTimes(1);
      expect(fakeVideo.srcObject).toBeNull();
      expect(uplinkClient.stop).toHaveBeenCalledWith(
        'https://api.example.test',
        'token-2',
        SITE_ID,
        CAMERA_ID,
        { leaseId: LEASE_ID, reason: 'AUTH_REVOKED' },
        { keepalive: false },
      );
      expect(result.current.phase).toBe('stopped');
    } finally {
      vi.useRealTimers();
    }
  });

  it('exposes source picker and browser webcam action with zero or offline physical hosts without calling getUserMedia until click, while preserving physical prerequisite states', async () => {
    const fake = makeFakeStream();
    const getUserMedia = vi.fn().mockResolvedValue(fake.stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(makeStatusResponse(true)),
      start: vi.fn().mockResolvedValue(makeStartResponse()),
      uploadFrame: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        sequence: 1,
        acceptedAt: '2026-11-26T12:00:00.100Z',
        leaseExpiresAt: '2026-11-26T12:00:10.000Z',
        width: 640,
        height: 480,
        byteLength: SAMPLE_JPEG.byteLength,
      }),
      stop: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        state: 'STOPPED',
        stoppedAt: '2026-11-26T12:00:05.000Z',
      }),
    };

    // Case 1: Zero physical hosts (hosts: []) -> exposes browser webcam action immediately, ZERO getUserMedia until click
    const emptyHostView = renderPanel({
      browserCameraSupported: true,
      hosts: [],
      uplinkClient,
      encodeFrame: vi.fn().mockResolvedValue({
        width: 640,
        height: 480,
        jpegBytes: SAMPLE_JPEG,
      }),
    });

    const startBtn = await screen.findByTestId('browser-uplink-start-btn');
    expect(startBtn).toBeTruthy();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.queryByTestId('camera-source-host-prerequisite')).toBeNull();

    // Switching to physical WEBCAM preserves the empty-host prerequisite state cleanly
    fireEvent.click(screen.getByRole('radio', { name: /Camera USB tại công trường/i }));
    const emptyGate = await screen.findByTestId('camera-source-host-prerequisite');
    expect(emptyGate.getAttribute('data-host-state')).toBe('empty');
    expect(screen.queryByTestId('camera-source-browser-uplink')).toBeNull();

    // Switching back to BROWSER and clicking Start actually acquires webcam & uploads frame
    fireEvent.click(screen.getByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }));
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => {
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(uplinkClient.start).toHaveBeenCalledTimes(1);
      expect(uplinkClient.uploadFrame).toHaveBeenCalledTimes(1);
    });
    emptyHostView.unmount();

    // Case 2: All physical hosts offline/agent-unavailable -> browser webcam action stays exposed while physical source preserves agent-unavailable prerequisite
    getUserMedia.mockClear();
    renderPanel({
      browserCameraSupported: true,
      hosts: [
        {
          id: 'edge-off',
          label: 'Site Edge Box',
          available: false,
          reason: 'AGENT_UNAVAILABLE',
        },
      ],
      uplinkClient,
    });
    expect(await screen.findByTestId('browser-uplink-start-btn')).toBeTruthy();
    expect(getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: /Camera IP \/ RTSP/i }));
    const offlineGate = await screen.findByTestId('camera-source-host-prerequisite');
    expect(offlineGate.getAttribute('data-host-state')).toBe('agent-unavailable');
  });

  it('fails closed on 401/403/404, mismatched scope payload, aborted scope switch, and retained stale status error', async () => {
    const fake = makeFakeStream();
    const getUserMedia = vi.fn().mockResolvedValue(fake.stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    // 1. 404 from browser-uplink status -> fails closed without calling onUnauthorized; no-host gate stays shown
    const onUnauthorized404 = vi.fn();
    const view404 = renderPanel({
      browserCameraSupported: false,
      hosts: [],
      onUnauthorized: onUnauthorized404,
      uplinkClient: {
        status: vi.fn().mockRejectedValue(new BrowserCameraUplinkError(404, 'LEASE_NOT_FOUND')),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      },
    });
    const emptyGate = await screen.findByTestId('camera-source-host-prerequisite');
    expect(emptyGate.getAttribute('data-host-state')).toBe('empty');
    expect(screen.queryByTestId('browser-uplink-start-btn')).toBeNull();
    expect(onUnauthorized404).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    view404.unmount();

    // 2. 403 and 401 from browser-uplink status (even with 200 empty hosts) -> fails closed, revokes & calls onUnauthorized once
    for (const statusCode of [403, 401] as const) {
      const onUnauthorized = vi.fn();
      const viewDenied = renderPanel({
        browserCameraSupported: false,
        hosts: [],
        onUnauthorized,
        setupKey: [`denied-${statusCode}`],
        uplinkClient: {
          status: vi
            .fn()
            .mockRejectedValue(
              new BrowserCameraUplinkError(
                statusCode,
                statusCode === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
              ),
            ),
          start: vi.fn(),
          uploadFrame: vi.fn(),
          stop: vi.fn(),
        },
      });
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/không còn quyền thiết lập camera|no longer permits/i);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('radio')).toBeNull();
      expect(screen.queryByTestId('browser-uplink-start-btn')).toBeNull();
      viewDenied.unmount();
    }

    // 3. Mismatched siteId/cameraId in status payload -> fails closed
    const viewMismatch = renderPanel({
      browserCameraSupported: true,
      hosts: [],
      setupKey: ['scope-mismatch'],
      uplinkClient: {
        status: vi
          .fn()
          .mockResolvedValue(
            makeStatusResponse(true, { siteId: OTHER_SITE_ID, cameraId: OTHER_CAMERA_ID }),
          ),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      },
    });
    const mismatchGate = await screen.findByTestId('camera-source-host-prerequisite');
    expect(mismatchGate.getAttribute('data-host-state')).toBe('empty');
    expect(screen.queryByTestId('browser-uplink-start-btn')).toBeNull();
    viewMismatch.unmount();

    // 4. Scope replacement aborts in-flight status() AbortSignal and ignores stale supported=true response
    let resolveStaleStatus!: (val: BrowserCameraUplinkStatusResponse) => void;
    let firstSignal: AbortSignal | undefined;
    const statusSpy = vi.fn<BrowserCameraUplinkClient['status']>(
      (_api, _tok, _site, camId, signal) => {
        if (camId === CAMERA_ID) {
          firstSignal = signal;
          return new Promise<BrowserCameraUplinkStatusResponse>((resolve) => {
            resolveStaleStatus = resolve;
          });
        }
        return Promise.resolve(makeStatusResponse(false, { cameraId: camId }));
      },
    );
    const scopeClient: BrowserCameraUplinkClient = {
      status: statusSpy,
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };
    const scopeQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([]),
      probe: vi.fn(),
    };
    const scopeView = render(
      <QueryClientProvider client={scopeQueryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 1', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['scope-abort-1']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={scopeClient}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(1));
    expect(firstSignal?.aborted).toBe(false);

    scopeView.rerender(
      <QueryClientProvider client={scopeQueryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: OTHER_CAMERA_ID, name: 'Cam 2', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['scope-abort-2']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={scopeClient}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(firstSignal?.aborted).toBe(true));
    resolveStaleStatus(makeStatusResponse(true, { cameraId: CAMERA_ID }));
    await screen.findByTestId('camera-source-host-prerequisite');
    expect(screen.queryByTestId('browser-uplink-start-btn')).toBeNull();
    scopeView.unmount();

    // 5. Retained-data stale error on background refetch fails closed and stops active webcam tracks
    const staleQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const staleUplinkClient: BrowserCameraUplinkClient = {
      status: vi
        .fn()
        .mockResolvedValueOnce(makeStatusResponse(true))
        .mockRejectedValueOnce(new BrowserCameraUplinkError(503, 'HTTP_ERROR')),
      start: vi.fn().mockResolvedValue(makeStartResponse()),
      uploadFrame: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        sequence: 1,
        acceptedAt: '2026-11-26T12:00:00.100Z',
        leaseExpiresAt: '2026-11-26T12:00:10.100Z',
        width: 640,
        height: 480,
        byteLength: SAMPLE_JPEG.byteLength,
      }),
      stop: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        state: 'STOPPED',
        stoppedAt: '2026-11-26T12:00:05.000Z',
      }),
    };
    renderPanel({
      browserCameraSupported: true,
      hosts: [],
      queryClient: staleQueryClient,
      setupKey: ['stale-refetch-scope'],
      uplinkClient: staleUplinkClient,
      encodeFrame: vi.fn().mockResolvedValue({
        width: 640,
        height: 480,
        jpegBytes: SAMPLE_JPEG,
      }),
    });
    fireEvent.click(await screen.findByTestId('browser-uplink-start-btn'));
    await waitFor(() => expect(screen.getByTestId('browser-uplink-stop-btn')).toBeTruthy());

    await act(async () => {
      await staleQueryClient.refetchQueries({
        queryKey: ['stale-refetch-scope', 'camera-browser-uplink-status', SITE_ID, CAMERA_ID],
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('camera-source-browser-uplink')).toBeNull();
      expect(fake.track.stop).toHaveBeenCalled();
      expect(staleUplinkClient.stop).toHaveBeenCalledWith(
        'https://api.example.test',
        'test-token',
        SITE_ID,
        CAMERA_ID,
        { leaseId: LEASE_ID, reason: 'SOURCE_SWITCHED' },
        { keepalive: false },
      );
    });
    expect(screen.getByTestId('camera-source-host-prerequisite')).toBeTruthy();
  });

  it('maps 409 VIEW_DIMENSIONS_CHANGED on uploadFrame to two-step recovery (blocks premature CTA until preview restarts, never LEASE_HELD)', async () => {
    const fake1 = makeFakeStream();
    const fake2 = makeFakeStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi
          .fn()
          .mockResolvedValueOnce(fake1.stream)
          .mockResolvedValueOnce(fake2.stream),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    const onOpenRegions = vi.fn();
    const onUnauthorized = vi.fn();
    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(makeStatusResponse(true)),
      start: vi.fn().mockResolvedValue(makeStartResponse()),
      uploadFrame: vi
        .fn()
        .mockRejectedValueOnce(new BrowserCameraUplinkError(409, 'VIEW_DIMENSIONS_CHANGED'))
        .mockResolvedValue({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          sequence: 1,
          acceptedAt: '2026-12-09T05:30:10.000Z',
          leaseExpiresAt: '2026-12-09T05:30:20.000Z',
          width: 270,
          height: 480,
          byteLength: SAMPLE_JPEG.byteLength,
        }),
      stop: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        leaseId: LEASE_ID,
        state: 'STOPPED',
        stoppedAt: '2026-12-09T05:30:05.000Z',
      }),
    };

    renderPanel({
      browserCameraSupported: true,
      uplinkClient,
      onOpenRegions,
      onUnauthorized,
      encodeFrame: vi.fn().mockResolvedValue({
        width: 270,
        height: 480,
        jpegBytes: SAMPLE_JPEG,
      }),
    });

    fireEvent.click(
      await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }),
    );
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));

    const alert = await screen.findByTestId('browser-uplink-view-dimensions-changed');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toMatch(/Bước 1.*Bước 2/);
    expect(screen.queryByTestId('browser-uplink-lease-held')).toBeNull();
    expect(screen.queryByTestId('browser-uplink-error')).toBeNull();
    expect(fake1.track.stop).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(uplinkClient.stop).toHaveBeenCalledWith(
      'https://api.example.test',
      'test-token',
      SITE_ID,
      CAMERA_ID,
      { leaseId: LEASE_ID, reason: 'CLIENT_ERROR' },
      { keepalive: false },
    );

    // Premature regions CTA is disabled while preview is stopped so it cannot trigger a 503 reference read
    const prematureCta = screen.getByTestId(
      'browser-uplink-view-dimensions-cta',
    ) as HTMLButtonElement;
    expect(prematureCta.disabled).toBe(true);
    fireEvent.click(prematureCta);
    expect(onOpenRegions).not.toHaveBeenCalled();

    // Step 1: restart preview streaming -> succeeds on retired view -> Step 2: regions CTA is enabled while uploading
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    const liveRegionsBtn = await screen.findByTestId('browser-uplink-regions-btn');
    expect(screen.queryByTestId('browser-uplink-view-dimensions-changed')).toBeNull();
    fireEvent.click(liveRegionsBtn);
    expect(onOpenRegions).toHaveBeenCalledTimes(1);
  });

  it('handles 409 VIEW_DIMENSIONS_CHANGED on start without onOpenRegions and clears issue on camera switch', async () => {
    const fake = makeFakeStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(fake.stream),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([]),
      probe: vi.fn(),
    };
    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi
        .fn()
        .mockImplementation(async (_api, _tok, _site, camId) =>
          makeStatusResponse(true, { cameraId: camId }),
        ),
      start: vi
        .fn()
        .mockRejectedValueOnce(new BrowserCameraUplinkError(409, 'VIEW_DIMENSIONS_CHANGED')),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };

    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 1', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['view-dim-scope-switch']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId('browser-uplink-start-btn'));

    expect(await screen.findByTestId('browser-uplink-view-dimensions-changed')).toBeTruthy();
    expect(screen.queryByTestId('browser-uplink-lease-held')).toBeNull();
    expect(screen.queryByTestId('browser-uplink-view-dimensions-cta')).toBeNull();
    expect(fake.track.stop).toHaveBeenCalledTimes(1);

    // Switching cameras must not leak Cam 1's VIEW_DIMENSIONS_CHANGED alert onto Cam 2
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: OTHER_CAMERA_ID, name: 'Cam 2', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['view-dim-scope-switch']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId('browser-uplink-view-dimensions-changed')).toBeNull();
    });
  });

  it('distinguishes PHYSICAL_SOURCE_BOUND on a Tapo/RTSP camera from unsupported browser/feature and preserves physical source exclusivity alongside an independent browser camera', async () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });

    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockImplementation(async (_api, _tok, _site, cameraId) => {
        if (cameraId === CAMERA_ID) {
          return makeStatusResponse(false, {
            cameraId: CAMERA_ID,
            unsupportedReason: 'PHYSICAL_SOURCE_BOUND',
          });
        }
        return makeStatusResponse(true, { cameraId: OTHER_CAMERA_ID });
      }),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([makeHost(false)]),
      probe: vi.fn(),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Camera-Tapo', configurationVersion: 5, status: 'ACTIVE' }}
          setupKey={['reason-physical-vs-browser']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    // Physical/IP source remains active by default; browser option card explains binding, NOT "Chưa hỗ trợ"
    const browserRadio = await screen.findByRole('radio', {
      name: /Camera laptop \/ USB trên máy này/i,
    });
    const browserCard = browserRadio.closest('label');
    await waitFor(() => {
      expect(browserCard?.textContent).toMatch(/Đã gắn nguồn khác/i);
    });
    expect(browserCard?.textContent).not.toMatch(/Chưa hỗ trợ/i);
    expect(browserCard?.textContent).not.toMatch(/hiện chưa hỗ trợ/i);

    // Clicking browser option on bound physical camera explains source exclusivity clearly without detaching or calling getUserMedia
    fireEvent.click(browserRadio);
    const notice = await screen.findByTestId('camera-source-browser-unavailable');
    expect(notice.getAttribute('data-browser-unavailable-reason')).toBe('PHYSICAL_SOURCE_BOUND');
    expect(notice.textContent).toMatch(/đang kết nối với nguồn vật lý|nguồn khác/i);
    expect(notice.textContent).not.toMatch(/Chưa hỗ trợ camera trên thiết bị/i);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(uplinkClient.start).not.toHaveBeenCalled();

    // Non-destructive CTA uses neutral source management when both USB & RTSP exist (never assumes RTSP for a site USB camera)
    const viewPhysicalBtn = screen.getByTestId('camera-source-view-physical-btn');
    expect(viewPhysicalBtn.getAttribute('data-physical-target-kind')).toBe('NEUTRAL');
    expect(viewPhysicalBtn.textContent).toMatch(/Quản lý nguồn camera đang kết nối/i);
    fireEvent.click(viewPhysicalBtn);
    expect(screen.queryByTestId('camera-source-browser-unavailable')).toBeNull();
    expect(screen.queryByLabelText(/Địa chỉ RTSP/i)).toBeNull();

    // English copy parity
    await i18n.changeLanguage('en');
    fireEvent.click(screen.getByRole('radio', { name: /This browser camera/i }));
    const noticeEn = await screen.findByTestId('camera-source-browser-unavailable');
    expect(noticeEn.textContent).toMatch(/already connected to another/i);
    expect(noticeEn.textContent).not.toMatch(/not supported yet/i);
    expect(screen.getByTestId('camera-source-view-physical-btn').textContent).toMatch(
      /Manage connected camera source/i,
    );

    // Switching to an independent browser-capable camera on the same site immediately enables browser uplink
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: OTHER_CAMERA_ID,
            name: 'Browser Cam 2',
            configurationVersion: 1,
            status: 'ACTIVE',
          }}
          setupKey={['reason-physical-vs-browser']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    const otherBrowserRadio = await screen.findByRole('radio', { name: /This browser camera/i });
    const otherBrowserCard = otherBrowserRadio.closest('label');
    await waitFor(() => {
      expect(otherBrowserCard?.textContent).not.toMatch(/Another source attached|Not supported/i);
    });
    fireEvent.click(otherBrowserRadio);
    expect(await screen.findByTestId('browser-uplink-start-btn')).toBeTruthy();
    expect(screen.queryByTestId('camera-source-browser-unavailable')).toBeNull();
  });

  it('keeps client browser API absence distinct from server physical-source binding or feature disable', async () => {
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });
    try {
      const uplinkClient: BrowserCameraUplinkClient = {
        status: vi.fn().mockResolvedValue(makeStatusResponse(true, { cameraId: OTHER_CAMERA_ID })),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      };
      const sourceClient: CameraSourceClient = {
        hosts: vi.fn().mockResolvedValue([]),
        probe: vi.fn(),
      };
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

      render(
        <QueryClientProvider client={queryClient}>
          <CameraSourceSetupPanel
            apiUrl="https://api.example.test"
            token="test-token"
            siteId={SITE_ID}
            camera={{
              id: OTHER_CAMERA_ID,
              name: 'No MediaDevices Browser Cam',
              configurationVersion: 1,
              status: 'ACTIVE',
            }}
            setupKey={['reason-browser-api-missing']}
            canWrite={true}
            onUnauthorized={vi.fn()}
            client={sourceClient}
            browserUplinkClient={uplinkClient}
          />
        </QueryClientProvider>,
      );

      // Server reports supported=true so setup opens the browser uplink panel rather than claiming physical binding or server disabled.
      const startBtn = await screen.findByTestId('browser-uplink-start-btn');
      expect(screen.queryByTestId('camera-source-browser-unavailable')).toBeNull();

      // Starting on an unsupported browser surfaces the browser-API error, never calling server start.
      fireEvent.click(startBtn);
      const alert = await screen.findByTestId('browser-uplink-error');
      expect(alert.textContent).toMatch(
        /Trình duyệt hiện chưa hỗ trợ mở webcam|HTTPS hoặc localhost|does not support/i,
      );
      expect(uplinkClient.start).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      });
    }
  });

  it('distinguishes transient 503 status query error from unsupported browser/feature and recovers cleanly on retry', async () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });

    const statusFn = vi
      .fn<BrowserCameraUplinkClient['status']>()
      .mockRejectedValueOnce(new BrowserCameraUplinkError(503, 'HTTP_ERROR'))
      .mockResolvedValueOnce(makeStatusResponse(true));
    const uplinkClient: BrowserCameraUplinkClient = {
      status: statusFn,
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([makeHost(false)]),
      probe: vi.fn(),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAMERA_ID, name: 'Cam 503', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['reason-status-503']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    const browserRadio = await screen.findByRole('radio', {
      name: /Camera laptop \/ USB trên máy này/i,
    });
    const browserCard = browserRadio.closest('label');
    await waitFor(() => {
      expect(browserCard?.textContent).toMatch(/Lỗi kiểm tra/i);
    });
    expect(browserCard?.textContent).not.toMatch(/Chưa hỗ trợ/i);

    fireEvent.click(browserRadio);
    const alert = await screen.findByTestId('camera-source-browser-unavailable');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.getAttribute('data-browser-unavailable-reason')).toBe('STATUS_QUERY_ERROR');
    expect(alert.textContent).not.toMatch(/Chưa hỗ trợ camera trên thiết bị/i);
    expect(getUserMedia).not.toHaveBeenCalled();

    // Clicking retry re-queries browser-uplink/status and reveals start button once 200 supported=true returns
    fireEvent.click(screen.getByTestId('camera-source-browser-status-retry'));
    expect(await screen.findByTestId('browser-uplink-start-btn')).toBeTruthy();
    expect(statusFn).toHaveBeenCalledTimes(2);
  });

  it('routes physical-source action accurately for RTSP-only and USB-only hosts without misrouting site USB to RTSP', async () => {
    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(
        makeStatusResponse(false, {
          cameraId: CAMERA_ID,
          unsupportedReason: 'PHYSICAL_SOURCE_BOUND',
        }),
      ),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };

    // 1. Site USB-only host -> CTA routes to site USB (WEBCAM), NEVER to RTSP
    const usbOnlyHost: SourceHost = {
      ...makeHost(false),
      capabilities: {
        sourceKinds: ['WEBCAM'],
        webcams: [{ id: 'usb0', label: 'Site USB 0' }],
        videos: [],
        browserCameraSupported: false,
        applySupported: false,
      },
    };
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const v1 = render(
      <QueryClientProvider client={qc1}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: CAMERA_ID,
            name: 'Site USB Cam',
            configurationVersion: 2,
            status: 'ACTIVE',
          }}
          setupKey={['reason-usb-only']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([usbOnlyHost]), probe: vi.fn() }}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }),
    );
    const usbBtn = await screen.findByTestId('camera-source-view-physical-btn');
    expect(usbBtn.getAttribute('data-physical-target-kind')).toBe('WEBCAM');
    expect(usbBtn.textContent).toMatch(/Camera USB tại công trường/i);
    fireEvent.click(usbBtn);
    expect(await screen.findByLabelText(/Thiết bị/i)).toBeTruthy();
    expect(screen.queryByLabelText(/Địa chỉ RTSP/i)).toBeNull();
    v1.unmount();

    // 2. RTSP-only host -> CTA routes to RTSP
    const rtspOnlyHost: SourceHost = {
      ...makeHost(false),
      capabilities: {
        sourceKinds: ['RTSP'],
        webcams: [],
        videos: [],
        browserCameraSupported: false,
        applySupported: false,
      },
    };
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc2}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: CAMERA_ID,
            name: 'Site RTSP Cam',
            configurationVersion: 2,
            status: 'ACTIVE',
          }}
          setupKey={['reason-rtsp-only']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([rtspOnlyHost]), probe: vi.fn() }}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole('radio', { name: /Camera laptop \/ USB trên máy này/i }),
    );
    const rtspBtn = await screen.findByTestId('camera-source-view-physical-btn');
    expect(rtspBtn.getAttribute('data-physical-target-kind')).toBe('RTSP');
    expect(rtspBtn.textContent).toMatch(/Camera IP \/ RTSP/i);
    fireEvent.click(rtspBtn);
    expect(await screen.findByLabelText(/Địa chỉ RTSP/i)).toBeTruthy();
  });

  it('distinguishes FEATURE_DISABLED, STATIC_PREVIEW_SOURCE, and legacy no-reason (UNKNOWN) without claiming browser/device unsupported', async () => {
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([makeHost(false)]),
      probe: vi.fn(),
    };
    const LEGACY_CAMERA_ID = '66666666-6666-4666-8666-666666666666';
    const uplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockImplementation(async (_api, _tok, _site, cameraId) => {
        if (cameraId === CAMERA_ID) {
          return makeStatusResponse(false, {
            cameraId,
            unsupportedReason: 'FEATURE_DISABLED',
          });
        }
        if (cameraId === OTHER_CAMERA_ID) {
          return makeStatusResponse(false, {
            cameraId,
            unsupportedReason: 'STATIC_PREVIEW_SOURCE',
          });
        }
        // Old-server legacy response omitting unsupportedReason completely
        return makeStatusResponse(false, { cameraId });
      }),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: CAMERA_ID,
            name: 'Cam Disabled',
            configurationVersion: 1,
            status: 'ACTIVE',
          }}
          setupKey={['reason-disabled-static']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    const disabledRadio = await screen.findByRole('radio', {
      name: /Camera laptop \/ USB trên máy này/i,
    });
    const disabledCard = disabledRadio.closest('label');
    await waitFor(() => {
      expect(disabledCard?.textContent).toMatch(/Đang tắt trên máy chủ/i);
    });
    expect(disabledCard?.textContent).not.toMatch(/Chưa hỗ trợ/i);
    fireEvent.click(disabledRadio);
    const disabledNotice = await screen.findByTestId('camera-source-browser-unavailable');
    expect(disabledNotice.getAttribute('data-browser-unavailable-reason')).toBe('FEATURE_DISABLED');
    expect(disabledNotice.textContent).toMatch(/đang tắt trên máy chủ|cấu hình máy chủ/i);
    expect(disabledNotice.textContent).not.toMatch(/Chưa hỗ trợ camera trên thiết bị/i);

    await i18n.changeLanguage('en');
    await waitFor(() => {
      expect(screen.getByTestId('camera-source-browser-unavailable').textContent).toMatch(
        /disabled on this server/i,
      );
    });
    expect(screen.getByTestId('camera-source-browser-unavailable').textContent).not.toMatch(
      /not supported yet/i,
    );

    // STATIC_PREVIEW_SOURCE
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: OTHER_CAMERA_ID,
            name: 'Cam Static',
            configurationVersion: 1,
            status: 'ACTIVE',
          }}
          setupKey={['reason-disabled-static']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('radio', { name: /This browser camera/i }));
    await waitFor(() => {
      expect(
        screen
          .getByTestId('camera-source-browser-unavailable')
          .getAttribute('data-browser-unavailable-reason'),
      ).toBe('STATIC_PREVIEW_SOURCE');
    });

    // Legacy old-server response with NO unsupportedReason -> neutral availability-not-determined copy (EN + VI)
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl="https://api.example.test"
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: LEGACY_CAMERA_ID,
            name: 'Cam Legacy Old Server',
            configurationVersion: 1,
            status: 'ACTIVE',
          }}
          setupKey={['reason-disabled-static']}
          canWrite={true}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplinkClient}
        />
      </QueryClientProvider>,
    );

    const legacyRadio = await screen.findByRole('radio', { name: /This browser camera/i });
    const legacyCard = legacyRadio.closest('label');
    await waitFor(() => {
      expect(legacyCard?.textContent).toMatch(/Unavailable/i);
    });
    expect(legacyCard?.textContent).not.toMatch(/Not supported/i);
    fireEvent.click(legacyRadio);
    const legacyNotice = await screen.findByTestId('camera-source-browser-unavailable');
    expect(legacyNotice.getAttribute('data-browser-unavailable-reason')).toBe('UNKNOWN');
    expect(legacyNotice.textContent).toMatch(/currently unavailable for this camera/i);
    expect(legacyNotice.textContent).not.toMatch(/device \/ browser is not supported yet/i);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-source-browser-unavailable').textContent).toMatch(
        /hiện không khả dụng cho camera này/i,
      );
    });
    expect(screen.getByTestId('camera-source-browser-unavailable').textContent).not.toMatch(
      /Chưa hỗ trợ camera trên thiết bị/i,
    );
  });
});
