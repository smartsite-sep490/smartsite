import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
  CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
import {
  DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
  parseNonNegativeSequence,
} from './liveOverlayAlignment';
import {
  findNewestExactMatchedPresentation,
  MAX_MATCHED_PRESENTATION_AGE_MS,
  TRACKED_HOLD_MS,
  pruneDecodedRawFrames,
  retainDecodedRawFrame,
  type DecodedRawFrameEntry,
  type MatchedCameraPresentation,
  type CameraPresentationOverlay,
} from './matchedCameraPresentation';

export type { MatchedCameraPresentation } from './matchedCameraPresentation';

const MAX_RETAINED_OVERLAY_CANDIDATES = 4;
const EMPTY_OVERLAY_CANDIDATES: readonly CameraOverlayMetadataFrame[] = [];
const MISSING_RETRY_AFTER_429_BACKOFF_MS = [2000, 4000, 8000, 15000, 30000] as const;
const REPEATED_503_BACKOFF_MS = [2000, 4000, 8000, 15000] as const;
const STARTUP_WARMUP_503_DELAY_MS = 1500;
const STARTUP_WARMUP_MAX_503_ATTEMPTS = 4;
const DECODE_RETRY_MS = [3000, 6000, 12000, 30000] as const;
const FIRST_FRAME_DEADLINE_MS = 10000;
// Cold streams can outlast a background recovery sweep and memory probes.
// Leave manual retry available during the quiet window.
const COLD_STREAM_RETRY_MS = 45_000;

function getBoundedBackoffMs(schedule: readonly number[], failureCount: number): number {
  const index = Math.min(Math.max(0, failureCount - 1), schedule.length - 1);
  return schedule[index] ?? schedule[schedule.length - 1] ?? 2000;
}

export type ScopedMediaStatus =
  'IDLE' | 'CONNECTING' | 'LIVE' | 'STALLED' | 'UNAVAILABLE' | 'HALTED';

export interface UseScopedCameraMediaOptions {
  apiUrl?: string;
  client?: SmartSiteManagementClient;
  token?: string | null;
  sessionScope?: string | null;
  siteId?: string | null;
  cameraId?: string | null;
  cameraExternalId?: string | null;
  isLive?: boolean;
  enabled?: boolean;
  /** Explicit opt-in pixel-free overlay metadata version (`1`) on the same raw stream. */
  overlayMetadataVersion?: 1 | 2;
  livePlayback?: boolean;
  /**
   * Scoped hint that this camera's active browser uplink has reached continuous WSS readiness.
   * Before the first valid frame commits on this scope, bounds repeated 503 retries promptly
   * and wakes a pending 503 cooldown once without bypassing 401/403 HALT or 429 cooldowns.
   */
  startupUplinkReady?: boolean;
  now?: () => number;
}

export interface UseScopedCameraMediaResult {
  image: HTMLImageElement | null;
  frame: CameraMediaFrame | null;
  overlayMetadata: CameraPresentationOverlay | null;
  trackedOverlayMetadata?: CameraPresentationOverlay | null;
  trackedPresentation?: MatchedCameraPresentation | null;
  overlayCandidates: readonly CameraOverlayMetadataFrame[];
  matchedPresentation?: MatchedCameraPresentation | null;
  /** Once analysis starts, keep its presentation separate from newer raw pixels. */
  hasMatchedPresentation?: boolean;
  status: ScopedMediaStatus;
  error: string | null;
  errorStatus: number | null;
  isStreaming: boolean;
  retry: () => void;
}

async function decodeMediaImage(frame: CameraMediaFrame): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = frame.imageDataUrl;
  await image.decode();
  if (image.naturalWidth !== frame.width || image.naturalHeight !== frame.height) {
    throw new Error(
      `Decoded media image dimensions (${image.naturalWidth}x${image.naturalHeight}) do not match metadata (${frame.width}x${frame.height})`,
    );
  }
  return image;
}

/**
 * Hook for consuming authenticated live camera media streams for a single selected LIVE camera.
 * Opt-in overlay streams (v1/v2) use native WebSocket transport (`transport: 'websocket'`) with
 * no automatic HTTP fallback; legacy raw-only callers preserve the default HTTP NDJSON stream.
 *
 * Strict constraints & protections:
 * - Only enabled for ONE selected LIVE camera (requires cameraExternalId for readiness).
 * - Synchronously scope-bound: returned pixels are immediately nullified if render scope changes,
 *   preventing old camera image flash before useEffect runs.
 * - Single decoding job + only newest pending frame: queues at most one pending frame; older unstarted
 *   frames are discarded immediately.
 * - Post-decode monotonic & freshness checks: older slow decodes can never overwrite newer frames.
 * - CapturedAt age is rechecked after decode; stale frames (>2s old) are discarded.
 * - 2s media TTL uses remaining capture lifetime (not flat 2s after decode) and invalidates in-flight decoding.
 * - Graceful stream EOF cleans up and schedules bounded reconnection (same as network failure).
 * - 401/403: permanent HALT; 429: respects explicit Retry-After (min 1000ms) or bounded backoff when missing; 503: separate bounded backoff until a valid frame commits; other HTTP/network: bounded retry.
 * - No pixels or credentials stored in TanStack Query keys or query cache.
 */
export function useScopedCameraMedia({
  apiUrl = 'http://localhost:3000',
  client: externalClient,
  token,
  sessionScope,
  siteId,
  cameraId,
  cameraExternalId,
  isLive = false,
  enabled = true,
  overlayMetadataVersion,
  livePlayback = false,
  startupUplinkReady = false,
  now,
}: UseScopedCameraMediaOptions): UseScopedCameraMediaResult {
  const managementClient = useMemo(() => {
    if (externalClient) return externalClient;
    return new SmartSiteManagementClient(apiUrl);
  }, [externalClient, apiUrl]);

  // cameraExternalId is strictly required for isScopeReady
  const isScopeReady = Boolean(
    enabled && isLive && token && sessionScope && siteId && cameraId && cameraExternalId,
  );

  // Track document visibility to pause stream without burst
  const [isDocumentVisible, setIsDocumentVisible] = useState<boolean>(() => {
    if (typeof document !== 'undefined') {
      return !document.hidden;
    }
    return true;
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      setIsDocumentVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Access decisions survive visibility/enable changes, but never cross credentials,
  // camera or transport adapters. Object identities also avoid delimiter collisions.
  const accessScope = useMemo(
    () => ({ managementClient, apiUrl, token, sessionScope, siteId, cameraId, cameraExternalId }),
    [managementClient, apiUrl, token, sessionScope, siteId, cameraId, cameraExternalId],
  );
  const currentScopeKey = useMemo(
    () => ({ accessScope, isLive, enabled, overlayMetadataVersion, isDocumentVisible }),
    [accessScope, isLive, enabled, overlayMetadataVersion, isDocumentVisible],
  );
  const retryPolicyRef = useRef<{
    scope: typeof accessScope;
    halted: boolean;
    hasCommittedValidFrame: boolean;
    retryAt: number;
    strictRetryAt: number;
    last503At: number;
    missingRetryAfter429Attempts: number;
    repeated503Attempts: number;
    decodeAttempts: number;
    postLiveTimeoutAttempts: number;
    startupWarmup503Attempts: number;
    startupUplinkWakeUsed: boolean;
    error: string | null;
    errorStatus: number | null;
  } | null>(null);
  const startupUplinkReadyRef = useRef<boolean>(startupUplinkReady);
  const probeLegacyScopeRef = useRef<typeof accessScope | null>(null);
  const legacyMetadataScopeRef = useRef<typeof accessScope | null>(null);

  const generationRef = useRef<number>(0);
  const controllerRef = useRef<AbortController | null>(null);
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overlayTtlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const matchedTtlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackedTtlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Synchronously track uplink readiness hint without mutating refs during render or
  // adding it to currentScopeKey (which would tear down an in-flight or LIVE stream).
  useLayoutEffect(() => {
    startupUplinkReadyRef.current = startupUplinkReady;
  }, [startupUplinkReady]);

  // useLayoutEffect cleanup generation/AbortController: synchronously aborts in-flight requests
  // and invalidates pending async jobs on scope change or unmount without render ref mutation
  useLayoutEffect(() => {
    const generation = generationRef;
    return () => {
      generation.current++;
      if (controllerRef.current) {
        controllerRef.current.abort();
        controllerRef.current = null;
      }
      if (stallTimerRef.current) {
        clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }
      if (overlayTtlTimerRef.current) {
        clearTimeout(overlayTtlTimerRef.current);
        overlayTtlTimerRef.current = null;
      }
      if (matchedTtlTimerRef.current) {
        clearTimeout(matchedTtlTimerRef.current);
        matchedTtlTimerRef.current = null;
      }
      if (trackedTtlTimerRef.current) {
        clearTimeout(trackedTtlTimerRef.current);
        trackedTtlTimerRef.current = null;
      }
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, [currentScopeKey]);

  const [committedState, setCommittedState] = useState<{
    scopeKey: typeof currentScopeKey;
    image: HTMLImageElement | null;
    frame: CameraMediaFrame | null;
    overlayMetadata: CameraPresentationOverlay | null;
    trackedOverlayMetadata?: CameraPresentationOverlay | null;
    trackedPresentation?: MatchedCameraPresentation | null;
    overlayCandidates: readonly CameraOverlayMetadataFrame[];
    matchedPresentation: MatchedCameraPresentation | null;
    hasMatchedPresentation?: boolean;
    status: ScopedMediaStatus;
    error: string | null;
    errorStatus: number | null;
  }>({
    scopeKey: currentScopeKey,
    image: null,
    frame: null,
    overlayMetadata: null,
    overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
    matchedPresentation: null,
    status: isScopeReady && isDocumentVisible ? 'CONNECTING' : 'IDLE',
    error: null,
    errorStatus: null,
  });

  const [retryTrigger, setRetryTrigger] = useState<number>(0);

  const retry = useCallback(() => {
    if (!isScopeReady || document.hidden) return;
    const policy = retryPolicyRef.current;
    if (policy?.scope === accessScope && (policy.halted || Date.now() < policy.strictRetryAt))
      return;
    if (
      committedState.scopeKey === currentScopeKey &&
      committedState.status === 'UNAVAILABLE' &&
      policy?.error &&
      controllerRef.current &&
      !controllerRef.current.signal.aborted
    )
      return;
    if (
      committedState.scopeKey === currentScopeKey &&
      (committedState.status === 'CONNECTING' || committedState.status === 'LIVE')
    )
      return;
    if (policy?.scope === accessScope) {
      policy.retryAt = 0;
      policy.error = null;
      policy.errorStatus = null;
    }
    setRetryTrigger((c) => c + 1);
  }, [isScopeReady, accessScope, committedState, currentScopeKey]);

  useEffect(() => {
    const generation = generationRef;
    const streamGeneration = ++generation.current;

    // Clear any pending timers
    if (stallTimerRef.current) {
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (overlayTtlTimerRef.current) {
      clearTimeout(overlayTtlTimerRef.current);
      overlayTtlTimerRef.current = null;
    }
    if (matchedTtlTimerRef.current) {
      clearTimeout(matchedTtlTimerRef.current);
      matchedTtlTimerRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    if (retryPolicyRef.current?.scope !== accessScope) {
      retryPolicyRef.current = {
        scope: accessScope,
        halted: false,
        hasCommittedValidFrame: false,
        retryAt: 0,
        strictRetryAt: 0,
        last503At: 0,
        missingRetryAfter429Attempts: 0,
        repeated503Attempts: 0,
        decodeAttempts: 0,
        postLiveTimeoutAttempts: 0,
        startupWarmup503Attempts: 0,
        startupUplinkWakeUsed: false,
        error: null,
        errorStatus: null,
      };
    }

    const scheduleReconnect = (delayMs: number) => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      reconnectTimerRef.current = setTimeout(
        () => {
          reconnectTimerRef.current = null;
          if (generationRef.current === streamGeneration && !document.hidden) {
            setRetryTrigger((c) => c + 1);
          }
        },
        Math.max(0, delayMs),
      );
    };

    if (
      !isScopeReady ||
      !isDocumentVisible ||
      !token ||
      !siteId ||
      !cameraId ||
      !cameraExternalId
    ) {
      return;
    }

    const policy = retryPolicyRef.current;
    if (policy.halted || Date.now() < policy.retryAt) {
      setCommittedState({
        scopeKey: currentScopeKey,
        image: null,
        frame: null,
        overlayMetadata: null,
        overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
        matchedPresentation: null,
        status: policy.halted ? 'HALTED' : 'UNAVAILABLE',
        error: policy.error,
        errorStatus: policy.errorStatus,
      });
      if (!policy.halted) {
        scheduleReconnect(policy.retryAt - Date.now());
      }
      return () => {
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
      };
    }

    setCommittedState({
      scopeKey: currentScopeKey,
      image: null,
      frame: null,
      overlayMetadata: null,
      overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
      matchedPresentation: null,
      status: policy.error ? 'UNAVAILABLE' : 'CONNECTING',
      error: policy.error,
      errorStatus: policy.errorStatus,
    });

    const controller = new AbortController();
    controllerRef.current = controller;
    let firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
    const clearFirstFrameDeadline = () => {
      clearTimeout(firstFrameTimer);
      firstFrameTimer = undefined;
    };
    const armFirstFrameDeadline = () => {
      if (firstFrameTimer !== undefined) return;
      firstFrameTimer = setTimeout(() => {
        firstFrameTimer = undefined;
        if (generationRef.current !== streamGeneration || controller.signal.aborted) return;
        const timeoutError = 'Camera connection did not supply a fresh video frame.';
        policy.error = timeoutError;
        policy.errorStatus = null;
        inFlightDecodeGeneration++;
        pendingFrame = null;
        pendingTrackedFrame = null;
        clearOverlayState();
        clearMatchedState();
        if (stallTimerRef.current) {
          clearTimeout(stallTimerRef.current);
          stallTimerRef.current = null;
        }
        controller.abort();
        if (controllerRef.current === controller) controllerRef.current = null;
        setCommittedState({
          scopeKey: currentScopeKey,
          image: null,
          frame: null,
          overlayMetadata: null,
          overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
          matchedPresentation: null,
          status: 'UNAVAILABLE',
          error: timeoutError,
          errorStatus: null,
        });
        if (policy.hasCommittedValidFrame) {
          policy.postLiveTimeoutAttempts += 1;
          const retryDelayMs = getBoundedBackoffMs(
            REPEATED_503_BACKOFF_MS,
            policy.postLiveTimeoutAttempts,
          );
          policy.retryAt = Date.now() + retryDelayMs;
          policy.strictRetryAt = 0;
          scheduleReconnect(retryDelayMs);
        } else {
          policy.retryAt = Date.now() + COLD_STREAM_RETRY_MS;
          scheduleReconnect(COLD_STREAM_RETRY_MS);
        }
      }, FIRST_FRAME_DEADLINE_MS);
    };

    // Decoding state machine:
    // - At most ONE decoding job is active at any time.
    // - Holds at most ONE newest pending raw frame, plus at most ONE bounded tracked raw frame
    //   when exact TRACKED_ANALYSIS metadata arrived before a newer raw frame overwrote pendingFrame.
    // - inFlightDecodeGeneration is incremented on TTL expiry or scope change to invalidate in-flight decoding.
    let isDecoding = false;
    let pendingFrame: CameraMediaFrame | null = null;
    let pendingTrackedFrame: CameraMediaFrame | null = null;
    let lastCommittedSeq = -1n;
    let committedSessionId: string | null = null;
    let viewStartSeq = -1n;
    let committedSize: { width: number; height: number } | null = null;
    let inFlightDecodeGeneration = 0;
    let retainedOverlaySessionId: string | null = null;
    let retainedOverlayCandidates: CameraPresentationOverlay[] = [];
    let retainedRawFrames: DecodedRawFrameEntry[] = [];
    let receivedSessionId: string | null = null;
    // Scoped to this stream subscription. Bound even across repeated reconnects.
    const retiredSessions = new Set<string>();
    let trackedFrontier = -1n;
    let lastMatched: {
      capturedMs: number;
      sessionId: string;
      sequence: bigint;
      matchedAt?: number;
      overlayStage?: CameraPresentationOverlay['overlayStage'];
    } | null = null;
    let matchedSessionId: string | null = null;
    let recoverySequenceFloor: bigint | null = null;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const cancelRelease = () => {
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
    };

    // Preliminary candidates and tracked evidence have independent deadlines.
    // Expiring the candidate ring must not cancel the tracked expiry callback.
    const clearOverlayCandidates = () => {
      retainedOverlaySessionId = null;
      retainedOverlayCandidates = [];
      if (overlayTtlTimerRef.current) {
        clearTimeout(overlayTtlTimerRef.current);
        overlayTtlTimerRef.current = null;
      }
    };

    const clearOverlayState = () => {
      pendingTrackedFrame = null;
      if (trackedTtlTimerRef.current) {
        clearTimeout(trackedTtlTimerRef.current);
        trackedTtlTimerRef.current = null;
      }
      clearOverlayCandidates();
    };

    let catchUpTimer: ReturnType<typeof setTimeout> | undefined;
    const cancelCatchUp = () => {
      clearTimeout(catchUpTimer);
      catchUpTimer = undefined;
    };

    const clearMatchedState = () => {
      cancelCatchUp();
      cancelRelease();
      retainedRawFrames = [];
      lastMatched = null;
      recoverySequenceFloor = null;
      if (matchedTtlTimerRef.current) {
        clearTimeout(matchedTtlTimerRef.current);
        matchedTtlTimerRef.current = null;
      }
    };

    const scheduleMatchedTtl = (capturedMs: number, referenceTimeMs: number) => {
      if (matchedTtlTimerRef.current) {
        clearTimeout(matchedTtlTimerRef.current);
        matchedTtlTimerRef.current = null;
      }
      const remainingMatchedTtlMs = Math.max(
        0,
        MAX_MATCHED_PRESENTATION_AGE_MS - (referenceTimeMs - capturedMs),
      );
      if (remainingMatchedTtlMs <= 0) {
        recoverySequenceFloor = retainedRawFrames.at(-1)?.sequence ?? null;
        setCommittedState((prev) => {
          if (prev.scopeKey !== currentScopeKey || prev.matchedPresentation === null) return prev;
          return { ...prev, matchedPresentation: null };
        });
        return;
      }
      matchedTtlTimerRef.current = setTimeout(() => {
        if (generationRef.current !== streamGeneration || controller.signal.aborted) {
          return;
        }
        matchedTtlTimerRef.current = null;
        recoverySequenceFloor = retainedRawFrames.at(-1)?.sequence ?? null;
        setCommittedState((prev) => {
          if (prev.scopeKey !== currentScopeKey || prev.matchedPresentation === null) return prev;
          return { ...prev, matchedPresentation: null };
        });
      }, remainingMatchedTtlMs);
    };

    const resolveExactMatchForSession = (
      expectedSessionId: string,
      currentTime: number,
      arrival?: bigint,
    ): MatchedCameraPresentation | undefined => {
      const exactMatch = findNewestExactMatchedPresentation(
        retainedRawFrames,
        retainedOverlayCandidates,
        {
          expectedCameraExternalId: cameraExternalId,
          nowMs: currentTime,
          expectedSessionId,
          previousMatched: lastMatched,
        },
      );
      if (!exactMatch) {
        // A complete preliminary pair can be waiting when the stream goes
        // quiet. Re-evaluate the current rings once, never paint a saved pair.
        const held = lastMatched;
        if (
          releaseTimer === undefined &&
          held?.sessionId === expectedSessionId &&
          held.overlayStage === 'TRACKED_ANALYSIS' &&
          held.matchedAt !== undefined &&
          currentTime < held.matchedAt + TRACKED_HOLD_MS &&
          retainedOverlayCandidates.some(
            (candidate) =>
              candidate.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
              candidate.sessionId === expectedSessionId &&
              BigInt(candidate.sequenceNumber) > held.sequence,
          )
        ) {
          releaseTimer = setTimeout(
            () => {
              releaseTimer = undefined;
              if (
                generationRef.current !== streamGeneration ||
                controller.signal.aborted ||
                lastMatched !== held ||
                committedSessionId !== expectedSessionId ||
                receivedSessionId !== expectedSessionId
              )
                return;
              const next = resolveExactMatchForSession(expectedSessionId, now ? now() : Date.now());
              if (!next) return;
              setCommittedState((prev) =>
                prev.scopeKey === currentScopeKey && prev.frame?.sessionId === expectedSessionId
                  ? { ...prev, matchedPresentation: next, hasMatchedPresentation: true }
                  : prev,
              );
            },
            held.matchedAt + TRACKED_HOLD_MS - currentTime,
          );
        }
        return undefined;
      }
      // Raw pixels resume after expiry; delayed analysis must not rewind that recovery.
      if (recoverySequenceFloor !== null && exactMatch.sequence < recoverySequenceFloor) {
        // A continuously one-frame-late stream cannot catch a moving raw
        // watermark. Wait for the visible frame, never the rejected pair.
        const visible = retainedRawFrames.at(-1);
        if (
          livePlayback &&
          arrival === exactMatch.sequence &&
          !isDecoding &&
          catchUpTimer === undefined &&
          visible &&
          expectedSessionId === receivedSessionId &&
          visible.sequence === recoverySequenceFloor &&
          currentTime - exactMatch.capturedMs <= DEFAULT_MAX_MOVING_OVERLAY_LAG_MS
        ) {
          const budget =
            DEFAULT_MAX_MOVING_OVERLAY_LAG_MS - Math.max(0, currentTime - visible.capturedMs);
          if (budget > 0) catchUpTimer = setTimeout(flushCatchUp, budget);
        }
        return undefined;
      }
      recoverySequenceFloor = null;
      cancelRelease();
      matchedSessionId = exactMatch.presentation.frame.sessionId;
      lastMatched = {
        capturedMs: exactMatch.capturedMs,
        matchedAt:
          exactMatch.presentation.overlayMetadata.detections.length ||
          exactMatch.presentation.overlayMetadata.zoneDetections.length
            ? currentTime
            : undefined,
        sessionId: exactMatch.presentation.frame.sessionId,
        sequence: exactMatch.sequence,
        overlayStage: exactMatch.presentation.overlayMetadata.overlayStage,
      };
      scheduleMatchedTtl(exactMatch.capturedMs, currentTime);
      return exactMatch.presentation;
    };

    const isExactPendingRawMatch = (
      frame: CameraMediaFrame | null,
      overlay: CameraOverlayV2Frame | CameraPresentationOverlay,
    ): frame is CameraMediaFrame =>
      frame !== null &&
      frame.cameraExternalId === overlay.cameraExternalId &&
      frame.sessionId === overlay.sessionId &&
      frame.sequenceNumber === overlay.sequenceNumber &&
      frame.capturedAt === overlay.capturedAt;

    const takeNextPendingFrame = (): CameraMediaFrame | null => {
      if (pendingTrackedFrame !== null) {
        const trackedCandidate = pendingTrackedFrame;
        pendingTrackedFrame = null;
        if (pendingFrame === trackedCandidate) {
          pendingFrame = null;
        }
        const currentTime = now ? now() : Date.now();
        const capturedTime = Date.parse(trackedCandidate.capturedAt);
        const ageMs = currentTime - capturedTime;
        const futureMs = capturedTime - currentTime;
        if (
          trackedCandidate.cameraExternalId === cameraExternalId &&
          trackedCandidate.sessionId === receivedSessionId &&
          Number.isFinite(capturedTime) &&
          ageMs < 2000 &&
          futureMs <= 1000
        ) {
          return trackedCandidate;
        }
      }
      const next = pendingFrame;
      pendingFrame = null;
      return next;
    };

    const runDecodeLoop = async (initialFrame: CameraMediaFrame) => {
      isDecoding = true;
      let nextToDecode: CameraMediaFrame | null = initialFrame;

      try {
        while (nextToDecode) {
          const frameToProcess = nextToDecode;
          nextToDecode = null;

          if (generationRef.current !== streamGeneration || controller.signal.aborted) {
            break;
          }

          const thisDecodeGen = ++inFlightDecodeGeneration;

          let decodedImg: HTMLImageElement;
          try {
            decodedImg = await decodeMediaImage(frameToProcess);
          } catch (decodeErr) {
            if (generationRef.current !== streamGeneration || controller.signal.aborted) {
              break;
            }
            // A superseded JPEG must not abort the replacement session.
            if (thisDecodeGen !== inFlightDecodeGeneration) {
              nextToDecode = takeNextPendingFrame();
              continue;
            }
            const decodeError =
              decodeErr instanceof Error
                ? decodeErr.message
                : 'Failed to decode raw media frame image.';
            policy.error = decodeError;
            policy.errorStatus = null;
            clearFirstFrameDeadline();
            if (stallTimerRef.current) {
              clearTimeout(stallTimerRef.current);
              stallTimerRef.current = null;
            }
            inFlightDecodeGeneration++;
            pendingFrame = null;
            pendingTrackedFrame = null;
            clearOverlayState();
            clearMatchedState();
            controller.abort();
            if (controllerRef.current === controller) controllerRef.current = null;
            setCommittedState({
              scopeKey: currentScopeKey,
              image: null,
              frame: null,
              overlayMetadata: null,
              overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
              matchedPresentation: null,
              status: 'UNAVAILABLE',
              error: decodeError,
              errorStatus: null,
            });
            // Aborting suppresses both EOF and network recovery callbacks.
            // Own the reconnect here, with one timer scoped to this subscription.
            policy.decodeAttempts += 1;
            const delay = getBoundedBackoffMs(DECODE_RETRY_MS, policy.decodeAttempts);
            policy.retryAt = Date.now() + delay;
            scheduleReconnect(delay);
            break;
          }

          // 1. Scope / abort check after decode
          if (generationRef.current !== streamGeneration || controller.signal.aborted) {
            break;
          }

          // 2. In-flight TTL invalidation check
          if (thisDecodeGen !== inFlightDecodeGeneration) {
            // Invalidate in-flight decoding when TTL expired or superseded
            nextToDecode = takeNextPendingFrame();
            continue;
          }

          // 3. Monotonic sequence check AFTER decode (within same sessionId)
          const seq = BigInt(frameToProcess.sequenceNumber);
          if (frameToProcess.sessionId === committedSessionId) {
            if (seq <= lastCommittedSeq) {
              // Older slow decode must NEVER overwrite newer frame!
              nextToDecode = takeNextPendingFrame();
              continue;
            }
          }

          // 4. Recheck capturedAt age (<2000ms / future <= 1000ms) AFTER decode
          const currentTime = now ? now() : Date.now();
          const capturedTime = Date.parse(frameToProcess.capturedAt);
          if (!Number.isFinite(capturedTime)) {
            nextToDecode = takeNextPendingFrame();
            continue;
          }
          const ageMs = currentTime - capturedTime;
          const futureMs = capturedTime - currentTime;
          if (ageMs >= 2000 || futureMs > 1000) {
            // Frame became stale during decoding!
            nextToDecode = takeNextPendingFrame();
            continue;
          }

          // 5. Valid! Commit decoded frame and image (purging cross-session overlay metadata)
          const sessionChanged =
            committedSessionId !== null && frameToProcess.sessionId !== committedSessionId;
          const viewChanged =
            !sessionChanged &&
            committedSize !== null &&
            (committedSize.width !== frameToProcess.width ||
              committedSize.height !== frameToProcess.height);
          if (sessionChanged) viewStartSeq = -1n;
          if (viewChanged) {
            // Metadata may precede the resized JPEG. Retain new-view candidates
            // but never pair them with pixels from the old coordinate system.
            viewStartSeq = seq;
            matchedSessionId = null;
            clearMatchedState();
            retainedOverlayCandidates = retainedOverlayCandidates.filter(
              (candidate) =>
                candidate.sessionId === frameToProcess.sessionId &&
                BigInt(candidate.sequenceNumber) >= seq,
            );
          }
          committedSize = { width: frameToProcess.width, height: frameToProcess.height };
          const firstViewSequence = viewStartSeq;
          const viewCandidates =
            sessionChanged || viewChanged
              ? retainedOverlayCandidates.filter(
                  (o) =>
                    o.sessionId === frameToProcess.sessionId &&
                    BigInt(o.sequenceNumber) >= firstViewSequence &&
                    currentTime - Date.parse(o.capturedAt) < 2000,
                )
              : null;
          if (sessionChanged) {
            matchedSessionId = null;
            if (retainedOverlaySessionId !== frameToProcess.sessionId) {
              clearOverlayState();
            }
            clearMatchedState();
          }
          lastCommittedSeq = seq;
          committedSessionId = frameToProcess.sessionId;
          retainedRawFrames = retainDecodedRawFrame(
            retainedRawFrames,
            { image: decodedImg, frame: frameToProcess },
            { expectedCameraExternalId: cameraExternalId, nowMs: currentTime },
          );
          const remainingTtlMs = Math.max(0, 2000 - ageMs);
          // Once raw playback resumes, a late pair must not rewind visible pixels.
          const lag = lastMatched
            ? Date.parse(frameToProcess.capturedAt) - lastMatched.capturedMs
            : Infinity;
          const resumeRaw = livePlayback && !(lag >= 0 && lag <= DEFAULT_MAX_MOVING_OVERLAY_LAG_MS);
          if (resumeRaw && lastMatched) {
            cancelRelease();
            lastMatched = null;
          }
          if (resumeRaw || recoverySequenceFloor !== null) {
            recoverySequenceFloor = BigInt(frameToProcess.sequenceNumber);
          }
          const matchedFromFrame =
            remainingTtlMs > 0
              ? resolveExactMatchForSession(frameToProcess.sessionId, currentTime)
              : undefined;

          setCommittedState((prev) => {
            const keepOverlay =
              prev.scopeKey === currentScopeKey &&
              prev.overlayMetadata !== null &&
              prev.overlayMetadata.sessionId === frameToProcess.sessionId &&
              BigInt(prev.overlayMetadata.sequenceNumber) >= firstViewSequence;
            const keepMatched =
              !resumeRaw &&
              !viewChanged &&
              prev.scopeKey === currentScopeKey &&
              prev.matchedPresentation !== null &&
              prev.matchedPresentation.frame.sessionId === frameToProcess.sessionId;
            return {
              scopeKey: currentScopeKey,
              image: decodedImg,
              frame: frameToProcess,
              overlayMetadata: viewCandidates
                ? (viewCandidates.at(-1) ?? null)
                : keepOverlay
                  ? prev.overlayMetadata
                  : null,
              trackedOverlayMetadata:
                prev.scopeKey === currentScopeKey &&
                prev.trackedOverlayMetadata?.sessionId === frameToProcess.sessionId &&
                BigInt(prev.trackedOverlayMetadata.sequenceNumber) >= firstViewSequence
                  ? prev.trackedOverlayMetadata
                  : null,
              trackedPresentation:
                prev.scopeKey === currentScopeKey && prev.trackedOverlayMetadata
                  ? (findNewestExactMatchedPresentation(
                      retainedRawFrames,
                      [prev.trackedOverlayMetadata],
                      {
                        expectedCameraExternalId: cameraExternalId,
                        expectedSessionId: frameToProcess.sessionId,
                        nowMs: currentTime,
                      },
                    )?.presentation ?? null)
                  : null,
              overlayCandidates:
                viewCandidates ?? (keepOverlay ? prev.overlayCandidates : EMPTY_OVERLAY_CANDIDATES),
              matchedPresentation:
                matchedFromFrame ?? (keepMatched ? prev.matchedPresentation : null),
              hasMatchedPresentation: matchedSessionId === frameToProcess.sessionId,
              status: 'LIVE',
              error: null,
              errorStatus: null,
            };
          });

          policy.hasCommittedValidFrame = true;
          policy.retryAt = 0;
          policy.strictRetryAt = 0;
          policy.missingRetryAfter429Attempts = 0;
          policy.repeated503Attempts = 0;
          policy.decodeAttempts = 0;
          policy.postLiveTimeoutAttempts = 0;
          policy.error = null;
          policy.errorStatus = null;
          clearFirstFrameDeadline();
          // 6. TTL uses REMAINING capture lifetime, not flat 2000ms after decoding!
          if (stallTimerRef.current) {
            clearTimeout(stallTimerRef.current);
            stallTimerRef.current = null;
          }

          if (remainingTtlMs <= 0) {
            // Frame already reached 2s age threshold
            inFlightDecodeGeneration++;
            pendingFrame = null;
            pendingTrackedFrame = null;
            clearOverlayState();
            clearMatchedState();
            setCommittedState({
              scopeKey: currentScopeKey,
              image: null,
              frame: null,
              overlayMetadata: null,
              overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
              matchedPresentation: null,
              status: 'STALLED',
              error: null,
              errorStatus: null,
            });
            armFirstFrameDeadline();
          } else {
            stallTimerRef.current = setTimeout(() => {
              if (generationRef.current !== streamGeneration || controller.signal.aborted) {
                return;
              }
              // Expire the visible pair, not a new session still decoding.
              // Its own frame age is checked again before commit.
              const handoff = receivedSessionId !== frameToProcess.sessionId;
              if (handoff && overlayMetadataVersion === 2) {
                // Expiry belongs to the old image. New metadata and the
                // pending decode have their own freshness checks.
                setCommittedState((prev) => ({
                  ...prev,
                  frame: null,
                  image: null,
                  status: 'STALLED',
                }));
                return;
              }
              if (!handoff) {
                inFlightDecodeGeneration++;
                pendingFrame = null;
                pendingTrackedFrame = null;
              }
              if (!handoff || retainedOverlaySessionId !== receivedSessionId) clearOverlayState();
              clearMatchedState();
              setCommittedState({
                scopeKey: currentScopeKey,
                image: null,
                frame: null,
                overlayMetadata: retainedOverlayCandidates.at(-1) ?? null,
                overlayCandidates: [...retainedOverlayCandidates],
                matchedPresentation: null,
                status: 'STALLED',
                error: null,
                errorStatus: null,
              });
              armFirstFrameDeadline();
            }, remainingTtlMs);
          }

          // Check if a retained tracked frame or newer frame arrived while decoding
          nextToDecode = takeNextPendingFrame();
        }
      } finally {
        isDecoding = false;
        pendingFrame = null;
        pendingTrackedFrame = null;
      }
    };

    const flushCatchUp = () => {
      cancelCatchUp();
      if (isDecoding || generationRef.current !== streamGeneration || controller.signal.aborted)
        return;
      const next = takeNextPendingFrame();
      if (next) void runDecodeLoop(next);
    };

    const onFrame = (incomingFrame: CameraMediaFrame) => {
      if (generationRef.current !== streamGeneration || controller.signal.aborted) {
        return;
      }
      // Check before invalidating the current view or replacing a queued JPEG.
      const incomingSeq = parseNonNegativeSequence(incomingFrame.sequenceNumber);
      const age = (now ? now() : Date.now()) - Date.parse(incomingFrame.capturedAt);
      if (
        incomingFrame.cameraExternalId !== cameraExternalId ||
        retiredSessions.has(incomingFrame.sessionId) ||
        incomingSeq === null ||
        !Number.isFinite(age) ||
        age >= 2000 ||
        age < -1000 ||
        (incomingFrame.sessionId === committedSessionId && incomingSeq <= lastCommittedSeq) ||
        (pendingFrame?.sessionId === incomingFrame.sessionId &&
          incomingSeq <= BigInt(pendingFrame.sequenceNumber))
      )
        return;
      if (receivedSessionId !== null && receivedSessionId !== incomingFrame.sessionId) {
        // Never evict a retired identity while this subscription can still replay it.
        // If a noisy source exhausts the bound, use the existing reconnect deadline.
        if (retiredSessions.size >= 64) {
          armFirstFrameDeadline();
          return;
        }
        retiredSessions.add(receivedSessionId);
        cancelRelease();
        inFlightDecodeGeneration++;
        armFirstFrameDeadline();
      }
      if (
        catchUpTimer !== undefined &&
        (receivedSessionId !== incomingFrame.sessionId ||
          committedSize?.width !== incomingFrame.width ||
          committedSize.height !== incomingFrame.height)
      ) {
        cancelCatchUp();
        pendingFrame = null;
      }
      // Legacy viewers keep the last exact pair until replacement decode.
      // Retire old packets immediately without clearing that pair early.
      if (
        overlayMetadataVersion === 2 &&
        receivedSessionId !== null &&
        receivedSessionId !== incomingFrame.sessionId
      ) {
        trackedFrontier = -1n;
        // A replacement session in this scope can reuse the last raw image
        // only until its original deadline. Never retain the old AI layer.
        clearOverlayState();
        clearMatchedState();
        matchedSessionId = null;
        setCommittedState((prev) => ({
          ...prev,
          overlayMetadata: null,
          overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
          matchedPresentation: null,
          trackedOverlayMetadata: null,
          trackedPresentation: null,
          hasMatchedPresentation: false,
        }));
      }
      if (
        pendingTrackedFrame !== null &&
        pendingTrackedFrame.sessionId !== incomingFrame.sessionId
      ) {
        pendingTrackedFrame = null;
      }
      receivedSessionId = incomingFrame.sessionId;
      if (isDecoding || catchUpTimer !== undefined) {
        // Retain ONLY newest pending frame, dropping older queued ones
        pendingFrame = incomingFrame;
      } else {
        runDecodeLoop(incomingFrame);
      }
    };

    const onOverlayMetadata = (incomingOverlay: CameraPresentationOverlay) => {
      if (generationRef.current !== streamGeneration || controller.signal.aborted) {
        return;
      }
      if (
        incomingOverlay.cameraExternalId !== cameraExternalId ||
        retiredSessions.has(incomingOverlay.sessionId)
      ) {
        return;
      }
      const currentTime = now ? now() : Date.now();
      const capturedTime = Date.parse(incomingOverlay.capturedAt);
      if (!Number.isFinite(capturedTime)) return;
      const ageMs = currentTime - capturedTime;
      const futureMs = capturedTime - currentTime;
      if (ageMs >= 2000 || futureMs > 1000) return;
      const incomingSequence = parseNonNegativeSequence(incomingOverlay.sequenceNumber);
      if (incomingSequence === null) return;
      if (incomingOverlay.sessionId === committedSessionId && incomingSequence < viewStartSeq)
        return;

      if (retainedOverlaySessionId !== incomingOverlay.sessionId) {
        retainedOverlaySessionId = incomingOverlay.sessionId;
        retainedOverlayCandidates = [incomingOverlay];
      } else {
        if (
          retainedOverlayCandidates.some(
            (candidate) =>
              candidate.sequenceNumber === incomingOverlay.sequenceNumber &&
              candidate.capturedAt === incomingOverlay.capturedAt &&
              (candidate.overlayStage === incomingOverlay.overlayStage ||
                candidate.overlayStage === 'TRACKED_ANALYSIS'),
          )
        )
          return;
        retainedOverlayCandidates = [
          ...retainedOverlayCandidates.filter(
            (candidate) =>
              candidate.sequenceNumber !== incomingOverlay.sequenceNumber ||
              candidate.capturedAt !== incomingOverlay.capturedAt,
          ),
          incomingOverlay,
        ]
          .sort((a, b) => {
            const aSequence = BigInt(a.sequenceNumber);
            const bSequence = BigInt(b.sequenceNumber);
            return aSequence < bSequence ? -1 : aSequence > bSequence ? 1 : 0;
          })
          .slice(-MAX_RETAINED_OVERLAY_CANDIDATES);
      }
      const snapshotCandidates = [...retainedOverlayCandidates];
      const newestOverlay = snapshotCandidates[snapshotCandidates.length - 1]!;
      const activeSessionForMatch = committedSessionId ?? incomingOverlay.sessionId;
      retainedRawFrames = pruneDecodedRawFrames(retainedRawFrames, {
        expectedSessionId: activeSessionForMatch,
        nowMs: currentTime,
      });
      const exactMatch = resolveExactMatchForSession(
        activeSessionForMatch,
        currentTime,
        incomingSequence,
      );

      setCommittedState((prev) => {
        // Keep replacement metadata buffered until its JPEG is decoded.
        if (
          prev.scopeKey !== currentScopeKey ||
          (prev.frame && prev.frame.sessionId !== newestOverlay.sessionId)
        )
          return prev;
        return {
          ...prev,
          overlayMetadata: newestOverlay,
          overlayCandidates: snapshotCandidates,
          ...(exactMatch ? { matchedPresentation: exactMatch, hasMatchedPresentation: true } : {}),
        };
      });
      // AI can skip the visible JPEG and finish the queued one first.
      // Decode that exact pair before the next raw arrival replaces its pixels.
      if (
        catchUpTimer !== undefined &&
        (exactMatch ||
          (incomingOverlay.overlayStage !== 'PRELIMINARY_OBJECT_PREVIEW' &&
            isExactPendingRawMatch(pendingFrame, incomingOverlay)))
      )
        flushCatchUp();

      if (overlayTtlTimerRef.current) {
        clearTimeout(overlayTtlTimerRef.current);
        overlayTtlTimerRef.current = null;
      }
      const remainingOverlayTtlMs = Math.max(
        0,
        2000 - (currentTime - Date.parse(newestOverlay.capturedAt)),
      );
      overlayTtlTimerRef.current = setTimeout(() => {
        if (generationRef.current !== streamGeneration || controller.signal.aborted) {
          return;
        }
        clearOverlayCandidates();
        setCommittedState((prev) => {
          if (prev.scopeKey !== currentScopeKey || prev.overlayMetadata === null) {
            return prev;
          }
          return {
            ...prev,
            overlayMetadata: null,
            overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
          };
        });
      }, remainingOverlayTtlMs);
    };

    const onOverlayV2Metadata = (packet: CameraOverlayV2Frame) => {
      if (
        generationRef.current !== streamGeneration ||
        controller.signal.aborted ||
        packet.cameraExternalId !== cameraExternalId ||
        packet.sessionId !== receivedSessionId
      )
        return;
      if (packet.sessionId === committedSessionId && BigInt(packet.sequenceNumber) < viewStartSeq)
        return;
      const currentTime = now ? now() : Date.now();
      const age = currentTime - Date.parse(packet.capturedAt);
      if (!Number.isFinite(age) || age >= 2000 || age < -1000) return;
      // Renderer projection only; preliminary packets never enter the v1 wire parser.
      const overlay: CameraPresentationOverlay = {
        ...packet,
        overlayVersion: 1,
        detections: packet.overlayStage === 'TRACKED_ANALYSIS' ? packet.detections : [],
        zoneDetections: packet.overlayStage === 'TRACKED_ANALYSIS' ? packet.zoneDetections : [],
      };
      if (packet.overlayStage === 'TRACKED_ANALYSIS') {
        if (BigInt(packet.sequenceNumber) <= trackedFrontier) return;
        trackedFrontier = BigInt(packet.sequenceNumber);
        if (isDecoding && isExactPendingRawMatch(pendingFrame, packet)) {
          pendingTrackedFrame = pendingFrame;
        }
        setCommittedState((prev) => {
          const previous = prev.trackedOverlayMetadata;
          if (
            prev.scopeKey !== currentScopeKey ||
            (previous?.sessionId === packet.sessionId &&
              BigInt(previous.sequenceNumber) >= BigInt(packet.sequenceNumber))
          )
            return prev;
          const trackedPresentation =
            findNewestExactMatchedPresentation(retainedRawFrames, [overlay], {
              expectedCameraExternalId: cameraExternalId,
              expectedSessionId: packet.sessionId,
              nowMs: currentTime,
            })?.presentation ?? null;
          return { ...prev, trackedOverlayMetadata: overlay, trackedPresentation };
        });
        if (trackedTtlTimerRef.current) clearTimeout(trackedTtlTimerRef.current);
        trackedTtlTimerRef.current = setTimeout(() => {
          if (generationRef.current !== streamGeneration || controller.signal.aborted) return;
          setCommittedState((prev) =>
            prev.scopeKey === currentScopeKey && prev.trackedOverlayMetadata === overlay
              ? { ...prev, trackedOverlayMetadata: null, trackedPresentation: null }
              : prev,
          );
        }, 2000 - age);
      }
      onOverlayMetadata(overlay);
    };

    const requestedMetadataVersion =
      overlayMetadataVersion === 2 &&
      (legacyMetadataScopeRef.current === accessScope ||
        probeLegacyScopeRef.current === accessScope)
        ? 1
        : overlayMetadataVersion;
    probeLegacyScopeRef.current = null;
    armFirstFrameDeadline();
    managementClient
      .streamCameraVideo(token, siteId, cameraId, onFrame, {
        signal: controller.signal,
        expectedCameraExternalId: cameraExternalId,
        now,
        ...(requestedMetadataVersion !== undefined
          ? {
              transport: 'websocket' as const,
              overlayMetadataVersion: requestedMetadataVersion,
              ...(requestedMetadataVersion === 2 ? { onOverlayV2Metadata } : { onOverlayMetadata }),
            }
          : {}),
      })
      .then(() => {
        // Graceful stream EOF reached
        if (generationRef.current !== streamGeneration || controller.signal.aborted) {
          return;
        }
        clearFirstFrameDeadline();
        if (controllerRef.current === controller) controllerRef.current = null;
        policy.error = 'Video stream disconnected (EOF).';
        policy.errorStatus = null;
        inFlightDecodeGeneration++;
        pendingFrame = null;
        pendingTrackedFrame = null;
        clearOverlayState();
        clearMatchedState();
        if (stallTimerRef.current) {
          clearTimeout(stallTimerRef.current);
          stallTimerRef.current = null;
        }
        setCommittedState({
          scopeKey: currentScopeKey,
          image: null,
          frame: null,
          overlayMetadata: null,
          overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
          matchedPresentation: null,
          status: 'UNAVAILABLE',
          error: 'Video stream disconnected (EOF).',
          errorStatus: null,
        });
        // Bounded reconnect for graceful EOF (same as failure)
        scheduleReconnect(1000);
      })
      .catch((err: unknown) => {
        if (generationRef.current !== streamGeneration || controller.signal.aborted) {
          return;
        }
        clearFirstFrameDeadline();
        if (controllerRef.current === controller) controllerRef.current = null;
        inFlightDecodeGeneration++;
        pendingFrame = null;
        pendingTrackedFrame = null;
        clearOverlayState();
        clearMatchedState();
        if (stallTimerRef.current) {
          clearTimeout(stallTimerRef.current);
          stallTimerRef.current = null;
        }

        if (err instanceof ApiError) {
          if (
            requestedMetadataVersion === 2 &&
            err.status === 400 &&
            err.message === 'Unsupported camera stream query configuration'
          ) {
            legacyMetadataScopeRef.current = accessScope;
          }
          if (err.status === 401 || err.status === 403) {
            // Permanent HALT on 401/403
            policy.halted = true;
            policy.error = err.message;
            policy.errorStatus = err.status;
            setCommittedState({
              scopeKey: currentScopeKey,
              image: null,
              frame: null,
              overlayMetadata: null,
              overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
              matchedPresentation: null,
              status: 'HALTED',
              error: err.message,
              errorStatus: err.status,
            });
            if (err.status === 401 && typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('smartsite:session-expired', {
                  detail: { sessionScopes: [sessionScope] },
                }),
              );
            }
            return;
          }

          if (err.status === 429) {
            const hasExplicitRetryAfter =
              typeof err.retryAfterSeconds === 'number' &&
              Number.isFinite(err.retryAfterSeconds) &&
              err.retryAfterSeconds >= 0;
            let retryDelayMs: number;
            if (hasExplicitRetryAfter) {
              retryDelayMs = Math.max(1000, err.retryAfterSeconds! * 1000);
            } else {
              policy.missingRetryAfter429Attempts += 1;
              retryDelayMs = getBoundedBackoffMs(
                MISSING_RETRY_AFTER_429_BACKOFF_MS,
                policy.missingRetryAfter429Attempts,
              );
            }
            const nextRetryAt = Date.now() + retryDelayMs;
            policy.retryAt = nextRetryAt;
            policy.strictRetryAt = nextRetryAt;
            policy.error = err.message;
            policy.errorStatus = 429;
            setCommittedState({
              scopeKey: currentScopeKey,
              image: null,
              frame: null,
              overlayMetadata: null,
              overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
              matchedPresentation: null,
              status: 'UNAVAILABLE',
              error: err.message,
              errorStatus: 429,
            });
            scheduleReconnect(retryDelayMs);
            return;
          }

          // 503 (bounded startup warmup while uplink is ready, otherwise standard bounded backoff) or other HTTP error
          const is503 = err.status === 503;
          let retryDelayMs = 2000;
          if (is503) {
            // The WS gateway maps unsupported v2 queries to 503. Try v1 on the
            // scheduled retry only. A generic failure must not pin a downgrade.
            if (
              requestedMetadataVersion === 2 &&
              receivedSessionId === null &&
              policy.repeated503Attempts + policy.startupWarmup503Attempts > 0
            ) {
              probeLegacyScopeRef.current = accessScope;
            }
            const nowMs = Date.now();
            policy.last503At = nowMs;
            if (
              startupUplinkReadyRef.current &&
              !policy.hasCommittedValidFrame &&
              policy.startupWarmup503Attempts < STARTUP_WARMUP_MAX_503_ATTEMPTS
            ) {
              policy.startupWarmup503Attempts += 1;
              retryDelayMs = STARTUP_WARMUP_503_DELAY_MS;
            } else {
              policy.repeated503Attempts += 1;
              retryDelayMs = getBoundedBackoffMs(
                REPEATED_503_BACKOFF_MS,
                policy.repeated503Attempts,
              );
            }
            policy.retryAt = nowMs + retryDelayMs;
            policy.strictRetryAt = 0;
          }
          policy.error = err.message;
          policy.errorStatus = err.status ?? null;
          setCommittedState({
            scopeKey: currentScopeKey,
            image: null,
            frame: null,
            overlayMetadata: null,
            overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
            matchedPresentation: null,
            status: 'UNAVAILABLE',
            error: err.message,
            errorStatus: err.status ?? null,
          });
          scheduleReconnect(retryDelayMs);
          return;
        }

        // Network or stream cancellation
        policy.error = err instanceof Error ? err.message : 'Media stream connection error.';
        policy.errorStatus = null;
        setCommittedState({
          scopeKey: currentScopeKey,
          image: null,
          frame: null,
          overlayMetadata: null,
          overlayCandidates: EMPTY_OVERLAY_CANDIDATES,
          matchedPresentation: null,
          status: 'UNAVAILABLE',
          error: err instanceof Error ? err.message : 'Media stream connection error.',
          errorStatus: null,
        });
        scheduleReconnect(2000);
      });

    return () => {
      generation.current++;
      clearFirstFrameDeadline();
      controller.abort();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      inFlightDecodeGeneration++;
      pendingFrame = null;
      pendingTrackedFrame = null;
      clearOverlayState();
      clearMatchedState();
      if (stallTimerRef.current) {
        clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, [
    managementClient,
    accessScope,
    currentScopeKey,
    token,
    sessionScope,
    siteId,
    cameraId,
    cameraExternalId,
    isLive,
    enabled,
    overlayMetadataVersion,
    livePlayback,
    isScopeReady,
    isDocumentVisible,
    retryTrigger,
    now,
  ]);

  // If the same camera's browser uplink reaches WSS readiness while this hook is sleeping
  // in an initial pre-frame 503 backoff, shorten that pending 503 cooldown once (respecting
  // >= STARTUP_WARMUP_503_DELAY_MS spacing from the last 503, never bypassing 401/403/429
  // or restarting an in-flight/LIVE stream).
  useEffect(() => {
    if (!startupUplinkReady || !isScopeReady) return;
    const policy = retryPolicyRef.current;
    if (
      !policy ||
      policy.scope !== accessScope ||
      policy.halted ||
      policy.hasCommittedValidFrame ||
      policy.startupUplinkWakeUsed ||
      policy.startupWarmup503Attempts >= STARTUP_WARMUP_MAX_503_ATTEMPTS ||
      policy.errorStatus !== 503
    ) {
      return;
    }
    const nowMs = Date.now();
    if (nowMs < policy.strictRetryAt) return;
    if (controllerRef.current && !controllerRef.current.signal.aborted) return;
    const earliestRetryAt = Math.max(nowMs, policy.last503At + STARTUP_WARMUP_503_DELAY_MS);
    if (earliestRetryAt >= policy.retryAt) return;

    policy.startupUplinkWakeUsed = true;
    policy.retryAt = earliestRetryAt;

    if (!isDocumentVisible || (typeof document !== 'undefined' && document.hidden)) {
      return;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    const wakeGeneration = generationRef.current;
    const remainingDelayMs = Math.max(0, earliestRetryAt - nowMs);
    if (remainingDelayMs === 0) {
      setRetryTrigger((c) => c + 1);
      return;
    }
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      const isHidden = typeof document !== 'undefined' && document.hidden;
      if (generationRef.current === wakeGeneration && !isHidden) {
        setRetryTrigger((c) => c + 1);
      }
    }, remainingDelayMs);
  }, [startupUplinkReady, isScopeReady, isDocumentVisible, accessScope]);

  // Synchronous scope guard: if current scope does not match committed state,
  // return null immediately (zero render flash of old camera images or overlays before effect runs).
  // Retain prior outage/halt state across same-scope visibility/enable resumes so unavailable
  // sources do not flash CONNECTING before useEffect settles.
  const isScopeMatch = committedState.scopeKey === currentScopeKey;
  const retainSameScopeOutage =
    !isScopeMatch &&
    isScopeReady &&
    isDocumentVisible &&
    committedState.scopeKey.accessScope === accessScope &&
    (committedState.status === 'HALTED' || committedState.status === 'UNAVAILABLE');
  const activeImage = isScopeMatch ? committedState.image : null;
  const activeFrame = isScopeMatch ? committedState.frame : null;
  const activeOverlayMetadata = isScopeMatch ? committedState.overlayMetadata : null;
  const activeOverlayCandidates = isScopeMatch
    ? committedState.overlayCandidates
    : EMPTY_OVERLAY_CANDIDATES;
  const activeMatchedPresentation = isScopeMatch ? committedState.matchedPresentation : null;
  const activeError = isScopeMatch || retainSameScopeOutage ? committedState.error : null;
  const activeErrorStatus =
    isScopeMatch || retainSameScopeOutage ? committedState.errorStatus : null;
  const activeStatus: ScopedMediaStatus = isScopeMatch
    ? committedState.status
    : retainSameScopeOutage
      ? committedState.status
      : isScopeReady && isDocumentVisible
        ? 'CONNECTING'
        : 'IDLE';

  return {
    image: activeImage,
    frame: activeFrame,
    overlayMetadata: activeOverlayMetadata,
    trackedOverlayMetadata: isScopeMatch ? (committedState.trackedOverlayMetadata ?? null) : null,
    trackedPresentation: isScopeMatch ? (committedState.trackedPresentation ?? null) : null,
    overlayCandidates: activeOverlayCandidates,
    matchedPresentation: activeMatchedPresentation,
    hasMatchedPresentation: isScopeMatch && committedState.hasMatchedPresentation === true,
    status: activeStatus,
    error: activeError,
    errorStatus: activeErrorStatus,
    isStreaming: activeStatus === 'LIVE',
    retry,
  };
}
