import type { CameraPreviewModelObjects } from '@smartsite/contracts/camera-preview';
import { expect, it, vi } from 'vitest';
import { paintDetectionOverlays, paintModelObjectOverlays } from './canvasOverlayPainter';

it('reserves track and PPE labels across passes and omits text when no space remains', () => {
  const context = {
    measureText: () => ({ width: 30 }),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
  };
  const objects: CameraPreviewModelObjects = {
    modelFamily: 'yolo11s',
    experimental: true,
    scope: 'OBJECT_DETECTION_ONLY',
    artifactId: 'person-anchored-ppe',
    artifactSha256: 'b'.repeat(64),
    detections: [
      {
        classId: 5,
        className: 'Gloves',
        confidence: 0.9,
        boundingBox: { x1: 0.1, x2: 0.4, y1: 0.4, y2: 0.6, coordinateSpace: 'NORMALIZED_0_1' },
      },
    ],
  };
  const options = {
    canvasWidth: 100,
    canvasHeight: 50,
    locale: 'vi' as const,
    occupiedLabels: [{ left: 8, top: 0, width: 55, height: 18 }],
  };
  for (let i = 0; i < 2; i++)
    paintModelObjectOverlays(context as unknown as CanvasRenderingContext2D, objects, options);
  expect(context.strokeRect).toHaveBeenCalledTimes(2);
  expect(context.fillRect.mock.calls).toEqual([[10, 32, 36, 14]]);
});

it('keeps a full warning with equal text margins in a narrow crowded view', () => {
  const ctx = {
    measureText: (text: string) => ({ width: text.length * 8 }),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
  };
  const person = {
    trackId: 1,
    confidence: 0.92,
    active: true,
    label: 'Person',
    timecode: 'LIVE',
    eventId: 'EVENT-1',
    alertState: 'CONFIRMED',
    ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
    confirmedMissingItems: ['HARD_HAT'],
    boundingBox: { x1: 0.1, x2: 0.45, y1: 0.2, y2: 0.4 },
  } as const;
  const [first] = paintDetectionOverlays(
    ctx as unknown as CanvasRenderingContext2D,
    [person, { ...person, trackId: 2, boundingBox: { x1: 0.6, x2: 0.9, y1: 0.6, y2: 0.9 } }],
    'ppe',
    { canvasWidth: 120, canvasHeight: 400, locale: 'vi' },
  );
  expect(first?.badge?.text).toBe('#1 · Thiếu Mũ');
  const rect = first!.badge!.rect;
  const [text, left] = ctx.fillText.mock.calls[0]!;
  const inset = left - rect.left;
  expect(inset).toBeGreaterThanOrEqual(4);
  expect(inset * 2 + ctx.measureText(text).width).toBe(rect.width);
});

it('preserves full missing-item labels along crowded rows without changing track anchors', () => {
  const ctx = {
    measureText: (text: string) => ({ width: text.length > 3 ? 106 : 16 }),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
  };
  const people = [1, 2, 3, 4].map(
    (trackId) =>
      ({
        trackId,
        confidence: 0.92,
        active: true,
        label: 'Person',
        timecode: 'LIVE',
        eventId: String(trackId),
        alertState: 'CONFIRMED',
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        confirmedMissingItems: ['HARD_HAT'],
        boundingBox: { x1: 0.1, x2: 0.9, y1: trackId * 0.2, y2: trackId * 0.2 + 0.1 },
      }) as const,
  );
  const labels = paintDetectionOverlays(ctx as unknown as CanvasRenderingContext2D, people, 'ppe', {
    canvasWidth: 120,
    canvasHeight: 400,
    locale: 'vi',
    previousOffsets: new Map(people.map(({ trackId }) => [trackId, { x: -8, y: -22, width: 112 }])),
  });
  expect(labels).toHaveLength(4);
  for (const label of labels) {
    expect(label.badge?.text).toContain('Thiếu Mũ');
    expect(label.badge?.rect.left).toBe(4);
    expect(label.badge?.rect.top).toBeCloseTo(label.boxPx.top - 22);
  }
});
