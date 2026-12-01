// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraOverlayMetadataFrame } from '@smartsite/contracts/camera-preview';
import type { CameraResponse } from '@smartsite/contracts/management';
import type { RawCameraMediaCanvasProps } from '../cameras/RawCameraMediaCanvas';
import type { BrowserCameraUplinkController } from '../cameras/useBrowserCameraUplink';
import { BrowserCaptureContext } from '../cameras/useSessionBrowserCameraUplink';
import { FocusedCameraMedia } from './FocusedCameraMedia';

const hooks = vi.hoisted(() => ({ snapshot: vi.fn(), raw: vi.fn(), recorded: vi.fn() }));
const rawCanvasMock = vi.hoisted(() => ({
  props: vi.fn(),
  useReal: false,
}));

vi.mock('../cameras/useScopedCameraPreview', () => ({ useScopedCameraPreview: hooks.snapshot }));
vi.mock('../cameras/useScopedCameraMedia', () => ({ useScopedCameraMedia: hooks.raw }));
vi.mock('../cameras/useScopedRecordedVideo', () => ({ useScopedRecordedVideo: hooks.recorded }));
vi.mock('../cameras/ScopedRealtimePreviewCanvas', () => ({
  ScopedRealtimePreviewCanvas: () => <div data-testid="ai-overlay" />,
}));
vi.mock('../cameras/RawCameraMediaCanvas', async () => {
  const actual = await vi.importActual<typeof import('../cameras/RawCameraMediaCanvas')>(
    '../cameras/RawCameraMediaCanvas',
  );
  return {
    RawCameraMediaCanvas: (rawProps: RawCameraMediaCanvasProps) => {
      rawCanvasMock.props(rawProps);
      return rawCanvasMock.useReal ? (
        <actual.RawCameraMediaCanvas {...rawProps} />
      ) : (
        <div data-testid="raw-media" />
      );
    },
  };
});

const props = {
  apiUrl: 'https://backend.example',
  client: {} as SmartSiteManagementClient,
  token: 'private',
  sessionScope: 'scope',
  siteId: 'site',
  aiPaused: false,
  camera: { id: 'camera', externalId: 'camera-source', name: 'Camera' } as CameraResponse,
};

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const ZONE_POLYGONS = [
  {
    regionId: 'region-1',
    geometryVersion: 1,
    coordinates: [
      [0.25, 0.5],
      [0.75, 0.5],
      [0.5, 0.75],
    ] as [number, number][],
  },
];

function sampleOverlayMetadata(
  overrides: Partial<CameraOverlayMetadataFrame> = {},
): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: 'camera-source',
    sessionId: SESSION_A,
    sequenceNumber: '12',
    capturedAt: '2026-11-22T16:10:00.000Z',
    width: 1280,
    height: 960,
    zoneAnchor: 'BOTTOM_CENTER',
    zonePolygons: ZONE_POLYGONS,
    detections: [
      {
        trackId: 1,
        label: 'MISSING HARD HAT',
        active: true,
        confidence: 0.92,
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
    ...overrides,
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
    measureText: vi.fn(() => ({ width: 48 })),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  return context;
}

beforeEach(() => {
  rawCanvasMock.useReal = false;
  rawCanvasMock.props.mockReset();
  hooks.snapshot
    .mockReset()
    .mockReturnValue({ preview: {}, isLoading: false, errorStatus: null, retry: vi.fn() });
  hooks.raw.mockReset().mockReturnValue({
    image: {},
    frame: {},
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  hooks.recorded.mockReset().mockReturnValue({
    videoUrl: 'blob:recorded',
    isLoading: false,
    errorStatus: null,
    retry: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('defaults to Live AI multiplexed stream without redundant GET /preview polling, and keeps optional AI snapshot and Recorded views separate', () => {
  render(<FocusedCameraMedia {...props} />);
  // Default view is Live AI multiplexed (raw video-stream + metadataVersion=1), NOT slow snapshot.
  expect(screen.queryByTestId('ai-overlay')).toBeNull();
  expect(screen.getByTestId('raw-media')).toBeTruthy();
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);
  expect(hooks.raw.mock.lastCall?.[0].overlayMetadataVersion).toBe(1);
  expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
  expect(hooks.recorded.mock.lastCall?.[0].enabled).toBe(false);
  expect(
    screen.getByRole('button', { name: 'Live source video' }).getAttribute('aria-pressed'),
  ).toBe('true');

  // Optional legacy AI snapshot inspection remains explicitly selectable.
  fireEvent.click(screen.getByRole('button', { name: 'AI snapshot' }));
  expect(screen.getByTestId('ai-overlay')).toBeTruthy();
  expect(screen.queryByTestId('raw-media')).toBeNull();
  expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(true);
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(false);
  expect(hooks.recorded.mock.lastCall?.[0].enabled).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Recorded source video' }));
  expect(screen.queryByTestId('ai-overlay')).toBeNull();
  expect(screen.queryByTestId('raw-media')).toBeNull();
  expect(document.querySelector('video')?.getAttribute('src')).toBe('blob:recorded');
  expect(document.querySelector('video')?.hasAttribute('controls')).toBe(true);
  expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(false);
  expect(hooks.recorded.mock.lastCall?.[0].enabled).toBe(true);
});

it('paused state disables every transport and shows single calm paused status without duplicate footer label', () => {
  render(<FocusedCameraMedia {...props} aiPaused />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('AI paused');
  expect(screen.getByTestId('focused-people-state').textContent).toBe('Person count unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Recorded source video' }));
  for (const hook of Object.values(hooks)) expect(hook.mock.lastCall?.[0].enabled).toBe(false);
  expect(document.querySelector('video')).toBeNull();
  expect(screen.queryByTestId('ai-overlay')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('disabled');
});

it('a forbidden selected source shows unavailable without replaying the last AI snapshot', () => {
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'HALTED',
    errorStatus: 403,
    retry: vi.fn(),
  });
  render(<FocusedCameraMedia {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Live source video' }));
  expect(screen.queryByTestId('ai-overlay')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('unavailable');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('keeps full Camera and Site context available in the expandable details', () => {
  render(
    <FocusedCameraMedia
      {...props}
      siteCode="SITE-ALPHA"
      siteName="Long construction site context"
      camera={{ ...props.camera, name: 'Long camera context' }}
    />,
  );
  const details = screen.getByTestId('focused-technical-details');
  fireEvent.click(details.querySelector('summary')!);
  expect((details as HTMLDetailsElement).open).toBe(true);
  expect(details.textContent).toContain('SITE-ALPHA · Long construction site context');
  expect(details.textContent).toContain('Long camera context');
});

it('paints exact aligned pixel-free overlays by default in Live mode, syncs live detections to Evidence callback, withholds stale moving boxes past lag threshold, and fails closed on session mismatch', () => {
  rawCanvasMock.useReal = true;
  const context = mockCanvasContext();
  const onAiSnapshotUpdate = vi.fn();
  const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const rawFrame = {
    cameraExternalId: 'camera-source',
    sessionId: SESSION_A,
    sequenceNumber: '12',
    capturedAt: '2026-11-22T16:10:00.000Z',
    width: 640,
    height: 480,
  };
  const exactOverlay = sampleOverlayMetadata();
  const aheadOverlay = sampleOverlayMetadata({
    sequenceNumber: '14',
    capturedAt: '2026-11-22T16:10:00.200Z',
    detections: [],
  });

  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: aheadOverlay,
    overlayCandidates: [exactOverlay, aheadOverlay],
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });

  const view = render(<FocusedCameraMedia {...props} onAiSnapshotUpdate={onAiSnapshotUpdate} />);

  const canvas = screen.getByTestId('raw-camera-media-canvas');
  expect(canvas.getAttribute('data-overlay-state')).toBe('aligned_exact');
  expect(canvas.getAttribute('data-overlay-precision')).toBe('exact');
  expect(screen.getByTestId('focused-source-state').textContent).toContain('Live · AI synced');
  expect(screen.getByTestId('focused-people-state').textContent).toContain('1 Person detection(s)');
  // Evidence callback & capturedAt stay synchronized to matched candidate seq=12, not ahead seq=14.
  expect(onAiSnapshotUpdate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      status: 'LIVE',
      capturedAt: '2026-11-22T16:10:00.000Z',
      preview: expect.objectContaining({
        image: rawImage,
        frame: expect.objectContaining({
          sequenceNumber: '12',
          capturedAt: '2026-11-22T16:10:00.000Z',
        }),
      }),
    }),
    false,
  );
  expect(context.drawImage).toHaveBeenCalledWith(rawImage, 0, 0, 640, 480);
  expect(context.stroke).toHaveBeenCalledTimes(1);
  expect(context.strokeRect).toHaveBeenCalled();

  // Stale lag (600ms > 250ms threshold): keep live video + static zone polygon, withhold moving boxes.
  context.stroke.mockClear();
  context.strokeRect.mockClear();
  context.fillText.mockClear();
  const laggedRawFrame = {
    ...rawFrame,
    sequenceNumber: '15',
    capturedAt: '2026-11-22T16:10:00.600Z',
  };
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: laggedRawFrame,
    overlayMetadata: exactOverlay,
    overlayCandidates: [exactOverlay],
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(
    <FocusedCameraMedia {...props} siteCode="SITE-LAG" onAiSnapshotUpdate={onAiSnapshotUpdate} />,
  );
  expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-overlay-state')).toBe(
    'stale_time_alignment',
  );
  expect(screen.getByTestId('focused-source-state').textContent).toContain(
    'Live video · AI overlays paused',
  );
  expect(context.stroke).toHaveBeenCalledTimes(1);
  expect(context.strokeRect).not.toHaveBeenCalled();
  expect(context.fillText).not.toHaveBeenCalled();

  // Cross-session mismatch: drop BOTH static zone polygons and moving boxes fail-closed.
  context.stroke.mockClear();
  context.strokeRect.mockClear();
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: sampleOverlayMetadata({ sessionId: SESSION_B }),
    overlayCandidates: [],
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(
    <FocusedCameraMedia
      {...props}
      siteCode="SITE-MISMATCH"
      onAiSnapshotUpdate={onAiSnapshotUpdate}
    />,
  );
  expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-overlay-state')).toBe(
    'mismatch_session',
  );
  expect(context.stroke).not.toHaveBeenCalled();
  expect(context.strokeRect).not.toHaveBeenCalled();
});

it('uses native local srcObject ONLY as a labeled fallback while waiting/no AI, switches to RawCameraMediaCanvas once live AI metadata arrives, and fails closed on 403/stop/mismatch', () => {
  rawCanvasMock.useReal = true;
  const context = mockCanvasContext();
  const fakeStream = { id: 'local-stream-1' } as unknown as MediaStream;
  const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const rawFrame = {
    cameraExternalId: 'camera-source',
    sessionId: SESSION_A,
    sequenceNumber: '12',
    capturedAt: '2026-11-22T16:10:00.000Z',
    width: 640,
    height: 480,
  };
  const exactOverlay = sampleOverlayMetadata();

  const makeCaptureValue = (overrides?: {
    cameraId?: string;
    phase?: BrowserCameraUplinkController['phase'];
    stream?: MediaStream | null;
  }) => ({
    target: {
      apiUrl: props.apiUrl,
      token: props.token,
      siteId: props.siteId,
      cameraId: overrides?.cameraId ?? props.camera.id,
      cameraName: 'Camera',
      supported: true,
      canWrite: true,
      cameraInactive: false,
      onRevoked: () => {},
    },
    controller: {
      stream: overrides && 'stream' in overrides ? overrides.stream : fakeStream,
      phase: overrides?.phase ?? 'uploading',
      issue: null,
      devices: [],
      selectedDeviceId: '',
      selectDeviceId: vi.fn(),
      framesUploaded: 5,
      framesDropped: 0,
      lastAcceptedAt: '2026-11-22T16:10:00.000Z',
      intervalMs: 67,
      videoRef: { current: null },
      start: vi.fn(),
      stop: vi.fn(),
    } as BrowserCameraUplinkController,
    register: vi.fn(),
    busy: true,
  });

  // Phase 1: Capturer starts uploading while server live AI stream is still connecting (no metadata yet).
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'CONNECTING',
    errorStatus: null,
    retry: vi.fn(),
  });
  const view = render(
    <BrowserCaptureContext.Provider value={makeCaptureValue()}>
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );

  // Capturing browser STILL subscribes to Live AI multiplexed stream (metadataVersion=1).
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);
  expect(hooks.raw.mock.lastCall?.[0].overlayMetadataVersion).toBe(1);
  expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
  // While awaiting live AI, native srcObject renders as an explicitly labeled fallback with zero AI boxes on video.
  const localVideo = screen.getByTestId('local-browser-camera-video') as HTMLVideoElement;
  expect(localVideo.srcObject).toBe(fakeStream);
  expect(playSpy).toHaveBeenCalled();
  expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
  expect(screen.getByTestId('focused-source-state').textContent).toContain(
    'Live local fallback · awaiting AI',
  );
  expect(screen.getByTestId('focused-people-state').textContent).toContain(
    'no AI boxes on native video',
  );

  // Phase 2: Server raw frame + aligned AI overlay-metadata arrive -> automatically switches to RawCameraMediaCanvas AI!
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: exactOverlay,
    overlayCandidates: [exactOverlay],
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(
    <BrowserCaptureContext.Provider value={makeCaptureValue()}>
      <FocusedCameraMedia {...props} siteCode="SITE-AI-READY" />
    </BrowserCaptureContext.Provider>,
  );
  expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
  expect(localVideo.srcObject).toBeNull();
  const canvas = screen.getByTestId('raw-camera-media-canvas');
  expect(canvas.getAttribute('data-overlay-state')).toBe('aligned_exact');
  expect(screen.getByTestId('focused-source-state').textContent).toContain('Live · AI synced');
  expect(screen.getByTestId('focused-people-state').textContent).toContain('1 Person detection(s)');
  expect(context.stroke).toHaveBeenCalledTimes(1);
  expect(context.strokeRect).toHaveBeenCalled();

  // Phase 3: Real useScopedCameraMedia emits UNAVAILABLE on 503 -> falls back to labeled native srcObject (no AI).
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'UNAVAILABLE',
    errorStatus: 503,
    retry: vi.fn(),
  });
  view.rerender(
    <BrowserCaptureContext.Provider value={makeCaptureValue()}>
      <FocusedCameraMedia {...props} siteCode="SITE-NO-AI" />
    </BrowserCaptureContext.Provider>,
  );
  expect(screen.getByTestId('local-browser-camera-video')).toBeTruthy();
  expect(screen.getByTestId('focused-source-state').textContent).toContain(
    'Live local fallback (no AI)',
  );
  expect(screen.getByTestId('focused-people-state').textContent).toContain(
    'no AI overlays on native video',
  );

  // Phase 3b: 429 rate-limited fails closed without mounting local srcObject.
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'UNAVAILABLE',
    errorStatus: 429,
    retry: vi.fn(),
  });
  view.rerender(
    <BrowserCaptureContext.Provider value={makeCaptureValue()}>
      <FocusedCameraMedia {...props} siteCode="SITE-429" />
    </BrowserCaptureContext.Provider>,
  );
  expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();

  // Phase 4: Auth revocation / 403 MUST fail closed — never show native srcObject fallback.
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'HALTED',
    errorStatus: 403,
    retry: vi.fn(),
  });
  view.rerender(
    <BrowserCaptureContext.Provider value={makeCaptureValue()}>
      <FocusedCameraMedia {...props} siteCode="SITE-DENIED" />
    </BrowserCaptureContext.Provider>,
  );
  expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('restricted or unavailable');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

  // Phase 5: Stopping capture or switching to a different camera never attaches local srcObject.
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'CONNECTING',
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(
    <BrowserCaptureContext.Provider value={makeCaptureValue({ phase: 'stopped', stream: null })}>
      <FocusedCameraMedia {...props} siteCode="SITE-STOPPED" />
    </BrowserCaptureContext.Provider>,
  );
  expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);

  view.rerender(
    <BrowserCaptureContext.Provider
      value={makeCaptureValue({
        cameraId: 'different-camera',
        phase: 'uploading',
        stream: fakeStream,
      })}
    >
      <FocusedCameraMedia {...props} siteCode="SITE-OTHER-CAM" />
    </BrowserCaptureContext.Provider>,
  );
  expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);
});
