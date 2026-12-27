import type {
  CameraPreviewFrame,
  CameraPreviewModelObjects,
  CameraPreviewZoneAnchor,
} from '@smartsite/contracts/camera-preview';
import {
  badgeKey,
  computeOverlayLabels,
  doRectanglesIntersect,
  type BadgeOffset,
  type PlacedBadge,
  type OverlayDetection,
  type OverlayLabelLocale,
  type PlacedDetectionOverlay,
} from './overlayLayoutUtils';
import {
  filterModelObjectDetections,
  formatModelObjectLabel,
  isSupplementalPositiveFilter,
  NEGATIVE_PPE_OBJECT_CLASSES,
  POSITIVE_PPE_OBJECT_CLASSES,
} from './scopedRealtimePreview';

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

export const EDGE_HISTORY_MS = 500;

// Store only offsets relative to the current person. No pixels, PPE state
// or missing tracks survive into a later observation.
export function labelOffsets<T extends OverlayDetection>(
  mode: 'ppe' | 'zone',
  overlays: readonly PlacedDetectionOverlay<T>[],
) {
  const offsets = new Map<number | string, BadgeOffset>();
  for (const { detection, badge, boxPx } of overlays) {
    const trackId = badgeKey(mode, detection);
    if (trackId == null || !badge) continue;
    const anchor = badge.warningAnchor ?? badge.rect;
    offsets.set(trackId, {
      x: anchor.left - boxPx.left,
      y: badge.rect.top - boxPx.top,
      width: anchor.width,
      slot: badge.slot,
    });
  }
  return offsets;
}

export function paintDetectionOverlays<T extends OverlayDetection>(
  context: CanvasRenderingContext2D,
  detections: readonly T[],
  mode: 'ppe' | 'zone',
  options: {
    previousOffsets?: ReadonlyMap<number | string, BadgeOffset>;
    compactTrack?: boolean;
    liveSuggestions?: ReadonlyMap<number, string>;
    canvasWidth: number;
    canvasHeight: number;
    locale: OverlayLabelLocale;
  },
): PlacedDetectionOverlay<T>[] {
  // CRITICAL: Set context.font to actual rendering font BEFORE measureText
  context.font = OVERLAY_RENDER_FONT;
  context.textBaseline = 'middle';

  // Match the four-person compact punctuation threshold in overlayLayoutUtils.
  // Preserve font size, text and clearance from other people as labels grow.
  const crowdedPpe = detections.length > 1 && mode === 'ppe' && !options.compactTrack;
  const paddingX = crowdedPpe ? (detections.length >= 4 ? 3 : 4) : 6;
  const overlays = computeOverlayLabels([...detections], mode, {
    canvasWidth: options.canvasWidth,
    canvasHeight: options.canvasHeight,
    measureTextWidth: (text) => context.measureText(text).width,
    badgeHeight: 18,
    paddingX,
    margin: 4,
    previousOffsets: options.previousOffsets,
    compactTrack: options.compactTrack,
    liveSuggestions: options.liveSuggestions,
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

    if (item.badge.leader) {
      const { x, top, bottom } = item.badge.leader;
      context.fillStyle = style.boxStroke;
      context.fillRect(Math.round(x), top, 1, bottom - top);
    }
    context.fillStyle = style.badgeBg;
    context.fillRect(rect.left, rect.top, rect.width, rect.height);

    context.strokeStyle = style.badgeBorder;
    context.lineWidth = 1;
    context.strokeRect(rect.left, rect.top, rect.width, rect.height);

    context.fillStyle = style.badgeText;
    context.font = OVERLAY_RENDER_FONT;
    context.fillText(text, rect.left + paddingX, Math.round(rect.top + rect.height / 2));
  }

  return overlays;
}

export function occupiedTrackLabels(
  overlays: readonly PlacedDetectionOverlay<OverlayDetection>[],
): PlacedBadge['rect'][] {
  return overlays.flatMap(({ badge }) => {
    if (!badge) return [];
    const line = badge.leader;
    return line
      ? [badge.rect, { left: line.x - 2, top: line.top, width: 4, height: line.bottom - line.top }]
      : [badge.rect];
  });
}

const MODEL_OBJECT_TAG_FONT = 'bold 9px sans-serif';

export interface PaintModelObjectOverlaysOptions {
  /** Shared by all passes on this frame only. */
  occupiedLabels?: PlacedBadge['rect'][];
  confirmedMissing?: boolean;
  canvasWidth: number;
  canvasHeight: number;
  locale: OverlayLabelLocale;
  filterClasses?: readonly string[];
  /**
   * When true, strictly paints only supplemental positive PPE IDs (5, 7, 9, 11, 13, 14)
   * with plain VI/EN object labels and neutral object-only styling.
   * Defaults to `isSupplementalPositiveFilter(filterClasses)`.
   */
  supplementalPositiveOnly?: boolean;
}

export function paintModelObjectOverlays(
  context: CanvasRenderingContext2D,
  modelObjects: CameraPreviewModelObjects | null | undefined,
  options: PaintModelObjectOverlaysOptions,
): void {
  const supplementalOnly =
    options.supplementalPositiveOnly ?? isSupplementalPositiveFilter(options.filterClasses);
  const filtered = filterModelObjectDetections(modelObjects, {
    filterClasses: options.filterClasses,
    supplementalPositiveOnly: supplementalOnly,
  });
  if (filtered.length === 0) return;

  context.save?.();
  try {
    context.font = MODEL_OBJECT_TAG_FONT;
    context.textBaseline = 'middle';

    const tags = options.occupiedLabels ?? [];
    for (const obj of filtered) {
      const isPositivePpe =
        supplementalOnly ||
        (POSITIVE_PPE_OBJECT_CLASSES as readonly string[]).includes(obj.className);
      const isNegativePpe =
        !supplementalOnly &&
        (NEGATIVE_PPE_OBJECT_CLASSES as readonly string[]).includes(obj.className);

      const { x1, y1, x2, y2 } = obj.boundingBox;
      const left = Math.round(x1 * options.canvasWidth);
      const top = Math.round(y1 * options.canvasHeight);
      const width = Math.round((x2 - x1) * options.canvasWidth);
      const height = Math.round((y2 - y1) * options.canvasHeight);

      context.lineWidth = 1.5;
      if (isPositivePpe) {
        context.strokeStyle = '#0284c7'; // Sky-600 (neutral object-only highlight)
      } else if (isNegativePpe) {
        context.strokeStyle = '#dc2626'; // Red-600
      } else {
        context.strokeStyle = '#9333ea'; // Purple-600 (Person)
      }
      context.strokeRect(left, top, width, height);

      const label = formatModelObjectLabel(
        obj,
        options.locale,
        supplementalOnly,
        options.confirmedMissing,
      );
      const tagText = `${label} ${Math.round(obj.confidence * 100)}%`;
      context.font = MODEL_OBJECT_TAG_FONT;
      const textWidth = context.measureText(tagText).width;
      const tagWidth = Math.ceil(textWidth + 6);
      if (tagWidth > options.canvasWidth) continue;
      const tagHeight = 14;
      const preferredLeft =
        left + tagWidth <= options.canvasWidth
          ? Math.max(0, left)
          : Math.max(0, options.canvasWidth - tagWidth);
      // Try nearby rows on both sides of the object without moving its evidence box.
      const above = top - tagHeight - 2;
      const below = top + height + 2;
      const step = tagHeight + 2;
      const rows =
        options.confirmedMissing && obj.className === 'NO-Hardhat'
          ? [below, above, below + step, above - step]
          : [above, below, above - step, below + step, above - 2 * step, below + 2 * step];
      const candidates = rows.flatMap((y) =>
        [preferredLeft, left + width - tagWidth].map((x) => ({ x, y })),
      );
      for (const y of [top, top + height - tagHeight, top + (height - tagHeight) / 2]) {
        candidates.push({ x: left + width + 2, y }, { x: left - tagWidth - 2, y });
      }
      const slot = candidates.find(
        ({ x, y }) =>
          x >= 0 &&
          x + tagWidth <= options.canvasWidth &&
          y >= 0 &&
          y + tagHeight <= options.canvasHeight &&
          !tags.some((r) =>
            doRectanglesIntersect(r, {
              left: x - 1,
              top: y - 2,
              width: tagWidth + 2,
              height: tagHeight + 4,
            }),
          ),
      );
      if (!slot) continue;
      const { x: tagLeft, y: tagTop } = slot;
      tags.push({ left: tagLeft, top: tagTop, width: tagWidth, height: tagHeight });

      context.fillStyle = isPositivePpe
        ? 'rgba(2, 132, 199, 0.85)'
        : isNegativePpe
          ? 'rgba(220, 38, 38, 0.85)'
          : 'rgba(147, 51, 234, 0.85)';
      context.fillRect(tagLeft, tagTop, tagWidth, tagHeight);

      context.fillStyle = '#ffffff';
      context.fillText(tagText, tagLeft + 3, Math.round(tagTop + tagHeight / 2));
    }
  } finally {
    context.restore?.();
  }
}
