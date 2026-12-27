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
            ([text]) => text.includes('Face: Demo Worker') && text.includes('#7'),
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
            ctx.fillText.mock.calls.filter(([text]) => text.includes('Face: Demo Worker')),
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
          expect.stringMatching(/#7.*Face: Demo Worker/),
        );
        expect(screen.getByText(/Face match for Demo Worker, not manually verified/)).toBeTruthy();
        expect(screen.getByText('Face match · Not manually verified')).toBeTruthy();
        expect(screen.queryByText('#7 · Face: Demo Worker')).toBeNull();
        ctx.measureText.mockImplementation((text) => ({ width: text.includes('Face:') ? 900 : text.length * 6 }));
        rerender(draw({ ...data, detections: [person], zoneDetections: [person] }));
        expect(screen.getByText('#7 · Face: Demo Worker')).toBeTruthy();
        ctx.fillText.mockClear();
        rerender(draw(overlay));
        expect(named()).toBe(false);
        expect(screen.queryByText(/Demo Worker/)).toBeNull();
        expect(screen.queryByText('Face match · Not manually verified')).toBeNull();
        rerender(draw(data));
        ctx.fillText.mockClear();
        act(() => {
          vi.advanceTimersByTime(501);
        });
        expect(screen.queryByText(/Demo Worker/)).toBeNull();
        expect(screen.queryByText('Face match · Not manually verified')).toBeNull();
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

  it.each(['raw', 'preview', 'legacy'] as const)(
    'keeps a Zone label on its clear edge across %s frames without moving the Zone target',
    (intermediate) => {
      const overlay = makeAlignedOverlay('zone');
      const image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
      const draw = (ms: number, interim = false, revision = 2) => {
        const frame = {
          ...overlay,
          sequenceNumber: String(ms),
          capturedAt: new Date(Date.parse(overlay.capturedAt) + ms).toISOString(),
        };
        const person = overlay.zoneDetections[0]!;
        const x = ms === 0 ? 160 : 161;
        const obstacle = ms === 0 ? 128 : 400;
        return (
          <RawCameraMediaCanvas
            image={image}
            observationMode="zone"
            frame={{ ...frame, width: 640, height: 360 }}
            alignedOverlay={
              interim && intermediate === 'raw'
                ? null
                : {
                    ...frame,
                    ...(interim
                      ? { overlayStage: 'PRELIMINARY_OBJECT_PREVIEW' as const }
                      : intermediate === 'legacy'
                        ? {}
                        : { overlayStage: 'TRACKED_ANALYSIS' as const }),
                    zonePolygons: overlay.zonePolygons.map((p) => ({
                      ...p,
                      geometryVersion: revision,
                    })),
                    zoneDetections: [
                      {
                        ...person,
                        boundingBox: { x1: x / 640, x2: (x + 160) / 640, y1: 0.25, y2: 0.75 },
                      },
                      {
                        ...person,
                        trackId: 8,
                        boundingBox: {
                          x1: obstacle / 640,
                          x2: (obstacle + 100) / 640,
                          y1: 0.05,
                          y2: 0.25,
                        },
                      },
                    ],
                  }
            }
          />
        );
      };
      const { rerender } = render(draw(0));
      const labelY = () =>
        ctx.fillText.mock.calls.find(([text]) => String(text).includes('#7'))?.[2];
      const first = labelY();
      expect(first).toBeGreaterThan(200);
      ctx.fillText.mockClear();
      rerender(draw(100, true));
      expect(labelY()).toBeUndefined();
      ctx.strokeRect.mockClear();
      rerender(draw(300));
      expect(
        ctx.strokeRect.mock.calls.some(([left, , width]) => left === 161 && width === 160),
      ).toBe(true);
      expect(labelY()).toBeCloseTo(first);
      ctx.fillText.mockClear();
      rerender(draw(400, false, 3));
      expect(labelY()).toBeLessThan(200);
    },
  );

  it('stabilizes fresh tracked boxes at 300ms cadence across intervening raw frames', () => {
    const overlay = makeAlignedOverlay('ppe');
    const image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const draw = (ms: number, offset: number, shrink = 0, raw = false) => {
      const frame = {
        ...overlay,
        sequenceNumber: String(ms),
        capturedAt: new Date(Date.parse(overlay.capturedAt) + ms).toISOString(),
      };
      return (
        <RawCameraMediaCanvas
          image={image}
          observationMode="ppe"
          frame={{ ...frame, width: 640, height: 360 }}
          alignedOverlay={
            raw
              ? null
              : {
                  ...frame,
                  overlayStage: 'TRACKED_ANALYSIS',
                  detections: [
                    {
                      ...overlay.detections[0]!,
                      boundingBox: {
                        x1: (160 + offset) / 640,
                        x2: (320 + offset - shrink) / 640,
                        y1: 0.25,
                        y2: 0.75,
                      },
                    },
                  ],
                }
          }
        />
      );
    };
    const { rerender } = render(draw(0, 0));
    const edges = () => ctx.strokeRect.mock.calls.filter((call) => call[3] > 100).at(-1)!;
    ctx.strokeRect.mockClear();
    rerender(draw(270, 0, 0, true));
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    rerender(draw(300, 2));
    expect(edges()[0]).toBe(160);
    rerender(draw(600, 9, 12));
    expect(edges()[0]).toBe(169);
    expect(edges()[0] + edges()[2]).toBeGreaterThan(317);
    expect(edges()[0] + edges()[2]).toBeLessThanOrEqual(321);
    const firstPaint = edges();
    rerender(draw(600, 9, 12));
    expect(edges()).toEqual(firstPaint);
    rerender(draw(900, 16));
    expect(edges()[0]).toBe(176);
    expect(edges()[2]).toBe(160);
    rerender(draw(1200, 19, 12));
    expect(edges()[0]).toBeLessThan(179);
    expect(edges()[0]).toBeGreaterThanOrEqual(175);
    expect(edges()[0] + edges()[2]).toBe(327);
    rerender(draw(1800, 18));
    expect(edges()[0]).toBe(178);
  });
  it.each([false, true])(
    'damps a clipped seated box without trailing an exit (mirror %s)',
    (mirror) => {
      const overlay = makeAlignedOverlay('ppe');
      const image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
      const draw = (seq: number, extent: number, bottom: number, top = 90, trackId = 7) => {
        const frame = {
          ...overlay,
          sequenceNumber: String(seq),
          capturedAt: new Date(Date.parse(overlay.capturedAt) + seq * 350).toISOString(),
        };
        return (
          <RawCameraMediaCanvas
            image={image}
            observationMode="ppe"
            frame={{ ...frame, width: 640, height: 360 }}
            alignedOverlay={{
              ...frame,
              overlayStage: 'TRACKED_ANALYSIS',
              detections: [
                {
                  ...overlay.detections[0]!,
                  trackId,
                  boundingBox: {
                    x1: mirror ? 1 - extent / 640 : 0,
                    x2: mirror ? 1 : extent / 640,
                    y1: top / 360,
                    y2: bottom / 360,
                  },
                },
              ],
            }}
          />
        );
      };
      const { rerender } = render(draw(0, 115, 205));
      const rect = () => ctx.strokeRect.mock.calls.filter((c) => c[3] > 50).at(-1)!;
      rerender(draw(1, 123, 215));
      expect(rect()[2]).toBeLessThan(123);
      expect(rect()[2]).toBeGreaterThanOrEqual(117);
      expect(rect()[3]).toBeLessThan(125);
      rerender(draw(2, 121, 212, 75));
      expect(rect()[1]).toBeCloseTo(75);
      expect(rect()[3]).toBeCloseTo(137);
      rerender(draw(3, 114, 207, 75, 8));
      expect(rect()[2]).toBeCloseTo(114);
      rerender(draw(4, 50, 202, 75, 8));
      expect(rect()[2]).toBeCloseTo(50);
    },
  );
  it('steadies tiny person-box jitter without trailing movement or carrying a lost track', () => {
    const overlay = makeAlignedOverlay('ppe');
    const person = overlay.detections[0]!;
    const image = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const draw = (
      seq: number,
      offset: number,
      trackId = 7,
      sessionId = SESSION_A,
      vertical = 0,
      stretch = 0,
    ) => {
      const frame = {
        ...overlay,
        sessionId,
        sequenceNumber: String(seq),
        capturedAt: new Date(Date.parse(overlay.capturedAt) + seq * 80).toISOString(),
      };
      return (
        <RawCameraMediaCanvas
          image={image}
          frame={{ ...frame, width: 640, height: 360 }}
          observationMode="ppe"
          alignedOverlay={{
            ...frame,
            overlayStage: 'TRACKED_ANALYSIS',
            detections: trackId
              ? [
                  {
                    ...person,
                    trackId,
                    boundingBox: {
                      y1: (90 + vertical) / 360,
                      y2: (270 + vertical) / 360,
                      x1: (160 + offset) / 640,
                      x2: (320 + offset + stretch) / 640,
                    },
                  },
                ]
              : [],
          }}
        />
      );
    };
    const { rerender } = render(draw(1, 0));
    const left = () => ctx.strokeRect.mock.calls.filter((call) => call[3] > 100).at(-1)?.[0];
    expect(left()).toBe(160);
    const preview = (seq: number, sessionId = SESSION_A) => {
      const frame = {
        ...overlay,
        sessionId,
        width: 640,
        height: 360,
        sequenceNumber: String(seq),
        capturedAt: new Date(Date.parse(overlay.capturedAt) + seq * 80).toISOString(),
      };
      return (
        <RawCameraMediaCanvas
          image={image}
          frame={frame}
          observationMode="ppe"
          alignedOverlay={{
            ...frame,
            width: overlay.width,
            height: overlay.height,
            overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
            detections: [],
          }}
        />
      );
    };
    ctx.strokeRect.mockClear();
    rerender(preview(2));
    expect(left()).toBeUndefined();
    rerender(draw(3, 2));
    expect(left()).toBe(160);
    rerender(preview(4, 'foreign'));
    rerender(draw(5, 2));
    expect(left()).toBe(162);
    rerender(preview(9));
    rerender(preview(11));
    rerender(draw(12, 0));
    expect(left()).toBe(160);
    rerender(draw(1, 0));
    const rawOnly = (seq: number, sessionId = SESSION_A) => (
      <RawCameraMediaCanvas
        image={image}
        observationMode="ppe"
        frame={{
          ...overlay,
          sessionId,
          width: 640,
          height: 360,
          sequenceNumber: String(seq),
          capturedAt: new Date(Date.parse(overlay.capturedAt) + seq * 80).toISOString(),
        }}
      />
    );
    ctx.strokeRect.mockClear();
    rerender(rawOnly(2));
    expect(left()).toBeUndefined();
    rerender(draw(3, 2));
    expect(left()).toBe(160);
    rerender(rawOnly(4, 'foreign'));
    rerender(draw(5, 2));
    expect(left()).toBe(162);
    rerender(draw(1, 0));
    expect(left()).toBe(160);
    rerender(draw(2, 2));
    expect(left()).toBe(160);
    rerender(draw(3, 3));
    expect(left()).toBe(163);
    rerender(draw(4, 20));
    expect(left()).toBe(180);
    rerender(draw(5, 21, 8));
    expect(left()).toBe(181);
    ctx.strokeRect.mockClear();
    rerender(draw(6, 0, 0));
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    rerender(draw(7, 23, 8));
    expect(left()).toBe(183);
    rerender(draw(8, 22, 8, 'other'));
    expect(left()).toBe(182);
    rerender(draw(19, 24, 8, 'other'));
    expect(left()).toBe(184);
    // Linear motion in one axis must not reintroduce detector wobble in the other.
    for (let step = 1; step <= 10; step++) {
      rerender(draw(19 + step, 24 + 8 * step, 8, 'other', step % 2 ? 2 : -2));
      const edges = ctx.strokeRect.mock.calls.filter((call) => call[3] > 100).at(-1);
      expect(edges?.[0]).toBe(184 + 8 * step);
      expect(edges?.[1]).toBe(90);
    }
    rerender(draw(30, 105, 8, 'other', 12));
    expect(left()).toBe(264);
    expect(ctx.strokeRect.mock.calls.filter((call) => call[3] > 100).at(-1)?.[1]).toBe(102);
    // Reaching sideways changes only one edge of the person box.
    rerender(draw(31, 106, 8, 'other', 12, 24));
    const stretched = ctx.strokeRect.mock.calls.filter((call) => call[3] > 100).at(-1)!;
    expect(stretched[0]).toBe(264);
    expect(stretched[0] + stretched[2]).toBe(450);
  });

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
    const gear = {
      ...tracked,
      modelObjects: {
        ...tracked.modelObjects!,
        detections: [
          glove,
          { ...glove, classId: 13, className: 'fullbody-Harness' as const },
          { ...glove, classId: 14, className: 'Lanyard-Hook' as const },
        ],
      },
    };
    ctx.strokeRect.mockClear();
    rerender(draw({ ...gear, syncPrecision: 'APPROXIMATE', timeDeltaMs: 150 }, true));
    expect(ctx.strokeRect.mock.calls.some(([x]) => x === 198)).toBe(false);
    expect(ctx.drawImage).toHaveBeenCalled();
    rerender(draw(tracked));
    expect(ctx.strokeRect.mock.calls.some(([x]) => x === 198)).toBe(true);
    expect(ctx.strokeRect.mock.calls.some(([x]) => x === 512)).toBe(false);
    for (const invalid of [
      { ...gear, sequenceNumber: '43' },
      { ...tracked, detections: [person, { ...person, trackId: 22 }] },
      {
        ...tracked,
        modelObjects: {
          ...tracked.modelObjects!,
          detections: [{ ...glove, classId: 7, className: 'Boots' as const }],
        },
        detections: [{ ...person, ppeStatus: { ...person.ppeStatus, BOOTS: 'MISSING' as const } }],
      },
    ]) {
      ctx.strokeRect.mockClear();
      rerender(draw(invalid, true));
      expect(ctx.strokeRect.mock.calls.some(([x]) => x === 198)).toBe(false);
    }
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
      draw(
        {
          ...bare,
          modelObjects: {
            ...bare.modelObjects!,
            detections: [...bare.modelObjects!.detections, glove],
          },
        },
        true,
      ),
    );
    expect(ctx.fillText.mock.calls.map(([label]) => label)).not.toContain('Gloves 81%');
    expect(ctx.fillText.mock.calls.map(([label]) => label)).toContain('Bare hand 81%');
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

  it.each([250, 251, -50, -51])('rechecks approximate lag %i against painted pixels', (lag) => {
    const overlay = makeAlignedOverlay('ppe', 'APPROXIMATE');
    const frame = {
      ...overlay,
      width: 640,
      height: 360,
      sequenceNumber: lag < 0 ? '41' : '43',
      capturedAt: new Date(Date.parse(overlay.capturedAt) + lag).toISOString(),
    };
    render(
      <RawCameraMediaCanvas
        image={{ naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement}
        frame={frame}
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={overlay}
      />,
    );
    expect(ctx.drawImage).toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalled();
    if (lag > 250 || lag < -50) {
      expect(ctx.strokeRect).not.toHaveBeenCalled();
      expect(ctx.fillText).not.toHaveBeenCalled();
    } else {
      expect(ctx.strokeRect).toHaveBeenCalled();
    }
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

  it('omits Zone anchor-marker help on empty Zone frames so aligned/unaligned cycles do not churn the legend, and shows it once a person anchor is painted', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const exactRawFrame = {
      cameraExternalId: 'cam-north-01',
      sessionId: SESSION_A,
      sequenceNumber: '42',
      capturedAt: '2026-11-26T10:00:00.000Z',
      width: 640,
      height: 360,
    };
    const emptyZoneOverlay = {
      ...makeAlignedOverlay('zone', 'EXACT'),
      detections: [],
      zoneDetections: [],
    };

    const { rerender } = render(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={exactRawFrame}
        observationMode="zone"
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={emptyZoneOverlay}
        overlayStatus="ALIGNED_EXACT"
      />,
    );

    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(screen.queryByText(/Bottom-center marker/)).toBeNull();

    // Unaligned raw gap keeps the exact same legend without mounting/unmounting anchor help
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={{
          ...exactRawFrame,
          sequenceNumber: '46',
          capturedAt: '2026-11-26T10:00:00.150Z',
        }}
        observationMode="zone"
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={null}
        overlayStatus="STALE_TIME_ALIGNMENT"
      />,
    );
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
    expect(screen.queryByText(/Bottom-center marker/)).toBeNull();

    // Fail-closed guard: mismatched EXACT sequence/timestamp refuses to paint anchor or show anchor help
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={{
          ...exactRawFrame,
          sequenceNumber: '46',
          capturedAt: '2026-11-26T10:00:00.150Z',
        }}
        observationMode="zone"
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={makeAlignedOverlay('zone', 'EXACT')}
        overlayStatus="ALIGNED_EXACT"
      />,
    );
    expect(screen.queryByText(/Bottom-center marker/)).toBeNull();

    // Once a matching tracked person detection is present, anchor-marker help renders alongside the painted dot
    rerender(
      <RawCameraMediaCanvas
        image={rawImage}
        frame={exactRawFrame}
        observationMode="zone"
        staticGeometry={makeStaticGeometry()}
        alignedOverlay={makeAlignedOverlay('zone', 'EXACT')}
        overlayStatus="ALIGNED_EXACT"
      />,
    );
    expect(screen.getByText(/Bottom-center marker/)).toBeTruthy();
  });
});
