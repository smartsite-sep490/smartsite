import { mediaWidth, mediaHeight, type CameraMediaImage } from './cameraMediaImage';
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { CameraMediaFrame, CameraPreviewFrame } from '@smartsite/contracts/camera-preview';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import {
  occupiedTrackLabels,
  EDGE_HISTORY_MS,
  labelOffsets,
  paintDetectionOverlays,
  paintModelObjectOverlays,
  paintZoneAnchors,
  paintZonePolygons,
} from './canvasOverlayPainter';
import {
  areLiveOverlayDimensionsAligned,
  DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
  DEFAULT_MAX_PREVIEW_AHEAD_MS,
  parseNonNegativeSequence,
  zonePolygonsRevisionSignature,
  type AlignedLiveOverlayPayload,
  type LiveOverlayAlignmentReason,
  type ValidatedStaticZoneGeometry,
} from './liveOverlayAlignment';
import {
  formatPpeCompactLabel,
  type BadgeOffset,
  type OverlayLabelLocale,
} from './overlayLayoutUtils';
import { registerRawCameraMediaCanvasCatalog } from './raw-camera-media-canvas-catalog';
import { registerScopedPreviewCanvasCatalog } from './scoped-preview-canvas-catalog';
import {
  filterModelObjectDetections,
  filterPreliminaryModelObjects,
  filterTrackedObjectConflicts,
  isCompactMask,
  formatModelObjectLabel,
} from './scopedRealtimePreview';

registerRawCameraMediaCanvasCatalog();
registerScopedPreviewCanvasCatalog();

const EMPTY_POLYGONS: CameraPreviewFrame['zonePolygons'] = [];

type Person = AlignedLiveOverlayPayload['detections'][number];
type PersonBox = NonNullable<Person['boundingBox']>;
type PaintHistory = {
  mode: AlignedLiveOverlayPayload['mode'];
  scope: string;
  camera: string;
  session: string;
  width: number;
  height: number;
  time: number;
  offsets: Map<number | string, BadgeOffset>;
  boxes: Map<number, { observed: PersonBox; painted: PersonBox }>;
};

// The detector can sample at ~3 Hz. History only informs a new exact match,
// never extends the time a detection can remain visible on newer video.

// A partly visible person may share a silhouette with a seat. Dampen small
// extent changes while the head and clipped side stay fixed. Bound the error
// in both pixels and person-relative units, and follow large changes immediately.
function clippedEdge(current: number, previous: number, extent: number, pixels: number) {
  const delta = previous - current;
  if (Math.abs(delta) > extent * 0.25) return current;
  const limit = Math.min(6 / pixels, extent * 0.05);
  return current + Math.max(-limit, Math.min(limit, delta * 0.65));
}

function paintScope(overlay: AlignedLiveOverlayPayload, width: number, height: number) {
  return JSON.stringify([
    overlay.mode,
    overlay.zoneAnchor,
    overlay.cameraExternalId,
    overlay.sessionId,
    width,
    height,
    overlay.width,
    overlay.height,
    zonePolygonsRevisionSignature(overlay.zonePolygons),
  ]);
}

// Display-only deadband. Compare to the last painted edges so slow motion
// accumulates and catches up. Never carry an absent track or its PPE state.
function steadyPeople(
  overlay: AlignedLiveOverlayPayload,
  width: number,
  height: number,
  previous: PaintHistory | null,
) {
  const scope = paintScope(overlay, width, height);
  const time = Date.parse(overlay.capturedAt);
  const prior =
    previous?.scope === scope && time >= previous.time && time - previous.time <= EDGE_HISTORY_MS
      ? previous.boxes
      : null;
  const boxes: PaintHistory['boxes'] = new Map();
  const steadyPpe = (person: Person) => {
    const id = person.trackId;
    const box = person.boundingBox;
    if (typeof id !== 'number' || !box) return person;
    const entry = prior?.get(id);
    const last = entry?.painted;
    // Repainting identical input (e.g. locale change) is not a new motion sample.
    if (
      entry &&
      previous?.time === time &&
      entry.observed.x1 === box.x1 &&
      entry.observed.x2 === box.x2 &&
      entry.observed.y1 === box.y1 &&
      entry.observed.y2 === box.y2
    ) {
      boxes.set(id, entry);
      return { ...person, boundingBox: entry.painted };
    }
    const dx = Math.min(2 / width, (box.x2 - box.x1) * 0.02) + Number.EPSILON;
    const dy = Math.min(2 / height, (box.y2 - box.y1) * 0.02) + Number.EPSILON;
    if (last) {
      // A reaching hand can expand one side without moving the opposite edge.
      const painted = {
        ...box,
        x1: Math.abs(last.x1 - box.x1) <= dx ? last.x1 : box.x1,
        x2: Math.abs(last.x2 - box.x2) <= dx ? last.x2 : box.x2,
        y1: Math.abs(last.y1 - box.y1) <= dy ? last.y1 : box.y1,
        y2: Math.abs(last.y2 - box.y2) <= dy ? last.y2 : box.y2,
      };
      // A moving person's leading edge can briefly collapse towards the torso.
      // Limit small width contractions only when the center moves.
      const shrink = last.x2 - last.x1 - (box.x2 - box.x1);
      const extent = box.x2 - box.x1;
      if (shrink > dx && shrink < extent * 0.1) {
        const correction = Math.min(shrink * 0.6, 4 / width, extent * 0.025);
        if (box.x1 - last.x1 > dx && box.x2 - last.x2 > -shrink / 2) {
          painted.x2 = Math.min(1, box.x2 + correction);
        } else if (last.x2 - box.x2 > dx && last.x1 - box.x1 > -shrink / 2) {
          painted.x1 = Math.max(0, box.x1 - correction);
        }
      }
      const clippedLeft = Math.max(box.x1, last.x1) * width <= 1;
      const clippedRight = (1 - Math.min(box.x2, last.x2)) * width <= 1;
      if (clippedLeft !== clippedRight && Math.abs(box.y1 - last.y1) <= dy) {
        if (clippedLeft && painted.x2 !== last.x2) {
          painted.x2 = clippedEdge(box.x2, last.x2, extent, width);
        }
        if (clippedRight && painted.x1 !== last.x1) {
          painted.x1 = clippedEdge(box.x1, last.x1, extent, width);
        }
        if (painted.y2 !== last.y2) {
          painted.y2 = clippedEdge(box.y2, last.y2, box.y2 - box.y1, height);
        }
      }
      boxes.set(id, { observed: box, painted });
      return { ...person, boundingBox: painted };
    }
    boxes.set(id, { observed: box, painted: box });
    return person;
  };
  return {
    // Zone anchors and boxes use exact current coordinates. Only the label layout has memory.
    detections:
      overlay.mode === 'zone' ? overlay.zoneDetections : overlay.detections.map(steadyPpe),
    previousOffsets: prior ? previous?.offsets : undefined,
    history: {
      mode: overlay.mode,
      offsets: new Map<number | string, BadgeOffset>(),
      scope,
      time,
      boxes,
      camera: overlay.cameraExternalId,
      session: overlay.sessionId,
      width,
      height,
    },
  };
}

export type RawCameraMediaLineage = Pick<
  CameraMediaFrame,
  'cameraExternalId' | 'sessionId' | 'sequenceNumber' | 'capturedAt'
> &
  Partial<Pick<CameraMediaFrame, 'width' | 'height'>>;

// The raw image can advance after alignment. Recheck the actual paint timestamps.
function approximateTimingFailure(
  frame: RawCameraMediaLineage,
  overlay: AlignedLiveOverlayPayload,
): LiveOverlayAlignmentReason | undefined {
  const lag = Date.parse(frame.capturedAt) - Date.parse(overlay.capturedAt);
  if (!Number.isFinite(lag) || lag > DEFAULT_MAX_MOVING_OVERLAY_LAG_MS)
    return 'STALE_TIME_ALIGNMENT';
  if (lag < -DEFAULT_MAX_PREVIEW_AHEAD_MS) return 'PREVIEW_AHEAD_OF_RAW';
  const rawSeq = parseNonNegativeSequence(frame.sequenceNumber);
  const overlaySeq = parseNonNegativeSequence(overlay.sequenceNumber);
  if (
    rawSeq === null ||
    overlaySeq === null ||
    (lag > 0 && rawSeq <= overlaySeq) ||
    (lag < 0 && rawSeq >= overlaySeq)
  )
    return 'REGRESSING_SEQUENCE';
  return undefined;
}

export interface RawCameraMediaCanvasProps {
  image: CameraMediaImage | null;
  frame?: RawCameraMediaLineage | null;
  geometry?: Pick<CameraPreviewFrame, 'cameraExternalId' | 'sessionId' | 'zonePolygons'> | null;
  staticGeometry?: ValidatedStaticZoneGeometry | null;
  alignedOverlay?: AlignedLiveOverlayPayload | null;
  overlayStatus?: LiveOverlayAlignmentReason;
  observationMode?: 'ppe' | 'zone';
  compactTrack?: boolean;
  showModelObjects?: boolean;
  filterClasses?: readonly string[];
  width?: number;
  height?: number;
  className?: string;
}

/**
 * RawCameraMediaCanvas renders smooth live camera video frames on a persistent 2D canvas.
 *
 * Strict constraints:
 * - When called without `alignedOverlay`, NEVER draws AI bounding boxes, PPE detections, or text.
 * - Validated `staticGeometry` paints static configured zone polygons only when camera, session,
 *   and image dimensions are verified; stays active across short motion-sync gaps.
 * - Optional `alignedOverlay` paints moving person / PPE / zone-event overlays only when camera,
 *   session, and image dimensions are verified right at render time.
 * - Clears canvas immediately when image is null (e.g. stream stall, scope change, or unmount).
 * - Exposes browser lineage attributes (cameraExternalId, sessionId, sequenceNumber, capturedAt)
 *   without exposing dataUrls, tokens, or raw AI box JSON.
 */
export function RawCameraMediaCanvas({
  image,
  frame,
  geometry,
  staticGeometry = null,
  alignedOverlay = null,
  overlayStatus,
  observationMode,
  compactTrack = false,
  showModelObjects = false,
  filterClasses,
  width = 640,
  height = 480,
  className = 'w-full h-full object-contain',
}: RawCameraMediaCanvasProps) {
  registerRawCameraMediaCanvasCatalog();
  registerScopedPreviewCanvasCatalog();
  const { t, i18n } = useTranslation(SAFETY_NAMESPACE);
  const language: OverlayLabelLocale = (i18n.resolvedLanguage ?? i18n.language)?.startsWith('vi')
    ? 'vi'
    : 'en';
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nameOverflow = useRef<HTMLSpanElement>(null);
  const paintHistory = useRef<PaintHistory | null>(null);

  const resolvedTargetWidth = image ? mediaWidth(image) || width : width;
  const resolvedTargetHeight = image ? mediaHeight(image) || height : height;
  const frameMatchesBitmap =
    (frame?.width === undefined || resolvedTargetWidth === frame.width) &&
    (frame?.height === undefined || resolvedTargetHeight === frame.height);

  const timingFailure =
    frame && alignedOverlay?.syncPrecision === 'APPROXIMATE'
      ? approximateTimingFailure(frame, alignedOverlay)
      : undefined;
  const isOverlayRenderable = Boolean(
    image &&
    alignedOverlay &&
    frame?.cameraExternalId &&
    frame.sessionId &&
    frameMatchesBitmap &&
    !timingFailure &&
    alignedOverlay.cameraExternalId === frame.cameraExternalId &&
    alignedOverlay.sessionId === frame.sessionId &&
    (alignedOverlay.syncPrecision === 'EXACT'
      ? alignedOverlay.sequenceNumber === frame.sequenceNumber &&
        alignedOverlay.capturedAt === frame.capturedAt
      : alignedOverlay.syncPrecision === 'APPROXIMATE' &&
        alignedOverlay.overlayStage !== 'PRELIMINARY_OBJECT_PREVIEW') &&
    areLiveOverlayDimensionsAligned(
      resolvedTargetWidth,
      resolvedTargetHeight,
      alignedOverlay.width,
      alignedOverlay.height,
    ),
  );

  const isStaticGeometryRenderable = Boolean(
    image &&
    staticGeometry &&
    frame?.cameraExternalId &&
    frame.sessionId &&
    frameMatchesBitmap &&
    staticGeometry.cameraExternalId === frame.cameraExternalId &&
    staticGeometry.sessionId === frame.sessionId &&
    areLiveOverlayDimensionsAligned(
      resolvedTargetWidth,
      resolvedTargetHeight,
      staticGeometry.width,
      staticGeometry.height,
    ),
  );

  const effectiveOverlayStatus: LiveOverlayAlignmentReason | undefined = isOverlayRenderable
    ? alignedOverlay?.syncPrecision === 'EXACT'
      ? 'ALIGNED_EXACT'
      : 'ALIGNED_APPROXIMATE'
    : alignedOverlay
      ? (timingFailure ?? 'MISMATCH_DIMENSIONS')
      : overlayStatus;

  const hasMatchingLegacyGeometry = Boolean(
    !isOverlayRenderable &&
    !isStaticGeometryRenderable &&
    image &&
    frame?.cameraExternalId &&
    frame.sessionId &&
    geometry?.cameraExternalId === frame.cameraExternalId &&
    geometry?.sessionId === frame.sessionId,
  );

  const validatedPolygons = useMemo(
    () =>
      isStaticGeometryRenderable
        ? (staticGeometry?.zonePolygons ?? EMPTY_POLYGONS)
        : isOverlayRenderable
          ? (alignedOverlay?.zonePolygons ?? EMPTY_POLYGONS)
          : hasMatchingLegacyGeometry
            ? (geometry?.zonePolygons ?? EMPTY_POLYGONS)
            : EMPTY_POLYGONS,
    [
      isStaticGeometryRenderable,
      staticGeometry,
      isOverlayRenderable,
      alignedOverlay,
      hasMatchingLegacyGeometry,
      geometry,
    ],
  );
  const hasStaticPolygonsRendered =
    (isStaticGeometryRenderable || isOverlayRenderable) && validatedPolygons.length > 0;

  const activeDetections = useMemo(() => {
    if (
      !isOverlayRenderable ||
      !alignedOverlay ||
      alignedOverlay.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW'
    )
      return [];
    return alignedOverlay.mode === 'ppe'
      ? alignedOverlay.detections
      : alignedOverlay.zoneDetections;
  }, [isOverlayRenderable, alignedOverlay]);

  // Never retain a name by Track ID between frames. Invalidate the current
  // bitmap too if the stream stalls before the next detection arrives.
  const faceClock = useMemo(() => {
    const deadlines = activeDetections.flatMap(({ liveFace }) =>
      liveFace ? [Date.parse(liveFace.expiresAt)] : [],
    );
    const nextExpiry = () => {
      const now = Date.now();
      return deadlines.reduce(
        (first, value) => (value > now ? Math.min(first, value) : first),
        Infinity,
      );
    };
    const subscribe = (notify: () => void) => {
      let timer: number | undefined;
      const schedule = () => {
        const expiry = nextExpiry();
        if (Number.isFinite(expiry)) {
          timer = window.setTimeout(
            () => {
              schedule();
              notify();
            },
            Math.min(2_147_483_647, Math.max(1, expiry - Date.now())),
          );
        }
      };
      schedule();
      return () => window.clearTimeout(timer);
    };
    return { subscribe, nextExpiry };
  }, [activeDetections]);
  const validFrom = useSyncExternalStore(faceClock.subscribe, faceClock.nextExpiry, () => Infinity);

  const liveSuggestions = useMemo(() => {
    const names = new Map<number, string>();
    if (
      !Number.isFinite(validFrom) ||
      alignedOverlay?.syncPrecision !== 'EXACT' ||
      alignedOverlay.overlayStage !== 'TRACKED_ANALYSIS'
    )
      return names;
    const seen = new Map<number, (typeof activeDetections)[number]>();
    const regions = new Map<number, Set<string>>();
    for (const det of activeDetections) {
      const { trackId, liveFace, regionId } = det;
      if (trackId == null) continue;
      const first = seen.get(trackId);
      if (first) {
        const box = first.boundingBox;
        const other = det.boundingBox;
        const prior = regions.get(trackId);
        // Multiple Zone memberships may legitimately describe one tracked person.
        if (
          alignedOverlay.mode !== 'zone' ||
          !prior ||
          !regionId ||
          prior.has(regionId) ||
          !box ||
          !other ||
          box.x1 !== other.x1 ||
          box.y1 !== other.y1 ||
          box.x2 !== other.x2 ||
          box.y2 !== other.y2 ||
          first.liveFace?.displayName !== liveFace?.displayName ||
          first.liveFace?.expiresAt !== liveFace?.expiresAt
        ) {
          names.delete(trackId);
        } else prior.add(regionId);
        continue;
      }
      seen.set(trackId, det);
      if (regionId) regions.set(trackId, new Set([regionId]));
      if (
        !liveFace ||
        !(Date.parse(liveFace.expiresAt) >= validFrom) ||
        !liveFace.displayName.trim()
      )
        continue;
      names.set(trackId, `Face: ${liveFace.displayName.trim()}`);
    }
    return names;
  }, [activeDetections, alignedOverlay, validFrom]);

  const accessibleItems = useMemo(() => {
    if (!isOverlayRenderable || !alignedOverlay) return [];
    const announced = new Set<number>();
    return activeDetections.map((det) => {
      const suggestion = det.trackId == null ? undefined : liveSuggestions.get(det.trackId);
      let suffix = '';
      if (suggestion && det.trackId != null && !announced.has(det.trackId)) {
        announced.add(det.trackId);
        suffix = ' ' + t('ppe.rawCanvas.faceDescription', { name: det.liveFace?.displayName.trim() });
      }
      if (alignedOverlay.mode === 'zone') {
        const regionSuffix = det.regionId
          ? ` · ${t('ppe.previewCanvas.regionPrefix')}: ${det.regionId}`
          : '';
        return (
          `${t('ppe.trackLabel', { id: det.trackId ?? '?' })}${regionSuffix}: ${det.label}.` +
          suffix
        );
      }
      return formatPpeCompactLabel(det, language).accessibleSummary + suffix;
    });
  }, [isOverlayRenderable, alignedOverlay, activeDetections, t, language, liveSuggestions]);

  const isZoneMode = observationMode === 'zone' || alignedOverlay?.mode === 'zone';
  const isPreliminaryOverlay = alignedOverlay?.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW';
  const preliminaryObjects = useMemo(
    () =>
      isPreliminaryOverlay && alignedOverlay?.modelObjects
        ? filterPreliminaryModelObjects(
            alignedOverlay.modelObjects,
            showModelObjects && !isZoneMode && alignedOverlay.syncPrecision === 'EXACT',
            filterClasses,
            isZoneMode ? 'zone' : 'ppe',
          )
        : null,
    [isPreliminaryOverlay, alignedOverlay, showModelObjects, isZoneMode, filterClasses],
  );
  const matchedObjects = useMemo(() => {
    const objects = alignedOverlay?.modelObjects;
    if (!objects || isZoneMode || isPreliminaryOverlay) return null;

    if (
      alignedOverlay.syncPrecision !== 'EXACT' ||
      frame?.sequenceNumber !== alignedOverlay.sequenceNumber ||
      frame?.capturedAt !== alignedOverlay.capturedAt ||
      alignedOverlay.overlayStage !== 'TRACKED_ANALYSIS'
    )
      return null;
    return {
      ...objects,
      detections: objects.detections.filter(({ classId, className, boundingBox }) => {
        const missingHelmet = classId === 2 && className === 'NO-Hardhat';
        const item = missingHelmet
          ? 'HARD_HAT'
          : className === 'Gloves' || (classId === 6 && className === 'NO-Gloves')
            ? 'GLOVES'
            : className === 'Goggles' || (classId === 10 && className === 'NO-Goggles')
              ? 'GOGGLES'
              : null;
        const mask = classId === 11 && className === 'Mask';
        if (!item && !mask) return false;
        const x = (boundingBox.x1 + boundingBox.x2) / 2;
        const y = (boundingBox.y1 + boundingBox.y2) / 2;
        const owners = alignedOverlay.detections.filter(
          ({ boundingBox: b }) => b && x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2,
        );
        const owner = owners[0];
        if (owners.length !== 1 || !owner) return false;
        if (missingHelmet) {
          const b = owner.boundingBox;
          // Only mark the actual negative detection. A person box alone cannot locate a head.
          if (
            !b ||
            y > b.y1 + (b.y2 - b.y1) * 0.4 ||
            boundingBox.y2 - boundingBox.y1 > (b.y2 - b.y1) * 0.5
          )
            return false;
        }
        if (!item) {
          // Mask is object-only on the current preview wire. Reject whole-face boxes.
          return isCompactMask(boundingBox, owner.boundingBox);
        }
        if (className.startsWith('NO-'))
          return owner.ppeStatus[item] === 'MISSING' && owner.confirmedMissingItems?.includes(item);
        return owner.ppeStatus[item] === 'PRESENT';
      }),
    };
  }, [alignedOverlay, isZoneMode, isPreliminaryOverlay, frame?.sequenceNumber, frame?.capturedAt]);
  const trackedObjects = useMemo(() => {
    const objects = alignedOverlay?.modelObjects;
    // Small gear can move off the wearer between adjacent video frames.
    if (
      alignedOverlay?.syncPrecision !== 'EXACT' ||
      frame?.sequenceNumber !== alignedOverlay.sequenceNumber ||
      frame?.capturedAt !== alignedOverlay.capturedAt
    )
      return null;
    if (!showModelObjects || isZoneMode || isPreliminaryOverlay || !objects)
      return (
        matchedObjects && {
          ...matchedObjects,
          detections: matchedObjects.detections.filter((o) => o.className !== 'Mask'),
        }
      );
    const consistent = filterTrackedObjectConflicts(objects, alignedOverlay.detections);
    return {
      ...consistent,
      detections: consistent.detections.filter(
        (o) =>
          (o.className !== 'Mask' && o.className !== 'Goggles' && o.className !== 'Gloves') ||
          matchedObjects?.detections.includes(o),
      ),
    };
  }, [
    showModelObjects,
    isZoneMode,
    isPreliminaryOverlay,
    alignedOverlay,
    matchedObjects,
    frame?.sequenceNumber,
    frame?.capturedAt,
  ]);
  const confirmedMissingBoxes = useMemo(
    () =>
      matchedObjects
        ? {
            ...matchedObjects,
            detections: matchedObjects.detections.filter(
              (o) =>
                o.className.startsWith('NO-') &&
                (o.className === 'NO-Hardhat' ||
                  !filterClasses?.length ||
                  filterClasses.includes(o.className.slice(3))),
            ),
          }
        : null,
    [matchedObjects, filterClasses],
  );
  const accessibleModelObjects = useMemo(() => {
    if (!isOverlayRenderable) return [];
    const labels = filterModelObjectDetections(preliminaryObjects ?? trackedObjects, {
      filterClasses: isPreliminaryOverlay ? undefined : filterClasses,
      supplementalPositiveOnly: !isPreliminaryOverlay,
    }).map(
      (obj) =>
        `${formatModelObjectLabel(obj, language, !isPreliminaryOverlay)} (${Math.round(obj.confidence * 100)}%).`,
    );
    return labels.concat(
      (confirmedMissingBoxes?.detections ?? []).map((o) =>
        formatModelObjectLabel(o, language, false, true),
      ),
    );
  }, [
    confirmedMissingBoxes,
    isOverlayRenderable,
    trackedObjects,
    filterClasses,
    language,
    preliminaryObjects,
    isPreliminaryOverlay,
  ]);

  useLayoutEffect(() => {
    const overflow = nameOverflow.current;
    if (overflow) overflow.textContent = '';
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    const steady =
      isOverlayRenderable &&
      alignedOverlay?.syncPrecision === 'EXACT' &&
      // Earlier Zone payloads omit the stage. Only label offsets are retained
      // for Zone, never detection geometry or access decisions.
      (alignedOverlay.overlayStage === 'TRACKED_ANALYSIS' ||
        (alignedOverlay.mode === 'zone' && alignedOverlay.overlayStage === undefined))
        ? steadyPeople(
            alignedOverlay,
            resolvedTargetWidth,
            resolvedTargetHeight,
            paintHistory.current,
          )
        : null;
    // Raw video can outpace inference. Keep only the last edge positions,
    // never the labels or a drawable detection, during raw or preliminary frames.
    const prior = paintHistory.current;
    const gap = frame && prior ? Date.parse(frame.capturedAt) - prior.time : NaN;
    const keepEdges =
      (!alignedOverlay ||
        (isOverlayRenderable &&
          isPreliminaryOverlay &&
          alignedOverlay.mode === observationMode &&
          alignedOverlay.syncPrecision === 'EXACT' &&
          prior?.scope ===
            paintScope(alignedOverlay, resolvedTargetWidth, resolvedTargetHeight))) &&
      image &&
      frame &&
      frameMatchesBitmap &&
      prior &&
      observationMode === prior.mode &&
      prior.camera === frame.cameraExternalId &&
      prior.session === frame.sessionId &&
      prior.width === resolvedTargetWidth &&
      prior.height === resolvedTargetHeight &&
      gap >= 0 &&
      gap <= EDGE_HISTORY_MS;
    paintHistory.current = steady?.history ?? (keepEdges ? prior : null);

    if (image) {
      const targetWidth = mediaWidth(image) || width;
      const targetHeight = mediaHeight(image) || height;
      if (canvas.width !== targetWidth) canvas.width = targetWidth;
      if (canvas.height !== targetHeight) canvas.height = targetHeight;
      context.drawImage(image, 0, 0, targetWidth, targetHeight);

      if (validatedPolygons.length > 0 || (isOverlayRenderable && alignedOverlay)) {
        context.save?.();
        try {
          if (validatedPolygons.length > 0) {
            // Paint in image coordinates so object-contain and fullscreen scale pixels and geometry together.
            paintZonePolygons(context, validatedPolygons, targetWidth, targetHeight, '#38bdf8');
          }
          if (isOverlayRenderable && alignedOverlay) {
            if (isPreliminaryOverlay) {
              paintModelObjectOverlays(context, preliminaryObjects, {
                canvasWidth: targetWidth,
                canvasHeight: targetHeight,
                locale: language,
                supplementalPositiveOnly: false,
              });
            } else {
              const zone = alignedOverlay.mode === 'zone';
              if (zone) {
                paintZoneAnchors(
                  context,
                  alignedOverlay.detections,
                  alignedOverlay.zoneAnchor,
                  targetWidth,
                  targetHeight,
                );
              }
              const overlays = paintDetectionOverlays(
                context,
                steady?.detections ??
                  (zone ? alignedOverlay.zoneDetections : alignedOverlay.detections),
                alignedOverlay.mode,
                {
                  previousOffsets: steady?.previousOffsets,
                  compactTrack: !zone && compactTrack,
                  liveSuggestions,
                  canvasWidth: targetWidth,
                  canvasHeight: targetHeight,
                  locale: language,
                },
              );
              // Use the actual paint result, never the previous frame or another track.
              // The name stays readable when the warning occupies the only clear slot.
              if (overflow) {
                overflow.textContent = [...liveSuggestions]
                  .filter(([id, name]) => !overlays.some(
                    ({ trackId, badge }) => trackId === id && badge?.text.endsWith(name),
                  ))
                  .map(([id, name]) => `#${id} · ${name}`)
                  .join('  /  ');
              }
              if (steady) steady.history.offsets = labelOffsets(alignedOverlay.mode, overlays);
              if (!zone) {
                const occupiedLabels = occupiedTrackLabels(overlays);
                if (confirmedMissingBoxes)
                  paintModelObjectOverlays(context, confirmedMissingBoxes, {
                    confirmedMissing: true,
                    occupiedLabels,
                    canvasWidth: targetWidth,
                    canvasHeight: targetHeight,
                    locale: language,
                    supplementalPositiveOnly: false,
                  });
                if (trackedObjects) {
                  paintModelObjectOverlays(context, trackedObjects, {
                    occupiedLabels,
                    canvasWidth: targetWidth,
                    canvasHeight: targetHeight,
                    locale: language,
                    filterClasses,
                    supplementalPositiveOnly: true,
                  });
                }
              }
            }
          }
        } finally {
          context.restore?.();
        }
      }
    } else {
      context.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, [
    image,
    liveSuggestions,
    compactTrack,
    frame,
    frameMatchesBitmap,
    resolvedTargetWidth,
    resolvedTargetHeight,
    width,
    height,
    validatedPolygons,
    alignedOverlay,
    isOverlayRenderable,
    observationMode,
    confirmedMissingBoxes,
    trackedObjects,
    filterClasses,
    language,
    preliminaryObjects,
    isPreliminaryOverlay,
  ]);

  const effectiveMode = alignedOverlay?.mode ?? observationMode;
  const showZoneLegend = effectiveMode === 'zone' && validatedPolygons.length > 0;
  const showZoneAnchorHelp =
    isOverlayRenderable &&
    !isPreliminaryOverlay &&
    alignedOverlay?.mode === 'zone' &&
    alignedOverlay.detections.length > 0;

  const baseAriaLabel = isOverlayRenderable
    ? t('ppe.rawCanvas.alignedAriaLabel')
    : t('ppe.rawCanvas.ariaLabel');

  return (
    <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
      {isOverlayRenderable && liveSuggestions.size > 0 && (
        <span className="pointer-events-none absolute right-2 top-2 z-10 max-w-[75%] rounded bg-black/80 px-2 py-1 text-xs text-white">
          <span ref={nameOverflow} aria-hidden="true" className="block break-words font-semibold empty:hidden" />
          {t('ppe.rawCanvas.faceStatus')}
        </span>
      )}
      {showZoneLegend && (
        <span className="pointer-events-none absolute bottom-2 left-2 z-10 max-w-[calc(100%-1rem)] rounded bg-slate-950/80 px-2 py-1 text-xs text-slate-200">
          <span className="block">{t('ppe.previewCanvas.observationBoundaries')}</span>
          {showZoneAnchorHelp && alignedOverlay && (
            <span className="block max-w-sm">
              {t(
                alignedOverlay.zoneAnchor === 'BOX_CENTER'
                  ? 'ppe.previewCanvas.zoneAnchorHelpBoxCenter'
                  : 'ppe.previewCanvas.zoneAnchorHelp',
              )}
            </span>
          )}
        </span>
      )}
      <canvas
        ref={canvasRef}
        data-testid="raw-camera-media-canvas"
        className={className}
        role="img"
        aria-label={
          validatedPolygons.length > 0
            ? `${baseAriaLabel}. ${t('ppe.rawCanvas.configuredRegions', { count: validatedPolygons.length })}`
            : baseAriaLabel
        }
        data-media-camera={frame?.cameraExternalId ?? undefined}
        data-overlay-stage={isOverlayRenderable ? alignedOverlay?.overlayStage : undefined}
        data-media-session={frame?.sessionId ?? undefined}
        data-media-sequence={frame?.sequenceNumber ?? undefined}
        data-media-captured-at={frame?.capturedAt ?? undefined}
        data-overlay-state={
          effectiveOverlayStatus ? effectiveOverlayStatus.toLowerCase() : undefined
        }
        data-overlay-precision={
          isOverlayRenderable && alignedOverlay
            ? alignedOverlay.syncPrecision.toLowerCase()
            : undefined
        }
        data-static-geometry-state={hasStaticPolygonsRendered ? 'rendered' : undefined}
      />
      {isOverlayRenderable && (
        <ul className="sr-only" aria-label={t('ppe.previewCanvas.currentFrameObservationsAria')}>
          {accessibleItems.map((summary, idx) => (
            <li key={`${idx}-${summary}`}>{summary}</li>
          ))}
          {accessibleModelObjects.map((summary, idx) => (
            <li key={`model-obj-${idx}-${summary}`}>{summary}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
