import { mediaWidth, mediaHeight } from './cameraMediaImage';
import type {
  CameraMediaFrame,
  CameraPreviewFrame,
  CameraPreviewZoneAnchor,
} from '@smartsite/contracts/camera-preview';
import type {
  ScopedDecodedPreview,
  ScopedPreviewDetection,
  ScopedRealtimePreview,
} from './scopedRealtimePreview';
import type { ScopedMediaStatus, UseScopedCameraMediaResult } from './useScopedCameraMedia';
import type { ScopedPreviewStatus } from './useScopedCameraPreview';
import type { CameraPresentationOverlay } from './matchedCameraPresentation';

/**
 * Tight maximum lag allowed for moving person / PPE / zone-event boxes over live video.
 * Larger motion offsets withhold moving boxes while keeping continuous raw video and
 * static validated zone geometry active.
 */
export const DEFAULT_MAX_MOVING_OVERLAY_LAG_MS = 250;
export const MAX_EXACT_LIVE_BUFFER_MS = 750;
// Only exact, tracked JPEGs can bridge a slow detector cycle. Approximate boxes stay at 250 ms.
export const MAX_TRACKED_PERSON_BUFFER_MS = 1200;

/**
 * Maximum minor capture-timestamp lead before rejecting an analyzed preview as
 * materially ahead of the currently displayed raw live frame.
 */
export const DEFAULT_MAX_PREVIEW_AHEAD_MS = 50;

/** Static validated zone geometry cannot outlive the 5s analyzed preview TTL. */
export const DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS = 5000;

/** Raw live media transport thumbnails frames above 640px while preserving aspect ratio. */
export const LIVE_MEDIA_THUMBNAIL_MAX_EDGE = 640;

const NON_NEGATIVE_SEQUENCE_RE = /^(0|[1-9][0-9]{0,18})$/;

export type LiveOverlaySyncPrecision = 'EXACT' | 'APPROXIMATE';

export type LiveOverlayAlignmentReason =
  | 'ALIGNED_EXACT'
  | 'ALIGNED_APPROXIMATE'
  | 'PAUSED'
  | 'RAW_NOT_READY'
  | 'ACCESS_RESTRICTED'
  | 'CONNECTING'
  | 'UNAVAILABLE'
  | 'UNSUPPORTED_SOURCE'
  | 'MISMATCH_CAMERA'
  | 'MISMATCH_SESSION'
  | 'MISMATCH_DIMENSIONS'
  | 'STALE_GEOMETRY_REVISION'
  | 'REGRESSING_SEQUENCE'
  | 'PREVIEW_AHEAD_OF_RAW'
  | 'STALE_TIME_ALIGNMENT';

/** The transport retains exact evidence for longer than live playback can wait. */
export function forLivePlayback(media: UseScopedCameraMediaResult): UseScopedCameraMediaResult {
  const latest = media.frame;
  const paired = media.matchedPresentation?.frame;
  if (!paired || !latest) return media;
  const lag = Date.parse(latest.capturedAt) - Date.parse(paired.capturedAt);
  if (
    paired.sessionId === latest.sessionId &&
    paired.cameraExternalId === latest.cameraExternalId &&
    paired.width === latest.width &&
    paired.height === latest.height &&
    lag >= 0 &&
    lag <=
      Math.min(
        MAX_TRACKED_PERSON_BUFFER_MS,
        media.matchedPresentation?.livePairBudgetMs ?? DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
      )
  )
    return media;
  return { ...media, matchedPresentation: null };
}

/** A late overlay must not interrupt healthy video from the same camera and session. */
export function selectLivePixels(
  media: UseScopedCameraMediaResult,
  cameraExternalId: string,
  alignment: LiveOverlayAlignmentResult,
  showAligned: boolean,
) {
  if (alignment.status === 'ACCESS_RESTRICTED') return null;
  const latePair =
    media.matchedPresentation &&
    (alignment.status === 'STALE_TIME_ALIGNMENT' || alignment.status === 'PREVIEW_AHEAD_OF_RAW') &&
    media.matchedPresentation.frame.sessionId === media.frame?.sessionId &&
    media.matchedPresentation.frame.cameraExternalId === cameraExternalId;
  if (alignment.status === 'STALE_GEOMETRY_REVISION' || latePair) {
    return media.status === 'LIVE' &&
      media.errorStatus === null &&
      media.frame?.cameraExternalId === cameraExternalId
      ? media
      : null;
  }
  if (!media.matchedPresentation) return media;
  return showAligned ? media.matchedPresentation : null;
}

export interface AuthoritativeActiveRegionVersion {
  regionId: string;
  geometryVersion: number;
}

export interface ValidatedStaticZoneGeometry {
  cameraExternalId: string;
  sessionId: string;
  width: number;
  height: number;
  zonePolygons: CameraPreviewFrame['zonePolygons'];
}

/** Pixel-free candidate metadata retained briefly per capture session to prefer exact matches. */
export type LiveOverlayCandidateFrame = Pick<
  ScopedRealtimePreview,
  | 'cameraExternalId'
  | 'sessionId'
  | 'sequenceNumber'
  | 'capturedAt'
  | 'width'
  | 'height'
  | 'zoneAnchor'
  | 'zonePolygons'
  | 'detections'
  | 'zoneDetections'
  | 'modelObjects'
> & { overlayStage?: CameraPresentationOverlay['overlayStage'] };

export interface AlignedLiveOverlayPayload {
  overlayStage?: CameraPresentationOverlay['overlayStage'];
  mode: 'ppe' | 'zone';
  syncPrecision: LiveOverlaySyncPrecision;
  cameraExternalId: string;
  sessionId: string;
  sequenceNumber: string;
  capturedAt: string;
  width: number;
  height: number;
  timeDeltaMs: number;
  signedLagMs?: number;
  zoneAnchor: CameraPreviewZoneAnchor;
  zonePolygons: CameraPreviewFrame['zonePolygons'];
  detections: readonly ScopedPreviewDetection[];
  zoneDetections: readonly ScopedPreviewDetection[];
  modelObjects?: ScopedRealtimePreview['modelObjects'];
}

export type LiveOverlayAlignmentResult =
  | {
      status: 'ALIGNED_EXACT';
      overlay: AlignedLiveOverlayPayload & { syncPrecision: 'EXACT' };
      staticGeometry: ValidatedStaticZoneGeometry;
      timeDeltaMs: 0;
      signedLagMs: 0;
    }
  | {
      status: 'ALIGNED_APPROXIMATE';
      overlay: AlignedLiveOverlayPayload & { syncPrecision: 'APPROXIMATE' };
      staticGeometry: ValidatedStaticZoneGeometry;
      timeDeltaMs: number;
      signedLagMs: number;
    }
  | {
      status: 'STALE_TIME_ALIGNMENT' | 'PREVIEW_AHEAD_OF_RAW';
      overlay: null;
      staticGeometry: ValidatedStaticZoneGeometry | null;
      timeDeltaMs?: number;
      signedLagMs?: number;
    }
  | {
      status: Exclude<
        LiveOverlayAlignmentReason,
        'ALIGNED_EXACT' | 'ALIGNED_APPROXIMATE' | 'STALE_TIME_ALIGNMENT' | 'PREVIEW_AHEAD_OF_RAW'
      >;
      overlay: null;
      staticGeometry: null;
      timeDeltaMs?: number;
      signedLagMs?: number;
    };

export type LiveRawFrameMetadata = Partial<
  Pick<
    CameraMediaFrame,
    'cameraExternalId' | 'sessionId' | 'sequenceNumber' | 'capturedAt' | 'width' | 'height'
  >
>;

export interface LiveOverlayAlignmentInput {
  aiPaused: boolean;
  observationMode: 'ppe' | 'zone';
  expectedCameraExternalId?: string | null;
  rawStatus: ScopedMediaStatus;
  rawImage: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'> | ImageBitmap | null;
  rawFrame: LiveRawFrameMetadata | null;
  preview: ScopedDecodedPreview | null;
  /** Optional pixel-free canonical overlay-metadata packet from the multiplexed stream. */
  overlayMetadata?: LiveOverlayCandidateFrame | null;
  candidatePreviews?: readonly LiveOverlayCandidateFrame[];
  previousPreviewSequence?: bigint | null;
  previewSequenceRegressed?: boolean;
  previewStatus?: ScopedPreviewStatus;
  previewSourceKind: 'LIVE' | 'REPLAY' | null;
  previewErrorStatus: number | null;
  previewIsLoading: boolean;
  maxMovingLagMs?: number;
  maxPreviewAheadMs?: number;
  maxStaticGeometryAgeMs?: number;
  /**
   * When false, disables approximate (<=250ms) moving-box fallback so moving overlays
   * require an exact sequenceNumber + capturedAt match (still preserving static zone geometry).
   */
  allowApproximate?: boolean;
  /**
   * When true, unconditionally withholds moving overlays (e.g. raw-video fallback when
   * no fresh exact buffered pair exists) while preserving validated static zone geometry.
   */
  forbidMovingOverlay?: boolean;
  /** Authoritative active Backend regions (id + version) when known for this camera scope. */
  authoritativeRegions?: readonly AuthoritativeActiveRegionVersion[] | null;
  /** True when camera config revision advanced or worker reports stale/pending/rejected revision. */
  geometryRevisionStale?: boolean;
}

export function zonePolygonsRevisionSignature(
  zonePolygons: CameraPreviewFrame['zonePolygons'],
): string {
  if (!zonePolygons.length) return '';
  return zonePolygons
    .map((polygon) => `${polygon.regionId.trim().toLowerCase()}:${polygon.geometryVersion}`)
    .sort()
    .join('|');
}

/** Earlier counts are useful only while the same camera view is still under analysis. */
export function matchesTrackingContext(
  tracked: CameraPresentationOverlay,
  current: Pick<
    AlignedLiveOverlayPayload,
    'cameraExternalId' | 'sessionId' | 'zoneAnchor' | 'zonePolygons'
  >,
): boolean {
  return (
    tracked.overlayStage !== 'PRELIMINARY_OBJECT_PREVIEW' &&
    tracked.cameraExternalId === current.cameraExternalId &&
    tracked.sessionId === current.sessionId &&
    tracked.zoneAnchor === current.zoneAnchor &&
    zonePolygonsRevisionSignature(tracked.zonePolygons) ===
      zonePolygonsRevisionSignature(current.zonePolygons)
  );
}

function areZonePolygonsAuthoritative(
  zonePolygons: CameraPreviewFrame['zonePolygons'],
  authoritativeRegions: readonly AuthoritativeActiveRegionVersion[],
): boolean {
  const versionByRegionId = new Map<string, number>();
  for (const region of authoritativeRegions) {
    versionByRegionId.set(region.regionId.trim().toLowerCase(), region.geometryVersion);
  }
  for (const polygon of zonePolygons) {
    const expectedVersion = versionByRegionId.get(polygon.regionId.trim().toLowerCase());
    if (expectedVersion === undefined || expectedVersion !== polygon.geometryVersion) {
      return false;
    }
  }
  return true;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

export function parseNonNegativeSequence(value: unknown): bigint | null {
  if (typeof value !== 'string' || !NON_NEGATIVE_SEQUENCE_RE.test(value)) {
    return null;
  }
  return BigInt(value);
}

/**
 * Verifies that raw live media dimensions and analyzed preview dimensions represent
 * the same uncropped coordinate space.
 *
 * smartsite-ai encodes raw live frames with PIL `thumbnail((640, 640))` and analyzed
 * previews with `thumbnail((1280, 1280))` using NORMALIZED_0_1 coordinates:
 * - When preview fits within 640x640, dimensions MUST match identically.
 * - When preview exceeds 640px, raw MUST sit on the 640px major-axis thumbnail boundary
 *   with the same orientation and minor axis within <=1px of proportional scaling.
 */
export function areLiveOverlayDimensionsAligned(
  rawWidth: number,
  rawHeight: number,
  previewWidth: number,
  previewHeight: number,
): boolean {
  if (
    !isPositiveInteger(rawWidth) ||
    !isPositiveInteger(rawHeight) ||
    !isPositiveInteger(previewWidth) ||
    !isPositiveInteger(previewHeight)
  ) {
    return false;
  }

  if (rawWidth > LIVE_MEDIA_THUMBNAIL_MAX_EDGE || rawHeight > LIVE_MEDIA_THUMBNAIL_MAX_EDGE) {
    return false;
  }

  if (
    previewWidth <= LIVE_MEDIA_THUMBNAIL_MAX_EDGE &&
    previewHeight <= LIVE_MEDIA_THUMBNAIL_MAX_EDGE
  ) {
    return rawWidth === previewWidth && rawHeight === previewHeight;
  }

  if (previewWidth >= previewHeight) {
    if (rawWidth !== LIVE_MEDIA_THUMBNAIL_MAX_EDGE) return false;
    const expectedMinor = (LIVE_MEDIA_THUMBNAIL_MAX_EDGE * previewHeight) / previewWidth;
    return Math.abs(rawHeight - expectedMinor) <= 1;
  }

  if (rawHeight !== LIVE_MEDIA_THUMBNAIL_MAX_EDGE) return false;
  const expectedMinor = (LIVE_MEDIA_THUMBNAIL_MAX_EDGE * previewWidth) / previewHeight;
  return Math.abs(rawWidth - expectedMinor) <= 1;
}

function toAlignedPayload(
  candidate: LiveOverlayCandidateFrame,
  mode: 'ppe' | 'zone',
  syncPrecision: LiveOverlaySyncPrecision,
  timeDeltaMs: number,
  signedLagMs: number,
): AlignedLiveOverlayPayload {
  return {
    mode,
    ...(candidate.overlayStage ? { overlayStage: candidate.overlayStage } : {}),
    syncPrecision,
    cameraExternalId: candidate.cameraExternalId,
    sessionId: candidate.sessionId,
    sequenceNumber: candidate.sequenceNumber,
    capturedAt: candidate.capturedAt,
    width: candidate.width,
    height: candidate.height,
    timeDeltaMs,
    signedLagMs,
    zoneAnchor: candidate.zoneAnchor ?? 'BOTTOM_CENTER',
    zonePolygons: candidate.zonePolygons,
    detections: candidate.detections,
    zoneDetections: candidate.zoneDetections,
    ...(candidate.modelObjects ? { modelObjects: candidate.modelObjects } : {}),
  };
}

/**
 * Pure two-layer fail-closed gate for smooth live video overlays:
 * 1. Static validated zone geometry stays rendered whenever camera, session, LIVE source,
 *    uncropped dimensions, and non-regressing preview sequence are proven.
 * 2. Moving person / PPE / zone-event overlays require EITHER:
 *    - Exact capture sequence + timestamp match (`ALIGNED_EXACT`, preferred when available), OR
 *    - Short measured lag (`-maxPreviewAheadMs <= raw - preview <= maxMovingLagMs`, default -50ms..+250ms,
 *      labeled strictly `ALIGNED_APPROXIMATE`, never exact).
 */
export function resolveLiveOverlayAlignment(
  input: LiveOverlayAlignmentInput,
): LiveOverlayAlignmentResult {
  const {
    aiPaused,
    observationMode,
    expectedCameraExternalId,
    rawStatus,
    rawImage,
    rawFrame,
    preview,
    overlayMetadata = null,
    candidatePreviews,
    previousPreviewSequence,
    previewSequenceRegressed = false,
    previewStatus,
    previewSourceKind,
    previewErrorStatus,
    previewIsLoading,
    maxMovingLagMs = DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
    maxPreviewAheadMs = DEFAULT_MAX_PREVIEW_AHEAD_MS,
    maxStaticGeometryAgeMs = DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS,
    allowApproximate = true,
    forbidMovingOverlay = false,
    authoritativeRegions,
    geometryRevisionStale = false,
  } = input;

  if (aiPaused) {
    return { status: 'PAUSED', overlay: null, staticGeometry: null };
  }

  if (rawStatus !== 'LIVE' || !rawImage || !rawFrame) {
    return { status: 'RAW_NOT_READY', overlay: null, staticGeometry: null };
  }

  if (previewErrorStatus === 401 || previewErrorStatus === 403 || previewErrorStatus === 404) {
    return { status: 'ACCESS_RESTRICTED', overlay: null, staticGeometry: null };
  }

  if (previewSourceKind === 'REPLAY' || previewStatus === 'REPLAY') {
    return { status: 'UNSUPPORTED_SOURCE', overlay: null, staticGeometry: null };
  }

  const previewFrame = overlayMetadata ?? preview?.frame ?? null;
  const previewImage = overlayMetadata ? null : (preview?.image ?? null);

  if (!previewFrame) {
    if (previewIsLoading || previewStatus === 'CONNECTING') {
      return { status: 'CONNECTING', overlay: null, staticGeometry: null };
    }
    return { status: 'UNAVAILABLE', overlay: null, staticGeometry: null };
  }

  if (previewSourceKind !== 'LIVE') {
    return { status: 'UNSUPPORTED_SOURCE', overlay: null, staticGeometry: null };
  }

  if (previewStatus && previewStatus !== 'LIVE') {
    return {
      status: previewStatus === 'CONNECTING' ? 'CONNECTING' : 'UNAVAILABLE',
      overlay: null,
      staticGeometry: null,
    };
  }

  // 1. Same camera identity
  const rawCameraId = rawFrame.cameraExternalId;
  const previewCameraId = previewFrame.cameraExternalId;
  if (
    !rawCameraId ||
    !previewCameraId ||
    rawCameraId !== previewCameraId ||
    (expectedCameraExternalId &&
      (rawCameraId !== expectedCameraExternalId || previewCameraId !== expectedCameraExternalId))
  ) {
    return { status: 'MISMATCH_CAMERA', overlay: null, staticGeometry: null };
  }

  // 2. Same capture session identity
  if (
    !rawFrame.sessionId ||
    !previewFrame.sessionId ||
    rawFrame.sessionId !== previewFrame.sessionId
  ) {
    return { status: 'MISMATCH_SESSION', overlay: null, staticGeometry: null };
  }

  // 3. Proven frame & bitmap dimensions
  if (
    !isPositiveInteger(rawFrame.width) ||
    !isPositiveInteger(rawFrame.height) ||
    !isPositiveInteger(previewFrame.width) ||
    !isPositiveInteger(previewFrame.height)
  ) {
    return { status: 'MISMATCH_DIMENSIONS', overlay: null, staticGeometry: null };
  }

  if (mediaWidth(rawImage) !== rawFrame.width || mediaHeight(rawImage) !== rawFrame.height) {
    return { status: 'MISMATCH_DIMENSIONS', overlay: null, staticGeometry: null };
  }

  if (
    previewImage &&
    (mediaWidth(previewImage) > 0 || mediaHeight(previewImage) > 0) &&
    (mediaWidth(previewImage) !== previewFrame.width ||
      mediaHeight(previewImage) !== previewFrame.height)
  ) {
    return { status: 'MISMATCH_DIMENSIONS', overlay: null, staticGeometry: null };
  }

  if (
    !areLiveOverlayDimensionsAligned(
      rawFrame.width,
      rawFrame.height,
      previewFrame.width,
      previewFrame.height,
    )
  ) {
    return { status: 'MISMATCH_DIMENSIONS', overlay: null, staticGeometry: null };
  }

  // 3b. Fail closed on stale configuration/geometry revision (withholds both static polygons & moving boxes)
  if (
    geometryRevisionStale ||
    (authoritativeRegions !== undefined &&
      authoritativeRegions !== null &&
      !areZonePolygonsAuthoritative(previewFrame.zonePolygons, authoritativeRegions))
  ) {
    return { status: 'STALE_GEOMETRY_REVISION', overlay: null, staticGeometry: null };
  }

  // 4. Valid monotonic capture sequence numbers & consistent timestamps
  const rawSeq = parseNonNegativeSequence(rawFrame.sequenceNumber);
  const previewSeq = parseNonNegativeSequence(previewFrame.sequenceNumber);
  if (rawSeq === null || previewSeq === null) {
    return { status: 'REGRESSING_SEQUENCE', overlay: null, staticGeometry: null };
  }

  if (
    previewSequenceRegressed ||
    (previousPreviewSequence !== undefined &&
      previousPreviewSequence !== null &&
      previewSeq < previousPreviewSequence)
  ) {
    return { status: 'REGRESSING_SEQUENCE', overlay: null, staticGeometry: null };
  }

  const rawCapturedMs = rawFrame.capturedAt ? Date.parse(rawFrame.capturedAt) : Number.NaN;
  const previewCapturedMs = previewFrame.capturedAt
    ? Date.parse(previewFrame.capturedAt)
    : Number.NaN;
  if (!Number.isFinite(rawCapturedMs) || !Number.isFinite(previewCapturedMs)) {
    return { status: 'STALE_TIME_ALIGNMENT', overlay: null, staticGeometry: null };
  }

  // Reject contradictory sequence vs capture-timestamp ordering on the same capture owner
  if (
    (previewSeq === rawSeq && previewCapturedMs !== rawCapturedMs) ||
    (previewSeq < rawSeq && previewCapturedMs > rawCapturedMs) ||
    (previewSeq > rawSeq && previewCapturedMs < rawCapturedMs)
  ) {
    return { status: 'REGRESSING_SEQUENCE', overlay: null, staticGeometry: null };
  }

  const signedLagMs = rawCapturedMs - previewCapturedMs;
  const absDeltaMs = Math.abs(signedLagMs);

  // Layer 1: Static validated zone geometry (valid within preview TTL even if moving boxes pause)
  const staticGeometry: ValidatedStaticZoneGeometry | null =
    Number.isFinite(maxStaticGeometryAgeMs) &&
    maxStaticGeometryAgeMs >= 0 &&
    absDeltaMs <= maxStaticGeometryAgeMs
      ? {
          cameraExternalId: previewFrame.cameraExternalId,
          sessionId: previewFrame.sessionId,
          width: previewFrame.width,
          height: previewFrame.height,
          zonePolygons: previewFrame.zonePolygons,
        }
      : null;

  // Unmatched raw-video fallback: keep static validated zone geometry, never draw moving boxes.
  if (forbidMovingOverlay) {
    return {
      status:
        !Number.isFinite(maxPreviewAheadMs) ||
        maxPreviewAheadMs < 0 ||
        signedLagMs < -maxPreviewAheadMs
          ? 'PREVIEW_AHEAD_OF_RAW'
          : 'STALE_TIME_ALIGNMENT',
      overlay: null,
      staticGeometry,
      timeDeltaMs: absDeltaMs,
      signedLagMs,
    };
  }

  // Layer 2, Priority 1: Prefer exact same capture sequence & timestamp where available,
  // never resurrecting a superseded geometry revision from older cached candidates.
  const latestGeometrySignature = zonePolygonsRevisionSignature(previewFrame.zonePolygons);
  const exactPool: readonly LiveOverlayCandidateFrame[] = candidatePreviews?.length
    ? [...candidatePreviews, previewFrame]
    : [previewFrame];

  for (let i = exactPool.length - 1; i >= 0; i--) {
    const candidate = exactPool[i];
    if (!candidate) continue;
    if (
      candidate.cameraExternalId !== rawCameraId ||
      candidate.sessionId !== rawFrame.sessionId ||
      zonePolygonsRevisionSignature(candidate.zonePolygons) !== latestGeometrySignature ||
      !areLiveOverlayDimensionsAligned(
        rawFrame.width,
        rawFrame.height,
        candidate.width,
        candidate.height,
      )
    ) {
      continue;
    }
    const candidateSeq = parseNonNegativeSequence(candidate.sequenceNumber);
    const candidateCapturedMs = Date.parse(candidate.capturedAt);
    if (
      candidateSeq !== null &&
      candidateSeq === rawSeq &&
      candidateSeq <= previewSeq &&
      Number.isFinite(candidateCapturedMs) &&
      candidateCapturedMs === rawCapturedMs
    ) {
      const exactStaticGeometry: ValidatedStaticZoneGeometry = {
        cameraExternalId: candidate.cameraExternalId,
        sessionId: candidate.sessionId,
        width: candidate.width,
        height: candidate.height,
        zonePolygons: candidate.zonePolygons,
      };
      return {
        status: 'ALIGNED_EXACT',
        overlay: toAlignedPayload(
          candidate,
          observationMode,
          'EXACT',
          0,
          0,
        ) as AlignedLiveOverlayPayload & {
          syncPrecision: 'EXACT';
        },
        staticGeometry: exactStaticGeometry,
        timeDeltaMs: 0,
        signedLagMs: 0,
      };
    }
  }

  // Layer 2, Priority 2: Reject preview timestamps materially ahead of raw
  if (
    !Number.isFinite(maxPreviewAheadMs) ||
    maxPreviewAheadMs < 0 ||
    signedLagMs < -maxPreviewAheadMs
  ) {
    return {
      status: 'PREVIEW_AHEAD_OF_RAW',
      overlay: null,
      staticGeometry,
      timeDeltaMs: absDeltaMs,
      signedLagMs,
    };
  }

  // Layer 2, Priority 3: Reject moving boxes past the short motion synchronization window
  // or whenever exact-only alignment is enforced (never fall back to approximate moving boxes).
  if (
    !allowApproximate ||
    !Number.isFinite(maxMovingLagMs) ||
    maxMovingLagMs < 0 ||
    signedLagMs > maxMovingLagMs ||
    !staticGeometry
  ) {
    return {
      status: 'STALE_TIME_ALIGNMENT',
      overlay: null,
      staticGeometry,
      timeDeltaMs: absDeltaMs,
      signedLagMs,
    };
  }

  // Short measured synchronization window (never labeled as exact)
  return {
    status: 'ALIGNED_APPROXIMATE',
    overlay: toAlignedPayload(
      previewFrame,
      observationMode,
      'APPROXIMATE',
      absDeltaMs,
      signedLagMs,
    ) as AlignedLiveOverlayPayload & { syncPrecision: 'APPROXIMATE' },
    staticGeometry,
    timeDeltaMs: absDeltaMs,
    signedLagMs,
  };
}
