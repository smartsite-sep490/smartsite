import { mediaWidth, mediaHeight, type CameraMediaImage } from './cameraMediaImage';
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { CameraMediaFrame, CameraPreviewFrame } from '@smartsite/contracts/camera-preview';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import {
  paintDetectionOverlays,
  paintModelObjectOverlays,
  paintZoneAnchors,
  paintZonePolygons,
} from './canvasOverlayPainter';
import {
  areLiveOverlayDimensionsAligned,
  type AlignedLiveOverlayPayload,
  type LiveOverlayAlignmentReason,
  type ValidatedStaticZoneGeometry,
} from './liveOverlayAlignment';
import { formatPpeCompactLabel, type OverlayLabelLocale } from './overlayLayoutUtils';
import { registerRawCameraMediaCanvasCatalog } from './raw-camera-media-canvas-catalog';
import { registerScopedPreviewCanvasCatalog } from './scoped-preview-canvas-catalog';
import {
  filterModelObjectDetections,
  filterPreliminaryModelObjects,
  formatModelObjectLabel,
} from './scopedRealtimePreview';

registerRawCameraMediaCanvasCatalog();
registerScopedPreviewCanvasCatalog();

const EMPTY_POLYGONS: CameraPreviewFrame['zonePolygons'] = [];

export type RawCameraMediaLineage = Pick<
  CameraMediaFrame,
  'cameraExternalId' | 'sessionId' | 'sequenceNumber' | 'capturedAt'
> &
  Partial<Pick<CameraMediaFrame, 'width' | 'height'>>;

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

  const resolvedTargetWidth = image ? mediaWidth(image) || width : width;
  const resolvedTargetHeight = image ? mediaHeight(image) || height : height;
  const frameMatchesBitmap =
    (frame?.width === undefined || resolvedTargetWidth === frame.width) &&
    (frame?.height === undefined || resolvedTargetHeight === frame.height);

  const isOverlayRenderable = Boolean(
    image &&
    alignedOverlay &&
    frame?.cameraExternalId &&
    frame.sessionId &&
    frameMatchesBitmap &&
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
      ? 'MISMATCH_DIMENSIONS'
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
      names.set(
        trackId,
        (language === 'vi' ? 'Gợi ý: ' : 'Suggested: ') + liveFace.displayName.trim(),
      );
    }
    return names;
  }, [activeDetections, alignedOverlay, language, validFrom]);

  const accessibleItems = useMemo(() => {
    if (!isOverlayRenderable || !alignedOverlay) return [];
    return activeDetections.map((det) => {
      const suggestion = det.trackId == null ? undefined : liveSuggestions.get(det.trackId);
      const suffix = suggestion ? ' ' + suggestion + '.' : '';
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
            showModelObjects && !isZoneMode,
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
          const b = owner.boundingBox;
          return (
            !!b &&
            y < b.y1 + (b.y2 - b.y1) * 0.5 &&
            boundingBox.y2 - boundingBox.y1 <= (b.y2 - b.y1) * 0.35
          );
        }
        if (className.startsWith('NO-'))
          return owner.ppeStatus[item] === 'MISSING' && owner.confirmedMissingItems?.includes(item);
        return owner.ppeStatus[item] === 'PRESENT';
      }),
    };
  }, [alignedOverlay, isZoneMode, isPreliminaryOverlay, frame?.sequenceNumber, frame?.capturedAt]);
  const trackedObjects = useMemo(() => {
    const objects = alignedOverlay?.modelObjects;
    if (!showModelObjects || isZoneMode || isPreliminaryOverlay || !objects)
      return (
        matchedObjects && {
          ...matchedObjects,
          detections: matchedObjects.detections.filter((o) => o.className !== 'Mask'),
        }
      );
    return {
      ...objects,
      detections: objects.detections.filter(
        (o) =>
          (o.className !== 'Mask' && o.className !== 'Goggles' && o.className !== 'Gloves') ||
          matchedObjects?.detections.includes(o),
      ),
    };
  }, [showModelObjects, isZoneMode, isPreliminaryOverlay, alignedOverlay, matchedObjects]);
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
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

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
            } else if (alignedOverlay.mode === 'zone') {
              paintZoneAnchors(
                context,
                alignedOverlay.detections,
                alignedOverlay.zoneAnchor,
                targetWidth,
                targetHeight,
              );
              paintDetectionOverlays(context, alignedOverlay.zoneDetections, 'zone', {
                liveSuggestions,
                canvasWidth: targetWidth,
                canvasHeight: targetHeight,
                locale: language,
              });
            } else {
              paintDetectionOverlays(context, alignedOverlay.detections, 'ppe', {
                liveSuggestions,
                compactTrack,
                canvasWidth: targetWidth,
                canvasHeight: targetHeight,
                locale: language,
              });
              if (confirmedMissingBoxes)
                paintModelObjectOverlays(context, confirmedMissingBoxes, {
                  confirmedMissing: true,
                  canvasWidth: targetWidth,
                  canvasHeight: targetHeight,
                  locale: language,
                  supplementalPositiveOnly: false,
                });
              if (trackedObjects) {
                paintModelObjectOverlays(context, trackedObjects, {
                  canvasWidth: targetWidth,
                  canvasHeight: targetHeight,
                  locale: language,
                  filterClasses,
                  supplementalPositiveOnly: true,
                });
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
    isOverlayRenderable && !isPreliminaryOverlay && alignedOverlay?.mode === 'zone';

  const baseAriaLabel = isOverlayRenderable
    ? t('ppe.rawCanvas.alignedAriaLabel')
    : t('ppe.rawCanvas.ariaLabel');

  return (
    <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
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
