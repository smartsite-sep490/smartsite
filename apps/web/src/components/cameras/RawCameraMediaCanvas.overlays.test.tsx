// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import type {
  AlignedLiveOverlayPayload,
  ValidatedStaticZoneGeometry,
} from './liveOverlayAlignment';
import { RawCameraMediaCanvas } from './RawCameraMediaCanvas';

function createMockContext() {
  return {
    font: '',
    textBaseline: 'alphabetic',
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  };
}

const SESSION_A = '11111111-1111-4111-8111-111111111111';

function makeStaticGeometry(): ValidatedStaticZoneGeometry {
  return {
    cameraExternalId: 'cam-north-01',
    sessionId: SESSION_A,
    width: 1280,
    height: 720,
    zonePolygons: [
      {
        regionId: 'region-crane-01',
        geometryVersion: 2,
        coordinates: [
          [0.1, 0.2],
          [0.8, 0.2],
          [0.8, 0.9],
        ],
      },
    ],
  };
}

function makeAlignedOverlay(
  mode: 'ppe' | 'zone',
  syncPrecision: 'EXACT' | 'APPROXIMATE' = 'EXACT',
): AlignedLiveOverlayPayload {
  return {
    mode,
    syncPrecision,
    cameraExternalId: 'cam-north-01',
    sessionId: SESSION_A,
    sequenceNumber: '42',
    capturedAt: '2026-11-26T10:00:00.000Z',
    width: 1280,
    height: 720,
    timeDeltaMs: syncPrecision === 'EXACT' ? 0 : 150,
    zoneAnchor: 'BOTTOM_CENTER',
    zonePolygons: makeStaticGeometry().zonePolygons,
    detections: [
      {
        trackId: 7,
        confidence: 0.94,
        active: true,
        label: 'MISSING HARD HAT',
        regionId: 'region-crane-01',
        eventId: 'REALTIME-ppe-TRACK-7',
        timecode: 'LIVE',
        cameraExternalId: 'cam-north-01',
        boundingBox: { x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.75 },
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        confirmedMissingItems: ['HARD_HAT'],
        alertState: 'CONFIRMED',
      },
    ],
    zoneDetections: [
      {
        trackId: 7,
        confidence: 0.94,
        active: true,
        label: 'ZONE ENTRY',
        regionId: 'region-crane-01',
        eventId: 'REALTIME-zone-TRACK-7',
        timecode: 'LIVE',
        cameraExternalId: 'cam-north-01',
        boundingBox: { x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.75 },
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        alertState: 'CONFIRMED',
      },
    ],
  };
}

describe('RawCameraMediaCanvas aligned PPE and Zone overlays + static validated zone geometry', () => {
  let ctx: ReturnType<typeof createMockContext>;

  beforeEach(async () => {
    await i18n.changeLanguage('en');
    ctx = createMockContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage('en');
    vi.restoreAllMocks();
  });

  it('paints exact/approximate PPE boxes on smooth 640x360 video, then keeps static validated zone geometry when moving boxes drop for >250ms lag', () => {
    const frame1Image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const frame2Image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const frame1 = {
      cameraExternalId: 'cam-north-01',
      sessionId: SESSION_A,
      sequenceNumber: '42',
      capturedAt: '2026-11-26T10:00:00.000Z',
      width: 640,
      height: 360,
    };

    const { rerender } = render(
      <RawCameraMediaCanvas
        image={frame1Image}
        frame={frame1}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={makeAlignedOverlay('ppe', 'EXACT')}
        overlayStatus="ALIGNED_EXACT"
      />,
    );

    const canvas = screen.getByTestId('raw-camera-media-canvas') as HTMLCanvasElement;
    expect(canvas.getAttribute('data-overlay-state')).toBe('aligned_exact');
    expect(canvas.getAttribute('data-overlay-precision')).toBe('exact');
    expect(canvas.getAttribute('data-static-geometry-state')).toBe('rendered');
    expect(ctx.drawImage).toHaveBeenCalledWith(frame1Image, 0, 0, 640, 360);
    expect(ctx.strokeRect).toHaveBeenCalledWith(160, 90, 160, 180);
    expect(ctx.fillText.mock.calls.map((c) => String(c[0]))).toContain(
      'Track #7 · Missing Hard hat',
    );
    expect(ctx.stroke).toHaveBeenCalledTimes(1);

    // Motion lag exceeds 250ms -> moving boxes/badges drop immediately, static validated zone polygon STAYS painted
    ctx.drawImage.mockClear();
    ctx.strokeRect.mockClear();
    ctx.fillRect.mockClear();
    ctx.fillText.mockClear();
    ctx.stroke.mockClear();

    rerender(
      <RawCameraMediaCanvas
        image={frame2Image}
        frame={{ ...frame1, sequenceNumber: '46', capturedAt: '2026-11-26T10:00:00.400Z' }}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={null}
        overlayStatus="STALE_TIME_ALIGNMENT"
      />,
    );

    expect(screen.getByTestId('raw-camera-media-canvas')).toBe(canvas);
    expect(canvas.getAttribute('data-overlay-state')).toBe('stale_time_alignment');
    expect(canvas.getAttribute('data-overlay-precision')).toBeNull();
    expect(canvas.getAttribute('data-static-geometry-state')).toBe('rendered');
    expect(ctx.drawImage).toHaveBeenCalledWith(frame2Image, 0, 0, 640, 360);
    // Static zone polygon stays rendered
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    // Moving boxes, badges, and text are strictly withheld
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Current frame observations' })).toBeNull();

    // Regressing sequence clears BOTH moving overlays AND static geometry while keeping raw video smooth
    ctx.drawImage.mockClear();
    ctx.stroke.mockClear();
    rerender(
      <RawCameraMediaCanvas
        image={frame2Image}
        frame={{ ...frame1, sequenceNumber: '47', capturedAt: '2026-11-26T10:00:00.500Z' }}
        staticGeometry={null}
        alignedOverlay={null}
        overlayStatus="REGRESSING_SEQUENCE"
      />,
    );
    expect(canvas.getAttribute('data-overlay-state')).toBe('regressing_sequence');
    expect(canvas.getAttribute('data-static-geometry-state')).toBeNull();
    expect(ctx.drawImage).toHaveBeenCalledWith(frame2Image, 0, 0, 640, 360);
    expect(ctx.stroke).not.toHaveBeenCalled();
    expect(ctx.strokeRect).not.toHaveBeenCalled();
  });

  it('paints Zone polygons, anchor point, zone detection badge when aligned, and hides moving anchor + anchor-dot help when only static zone geometry is active', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: 'cam-north-01',
      sessionId: SESSION_A,
      sequenceNumber: '46',
      capturedAt: '2026-11-26T10:00:00.150Z',
      width: 640,
      height: 360,
    };

    const { rerender } = render(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        observationMode="zone"
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={makeAlignedOverlay('zone', 'APPROXIMATE')}
        overlayStatus="ALIGNED_APPROXIMATE"
      />,
    );

    const canvas = screen.getByTestId('raw-camera-media-canvas');
    expect(canvas.getAttribute('data-overlay-state')).toBe('aligned_approximate');
    expect(canvas.getAttribute('data-overlay-precision')).toBe('approximate');
    expect(ctx.moveTo).toHaveBeenCalledWith(64, 72);
    expect(ctx.lineTo).toHaveBeenCalledWith(512, 72);
    expect(ctx.lineTo).toHaveBeenCalledWith(512, 324);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).toHaveBeenCalledWith(237, 267, 6, 6);
    expect(ctx.strokeRect).toHaveBeenCalledWith(160, 90, 160, 180);
    expect(ctx.fillText.mock.calls.map((c) => String(c[0]))).toContain('ZONE ENTRY · #7');
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(screen.getByText(/Bottom-center marker/)).toBeTruthy();

    // When moving overlays are withheld (preview ahead of raw), static boundary legend stays without claiming anchor dots
    ctx.stroke.mockClear();
    ctx.fillRect.mockClear();
    ctx.strokeRect.mockClear();
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        observationMode="zone"
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={null}
        overlayStatus="PREVIEW_AHEAD_OF_RAW"
      />,
    );
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(screen.queryByText(/Bottom-center marker/)).toBeNull();
  });

  it('refuses to draw alignedOverlay or staticGeometry defensively if canvas frame dimensions disagree', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: 'cam-north-01',
      sessionId: SESSION_A,
      sequenceNumber: '46',
      capturedAt: '2026-11-26T10:00:00.000Z',
      width: 640,
      height: 480,
    };

    render(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={makeAlignedOverlay('ppe', 'EXACT')}
        overlayStatus="ALIGNED_EXACT"
      />,
    );

    expect(ctx.drawImage).toHaveBeenCalledWith(rawImage, 0, 0, 640, 480);
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();
    expect(ctx.stroke).not.toHaveBeenCalled();
  });
});
