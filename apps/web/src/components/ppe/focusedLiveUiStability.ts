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
/**
 * Opening reveal thresholds for near-expiry cached openers during initial CONNECTING.
 * Healthy live frames (>= 550 ms remaining TTL) reveal at 0 ms; dying openers wait
 * behind truthful CONNECTING until steady unbroken delivery (>= 300 ms TTL) or the
 * bounded 900 ms ceiling. Never delays real errors or holds expired pixels.
 */
export const LIVE_OPENING_REVEAL_MIN_TTL_MS = 550;
export const LIVE_OPENING_REVEAL_UNBROKEN_MIN_TTL_MS = 300;
export const LIVE_OPENING_REVEAL_MAX_WAIT_MS = 900;
/**
 * Short bounded wait before surfacing "AI overlays paused" during opening before
 * the first valid aligned match on a live session. Keeps truthful "awaiting AI"
 * copy without claiming "AI monitoring" and never delays real errors.
 */
export const LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS = 1000;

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

export interface OpeningRevealState {
  scopeKey: string;
  revealed: boolean;
  waiting: boolean;
  timedOut: boolean;
  sessionId: string | null;
  lastSequenceNumber: string | null;
  unbrokenLiveCount: number;
}

export interface ResolveOpeningRevealInput {
  previous: OpeningRevealState | null;
  scopeKey: string;
  mode: 'live' | 'ai';
  aiPaused: boolean;
  denied: boolean;
  showLocalFallback: boolean;
  effectiveErrorStatus: number | null;
  zonesErrorStatus: number | null;
  rawStatus: ScopedMediaStatus;
  rawError: string | null | undefined;
  hasLivePixelFrame: boolean;
  hasExactAlignment?: boolean;
  frameSessionId: string | null | undefined;
  frameSequenceNumber: string | null | undefined;
  committedFrameRemainingTtlMs: number | null | undefined;
}

export function isSameOpeningRevealState(
  prev: OpeningRevealState | null,
  next: OpeningRevealState | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.scopeKey === next.scopeKey &&
    prev.revealed === next.revealed &&
    prev.waiting === next.waiting &&
    prev.timedOut === next.timedOut &&
    prev.sessionId === next.sessionId &&
    prev.lastSequenceNumber === next.lastSequenceNumber &&
    prev.unbrokenLiveCount === next.unbrokenLiveCount
  );
}

/**
 * Pure UX opening warmup gate for near-expiry cached openers while still on initial CONNECTING.
 * Reveals healthy frames (>= LIVE_OPENING_REVEAL_MIN_TTL_MS or omitted TTL metadata) at 0 ms,
 * resets unbroken delivery count on STALLED, latches open permanently once revealed, and
 * bypasses at 0 ms on any error, 409, UNAVAILABLE, HALTED, pause, or local fallback.
 */
export function resolveOpeningRevealState(
  input: ResolveOpeningRevealInput,
): { state: OpeningRevealState | null; holdOpeningReveal: boolean } {
  if (
    input.mode !== 'live' ||
    input.aiPaused ||
    input.denied ||
    input.showLocalFallback ||
    input.effectiveErrorStatus !== null ||
    input.zonesErrorStatus === 409 ||
    Boolean(input.rawError) ||
    input.rawStatus === 'UNAVAILABLE' ||
    input.rawStatus === 'HALTED' ||
    input.rawStatus === 'IDLE'
  ) {
    return { state: null, holdOpeningReveal: false };
  }

  const prev = input.previous?.scopeKey === input.scopeKey ? input.previous : null;
  // Defer only until the first visible pairing in this session. A later stall
  // must not re-enter opening warmup or hide a real loss of alignment.
  const consumeDeferral = input.hasLivePixelFrame &&
    (input.hasExactAlignment || prev?.sessionId !== input.frameSessionId);
  if (prev?.revealed) {
    const state = prev.sessionId && consumeDeferral ? { ...prev, sessionId: null } : prev;
    return { state, holdOpeningReveal: false };
  }

  const revealedState: OpeningRevealState = {
    scopeKey: input.scopeKey,
    revealed: true,
    waiting: false,
    timedOut: false,
    sessionId: prev?.waiting && !consumeDeferral ? prev.sessionId : null,
    lastSequenceNumber: null,
    unbrokenLiveCount: 0,
  };

  if (input.rawStatus === 'LIVE' && input.hasLivePixelFrame) {
    const remainingTtl = input.committedFrameRemainingTtlMs;
    if (
      remainingTtl === undefined ||
      remainingTtl === null ||
      remainingTtl >= LIVE_OPENING_REVEAL_MIN_TTL_MS ||
      prev?.timedOut
    ) {
      return {
        state: isSameOpeningRevealState(prev, revealedState) ? prev : revealedState,
        holdOpeningReveal: false,
      };
    }

    const sessionId = input.frameSessionId ?? null;
    const sequenceNumber = input.frameSequenceNumber ?? null;
    const unbrokenLiveCount =
      prev?.waiting && prev.sessionId === sessionId
        ? sequenceNumber !== null && sequenceNumber === prev.lastSequenceNumber
          ? prev.unbrokenLiveCount
          : sequenceNumber !== null
            ? prev.unbrokenLiveCount + 1
            : Math.max(1, prev.unbrokenLiveCount)
        : 1;

    if (
      unbrokenLiveCount >= 2 &&
      remainingTtl >= LIVE_OPENING_REVEAL_UNBROKEN_MIN_TTL_MS
    ) {
      return {
        state: isSameOpeningRevealState(prev, revealedState) ? prev : revealedState,
        holdOpeningReveal: false,
      };
    }

    const waitingState: OpeningRevealState = {
      scopeKey: input.scopeKey,
      revealed: false,
      waiting: true,
      timedOut: false,
      sessionId,
      lastSequenceNumber: sequenceNumber,
      unbrokenLiveCount,
    };
    return {
      state: isSameOpeningRevealState(prev, waitingState) ? prev : waitingState,
      holdOpeningReveal: true,
    };
  }

  if (prev?.waiting && !prev.timedOut) {
    const stalledWaitingState: OpeningRevealState = {
      scopeKey: input.scopeKey,
      revealed: false,
      waiting: true,
      timedOut: false,
      sessionId: prev.sessionId,
      lastSequenceNumber: null,
      unbrokenLiveCount: 0,
    };
    return {
      state: isSameOpeningRevealState(prev, stalledWaitingState) ? prev : stalledWaitingState,
      holdOpeningReveal: true,
    };
  }

  return { state: prev, holdOpeningReveal: false };
}

export interface OpeningAwaitingAiState {
  scopeKey: string;
  matched: boolean;
  lagStartedCapturedMs: number | null;
  lagGraceExpired: boolean;
}

export interface ResolveOpeningAwaitingAiInput {
  previous: OpeningAwaitingAiState | null;
  scopeKey: string;
  mode: 'live' | 'ai';
  aiPaused: boolean;
  showLocalFallback: boolean;
  effectiveErrorStatus: number | null;
  zonesErrorStatus: number | null;
  rawStatus: ScopedMediaStatus;
  present: boolean;
  rawReady: boolean;
  hasVisibleAlignedLiveOverlay: boolean;
  isPresentationLatched: boolean;
  deferredOpener?: boolean;
  liveOverlayWithheldForLag: boolean;
  frameCapturedAt: string | null | undefined;
}

export function isSameOpeningAwaitingAiState(
  prev: OpeningAwaitingAiState | null,
  next: OpeningAwaitingAiState | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.scopeKey === next.scopeKey &&
    prev.matched === next.matched &&
    prev.lagStartedCapturedMs === next.lagStartedCapturedMs &&
    prev.lagGraceExpired === next.lagGraceExpired
  );
}

/**
 * Holds truthful "Live video · awaiting AI" across brief opening lag before the
 * first valid aligned match, bounded by `LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS`
 * (capture + wall clock, non-extending across null <-> lag oscillation). Latches
 * off permanently once matched and resets at 0 ms on errors, 409, STALLED, or pause.
 */
export function resolveOpeningAwaitingAiState(
  input: ResolveOpeningAwaitingAiInput,
): { state: OpeningAwaitingAiState | null; holdAwaitingAi: boolean } {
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
    return { state: null, holdAwaitingAi: false };
  }

  const prev = input.previous?.scopeKey === input.scopeKey ? input.previous : null;
  // A transport match may have expired while its near-stale opener was
  // withheld. Only the first visible alignment ends the initial wait.
  if (
    input.hasVisibleAlignedLiveOverlay ||
    (input.isPresentationLatched && !input.deferredOpener) ||
    prev?.matched
  ) {
    const next: OpeningAwaitingAiState = {
      scopeKey: input.scopeKey,
      matched: true,
      lagStartedCapturedMs: null,
      lagGraceExpired: false,
    };
    return {
      state: isSameOpeningAwaitingAiState(prev, next) ? prev : next,
      holdAwaitingAi: false,
    };
  }

  if (!input.liveOverlayWithheldForLag || prev?.lagGraceExpired) {
    return { state: prev, holdAwaitingAi: false };
  }

  const currentCapturedMs = input.frameCapturedAt ? Date.parse(input.frameCapturedAt) : NaN;
  if (!Number.isFinite(currentCapturedMs)) {
    return { state: prev, holdAwaitingAi: false };
  }

  const startedCapturedMs = prev?.lagStartedCapturedMs ?? currentCapturedMs;
  const elapsedMs = currentCapturedMs - startedCapturedMs;
  const expired = elapsedMs < 0 || elapsedMs >= LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS;
  const next: OpeningAwaitingAiState = {
    scopeKey: input.scopeKey,
    matched: false,
    lagStartedCapturedMs: startedCapturedMs,
    lagGraceExpired: expired,
  };
  return {
    state: isSameOpeningAwaitingAiState(prev, next) ? prev : next,
    holdAwaitingAi: !expired,
  };
}
