import type {
  CameraPreviewFrame,
  CameraPreviewZoneAnchor,
} from '@smartsite/contracts/camera-preview';
import {
  computeOverlayLabels,
  type OverlayDetection,
  type OverlayLabelLocale,
  type PlacedDetectionOverlay,
} from './overlayLayoutUtils';

export const OVERLAY_RENDER_FONT = 'bold 11px sans-serif';

export function paintZonePolygons(
  context: CanvasRenderingContext2D,
  zonePolygons: CameraPreviewFrame['zonePolygons'],
  canvasWidth: number,
  canvasHeight: number,
  strokeStyle: string,
): void {
  for (const region of zonePolygons) {
    context.beginPath();
    region.coordinates.forEach(([x, y], index) => {
      const px = Math.round(x * canvasWidth);
      const py = Math.round(y * canvasHeight);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.closePath();
    context.strokeStyle = strokeStyle;
    context.lineWidth = 3;
    context.stroke();
  }
}

export function paintZoneAnchors(
  context: CanvasRenderingContext2D,
  persons: readonly Pick<OverlayDetection, 'boundingBox'>[],
  zoneAnchor: CameraPreviewZoneAnchor,
  canvasWidth: number,
  canvasHeight: number,
): void {
  context.fillStyle = '#38bdf8';
  for (const person of persons) {
    const box = person.boundingBox;
    if (!box) continue;
    const x = Math.round(((box.x1 + box.x2) / 2) * canvasWidth);
    const y = Math.round(
      (zoneAnchor === 'BOX_CENTER' ? (box.y1 + box.y2) / 2 : box.y2) * canvasHeight,
    );
    context.fillRect(x - 3, y - 3, 6, 6);
  }
}

export function paintDetectionOverlays<T extends OverlayDetection>(
  context: CanvasRenderingContext2D,
  detections: readonly T[],
  mode: 'ppe' | 'zone',
  options: {
    canvasWidth: number;
    canvasHeight: number;
    locale: OverlayLabelLocale;
  },
): PlacedDetectionOverlay<T>[] {
  // CRITICAL: Set context.font to actual rendering font BEFORE measureText
  context.font = OVERLAY_RENDER_FONT;
  context.textBaseline = 'middle';

  const overlays = computeOverlayLabels([...detections], mode, {
    canvasWidth: options.canvasWidth,
    canvasHeight: options.canvasHeight,
    measureTextWidth: (text) => context.measureText(text).width,
    badgeHeight: 18,
    paddingX: 6,
    margin: 4,
    locale: options.locale,
  });

  // Draw all valid Person bounding boxes even when badges are omitted due to crowding
  for (const item of overlays) {
    const { boxPx, style } = item;
    context.lineWidth = style.lineWidth;
    context.strokeStyle = style.boxStroke;
    context.strokeRect(boxPx.left, boxPx.top, boxPx.width, boxPx.height);
  }

  // Draw compact collision-free badges
  for (const item of overlays) {
    if (!item.badge) continue;
    const { rect, text } = item.badge;
    const { style } = item;

    context.fillStyle = style.badgeBg;
    context.fillRect(rect.left, rect.top, rect.width, rect.height);

    context.strokeStyle = style.badgeBorder;
    context.lineWidth = 1;
    context.strokeRect(rect.left, rect.top, rect.width, rect.height);

    context.fillStyle = style.badgeText;
    context.font = OVERLAY_RENDER_FONT;
    context.fillText(text, rect.left + 6, Math.round(rect.top + rect.height / 2));
  }

  return overlays;
}
