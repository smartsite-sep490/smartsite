// @vitest-environment jsdom
import { updateSeen } from './recentPpeState';
import { RecentPpe } from './RecentPpe';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@smartsite/api-client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraOverlayMetadataFrame } from '@smartsite/contracts/camera-preview';
import type { CameraResponse } from '@smartsite/contracts/management';
import i18n from '../../i18n';
import type { RawCameraMediaCanvasProps } from '../cameras/RawCameraMediaCanvas';
import type { BrowserCameraUplinkController } from '../cameras/useBrowserCameraUplink';
import { BrowserCaptureContext } from '../cameras/useSessionBrowserCameraUplink';
import { DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS } from '../cameras/liveOverlayAlignment';
import { FocusedCameraMedia } from './FocusedCameraMedia';
import {
  LIVE_ACTIVE_PEOPLE_GRACE_MS,
  LIVE_EMPTY_SCENE_CAPTURE_GAP_MS,
  LIVE_EMPTY_SCENE_GRACE_MS,
  LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS,
  LIVE_OPENING_REVEAL_MAX_WAIT_MS,
  LIVE_STALLED_REBUFFER_GRACE_MS,
} from './focusedLiveUiStability';

const hooks = vi.hoisted(() => ({ snapshot: vi.fn(), raw: vi.fn() }));
const rawCanvasMock = vi.hoisted(() => ({
  props: vi.fn(),
  useReal: false,
}));

const scopedCanvasMock = vi.hoisted(() => ({
  props: vi.fn(),
}));

vi.mock('../cameras/useScopedCameraPreview', () => ({ useScopedCameraPreview: hooks.snapshot }));
vi.mock('../cameras/useScopedCameraMedia', () => ({ useScopedCameraMedia: hooks.raw }));
vi.mock('../cameras/ScopedRealtimePreviewCanvas', () => ({
  ScopedRealtimePreviewCanvas: (canvasProps: Record<string, unknown>) => {
    scopedCanvasMock.props(canvasProps);
    return <div data-testid="ai-overlay" />;
  },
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

it('requires sustained vest evidence, bridges brief gaps and clears on missing or track change', () => {
  const frame = sampleOverlayMetadata();
  const person = frame.detections[0]!;
  function packet(ms: number, status: 'PRESENT' | 'UNKNOWN' | 'MISSING', trackId = 1) {
    return {
      ...frame,
      overlayStage: 'TRACKED_ANALYSIS' as const,
      capturedAt: new Date(ms).toISOString(),
      detections: [
        {
          ...person,
          confirmedMissingItems: [],
          active: false,
          trackId,
          ppeStatus: { ...person.ppeStatus, SAFETY_VEST: status },
        },
      ],
    };
  }
  const missing = packet(0, 'MISSING');
  const confirmed = updateSeen(
    {},
    {
      ...missing,
      detections: [
        { ...missing.detections[0]!, active: true, confirmedMissingItems: ['SAFETY_VEST'] },
      ],
    },
    0,
  );
  expect(confirmed['1/SAFETY_VEST']?.missing).toBe(true);
  expect(updateSeen(confirmed, packet(800, 'UNKNOWN'), 800)).toEqual(confirmed);
  expect(updateSeen(confirmed, packet(800, 'PRESENT'), 800)['1/SAFETY_VEST']?.confirmed).toBe(
    false,
  );
  expect(updateSeen(confirmed, packet(1200, 'UNKNOWN'), 1200)).toEqual({});
  const first = updateSeen({}, packet(0, 'PRESENT'), 0);
  expect(first['1/SAFETY_VEST']?.confirmed).toBe(false);
  const held = updateSeen(first, packet(350, 'PRESENT'), 350);
  expect(held['1/SAFETY_VEST']?.confirmed).toBe(true);
  expect(updateSeen(held, packet(550, 'UNKNOWN'), 550)).toEqual(held);
  expect(updateSeen(held, packet(550, 'MISSING'), 550)).toEqual({});
  expect(updateSeen(held, packet(550, 'UNKNOWN', 2), 550)).toEqual({});
  expect(updateSeen(held, packet(1550, 'UNKNOWN'), 1550)).toEqual({});

  const moving = (at: number, x1: number) => {
    const next = packet(at, 'UNKNOWN');
    next.detections[0]!.boundingBox = {
      ...next.detections[0]!.boundingBox,
      x1,
      x2: x1 + 0.3,
    };
    return next;
  };
  const step = updateSeen(held, moving(600, 0.3), 600);
  const moved = updateSeen(step, moving(800, 0.5), 800);
  expect(moved['1/SAFETY_VEST']?.confirmed).toBe(true);
  expect(updateSeen(moved, moving(1550, 0.5), 1550)).toEqual({});
});

it('keeps a confirmed missing item when another packet arrives before paint, then expires it', () => {
  vi.useFakeTimers();
  try {
    const packet = {
      ...sampleOverlayMetadata(),
      capturedAt: new Date().toISOString(),
      overlayStage: 'TRACKED_ANALYSIS' as const,
    };
    const view = render(<RecentPpe packet={packet} />);
    const unknown = {
      ...packet,
      sequenceNumber: '13',
      detections: [
        {
          ...packet.detections[0]!,
          confirmedMissingItems: [],
          ppeStatus: { HARD_HAT: 'UNKNOWN' as const, SAFETY_VEST: 'UNKNOWN' as const },
        },
      ],
    };
    view.rerender(<RecentPpe packet={unknown} />);
    act(() => vi.advanceTimersByTime(40));
    expect(view.container.textContent).toContain('#1');
    act(() => vi.advanceTimersByTime(1160));
    expect(view.container.textContent).not.toContain('#1');
  } finally {
    vi.useRealTimers();
  }
});

it.each(['region', 'width', 'height', 'position'] as const)(
  'clears PPE for a reused track on a change of %s before repaint',
  (change) => {
    vi.useFakeTimers();
    try {
      const packet = {
        ...sampleOverlayMetadata(),
        capturedAt: new Date().toISOString(),
        overlayStage: 'TRACKED_ANALYSIS' as const,
      };
      const view = render(<RecentPpe packet={packet} />);
      act(() => vi.advanceTimersByTime(40));
      expect(view.container.textContent).toContain('#1');
      const revised = {
        ...packet,
        capturedAt: new Date().toISOString(),
        ...(change === 'region'
          ? { zonePolygons: [{ ...ZONE_POLYGONS[0]!, geometryVersion: 2 }] }
          : change === 'position'
            ? {}
            : { [change]: packet[change] / 2 }),
        detections: [
          {
            ...packet.detections[0]!,
            ...(change === 'position'
              ? { boundingBox: { ...packet.detections[0]!.boundingBox, x1: 0.6, x2: 0.9 } }
              : {}),
            confirmedMissingItems: [],
            ppeStatus: { HARD_HAT: 'UNKNOWN' as const, SAFETY_VEST: 'UNKNOWN' as const },
          },
        ],
      };
      view.rerender(<RecentPpe packet={revised} />);
      expect(view.container.textContent).not.toContain('#1');
      act(() => vi.advanceTimersByTime(40));
      expect(view.container.textContent).not.toContain('#1');
    } finally {
      vi.useRealTimers();
    }
  },
);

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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('does not publish preliminary empty tracks as a zero-person analyzed snapshot', () => {
  const image = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const metadata = {
    ...sampleOverlayMetadata(),
    overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
    detections: [],
    zoneDetections: [],
  };
  const frame = { ...metadata, width: 640, height: 480 };
  hooks.raw.mockReturnValue({
    image,
    frame,
    overlayMetadata: metadata,
    matchedPresentation: { image, frame, overlayMetadata: metadata },
    hasMatchedPresentation: true,
    overlayCandidates: [metadata],
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  const update = vi.fn();
  const { rerender } = render(<FocusedCameraMedia {...props} onAiSnapshotUpdate={update} />);
  expect(update.mock.lastCall?.[0].preview).toBeNull();
  expect(screen.getByTestId('focused-people-state').textContent).not.toContain('No person');
  expect(screen.getByTestId('focused-people-state').textContent).toContain('Counting people');
  const trackedMetadata = sampleOverlayMetadata({
    sequenceNumber: '11',
    capturedAt: '2026-11-22T16:09:59.900Z',
  });
  const trackedImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const trackedPresentation = {
    image: trackedImage,
    frame: { ...frame, sequenceNumber: '11', capturedAt: trackedMetadata.capturedAt },
    overlayMetadata: trackedMetadata,
  };
  hooks.raw.mockReturnValue({
    ...hooks.raw.mock.results[0]?.value,
    trackedPresentation,
    trackedOverlayMetadata: trackedMetadata,
  });
  rerender(<FocusedCameraMedia {...props} onAiSnapshotUpdate={update} />);
  expect(update.mock.lastCall?.[0].preview.image).toBe(trackedImage);
  expect(update.mock.lastCall?.[0].preview.frame.sequenceNumber).toBe('11');
  expect(update.mock.lastCall?.[0].capturedAt).toBe(trackedMetadata.capturedAt);
  expect(rawCanvasMock.props.mock.lastCall?.[0].frame.sequenceNumber).toBe('12');
  expect(screen.getByTestId('focused-people-state').textContent).toContain('Latest analysis');
  hooks.raw.mockReturnValue({
    ...hooks.raw.mock.results[0]?.value,
    trackedPresentation: {
      ...trackedPresentation,
      overlayMetadata: { ...trackedMetadata, zonePolygons: [] },
    },
  });
  rerender(<FocusedCameraMedia {...props} onAiSnapshotUpdate={update} />);
  expect(update.mock.lastCall?.[0].preview).toBeNull();
  expect(screen.getByTestId('focused-source-state').textContent).toContain(
    'Live · Tracking pending',
  );
  expect(rawCanvasMock.props.mock.lastCall?.[0].frame.sequenceNumber).toBe('12');
});

it('defaults to Live AI multiplexed stream without redundant GET /preview polling, keeps optional AI snapshot separate, and omits unused Recorded video mode', () => {
  render(<FocusedCameraMedia {...props} />);
  // Default view is Live AI multiplexed (raw video-stream + metadataVersion=1), NOT slow snapshot.
  expect(screen.queryByTestId('ai-overlay')).toBeNull();
  expect(screen.getByTestId('raw-media')).toBeTruthy();
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);
  expect(hooks.raw.mock.lastCall?.[0].overlayMetadataVersion).toBe(2);
  expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(false);
  expect(
    screen.getByRole('button', { name: 'Live source video' }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect(screen.queryByRole('button', { name: /Recorded source video|Video đã ghi/i })).toBeNull();
  expect(document.querySelector('video')).toBeNull();

  // Optional legacy AI snapshot inspection remains explicitly selectable.
  fireEvent.click(screen.getByRole('button', { name: 'AI snapshot' }));
  expect(screen.getByTestId('ai-overlay')).toBeTruthy();
  expect(screen.queryByTestId('raw-media')).toBeNull();
  expect(hooks.snapshot.mock.lastCall?.[0].enabled).toBe(true);
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(false);
  expect(document.querySelector('video')).toBeNull();
});

it('paused state disables every transport and shows single calm paused status without duplicate footer label', () => {
  render(<FocusedCameraMedia {...props} aiPaused />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('AI paused');
  expect(screen.getByTestId('focused-people-state').textContent).toBe('Person count unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'AI snapshot' }));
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
  vi.useFakeTimers();
  try {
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
      trackedOverlayMetadata: { ...aheadOverlay, overlayStage: 'TRACKED_ANALYSIS' },
      overlayCandidates: [exactOverlay, aheadOverlay],
      matchedPresentation: {
        image: rawImage,
        frame: rawFrame,
        overlayMetadata: exactOverlay,
      },
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });

    const view = render(<FocusedCameraMedia {...props} onAiSnapshotUpdate={onAiSnapshotUpdate} />);

    const canvas = screen.getByTestId('raw-camera-media-canvas');
    expect(canvas.getAttribute('data-overlay-state')).toBe('aligned_exact');
    expect(canvas.getAttribute('data-overlay-precision')).toBe('exact');
    expect(screen.getByTestId('focused-source-state').textContent).toContain('Live · AI monitoring');
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'Latest analysis · 1 Person detection(s)',
    );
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

    // Stale lag (600ms > 250ms threshold): keep live video + static zone polygon, immediately withhold moving boxes.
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
    expect(context.stroke).toHaveBeenCalledTimes(1);
    expect(context.strokeRect).not.toHaveBeenCalled();
    expect(context.fillText).not.toHaveBeenCalled();
    expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();
    // Header badge remains neutral and steady across brief lag and switches to paused once the grace window expires.
    expect(screen.getByTestId('focused-source-state').textContent).toContain('Live · AI monitoring');
    expect(screen.getByTestId('focused-source-state').textContent).not.toContain('AI synced');
    expect(screen.getByTestId('focused-people-state').textContent).toContain('Latest analysis ·');
    act(() => {
      vi.advanceTimersByTime(LIVE_ACTIVE_PEOPLE_GRACE_MS);
    });
    expect(screen.getByTestId('focused-source-state').textContent).toContain(
      'Live video · AI overlays paused',
    );

    // The latched pair can expire while the transport is still delivering new frames.
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: laggedRawFrame,
      matchedPresentation: { image: rawImage, frame: laggedRawFrame, overlayMetadata: exactOverlay },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        siteCode="SITE-LAG-LATCH"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(rawCanvasMock.props.mock.lastCall?.[0].image).toBe(rawImage);
    expect(rawCanvasMock.props.mock.lastCall?.[0].alignedOverlay).toBeNull();
    expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();
    // Cross-session mismatch: drop BOTH static zone polygons and moving boxes fail-closed.
    context.stroke.mockClear();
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
  } finally {
    vi.useRealTimers();
  }
});

it('reports stale zones consistently while keeping the live source on a 409', async () => {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = Object.assign({}, props.client, {
    getCameraObservationZones: vi.fn().mockRejectedValue(new ApiError('http', 'Conflict', 409)),
  });
  const metadata = sampleOverlayMetadata();
  const frame = { ...metadata, width: 640, height: 480 };
  const image = { naturalWidth: 640, naturalHeight: 480 };
  hooks.raw.mockReturnValue({
    frame,
    image,
    overlayMetadata: metadata,
    matchedPresentation: { frame, image, overlayMetadata: metadata },
    hasMatchedPresentation: true,
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  const view = render(
    <QueryClientProvider client={query}>
      <FocusedCameraMedia
        {...props}
        camera={{ ...props.camera, configurationVersion: 1 }}
        client={client}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(screen.getByTestId('focused-source-state').textContent).toContain('refresh zones'),
  );
  expect(screen.getByTestId('focused-people-state').textContent).toContain('until zones reload');
  view.unmount();
  query.clear();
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
  expect(hooks.raw.mock.lastCall?.[0].overlayMetadataVersion).toBe(2);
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

  const stalled = makeCaptureValue();
  Object.assign(stalled.controller, { uplinkStalled: true });
  view.rerender(
    <BrowserCaptureContext.Provider value={stalled}>
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );
  expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
  expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);

  // Phase 2: Server raw frame + aligned AI overlay-metadata arrive -> automatically switches to RawCameraMediaCanvas AI!
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: exactOverlay,
    overlayCandidates: [exactOverlay],
    matchedPresentation: {
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: exactOverlay,
    },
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
  expect(screen.getByTestId('focused-source-state').textContent).toContain('Live · AI monitoring');
  expect(screen.getByTestId('focused-people-state').textContent).toContain(
    'Latest analysis · 1 Person detection(s)',
  );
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

it('requires opt-in to supplemental PPE objects for both Live and AI snapshot, draws ONLY positive IDs 5/7/9/11/13/14, keeps Person count strictly from tracked subjects, blocks stale/foreign modelObjects, and stays off in Zone mode', () => {
  rawCanvasMock.useReal = true;
  scopedCanvasMock.props.mockReset();
  const context = mockCanvasContext();
  const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const rawFrame = {
    cameraExternalId: 'camera-source',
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
    artifactSha256: 'd'.repeat(64),
    detections: [
      {
        classId: 0,
        className: 'Person' as const,
        confidence: 0.95,
        boundingBox: {
          x1: 0.1,
          y1: 0.1,
          x2: 0.4,
          y2: 0.8,
          coordinateSpace: 'NORMALIZED_0_1' as const,
        },
      },
      {
        classId: 11,
        className: 'Mask' as const,
        confidence: 0.82,
        boundingBox: {
          x1: 0.2,
          y1: 0.2,
          x2: 0.3,
          y2: 0.3,
          coordinateSpace: 'NORMALIZED_0_1' as const,
        },
      },
      {
        classId: 12,
        className: 'NO-Mask' as const,
        confidence: 0.71,
        boundingBox: {
          x1: 0.2,
          y1: 0.2,
          x2: 0.3,
          y2: 0.3,
          coordinateSpace: 'NORMALIZED_0_1' as const,
        },
      },
      {
        classId: 13,
        className: 'fullbody-Harness' as const,
        confidence: 0.67,
        boundingBox: {
          x1: 0.15,
          y1: 0.3,
          x2: 0.35,
          y2: 0.7,
          coordinateSpace: 'NORMALIZED_0_1' as const,
        },
      },
      {
        classId: 14,
        className: 'Lanyard-Hook' as const,
        confidence: 0.88,
        boundingBox: {
          x1: 0.35,
          y1: 0.5,
          x2: 0.42,
          y2: 0.6,
          coordinateSpace: 'NORMALIZED_0_1' as const,
        },
      },
    ],
  };

  // Zero tracked persons + 5 raw modelObjects -> Person count MUST stay 0 (never count PPE objects as people!)
  const overlayNoPersonsWithExtraObjects = sampleOverlayMetadata({
    detections: [],
    modelObjects,
  });
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: overlayNoPersonsWithExtraObjects,
    overlayCandidates: [overlayNoPersonsWithExtraObjects],
    matchedPresentation: {
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: overlayNoPersonsWithExtraObjects,
    },
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  hooks.snapshot.mockReturnValue({
    preview: {
      image: rawImage,
      frame: {
        ...overlayNoPersonsWithExtraObjects,
        imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      },
    },
    status: 'LIVE',
    sourceKind: 'LIVE',
    isLoading: false,
    errorStatus: null,
    retry: vi.fn(),
  });

  const view = render(<FocusedCameraMedia {...props} />);
  const toggle = screen.getByTestId('focused-supplemental-objects-toggle');
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  expect(context.fillText.mock.calls.map((c) => String(c[0]))).not.toContain('Mask 82%');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(toggle.textContent).toContain('Extra PPE boxes');
  expect(screen.getByText(/Gloves, boots, goggles, masks, harnesses and hooks/i)).toBeTruthy();
  expect(toggle.getAttribute('title')).toMatch(/observation only/i);

  // Person count stays 0 despite 5 raw modelObjects (including raw Person/Mask/Harness/Hook)
  expect(screen.getByTestId('focused-people-state').textContent).toContain('No Person detections');

  // Live canvas paints Harness/Hook without an untracked mask and excludes Person/NO-Mask
  const liveTexts = context.fillText.mock.calls.map((c) => String(c[0]));
  expect(liveTexts).not.toContain('Mask 82%');
  expect(liveTexts).toContain('Full-body harness 67%');
  expect(liveTexts).toContain('Lanyard hook 88%');
  expect(liveTexts.some((t) => t.includes('Person'))).toBe(false);
  expect(liveTexts.some((t) => t.includes('NO-Mask'))).toBe(false);

  // Switching to AI snapshot passes showModelObjects=true + explicit supplemental-positive mode & filterClasses
  fireEvent.click(screen.getByRole('button', { name: 'AI snapshot' }));
  expect(scopedCanvasMock.props).toHaveBeenLastCalledWith(
    expect.objectContaining({
      showModelObjects: true,
      modelObjectMode: 'supplemental-positive',
      filterClasses: ['Gloves', 'Boots', 'Goggles', 'Mask', 'fullbody-Harness', 'Lanyard-Hook'],
    }),
  );

  expect(screen.getByText(/cannot confirm whether a hook is attached/i)).toBeTruthy();
  // Toggling OFF disables supplemental objects on AI snapshot and Live
  fireEvent.click(screen.getByTestId('focused-supplemental-objects-toggle'));
  expect(
    screen.getByTestId('focused-supplemental-objects-toggle').getAttribute('aria-pressed'),
  ).toBe('false');
  expect(scopedCanvasMock.props).toHaveBeenLastCalledWith(
    expect.objectContaining({
      showModelObjects: false,
      modelObjectMode: 'supplemental-positive',
      filterClasses: ['Gloves', 'Boots', 'Goggles', 'Mask', 'fullbody-Harness', 'Lanyard-Hook'],
    }),
  );

  context.fillText.mockClear();
  context.strokeRect.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Live source video' }));
  expect(context.fillText).not.toHaveBeenCalled();
  expect(context.strokeRect).not.toHaveBeenCalled();

  // Re-enable toggle, then inject foreign-camera overlayMetadata -> MUST NOT draw modelObjects!
  fireEvent.click(screen.getByTestId('focused-supplemental-objects-toggle'));
  context.fillText.mockClear();
  context.strokeRect.mockClear();
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: { ...overlayNoPersonsWithExtraObjects, cameraExternalId: 'foreign-cam-99' },
    overlayCandidates: [],
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="FOREIGN-CHECK" />);
  expect(context.fillText).not.toHaveBeenCalled();
  expect(context.strokeRect).not.toHaveBeenCalled();

  // Zone mode hides PPE supplemental object toggle and never paints raw PPE labels even on PRELIMINARY_OBJECT_PREVIEW
  context.fillText.mockClear();
  context.stroke.mockClear();
  const zonePreliminaryOverlay = {
    ...sampleOverlayMetadata({
      zonePolygons: [
        {
          regionId: 'region-kv-ap',
          geometryVersion: 4,
          coordinates: [
            [0.05, 0.1],
            [0.95, 0.1],
            [0.95, 0.95],
            [0.05, 0.95],
          ],
        },
      ],
      detections: [],
      modelObjects: {
        ...modelObjects,
        detections: [
          ...modelObjects.detections,
          {
            classId: 9,
            className: 'Goggles' as const,
            confidence: 0.34,
            boundingBox: {
              x1: 0.2,
              y1: 0.2,
              x2: 0.3,
              y2: 0.26,
              coordinateSpace: 'NORMALIZED_0_1' as const,
            },
          },
        ],
      },
    }),
    overlayStage: 'PRELIMINARY_OBJECT_PREVIEW' as const,
  };
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: zonePreliminaryOverlay,
    overlayCandidates: [zonePreliminaryOverlay],
    matchedPresentation: {
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: zonePreliminaryOverlay,
    },
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(<FocusedCameraMedia {...props} observationMode="zone" />);
  expect(screen.queryByTestId('focused-supplemental-objects-toggle')).toBeNull();
  expect(screen.queryByText(/cannot confirm whether a hook is attached/i)).toBeNull();
  const zoneTexts = context.fillText.mock.calls.map((c) => String(c[0]));
  expect(zoneTexts).toContain('Person 95%');
  expect(zoneTexts.some((t) => /Mask|Goggles|Hardhat|Safety Vest|Harness|Hook/i.test(t))).toBe(
    false,
  );
  expect(context.stroke).toHaveBeenCalledTimes(1);
});

it('paints delayed metadata onto its exact buffered frame pixels (PPE and Zone) instead of newer raw pixels, and withholds moving overlays on unmatched raw without 250ms approximate fallback', () => {
  rawCanvasMock.useReal = true;
  const context = mockCanvasContext();
  const onAiSnapshotUpdate = vi.fn();
  const olderImage12 = {
    naturalWidth: 640,
    naturalHeight: 480,
    alt: 'frame-12',
  } as HTMLImageElement;
  const latestImage15 = {
    naturalWidth: 640,
    naturalHeight: 480,
    alt: 'frame-15',
  } as HTMLImageElement;
  const frame12 = {
    cameraExternalId: 'camera-source',
    sessionId: SESSION_A,
    sequenceNumber: '12',
    capturedAt: '2026-11-22T16:10:00.000Z',
    width: 640,
    height: 480,
    imageDataUrl: 'data:image/jpeg;base64,OLD12',
  };
  const frame15 = {
    cameraExternalId: 'camera-source',
    sessionId: SESSION_A,
    sequenceNumber: '15',
    capturedAt: '2026-11-22T16:10:00.100Z',
    width: 640,
    height: 480,
    imageDataUrl: 'data:image/jpeg;base64,NEW15',
  };
  const meta12 = sampleOverlayMetadata({
    sequenceNumber: '12',
    capturedAt: '2026-11-22T16:10:00.000Z',
    zoneDetections: [
      {
        trackId: 9,
        label: 'Zone entry observed',
        active: true,
        confidence: 0.91,
        regionId: 'region-1',
        boundingBox: {
          x1: 0.2,
          y1: 0.2,
          x2: 0.45,
          y2: 0.75,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
        alertState: 'UNKNOWN',
        confirmedMissingItems: [],
      },
    ],
  });

  // 1) Delayed metadata seq=12 matched to buffered olderImage12 while raw has already advanced to seq=15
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

  const view = render(<FocusedCameraMedia {...props} onAiSnapshotUpdate={onAiSnapshotUpdate} />);
  const canvas = screen.getByTestId('raw-camera-media-canvas');
  expect(canvas.getAttribute('data-overlay-state')).toBe('aligned_exact');
  expect(canvas.getAttribute('data-media-sequence')).toBe('12');
  expect(context.drawImage).toHaveBeenCalledWith(olderImage12, 0, 0, 640, 480);
  expect(context.drawImage.mock.calls[0]?.[0]).toBe(olderImage12);
  expect(context.drawImage).not.toHaveBeenCalledWith(latestImage15, 0, 0, 640, 480);
  expect(context.strokeRect).toHaveBeenCalled();
  expect(onAiSnapshotUpdate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      preview: expect.objectContaining({
        image: olderImage12,
        frame: expect.objectContaining({ sequenceNumber: '12' }),
      }),
    }),
    false,
  );

  // 1b) Zone mode also uses exact matchedPresentation pixels + exact zone entry box coords
  context.drawImage.mockClear();
  context.strokeRect.mockClear();
  context.fillText.mockClear();
  view.rerender(
    <FocusedCameraMedia
      {...props}
      observationMode="zone"
      onAiSnapshotUpdate={onAiSnapshotUpdate}
    />,
  );
  expect(context.drawImage).toHaveBeenCalledWith(olderImage12, 0, 0, 640, 480);
  expect(context.drawImage.mock.calls[0]?.[0]).toBe(olderImage12);
  expect(context.strokeRect).toHaveBeenCalledWith(128, 96, 160, 264);
  expect(
    context.fillText.mock.calls.some((c) => String(c[0]).includes('Zone entry observed · #9')),
  ).toBe(true);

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
    view.rerender(<FocusedCameraMedia {...props} onAiSnapshotUpdate={onAiSnapshotUpdate} />);
    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence')).toBe(
      lag === 250 ? '12' : '15',
    );
    if (lag === 251) {
      expect(context.strokeRect).not.toHaveBeenCalled();
      expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();
    }
  }
  // 2) Unmatched raw fallback (matchedPresentation: null, only 100ms behind -> within old 250ms window)
  // MUST display latestImage15 with ZERO moving boxes (no approximate fallback), keeping static zone polygon!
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
  view.rerender(
    <FocusedCameraMedia
      {...props}
      observationMode="ppe"
      siteCode="UNMATCHED-RAW"
      onAiSnapshotUpdate={onAiSnapshotUpdate}
    />,
  );
  const rawCanvas = screen.getByTestId('raw-camera-media-canvas');
  expect(rawCanvas.getAttribute('data-media-sequence')).toBe('15');
  expect(rawCanvas.getAttribute('data-overlay-state')).toBe('stale_time_alignment');
  expect(context.drawImage).toHaveBeenCalledWith(latestImage15, 0, 0, 640, 480);
  expect(context.stroke).toHaveBeenCalledTimes(1); // static validated zone polygon retained
  expect(context.strokeRect).not.toHaveBeenCalled(); // ZERO moving boxes!
  expect(context.fillText).not.toHaveBeenCalled();

  // 3) Latched session (hasMatchedPresentation: true) where matched pair expired (matchedPresentation: null):
  // Keep fresh raw pixels visible without reusing the expired moving boxes or evidence.
  context.drawImage.mockClear();
  context.clearRect.mockClear();
  context.stroke.mockClear();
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
  view.rerender(
    <FocusedCameraMedia
      {...props}
      observationMode="ppe"
      siteCode="LATCHED-EXPIRED"
      onAiSnapshotUpdate={onAiSnapshotUpdate}
    />,
  );
  expect(context.drawImage).toHaveBeenCalledWith(latestImage15, 0, 0, 640, 480);
  expect(context.strokeRect).not.toHaveBeenCalled();
  expect(context.fillText).not.toHaveBeenCalled();
  expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence')).toBe(
    '15',
  );
  expect(screen.queryByTestId('local-browser-camera-video')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('shows truthful waiting/unavailable/429/403 hints instead of Connecting when live media has no active frame', () => {
  // 1) 503 unavailable: telemetry hint must NOT claim "Connecting to live AI stream"
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'UNAVAILABLE',
    error: 'Camera source is unavailable',
    errorStatus: 503,
    retry: vi.fn(),
  });
  const view = render(<FocusedCameraMedia {...props} />);
  expect(screen.getByRole('status').textContent).toContain('Live video will retry automatically');
  expect(screen.getByTestId('focused-raw-source-notice').textContent).not.toMatch(/Connecting/i);
  expect(screen.getByTestId('focused-raw-source-notice').textContent).toContain('no AI overlays');
  expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(false);

  // 2) Startup no-image timeout / STALLED: clearly states waiting for a fresh frame, never Connecting
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'UNAVAILABLE',
    error: 'Camera connection did not supply a fresh video frame.',
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="SITE-TIMEOUT" />);
  expect(screen.queryByText(/Live video will retry automatically/)).toBeNull();
  expect(screen.getByRole('status').textContent).toMatch(/Waiting for a fresh camera image/i);
  expect(screen.getByTestId('focused-raw-source-notice').textContent).not.toMatch(/Connecting/i);
  expect(screen.getByTestId('focused-raw-source-notice').textContent).toContain('no AI overlays');

  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'STALLED',
    error: null,
    errorStatus: null,
    retry: vi.fn(),
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="SITE-STALLED" />);
  expect(screen.getByRole('status').textContent).toMatch(/Waiting for a fresh camera image/i);
  expect(screen.getByTestId('focused-raw-source-notice').textContent).not.toMatch(/Connecting/i);

  // 3) 429 rate-limited: shows cooldown guidance and disables Retry button
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'UNAVAILABLE',
    error: 'Rate limited',
    errorStatus: 429,
    retry: vi.fn(),
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="SITE-429" />);
  expect(screen.getByRole('status').textContent).toContain(
    'Automatic retry resumes after server cooldown.',
  );
  expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByTestId('focused-raw-source-notice').textContent).not.toMatch(/Connecting/i);

  expect(screen.getByRole('status').textContent).toContain('Close another live view');

  // 4) 403 halted: access restricted hint (never Connecting) and no Retry button
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'HALTED',
    error: 'Forbidden',
    errorStatus: 403,
    retry: vi.fn(),
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="SITE-403" />);
  expect(screen.getByTestId('focused-raw-source-notice').textContent).not.toMatch(/Connecting/i);
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

  // 5) AI paused: never shows Connecting notice
  view.rerender(<FocusedCameraMedia {...props} aiPaused siteCode="SITE-PAUSED" />);
  expect(screen.queryByTestId('focused-raw-source-notice')).toBeNull();
});

it('keeps empty-state status centered out of sibling flex contention, compact vertically, localized in EN/VI, and restores full live canvas geometry once matched video arrives', async () => {
  rawCanvasMock.useReal = true;
  mockCanvasContext();
  const retry = vi.fn();
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'UNAVAILABLE',
    errorStatus: 503,
    retry,
  });

  const view = render(<FocusedCameraMedia {...props} />);
  try {
    expect(hooks.raw.mock.lastCall?.[0].enabled).toBe(true);
    expect(hooks.raw.mock.lastCall?.[0].overlayMetadataVersion).toBe(2);

    const stage = screen.getByTestId('focused-camera-stage');
    const canvas = screen.getByTestId('raw-camera-media-canvas');
    const status = screen.getByRole('status');

    // Empty-state status must not share normal flex-row flow with the full-width canvas wrapper.
    const inFlowChildren = Array.from(stage.children).filter(
      (child) => !child.classList.contains('absolute') && !child.classList.contains('hidden'),
    );
    expect(inFlowChildren.length).toBeLessThanOrEqual(1);
    expect(inFlowChildren).toContain(status);
    expect(canvas.closest('[aria-hidden="true"]')).toBeTruthy();

    // Do not force the tall desktop live-video height while no media frame is present.
    expect(stage.className).not.toContain('lg:h-[clamp(');

    expect(status.textContent).toContain('Camera source video is currently unavailable.');
    const retryBtn = screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(false);
    fireEvent.click(retryBtn);
    expect(retry).toHaveBeenCalledTimes(1);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'Video nguồn camera hiện không khả dụng.',
      );
      expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    });

    await i18n.changeLanguage('en');

    // Once real live media renders, restore the in-flow full live stage and remove status overlay.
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
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: exactOverlay,
      overlayCandidates: [exactOverlay],
      matchedPresentation: {
        image: rawImage,
        frame: rawFrame,
        overlayMetadata: exactOverlay,
      },
      status: 'LIVE',
      errorStatus: null,
      retry,
    });
    view.rerender(<FocusedCameraMedia {...props} siteCode="SITE-RECOVERED" />);

    expect(screen.queryByRole('status')).toBeNull();
    const liveCanvas = screen.getByTestId('raw-camera-media-canvas');
    expect(liveCanvas.closest('[aria-hidden="true"]')).toBeNull();
    expect(screen.getByTestId('focused-camera-stage').className).toContain('lg:h-[clamp(');
  } finally {
    await i18n.changeLanguage('en');
  }
});

it('passes startupUplinkReady to useScopedCameraMedia only for the same uploading camera once WSS transport is ready', () => {
  hooks.raw.mockReturnValue({
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: [],
    status: 'UNAVAILABLE',
    errorStatus: 503,
    retry: vi.fn(),
  });

  const makeContext = (overrides?: {
    cameraId?: string;
    phase?: BrowserCameraUplinkController['phase'];
    transportMode?: BrowserCameraUplinkController['transportMode'];
  }) => ({
    target: {
      apiUrl: props.apiUrl,
      token: props.token,
      siteId: props.siteId,
      cameraId: overrides?.cameraId ?? props.camera.id,
      cameraName: props.camera.name ?? 'Camera',
      supported: true,
      canWrite: true,
      cameraInactive: false,
      onRevoked: vi.fn(),
    },
    controller: {
      stream: null,
      phase: overrides?.phase ?? 'uploading',
      transportMode: overrides?.transportMode ?? 'http-fallback',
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
    } as BrowserCameraUplinkController,
    register: vi.fn(),
    busy: true,
  });

  // 1) HTTP fallback on same camera -> startupUplinkReady is false
  const view = render(
    <BrowserCaptureContext.Provider value={makeContext({ transportMode: 'http-fallback' })}>
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(false);

  // 2) Same camera uploading on WSS -> startupUplinkReady is true
  view.rerender(
    <BrowserCaptureContext.Provider value={makeContext({ transportMode: 'wss' })}>
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(true);

  // 3) Different camera uploading on WSS -> startupUplinkReady is false (no cross-camera leak)
  view.rerender(
    <BrowserCaptureContext.Provider
      value={makeContext({ cameraId: 'other-camera', transportMode: 'wss' })}
    >
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(false);

  // 4) Same camera uploading on WSS but aiPaused -> startupUplinkReady is false
  view.rerender(
    <BrowserCaptureContext.Provider value={makeContext({ transportMode: 'wss' })}>
      <FocusedCameraMedia {...props} aiPaused />
    </BrowserCaptureContext.Provider>,
  );
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(false);

  // 5) Same camera stopped -> startupUplinkReady is false
  view.rerender(
    <BrowserCaptureContext.Provider value={makeContext({ phase: 'stopped', transportMode: 'wss' })}>
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(false);

  // 6) Different siteId -> startupUplinkReady is false
  view.rerender(
    <BrowserCaptureContext.Provider
      value={{
        ...makeContext({ transportMode: 'wss' }),
        target: { ...makeContext({ transportMode: 'wss' }).target, siteId: 'other-site' },
      }}
    >
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(false);

  // 7) Switching to AI snapshot mode -> startupUplinkReady is false
  view.rerender(
    <BrowserCaptureContext.Provider value={makeContext({ transportMode: 'wss' })}>
      <FocusedCameraMedia {...props} />
    </BrowserCaptureContext.Provider>,
  );
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'AI snapshot' }));
  expect(hooks.raw.mock.lastCall?.[0].startupUplinkReady).toBe(false);
});

it('hides stale RecentPpe badges when live detections become stale or unavailable, while keeping them on aligned tracked and preliminary frames (EN/VI)', async () => {
  vi.useFakeTimers();
  try {
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: 'camera-source',
      sessionId: SESSION_A,
      sequenceNumber: '12',
      capturedAt: '2026-11-22T16:10:00.000Z',
      width: 640,
      height: 480,
    };
    const trackedOverlay = {
      ...sampleOverlayMetadata({
        sequenceNumber: '12',
        capturedAt: '2026-11-22T16:10:00.000Z',
        detections: [
          {
            trackId: 7,
            label: 'No hard hat',
            confidence: 0.9,
            active: true,
            boundingBox: { x1: 0.2, y1: 0.2, x2: 0.45, y2: 0.75 },
            ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'MISSING' },
            confirmedMissingItems: ['HARD_HAT'],
          },
        ],
      }),
      overlayStage: 'TRACKED_ANALYSIS' as const,
    };

    // 1) Exact aligned tracked frame -> RecentPpe shows current missing/checking PPE badges
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: trackedOverlay,
      trackedOverlayMetadata: trackedOverlay,
      overlayCandidates: [trackedOverlay],
      matchedPresentation: {
        image: rawImage,
        frame: rawFrame,
        overlayMetadata: trackedOverlay,
      },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });

    const view = render(<FocusedCameraMedia {...props} />);
    expect(screen.getByTestId('focused-source-state').textContent).toContain('Live · AI monitoring');
    expect(screen.getByText(/Missing item recorded/i)).toBeTruthy();
    expect(screen.getByText(/Checking/i)).toBeTruthy();

    // 2) Stale detections (STALE_TIME_ALIGNMENT) while trackedOverlayMetadata still holds old seq=12
    // MUST immediately hide stale Missing/Checking PPE badges at 0ms even while header stays steady,
    // and transition to "AI overlays paused" once sustained lag passes the grace window.
    const laggedFrame = {
      ...rawFrame,
      sequenceNumber: '15',
      capturedAt: '2026-11-22T16:10:00.600Z',
    };
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: laggedFrame,
      overlayMetadata: trackedOverlay,
      trackedOverlayMetadata: trackedOverlay,
      overlayCandidates: [trackedOverlay],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} siteCode="STALE-BADGE-GUARD" />);
    expect(screen.queryByText(/Missing item recorded/i)).toBeNull();
    expect(screen.queryByText(/Checking/i)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(LIVE_ACTIVE_PEOPLE_GRACE_MS);
    });
    expect(screen.getByTestId('focused-source-state').textContent).toContain(
      'Live video · AI overlays paused',
    );
    expect(screen.queryByText(/Missing item recorded/i)).toBeNull();
    expect(screen.queryByText(/Checking/i)).toBeNull();

    // 3) Detections unavailable (overlayMetadata=null, matchedPresentation=null) while trackedOverlayMetadata lingers
    // MUST NOT show stale PPE badges alongside "Live video · awaiting AI"
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: laggedFrame,
      overlayMetadata: null,
      trackedOverlayMetadata: trackedOverlay,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} siteCode="UNAVAILABLE-BADGE-GUARD" />);
    expect(screen.getByTestId('focused-source-state').textContent).toContain(
      'Live video · awaiting AI',
    );
    expect(screen.queryByText(/Missing item recorded/i)).toBeNull();
    expect(screen.queryByText(/Checking/i)).toBeNull();

    // Vietnamese parity: no stale VI badges while detections are unavailable
    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('focused-source-state').textContent).toContain(
      'Video trực tiếp · chờ AI',
    );
    expect(screen.queryByText(/Đã ghi nhận thiếu/i)).toBeNull();

    // 4) Aligned preliminary frame with matching tracking context retains RecentPpe stability
    const prelimOverlay = {
      ...sampleOverlayMetadata({
        sequenceNumber: '16',
        capturedAt: '2026-11-22T16:10:00.800Z',
        detections: [],
      }),
      overlayStage: 'PRELIMINARY_OBJECT_PREVIEW' as const,
    };
    const frame16 = {
      ...rawFrame,
      sequenceNumber: '16',
      capturedAt: '2026-11-22T16:10:00.800Z',
    };
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: frame16,
      overlayMetadata: prelimOverlay,
      trackedOverlayMetadata: trackedOverlay,
      overlayCandidates: [prelimOverlay],
      matchedPresentation: {
        image: rawImage,
        frame: frame16,
        overlayMetadata: prelimOverlay,
      },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} siteCode="PRELIM-RETAIN" />);
    expect(screen.getByText(/Đã ghi nhận thiếu/i)).toBeTruthy();
  } finally {
    await i18n.changeLanguage('en');
    vi.useRealTimers();
  }
});

it('stabilizes PPE and Zone focused badges, people state, hints, and empty Zone legends across brief inter-frame gaps without stale overlays, Face names, or Evidence, then transitions cleanly on expiry (EN/VI)', async () => {
  vi.useFakeTimers();
  try {
    rawCanvasMock.useReal = true;
    const context = mockCanvasContext();
    const onAiSnapshotUpdate = vi.fn();
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const makeFrame = (seq: number, offsetMs: number) => ({
      cameraExternalId: 'camera-source',
      sessionId: SESSION_A,
      sequenceNumber: String(seq),
      capturedAt: new Date(Date.parse('2026-11-22T16:10:00.000Z') + offsetMs).toISOString(),
      width: 640,
      height: 480,
    });
    const makeEmptyOverlay = (seq: number, offsetMs: number) => ({
      ...sampleOverlayMetadata({
        sequenceNumber: String(seq),
        capturedAt: new Date(Date.parse('2026-11-22T16:10:00.000Z') + offsetMs).toISOString(),
        detections: [],
        zoneDetections: [],
      }),
      overlayStage: 'TRACKED_ANALYSIS' as const,
    });

    // 1) PPE mode empty scene: alternating synced -> lag -> brief overlayMetadata null -> synced
    const f1 = makeFrame(10, 0);
    const o1 = makeEmptyOverlay(10, 0);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: f1,
      overlayMetadata: o1,
      trackedOverlayMetadata: o1,
      overlayCandidates: [o1],
      matchedPresentation: { image: rawImage, frame: f1, overlayMetadata: o1 },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    const view = render(<FocusedCameraMedia {...props} onAiSnapshotUpdate={onAiSnapshotUpdate} />);
    const initialSource = screen.getByTestId('focused-source-state').textContent;
    const initialPeople = screen.getByTestId('focused-people-state').textContent;
    const initialHint = screen.getByTestId('focused-raw-source-notice').textContent;
    expect(initialSource).toBe('Live · AI monitoring');
    expect(initialSource).not.toContain('AI synced');
    expect(initialPeople).toContain('Latest analysis · No Person detections');
    expect(initialHint).toBe('AI overlays appear only on matching frames.');

    // Repeated brief gaps (< LIVE_EMPTY_SCENE_GRACE_MS) produce zero badge/people/hint flicker
    // while immediately clearing alignedOverlay and Evidence preview.
    let lastSyncedOverlay = o1;
    for (let cycle = 1; cycle <= 3; cycle++) {
      const baseMs = cycle * 1200;
      const lagFrame = makeFrame(10 + cycle * 4 - 2, baseMs - 600);
      hooks.raw.mockReturnValue({
        image: rawImage,
        frame: lagFrame,
        overlayMetadata: lastSyncedOverlay,
        trackedOverlayMetadata: lastSyncedOverlay,
        overlayCandidates: [lastSyncedOverlay],
        matchedPresentation: null,
        hasMatchedPresentation: true,
        status: 'LIVE',
        errorStatus: null,
        retry: vi.fn(),
      });
      view.rerender(
        <FocusedCameraMedia
          {...props}
          siteCode={`CYCLE-LAG-${cycle}`}
          onAiSnapshotUpdate={onAiSnapshotUpdate}
        />,
      );
      expect(screen.getByTestId('focused-source-state').textContent).toBe(initialSource);
      expect(screen.getByTestId('focused-people-state').textContent).toBe(initialPeople);
      expect(screen.getByTestId('focused-raw-source-notice').textContent).toBe(initialHint);
      expect(rawCanvasMock.props.mock.lastCall?.[0].alignedOverlay).toBeNull();
      expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();

      // Brief overlayMetadata TTL expiry while latched stays steady too
      const nilFrame = makeFrame(10 + cycle * 4 - 1, baseMs - 300);
      hooks.raw.mockReturnValue({
        image: rawImage,
        frame: nilFrame,
        overlayMetadata: null,
        trackedOverlayMetadata: null,
        overlayCandidates: [],
        matchedPresentation: null,
        hasMatchedPresentation: true,
        status: 'LIVE',
        errorStatus: null,
        retry: vi.fn(),
      });
      view.rerender(
        <FocusedCameraMedia
          {...props}
          siteCode={`CYCLE-NIL-${cycle}`}
          onAiSnapshotUpdate={onAiSnapshotUpdate}
        />,
      );
      expect(screen.getByTestId('focused-source-state').textContent).toBe(initialSource);
      expect(screen.getByTestId('focused-people-state').textContent).toBe(initialPeople);
      expect(screen.getByTestId('focused-raw-source-notice').textContent).toBe(initialHint);
      expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();

      // Next synced frame arrives before grace expiry
      const syncedFrame = makeFrame(10 + cycle * 4, baseMs);
      const syncedOverlay = makeEmptyOverlay(10 + cycle * 4, baseMs);
      lastSyncedOverlay = syncedOverlay;
      hooks.raw.mockReturnValue({
        image: rawImage,
        frame: syncedFrame,
        overlayMetadata: syncedOverlay,
        trackedOverlayMetadata: syncedOverlay,
        overlayCandidates: [syncedOverlay],
        matchedPresentation: {
          image: rawImage,
          frame: syncedFrame,
          overlayMetadata: syncedOverlay,
        },
        hasMatchedPresentation: true,
        status: 'LIVE',
        errorStatus: null,
        retry: vi.fn(),
      });
      view.rerender(
        <FocusedCameraMedia
          {...props}
          siteCode={`CYCLE-SYNC-${cycle}`}
          onAiSnapshotUpdate={onAiSnapshotUpdate}
        />,
      );
      expect(screen.getByTestId('focused-source-state').textContent).toBe(initialSource);
      expect(screen.getByTestId('focused-people-state').textContent).toBe(initialPeople);
    }

    // Sustained empty-scene lag past wall-clock grace transitions cleanly (EN & VI)
    const stalledLagFrame = makeFrame(40, 4200);
    const lastOverlay = makeEmptyOverlay(22, 3600);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: stalledLagFrame,
      overlayMetadata: lastOverlay,
      trackedOverlayMetadata: lastOverlay,
      overlayCandidates: [lastOverlay],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        siteCode="SUSTAINED-LAG"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.getByTestId('focused-people-state').textContent).toContain('Latest analysis ·');
    act(() => {
      vi.advanceTimersByTime(LIVE_EMPTY_SCENE_GRACE_MS);
    });
    expect(screen.getByTestId('focused-source-state').textContent).toBe(
      'Live video · AI overlays paused',
    );
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'moving boxes withheld (AI lag 600ms)',
    );
    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('focused-source-state').textContent).toBe(
      'Video trực tiếp · tạm ẩn lớp phủ AI',
    );
    await i18n.changeLanguage('en');

    // 2) Zone mode empty scene: steady badges AND zero Bottom-center marker legend flicker,
    // plus immediate expiry when capture clock jumps beyond LIVE_EMPTY_SCENE_CAPTURE_GAP_MS.
    const zf1 = makeFrame(50, 5000);
    const zo1 = makeEmptyOverlay(50, 5000);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: zf1,
      overlayMetadata: zo1,
      trackedOverlayMetadata: zo1,
      overlayCandidates: [zo1],
      matchedPresentation: { image: rawImage, frame: zf1, overlayMetadata: zo1 },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        siteCode="ZONE-SYNC"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'Latest analysis · No Person detections',
    );
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(screen.queryByText(/Bottom-center marker/)).toBeNull();

    const zfLag = makeFrame(53, 5600);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: zfLag,
      overlayMetadata: zo1,
      trackedOverlayMetadata: zo1,
      overlayCandidates: [zo1],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        siteCode="ZONE-LAG"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'Latest analysis · No Person detections',
    );
    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('focused-source-state').textContent).toBe(
      'Trực tiếp · Đang giám sát AI',
    );
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'Lần phân tích gần nhất ·',
    );
    expect(screen.getByTestId('focused-raw-source-notice').textContent).toBe(
      'Lớp phủ AI chỉ hiển thị trên khung hình khớp.',
    );
    await i18n.changeLanguage('en');
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(screen.queryByText(/Bottom-center marker/)).toBeNull();

    // Capture-clock jump > LIVE_EMPTY_SCENE_CAPTURE_GAP_MS breaks continuity immediately without waiting for timer
    const zfJumped = makeFrame(70, 5000 + LIVE_EMPTY_SCENE_CAPTURE_GAP_MS + 500);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: zfJumped,
      overlayMetadata: zo1,
      trackedOverlayMetadata: zo1,
      overlayCandidates: [zo1],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        siteCode="ZONE-JUMP"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe(
      'Live video · AI overlays paused',
    );

    // 3) Active person with liveFace suggestion: brief gap keeps status steady while IMMEDIATELY
    // withholding canvas face text & boxes (never carries stale identity!).
    const pf1 = makeFrame(80, 10000);
    const po1 = {
      ...sampleOverlayMetadata({
        sequenceNumber: '80',
        capturedAt: pf1.capturedAt,
        detections: [
          {
            trackId: 7,
            label: 'MISSING HARD HAT',
            active: true,
            confidence: 0.94,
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
            liveFace: {
              displayName: 'Demo Worker',
              expiresAt: new Date(Date.now() + 5000).toISOString(),
            },
          },
        ],
      }),
      overlayStage: 'TRACKED_ANALYSIS' as const,
    };
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: pf1,
      overlayMetadata: po1,
      trackedOverlayMetadata: po1,
      overlayCandidates: [po1],
      matchedPresentation: { image: rawImage, frame: pf1, overlayMetadata: po1 },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        siteCode="PERSON-SYNC"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-people-state').textContent).toContain('1 Person detection(s)');
    expect(context.fillText.mock.calls.some((c) => String(c[0]).includes('Demo Worker'))).toBe(true);

    context.fillText.mockClear();
    context.strokeRect.mockClear();
    const pfLag = makeFrame(83, 10500);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: pfLag,
      overlayMetadata: po1,
      trackedOverlayMetadata: po1,
      overlayCandidates: [po1],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        siteCode="PERSON-LAG"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    // Status stays neutral ("Live · AI monitoring" + "Latest analysis · ...") while ALL identity,
    // box, PPE badge, and Evidence data clear immediately at 0ms.
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.getByTestId('focused-source-state').textContent).not.toContain('AI synced');
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'Latest analysis · 1 Person detection(s)',
    );
    expect(context.strokeRect).not.toHaveBeenCalled();
    expect(context.fillText).not.toHaveBeenCalled();
    expect(screen.queryByText(/Demo Worker/)).toBeNull();
    expect(screen.queryByText(/Missing item recorded/i)).toBeNull();
    expect(screen.getByTestId('focused-recent-ppe-spacer').textContent).toBe('');
    expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();
    act(() => {
      vi.advanceTimersByTime(LIVE_ACTIVE_PEOPLE_GRACE_MS);
    });
    expect(screen.queryByTestId('focused-recent-ppe-spacer')).toBeNull();
  } finally {
    await i18n.changeLanguage('en');
    vi.useRealTimers();
  }
});

it('immediately surfaces access (401/403/404), rate-limit (429), geometry (409), offline, aiPaused, mismatch, and scope changes at 0ms without grace delay', async () => {
  const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const rawFrame = {
    cameraExternalId: 'camera-source',
    sessionId: SESSION_A,
    sequenceNumber: '12',
    capturedAt: '2026-11-22T16:10:00.000Z',
    width: 640,
    height: 480,
  };
  const syncedOverlay = {
    ...sampleOverlayMetadata({
      sequenceNumber: '12',
      capturedAt: rawFrame.capturedAt,
      detections: [],
    }),
    overlayStage: 'TRACKED_ANALYSIS' as const,
  };
  const syncedRaw = {
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: syncedOverlay,
    trackedOverlayMetadata: syncedOverlay,
    overlayCandidates: [syncedOverlay],
    matchedPresentation: { image: rawImage, frame: rawFrame, overlayMetadata: syncedOverlay },
    hasMatchedPresentation: true,
    status: 'LIVE' as const,
    errorStatus: null,
    retry: vi.fn(),
  };

  // Start synced -> continuity populated
  hooks.raw.mockReturnValue(syncedRaw);
  const view = render(<FocusedCameraMedia {...props} />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');

  // 1) 403 access restricted -> 0ms immediate
  hooks.raw.mockReturnValue({
    ...syncedRaw,
    image: null,
    frame: null,
    overlayMetadata: null,
    matchedPresentation: null,
    status: 'HALTED',
    errorStatus: 403,
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="ERR-403" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera access restricted');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

  // Re-sync then test 401 -> 0ms immediate
  hooks.raw.mockReturnValue(syncedRaw);
  view.rerender(<FocusedCameraMedia {...props} siteCode="RESYNC-1" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
  hooks.raw.mockReturnValue({
    ...syncedRaw,
    image: null,
    frame: null,
    overlayMetadata: null,
    matchedPresentation: null,
    status: 'HALTED',
    errorStatus: 401,
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="ERR-401" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera access restricted');

  // Re-sync then test 429 rate-limit -> 0ms immediate
  hooks.raw.mockReturnValue(syncedRaw);
  view.rerender(<FocusedCameraMedia {...props} siteCode="RESYNC-2" />);
  hooks.raw.mockReturnValue({
    ...syncedRaw,
    image: null,
    frame: null,
    overlayMetadata: null,
    matchedPresentation: null,
    status: 'UNAVAILABLE',
    errorStatus: 429,
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="ERR-429" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera source unavailable');
  expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true);

  // Re-sync then test 503 offline + recovery to raw-only LIVE -> never resurrects pre-outage monitoring badge
  hooks.raw.mockReturnValue(syncedRaw);
  view.rerender(<FocusedCameraMedia {...props} siteCode="RESYNC-3" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
  hooks.raw.mockReturnValue({
    ...syncedRaw,
    image: null,
    frame: null,
    overlayMetadata: null,
    matchedPresentation: null,
    status: 'UNAVAILABLE',
    errorStatus: 503,
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="ERR-503" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera source unavailable');

  hooks.raw.mockReturnValue({
    ...syncedRaw,
    overlayMetadata: null,
    trackedOverlayMetadata: null,
    overlayCandidates: [],
    matchedPresentation: null,
    hasMatchedPresentation: true,
    status: 'LIVE',
    errorStatus: null,
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="RECOVER-RAW-ONLY" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');

  // Re-sync then test aiPaused -> 0ms immediate
  hooks.raw.mockReturnValue(syncedRaw);
  view.rerender(<FocusedCameraMedia {...props} siteCode="RESYNC-4" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
  view.rerender(<FocusedCameraMedia {...props} aiPaused siteCode="PAUSED-NOW" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('AI paused');
  expect(screen.getByTestId('focused-people-state').textContent).toBe('Person count unavailable');

  // Re-sync then test session mismatch -> 0ms immediate
  hooks.raw.mockReturnValue(syncedRaw);
  view.rerender(<FocusedCameraMedia {...props} aiPaused={false} siteCode="RESYNC-5" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
  hooks.raw.mockReturnValue({
    ...syncedRaw,
    overlayMetadata: sampleOverlayMetadata({ sessionId: SESSION_B }),
    overlayCandidates: [],
    matchedPresentation: null,
  });
  view.rerender(<FocusedCameraMedia {...props} siteCode="MISMATCH-NOW" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');

  // Re-sync then test observationMode switch (ppe -> zone) with unmatched raw -> 0ms immediate reset
  hooks.raw.mockReturnValue(syncedRaw);
  view.rerender(<FocusedCameraMedia {...props} observationMode="ppe" siteCode="RESYNC-6" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
  hooks.raw.mockReturnValue({
    ...syncedRaw,
    frame: { ...rawFrame, sequenceNumber: '15', capturedAt: '2026-11-22T16:10:00.500Z' },
    matchedPresentation: null,
  });
  view.rerender(<FocusedCameraMedia {...props} observationMode="zone" siteCode="MODE-SWITCH" />);
  expect(screen.getByTestId('focused-source-state').textContent).toBe(
    'Live video · AI overlays paused',
  );

  // Re-sync then test 409 stale geometry -> 0ms immediate
  view.unmount();
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const zones409Client = Object.assign({}, props.client, {
    getCameraObservationZones: vi.fn().mockRejectedValue(new ApiError('http', 'Conflict', 409)),
  });
  hooks.raw.mockReturnValue(syncedRaw);
  const view409 = render(
    <QueryClientProvider client={query}>
      <FocusedCameraMedia
        {...props}
        camera={{ ...props.camera, configurationVersion: 2 }}
        client={zones409Client}
      />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(screen.getByTestId('focused-source-state').textContent).toContain('refresh zones');
  });
  expect(screen.getByTestId('focused-people-state').textContent).toContain('until zones reload');
  view409.unmount();
  query.clear();
});

it('enlarges focused video stage modestly responsive, avoids 1-frame unavailable flash on brief post-live STALLED while clearing pixels at 0ms, and surfaces sustained STALLED and 0ms 403 cleanly', () => {
  vi.useFakeTimers();
  try {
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
    const syncedOverlay = sampleOverlayMetadata({ detections: [] });

    // 1) Initial 503 offline -> compact stage (no lg:h-[clamp()
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      status: 'UNAVAILABLE',
      errorStatus: 503,
      retry: vi.fn(),
    });
    const view = render(<FocusedCameraMedia {...props} onAiSnapshotUpdate={onAiSnapshotUpdate} />);
    expect(screen.getByTestId('focused-camera-stage').className).not.toContain('lg:h-[clamp(');

    // 2) Active live video -> enlarged modest responsive desktop + fullscreen clamp and steady chrome heights
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: syncedOverlay,
      overlayCandidates: [syncedOverlay],
      matchedPresentation: { image: rawImage, frame: rawFrame, overlayMetadata: syncedOverlay },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia {...props} siteCode="LIVE-STAGE" onAiSnapshotUpdate={onAiSnapshotUpdate} />,
    );
    const liveStageClass = screen.getByTestId('focused-camera-stage').className;
    expect(liveStageClass).toContain('sm:min-h-[18rem]');
    expect(liveStageClass).toContain('lg:h-[clamp(21rem,calc(100dvh-20rem),42rem)]');
    expect(liveStageClass).toContain('lg:h-[clamp(26rem,calc(100dvh-9rem),58rem)]');
    expect(screen.getByTestId('focused-camera-metadata').className).toContain('min-h-[3.25rem]');
    expect(screen.getByTestId('focused-telemetry-strip').className).toContain('min-h-[4rem]');

    // 3) Brief error-free post-live STALLED tick (< LIVE_STALLED_REBUFFER_GRACE_MS):
    // Immediately clears canvas pixels, overlays, and Evidence preview at 0ms while avoiding rose flash & Retry blink.
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'STALLED',
      error: null,
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia {...props} siteCode="BRIEF-STALL" onAiSnapshotUpdate={onAiSnapshotUpdate} />,
    );
    expect(rawCanvasMock.props.mock.lastCall?.[0].image).toBeNull();
    expect(rawCanvasMock.props.mock.lastCall?.[0].alignedOverlay).toBeNull();
    expect(rawCanvasMock.props.mock.lastCall?.[0].staticGeometry).toBeNull();
    expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByTestId('focused-camera-stage').className).toContain(
      'lg:h-[clamp(21rem,calc(100dvh-20rem),42rem)]',
    );

    // 3b) Same-session LIVE recovery within rebuffer grace continues smoothly without awaiting-AI flash
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: {
        ...rawFrame,
        sequenceNumber: '13',
        capturedAt: '2026-11-22T16:10:00.200Z',
      },
      overlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      error: null,
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia {...props} siteCode="STALL-RECOVER-SAME" onAiSnapshotUpdate={onAiSnapshotUpdate} />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(rawCanvasMock.props.mock.lastCall?.[0].alignedOverlay).toBeNull();

    // 3c) Sustained STALLED past LIVE_STALLED_REBUFFER_GRACE_MS surfaces Camera source unavailable & Retry cleanly
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'STALLED',
      error: null,
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia {...props} siteCode="SUSTAINED-STALL" onAiSnapshotUpdate={onAiSnapshotUpdate} />,
    );
    act(() => {
      vi.advanceTimersByTime(LIVE_STALLED_REBUFFER_GRACE_MS);
    });
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera source unavailable');
    expect(screen.getByRole('status').textContent).toMatch(/Waiting for a fresh camera image/i);
    expect(screen.getByTestId('focused-camera-stage').className).toContain(
      'lg:h-[clamp(21rem,calc(100dvh-20rem),42rem)]',
    );

    // 4) Hard 403 after live video -> immediately collapses tall stage and clears access-restricted UI at 0ms
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: syncedOverlay,
      overlayCandidates: [syncedOverlay],
      matchedPresentation: { image: rawImage, frame: rawFrame, overlayMetadata: syncedOverlay },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} siteCode="RESYNC-BEFORE-403" />);
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'HALTED',
      errorStatus: 403,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} siteCode="DENIED-COLLAPSE" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera access restricted');
    expect(screen.getByTestId('focused-camera-stage').className).not.toContain('lg:h-[clamp(');
  } finally {
    vi.useRealTimers();
  }
});

it('keeps PPE live chrome steady across a brief preliminary tracked-presentation TTL dip without stale Evidence, and still flips to Tracking pending on expiry or geometry mismatch', () => {
  vi.useFakeTimers();
  try {
    const onAiSnapshotUpdate = vi.fn();
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const f1 = {
      cameraExternalId: 'camera-source',
      sessionId: SESSION_A,
      sequenceNumber: '10',
      capturedAt: '2026-11-22T16:10:00.000Z',
      width: 640,
      height: 480,
    };
    const tracked = {
      ...sampleOverlayMetadata({
        sequenceNumber: '10',
        capturedAt: f1.capturedAt,
        detections: [],
      }),
      overlayStage: 'TRACKED_ANALYSIS' as const,
    };

    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: f1,
      overlayMetadata: tracked,
      trackedOverlayMetadata: tracked,
      overlayCandidates: [tracked],
      matchedPresentation: { image: rawImage, frame: f1, overlayMetadata: tracked },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    const view = render(<FocusedCameraMedia {...props} onAiSnapshotUpdate={onAiSnapshotUpdate} />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'Latest analysis · No Person detections',
    );

    // Preliminary frame arrives while trackedPresentation briefly expired on the SAME zonePolygons:
    // stays calmly on "Live · AI monitoring" without regressing to "Live · Tracking pending",
    // while immediately passing preview: null to Evidence drawer.
    const f2 = {
      ...f1,
      sequenceNumber: '11',
      capturedAt: '2026-11-22T16:10:00.400Z',
    };
    const prelim = {
      ...sampleOverlayMetadata({
        sequenceNumber: '11',
        capturedAt: f2.capturedAt,
        detections: [],
      }),
      overlayStage: 'PRELIMINARY_OBJECT_PREVIEW' as const,
    };
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: f2,
      overlayMetadata: prelim,
      trackedOverlayMetadata: null,
      trackedPresentation: null,
      overlayCandidates: [prelim],
      matchedPresentation: { image: rawImage, frame: f2, overlayMetadata: prelim },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia {...props} siteCode="PRELIM-DIP" onAiSnapshotUpdate={onAiSnapshotUpdate} />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'Latest analysis · No Person detections',
    );
    expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();

    // If tracking never returns past LIVE_EMPTY_SCENE_GRACE_MS, cleanly transitions to Tracking pending
    // with calm neutral people-state styling (no bright amber flash).
    act(() => {
      vi.advanceTimersByTime(LIVE_EMPTY_SCENE_GRACE_MS);
    });
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · Tracking pending');
    expect(screen.getByTestId('focused-people-state').textContent).toBe('Counting people…');
    expect(screen.getByTestId('focused-people-state').className).toContain('text-slate-200');
  } finally {
    vi.useRealTimers();
  }
});

it('retains validated Zone static boundaries and Observation boundaries legend across brief overlayMetadata null dips without stale moving boxes, clearing at 0ms on mismatch, STALLED, or >5s age', () => {
  vi.useFakeTimers();
  try {
    rawCanvasMock.useReal = true;
    const context = mockCanvasContext();
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const makeFrame = (seq: number, offsetMs: number) => ({
      cameraExternalId: 'camera-source',
      sessionId: SESSION_A,
      sequenceNumber: String(seq),
      capturedAt: new Date(Date.parse('2026-11-22T16:10:00.000Z') + offsetMs).toISOString(),
      width: 640,
      height: 480,
    });
    const baseOverlay = {
      ...sampleOverlayMetadata({
        sequenceNumber: '10',
        capturedAt: '2026-11-22T16:10:00.000Z',
        detections: [],
        zoneDetections: [],
      }),
      overlayStage: 'TRACKED_ANALYSIS' as const,
    };

    // 1) Initial aligned Zone frame establishes validated static zone boundaries
    const f1 = makeFrame(10, 0);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: f1,
      overlayMetadata: baseOverlay,
      trackedOverlayMetadata: baseOverlay,
      overlayCandidates: [baseOverlay],
      matchedPresentation: { image: rawImage, frame: f1, overlayMetadata: baseOverlay },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    const view = render(<FocusedCameraMedia {...props} observationMode="zone" />);
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(context.stroke).toHaveBeenCalledTimes(1);

    // 2) Brief overlayMetadata === null TTL dip within 5s from overlayCapturedAt keeps static polygon
    // and legend steady while withholding all moving boxes/labels
    context.stroke.mockClear();
    context.strokeRect.mockClear();
    context.fillText.mockClear();
    const fNil = makeFrame(15, 2200);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: fNil,
      overlayMetadata: null,
      trackedOverlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} observationMode="zone" siteCode="ZONE-NIL-DIP" />);
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(context.stroke).toHaveBeenCalledTimes(1);
    expect(context.strokeRect).not.toHaveBeenCalled();
    expect(context.fillText).not.toHaveBeenCalled();

    // 3) Past DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS (5s) from original overlayCapturedAt -> clears static geometry
    context.stroke.mockClear();
    const fExpired = makeFrame(30, DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS + 200);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: fExpired,
      overlayMetadata: null,
      trackedOverlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} observationMode="zone" siteCode="ZONE-NIL-EXP" />);
    expect(screen.queryByText('Observation boundaries · access policy is not shown')).toBeNull();
    expect(context.stroke).not.toHaveBeenCalled();

    // 4) Re-establish static geometry, then verify 0ms fail-closed clear on cross-session mismatch
    const f2 = makeFrame(40, 10000);
    const o2 = {
      ...sampleOverlayMetadata({
        sequenceNumber: '40',
        capturedAt: f2.capturedAt,
        detections: [],
        zoneDetections: [],
      }),
      overlayStage: 'TRACKED_ANALYSIS' as const,
    };
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: f2,
      overlayMetadata: o2,
      trackedOverlayMetadata: o2,
      overlayCandidates: [o2],
      matchedPresentation: { image: rawImage, frame: f2, overlayMetadata: o2 },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} observationMode="zone" siteCode="ZONE-RESYNC" />);
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();

    context.stroke.mockClear();
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: f2,
      overlayMetadata: sampleOverlayMetadata({ sessionId: SESSION_B }),
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(<FocusedCameraMedia {...props} observationMode="zone" siteCode="ZONE-MISMATCH" />);
    expect(screen.queryByText('Observation boundaries · access policy is not shown')).toBeNull();
    expect(context.stroke).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the tracked PPE row steady at 5 Hz without retaining an unconfirmed warning', () => {
  vi.useFakeTimers();
  try {
    const base = sampleOverlayMetadata();
    const packet = (seq: number, status: 'MISSING' | 'UNKNOWN') => ({
      ...base,
      capturedAt: new Date().toISOString(),
      sequenceNumber: String(seq),
      overlayStage: 'TRACKED_ANALYSIS' as const,
      detections: [
        {
          ...base.detections[0]!,
          trackId: 0,
          confirmedMissingItems: [],
          ppeStatus: { HARD_HAT: status, SAFETY_VEST: 'UNKNOWN' as const },
        },
      ],
    });
    const view = render(<RecentPpe packet={packet(1, 'MISSING')} />);
    const row = () => view.container.firstElementChild as HTMLElement;
    expect(row().textContent).toContain('#0');
    act(() => vi.advanceTimersByTime(200));
    view.rerender(<RecentPpe packet={packet(2, 'UNKNOWN')} />);
    expect(row().textContent).toBe('');
    expect(row().classList.contains('empty:hidden')).toBe(false);
    expect(row().classList.contains('min-h-9')).toBe(true);
    act(() => vi.advanceTimersByTime(200));
    view.rerender(<RecentPpe packet={packet(3, 'MISSING')} />);
    expect(row().textContent).toContain('#0');
    view.rerender(<RecentPpe packet={{ ...packet(4, 'UNKNOWN'), detections: [] }} />);
    expect(row().classList.contains('empty:hidden')).toBe(true);
    expect(row().textContent).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

it('avoids opening black flashes from near-expiry cached openers via bounded truthful warmup, reveals healthy openers at 0ms, and fails closed at 0ms on errors', () => {
  vi.useFakeTimers();
  try {
    rawCanvasMock.useReal = true;
    const context = mockCanvasContext();
    const onAiSnapshotUpdate = vi.fn();
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const baseMs = Date.parse('2026-11-22T16:10:00.000Z');
    const makeFrame = (seq: number, offsetMs: number) => ({
      cameraExternalId: 'camera-source',
      sessionId: SESSION_A,
      sequenceNumber: String(seq),
      capturedAt: new Date(baseMs + offsetMs).toISOString(),
      width: 640,
      height: 480,
    });
    const makeAligned = (seq: number, offsetMs: number, remainingTtlMs: number) => {
      const frame = makeFrame(seq, offsetMs);
      const overlay = {
        ...sampleOverlayMetadata({
          sequenceNumber: String(seq),
          capturedAt: frame.capturedAt,
          detections: [],
          zoneDetections: [],
        }),
        overlayStage: 'TRACKED_ANALYSIS' as const,
      };
      return {
        image: rawImage,
        frame,
        overlayMetadata: overlay,
        trackedOverlayMetadata: overlay,
        overlayCandidates: [overlay],
        matchedPresentation: { image: rawImage, frame, overlayMetadata: overlay },
        hasMatchedPresentation: true,
        committedFrameRemainingTtlMs: remainingTtlMs,
        status: 'LIVE' as const,
        error: null,
        errorStatus: null,
        retry: vi.fn(),
      };
    };
    const stalledRaw = {
      image: null,
      frame: null,
      overlayMetadata: null,
      trackedOverlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: true,
      committedFrameRemainingTtlMs: null,
      status: 'STALLED' as const,
      error: null,
      errorStatus: null,
      retry: vi.fn(),
    };

    // 1) Near-expiry opener (280ms) -> STALLED -> Frame #2 (120ms) -> STALLED -> steady #3 & #4
    // Stays calmly on CONNECTING with zero drawImage / black flashes, then reveals once cleanly.
    hooks.raw.mockReturnValue(makeAligned(10, 0, 280));
    const view = render(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');
    expect(screen.getByRole('status').textContent).toContain('Connecting');
    expect(context.drawImage).not.toHaveBeenCalled();
    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence')).toBeNull();
    expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();

    hooks.raw.mockReturnValue(stalledRaw);
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        siteCode="OPENER-STALL-1"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');

    hooks.raw.mockReturnValue(makeAligned(11, 340, 120));
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        siteCode="OPENER-F2"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');
    expect(context.drawImage).not.toHaveBeenCalled();

    hooks.raw.mockReturnValue(stalledRaw);
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        siteCode="OPENER-STALL-2"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');

    hooks.raw.mockReturnValue(makeAligned(12, 510, 360));
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        siteCode="OPENER-F3"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');

    hooks.raw.mockReturnValue(makeAligned(13, 580, 360));
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="ppe"
        siteCode="OPENER-F4-STEADY"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(screen.queryByRole('status')).toBeNull();
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence')).toBe(
      '13',
    );
    view.unmount();

    // 2) Healthy opener (>= 550ms TTL) reveals immediately on Frame #1 with 0ms delay
    context.drawImage.mockClear();
    hooks.raw.mockReturnValue(makeAligned(20, 0, 700));
    const healthy = render(<FocusedCameraMedia {...props} observationMode="ppe" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    healthy.unmount();

    // 3) Permanently low-TTL stream never hangs on CONNECTING: reveals at bounded timeout
    context.drawImage.mockClear();
    hooks.raw.mockReturnValue(makeAligned(30, 0, 200));
    const bounded = render(<FocusedCameraMedia {...props} observationMode="ppe" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');
    act(() => vi.advanceTimersByTime(LIVE_OPENING_REVEAL_MAX_WAIT_MS));
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    bounded.unmount();

    // 4) Real errors (403, 503, aiPaused) bypass opening warmup immediately at 0ms
    hooks.raw.mockReturnValue(makeAligned(40, 0, 200));
    const errView = render(<FocusedCameraMedia {...props} observationMode="ppe" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');
    hooks.raw.mockReturnValue({
      ...stalledRaw,
      hasMatchedPresentation: false,
      status: 'HALTED',
      errorStatus: 403,
    });
    errView.rerender(<FocusedCameraMedia {...props} observationMode="ppe" siteCode="OPENER-403" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera access restricted');
    errView.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps truthful awaiting AI across brief opening pre-match lag without claiming AI monitoring, surfaces sustained lag after bounded wait, and fails closed at 0ms on real errors (EN/VI)', async () => {
  const onAiSnapshotUpdate = vi.fn();
  const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const baseMs = Date.parse('2026-11-22T16:10:00.000Z');
  const makeFrame = (seq: number, offsetMs: number) => ({
    cameraExternalId: 'camera-source',
    sessionId: SESSION_A,
    sequenceNumber: String(seq),
    capturedAt: new Date(baseMs + offsetMs).toISOString(),
    width: 640,
    height: 480,
  });
  const makeTrackedOverlay = (seq: number, offsetMs: number) => ({
    ...sampleOverlayMetadata({
      sequenceNumber: String(seq),
      capturedAt: new Date(baseMs + offsetMs).toISOString(),
      detections: [],
      zoneDetections: [],
    }),
    overlayStage: 'TRACKED_ANALYSIS' as const,
  });

  vi.useFakeTimers();
  try {
    // 1) Opening raw live video before first valid match -> truthful "Live video · awaiting AI"
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: makeFrame(10, 0),
      overlayMetadata: null,
      trackedOverlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    const view = render(
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');
    expect(screen.getByTestId('focused-people-state').textContent).toBe(
      'Live video active · waiting for matching AI overlays',
    );
    expect(screen.getByTestId('focused-source-state').textContent).not.toContain('AI monitoring');

    // 2) Brief 300 ms opening lag (STALE_TIME_ALIGNMENT) stays on awaiting AI (no monitoring claim)
    const laggedOverlay = makeTrackedOverlay(11, 100);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: makeFrame(15, 500),
      overlayMetadata: laggedOverlay,
      trackedOverlayMetadata: laggedOverlay,
      overlayCandidates: [laggedOverlay],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        siteCode="OPEN-LAG-300"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');
    expect(screen.getByTestId('focused-people-state').textContent).toBe(
      'Live video active · waiting for matching AI overlays',
    );
    expect(rawCanvasMock.props.mock.lastCall?.[0].alignedOverlay).toBeNull();
    expect(onAiSnapshotUpdate.mock.lastCall?.[0].preview).toBeNull();

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Video trực tiếp · chờ AI');
    await i18n.changeLanguage('en');

    // 3) Brief null dip at +290 ms stays on awaiting AI, then first match switches cleanly once
    act(() => vi.advanceTimersByTime(290));
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: makeFrame(17, 790),
      overlayMetadata: null,
      trackedOverlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        siteCode="OPEN-NULL-DIP"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');

    act(() => vi.advanceTimersByTime(20));
    const matchedFrame = makeFrame(18, 810);
    const matchedOverlay = makeTrackedOverlay(18, 810);
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: matchedFrame,
      overlayMetadata: matchedOverlay,
      trackedOverlayMetadata: matchedOverlay,
      overlayCandidates: [matchedOverlay],
      matchedPresentation: {
        image: rawImage,
        frame: matchedFrame,
        overlayMetadata: matchedOverlay,
      },
      hasMatchedPresentation: true,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    view.rerender(
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        siteCode="OPEN-FIRST-MATCH"
        onAiSnapshotUpdate={onAiSnapshotUpdate}
      />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live · AI monitoring');
    view.unmount();

    // 4) Sustained pre-match lag past bounded wait surfaces "Live video · AI overlays paused"
    hooks.raw.mockReturnValue({
      image: rawImage,
      frame: makeFrame(20, 2000),
      overlayMetadata: makeTrackedOverlay(18, 1500),
      trackedOverlayMetadata: makeTrackedOverlay(18, 1500),
      overlayCandidates: [makeTrackedOverlay(18, 1500)],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'LIVE',
      errorStatus: null,
      retry: vi.fn(),
    });
    const sustained = render(<FocusedCameraMedia {...props} observationMode="ppe" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');
    act(() => vi.advanceTimersByTime(LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS));
    expect(screen.getByTestId('focused-source-state').textContent).toBe(
      'Live video · AI overlays paused',
    );
    expect(screen.getByTestId('focused-people-state').textContent).toContain(
      'moving boxes withheld (AI lag 500ms)',
    );
    sustained.unmount();

    // 5) Real errors (403, 503, aiPaused) bypass opening wait immediately at 0 ms
    const openingLagRaw = {
      image: rawImage,
      frame: makeFrame(30, 3000),
      overlayMetadata: makeTrackedOverlay(28, 2500),
      trackedOverlayMetadata: makeTrackedOverlay(28, 2500),
      overlayCandidates: [makeTrackedOverlay(28, 2500)],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'LIVE' as const,
      errorStatus: null,
      retry: vi.fn(),
    };
    hooks.raw.mockReturnValue(openingLagRaw);
    const errView = render(<FocusedCameraMedia {...props} observationMode="ppe" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');

    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      trackedOverlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'HALTED',
      errorStatus: 403,
      retry: vi.fn(),
    });
    errView.rerender(<FocusedCameraMedia {...props} observationMode="ppe" siteCode="OPEN-403" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Camera access restricted');

    hooks.raw.mockReturnValue(openingLagRaw);
    errView.rerender(<FocusedCameraMedia {...props} observationMode="ppe" siteCode="OPEN-REARM-1" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');
    hooks.raw.mockReturnValue({
      image: null,
      frame: null,
      overlayMetadata: null,
      trackedOverlayMetadata: null,
      overlayCandidates: [],
      matchedPresentation: null,
      hasMatchedPresentation: false,
      status: 'UNAVAILABLE',
      errorStatus: 503,
      retry: vi.fn(),
    });
    errView.rerender(<FocusedCameraMedia {...props} observationMode="ppe" siteCode="OPEN-503" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe(
      'Camera source unavailable',
    );

    hooks.raw.mockReturnValue(openingLagRaw);
    errView.rerender(<FocusedCameraMedia {...props} observationMode="ppe" siteCode="OPEN-REARM-2" />);
    expect(screen.getByTestId('focused-source-state').textContent).toBe('Live video · awaiting AI');
    errView.rerender(
      <FocusedCameraMedia {...props} observationMode="ppe" aiPaused siteCode="OPEN-PAUSED" />,
    );
    expect(screen.getByTestId('focused-source-state').textContent).toBe('AI paused');
    errView.unmount();
  } finally {
    await i18n.changeLanguage('en');
    vi.useRealTimers();
  }

  // 6) Stale zones (409) bypasses opening wait immediately
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const zones409Client = Object.assign({}, props.client, {
    getCameraObservationZones: vi.fn().mockRejectedValue(new ApiError('http', 'Conflict', 409)),
  });
  hooks.raw.mockReturnValue({
    image: rawImage,
    frame: makeFrame(40, 4000),
    overlayMetadata: makeTrackedOverlay(38, 3500),
    trackedOverlayMetadata: makeTrackedOverlay(38, 3500),
    overlayCandidates: [makeTrackedOverlay(38, 3500)],
    matchedPresentation: null,
    hasMatchedPresentation: false,
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });
  const view409 = render(
    <QueryClientProvider client={query}>
      <FocusedCameraMedia
        {...props}
        observationMode="zone"
        camera={{ ...props.camera, configurationVersion: 4 }}
        client={zones409Client}
      />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(screen.getByTestId('focused-source-state').textContent).toContain('refresh zones');
  });
  view409.unmount();
  query.clear();
});
