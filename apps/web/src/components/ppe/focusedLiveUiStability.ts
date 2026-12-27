import type {
  LiveOverlayAlignmentReason,
  LiveOverlayAlignmentResult,
} from '../cameras/liveOverlayAlignment';
import { zonePolygonsRevisionSignature } from '../cameras/liveOverlayAlignment';
import type { ScopedMediaStatus } from '../cameras/useScopedCameraMedia';

/**
 * Bounded wall-clock grace windows (starting when a live inter-frame gap begins)
 * for stabilizing FocusedCameraMedia header badges, people telemetry, and live hints
 * across brief 1–3 Hz AI inter-frame gaps.
 *
 * IMPORTANT:
 * - Never used for canvas boxes, Face names, RecentPpe badges, or Evidence drawer snapshots
 *   (all of those clear immediately at 0 ms whenever exact alignment ends).
 * - Never delays access (401/403/404), rate-limit (429), geometry (409), offline/paused,
 *   or session/camera/dimension mismatch states (all bypass immediately at 0 ms).
 */
export const LIVE_EMPTY_SCENE_GRACE_MS = 2400;
export const LIVE_ACTIVE_PEOPLE_GRACE_MS = 1800;
export const LIVE_TRACKING_PENDING_GRACE_MS = 1500;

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
      scopeKey: string;
      sequenceNumber: string;
      geometrySignature: string;
      capturedMs: number;
      graceMs: number;
      maxCaptureGapMs: number;
    };

export interface LiveUiContinuityCandidateInput {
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
  scopeKey: string;
  mode: 'live' | 'ai';
  aiPaused: boolean;
  showLocalFallback: boolean;
  effectiveErrorStatus: number | null;
  zonesErrorStatus: number | null;
  rawStatus: ScopedMediaStatus;
  present: boolean;
  rawReady: boolean;
  isPresentationLatched: boolean;
  expectedCameraExternalId: string;
  frameCameraExternalId: string | null | undefined;
  frameCapturedAt: string | null | undefined;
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
 * Returns the active continuity snapshot ONLY during a benign brief live inter-frame gap
 * on the exact same camera/session/geometry with zero errors or mismatches.
 * Returns null immediately (0 ms) on any access, geometry, offline, pause, mismatch, or capture-gap expiry.
 */
export function resolveLiveUiGapBridge(
  input: LiveUiGapBridgeInput,
): LiveUiContinuitySnapshot | null {
  const { snapshot } = input;
  if (!snapshot) return null;
  if (snapshot.scopeKey !== input.scopeKey) return null;
  if (
    input.mode !== 'live' ||
    input.aiPaused ||
    input.showLocalFallback ||
    input.effectiveErrorStatus !== null ||
    input.zonesErrorStatus === 409 ||
    input.rawStatus !== 'LIVE' ||
    !input.present ||
    !input.rawReady
  ) {
    return null;
  }
  if (
    !input.frameCameraExternalId ||
    input.frameCameraExternalId !== input.expectedCameraExternalId
  ) {
    return null;
  }

  const alignmentStatus = input.overlayAlignment.status;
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

  return snapshot;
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
