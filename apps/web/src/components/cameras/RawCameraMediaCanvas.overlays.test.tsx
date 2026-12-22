// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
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

  it.each(['ppe', 'zone'] as const)(
    'clears %s suggestions on ambiguity, frame change or expiry',
    (mode) => {
      vi.useFakeTimers();
      try {
        const overlay = makeAlignedOverlay(mode);
        const person = {
          ...overlay.detections[0]!,
          label: 'Observed',
          alertState: 'COMPLIANT' as const,
          ppeStatus: { HARD_HAT: 'PRESENT' as const, SAFETY_VEST: 'PRESENT' as const },
          confirmedMissingItems: [],
          liveFace: {
            displayName: 'Demo Worker',
            expiresAt: new Date(Date.now() + 500).toISOString(),
          },
        };
        const image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
        const draw = (data: AlignedLiveOverlayPayload) => (
          <RawCameraMediaCanvas
            image={image}
            frame={{ ...overlay, width: 640, height: 360 }}
            alignedOverlay={data}
            observationMode={mode}
            compactTrack
          />
        );
        const data = {
          ...overlay,
          overlayStage: 'TRACKED_ANALYSIS' as const,
          detections: [person],
          zoneDetections: [person],
        };
        const named = () =>
          ctx.fillText.mock.calls.some(
            ([text]) => text.includes('Suggested: Demo Worker') && text.includes('#7'),
          );
        const { rerender } = render(draw({ ...data, syncPrecision: 'APPROXIMATE' }));
        expect(named()).toBe(false);
        rerender(draw({ ...data, detections: [person, person], zoneDetections: [person, person] }));
        expect(named()).toBe(false);
        if (mode === 'zone') {
          const a = { ...person, regionId: 'a' };
          const b = { ...person, regionId: 'b' };
          rerender(draw({ ...data, zoneDetections: [a, b] }));
          expect(
            ctx.fillText.mock.calls.filter(([text]) => text.includes('Suggested: Demo Worker')),
          ).toHaveLength(1);
          ctx.fillText.mockClear();
          rerender(
            draw({
              ...data,
              zoneDetections: [a, { ...b, boundingBox: { ...b.boundingBox!, x1: 0.02 } }],
            }),
          );
          expect(named()).toBe(false);
          rerender(
            draw({
              ...data,
              zoneDetections: [a, { ...b, liveFace: { ...b.liveFace, displayName: 'Other' } }],
            }),
          );
          expect(named()).toBe(false);
        }
        rerender(draw(data));
        expect(ctx.fillText.mock.calls.map(([text]) => text)).toContainEqual(
          expect.stringMatching(/#7.*Suggested: Demo Worker/),
        );
        expect(screen.getByText(/Suggested: Demo Worker/)).toBeTruthy();
        ctx.fillText.mockClear();
        rerender(draw(overlay));
        expect(named()).toBe(false);
        expect(screen.queryByText(/Demo Worker/)).toBeNull();
        rerender(draw(data));
        ctx.fillText.mockClear();
        act(() => {
          vi.advanceTimersByTime(501);
        });
        expect(screen.queryByText(/Demo Worker/)).toBeNull();
        expect(ctx.fillText).toHaveBeenCalled();
        expect(named()).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(['ppe', 'zone'] as const)(
    'rejects stale exact %s boxes without hiding live video',
    (mode) => {
      const overlay = makeAlignedOverlay(mode);
      const image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
      const draw = (sequenceNumber: string, capturedAt: string) => (
        <RawCameraMediaCanvas
          image={image}
          frame={{ ...overlay, sequenceNumber, capturedAt, width: 640, height: 360 }}
          alignedOverlay={{ ...overlay, overlayStage: 'TRACKED_ANALYSIS' }}
          observationMode={mode}
        />
      );
      const { rerender } = render(draw('43', overlay.capturedAt));
      expect(ctx.drawImage).toHaveBeenCalled();
      expect(ctx.strokeRect).not.toHaveBeenCalled();
      rerender(draw('42', '2026-11-26T10:00:00.000001Z'));
      expect(ctx.strokeRect).not.toHaveBeenCalled();
      rerender(draw('42', overlay.capturedAt));
      expect(ctx.strokeRect).toHaveBeenCalled();
    },
  );

  it('shows only exact single-owner helmet, glove and eyewear evidence without enabling all objects', () => {
    const overlay = makeAlignedOverlay('ppe');
    const person = {
      ...overlay.detections[0]!,
      ppeStatus: { ...overlay.detections[0]!.ppeStatus, GLOVES: 'PRESENT' as const },
    };
    const glove = {
      classId: 5,
      className: 'Gloves' as const,
      confidence: 0.81,
      boundingBox: {
        x1: 0.31,
        y1: 0.51,
        x2: 0.35,
        y2: 0.55,
        coordinateSpace: 'NORMALIZED_0_1' as const,
      },
    };
    const tracked: AlignedLiveOverlayPayload = {
      ...overlay,
      detections: [person],
      overlayStage: 'TRACKED_ANALYSIS',
      modelObjects: {
        modelFamily: 'yolo11s',
        experimental: true,
        scope: 'OBJECT_DETECTION_ONLY',
        artifactId: 'synthetic',
        artifactSha256: 'a'.repeat(64),
        detections: [
          glove,
          { ...glove, confidence: 0.78, boundingBox: { ...glove.boundingBox, x1: 0.8, x2: 0.85 } },
        ],
      },
    };
    const draw = (data: AlignedLiveOverlayPayload, all = false) => (
      <RawCameraMediaCanvas
        image={{ naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement}
        frame={{ ...overlay, width: 640, height: 360 }}
        showModelObjects={all}
        alignedOverlay={data}
        observationMode="ppe"
      />
    );
    const { rerender } = render(draw(tracked));
    expect(ctx.strokeRect.mock.calls.some(([x]) => x === 198)).toBe(true);
    expect(ctx.strokeRect.mock.calls.some(([x]) => x === 512)).toBe(false);
    ctx.strokeRect.mockClear();
    rerender(draw(tracked, true));
    expect(ctx.strokeRect.mock.calls.some(([x]) => x === 198)).toBe(true);
    expect(ctx.strokeRect.mock.calls.some(([x]) => x === 512)).toBe(false);
    const head = { ...glove.boundingBox, x1: 0.32, y1: 0.25, x2: 0.42, y2: 0.34 };
    const helmet = (people = tracked.detections, box = head, sequence = tracked.sequenceNumber) =>
      draw({
        ...tracked,
        sequenceNumber: sequence,
        detections: people,
        modelObjects: {
          ...tracked.modelObjects!,
          detections: [{ ...glove, classId: 2, className: 'NO-Hardhat', boundingBox: box }],
        },
      });
    const marked = () => ctx.fillText.mock.calls.some(([text]) => text === 'Missing hardhat 81%');
    rerender(helmet());
    expect(marked()).toBe(true);
    for (const invalid of [
      helmet([{ ...person, confirmedMissingItems: [] }]),
      helmet([person, { ...person, trackId: 8 }]),
      helmet(undefined, { ...head, y1: 0.59, y2: 0.69 }),
      helmet(undefined, head, '999'),
    ]) {
      ctx.fillText.mockClear();
      rerender(invalid);
      expect(marked()).toBe(false);
    }
    const bare: AlignedLiveOverlayPayload = {
      ...tracked,
      modelObjects: {
        ...tracked.modelObjects!,
        detections: [{ ...glove, classId: 6, className: 'NO-Gloves' }],
      },
      detections: [
        {
          ...person,
          ppeStatus: { ...person.ppeStatus, GLOVES: 'MISSING' },
          confirmedMissingItems: ['GLOVES'],
        },
      ],
    };
    ctx.fillText.mockClear();
    rerender(draw(bare));
    expect(ctx.fillText.mock.calls.some(([label]) => label === 'Bare hand 81%')).toBe(true);
    ctx.fillText.mockClear();
    rerender(
      draw({ ...bare, detections: [{ ...bare.detections[0]!, confirmedMissingItems: [] }] }),
    );
    expect(ctx.fillText.mock.calls.some(([label]) => label === 'Bare hand 81%')).toBe(false);
    const eyes: AlignedLiveOverlayPayload = {
      ...tracked,
      modelObjects: {
        ...tracked.modelObjects!,
        detections: [
          {
            ...glove,
            classId: 10,
            className: 'NO-Goggles',
            boundingBox: { ...glove.boundingBox, x1: 0.32, y1: 0.24, x2: 0.4, y2: 0.28 },
          },
        ],
      },
      detections: [
        {
          ...person,
          ppeStatus: { ...person.ppeStatus, GOGGLES: 'MISSING' },
          confirmedMissingItems: ['GOGGLES'],
        },
      ],
    };
    for (const invalid of [
      { ...eyes, detections: [{ ...eyes.detections[0]!, confirmedMissingItems: [] }] },
      { ...eyes, sequenceNumber: '43' },
      { ...eyes, detections: [...eyes.detections, { ...person, trackId: 9 }] },
    ]) {
      rerender(draw(invalid));
      expect(ctx.fillText.mock.calls.some(([label]) => label === 'Missing goggles 81%')).toBe(
        false,
      );
    }
    rerender(draw(eyes));
    expect(ctx.fillText.mock.calls.some(([label]) => label === 'Missing goggles 81%')).toBe(true);
    for (const [classId, className] of [
      [11, 'Mask'],
      [9, 'Goggles'],
    ] as const) {
      for (const detections of [[], [person]]) {
        ctx.fillText.mockClear();
        rerender(
          draw(
            {
              ...tracked,
              detections,
              modelObjects: {
                ...tracked.modelObjects!,
                detections: [
                  {
                    ...glove,
                    classId,
                    className,
                    boundingBox: { ...glove.boundingBox, y1: 0.26, y2: 0.65 },
                  },
                ],
              },
            },
            true,
          ),
        );
        expect(ctx.fillText.mock.calls.some(([label]) => label === className + ' 81%')).toBe(false);
      }
    }
    for (const next of [
      { ...tracked, detections: overlay.detections },
      { ...tracked, sequenceNumber: '43' },
      { ...tracked, syncPrecision: 'APPROXIMATE' as const },
      { ...tracked, detections: [person, { ...person, trackId: 9 }] },
    ]) {
      ctx.strokeRect.mockClear();
      rerender(draw(next));
      expect(ctx.strokeRect.mock.calls.some(([x]) => x === 198)).toBe(false);
    }
  });
  it.each(['ppe', 'zone'] as const)(
    'paints preliminary Person objects without track/violation labels in %s',
    (mode) => {
      const overlay = makeAlignedOverlay(mode);
      const { rerender } = render(
        <RawCameraMediaCanvas
          image={{ naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement}
          frame={{ ...overlay, width: 640, height: 360 }}
          alignedOverlay={{
            ...overlay,
            overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
            modelObjects: {
              modelFamily: 'yolo11s',
              experimental: true,
              scope: 'OBJECT_DETECTION_ONLY',
              artifactId: 'synthetic',
              artifactSha256: 'a'.repeat(64),
              detections: [
                {
                  classId: 0,
                  className: 'Person',
                  confidence: 0.9,
                  boundingBox: {
                    x1: 0.1,
                    y1: 0.1,
                    x2: 0.8,
                    y2: 0.9,
                    coordinateSpace: 'NORMALIZED_0_1',
                  },
                },
              ],
            },
          }}
          observationMode={mode}
        />,
      );
      expect(ctx.fillText.mock.calls.some(([label]) => label === 'Person 90%')).toBe(true);
      expect(
        ctx.fillText.mock.calls.some(([label]) =>
          /TRACK|MISSING|OUTSIDE|CONFIRMED/i.test(String(label)),
        ),
      ).toBe(false);
      expect(screen.getByTestId('raw-camera-media-canvas').getAttribute('data-overlay-stage')).toBe(
        'PRELIMINARY_OBJECT_PREVIEW',
      );
      expect(screen.queryByText(/Track #7/i)).toBeNull();
      ctx.fillText.mockClear();
      rerender(
        <RawCameraMediaCanvas
          image={{ naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement}
          frame={{ ...overlay, cameraExternalId: 'other', width: 640, height: 360 }}
          alignedOverlay={overlay}
        />,
      );
      expect(ctx.fillText).not.toHaveBeenCalled();
    },
  );

  it('never paints raw PPE modelObjects (Mask, Goggles, Hardhat, Safety Vest) in Zone PRELIMINARY_OBJECT_PREVIEW even if showModelObjects is true, while preserving Person boxes and same-frame zone polygons', () => {
    const overlay = makeAlignedOverlay('zone');
    render(
      <RawCameraMediaCanvas
        image={{ naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement}
        frame={{ ...overlay, width: 640, height: 480 }}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={{
          ...overlay,
          width: 640,
          height: 480,
          overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
          modelObjects: {
            modelFamily: 'yolo11s',
            experimental: true,
            scope: 'OBJECT_DETECTION_ONLY',
            artifactId: 'person-anchored-ppe',
            artifactSha256: 'b'.repeat(64),
            detections: [
              {
                classId: 0,
                className: 'Person',
                confidence: 0.92,
                boundingBox: {
                  x1: 0.4,
                  y1: 0.1,
                  x2: 0.85,
                  y2: 0.95,
                  coordinateSpace: 'NORMALIZED_0_1',
                },
              },
              {
                classId: 1,
                className: 'Hardhat',
                confidence: 0.9,
                boundingBox: {
                  x1: 0.5,
                  y1: 0.1,
                  x2: 0.7,
                  y2: 0.25,
                  coordinateSpace: 'NORMALIZED_0_1',
                },
              },
              {
                classId: 3,
                className: 'Safety Vest',
                confidence: 0.85,
                boundingBox: {
                  x1: 0.45,
                  y1: 0.4,
                  x2: 0.8,
                  y2: 0.8,
                  coordinateSpace: 'NORMALIZED_0_1',
                },
              },
              {
                classId: 9,
                className: 'Goggles',
                confidence: 0.34,
                boundingBox: {
                  x1: 0.52,
                  y1: 0.22,
                  x2: 0.68,
                  y2: 0.3,
                  coordinateSpace: 'NORMALIZED_0_1',
                },
              },
              {
                classId: 11,
                className: 'Mask',
                confidence: 0.81,
                boundingBox: {
                  x1: 0.48,
                  y1: 0.2,
                  x2: 0.74,
                  y2: 0.65,
                  coordinateSpace: 'NORMALIZED_0_1',
                },
              },
            ],
          },
        }}
        observationMode="zone"
        showModelObjects
      />,
    );
    const painted = ctx.fillText.mock.calls.map(([label]) => String(label));
    expect(painted).toContain('Person 92%');
    expect(
      painted.some((label) =>
        /Mask|Goggles|Hardhat|Safety Vest|Gloves|Boots|Harness|Hook|Khẩu trang|Kính|Mũ|Áo/i.test(
          label,
        ),
      ),
    ).toBe(false);
    // Same-frame zone polygon preserved
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    const srText =
      screen.getByRole('list', { name: 'Current frame observations' }).textContent ?? '';
    expect(srText).toContain('Person (92%)');
    expect(srText).not.toMatch(/Mask|Goggles|Hardhat|Safety Vest/i);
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

  it('draws ONLY supplemental positive PPE object IDs (5,7,9,11,13,14) with plain VI/EN object labels on live PPE canvas, excluding 0..4 and negatives 6,8,10,12, and never draws in Zone mode or on foreign/stale frames', async () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const rawFrame = {
      cameraExternalId: 'cam-north-01',
      sessionId: SESSION_A,
      sequenceNumber: '42',
      capturedAt: '2026-11-26T10:00:00.000Z',
      width: 640,
      height: 360,
    };
    const all15ModelObjects = {
      modelFamily: 'yolo11s' as const,
      experimental: true as const,
      scope: 'OBJECT_DETECTION_ONLY' as const,
      artifactId: 'person-anchored-ppe',
      artifactSha256: 'b'.repeat(64),
      detections: [
        { classId: 0, className: 'Person' as const, confidence: 0.96 },
        { classId: 1, className: 'Hardhat' as const, confidence: 0.92 },
        { classId: 2, className: 'NO-Hardhat' as const, confidence: 0.89 },
        { classId: 3, className: 'Safety Vest' as const, confidence: 0.91 },
        { classId: 4, className: 'NO-Safety Vest' as const, confidence: 0.88 },
        { classId: 5, className: 'Gloves' as const, confidence: 0.81 },
        { classId: 6, className: 'NO-Gloves' as const, confidence: 0.77 },
        { classId: 7, className: 'Boots' as const, confidence: 0.75 },
        { classId: 8, className: 'NO-Boots' as const, confidence: 0.73 },
        { classId: 9, className: 'Goggles' as const, confidence: 0.69 },
        { classId: 10, className: 'NO-Goggles' as const, confidence: 0.67 },
        { classId: 11, className: 'Mask' as const, confidence: 0.78 },
        { classId: 12, className: 'NO-Mask' as const, confidence: 0.65 },
        { classId: 13, className: 'fullbody-Harness' as const, confidence: 0.64 },
        { classId: 14, className: 'Lanyard-Hook' as const, confidence: 0.88 },
      ].map((d, idx) => ({
        ...d,
        boundingBox: {
          x1: 0.05 + idx * 0.02,
          y1: 0.1,
          x2: 0.15 + idx * 0.02,
          y2: 0.3,
          coordinateSpace: 'NORMALIZED_0_1' as const,
        },
      })),
    };

    const overlayWithObjects: AlignedLiveOverlayPayload = {
      ...makeAlignedOverlay('ppe', 'EXACT'),
      overlayStage: 'TRACKED_ANALYSIS',
      detections: [
        {
          ...makeAlignedOverlay('ppe').detections[0]!,
          boundingBox: { x1: 0.2, y1: 0.1, x2: 0.55, y2: 0.8 },
          ppeStatus: {
            HARD_HAT: 'MISSING',
            SAFETY_VEST: 'PRESENT',
            GLOVES: 'PRESENT',
            GOGGLES: 'PRESENT',
          },
        },
      ],
      modelObjects: all15ModelObjects,
    };

    // Vietnamese plain object-only labels
    await i18n.changeLanguage('vi');
    const { rerender } = render(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={overlayWithObjects}
        overlayStatus="ALIGNED_EXACT"
        observationMode="ppe"
        showModelObjects={true}
      />,
    );

    const viTexts = ctx.fillText.mock.calls.map((c) => String(c[0]));
    expect(viTexts).toContain('Găng tay 81%');
    expect(viTexts).toContain('Giày bảo hộ 75%');
    expect(viTexts).toContain('Kính bảo hộ 69%');
    expect(viTexts).toContain('Khẩu trang 78%');
    expect(viTexts).toContain('Dây đai toàn thân 64%');
    expect(viTexts).toContain('Móc dây an toàn 88%');
    // Strictly EXCLUDED: Person/core 0..4 and negatives 6,8,10,12
    for (const excluded of [
      'Person',
      'Hardhat',
      'NO-Hardhat',
      'Safety Vest',
      'NO-Safety Vest',
      'NO-Gloves',
      'NO-Boots',
      'NO-Goggles',
      'NO-Mask',
      'Mũ bảo hộ 92%',
      'Áo phản quang 91%',
    ]) {
      expect(viTexts.some((t) => t.includes(excluded))).toBe(false);
    }
    // Live sr-only parity: includes filtered VI positive objects only, excluding Person/core/negatives
    const viSrList = screen.getByRole('list', { name: 'Các quan sát trong khung hình hiện tại' });
    expect(viSrList.textContent).toContain('Khẩu trang (78%).');
    expect(viSrList.textContent).toContain('Móc dây an toàn (88%).');
    expect(viSrList.textContent).not.toContain('Person');
    expect(viSrList.textContent).not.toContain('NO-Mask');

    // English plain object-only labels
    ctx.fillText.mockClear();
    await i18n.changeLanguage('en');
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={overlayWithObjects}
        overlayStatus="ALIGNED_EXACT"
        observationMode="ppe"
        showModelObjects={true}
      />,
    );
    const enTexts = ctx.fillText.mock.calls.map((c) => String(c[0]));
    expect(enTexts).toContain('Gloves 81%');
    expect(enTexts).toContain('Boots 75%');
    expect(enTexts).toContain('Goggles 69%');
    expect(enTexts).toContain('Mask 78%');
    expect(enTexts).toContain('Full-body harness 64%');
    expect(enTexts).toContain('Lanyard hook 88%');
    expect(enTexts.some((t) => t.includes('Person 96%'))).toBe(false);
    expect(enTexts.some((t) => t.includes('NO-Mask'))).toBe(false);
    const enSrList = screen.getByRole('list', { name: 'Current frame observations' });
    expect(enSrList.textContent).toContain('Mask (78%).');
    expect(enSrList.textContent).toContain('Lanyard hook (88%).');
    expect(enSrList.textContent).not.toContain('NO-Mask');

    // Toggle OFF hides supplemental objects on BOTH canvas and sr-only while retaining tracked person badge
    ctx.fillText.mockClear();
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={overlayWithObjects}
        overlayStatus="ALIGNED_EXACT"
        observationMode="ppe"
        showModelObjects={false}
      />,
    );
    const offTexts = ctx.fillText.mock.calls.map((c) => String(c[0]));
    expect(offTexts).toContain('Track #7 · Missing Hard hat');
    expect(offTexts.some((t) => t.includes('Mask 78%'))).toBe(false);
    expect(offTexts.some((t) => t.includes('Lanyard hook 88%'))).toBe(false);
    expect(
      screen.getByRole('list', { name: 'Current frame observations' }).textContent,
    ).not.toContain('Mask (78%).');

    // Zone mode NEVER draws or exposes PPE modelObjects in sr-only even when showModelObjects is true
    ctx.fillText.mockClear();
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={{ ...makeAlignedOverlay('zone', 'EXACT'), modelObjects: all15ModelObjects }}
        overlayStatus="ALIGNED_EXACT"
        observationMode="zone"
        showModelObjects={true}
      />,
    );
    const zoneTexts = ctx.fillText.mock.calls.map((c) => String(c[0]));
    expect(zoneTexts).toContain('ZONE ENTRY · #7');
    expect(zoneTexts.some((t) => t.includes('Mask 78%'))).toBe(false);
    expect(zoneTexts.some((t) => t.includes('Lanyard hook 88%'))).toBe(false);
    expect(
      screen.getByRole('list', { name: 'Current frame observations' }).textContent,
    ).not.toContain('Mask (78%).');

    // Foreign camera overlay is strictly refused (ZERO boxes, modelObjects, or sr-only list rendered)
    ctx.fillText.mockClear();
    ctx.strokeRect.mockClear();
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={rawFrame}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={{ ...overlayWithObjects, cameraExternalId: 'cam-foreign-99' }}
        overlayStatus="ALIGNED_EXACT"
        observationMode="ppe"
        showModelObjects={true}
      />,
    );
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Current frame observations' })).toBeNull();
  });
});
