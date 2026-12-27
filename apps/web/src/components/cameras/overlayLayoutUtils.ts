import { PPE_ITEMS, type PpeItem } from '@smartsite/contracts/ppe-items';
import type { VideoTestDetection } from './videoTestFixture';

export type PpeEvidenceStatus = VideoTestDetection['ppeStatus']['HARD_HAT'];

export type OverlayDetection = Omit<VideoTestDetection, 'confirmedMissingItems' | 'ppeStatus'> & {
  confirmedMissingItems?: readonly PpeItem[];
  ppeStatus: VideoTestDetection['ppeStatus'] & Partial<Record<PpeItem, PpeEvidenceStatus>>;
};

export interface BoundingBoxPixels {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface VisualStyle {
  boxStroke: string;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
  lineWidth: number;
}

export type LabelSlot =
  | 'top-left-outside'
  | 'top-left-inside'
  | 'top-right-outside'
  | 'top-right-inside'
  | 'bottom-right-outside'
  | 'bottom-left-outside'
  | 'left-outside'
  | 'right-outside'
  | 'bottom-left-inside';

export interface PlacedBadge {
  /** Geometry of the warning before an optional name widened it. */
  warningAnchor?: { left: number; width: number };
  text: string;
  isShort: boolean;
  rect: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  slot: LabelSlot;
  leader?: { x: number; top: number; bottom: number };
}

export interface PlacedDetectionOverlay<T extends OverlayDetection = VideoTestDetection> {
  trackId: number | null;
  detection: T;
  boxPx: BoundingBoxPixels;
  badge: PlacedBadge | null; // null when crowded or narrow frame prevents collision-free placement
  style: VisualStyle;
  accessibleSummary: string;
}

export type OverlayLabelLocale = 'en' | 'vi';

// A person can have independent observations for several overlapping regions.
export function badgeKey(mode: 'ppe' | 'zone', person: OverlayDetection): number | string | null {
  const id = person.trackId;
  if (id == null) return null;
  return mode === 'zone' && person.regionId ? id + ':' + person.regionId : id;
}

export type BadgeOffset = { slot?: LabelSlot; x: number; y: number; width: number };

export interface LabelPlacementOptions {
  previousOffsets?: ReadonlyMap<number | string, BadgeOffset>;
  compactTrack?: boolean;
  liveSuggestions?: ReadonlyMap<number, string>;
  canvasWidth: number;
  canvasHeight: number;
  measureTextWidth: (text: string) => number;
  badgeHeight?: number;
  paddingX?: number;
  margin?: number;
  locale?: OverlayLabelLocale;
}

export function formatItemName(item: PpeItem, locale: OverlayLabelLocale = 'vi'): string {
  if (locale === 'en') {
    switch (item) {
      case 'HARD_HAT':
        return 'Hard hat';
      case 'SAFETY_VEST':
        return 'Vest';
      case 'GLOVES':
        return 'Gloves';
      case 'BOOTS':
        return 'Boots';
      case 'GOGGLES':
        return 'Goggles';
    }
  }
  switch (item) {
    case 'HARD_HAT':
      return 'Mũ';
    case 'SAFETY_VEST':
      return 'Áo';
    case 'GLOVES':
      return 'Găng';
    case 'BOOTS':
      return 'Ủng';
    case 'GOGGLES':
      return 'Kính';
  }
}

/**
 * Formats a compact, neutral PPE label from current-frame ppeStatus evidence
 * and per-item confirmedMissingItems history without false full-safe claims.
 */
export function formatPpeCompactLabel(
  detection: OverlayDetection,
  locale: OverlayLabelLocale = 'vi',
): {
  full: string;
  short: string;
  accessibleSummary: string;
} {
  const isEn = locale === 'en';
  const itemLabel = (item: PpeItem) => formatItemName(item, locale);
  const andWord = isEn ? ' and ' : ' và ';

  const trackText =
    detection.trackId !== null && detection.trackId !== undefined
      ? `Track #${detection.trackId}`
      : 'Track #?';
  const shortText =
    detection.trackId !== null && detection.trackId !== undefined ? `#${detection.trackId}` : '#?';

  const confirmedList = detection.confirmedMissingItems ?? [];

  const currentMissingItems: PpeItem[] = [];
  const currentPresentItems: PpeItem[] = [];
  const currentUnknownItems: PpeItem[] = [];

  for (const item of PPE_ITEMS) {
    const status = detection.ppeStatus?.[item];
    if (status === 'MISSING') currentMissingItems.push(item);
    else if (status === 'PRESENT') currentPresentItems.push(item);
    else if (status === 'UNKNOWN') currentUnknownItems.push(item);
  }

  const confirmedCurrentMissing = currentMissingItems.filter((item) =>
    confirmedList.includes(item),
  );
  const pendingCurrentMissing = currentMissingItems.filter((item) => !confirmedList.includes(item));

  const historicalConfirmedItems = confirmedList.filter(
    (item) => detection.ppeStatus?.[item] !== 'MISSING',
  );

  // 1. Current frame has missing item(s)
  if (currentMissingItems.length > 0) {
    let missingDesc: string;
    if (confirmedCurrentMissing.length > 0 && pendingCurrentMissing.length === 0) {
      missingDesc = isEn
        ? `Missing ${confirmedCurrentMissing.map(itemLabel).join(' & ')}`
        : `Thiếu ${confirmedCurrentMissing.map(itemLabel).join(' & ')}`;
    } else if (pendingCurrentMissing.length > 0 && confirmedCurrentMissing.length === 0) {
      missingDesc = isEn
        ? `Pending confirmation (${pendingCurrentMissing.map(itemLabel).join(' & ')})`
        : `Chờ xác nhận (${pendingCurrentMissing.map(itemLabel).join(' & ')})`;
    } else {
      missingDesc = isEn
        ? `Missing ${confirmedCurrentMissing.map(itemLabel).join(' & ')} · Pending ${pendingCurrentMissing.map(itemLabel).join(' & ')}`
        : `Thiếu ${confirmedCurrentMissing.map(itemLabel).join(' & ')} · Chờ ${pendingCurrentMissing.map(itemLabel).join(' & ')}`;
    }

    if (historicalConfirmedItems.length > 0) {
      const historyStr = isEn
        ? `Prior alert: ${historicalConfirmedItems.map(itemLabel).join(' & ')}`
        : `Cảnh báo cũ: ${historicalConfirmedItems.map(itemLabel).join(' & ')}`;
      const full = `${trackText} · ${missingDesc} · ${historyStr}`;
      return {
        full,
        short: shortText,
        accessibleSummary: isEn
          ? `${trackText}: Current frame technical evidence: ${missingDesc}; note ${historyStr}.`
          : `${trackText}: Bằng chứng kỹ thuật khung hình hiện tại: ${missingDesc}; lưu ý ${historyStr}.`,
      };
    }

    const full = `${trackText} · ${missingDesc}`;
    return {
      full,
      short: shortText,
      accessibleSummary: isEn
        ? `${trackText}: Current frame technical evidence: ${missingDesc}.`
        : `${trackText}: Bằng chứng kỹ thuật khung hình hiện tại: ${missingDesc}.`,
    };
  }

  // 2. Current frame has NO missing item, but has historical confirmed items
  if (historicalConfirmedItems.length > 0) {
    const historyNote = isEn
      ? 'Prior technical alert confirmed'
      : 'Có cảnh báo kỹ thuật đã xác nhận';
    if (currentPresentItems.length > 0 && currentUnknownItems.length === 0) {
      const presentLabel = isEn
        ? `${currentPresentItems.map(itemLabel).join(' & ')}: Present`
        : `${currentPresentItems.map(itemLabel).join(' & ')}: Có`;
      const full = `${trackText} · ${presentLabel} · ${historyNote}`;
      return {
        full,
        short: shortText,
        accessibleSummary: isEn
          ? `${trackText}: Observed ${currentPresentItems.map(itemLabel).join(andWord)} in frame; prior technical alert confirmed.`
          : `${trackText}: Ghi nhận có ${currentPresentItems.map(itemLabel).join(andWord)} trong khung hình; có cảnh báo kỹ thuật đã xác nhận trước đó.`,
      };
    }

    if (currentPresentItems.length > 0) {
      const presentName = isEn
        ? `${currentPresentItems.map(itemLabel).join(' & ')}: Present`
        : `${currentPresentItems.map(itemLabel).join(' & ')}: Có`;
      const full = `${trackText} · ${presentName} · ${historyNote}`;
      return {
        full,
        short: shortText,
        accessibleSummary: isEn
          ? `${trackText}: Observed ${presentName}; remaining PPE unclear; prior technical alert confirmed.`
          : `${trackText}: Ghi nhận ${presentName}; trang bị còn lại chưa rõ; có cảnh báo kỹ thuật đã xác nhận trước đó.`,
      };
    }

    const full = `${trackText} · ${isEn ? 'Unclear' : 'Chưa rõ'} · ${historyNote}`;
    return {
      full,
      short: shortText,
      accessibleSummary: isEn
        ? `${trackText}: Current frame technical evidence is unclear; prior technical alert confirmed.`
        : `${trackText}: Bằng chứng kỹ thuật khung hình hiện tại chưa rõ; có cảnh báo kỹ thuật đã xác nhận trước đó.`,
    };
  }

  // 3. Current frame observed all items PRESENT (alertState COMPLIANT alone is NOT proof)
  if (currentPresentItems.length > 0 && currentUnknownItems.length === 0) {
    const full = isEn
      ? `${trackText} · ${currentPresentItems.map(itemLabel).join(' & ')}: Present`
      : `${trackText} · ${currentPresentItems.map(itemLabel).join(' & ')}: Có`;
    return {
      full,
      short: shortText,
      accessibleSummary: isEn
        ? `${trackText}: Current frame technical evidence records ${currentPresentItems.map(itemLabel).join(andWord)} present.`
        : `${trackText}: Bằng chứng kỹ thuật ghi nhận có ${currentPresentItems.map(itemLabel).join(andWord)} trong khung hình này.`,
    };
  }

  // 4. Partial observations
  if (currentPresentItems.length > 0 && currentUnknownItems.length > 0) {
    if (
      currentPresentItems.length === 1 &&
      currentUnknownItems.length === 1 &&
      currentPresentItems[0] === 'HARD_HAT' &&
      currentUnknownItems[0] === 'SAFETY_VEST'
    ) {
      const full = isEn
        ? `${trackText} · Hard hat: Present · Vest: Unclear`
        : `${trackText} · Mũ: Có · Áo: Chưa rõ`;
      return {
        full,
        short: shortText,
        accessibleSummary: isEn
          ? `${trackText}: Observed Hard hat; Safety vest unclear in this frame.`
          : `${trackText}: Ghi nhận có Mũ bảo hộ; Áo phản quang chưa rõ trong khung hình này.`,
      };
    }
    if (
      currentPresentItems.length === 1 &&
      currentUnknownItems.length === 1 &&
      currentPresentItems[0] === 'SAFETY_VEST' &&
      currentUnknownItems[0] === 'HARD_HAT'
    ) {
      const full = isEn
        ? `${trackText} · Hard hat: Unclear · Vest: Present`
        : `${trackText} · Mũ: Chưa rõ · Áo: Có`;
      return {
        full,
        short: shortText,
        accessibleSummary: isEn
          ? `${trackText}: Observed Safety vest; Hard hat unclear in this frame.`
          : `${trackText}: Ghi nhận có Áo phản quang; Mũ bảo hộ chưa rõ trong khung hình này.`,
      };
    }
    const full = isEn
      ? `${trackText} · ${currentPresentItems.map(itemLabel).join(' & ')}: Present · ${currentUnknownItems.map(itemLabel).join(' & ')}: Unclear`
      : `${trackText} · ${currentPresentItems.map(itemLabel).join(' & ')}: Có · ${currentUnknownItems.map(itemLabel).join(' & ')}: Chưa rõ`;
    return {
      full,
      short: shortText,
      accessibleSummary: isEn
        ? `${trackText}: Observed ${currentPresentItems.map(itemLabel).join(andWord)}; ${currentUnknownItems.map(itemLabel).join(andWord)} unclear in this frame.`
        : `${trackText}: Ghi nhận có ${currentPresentItems.map(itemLabel).join(andWord)}; ${currentUnknownItems.map(itemLabel).join(andWord)} chưa rõ trong khung hình này.`,
    };
  }

  // 5. Default Unknown
  const full = `${trackText} · ${isEn ? 'Unclear' : 'Chưa rõ'}`;
  return {
    full,
    short: shortText,
    accessibleSummary: isEn
      ? `${trackText}: Insufficient technical evidence to determine PPE in this frame.`
      : `${trackText}: Chưa đủ bằng chứng kỹ thuật để xác định trang bị bảo hộ trong khung hình này.`,
  };
}

/**
 * Determines neutral palette colors and stroke widths without bright-green full-safe assertions.
 */
export function resolveDetectionVisualStyle(
  detection: OverlayDetection,
  mode: 'ppe' | 'zone',
): VisualStyle {
  if (mode === 'zone') {
    if (detection.active) {
      return {
        boxStroke: '#DF2225',
        badgeBg: '#1C1917',
        badgeBorder: '#DF2225',
        badgeText: '#FFFFFF',
        lineWidth: 2,
      };
    }
    return {
      boxStroke: '#78716C',
      badgeBg: '#1C1917',
      badgeBorder: '#44403C',
      badgeText: '#A8A29E',
      lineWidth: 2,
    };
  }

  const confirmedList = detection.confirmedMissingItems ?? [];

  const currentMissingItems: PpeItem[] = [];
  for (const item of PPE_ITEMS) {
    if (detection.ppeStatus?.[item] === 'MISSING') currentMissingItems.push(item);
  }

  const hasConfirmedCurrent = currentMissingItems.some((item) => confirmedList.includes(item));
  const hasPendingCurrent = currentMissingItems.some((item) => !confirmedList.includes(item));
  const hasConfirmedHistory = confirmedList.length > 0;

  if (hasConfirmedCurrent) {
    return {
      boxStroke: '#EA580C',
      badgeBg: '#1C1917',
      badgeBorder: '#EA580C',
      badgeText: '#F5F5F4',
      lineWidth: 2,
    };
  }

  if (hasPendingCurrent) {
    return {
      boxStroke: '#D97706',
      badgeBg: '#1C1917',
      badgeBorder: '#D97706',
      badgeText: '#FDE68A',
      lineWidth: 2,
    };
  }

  if (hasConfirmedHistory) {
    return {
      boxStroke: '#EA580C',
      badgeBg: '#1C1917',
      badgeBorder: '#EA580C',
      badgeText: '#F5F5F4',
      lineWidth: 2,
    };
  }

  return {
    boxStroke: '#78716C',
    badgeBg: '#1C1917',
    badgeBorder: '#44403C',
    badgeText: '#E7E5E4',
    lineWidth: 2,
  };
}

export function doRectanglesIntersect(
  r1: { left: number; top: number; width: number; height: number },
  r2: { left: number; top: number; width: number; height: number },
): boolean {
  return !(
    r1.left + r1.width <= r2.left ||
    r1.left >= r2.left + r2.width ||
    r1.top + r1.height <= r2.top ||
    r1.top >= r2.top + r2.height
  );
}

// Sweep the edge in order. Only the closest free point in each interval
// can win. Return one candidate regardless of the number of neighbours.
function nearestClearStart(
  blockers: PlacedBadge['rect'][],
  horizontal: boolean,
  span: number,
  anchor: number,
  low: number,
  high: number,
) {
  const from = (obstacle: PlacedBadge['rect']) => (horizontal ? obstacle.left : obstacle.top);
  let next = low;
  let best: number | undefined;
  const consider = (until: number) => {
    if (next > until) return;
    const point = clamp(anchor, next, until);
    if (best === undefined || Math.abs(point - anchor) < Math.abs(best - anchor)) best = point;
  };
  for (const obstacle of blockers.sort((a, b) => from(a) - from(b))) {
    consider(Math.min(high, from(obstacle) - span - 2));
    next = Math.max(next, from(obstacle) + (horizontal ? obstacle.width : obstacle.height) + 2);
    if (next > high) break;
  }
  consider(high);
  return best;
}

function clamp(value: number, min: number, max: number): number {
  if (min > max) return min;
  return Math.max(min, Math.min(value, max));
}

/**
 * Computes deterministic, collision-avoiding label placements on exact-frame coordinates.
 */
export function computeOverlayLabels<T extends OverlayDetection = VideoTestDetection>(
  detections: T[],
  mode: 'ppe' | 'zone',
  options: LabelPlacementOptions,
): PlacedDetectionOverlay<T>[] {
  const layout = placeLabels(detections, mode, options);
  const prior = options.previousOffsets;
  if (!prior?.size || layout.length < 2) return layout;
  // Try alternate allocations when an earlier track displaces a badge.
  // Recompute against current obstacles without carrying any old rectangles.
  const movement = ({ detection, badge, boxPx }: PlacedDetectionOverlay<T>) => {
    const trackId = badgeKey(mode, detection);
    const old = trackId == null ? undefined : prior.get(trackId);
    return old && badge
      ? Math.hypot(
          (badge.warningAnchor ?? badge.rect).left - boxPx.left - old.x,
          badge.rect.top - boxPx.top - old.y,
        )
      : 0;
  };
  const limit = options.badgeHeight ?? 18;
  const leads = layout
    .filter((item) => item.trackId != null)
    .map((item) => ({ detection: item.detection, distance: movement(item) }))
    .filter(({ distance }) => distance > limit)
    .sort((a, b) => b.distance - a.distance || a.detection.trackId! - b.detection.trackId!);
  // Also try the second anchor in a crowded frame when two badges would
  // travel over three rows. Preserve the recovery order for shortened
  // warnings and keep the same two-attempt budget.
  const attempts =
    leads.length > 1 &&
    (layout.every((item) => item.badge) ||
      (mode === 'ppe' &&
        !options.compactTrack &&
        leads[1]!.distance > 3 * limit &&
        layout.every((item) => item.detection.alertState !== 'CONFIRMED' || !item.badge?.isShort)))
      ? 2
      : 1;
  for (const { detection } of leads.slice(0, attempts)) {
    const alternate = placeLabels(detections, mode, options, detection);
    if (improves(alternate)) return alternate;
  }
  return layout;

  function improves(alternate: PlacedDetectionOverlay<T>[]) {
    let saved = 0;
    let minimumSaving = limit / 2;
    for (const [i, item] of layout.entries()) {
      const next = alternate[i]!;
      // A shorter neutral ID is acceptable only without current or historical PPE evidence.
      if (
        item.badge &&
        (!next.badge ||
          (!item.badge.isShort &&
            next.badge.isShort &&
            (mode !== 'ppe' || !isUncertain(item.detection))))
      )
        return false;
      const before = movement(item);
      const after = movement(next);
      // Allow the same local movement as the leader search, only if the
      // combined travel drops by more than a full row.
      if (after > Math.max(1.5 * limit, before)) return false;
      if (after > Math.max(limit, before)) minimumSaving = limit;
      saved += before - after;
    }
    return saved > minimumSaving;
  }
}

function isUncertain(det: OverlayDetection): boolean {
  return (
    det.alertState === 'UNKNOWN' &&
    !det.confirmedMissingItems?.length &&
    Object.values(det.ppeStatus ?? {}).every((state) => state === 'UNKNOWN')
  );
}

function hasOnlyPresentItems(det: OverlayDetection): boolean {
  const states = Object.values(det.ppeStatus ?? {});
  return (
    det.alertState === 'COMPLIANT' &&
    !det.confirmedMissingItems?.length &&
    states.length > 0 &&
    states.every((state) => state === 'PRESENT')
  );
}

// Keep the spoken label intact. In dense views compact only the prefix and
// the list of items. Never remove separators between different decisions.
function crowdText(det: OverlayDetection, full: string, locale: OverlayLabelLocale) {
  const label = full.replace(' · ', ' ').replaceAll(' & ', ', ');
  if (det.alertState !== 'PENDING_CONFIRMATION' || det.confirmedMissingItems?.length) return label;
  return locale === 'en'
    ? label.replace('Pending confirmation (', 'Pending (')
    : label.replace('Chờ xác nhận (', 'Chờ (');
}

function placeLabels<T extends OverlayDetection>(
  detections: T[],
  mode: 'ppe' | 'zone',
  options: LabelPlacementOptions,
  priority?: T,
  order: 'warnings-first' | 'track-id' = 'warnings-first',
): PlacedDetectionOverlay<T>[] {
  const {
    canvasWidth,
    canvasHeight,
    measureTextWidth,
    badgeHeight = 18,
    paddingX = 6,
    margin = 4,
    locale = 'vi',
  } = options;
  const isEn = locale === 'en';

  const validDetections = detections.filter(
    (d) =>
      d.boundingBox &&
      Number.isFinite(d.boundingBox.x1) &&
      Number.isFinite(d.boundingBox.y1) &&
      Number.isFinite(d.boundingBox.x2) &&
      Number.isFinite(d.boundingBox.y2) &&
      d.boundingBox.x1 < d.boundingBox.x2 &&
      d.boundingBox.y1 < d.boundingBox.y2,
  );

  // Allocate slots by stable track priority, then restore the caller's drawing order.
  const people = validDetections.map((det, index) => {
    const box = det.boundingBox!;
    const boxPx: BoundingBoxPixels = {
      left: box.x1 * canvasWidth,
      top: box.y1 * canvasHeight,
      right: box.x2 * canvasWidth,
      bottom: box.y2 * canvasHeight,
      width: (box.x2 - box.x1) * canvasWidth,
      height: (box.y2 - box.y1) * canvasHeight,
    };
    return { det, index, boxPx, key: badgeKey(mode, det) };
  });
  people.sort(
    (a, b) =>
      (priority == null ? 0 : Number(b.det === priority) - Number(a.det === priority)) ||
      (order === 'warnings-first' && mode === 'ppe' && !options.compactTrack
        ? Number(b.det.alertState === 'CONFIRMED') - Number(a.det.alertState === 'CONFIRMED')
        : 0) ||
      Number(b.key != null && options.previousOffsets?.has(b.key) === true) -
        Number(a.key != null && options.previousOffsets?.has(a.key) === true) ||
      (a.det.trackId ?? Infinity) - (b.det.trackId ?? Infinity) ||
      (mode === 'zone' ? (a.det.regionId ?? '').localeCompare(b.det.regionId ?? '') : 0),
  );

  const occupiedRects: Array<{ left: number; top: number; width: number; height: number }> = [];
  const results: PlacedDetectionOverlay<T>[] = [];

  interface CandidateSlot {
    slot: LabelSlot;
    rect: { left: number; top: number; width: number; height: number };
    valid: boolean;
  }

  const namedTracks = new Set<number>();
  for (const { det, index, boxPx, key } of people) {
    const style = resolveDetectionVisualStyle(det, mode);

    let fullText: string;
    let shortText: string;
    let accessibleSummary: string;

    if (mode === 'zone') {
      const regionSuffix = det.regionId
        ? isEn
          ? ` · Region: ${det.regionId}`
          : ` · Khu vực: ${det.regionId}`
        : '';
      fullText = `${det.label} · #${det.trackId ?? '?'}`;
      shortText = `MF05 #${det.trackId ?? '?'}`;
      accessibleSummary = `Track #${det.trackId ?? '?'}${regionSuffix}: ${det.label}.`;
    } else {
      const ppeLabel = formatPpeCompactLabel(det, locale);
      const fixed = options.compactTrack && det.trackId != null;
      // Keep the track number and every PPE item. In a crowd the redundant
      // prefix alone can displace a warning or force it to an ID-only badge.
      fullText = fixed
        ? '#' + det.trackId
        : people.length > 1
          ? ppeLabel.full.replace(/^Track #/, '#')
          : ppeLabel.full;
      shortText = fixed ? fullText : ppeLabel.short;
      accessibleSummary = ppeLabel.accessibleSummary;
    }

    const dense = people.length > 1 && mode === 'ppe' && !options.compactTrack;
    let badgeWFull = Math.ceil(measureTextWidth(fullText) + paddingX * 2);
    // In a crowd, keep narrow tracks from flipping between full and compact
    // punctuation as slots open. Keep all evidence and the full spoken label.
    // Pending text always uses its shorter wording in a shared frame.
    const pending = dense && det.alertState === 'PENDING_CONFIRMATION';
    if (pending || (dense && people.length >= 4 && badgeWFull > boxPx.width - 2 * margin)) {
      const text = crowdText(det, fullText, locale);
      const width = Math.ceil(measureTextWidth(text) + paddingX * 2);
      if (width < badgeWFull) {
        fullText = text;
        badgeWFull = width;
      }
    }
    const badgeWShort = Math.ceil(measureTextWidth(shortText) + paddingX * 2);

    const previous = key == null ? undefined : options.previousOffsets?.get(key);
    const generateSlots = (badgeW: number): CandidateSlot[] => {
      if (badgeW > canvasWidth - margin * 2 || badgeHeight > canvasHeight - margin * 2) {
        return [];
      }

      const makeSlot = (slot: LabelSlot, left: number, top: number, valid: boolean) => ({
        slot,
        rect: { left, top, width: badgeW, height: badgeHeight },
        valid,
      });

      const maxLeft = canvasWidth - badgeW - margin;
      const topOutY = boxPx.top - badgeHeight - margin;
      const topInY = boxPx.top + margin;
      const botOutY = boxPx.bottom + margin;
      const botInY = boxPx.bottom - badgeHeight - margin;
      const topInValid =
        topInY + badgeHeight <= boxPx.bottom - margin &&
        topInY >= margin &&
        topInY + badgeHeight <= canvasHeight - margin;
      // On the retry, spend the outer gutter before displacing another label.
      // Keep the full clearance from the person and all collision checks.
      const edgeInset = priority == null ? margin : 0;
      const botOutValid = botOutY + badgeHeight <= canvasHeight - edgeInset;
      const botInValid =
        botInY >= boxPx.top + margin &&
        botInY >= margin &&
        botInY + badgeHeight <= canvasHeight - margin;

      const leftOut = clamp(boxPx.left, margin, maxLeft);
      const leftIn = clamp(boxPx.left + margin, margin, maxLeft);
      const rightOut = clamp(boxPx.right - badgeW, margin, maxLeft);
      const rightIn = clamp(boxPx.right - badgeW - margin, margin, maxLeft);

      const slotTopLeftOut = makeSlot('top-left-outside', leftOut, topOutY, topOutY >= edgeInset);
      const slotTopLeftIn = makeSlot('top-left-inside', leftIn, topInY, topInValid);
      const slotTopRightOut = makeSlot(
        'top-right-outside',
        rightOut,
        topOutY,
        topOutY >= edgeInset,
      );
      const slotTopRightIn = makeSlot('top-right-inside', rightIn, topInY, topInValid);
      const slotBottomLeftOut = makeSlot('bottom-left-outside', leftOut, botOutY, botOutValid);
      const slotBottomLeftIn = makeSlot('bottom-left-inside', leftIn, botInY, botInValid);

      const inside = [slotTopLeftIn, slotTopRightIn, slotBottomLeftIn];
      const sideSlots = [
        makeSlot('left-outside', boxPx.left - badgeW - margin, boxPx.top, true),
        makeSlot('right-outside', boxPx.right + margin, boxPx.top, true),
      ];
      // A slight vertical offset clears the adjacent person's stroke near a frame edge.
      const offset = badgeHeight / 2;
      const outside = [
        slotTopLeftOut,
        slotTopRightOut,
        slotBottomLeftOut,
        makeSlot('bottom-right-outside', rightOut, botOutY, botOutValid),
        // Keep the inner edge attached to the subject's centre when a taller
        // neighbour blocks the outer edge of this box.
        makeSlot(
          'bottom-right-outside',
          boxPx.left + boxPx.width / 2 - badgeW,
          botOutY,
          botOutValid,
        ),
        makeSlot('bottom-left-outside', boxPx.left + boxPx.width / 2, botOutY, botOutValid),
        makeSlot('top-left-outside', leftOut, topOutY - offset, topOutY - offset >= margin),
        makeSlot(
          'bottom-left-outside',
          leftOut,
          botOutY + offset,
          botOutY + offset + badgeHeight <= canvasHeight - margin,
        ),
        ...sideSlots,
        // A partly occluded shoulder may have a neighbour on either side.
        // Keep the fallback within one badge height of its own box.
        makeSlot('left-outside', boxPx.left - badgeW - badgeHeight, boxPx.top, true),
        makeSlot('right-outside', boxPx.right + badgeHeight, boxPx.top, true),
      ];
      if (people.length > 1) {
        // Use free space along the body before hiding a crowded track.
        // Keep these slots attached to the box and prefer short identifiers.
        // When a neighbour blocks a full side label, let it slide along
        // the same person before changing edges or dropping its PPE text.
        // Only the displaced track gets a denser search on the second pass.
        // A single shoulder can block the corner but leave the offset row clear.
        const displaced = priority != null && priority === det;
        // A partially occluded box can shrink past its previous side label.
        // Keep one row of tolerance only for known side slots, then recheck clearance.
        const sideAnchor =
          previous &&
          previous.y >= 0 &&
          (previous.y < boxPx.height ||
            ((previous.slot === 'right-outside' || previous.slot === 'left-outside') &&
              previous.y < boxPx.height + badgeHeight));
        const wasBeside = sideAnchor && previous.width === badgeW;
        if ((badgeW === badgeWShort || wasBeside) && boxPx.height >= 2 * badgeHeight) {
          // Try both corners even when a neighbouring head is taller.
          for (const x of [
            boxPx.left - badgeW + margin,
            boxPx.right - margin,
            boxPx.left + (boxPx.width - badgeW) / 2,
          ]) {
            outside.push(
              makeSlot('top-left-outside', x, topOutY, topOutY >= edgeInset),
              makeSlot('bottom-left-outside', x, botOutY, botOutValid),
            );
          }
          for (const fraction of [0.5, 0.25, 0.75, 1, 0.125, 0.875, 0.375, 0.625]) {
            const y = boxPx.top + fraction * (boxPx.height - badgeHeight);
            outside.push(
              makeSlot('left-outside', boxPx.left - badgeW - margin, y, true),
              makeSlot('right-outside', boxPx.right + margin, y, true),
            );
          }
        }
        // A fractional anchor moves as the detector changes box height.
        // Also try the prior offset, keeping the label on the current edge.
        if (
          boxPx.height >= 2 * badgeHeight &&
          previous &&
          // A wider warning can still fit at the previous attachment.
          // Recheck the new rectangle against this frame before moving it.
          (previous.width >= badgeW ||
            (dense && displaced && isUncertain(det)) ||
            (dense && sideAnchor) ||
            det.alertState === 'CONFIRMED') &&
          Number.isFinite(previous.y)
        ) {
          if (sideAnchor) {
            const y = clamp(boxPx.top + previous.y, boxPx.top, boxPx.bottom - badgeHeight);
            // Find the smallest vertical clearance on the current side. Add
            // at most two slots even in a crowd, then recheck every obstacle.
            const leftSide = previous.x < 0;
            const left = leftSide ? boxPx.left - badgeW - margin : boxPx.right + margin;
            const area = { left: left - 2, top: y - 2, width: badgeW + 4, height: badgeHeight + 4 };
            let above = y;
            let below = y;
            for (const obstacle of [...people.map((p) => p.boxPx), ...occupiedRects]) {
              if (!doRectanglesIntersect(area, obstacle)) continue;
              above = Math.min(above, obstacle.top - 2 - badgeHeight);
              below = Math.max(below, obstacle.top + obstacle.height + 2);
            }
            for (const top of [above, below]) {
              if (
                top !== y &&
                Math.abs(top - y) <= badgeHeight &&
                top >= boxPx.top &&
                top + badgeHeight <= boxPx.bottom
              ) {
                outside.push(
                  makeSlot(leftSide ? 'left-outside' : 'right-outside', left, top, true),
                );
              }
            }
            // Give an existing side label a little horizontal clearance before swapping edges.
            if (previous.x < 0 || previous.x >= boxPx.width) {
              const gap = 1.5 * badgeHeight;
              outside.push(
                previous.x < 0
                  ? makeSlot('left-outside', boxPx.left - badgeW - gap, y, true)
                  : makeSlot('right-outside', boxPx.right + gap, y, true),
              );
            }
            outside.push(
              makeSlot('left-outside', boxPx.left - badgeW - margin, y, true),
              makeSlot('right-outside', boxPx.right + margin, y, true),
            );
          } else if (Number.isFinite(previous.x) && boxPx.width >= 2 * margin) {
            // Clear a grazing two-pixel stroke before jumping by half a label.
            const step = Math.min(badgeW / 2, badgeHeight);
            const nudges = options.compactTrack ? [-2, 2] : [];
            // On narrow views, let wide pending labels slide along the edge before flipping.
            const slide =
              options.compactTrack || (pending && badgeW >= canvasWidth / 8)
                ? [-2 * step, 2 * step]
                : [];
            for (const dx of [0, ...nudges, -step, step, ...slide, -1.5 * step, 1.5 * step]) {
              const x = clamp(
                boxPx.left + previous.x + dx,
                boxPx.left - badgeW + margin,
                boxPx.right - margin,
              );
              outside.push(
                makeSlot('top-left-outside', x, topOutY, topOutY >= edgeInset),
                makeSlot('top-left-outside', x, topOutY - offset, topOutY - offset >= margin),
                makeSlot(
                  'bottom-left-outside',
                  x,
                  botOutY + offset,
                  botOutY + offset + badgeHeight <= canvasHeight - margin,
                ),
                makeSlot('bottom-left-outside', x, botOutY, botOutValid),
              );
            }
          }
        }

        // On the second pass try the old anchor for wider text, checking all current obstacles.
        if (dense && displaced && previous && previous.width < badgeW && previous.y < 0) {
          const x = boxPx.left + previous.x;
          if (Number.isFinite(x) && x < boxPx.right - margin && x + badgeW > boxPx.left + margin)
            outside.push(makeSlot('top-left-outside', x, topOutY, topOutY >= edgeInset));
        }
        // A longer PPE label can still fit between two shoulders. Check the
        // nearest clearances on the previous edge before switching sides.
        if (
          mode === 'ppe' &&
          !options.compactTrack &&
          previous &&
          previous.width < badgeW &&
          !isUncertain(det) &&
          (previous.y < 0 || previous.y >= boxPx.height)
        ) {
          const above = previous.y < 0;
          const top = above ? topOutY : botOutY;
          const low = Math.max(margin, boxPx.left - badgeW + margin);
          const high = Math.min(maxLeft, boxPx.right - margin);
          const x = clamp(boxPx.left + previous.x, low, high);
          const area = { left: x - 2, top: top - 2, width: badgeW + 4, height: badgeHeight + 4 };
          let left = x;
          let right = x;
          for (const obstacle of [...people.map((p) => p.boxPx), ...occupiedRects]) {
            if (!doRectanglesIntersect(area, obstacle)) continue;
            left = Math.min(left, obstacle.left - badgeW - 2);
            right = Math.max(right, obstacle.left + obstacle.width + 2);
          }
          // A pending message can grow beyond a narrow shoulder. Keep its
          // ID over the original person and check the full text for collisions.
          for (const start of left === right ? [x] : [left, right]) {
            const anchored =
              pending &&
              (!above || previous.slot === 'top-right-outside') &&
              Math.abs(start - x) <= badgeHeight &&
              start >= boxPx.left &&
              start + previous.width <= boxPx.right;
            if (start < low || start > high || (!anchored && start + badgeW > boxPx.right))
              continue;
            outside.push(
              makeSlot(
                above ? 'top-left-outside' : 'bottom-left-outside',
                start,
                top,
                above ? topOutY >= margin : botOutValid,
              ),
            );
          }
        }
        // Keep the previous anchor in a narrow gap. A fixed horizontal or vertical
        // step can miss the only place with clearance for both strokes.
        if (
          previous &&
          (previous.width >= badgeW ||
            (dense && displaced && isUncertain(det)) ||
            (dense && sideAnchor) ||
            det.alertState === 'CONFIRMED') &&
          Number.isFinite(previous.x) &&
          Number.isFinite(previous.y)
        ) {
          const px = boxPx.left + previous.x;
          const py = boxPx.top + previous.y;
          const obstacles = [...people.map((p) => p.boxPx), ...occupiedRects];
          const addEdge = (horizontal: boolean, fixed: number, slot: LabelSlot) => {
            const span = horizontal ? badgeW : badgeHeight;
            const low = Math.max(margin, (horizontal ? boxPx.left : boxPx.top) - span + margin);
            const high = Math.min(
              (horizontal ? canvasWidth : canvasHeight) - span - margin,
              (horizontal ? boxPx.right : boxPx.bottom) - margin,
            );
            if (high < low || Math.abs(fixed - (horizontal ? py : px)) > badgeHeight * 1.5) return;
            const start = clamp(horizontal ? px : py, low, high);
            const across = horizontal ? badgeHeight : badgeW;
            const blockers = obstacles.filter((o) => {
              const from = horizontal ? o.top : o.left;
              return (
                from < fixed + across + 2 && from + (horizontal ? o.height : o.width) > fixed - 2
              );
            });
            // Ordinary corners and compact IDs already have fixed steps on open rows.
            // On the first pass only refine gaps with obstructions on both sides.
            if (
              !displaced &&
              horizontal &&
              // On the alternate pass a small neighbour can slide along its
              // edge instead of displacing another person's entire warning.
              (options.compactTrack ||
                (previous.x === 0 && (priority == null || boxPx.width >= 2 * badgeHeight))) &&
              (!blockers.some((o) => o.left + o.width <= start + badgeHeight * 1.5) ||
                !blockers.some((o) => o.left >= start + badgeW - badgeHeight * 1.5))
            )
              return;
            const best = nearestClearStart(blockers, horizontal, span, start, low, high);
            if (best !== undefined)
              outside.push(
                makeSlot(slot, horizontal ? best : fixed, horizontal ? fixed : best, true),
              );
          };
          for (const distance of displaced ? [margin, 2, margin + offset] : [margin, 2]) {
            addEdge(true, boxPx.top - badgeHeight - distance, 'top-left-outside');
            addEdge(true, boxPx.bottom + distance, 'bottom-left-outside');
            addEdge(false, boxPx.left - badgeW - distance, 'left-outside');
            addEdge(false, boxPx.right + distance, 'right-outside');
          }
        }
        // A new non-confirmed ID may fit flush against the canvas margin after
        // full-text and standard slots fail, before reordering settled neighbours.
        if (
          dense &&
          (isUncertain(det) ||
            (det.alertState !== 'CONFIRMED' &&
              people.every(
                (p) => p.det === det || (p.key != null && options.previousOffsets?.has(p.key)),
              ))) &&
          !previous &&
          options.previousOffsets?.size &&
          badgeW === badgeWShort
        ) {
          for (const x of [margin, maxLeft]) {
            if (x > boxPx.right - margin || x + badgeW < boxPx.left + margin) continue;
            outside.push(
              makeSlot('top-left-outside', x, topOutY, topOutY >= edgeInset),
              makeSlot('bottom-left-outside', x, botOutY, botOutValid),
            );
          }
        }
        return outside;
      }
      // When a crowd clears, the full Track prefix returns. Keep the prior
      // horizontal center if the expanded badge still spans this person.
      if (previous && mode === 'ppe') {
        const above = previous.slot === 'top-left-outside' || previous.slot === 'top-right-outside';
        const below =
          previous.slot === 'bottom-left-outside' || previous.slot === 'bottom-right-outside';
        const left = clamp(
          boxPx.left + previous.x + (previous.width - badgeW) / 2,
          margin,
          maxLeft,
        );
        if (
          (above || below) &&
          left < boxPx.right - margin &&
          left + badgeW > boxPx.left + margin
        ) {
          outside.push(
            makeSlot(
              above ? 'top-left-outside' : 'bottom-left-outside',
              left,
              above ? topOutY : botOutY,
              above ? topOutY >= margin : botOutValid,
            ),
          );
        }
      }
      return topOutY < margin ? [...inside, ...outside] : [...outside, ...inside];
    };

    const isStrictlyInFrame = (r: { left: number; top: number; width: number; height: number }) =>
      r.left >= 0 &&
      r.top >= 0 &&
      r.left + r.width <= canvasWidth &&
      r.top + r.height <= canvasHeight;

    const pickAvailableBadge = (
      badgeW: number,
      text: string,
      isShort: boolean,
    ): PlacedBadge | null => {
      const candidates = generateSlots(badgeW);

      // Prefer a valid nearby corner even if the box changes size. Check all
      // obstacles first. A blocked old slot must not force a jump across the box.
      // The last person in view can still have a clear corner from the previous crowd.
      const remember = previous !== undefined;
      let chosen: CandidateSlot | undefined;
      // Wide labels may move more than three rows as the box narrows. Keep the compact cap.
      let closest = badgeW === badgeWShort ? (3 * badgeHeight) ** 2 : Infinity;

      for (const cand of candidates) {
        const distance = remember
          ? (cand.rect.left - boxPx.left - previous.x) ** 2 +
            (cand.rect.top - boxPx.top - previous.y) ** 2
          : Infinity;
        if (chosen && distance >= closest) continue;
        if (!cand.valid || !isStrictlyInFrame(cand.rect)) continue;
        // Include the badge and box strokes in the clearance, even for unplaced tracks.
        const { left, top, width, height } = cand.rect;
        const padded = { left: left - 2, top: top - 2, width: width + 4, height: height + 4 };
        if (people.length > 1 && people.some((other) => doRectanglesIntersect(padded, other.boxPx)))
          continue;
        if (!occupiedRects.some((r) => doRectanglesIntersect(padded, r))) {
          chosen = cand;
          if (!remember || distance === 0) break;
          closest = Math.min(closest, distance);
        }
      }
      return chosen ? { text, isShort, rect: chosen.rect, slot: chosen.slot } : null;
    };

    const movement = (badge: PlacedBadge) =>
      previous
        ? Math.hypot(
            badge.rect.left - boxPx.left - previous.x,
            badge.rect.top - boxPx.top - previous.y,
          )
        : 0;
    const jump = 1.5 * badgeHeight;
    // Keep a single name across Zone memberships. Retain the full status first.
    const suggestion =
      det.trackId == null || namedTracks.has(det.trackId)
        ? undefined
        : options.liveSuggestions?.get(det.trackId);
    const fitSuggestion = (): PlacedBadge | null => {
      if (!suggestion || suggestion.length > 132) return null;
      const badge = (name: string) => {
        const text = fullText + ' · ' + name;
        return pickAvailableBadge(Math.ceil(measureTextWidth(text) + paddingX * 2), text, false);
      };
      const full = badge(suggestion);
      if (full) return full;
      const split = suggestion.indexOf(': ') + 2;
      if (split < 3) return null;
      const prefix = suggestion.slice(0, split);
      const letters = Array.from(
        new Intl.Segmenter(locale, { granularity: 'grapheme' }).segment(suggestion.slice(split)),
        (part) => part.segment,
      );
      let low = 8,
        high = letters.length - 2;
      let best: PlacedBadge | null = null;
      while (low <= high) {
        const n = Math.floor((low + high) / 2);
        const option = badge(
          prefix +
            letters
              .slice(0, Math.floor(n / 2))
              .join('')
              .trimEnd() +
            '…' +
            letters
              .slice(-Math.ceil(n / 2))
              .join('')
              .trimStart(),
        );
        if (option) {
          best = option;
          low = n + 1;
        } else high = n - 1;
      }
      return best;
    };

    // For a tall, partly hidden track, reserve a short clear path from
    // the centre or either shoulder of the box. Never route a line over a different person.
    const coversShoulder = (left: number, top: number, width: number, direction: number) =>
      people.some((other) => {
        if (other.index === index || results[other.index]) return false;
        const box = other.boxPx;
        const gap = direction > 0 ? top - box.bottom : box.top - top - badgeHeight;
        return gap >= 0 && gap <= badgeHeight && left <= box.left && left + width >= box.right;
      });
    const leaderPath = (x: number, top: number, height: number) => ({
      left: x - 2,
      top,
      width: 4,
      height,
    });
    const linkedBadge = (
      near?: BadgeOffset,
      label?: PlacedBadge,
      retainFull = false,
      compactNameWidth = 0,
    ): PlacedBadge | null => {
      // For small shifts only accept the exact previous anchor. A large
      // displacement may still benefit from a nearby clear path.
      const exact = near && label && movement(label) <= jump;
      const labelWidth = retainFull ? badgeWFull : (label?.rect.width ?? badgeWShort);
      // A compact ID can stay attached to a small target by its existing clear stem.
      const minHeight = previous && options.compactTrack ? badgeHeight : 2 * badgeHeight;
      if (boxPx.height < minHeight || labelWidth + 2 * margin > canvasWidth) return null;
      // Rebuild the leader from this frame only, favouring the last clear edge.
      const below = previous?.width === labelWidth && previous.y > boxPx.height / 2;
      let best:
        | {
            badge: PlacedBadge;
            distance: number;
          }
        | undefined;
      // A neighbouring box can leave only a few clear pixels at a shoulder.
      // Try a fixed inset of one leader width, still testing the whole path.
      const inset = Math.min(0.5, 4 / boxPx.width);
      // Keep a full warning within one row. The trigger for a large movement
      // also bounds a substitute leader, so it cannot introduce another jump.
      const reach =
        mode === 'ppe' && !options.compactTrack
          ? retainFull
            ? Math.min(jump, badgeHeight + margin)
            : jump
          : (retainFull ? 0.75 : 1.4) * badgeHeight;
      // A narrow opening between two neighbours can miss all fixed anchors.
      // Use only real gaps where a 4px leader fits. Keep the full collision test.
      const fractions = [0.5, 0.3, 0.7, 0.15, 0.85, 0.075, 0.925, inset, 1 - inset];
      // Other tracks can already have history on a warning's first frame.
      // Search real openings even when this person has no previous anchor.
      if (near || !options.previousOffsets || (mode === 'ppe' && det.alertState === 'CONFIRMED'))
        for (const edge of [boxPx.top, boxPx.bottom]) {
          const overlaps = people
            .filter(
              (p) =>
                p.index !== index &&
                p.boxPx.top <= edge &&
                p.boxPx.bottom >= edge &&
                p.boxPx.right > boxPx.left &&
                p.boxPx.left < boxPx.right,
            )
            .sort((a, b) => a.boxPx.left - b.boxPx.left);
          let right = boxPx.left;
          for (const other of overlaps) {
            if (
              right > boxPx.left &&
              other.boxPx.left - right >= 4 &&
              other.boxPx.left - right <= badgeHeight / 2
            ) {
              fractions.push(((right + other.boxPx.left) / 2 - boxPx.left) / boxPx.width);
            }
            right = Math.max(right, other.boxPx.right);
          }
        }
      for (const fraction of fractions) {
        if (boxPx.width * Math.min(fraction, 1 - fraction) < 2) continue;
        const x = boxPx.left + boxPx.width * fraction;

        for (const direction of below ? [1, -1] : [-1, 1]) {
          const edge = direction < 0 ? boxPx.top : boxPx.bottom;
          const priorGap =
            previous && previous.width === labelWidth
              ? direction < 0
                ? -previous.y - badgeHeight
                : previous.y - boxPx.height
              : 0;
          const priorRows = (priorGap - margin) / (badgeHeight + margin);
          const rowsToTry =
            priorRows >= 0.25 && priorRows <= 2
              ? [priorRows, 0.5, 0.75, 1, 1.5, 2]
              : [0.5, 0.75, 1, 1.5, 2];
          // A confirmed warning can fit between two rows when a half-row
          // stem is too long. Still check the full path and badge clearance.
          if (near && !exact && det.alertState === 'CONFIRMED') rowsToTry.push(0.25);
          // On a narrow person the ID may be wider than both shoulders.
          // Spend a final quarter row only for a confirmed badge that
          // otherwise disappears. The full leader must still be clear.
          if (
            !direct &&
            dense &&
            det.alertState === 'CONFIRMED' &&
            !retainFull &&
            boxPx.width < Math.min(badgeWShort, badgeWFull)
          ) {
            rowsToTry.push(2.25);
          }
          for (const rows of rowsToTry) {
            const length = rows * (badgeHeight + margin) + margin;
            const end = edge + direction * length;
            const top = direction < 0 ? end - badgeHeight : end;
            if (top < 0 || top + badgeHeight > canvasHeight) continue;
            if (exact && Math.abs(top - boxPx.top - near.y) > 0.001) continue;
            const path = leaderPath(x, Math.min(edge, end), length);
            const blocked = (area: typeof path) =>
              people.some(
                (other) => other.index !== index && doRectanglesIntersect(area, other.boxPx),
              ) || occupiedRects.some((other) => doRectanglesIntersect(area, other));
            if (blocked(path)) continue;
            // A clear ID slot may still be too close to neighbouring shoulders for the name.
            if (compactNameWidth) {
              const left = clamp(x - compactNameWidth / 2, margin, canvasWidth - margin - compactNameWidth);
              if (
                compactNameWidth + 2 * margin > canvasWidth ||
                x < left || x > left + compactNameWidth ||
                coversShoulder(left, top, compactNameWidth, top > boxPx.top ? 1 : -1)
              ) continue;
              if (blocked({ left: left - 2, top: top - 2, width: compactNameWidth + 4, height: badgeHeight + 4 })) continue;
            }
            // Slide the badge along its edge, keeping the stem attached to the same person.
            const priorAnchor =
              previous && (previous.width === labelWidth || exact)
                ? (x - boxPx.left - previous.x) / labelWidth
                : -1;
            for (const anchor of priorAnchor >= 0.1 && priorAnchor <= 0.9
              ? [priorAnchor, 0.5, 0.2, 0.8, 0.1, 0.9]
              : [0.5, 0.2, 0.8, 0.1, 0.9]) {
              const left = clamp(
                x - labelWidth * anchor,
                margin,
                canvasWidth - margin - labelWidth,
              );
              if (x < left || x > left + labelWidth) continue;
              // Keep a shoulder free for a neighbour still awaiting placement.
              // A short stem can otherwise block its only direct badge slot.
              if (
                rows < 0.5 &&
                coversShoulder(left, top, labelWidth, direction)
              )
                continue;
              const rect = { left, top, width: labelWidth, height: badgeHeight };
              if (
                blocked({
                  left: left - 2,
                  top: top - 2,
                  width: labelWidth + 4,
                  height: badgeHeight + 4,
                })
              )
                continue;
              if (near && Math.hypot(left - boxPx.left - near.x, top - boxPx.top - near.y) > reach)
                continue;
              const distance = previous
                ? Math.hypot(left - boxPx.left - previous.x, top - boxPx.top - previous.y)
                : 0;
              if (exact && distance > 0.001) continue;
              if (best && best.distance <= distance) continue;
              best = {
                distance,
                badge: {
                  rect,
                  text: retainFull ? fullText : (label?.text ?? shortText),
                  isShort: retainFull ? false : (label?.isShort ?? true),
                  slot: direction < 0 ? 'top-left-outside' : 'bottom-left-outside',
                  leader: { x, top: path.top, bottom: path.top + length },
                },
              };
              if (distance === 0) return best.badge;
            }
          }
        }
      }
      return best?.badge ?? null;
    };

    let full = pickAvailableBadge(badgeWFull, fullText, false);
    if (dense && !pending && !isUncertain(det) && (!full || movement(full) > jump)) {
      const text = crowdText(det, fullText, locale);
      const width = Math.ceil(measureTextWidth(text) + paddingX * 2);
      if (width < badgeWFull) {
        const tight = pickAvailableBadge(width, text, false);
        if (tight && (!full || movement(tight) <= jump)) full = tight;
      }
    }
    let direct = full ?? pickAvailableBadge(badgeWShort, shortText, true);
    // Only collapse an all-present description if it would cross the box.
    // Pending, partial and confirmed evidence still have full-text priority.
    if (
      full &&
      previous &&
      people.length > 1 &&
      mode === 'ppe' &&
      badgeWShort < badgeWFull &&
      (isUncertain(det) || (movement(full) > jump && hasOnlyPresentItems(det))) &&
      (previous.width === badgeWShort || movement(full) > 4)
    ) {
      const compact = pickAvailableBadge(badgeWShort, shortText, true);
      if (
        compact &&
        (movement(compact) < Math.min(jump, movement(full)) ||
          (previous.width === badgeWShort && movement(compact) <= movement(full)))
      )
        direct = compact;
    }
    // A nearby, unobstructed stem is preferable to flipping the same badge across the person.
    const crossing = direct && movement(direct) > jump;
    // When even the short ID would jump, try fitting
    // current PPE text near its last anchor, even if only the ID fit before.
    const retained =
      people.length > 1 &&
      crossing &&
      direct?.isShort &&
      previous &&
      (previous.width === badgeWFull || (mode === 'ppe' && det.alertState === 'CONFIRMED')) &&
      badgeWFull > badgeWShort
        ? linkedBadge(previous, direct, true)
        : null;
    // A clear short leader may have held the badge between rows. Rebuild
    // the whole path with the current text before moving it to a fixed slot.
    const priorGap = previous
      ? previous.y < 0
        ? -previous.y - badgeHeight
        : previous.y - boxPx.height
      : 0;
    const keepStem =
      priorGap > margin + badgeHeight / 2 &&
      direct &&
      movement(direct) > 0 &&
      mode === 'ppe' &&
      !options.compactTrack &&
      !isUncertain(det);
    // If the first frame has no free slot, fit the whole warning on a short
    // stem only when the person is wide enough to own the label.
    const firstWarning =
      dense && !previous && det.alertState === 'CONFIRMED' && !direct && boxPx.width >= badgeWFull
        ? linkedBadge(undefined, undefined, true)
        : null;
    const fallbackLeader =
      firstWarning ??
      retained ??
      (people.length > 1 && (!direct || crossing || keepStem)
        ? linkedBadge(direct ? previous : undefined, direct ?? undefined)
        : null);
    const shortOnly = (fallbackLeader ?? direct)?.isShort;
    // Recheck the full path before attempting to append the current name.
    const linked =
      dense &&
      shortOnly &&
      det.alertState === 'CONFIRMED' &&
      (suggestion || (previous && previous.width > badgeWShort))
        ? (linkedBadge(previous, undefined, true) ?? fallbackLeader)
        : fallbackLeader;
    let named = linked ? null : fitSuggestion();
    // Live PPE keeps the status in the track list. Try the same clear stem
    // for the name, retaining the original ID position if widening fails.
    const compactStem =
      mode === 'ppe' && options.compactTrack && people.length > 1 &&
      !named && suggestion && suggestion.length <= 132
        ? (linked ?? linkedBadge(previous, undefined, false, Math.ceil(measureTextWidth(fullText + ' · ' + suggestion) + paddingX * 2)))
        : null;
    const anchor = compactStem ?? (mode === 'ppe' && !linked?.isShort ? linked : null);
    if (anchor?.leader && suggestion && suggestion.length <= 132) {
      const text = fullText + ' · ' + suggestion;
      const width = Math.ceil(measureTextWidth(text) + paddingX * 2);
      const { top, height } = anchor.rect;
      const left = clamp(
        shortOnly || compactStem
          ? anchor.leader.x - width / 2
          : anchor.rect.left - (width - anchor.rect.width) / 2,
        margin,
        canvasWidth - margin - width,
      );
      const area = { left: left - 2, top: top - 2, width: width + 4, height: height + 4 };
      if (
        width + 2 * margin <= canvasWidth &&
        !coversShoulder(left, top, width, top > boxPx.top ? 1 : -1) &&
        anchor.leader.x >= left &&
        anchor.leader.x <= left + width &&
        !people.some(
          (other) => other.index !== index && doRectanglesIntersect(area, other.boxPx),
        ) &&
        !occupiedRects.some((other) => doRectanglesIntersect(area, other))
      ) {
        named = {
          ...anchor,
          isShort: false,
          text,
          warningAnchor: { left: anchor.rect.left, width: anchor.rect.width },
          rect: { left, top, width, height },
        };
      }
    }
    const chosenBadge = named ?? linked ?? direct;
    if (named && det.trackId != null) namedTracks.add(det.trackId);
    if (chosenBadge) {
      const stem = chosenBadge.leader;
      if (stem) occupiedRects.push(leaderPath(stem.x, stem.top, stem.bottom - stem.top));
      occupiedRects.push(chosenBadge.rect);
    }

    results[index] = {
      trackId: det.trackId,
      detection: det,
      boxPx,
      badge: chosenBadge,
      style,
      accessibleSummary: chosenBadge
        ? isEn
          ? `${accessibleSummary} [Badge: ${chosenBadge.text}]`
          : `${accessibleSummary} [Nhãn: ${chosenBadge.text}]`
        : isEn
          ? `${accessibleSummary} [Badge hidden due to crowding or narrow frame]`
          : `${accessibleSummary} [Nhãn bị ẩn do mật độ cao hoặc khung hình hẹp]`,
    };
  }

  // A prior slot can block a later track. Retry once without history if a
  // badge would disappear, preferring the more complete layout.
  // History can change the order of people even when each badge chose
  // its first slot. A newcomer may have lost its only available position.
  const prior = options.previousOffsets;
  if (
    prior?.size &&
    results.some((item) => !item.badge) &&
    people.some(({ key }) => key != null && prior.has(key))
  ) {
    const fresh = placeLabels(
      detections,
      mode,
      {
        ...options,
        previousOffsets: undefined,
      },
      undefined,
      'track-id',
    );
    // More IDs are not useful if the fallback removes a confirmed warning.
    const losesWarning =
      mode === 'ppe' &&
      !options.compactTrack &&
      results.some((item, i) => {
        if (item.detection.alertState !== 'CONFIRMED' || !item.badge) return false;
        const replacement = fresh[i]!.badge;
        return !replacement || (!item.badge.isShort && replacement.isShort);
      });
    if (
      !losesWarning &&
      fresh.filter((x) => x.badge).length > results.filter((x) => x.badge).length
    ) {
      // Keep the extra labels, but avoid resetting unrelated tracks. Both
      // layouts already cleared every person in this frame.
      const footprint = ({ rect, leader }: PlacedBadge) =>
        leader
          ? [
              rect,
              { left: leader.x - 2, top: leader.top, width: 4, height: leader.bottom - leader.top },
            ]
          : [rect];
      for (const { index, det } of people) {
        const candidate = results[index]!;
        const badge = candidate.badge;
        const fallback = fresh[index]!.badge;
        if (
          !badge ||
          det.trackId == null ||
          !options.previousOffsets?.has(badgeKey(mode, det)!) ||
          (badge.isShort && fallback && !fallback.isShort && (mode !== 'ppe' || !isUncertain(det)))
        )
          continue;
        const blocked = footprint(badge).some(({ left, top, width, height }) => {
          const padded = { left: left - 2, top: top - 2, width: width + 4, height: height + 4 };
          return fresh.some(
            (other, j) =>
              j !== index &&
              other.badge &&
              footprint(other.badge).some((area) => doRectanglesIntersect(padded, area)),
          );
        });
        if (!blocked) fresh[index] = candidate;
      }
      return fresh;
    }
  }
  return results;
}
