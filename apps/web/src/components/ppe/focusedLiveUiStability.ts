import type {
  LiveOverlayAlignmentReason,
  LiveOverlayAlignmentResult,
  ValidatedStaticZoneGeometry,
} from '../cameras/liveOverlayAlignment';
import {
  DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS,
  zonePolygonsRevisionSignature,
} from '../cameras/liveOverlayAlignment';
import type { ScopedMediaStatus } from '../cameras/useScopedCameraMedia';

/**
 * Bounded wall-clock grace windows (starting when a live inter-frame gap begins)
 * for stabilizing FocusedCameraMedia header badges, people telemetry, and live hints
 * across brief 1–3 Hz AI inter-frame gaps.
 *
 * IMPORTANT:
 * - Never used for canvas pixels, moving boxes, Face names, RecentPpe badges, or Evidence
 *   drawer snapshots (all of those clear immediately at 0 ms whenever exact alignment or
 *   frame validity ends).
 * - Never delays access (401/403/404), rate-limit (429), geometry (409), offline/UNAVAILABLE/
 *   HALTED, aiPaused, or session/camera/dimension mismatch states (all bypass at 0 ms).
 */
export const LIVE_EMPTY_SCENE_GRACE_MS = 2400;
export const LIVE_ACTIVE_PEOPLE_GRACE_MS = 1800;
export const LIVE_TRACKING_PENDING_GRACE_MS = 1500;
/**
 * Short UI rebuffer grace ONLY for an error-free post-live STALLED tick (e.g., cached
 * opener JPEG hitting its 2 s capture TTL right before the next live JPEG finishes decoding).
 * Canvas pixels and all overlays still clear at 0 ms; only the rose "Camera source unavailable"
 * flash and Retry overlay wait briefly before appearing.
 */
export const LIVE_STALLED_REBUFFER_GRACE_MS = 450;

/** Independent capture-clock upper bounds so clock jumps or background throttling expire immediately. */
export const LIVE_EMPTY_SCENE_CAPTURE_GAP_MS = 3000;
export const LIVE_ACTIVE_PEOPLE_CAPTURE_GAP_MS = 2200;
export const LIVE_TRACKING_PENDING_CAPTURE_GAP_MS = 1800;

export type StabilizedPeopleState =
  | { kind: 'ACTIVE_COUNT'; count: number }
  | { kind: 'ZERO_CLEAR_FRAME' };

export type LiveUiContinuitySnapshot =
  | {
      kind: 'SYNCED';
      baseScopeKey: string;
      scopeKey: string;
      sequenceNumber: string;
      geometrySignature: string;
      capturedMs: number;
      graceMs: number;
      maxCaptureGapMs: number;
      peopleState: StabilizedPeopleState;
      isPreliminaryWithTracked: boolean;
    }
  | {
      kind: 'TRACKING_PENDING';
      baseScopeKey: string;
      scopeKey: string;
      sequenceNumber: string;
      geometrySignature: string;
      capturedMs: number;
      graceMs: number;
      maxCaptureGapMs: number;
    };

export interface LiveUiContinuityCandidateInput {
  baseScopeKey: string;
  scopeKey: string;
  sequenceNumber: string;
  capturedAt: string;
  geometrySignature: string;
  trackingPending: boolean;
  isPreliminaryWithTracked: boolean;
  peopleState: StabilizedPeopleState | null;
}

export interface LiveUiGapBridgeInput {
  snapshot: LiveUiContinuitySnapshot | null;
  baseScopeKey: string;
  scopeKey: string;
  mode: 'live' | 'ai';
  aiPaused: boolean;
  showLocalFallback: boolean;
  effectiveErrorStatus: number | null;
  rawError: string | null | undefined;
  zonesErrorStatus: number | null;
  rawStatus: ScopedMediaStatus;
  present: boolean;
  rawReady: boolean;
  hasCommittedStage: boolean;
  isPresentationLatched: boolean;
  expectedCameraExternalId: string;
  frameCameraExternalId: string | null | undefined;
  frameCapturedAt: string | null | undefined;
  overlayAlignment: LiveOverlayAlignmentResult;
  /** True when aligned preliminary frame has no trackedPresentation yet (not a context mismatch). */
  preliminaryAwaitingTracked?: boolean;
}

export interface LiveUiGapBridgeResolution {
  snapshot: LiveUiContinuitySnapshot;
  reason: 'INTER_FRAME_GAP' | 'PRELIMINARY_TRACK_DIP' | 'STALLED_REBUFFER';
  graceMs: number;
}

export interface RetainedStaticZoneGeometry {
  scopeKey: string;
  geometrySignature: string;
  capturedMs: number;
  geometry: ValidatedStaticZoneGeometry;
}

export interface RetainStaticGeometryInput {
  previous: RetainedStaticZoneGeometry | null;
  scopeKey: string;
  observationMode: 'ppe' | 'zone';
  mode: 'live' | 'ai';
  aiPaused: boolean;
  showLocalFallback: boolean;
  effectiveErrorStatus: number | null;
  zonesErrorStatus: number | null;
  rawStatus: ScopedMediaStatus;
  present: boolean;
  rawReady: boolean;
  expectedCameraExternalId: string;
  frameCameraExternalId: string | null | undefined;
  frameCapturedAt: string | null | undefined;
  overlayCapturedAt: string | null | undefined;
  overlayAlignment: LiveOverlayAlignmentResult;
}

const TRANSIENT_LIVE_GAP_REASONS: ReadonlySet<LiveOverlayAlignmentReason> = new Set([
  'STALE_TIME_ALIGNMENT',
  'PREVIEW_AHEAD_OF_RAW',
]);

export function buildLiveUiContinuitySnapshot(
  input: LiveUiContinuityCandidateInput,
): LiveUiContinuitySnapshot | null {
  const capturedMs = Date.parse(input.capturedAt);
  if (!Number.isFinite(capturedMs)) {
    return null;
  }

  if (input.trackingPending) {
    return {
      kind: 'TRACKING_PENDING',
      baseScopeKey: input.baseScopeKey,
      scopeKey: input.scopeKey,
      sequenceNumber: input.sequenceNumber,
      geometrySignature: input.geometrySignature,
      capturedMs,
      graceMs: LIVE_TRACKING_PENDING_GRACE_MS,
      maxCaptureGapMs: LIVE_TRACKING_PENDING_CAPTURE_GAP_MS,
    };
  }

  if (!input.peopleState) {
    return null;
  }

  const graceMs =
    input.peopleState.kind === 'ACTIVE_COUNT'
      ? LIVE_ACTIVE_PEOPLE_GRACE_MS
      : LIVE_EMPTY_SCENE_GRACE_MS;
  const maxCaptureGapMs =
    input.peopleState.kind === 'ACTIVE_COUNT'
      ? LIVE_ACTIVE_PEOPLE_CAPTURE_GAP_MS
      : LIVE_EMPTY_SCENE_CAPTURE_GAP_MS;

  return {
    kind: 'SYNCED',
    baseScopeKey: input.baseScopeKey,
    scopeKey: input.scopeKey,
    sequenceNumber: input.sequenceNumber,
    geometrySignature: input.geometrySignature,
    capturedMs,
    graceMs,
    maxCaptureGapMs,
    peopleState: input.peopleState,
    isPreliminaryWithTracked: input.isPreliminaryWithTracked,
  };
}

export function isSameLiveUiContinuitySource(
  prev: LiveUiContinuitySnapshot | null,
  next: LiveUiContinuitySnapshot | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.kind !== next.kind) return false;
  if (
    prev.baseScopeKey !== next.baseScopeKey ||
    prev.scopeKey !== next.scopeKey ||
    prev.sequenceNumber !== next.sequenceNumber ||
    prev.geometrySignature !== next.geometrySignature ||
    prev.capturedMs !== next.capturedMs
  ) {
    return false;
  }
  if (prev.kind === 'TRACKING_PENDING' && next.kind === 'TRACKING_PENDING') {
    return true;
  }
  if (prev.kind === 'SYNCED' && next.kind === 'SYNCED') {
    if (prev.isPreliminaryWithTracked !== next.isPreliminaryWithTracked) return false;
    if (prev.peopleState.kind !== next.peopleState.kind) return false;
    if (prev.peopleState.kind === 'ACTIVE_COUNT' && next.peopleState.kind === 'ACTIVE_COUNT') {
      return prev.peopleState.count === next.peopleState.count;
    }
    return true;
  }
  return false;
}

/**
 * Resolves whether an existing continuity snapshot may bridge:
 * 1) A benign inter-frame AI gap (`STALE_TIME_ALIGNMENT`, `PREVIEW_AHEAD_OF_RAW`, or latched
 *    `UNAVAILABLE` while `rawStatus === 'LIVE'`),
 * 2) A brief preliminary-without-tracked TTL dip on the same live session & geometry, or
 * 3) A brief error-free post-live `STALLED` rebuffer (bounded to `LIVE_STALLED_REBUFFER_GRACE_MS`).
 *
 * Returns null immediately (0 ms) on any access, rate-limit, geometry, offline/UNAVAILABLE/HALTED,
 * pause, mismatch, or capture-gap expiry.
 */
export function resolveLiveUiGapBridge(
  input: LiveUiGapBridgeInput,
): LiveUiGapBridgeResolution | null {
  const { snapshot } = input;
  if (!snapshot) return null;
  if (
    input.mode !== 'live' ||
    input.aiPaused ||
    input.showLocalFallback ||
    input.effectiveErrorStatus !== null ||
    input.zonesErrorStatus === 409
  ) {
    return null;
  }

  // Case A: Brief error-free STALLED tick right after an active live frame (WebSocket still open).
  // Canvas pixels and all overlays still clear immediately at 0 ms; only the unavailable flash waits.
  if (input.rawStatus === 'STALLED') {
    if (
      !input.hasCommittedStage ||
      Boolean(input.rawError) ||
      snapshot.baseScopeKey !== input.baseScopeKey
    ) {
      return null;
    }
    return {
      snapshot,
      reason: 'STALLED_REBUFFER',
      graceMs: LIVE_STALLED_REBUFFER_GRACE_MS,
    };
  }

  if (snapshot.scopeKey !== input.scopeKey) return null;
  if (input.rawStatus !== 'LIVE' || !input.present || !input.rawReady) {
    return null;
  }
  if (
    !input.frameCameraExternalId ||
    input.frameCameraExternalId !== input.expectedCameraExternalId
  ) {
    return null;
  }

  const alignmentStatus = input.overlayAlignment.status;

  // Case B: Preliminary frame arrived while trackedPresentation briefly expired on the same geometry.
  // Keep steady "Live · AI monitoring" instead of regressing backwards to "Live · Tracking pending".
  if (input.preliminaryAwaitingTracked) {
    if (snapshot.kind !== 'SYNCED' || alignmentStatus !== 'ALIGNED_EXACT') {
      return null;
    }
    const currentGeoSig = zonePolygonsRevisionSignature(
      input.overlayAlignment.overlay.zonePolygons,
    );
    if (currentGeoSig !== snapshot.geometrySignature) {
      return null;
    }
    const currentCapturedMs = input.frameCapturedAt ? Date.parse(input.frameCapturedAt) : NaN;
    if (!Number.isFinite(currentCapturedMs)) return null;
    const captureDeltaMs = currentCapturedMs - snapshot.capturedMs;
    if (captureDeltaMs < 0 || captureDeltaMs > snapshot.maxCaptureGapMs) {
      return null;
    }
    return {
      snapshot,
      reason: 'PRELIMINARY_TRACK_DIP',
      graceMs: snapshot.graceMs,
    };
  }

  // Case C: Normal live inter-frame AI gap while raw video stays LIVE.
  const isBenignGap =
    TRANSIENT_LIVE_GAP_REASONS.has(alignmentStatus) ||
    (alignmentStatus === 'UNAVAILABLE' && input.isPresentationLatched);
  if (!isBenignGap) {
    return null;
  }

  if (input.overlayAlignment.staticGeometry) {
    const currentGeoSig = zonePolygonsRevisionSignature(
      input.overlayAlignment.staticGeometry.zonePolygons,
    );
    if (currentGeoSig !== snapshot.geometrySignature) {
      return null;
    }
  }

  const currentCapturedMs = input.frameCapturedAt ? Date.parse(input.frameCapturedAt) : NaN;
  if (!Number.isFinite(currentCapturedMs)) {
    return null;
  }
  const captureDeltaMs = currentCapturedMs - snapshot.capturedMs;
  if (captureDeltaMs < 0 || captureDeltaMs > snapshot.maxCaptureGapMs) {
    return null;
  }

  return {
    snapshot,
    reason: 'INTER_FRAME_GAP',
    graceMs: snapshot.graceMs,
  };
}

export function isSameRetainedStaticGeometry(
  prev: RetainedStaticZoneGeometry | null,
  next: RetainedStaticZoneGeometry | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.scopeKey === next.scopeKey &&
    prev.geometrySignature === next.geometrySignature &&
    prev.capturedMs === next.capturedMs &&
    prev.geometry.width === next.geometry.width &&
    prev.geometry.height === next.geometry.height &&
    prev.geometry.zonePolygons.length === next.geometry.zonePolygons.length
  );
}

/**
 * Retains validated static zone geometry ONLY across brief `overlayMetadata === null` TTL dips
 * on the exact same live session/camera/dimensions within `DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS`
 * (5 s — existing static-geometry window, zero TTL increase).
 *
 * Clears immediately at 0 ms on 409, access/rate errors, offline/STALLED, aiPaused, any
 * alignment mismatch, or camera/session/dimension/mode change. Never carries moving boxes or faces.
 */
export function resolveRetainedStaticGeometry(
  input: RetainStaticGeometryInput,
): { retained: RetainedStaticZoneGeometry | null; isBridging: boolean } {
  if (
    input.observationMode !== 'zone' ||
    input.mode !== 'live' ||
    input.aiPaused ||
    input.showLocalFallback ||
    input.effectiveErrorStatus !== null ||
    input.zonesErrorStatus === 409 ||
    input.rawStatus !== 'LIVE' ||
    !input.present ||
    !input.rawReady ||
    !input.frameCameraExternalId ||
    input.frameCameraExternalId !== input.expectedCameraExternalId
  ) {
    return { retained: null, isBridging: false };
  }

  const currentCapturedMs = input.frameCapturedAt ? Date.parse(input.frameCapturedAt) : NaN;
  if (!Number.isFinite(currentCapturedMs)) {
    return { retained: null, isBridging: false };
  }

  const liveGeometry = input.overlayAlignment.staticGeometry;
  if (liveGeometry && liveGeometry.zonePolygons.length > 0) {
    const sourceCapturedMs = input.overlayCapturedAt
      ? Date.parse(input.overlayCapturedAt)
      : currentCapturedMs;
    const geometryCapturedMs = Number.isFinite(sourceCapturedMs)
      ? sourceCapturedMs
      : currentCapturedMs;
    const geometrySignature = zonePolygonsRevisionSignature(liveGeometry.zonePolygons);
    const next: RetainedStaticZoneGeometry = {
      scopeKey: input.scopeKey,
      geometrySignature,
      capturedMs: geometryCapturedMs,
      geometry: liveGeometry,
    };
    return {
      retained: isSameRetainedStaticGeometry(input.previous, next) ? input.previous : next,
      isBridging: false,
    };
  }

  // Only bridge when overlayMetadata momentarily dropped to null (UNAVAILABLE while LIVE),
  // never on STALE_GEOMETRY_REVISION, MISMATCH_*, REGRESSING_SEQUENCE, or ACCESS_RESTRICTED.
  if (input.overlayAlignment.status !== 'UNAVAILABLE' || !input.previous) {
    return { retained: null, isBridging: false };
  }

  if (input.previous.scopeKey !== input.scopeKey) {
    return { retained: null, isBridging: false };
  }

  const captureDeltaMs = currentCapturedMs - input.previous.capturedMs;
  if (captureDeltaMs < 0 || captureDeltaMs > DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS) {
    return { retained: null, isBridging: false };
  }

  return { retained: input.previous, isBridging: true };
}

/** Smooth sustained lag readout (shown only after grace expiry) so 15 fps frames do not churn every tick. */
export function quantizeLiveLagMs(rawMs: number | undefined): number {
  if (typeof rawMs !== 'number' || !Number.isFinite(rawMs) || rawMs <= 0) {
    return 1;
  }
  if (rawMs < 250) {
    return Math.max(1, Math.round(rawMs));
  }
  if (rawMs < 1000) {
    return Math.round(rawMs / 100) * 100;
  }
  return Math.round(rawMs / 250) * 250;
}
