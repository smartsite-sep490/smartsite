// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraOverlayMetadataFrame } from '@smartsite/contracts/camera-preview';
import type { CameraResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import type { BrowserCameraUplinkController } from '../cameras/useBrowserCameraUplink';
import { BrowserCaptureContext } from '../cameras/useSessionBrowserCameraUplink';
import { FourSourceWall } from './FourSourceWall';

const hooks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  raw: vi.fn(),
}));

vi.mock('../cameras/useScopedCameraPreview', () => ({
  useScopedCameraPreview: hooks.snapshot,
}));
vi.mock('../cameras/useScopedCameraMedia', () => ({
  useScopedCameraMedia: hooks.raw,
}));
vi.mock('../cameras/ScopedRealtimePreviewCanvas', () => ({
  ScopedRealtimePreviewCanvas: () => <div data-testid="snapshot-canvas" />,
}));

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_A = '33333333-3333-4333-8333-333333333333';

const CAM_1: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: '22222222-2222-4222-8222-222222222201',
  siteId: SITE_ID,
  code: 'CAM-01',
  name: 'North Browser Camera',
  externalId: 'cam-browser-01',
  status: 'ACTIVE',
  configurationVersion: 2,
  createdAt: '2026-11-22T00:00:00.000Z',
};

const CAM_2: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: '22222222-2222-4222-8222-222222222202',
  siteId: SITE_ID,
  code: 'CAM-02',
  name: 'East Gate Camera',
  externalId: 'cam-east-02',
  status: 'ACTIVE',
  configurationVersion: 1,
  createdAt: '2026-11-22T00:00:00.000Z',
};

function sampleOverlay(): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: CAM_1.externalId,
    sessionId: SESSION_A,
    sequenceNumber: '12',
    capturedAt: '2026-11-22T16:10:00.000Z',
    width: 640,
    height: 480,
    zoneAnchor: 'BOTTOM_CENTER',
    zonePolygons: [
      {
        regionId: 'region-1',
        geometryVersion: 1,
        coordinates: [
          [0.2, 0.2],
          [0.8, 0.2],
          [0.8, 0.8],
        ],
      },
    ],
    detections: [
      {
        trackId: 1,
        label: 'MISSING HARD HAT',
        active: true,
        confidence: 0.91,
        boundingBox: {
          x1: 0.1,
          y1: 0.1,
          x2: 0.4,
          y2: 0.8,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        alertState: 'CONFIRMED',
        confirmedMissingItems: ['HARD_HAT'],
      },
    ],
    zoneDetections: [],
  };
}

function mockCanvasContext() {
  const context = {
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn(() => ({ width: 42 })),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  return context;
}

describe('FourSourceWall selected-tile Live AI multiplexed default and bounded grid concurrency', () => {
  let queryClient: QueryClient;
  let client: SmartSiteManagementClient;

  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client = new SmartSiteManagementClient('http://127.0.0.1:3000');
    vi.spyOn(client, 'getCameraObservationZones').mockResolvedValue({
      siteId: SITE_ID,
      cameraId: CAM_1.id,
      configurationVersion: 2,
      items: [],
      total: 0,
      unresolvedRegionCount: 0,
    });
    hooks.snapshot.mockReset().mockReturnValue({
      preview: null,
      status: 'UNAVAILABLE',
      sourceKind: null,
      capturedAt: null,
      errorStatus: null,
      isPolling: false,
      retry: vi.fn(),
    });
    hooks.raw.mockReset().mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'CONNECTING',
      errorStatus: null,
      retry: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it('runs Live AI multiplexed on the selected tile while keeping unselected background tiles on bounded 1s snapshots', () => {
    const context = mockCanvasContext();
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: CAM_1.externalId,
      sessionId: SESSION_A,
      sequenceNumber: '12',
      capturedAt: '2026-11-22T16:10:00.000Z',
      width: 640,
      height: 480,
    };
    const overlay = sampleOverlay();

    hooks.raw.mockImplementation((opts: { cameraId: string; enabled: boolean }) =>
      opts.cameraId === CAM_1.id
        ? {
            image: rawImage,
            frame: rawFrame,
            overlayMetadata: overlay,
            overlayCandidates: [overlay],
            status: 'LIVE',
            errorStatus: null,
            retry: vi.fn(),
          }
        : {
            image: null,
            frame: null,
            overlayMetadata: null,
            overlayCandidates: [],
            status: 'IDLE',
            errorStatus: null,
            retry: vi.fn(),
          },
    );

    const onTilePreviewUpdate = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <FourSourceWall
          apiUrl="http://127.0.0.1:3000"
          client={client}
          token="tok"
          sessionScope="scope-1"
          credentialId={1}
          siteId={SITE_ID}
          selectedCameraId={CAM_1.id}
          onSelectCamera={vi.fn()}
          cameras={[CAM_1, CAM_2]}
          enabled
          showModelObjects={false}
          onTilePreviewUpdate={onTilePreviewUpdate}
        />
      </QueryClientProvider>,
    );

    const cam1RawCall = hooks.raw.mock.calls.find(([opts]) => opts.cameraId === CAM_1.id)?.[0];
    const cam2RawCall = hooks.raw.mock.calls.find(([opts]) => opts.cameraId === CAM_2.id)?.[0];
    const cam1SnapCall = hooks.snapshot.mock.calls.find(
      ([opts]) => opts.cameraId === CAM_1.id,
    )?.[0];
    const cam2SnapCall = hooks.snapshot.mock.calls.find(
      ([opts]) => opts.cameraId === CAM_2.id,
    )?.[0];

    expect(cam1RawCall?.enabled).toBe(true);
    expect(cam1RawCall?.overlayMetadataVersion).toBe(1);
    expect(cam1SnapCall?.enabled).toBe(false);

    // Background unselected tile keeps 1s snapshot polling instead of exhausting global /video-stream cap.
    expect(cam2RawCall?.enabled).toBe(false);
    expect(cam2SnapCall?.enabled).toBe(true);
    expect(cam2SnapCall?.cadenceMs).toBe(1000);

    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-overlay-state')).toBe(
      'aligned_exact',
    );
    expect(screen.getByTestId(`wall-source-badge-${CAM_1.id}`).textContent).toContain(
      'Live · AI synced',
    );
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).toContain(
      '1 Person detection(s)',
    );
    expect(context.stroke).toHaveBeenCalledTimes(1);
    expect(context.strokeRect).toHaveBeenCalled();
    expect(onTilePreviewUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'LIVE',
        preview: expect.objectContaining({
          image: rawImage,
          frame: expect.objectContaining({ sequenceNumber: '12' }),
        }),
      }),
    );
  });

  it('shows native local srcObject ONLY as a labeled fallback on the selected capturing tile until live AI metadata arrives, and fails closed on 403/429', () => {
    mockCanvasContext();
    const fakeStream = { id: 'grid-local-stream' } as unknown as MediaStream;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: CAM_1.externalId,
      sessionId: SESSION_A,
      sequenceNumber: '12',
      capturedAt: '2026-11-22T16:10:00.000Z',
      width: 640,
      height: 480,
    };
    const overlay = sampleOverlay();

    const captureCtx = {
      target: {
        apiUrl: 'http://127.0.0.1:3000',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAM_1.id,
        cameraName: CAM_1.name,
        supported: true,
        canWrite: true,
        cameraInactive: false,
        onRevoked: () => {},
      },
      controller: {
        stream: fakeStream,
        phase: 'uploading',
        issue: null,
        devices: [],
        selectedDeviceId: '',
        selectDeviceId: vi.fn(),
        framesUploaded: 4,
        framesDropped: 0,
        lastAcceptedAt: '2026-11-22T16:10:00.000Z',
        intervalMs: 67,
        videoRef: { current: null },
        start: vi.fn(),
        stop: vi.fn(),
      } as BrowserCameraUplinkController,
      register: vi.fn(),
      busy: true,
    };

    const renderWall = (siteName: string) => (
      <QueryClientProvider client={queryClient}>
        <BrowserCaptureContext.Provider value={captureCtx}>
          <FourSourceWall
            apiUrl="http://127.0.0.1:3000"
            client={client}
            token="tok"
            sessionScope="scope-1"
            credentialId={1}
            siteId={SITE_ID}
            siteName={siteName}
            selectedCameraId={CAM_1.id}
            onSelectCamera={vi.fn()}
            cameras={[CAM_1]}
            enabled
            showModelObjects={false}
          />
        </BrowserCaptureContext.Provider>
      </QueryClientProvider>
    );

    // 1. Connecting -> native local fallback labeled clearly, while live stream stays subscribed.
    const view = render(renderWall('Warmup'));
    const localVideo = screen.getByTestId('local-browser-camera-video') as HTMLVideoElement;
    expect(localVideo.srcObject).toBe(fakeStream);
    expect(screen.getByTestId(`wall-source-badge-${CAM_1.id}`).textContent).toContain(
      'Live local fallback · awaiting AI',
    );
    expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);

    // 2. Raw + aligned metadata ready -> automatically transitions to RawCameraMediaCanvas AI!
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: overlay,
      overlayCandidates: [overlay],
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('Ready'));
    expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
    expect(localVideo.srcObject).toBeNull();
    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-overlay-state')).toBe(
      'aligned_exact',
    );

    // 3. 403 denied -> fails closed (NO native srcObject, NO snapshot fallback).
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'HALTED',
      errorStatus: 403,
      retry: vi.fn(),
    });
    view.rerender(renderWall('Denied'));
    expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
    expect(screen.getByTestId(`wall-failure-kind-${CAM_1.id}`).textContent).toBe(
      'Camera access restricted',
    );

    // 4. 429 rate-limited -> fails closed (NO native srcObject, NO snapshot fallback, Retry disabled).
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'UNAVAILABLE',
      errorStatus: 429,
      retry: vi.fn(),
    });
    view.rerender(renderWall('RateLimited'));
    expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
    expect(screen.getByText('Live stream unavailable')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('fails closed on zones 401 by suppressing native local srcObject, snapshot fallback, and Retry', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(client, 'getCameraObservationZones').mockRejectedValue(
      new ApiError('http', 'Unauthorized', 401),
    );
    const fakeStream = { id: 'grid-local-401' } as unknown as MediaStream;
    const captureCtx = {
      target: {
        apiUrl: 'http://127.0.0.1:3000',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAM_1.id,
        cameraName: CAM_1.name,
        supported: true,
        canWrite: true,
        cameraInactive: false,
        onRevoked: () => {},
      },
      controller: {
        stream: fakeStream,
        phase: 'uploading',
        issue: null,
        devices: [],
        selectedDeviceId: '',
        selectDeviceId: vi.fn(),
        framesUploaded: 2,
        framesDropped: 0,
        lastAcceptedAt: '2026-11-22T16:10:00.000Z',
        intervalMs: 67,
        videoRef: { current: null },
        start: vi.fn(),
        stop: vi.fn(),
      } as BrowserCameraUplinkController,
      register: vi.fn(),
      busy: true,
    };

    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'UNAVAILABLE',
      errorStatus: 503,
      retry: vi.fn(),
    });

    render(
      <QueryClientProvider client={queryClient}>
        <BrowserCaptureContext.Provider value={captureCtx}>
          <FourSourceWall
            apiUrl="http://127.0.0.1:3000"
            client={client}
            token="tok"
            sessionScope="scope-1"
            credentialId={1}
            siteId={SITE_ID}
            selectedCameraId={CAM_1.id}
            onSelectCamera={vi.fn()}
            cameras={[CAM_1]}
            enabled
            showModelObjects={false}
          />
        </BrowserCaptureContext.Provider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
      expect(screen.getByTestId(`wall-failure-kind-${CAM_1.id}`).textContent).toBe(
        'Camera access restricted',
      );
    });
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('keeps REPLAY snapshot fallback sticky across useScopedCameraMedia 2s UNAVAILABLE -> CONNECTING retry cycles without flicker, and upgrades back to Live once a frame arrives', () => {
    mockCanvasContext();
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: CAM_1.externalId,
      sessionId: SESSION_A,
      sequenceNumber: '12',
      capturedAt: '2026-11-22T16:10:00.000Z',
      width: 640,
      height: 480,
    };
    const overlay = sampleOverlay();

    hooks.snapshot.mockReturnValue({
      preview: {
        image: new Image(),
        frame: {
          cameraExternalId: CAM_1.externalId,
          sessionId: SESSION_A,
          sequenceNumber: '1',
          capturedAt: '2026-11-22T16:10:00.000Z',
          width: 640,
          height: 360,
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
          zonePolygons: [],
          detections: [],
          zoneDetections: [],
        },
      },
      status: 'REPLAY',
      sourceKind: 'REPLAY',
      capturedAt: '2026-11-22T16:10:00.000Z',
      errorStatus: null,
      isPolling: false,
      retry: vi.fn(),
    });

    const renderTile = (siteName: string) => (
      <QueryClientProvider client={queryClient}>
        <FourSourceWall
          apiUrl="http://127.0.0.1:3000"
          client={client}
          token="tok"
          sessionScope="scope-1"
          credentialId={1}
          siteId={SITE_ID}
          siteName={siteName}
          selectedCameraId={CAM_1.id}
          onSelectCamera={vi.fn()}
          cameras={[CAM_1]}
          enabled
          showModelObjects={false}
        />
      </QueryClientProvider>
    );

    // 1. Initial live CONNECTING shows live-stream wording (not 500ms snapshot copy).
    const view = render(renderTile('Initial'));
    expect(screen.getByText('Connecting to live AI stream…')).toBeTruthy();
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);

    // 2. Real useScopedCameraMedia emits UNAVAILABLE on 503 -> activates REPLAY snapshot fallback.
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'UNAVAILABLE',
      errorStatus: 503,
      retry: vi.fn(),
    });
    view.rerender(renderTile('Unavailable503'));
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(true);
    expect(screen.getByTestId('snapshot-canvas')).toBeTruthy();
    expect(screen.getByTestId(`wall-source-badge-${CAM_1.id}`).textContent).toBe('REPLAY');

    // 3. 2s later useScopedCameraMedia flips back to CONNECTING -> REPLAY stays sticky (ZERO flicker!).
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'CONNECTING',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderTile('RetryTick'));
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(true);
    expect(screen.getByTestId('snapshot-canvas')).toBeTruthy();
    expect(screen.queryByText('Connecting to live AI stream…')).toBeNull();

    // 4. Live frame arrives -> upgrades back to Live AI multiplexed RawCameraMediaCanvas & stops snapshot polling.
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: overlay,
      overlayCandidates: [overlay],
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderTile('LiveRecovered'));
    expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-overlay-state')).toBe(
      'aligned_exact',
    );
  });
});
