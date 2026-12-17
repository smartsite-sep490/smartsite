import type { CameraPreviewModelObjects } from '@smartsite/contracts/camera-preview';
import { expect, it, vi } from 'vitest';
import { paintModelObjectOverlays } from './canvasOverlayPainter';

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
