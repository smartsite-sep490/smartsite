// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraOverlayMetadataFrame } from '@smartsite/contracts/camera-preview';
import type { CameraResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import type { BrowserCameraUplinkController } from '../cameras/useBrowserCameraUplink';
import { BrowserCaptureContext } from '../cameras/useSessionBrowserCameraUplink';
import { FourSourceWall } from './FourSourceWall';
import { FocusedCameraMedia } from './FocusedCameraMedia';

const hooks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  raw: vi.fn(),
  snapshotCanvasProps: vi.fn(),
}));

vi.mock('../cameras/useScopedCameraPreview', () => ({
  useScopedCameraPreview: hooks.snapshot,
}));
vi.mock('../cameras/useScopedCameraMedia', () => ({
  useScopedCameraMedia: hooks.raw,
}));
vi.mock('../cameras/ScopedRealtimePreviewCanvas', () => ({
  ScopedRealtimePreviewCanvas: (props: Record<string, unknown>) => {
    hooks.snapshotCanvasProps(props);
    return <div data-testid="snapshot-canvas" />;
  },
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

  it('retries live video when the selected tile has fallen back to an unavailable snapshot', () => {
    const retryLive = vi.fn();
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'UNAVAILABLE',
      errorStatus: 503,
      retry: retryLive,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <FourSourceWall
          apiUrl="http://127.0.0.1:3000"
          client={client}
          token="tok"
          sessionScope="scope-1"
          credentialId={1}
          siteId={SITE_ID}
          siteName="Site A"
          selectedCameraId={CAM_1.id}
          onSelectCamera={vi.fn()}
          cameras={[CAM_1]}
          enabled
          showModelObjects={false}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Live video and AI snapshot unavailable')).toBeTruthy();
    expect(screen.getByText(/Live video will retry automatically/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryLive).toHaveBeenCalledTimes(1);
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
            matchedPresentation: {
              image: rawImage,
              frame: rawFrame,
              overlayMetadata: overlay,
            },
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
    expect(cam1RawCall?.overlayMetadataVersion).toBe(2);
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

    Object.assign(captureCtx.controller, { uplinkStalled: true });
    view.rerender(renderWall('Stalled'));
    expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
    expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);
    Object.assign(captureCtx.controller, { uplinkStalled: false });

    // 2. Raw + aligned metadata ready -> automatically transitions to RawCameraMediaCanvas AI!
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: overlay,
      overlayCandidates: [overlay],
      matchedPresentation: {
        image: rawImage,
        frame: rawFrame,
        overlayMetadata: overlay,
      },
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

    // Briefly missing analysis must not switch this same session back to the webcam.
    const liveCanvas = screen.getByTestId('raw-camera-media-canvas');
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      hasMatchedPresentation: true,
      matchedPresentation: null,
      status: 'STALLED',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('Stalled'));
    expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBe(liveCanvas);
    expect(liveCanvas.hasAttribute('data-media-sequence')).toBe(false);
    expect(liveCanvas.closest('[aria-hidden="true"]')).not.toBeNull();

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
      matchedPresentation: {
        image: rawImage,
        frame: rawFrame,
        overlayMetadata: overlay,
      },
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

  it('draws supplemental positive PPE objects (IDs 5, 7, 9, 11, 13, 14) on selected Live tile and forwards supplemental-positive mode to background snapshot tile while keeping Person count strictly from tracked subjects', async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'vi');
    await i18n.changeLanguage('vi');
    hooks.snapshotCanvasProps.mockReset();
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
    const modelObjects = {
      modelFamily: 'yolo11s' as const,
      experimental: true as const,
      scope: 'OBJECT_DETECTION_ONLY' as const,
      artifactId: 'person-anchored-ppe',
      artifactSha256: 'c'.repeat(64),
      detections: [
        {
          classId: 0,
          className: 'Person' as const,
          confidence: 0.94,
          boundingBox: {
            x1: 0.1,
            y1: 0.1,
            x2: 0.4,
            y2: 0.8,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 5,
          className: 'Gloves' as const,
          confidence: 0.81,
          boundingBox: {
            x1: 0.12,
            y1: 0.5,
            x2: 0.2,
            y2: 0.6,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 11,
          className: 'Mask' as const,
          confidence: 0.86,
          boundingBox: {
            x1: 0.2,
            y1: 0.2,
            x2: 0.28,
            y2: 0.28,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 12,
          className: 'NO-Mask' as const,
          confidence: 0.77,
          boundingBox: {
            x1: 0.21,
            y1: 0.21,
            x2: 0.29,
            y2: 0.29,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 13,
          className: 'fullbody-Harness' as const,
          confidence: 0.72,
          boundingBox: {
            x1: 0.15,
            y1: 0.3,
            x2: 0.35,
            y2: 0.68,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 14,
          className: 'Lanyard-Hook' as const,
          confidence: 0.9,
          boundingBox: {
            x1: 0.35,
            y1: 0.45,
            x2: 0.44,
            y2: 0.56,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
      ],
    };
    const overlayWithExtraObjects: CameraOverlayMetadataFrame = {
      ...sampleOverlay(),
      detections: [],
      modelObjects,
    };

    hooks.raw.mockImplementation((opts: { cameraId: string }) =>
      opts.cameraId === CAM_1.id
        ? {
            image: rawImage,
            frame: rawFrame,
            overlayMetadata: overlayWithExtraObjects,
            overlayCandidates: [overlayWithExtraObjects],
            matchedPresentation: {
              image: rawImage,
              frame: rawFrame,
              overlayMetadata: overlayWithExtraObjects,
            },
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
    hooks.snapshot.mockImplementation((opts: { cameraId: string }) =>
      opts.cameraId === CAM_2.id
        ? {
            preview: {
              image: rawImage,
              frame: {
                cameraExternalId: CAM_2.externalId,
                sessionId: SESSION_A,
                sequenceNumber: '12',
                capturedAt: '2026-11-22T16:10:00.000Z',
                width: 640,
                height: 480,
                imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
                zonePolygons: [],
                detections: [],
                zoneDetections: [],
                modelObjects,
              },
            },
            status: 'LIVE',
            sourceKind: 'LIVE',
            capturedAt: '2026-11-22T16:10:00.000Z',
            errorStatus: null,
            isPolling: false,
            retry: vi.fn(),
          }
        : {
            preview: null,
            status: 'UNAVAILABLE',
            sourceKind: null,
            capturedAt: null,
            errorStatus: null,
            isPolling: false,
            retry: vi.fn(),
          },
    );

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
          showModelObjects
        />
      </QueryClientProvider>,
    );

    // Live tile draws ONLY positive supplemental VI plain names (never Person, NO-Mask or an untracked mask/glove)
    const drawnTexts = context.fillText.mock.calls.map((c) => String(c[0]));
    expect(drawnTexts).not.toContain('Găng tay 81%');
    expect(drawnTexts).not.toContain('Khẩu trang 86%');
    expect(drawnTexts).toContain('Dây đai toàn thân 72%');
    expect(drawnTexts).toContain('Móc dây an toàn 90%');
    expect(drawnTexts.some((t) => t.includes('Person') || t.includes('NO-Mask'))).toBe(false);

    // Person count strictly stays 0 (never counts supplemental PPE objects as people)
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).not.toMatch(
      /\b[1-9]\b/,
    );
    // Tile details labels supplemental PPE object count cleanly (4 positive objects, excluding Person & NO-Mask)
    expect(screen.getByTestId(`wall-tile-details-${CAM_1.id}`).textContent).toContain(
      '4 vật thể PPE',
    );

    // Background snapshot tile receives showModelObjects=true + explicit supplemental-positive mode & filterClasses
    expect(hooks.snapshotCanvasProps).toHaveBeenCalledWith(
      expect.objectContaining({
        showModelObjects: true,
        modelObjectMode: 'supplemental-positive',
        filterClasses: ['Gloves', 'Boots', 'Goggles', 'Mask', 'fullbody-Harness', 'Lanyard-Hook'],
      }),
    );
  });

  it.each([
    ['grid', 401],
    ['focus', 401],
    ['grid', 409],
    ['focus', 409],
    ['grid', 200],
    ['focus', 200],
  ] as const)(
    'handles %s Zone lookup HTTP %s without leaking denied pixels or invalid geometry',
    async (mode, status) => {
      const context = mockCanvasContext();
      if (status === 200)
        vi.mocked(client.getCameraObservationZones).mockResolvedValue({
          siteId: SITE_ID,
          cameraId: CAM_1.id,
          configurationVersion: 3,
          items: [],
          total: 0,
          unresolvedRegionCount: 0,
        });
      else
        vi.mocked(client.getCameraObservationZones).mockRejectedValue(
          new ApiError('http', 'Conflict', status),
        );
      const metadata = sampleOverlay();
      const frame = {
        cameraExternalId: CAM_1.externalId,
        sessionId: SESSION_A,
        sequenceNumber: '12',
        capturedAt: metadata.capturedAt,
        width: 640,
        height: 480,
      };
      const image = { naturalWidth: 640, naturalHeight: 480, alt: 'latest' };
      hooks.raw.mockReturnValue({
        image,
        frame: { ...frame, sequenceNumber: '15', capturedAt: '2026-11-22T16:10:00.100Z' },
        overlayMetadata: metadata,
        overlayCandidates: [metadata],
        matchedPresentation:
          status === 401
            ? null
            : {
                image: { ...image, alt: 'older' },
                frame,
                overlayMetadata: metadata,
              },
        hasMatchedPresentation: true,
        status: 'LIVE',
        errorStatus: null,
        retry: vi.fn(),
      });
      const scope = {
        apiUrl: 'http://127.0.0.1:3000',
        client,
        token: 'tok',
        sessionScope: 'scope-1',
        siteId: SITE_ID,
      };
      render(
        <QueryClientProvider client={queryClient}>
          {mode === 'grid' ? (
            <FourSourceWall
              {...scope}
              credentialId={1}
              selectedCameraId={CAM_1.id}
              onSelectCamera={vi.fn()}
              cameras={[CAM_1]}
              enabled
              showModelObjects
              onTilePreviewUpdate={vi.fn()}
            />
          ) : (
            <FocusedCameraMedia {...scope} camera={CAM_1} aiPaused={false} />
          )}
        </QueryClientProvider>,
      );
      if (status === 401) {
        await waitFor(() => expect(client.getCameraObservationZones).toHaveBeenCalled());
        await waitFor(() =>
          expect(
            screen.queryByTestId('raw-camera-media-canvas')?.hasAttribute('data-media-sequence') ??
              false,
          ).toBe(false),
        );
        return;
      }
      await waitFor(() =>
        expect(
          screen.queryByTestId('raw-camera-media-canvas')?.getAttribute('data-overlay-state'),
        ).toBe('stale_geometry_revision'),
      );
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('15');
      expect(
        screen.getByTestId('raw-camera-media-canvas').hasAttribute('data-overlay-precision'),
      ).toBe(false);
      expect(
        screen.getByTestId('raw-camera-media-canvas').hasAttribute('data-static-geometry-state'),
      ).toBe(false);
      expect(context.drawImage).toHaveBeenLastCalledWith(image, 0, 0, 640, 480);
      expect(screen.getByText(/Live video · refresh zones/)).toBeTruthy();
    },
  );

  it('uses matchedPresentation buffered pixels for delayed metadata in Grid and withholds moving overlays on unmatched raw without 250ms approximate fallback', () => {
    const context = mockCanvasContext();
    const onTilePreviewUpdate = vi.fn();
    const olderImage12 = {
      naturalWidth: 640,
      naturalHeight: 480,
      alt: 'grid-12',
    } as HTMLImageElement;
    const latestImage15 = {
      naturalWidth: 640,
      naturalHeight: 480,
      alt: 'grid-15',
    } as HTMLImageElement;
    const frame12 = {
      cameraExternalId: CAM_1.externalId,
      sessionId: SESSION_A,
      sequenceNumber: '12',
      capturedAt: '2026-11-22T16:10:00.000Z',
      width: 640,
      height: 480,
      imageDataUrl: 'data:image/jpeg;base64,GRID12',
    };
    const frame15 = {
      cameraExternalId: CAM_1.externalId,
      sessionId: SESSION_A,
      sequenceNumber: '15',
      capturedAt: '2026-11-22T16:10:00.100Z',
      width: 640,
      height: 480,
      imageDataUrl: 'data:image/jpeg;base64,GRID15',
    };
    const meta12 = sampleOverlay();

    hooks.raw.mockReturnValue({
      image: latestImage15,
      frame: frame15,
      overlayMetadata: meta12,
      overlayCandidates: [meta12],
      matchedPresentation: {
        image: olderImage12,
        frame: frame12,
        overlayMetadata: meta12,
      },
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });

    const renderWall = (siteName: string) => (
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
          showModelObjects
          onTilePreviewUpdate={onTilePreviewUpdate}
        />
      </QueryClientProvider>
    );

    const view = render(renderWall('Matched'));
    const canvas = screen.getByTestId('raw-camera-media-canvas');
    expect(canvas.getAttribute('data-media-sequence')).toBe('12');
    expect(canvas.getAttribute('data-overlay-state')).toBe('aligned_exact');
    expect(context.drawImage).toHaveBeenCalledWith(olderImage12, 0, 0, 640, 480);
    expect(context.drawImage.mock.calls[0]?.[0]).toBe(olderImage12);
    expect(context.drawImage).not.toHaveBeenCalledWith(latestImage15, 0, 0, 640, 480);
    expect(context.strokeRect).toHaveBeenCalled();

    // The buffered pair matches itself, but the live source keeps advancing.
    for (const lag of [250, 251]) {
      context.strokeRect.mockClear();
      hooks.raw.mockReturnValue({
        image: { ...latestImage15, alt: 'boundary-' + lag },
        frame: {
          ...frame15,
          capturedAt: new Date(Date.parse(frame12.capturedAt) + lag).toISOString(),
        },
        overlayMetadata: meta12,
        matchedPresentation: { frame: frame12, image: olderImage12, overlayMetadata: meta12 },
        hasMatchedPresentation: true,
        status: 'LIVE',
        errorStatus: null,
        retry: vi.fn(),
      });
      view.rerender(renderWall(String(lag)));
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe(lag === 250 ? '12' : '15');
      if (lag === 251) {
        expect(context.strokeRect).not.toHaveBeenCalled();
      }
    }
    // An expired seed must clear pixels and metadata while keeping the same drawing surface.
    context.clearRect.mockClear();
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      status: 'STALLED',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('WaitingForFreshFrame'));
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBe(canvas);
    expect(canvas.hasAttribute('data-media-sequence')).toBe(false);
    expect(canvas.hasAttribute('data-media-session')).toBe(false);
    expect(context.clearRect).toHaveBeenCalled();
    expect(screen.getByText('Connecting to live AI stream…')).toBeTruthy();
    expect(canvas.closest('[aria-hidden="true"]')).not.toBeNull();
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      status: 'CONNECTING',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('Reconnecting'));
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBe(canvas);
    expect(canvas.closest('[aria-hidden="true"]')).not.toBeNull();
    // Unmatched raw (matchedPresentation: null, 100ms behind -> within old 250ms approx window):
    // draws latestImage15 with static polygon only and ZERO moving overlays!
    context.drawImage.mockClear();
    context.stroke.mockClear();
    context.strokeRect.mockClear();
    context.fillText.mockClear();
    hooks.raw.mockReturnValue({
      image: latestImage15,
      frame: frame15,
      overlayMetadata: meta12,
      overlayCandidates: [meta12],
      matchedPresentation: null,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('Unmatched'));
    const unmatchedCanvas = screen.getByTestId('raw-camera-media-canvas');
    expect(unmatchedCanvas).toBe(canvas);
    expect(canvas.closest('[aria-hidden="true"]')).toBeNull();
    expect(unmatchedCanvas.getAttribute('data-media-sequence')).toBe('15');
    expect(unmatchedCanvas.getAttribute('data-overlay-state')).toBe('stale_time_alignment');
    expect(context.drawImage).toHaveBeenCalledWith(latestImage15, 0, 0, 640, 480);
    expect(context.stroke).toHaveBeenCalledTimes(1);
    expect(context.strokeRect).not.toHaveBeenCalled();
    expect(context.fillText).not.toHaveBeenCalled();

    // Latched session (hasMatchedPresentation: true) with expired matchedPresentation: null:
    // Fresh raw pixels resume without reusing expired boxes or evidence.
    context.drawImage.mockClear();
    context.strokeRect.mockClear();
    context.fillText.mockClear();
    hooks.raw.mockReturnValue({
      image: latestImage15,
      frame: frame15,
      overlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('LatchedExpired'));
    expect(context.drawImage).toHaveBeenCalledWith(latestImage15, 0, 0, 640, 480);
    expect(context.strokeRect).not.toHaveBeenCalled();
    expect(context.fillText).not.toHaveBeenCalled();
    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence')).toBe(
      '15',
    );
    expect(onTilePreviewUpdate.mock.lastCall?.[0].preview).toBeNull();
    expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
    expect(screen.queryByText('Connecting to live AI stream…')).toBeNull();
    expect(screen.queryByText('Live stream unavailable')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('keeps preliminary grid objects on canvas while snapshots use only original tracked pixels', () => {
    const context = mockCanvasContext();
    const update = vi.fn();
    const image = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const metadata = {
      ...sampleOverlay(),
      overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
      detections: [],
      zoneDetections: [],
      modelObjects: {
        schemaVersion: '1.0.0',
        detections: [
          {
            classId: 0,
            className: 'Person',
            confidence: 0.95,
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.8, coordinateSpace: 'NORMALIZED_0_1' },
          },
        ],
      },
    };
    const frame = { ...metadata, imageDataUrl: 'data:image/jpeg;base64,PRELIM' };
    const raw = {
      image,
      frame,
      overlayMetadata: metadata,
      matchedPresentation: { image, frame, overlayMetadata: metadata },
      hasMatchedPresentation: true,
      overlayCandidates: [metadata],
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    };
    hooks.raw.mockReturnValue(raw);
    const wall = () => (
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
          cameras={[CAM_1]}
          enabled
          showModelObjects
          onTilePreviewUpdate={update}
        />
      </QueryClientProvider>
    );
    const view = render(wall());
    expect(update.mock.lastCall?.[0].preview).toBeNull();
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).not.toContain(
      '0 Person',
    );
    expect(context.strokeRect).toHaveBeenCalled();
    const trackedImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const trackedMetadata = { ...sampleOverlay(), sequenceNumber: '11' };
    hooks.raw.mockReturnValue({
      ...raw,
      trackedPresentation: {
        image: trackedImage,
        frame: { ...frame, sequenceNumber: '11', imageDataUrl: 'data:image/jpeg;base64,TRACKED' },
        overlayMetadata: trackedMetadata,
      },
    });
    view.rerender(wall());
    expect(update.mock.lastCall?.[0].preview.image).toBe(trackedImage);
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).toContain(
      'Latest analysis',
    );
    expect(update.mock.lastCall?.[0].preview.frame.sequenceNumber).toBe('11');
    expect(update.mock.lastCall?.[0].preview.frame.imageDataUrl).toBe(
      'data:image/jpeg;base64,TRACKED',
    );
    hooks.raw.mockReturnValue({
      ...raw,
      trackedPresentation: {
        image: trackedImage,
        frame: { ...frame, sequenceNumber: '11' },
        overlayMetadata: { ...trackedMetadata, zonePolygons: [] },
      },
    });
    view.rerender(wall());
    expect(update.mock.lastCall?.[0].preview).toBeNull();
    expect(screen.getByTestId(`wall-source-badge-${CAM_1.id}`).textContent).toContain(
      'Live · Tracking pending',
    );
    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence')).toBe(
      '12',
    );
  });

  it('passes startupUplinkReady to useScopedCameraMedia only for the selected live tile whose browser uplink is uploading on WSS', () => {
    hooks.raw.mockClear();
    const makeCtx = (
      cameraId: string,
      transportMode: 'idle' | 'http-fallback' | 'wss',
      phase: 'uploading' | 'stopped' = 'uploading',
    ) => ({
      target: {
        apiUrl: 'http://127.0.0.1:3000',
        token: 'tok',
        siteId: SITE_ID,
        cameraId,
        cameraName: CAM_1.name ?? 'Camera 1',
        supported: true,
        canWrite: true,
        cameraInactive: false,
        onRevoked: vi.fn(),
      },
      controller: {
        stream: null,
        phase,
        transportMode,
        issue: null,
        devices: [],
        selectedDeviceId: '',
        selectDeviceId: vi.fn(),
        framesUploaded: 4,
        framesDropped: 0,
        lastAcceptedAt: '2026-12-08T21:10:20.000Z',
        intervalMs: 1000,
        videoRef: { current: null },
        start: vi.fn(),
        stop: vi.fn(),
      },
      register: vi.fn(),
      busy: phase === 'uploading',
    });

    const renderWall = (ctx: ReturnType<typeof makeCtx>, selectedCameraId: string = CAM_1.id) => (
      <QueryClientProvider client={queryClient}>
        <BrowserCaptureContext.Provider value={ctx}>
          <FourSourceWall
            apiUrl="http://127.0.0.1:3000"
            client={client}
            token="tok"
            sessionScope="scope-1"
            credentialId={1}
            siteId={SITE_ID}
            selectedCameraId={selectedCameraId}
            onSelectCamera={vi.fn()}
            cameras={[CAM_1, CAM_2]}
            enabled
            showModelObjects={false}
          />
        </BrowserCaptureContext.Provider>
      </QueryClientProvider>
    );

    const view = render(renderWall(makeCtx(CAM_1.id, 'http-fallback')));
    const latestArgsFor = (cameraId: string) =>
      [...hooks.raw.mock.calls].reverse().find((call) => call[0]?.cameraId === cameraId)?.[0];

    expect(latestArgsFor(CAM_1.id)?.startupUplinkReady).toBe(false);
    expect(latestArgsFor(CAM_2.id)?.startupUplinkReady).toBe(false);

    view.rerender(renderWall(makeCtx(CAM_1.id, 'wss')));
    expect(latestArgsFor(CAM_1.id)?.startupUplinkReady).toBe(true);
    expect(latestArgsFor(CAM_2.id)?.startupUplinkReady).toBe(false);

    // Switching selected tile to CAM_2 while CAM_1 is uploading must keep startupUplinkReady false on both
    view.rerender(renderWall(makeCtx(CAM_1.id, 'wss'), CAM_2.id));
    expect(latestArgsFor(CAM_1.id)?.startupUplinkReady).toBe(false);
    expect(latestArgsFor(CAM_2.id)?.startupUplinkReady).toBe(false);

    // Different siteId or paused AI work must keep startupUplinkReady false on CAM_1
    const otherSiteCtx = {
      ...makeCtx(CAM_1.id, 'wss'),
      target: { ...makeCtx(CAM_1.id, 'wss').target, siteId: 'other-site' },
    };
    view.rerender(renderWall(otherSiteCtx, CAM_1.id));
    expect(latestArgsFor(CAM_1.id)?.startupUplinkReady).toBe(false);

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <BrowserCaptureContext.Provider value={makeCtx(CAM_1.id, 'wss')}>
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
            isAiWorkPaused
            showModelObjects={false}
          />
        </BrowserCaptureContext.Provider>
      </QueryClientProvider>,
    );
    expect(latestArgsFor(CAM_1.id)?.startupUplinkReady).toBe(false);
  });

  it('shows truthful stale-frame, zone-refresh, and AI-recovery status on live grid tiles without blaming AI snapshot or fabricating 1ms lag (EN/VI)', async () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: CAM_1.externalId,
      sessionId: SESSION_A,
      sequenceNumber: '12',
      capturedAt: '2026-11-22T16:10:00.000Z',
      width: 640,
      height: 480,
    };

    const renderWall = (siteName: string) => (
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

    // 1) STALLED live stream (no fresh frame, errorStatus=null):
    // must classify as Camera source unavailable (not AI snapshot unavailable) with fresh-frame + auto-retry guidance
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'STALLED',
      error: 'Camera connection did not supply a fresh video frame.',
      errorStatus: null,
      retry: vi.fn(),
    });
    const view = render(renderWall('Stalled'));
    expect(screen.getByTestId(`wall-failure-kind-${CAM_1.id}`).textContent).toBe(
      'Camera source unavailable',
    );
    expect(screen.getByTestId(`wall-video-viewport-${CAM_1.id}`).textContent).toMatch(
      /Waiting for a fresh camera image/i,
    );
    expect(screen.getByTestId(`wall-video-viewport-${CAM_1.id}`).textContent).toMatch(
      /Live video will retry automatically/i,
    );

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId(`wall-failure-kind-${CAM_1.id}`).textContent).toBe(
      'Nguồn camera không khả dụng',
    );
    expect(screen.getByTestId(`wall-video-viewport-${CAM_1.id}`).textContent).toMatch(
      /Đang chờ hình ảnh mới từ camera/i,
    );
    expect(screen.getByTestId(`wall-video-viewport-${CAM_1.id}`).textContent).toMatch(
      /tự kết nối lại video/i,
    );
    await i18n.changeLanguage('en');

    // 2) STALE_TIME_ALIGNMENT (600ms lag): keeps live video, reports real 600ms lag + automatic catch-up recovery hint
    const olderMeta = sampleOverlay();
    const laggedFrame = {
      ...rawFrame,
      sequenceNumber: '15',
      capturedAt: '2026-11-22T16:10:00.600Z',
    };
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: laggedFrame,
      overlayMetadata: olderMeta,
      overlayCandidates: [olderMeta],
      matchedPresentation: null,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('Lag600'));
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).toContain(
      'AI lag 600ms',
    );
    expect(screen.getByTestId(`wall-overlay-recovery-hint-${CAM_1.id}`).textContent).toMatch(
      /moving boxes resume when AI catches up/i,
    );

    // 3) PREVIEW_AHEAD_OF_RAW (metadata newer than raw frame): must NOT fabricate "AI lag 1ms"
    const aheadMeta = sampleOverlay();
    aheadMeta.sequenceNumber = '18';
    aheadMeta.capturedAt = '2026-11-22T16:10:00.900Z';
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: aheadMeta,
      overlayCandidates: [aheadMeta],
      matchedPresentation: null,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(renderWall('Ahead'));
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).not.toMatch(
      /AI lag 1ms/i,
    );
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).toMatch(
      /waiting for matching AI overlays/i,
    );
    expect(screen.getByTestId(`wall-overlay-recovery-hint-${CAM_1.id}`).textContent).toMatch(
      /moving boxes resume when AI catches up/i,
    );

    // 4) STALE_GEOMETRY_REVISION (zones 409): bottom status explains zone settings changed rather than generic awaiting AI
    vi.mocked(client.getCameraObservationZones).mockRejectedValue(
      new ApiError('http', 'Conflict', 409),
    );
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: laggedFrame,
      overlayMetadata: olderMeta,
      overlayCandidates: [olderMeta],
      matchedPresentation: {
        image: rawImage,
        frame: rawFrame,
        overlayMetadata: olderMeta,
      },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    queryClient.clear();
    view.rerender(renderWall('StaleZones'));
    await waitFor(() => {
      expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).toMatch(
        /Zone settings changed/i,
      );
    });
    await i18n.changeLanguage('vi');
    expect(screen.getByTestId(`wall-people-state-${CAM_1.id}`).textContent).toMatch(
      /Cấu hình vùng đã thay đổi/i,
    );
    await i18n.changeLanguage('en');
  });
});
