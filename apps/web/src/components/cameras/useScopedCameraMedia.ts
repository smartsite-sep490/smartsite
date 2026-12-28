import { decodeMediaImage, releaseMediaImage, type CameraMediaImage } from './cameraMediaImage';
import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
  CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
import { useAuth } from '../../features/auth/auth-session';
import {
  DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
  MAX_EXACT_LIVE_BUFFER_MS,
  MAX_TRACKED_PERSON_BUFFER_MS,
  parseNonNegativeSequence,
  zonePolygonsRevisionSignature,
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
// A 15 fps stream needs 18 intervals plus the source image at the 1.2s limit.
// The independent pixel and capture-age caps still apply.
const LIVE_PERSON_FRAME_LIMIT = 19;
const EMPTY_OVERLAY_CANDIDATES: readonly CameraOverlayMetadataFrame[] = [];
const MAX_PLAYOUT_DELAY_MS = 750;
const EMPTY_SCENE_DELAY_MS = 450;
const SINGLE_EMPTY_GRACE_MS = 160;
// Three missed capture intervals at 15 fps indicate opening congestion.
const STARTUP_TRANSIT_GROWTH_MS = 200;
const REJOIN_COOLDOWN_MS = 3000;
const MISSING_RETRY_AFTER_429_BACKOFF_MS = [2000, 4000, 8000, 15000, 30000] as const;
const REPEATED_503_BACKOFF_MS = [2000, 4000, 8000, 15000] as const;
// Allow the 5s WebSocket handshake to report authorization/rate-limit failures.
const LIVE_RECONNECT_DEADLINE_MS = 6000;
const TRANSPORT_RECOVERY_WINDOW_MS = 10_000;
// Prove cadence before racing a stalled opener. The 10 s recovery budget
// limits subsequent attempts and must not delay the first one.
const FAST_VIEWER_MIN_RUNTIME_MS = MAX_MATCHED_PRESENTATION_AGE_MS;
const FAST_VIEWER_SILENCE_MS = 550;
const STALLED_FRAME_GRACE_MS = 4000;
const STARTUP_WARMUP_503_DELAY_MS = 1500;
const STARTUP_WARMUP_MAX_503_ATTEMPTS = 4;
const DECODE_RETRY_MS = [3000, 6000, 12000, 30000] as const;
const FIRST_FRAME_DEADLINE_MS = 10000;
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
  image: CameraMediaImage | null;
  frame: CameraMediaFrame | null;
  overlayMetadata: CameraPresentationOverlay | null;
  trackedOverlayMetadata?: CameraPresentationOverlay | null;
  trackedPresentation?: MatchedCameraPresentation | null;
  overlayCandidates: readonly CameraOverlayMetadataFrame[];
  matchedPresentation?: MatchedCameraPresentation | null;
  /** Once analysis starts, keep its presentation separate from newer raw pixels. */
  hasMatchedPresentation?: boolean;
  /** Remaining capture lifetime (ms) when the committed live frame was posted. */
  committedFrameRemainingTtlMs?: number | null;
  status: ScopedMediaStatus;
  error: string | null;
  errorStatus: number | null;
  isStreaming: boolean;
  retry: () => void;
}

type ViewerFrontier = { sessionId: string; sequence: bigint };

function repeatsViewerFrame(frame: CameraMediaFrame, frontier: ViewerFrontier | null) {
  return (
    frontier?.sessionId === frame.sessionId && BigInt(frame.sequenceNumber) <= frontier.sequence
  );
}

// Pre-decode the first newly authorised frame and at most one backup. Adopt the same socket
// at commit so rotation neither reuses old pixels nor opens a third viewer.
function prepareViewer(
  client: SmartSiteManagementClient,
  token: string,
  site: string,
  camera: string,
  external: string,
  frontier: ViewerFrontier | null,
) {
  const controller = new AbortController();
  let ready!: () => void;
  const prepared = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let seed: CameraMediaFrame | undefined;
  // Keep one compressed successor while the first decode races the auth deadline.
  let latest: CameraMediaFrame | undefined;
  let latestMetadata: CameraOverlayV2Frame | undefined;
  let image: CameraMediaImage | undefined;
  let metadata: CameraOverlayV2Frame | undefined;
  let sink: ((frame: CameraMediaFrame) => void) | undefined;
  let overlaySink: ((packet: CameraOverlayV2Frame) => void) | undefined;
  let ended = false;
  let backupScheduled = false;
  const decodeCandidate = async (candidate: CameraMediaFrame) => {
    let decoded: CameraMediaImage;
    try {
      decoded = await decodeMediaImage(candidate);
    } catch {
      // The normal stream path still handles decode failures at adoption.
      // Do not cut short a pending backup or the existing auth deadline.
      return;
    }
    if (
      sink ||
      ended ||
      controller.signal.aborted ||
      image ||
      (candidate !== seed && candidate !== latest)
    ) {
      releaseMediaImage(decoded);
      return;
    }
    if (candidate === latest) {
      seed = candidate;
      metadata = latestMetadata;
      latest = undefined;
      latestMetadata = undefined;
    }
    image = decoded;
    ready();
  };
  const done = client.streamCameraVideo(
    token,
    site,
    camera,
    (frame) => {
      if (sink) {
        sink(frame);
        return;
      }
      if (frame.cameraExternalId !== external || repeatsViewerFrame(frame, frontier)) return;
      if (seed) {
        const previous = latest ?? seed;
        if (
          frame.sessionId === previous.sessionId &&
          BigInt(frame.sequenceNumber) <= BigInt(previous.sequenceNumber)
        )
          return;
        latest = frame;
        latestMetadata = undefined;
        // Coalesce replay bursts before spending our one extra decode. The
        // regular live loop remains serial after the handover.
        if (!backupScheduled && !image) {
          backupScheduled = true;
          queueMicrotask(() => {
            if (latest && !sink && !ended && !controller.signal.aborted && !image)
              void decodeCandidate(latest);
          });
        }
        return;
      }
      seed = frame;
      void decodeCandidate(frame);
    },
    {
      signal: controller.signal,
      expectedCameraExternalId: external,
      transport: 'websocket',
      overlayMetadataVersion: 2,
      onOverlayV2Metadata(packet) {
        if (overlaySink) overlaySink(packet);
        else if (
          latest &&
          packet.sessionId === latest.sessionId &&
          packet.sequenceNumber === latest.sequenceNumber
        )
          latestMetadata = packet;
        else if (
          seed &&
          packet.sessionId === seed.sessionId &&
          packet.sequenceNumber === seed.sequenceNumber
        )
          metadata = packet;
      },
    },
  );
  const discardSeed = () => {
    releaseMediaImage(image);
    image = undefined;
    seed = undefined;
    metadata = undefined;
    latest = undefined;
    latestMetadata = undefined;
  };
  const finish = () => {
    ended = true;
    discardSeed();
    ready();
  };
  let failure: unknown;
  void done.then(finish, (error) => {
    failure = error;
    finish();
  });
  const close = () => {
    controller.abort();
    discardSeed();
    ready();
  };
  return {
    token,
    prepared,
    shouldReplace(at: number, accepted: ViewerFrontier | null, retired: ReadonlySet<string>) {
      // Propagate terminal rejections through the normal viewer error policy.
      if (ended) return failure instanceof ApiError && failure.status !== undefined;
      if (!image || !seed || retired.has(seed.sessionId) || repeatsViewerFrame(seed, accepted))
        return false;
      const age = at - Date.parse(seed.capturedAt);
      return age >= -1000 && age < 2000;
    },
    close,
    adopt(
      signal: AbortSignal,
      frame: (f: CameraMediaFrame, img?: CameraMediaImage) => void,
      overlay: (p: CameraOverlayV2Frame) => void,
    ) {
      signal.addEventListener('abort', close, { once: true });
      sink = frame;
      overlaySink = overlay;
      if (seed && !ended && !controller.signal.aborted) {
        // Never block the new stream by decoding the same stalled seed twice.
        if (!latest || (image && latest.sessionId === seed.sessionId)) {
          const preparedImage = image;
          image = undefined;
          frame(seed, preparedImage);
          if (metadata) overlay(metadata);
        }
        if (latest) {
          frame(latest);
          if (latestMetadata) overlay(latestMetadata);
        }
      }
      discardSeed();
      return done.finally(() => signal.removeEventListener('abort', close));
    },
  };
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
    nextTransportRecoveryAt: number;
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
    image: CameraMediaImage | null;
    frame: CameraMediaFrame | null;
    overlayMetadata: CameraPresentationOverlay | null;
    trackedOverlayMetadata?: CameraPresentationOverlay | null;
    trackedPresentation?: MatchedCameraPresentation | null;
    overlayCandidates: readonly CameraOverlayMetadataFrame[];
    matchedPresentation: MatchedCameraPresentation | null;
    hasMatchedPresentation?: boolean;
    committedFrameRemainingTtlMs?: number | null;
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

  // Release only after React has painted the replacement. Raw, exact and
  // tracked presentations may hold different frames across a token handover.
  const [bitmaps] = useState(() => new Set<ImageBitmap>());
  const frameRing = useRef<readonly DecodedRawFrameEntry[]>([]);
  useLayoutEffect(() => {
    for (const bitmap of bitmaps) {
      if (
        bitmap !== committedState.image &&
        bitmap !== committedState.matchedPresentation?.image &&
        bitmap !== committedState.trackedPresentation?.image &&
        !frameRing.current.some((entry) => entry.image === bitmap)
      ) {
        bitmaps.delete(bitmap);
        bitmap.close();
      }
    }
  }, [bitmaps, committedState]);
  useLayoutEffect(
    () => () => {
      for (const bitmap of bitmaps) bitmap.close();
      bitmaps.clear();
    },
    [bitmaps],
  );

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

  const { manager, epoch } = useAuth();
  const viewerSocket = useRef<AbortController | null>(null);
  const warm = useRef<ReturnType<typeof prepareViewer> | null>(null);
  // Only the position survives token renewal. Reauthenticate and decode all pixels anew.
  const viewerFrontier = useRef<ViewerFrontier | null>(null);
  // Cancel speculative work on any scope change except the token itself.
  useLayoutEffect(
    () => () => {
      warm.current?.close();
      warm.current = null;
      viewerFrontier.current = null;
    },
    [
      manager,
      epoch,
      managementClient,
      apiUrl,
      sessionScope,
      siteId,
      cameraId,
      cameraExternalId,
      isLive,
      enabled,
      isDocumentVisible,
      overlayMetadataVersion,
    ],
  );

  useEffect(() => {
    if (
      !manager ||
      !token ||
      !siteId ||
      !cameraId ||
      !cameraExternalId ||
      overlayMetadataVersion !== 2 ||
      committedState.status !== 'LIVE' ||
      committedState.scopeKey !== currentScopeKey ||
      manager.getSnapshot().epoch !== epoch ||
      manager.getSnapshot().token !== token
    )
      return;
    return manager.watchViewer(token, async (next, client) => {
      if (document.hidden || controllerRef.current?.signal.aborted !== false) return;
      warm.current?.close();
      // Free this viewer's slot before opening the replacement. Keep the
      // capture TTL and scope cleanup active until the credential commit.
      viewerSocket.current?.abort();
      const pending = prepareViewer(
        client,
        next,
        siteId,
        cameraId,
        cameraExternalId,
        viewerFrontier.current,
      );
      warm.current = pending;
      await pending.prepared;
    });
  }, [
    manager,
    epoch,
    token,
    siteId,
    cameraId,
    cameraExternalId,
    overlayMetadataVersion,
    committedState.status,
    committedState.scopeKey,
    currentScopeKey,
  ]);

  // Begin reauthentication during the same commit that clears previous pixels.
  // Never keep a previous credential's frame while the new socket authenticates.
  useLayoutEffect(() => {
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
        nextTransportRecoveryAt: 0,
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
    let frameDeadline: ReturnType<typeof setTimeout> | undefined;
    const clearFrameDeadline = () => {
      clearTimeout(frameDeadline);
      frameDeadline = undefined;
    };
    const armFrameDeadline = (
      delay = policy.hasCommittedValidFrame ? LIVE_RECONNECT_DEADLINE_MS : FIRST_FRAME_DEADLINE_MS,
    ) => {
      if (frameDeadline !== undefined) return;
      frameDeadline = setTimeout(() => {
        frameDeadline = undefined;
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
        if (policy.halted) return;
        if (policy.hasCommittedValidFrame) {
          policy.postLiveTimeoutAttempts += 1;
          const retryDelayMs = getBoundedBackoffMs(
            [1000, ...REPEATED_503_BACKOFF_MS],
            policy.postLiveTimeoutAttempts,
          );
          policy.retryAt = Date.now() + retryDelayMs;
          policy.strictRetryAt = 0;
          scheduleReconnect(retryDelayMs);
        } else {
          const backoff = getBoundedBackoffMs(
            REPEATED_503_BACKOFF_MS,
            ++policy.repeated503Attempts,
          );
          policy.retryAt = Date.now() + backoff;
          scheduleReconnect(backoff);
        }
      }, delay);
    };

    // Decoding state machine:
    // - At most ONE decoding job is active at any time.
    // - Holds at most ONE newest pending raw frame, plus at most ONE bounded tracked raw frame
    //   when exact TRACKED_ANALYSIS metadata arrived before a newer raw frame overwrote pendingFrame.
    // - inFlightDecodeGeneration is incremented on TTL expiry or scope change to invalidate in-flight decoding.
    let isDecoding = false;
    let pendingFrame: CameraMediaFrame | null = null;
    let pendingTrackedFrame: CameraMediaFrame | null = null;
    let rawExpiresAt = 0;
    let resumeExpiry: (() => void) | undefined;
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
      livePairBudgetMs: number;
      capturedMs: number;
      sessionId: string;
      sequence: bigint;
      matchedAt?: number;
      geometry: string;
      anchor: CameraPresentationOverlay['zoneAnchor'];
      overlayStage?: CameraPresentationOverlay['overlayStage'];
    } | null = null;
    let matchedSessionId: string | null = null;
    let recoverySequenceFloor: bigint | null = null;
    let deferredEmpty: { sequence: bigint; deadline: number } | undefined;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const cancelRelease = () => {
      deferredEmpty = undefined;
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
    };
    let preferTrackedUntil = 0;
    let personBufferUntil = 0;
    let lastDecodeAt = 0;
    let previousDecodeWasOpening = false;
    let bufferRawUntil = 0;
    let transitBufferUntil = 0;
    let initialTransit = Infinity;
    let openingUntil = 0;
    let drainingUntil = 0;
    let emptyTransitionUntil = 0;
    let lastPersonAt: number | undefined;
    let lastAnalysisAt: number | undefined;
    let playoutDelayMs = 0;
    let rejoinUntil = 0;
    let nextRejoinAt = 0;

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
      resumeExpiry = undefined;
      cancelCatchUp();
      cancelRelease();
      retainedRawFrames = [];
      frameRing.current = retainedRawFrames;
      lastMatched = null;
      recoverySequenceFloor = null;
      preferTrackedUntil = 0;
      personBufferUntil = 0;
      lastDecodeAt = 0;
      previousDecodeWasOpening = false;
      bufferRawUntil = 0;
      transitBufferUntil = 0;
      openingUntil = 0;
      drainingUntil = 0;
      emptyTransitionUntil = 0;
      lastPersonAt = undefined;
      lastAnalysisAt = undefined;
      playoutDelayMs = 0;
      rejoinUntil = 0;
      nextRejoinAt = 0;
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
        lastMatched = null;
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
        // A silent socket can leave several decoded previews ahead of the
        // expired tracked pair. Bridge to the first still-fresh exact preview
        // rather than jumping past its pending tracked upgrade.
        const held = lastMatched;
        const at = now ? now() : Date.now();
        if (
          livePlayback &&
          held?.overlayStage === 'TRACKED_ANALYSIS' &&
          held.matchedAt !== undefined &&
          held.sessionId === committedSessionId &&
          held.sessionId === receivedSessionId &&
          at - lastDecodeAt > DEFAULT_MAX_MOVING_OVERLAY_LAG_MS
        ) {
          const latestCapture = retainedRawFrames.at(-1)?.capturedMs ?? at;
          const bridge = retainedRawFrames.find((entry) =>
            entry.sequence > held.sequence &&
            entry.capturedMs > held.capturedMs &&
            latestCapture - entry.capturedMs <= MAX_EXACT_LIVE_BUFFER_MS &&
            entry.capturedMs + MAX_MATCHED_PRESENTATION_AGE_MS > at + 1000 / 60 &&
            retainedOverlayCandidates.some((o) =>
              o.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' && isExactPendingRawMatch(entry.frame, o),
            ),
          );
          if (bridge) {
            const next = resolveExactMatchForSession(held.sessionId, at, undefined, bridge.sequence);
            if (next) {
              recoverySequenceFloor = bridge.sequence;
              rejoinUntil = Math.min(
                at + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
                bridge.capturedMs + MAX_MATCHED_PRESENTATION_AGE_MS,
              );
              setCommittedState((prev) =>
                prev.scopeKey === currentScopeKey && prev.frame?.sessionId === held.sessionId
                  ? { ...prev, matchedPresentation: next }
                  : prev,
              );
              return;
            }
          }
        }
        lastMatched = null;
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
      bridgeSequence?: bigint,
    ): MatchedCameraPresentation | undefined => {
      const latestRawAgeMs = currentTime - (retainedRawFrames.at(-1)?.capturedMs ?? currentTime);
      const suppressPreliminary =
        livePlayback &&
        (currentTime < Math.max(bufferRawUntil, preferTrackedUntil, transitBufferUntil) ||
          (currentTime < personBufferUntil &&
            currentTime < bufferRawUntil + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS &&
            latestRawAgeMs > MAX_EXACT_LIVE_BUFFER_MS));
      const exactMatch = findNewestExactMatchedPresentation(
        retainedRawFrames,
        bridgeSequence !== undefined
          ? retainedOverlayCandidates.filter((o) => BigInt(o.sequenceNumber) === bridgeSequence)
          : suppressPreliminary
          ? retainedOverlayCandidates.filter((o) => o.overlayStage !== 'PRELIMINARY_OBJECT_PREVIEW')
          : retainedOverlayCandidates,
        {
          expectedCameraExternalId: cameraExternalId,
          nowMs: currentTime,
          expectedSessionId,
          previousMatched: lastMatched,
        },
      );
      // Debounce one missed detection by holding the original image and boxes
      // together. A second empty sequence is evidence of departure. Repeated
      // raw callbacks must never extend the deadline or count as new misses.
      const held = lastMatched;
      const nextOverlay = exactMatch?.presentation.overlayMetadata;
      // Allow one capture interval plus jitter at 10 Hz, without restarting
      // the hold on repeated callbacks for the same empty frame.
      const graceDeadline = deferredEmpty?.deadline ?? Math.min(
        (held?.matchedAt ?? -Infinity) + 260,
        currentTime + 120,
      );
      const deferEmpty =
        livePlayback &&
        held?.sessionId === expectedSessionId &&
        held.overlayStage === 'TRACKED_ANALYSIS' &&
        (deferredEmpty !== undefined || currentTime - (held.matchedAt ?? -Infinity) <= SINGLE_EMPTY_GRACE_MS) &&
        currentTime < graceDeadline &&
        recoverySequenceFloor === null &&
        bridgeSequence === undefined &&
        exactMatch &&
        nextOverlay?.overlayStage === 'TRACKED_ANALYSIS' &&
        nextOverlay.zoneAnchor === held.anchor &&
        zonePolygonsRevisionSignature(nextOverlay.zonePolygons) === held.geometry &&
        !nextOverlay.detections.length &&
        !nextOverlay.zoneDetections.length &&
        exactMatch.capturedMs >= held.capturedMs &&
        exactMatch.capturedMs - held.capturedMs <= SINGLE_EMPTY_GRACE_MS &&
        (deferredEmpty === undefined || exactMatch.sequence === deferredEmpty.sequence);
      if (!exactMatch || deferEmpty) {
        if (deferEmpty && exactMatch && deferredEmpty === undefined) {
          cancelRelease();
          deferredEmpty = { sequence: exactMatch.sequence, deadline: graceDeadline };
        }
        const deadline =
          deferredEmpty !== undefined
            ? graceDeadline
            : (held?.matchedAt ?? -Infinity) + TRACKED_HOLD_MS;
        if (
          releaseTimer === undefined &&
          held?.sessionId === expectedSessionId &&
          held.overlayStage === 'TRACKED_ANALYSIS' &&
          held.matchedAt !== undefined &&
          currentTime < deadline &&
          (deferredEmpty !== undefined ||
            retainedOverlayCandidates.some(
              (candidate) =>
                candidate.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
                candidate.sessionId === expectedSessionId &&
                BigInt(candidate.sequenceNumber) > held.sequence,
            ))
        ) {
          releaseTimer = setTimeout(() => {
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
          }, deadline - currentTime);
        }
        return undefined;
      }
      // Measure AI delay relative to decoded video. Both streams share network latency.
      const rawLeadMs = Math.max(
        0,
        (retainedRawFrames.at(-1)?.capturedMs ?? exactMatch.capturedMs) - exactMatch.capturedMs,
      );
      const trackedLive =
        livePlayback && exactMatch.presentation.overlayMetadata.overlayStage === 'TRACKED_ANALYSIS';
      // Raw pixels resume after expiry; delayed analysis must not rewind that recovery.
      if (
        livePlayback &&
        !trackedLive &&
        rawLeadMs > DEFAULT_MAX_MOVING_OVERLAY_LAG_MS &&
        recoverySequenceFloor !== null &&
        exactMatch.sequence >= recoverySequenceFloor
      )
        return undefined;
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
        } else if (
          catchUpTimer === undefined &&
          (!livePlayback || arrival === exactMatch.sequence) &&
          currentTime >= nextRejoinAt &&
          (trackedLive ? rawLeadMs : currentTime - exactMatch.capturedMs) <=
            MAX_EXACT_LIVE_BUFFER_MS
        ) {
          rejoinUntil = currentTime + MAX_EXACT_LIVE_BUFFER_MS;
          nextRejoinAt = currentTime + REJOIN_COOLDOWN_MS;
        }

        return undefined;
      }
      const wasFirstMatch = matchedSessionId === null;
      recoverySequenceFloor = null;
      cancelRelease();
      rejoinUntil = nextRejoinAt = 0;
      matchedSessionId = exactMatch.presentation.frame.sessionId;
      const { detections, zoneDetections } = exactMatch.presentation.overlayMetadata;
      const hasPerson = detections.length > 0 || zoneDetections.length > 0;
      const livePairBudgetMs =
        bridgeSequence !== undefined
          ? MAX_EXACT_LIVE_BUFFER_MS
          : trackedLive && hasPerson
          ? Math.min(MAX_TRACKED_PERSON_BUFFER_MS, rawLeadMs + MAX_EXACT_LIVE_BUFFER_MS)
          : trackedLive
            ? Math.min(MAX_EXACT_LIVE_BUFFER_MS, rawLeadMs + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS)
            : DEFAULT_MAX_MOVING_OVERLAY_LAG_MS;
      // Metadata may beat JPEG decoding on the opening pair. In that case
      // the receive callback had no committed session to prime playback.
      if (
        trackedLive &&
        hasPerson &&
        currentTime >= personBufferUntil &&
        currentTime - exactMatch.capturedMs > MAX_EXACT_LIVE_BUFFER_MS
      ) {
        personBufferUntil = currentTime + MAX_MATCHED_PRESENTATION_AGE_MS;
        bufferRawUntil = personBufferUntil;
        transitBufferUntil = personBufferUntil;
        playoutDelayMs = MAX_PLAYOUT_DELAY_MS;
      } else if (
        livePlayback &&
        exactMatch.presentation.overlayMetadata.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
        wasFirstMatch &&
        currentTime >= transitBufferUntil &&
        currentTime - exactMatch.capturedMs > MAX_EXACT_LIVE_BUFFER_MS
      ) {
        // An opening preliminary preview on a high-transit stream indicates
        // active AI before the first tracked packet finishes; buffer follow-up
        // raw frames within their capture TTL without delaying the initial image.
        transitBufferUntil = currentTime + MAX_MATCHED_PRESENTATION_AGE_MS;
        bufferRawUntil = transitBufferUntil;
        playoutDelayMs = MAX_PLAYOUT_DELAY_MS;
      }
      lastMatched = {
        livePairBudgetMs,
        capturedMs: exactMatch.capturedMs,
        geometry: zonePolygonsRevisionSignature(exactMatch.presentation.overlayMetadata.zonePolygons),
        anchor: exactMatch.presentation.overlayMetadata.zoneAnchor,
        matchedAt: hasPerson ? currentTime : undefined,
        sessionId: exactMatch.presentation.frame.sessionId,
        sequence: exactMatch.sequence,
        overlayStage: exactMatch.presentation.overlayMetadata.overlayStage,
      };
      scheduleMatchedTtl(exactMatch.capturedMs, currentTime);
      return trackedLive || bridgeSequence !== undefined
        ? { ...exactMatch.presentation, livePairBudgetMs }
        : exactMatch.presentation;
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

    // A WebSocket burst can replace the JPEG before its matching analysis
    // arrives in the same decode turn. Prioritize a known match over speculative decoding.
    const burst: CameraMediaFrame[] = [];
    // Analysis can arrive after more than four JPEGs in the same decode turn.
    // Keep a small compressed lookback for an exact hit, with bounded decode work.
    const rememberBurst = (frame: CameraMediaFrame) => {
      burst.push(frame);
      const maxFrames =
        (now ? now() : Date.now()) < personBufferUntil ? 8 : MAX_RETAINED_OVERLAY_CANDIDATES;
      if (burst.length > maxFrames) burst.splice(0, burst.length - maxFrames);
      if (burst.length > MAX_RETAINED_OVERLAY_CANDIDATES) {
        let chars = burst.reduce((sum, item) => sum + item.imageDataUrl.length, 0);
        while (burst.length > MAX_RETAINED_OVERLAY_CANDIDATES && chars > 1024 * 1024)
          chars -= burst.shift()!.imageDataUrl.length;
      }
    };
    let decodeStartedAt = 0;
    let extraDecodes = 0;
    const takeNextPendingFrame = (): CameraMediaFrame | null => {
      // A tracked result often arrives a detector cycle after its JPEG. Retain
      // short bursts in capture order only while the decoder has spare time.
      const tick = now ? now() : Date.now();
      // A tracked packet may follow the decode turn. Preserve one extra early
      // candidate on fast decoders, still subject to the 40 ms catch-up limit.
      const budget = MAX_RETAINED_OVERLAY_CANDIDATES + Number(tick - decodeStartedAt < 16);
      if (burst.length > budget) burst.splice(0, burst.length - budget);
      // A stale head need not invalidate newer JPEGs from the same network burst.
      while (
        burst.length &&
        tick - Date.parse(burst[0]!.capturedAt) >= MAX_TRACKED_PERSON_BUFFER_MS
      )
        burst.shift();
      if (
        burst.length &&
        !pendingTrackedFrame &&
        pendingFrame &&
        tick < personBufferUntil &&
        tick - decodeStartedAt < 40 &&
        extraDecodes < budget &&
        tick - Date.parse(burst[0]!.capturedAt) < MAX_TRACKED_PERSON_BUFFER_MS
      ) {
        extraDecodes++;
        return burst.shift()!;
      }
      burst.length = 0;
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

    const runDecodeLoop = async (
      initialFrame: CameraMediaFrame,
      initialImage?: CameraMediaImage,
    ) => {
      decodeStartedAt = now ? now() : Date.now();
      extraDecodes = 0;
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

          let decodedImg: CameraMediaImage;
          try {
            decodedImg = initialImage ?? (await decodeMediaImage(frameToProcess));
            initialImage = undefined;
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
            clearFrameDeadline();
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
            releaseMediaImage(decodedImg);
            break;
          }

          // 2. In-flight TTL invalidation check
          if (thisDecodeGen !== inFlightDecodeGeneration) {
            // Invalidate in-flight decoding when TTL expired or superseded
            releaseMediaImage(decodedImg);
            nextToDecode = takeNextPendingFrame();
            continue;
          }

          // 3. Monotonic sequence check AFTER decode (within same sessionId)
          const seq = BigInt(frameToProcess.sequenceNumber);
          if (repeatsViewerFrame(frameToProcess, viewerFrontier.current)) {
            releaseMediaImage(decodedImg);
            nextToDecode = takeNextPendingFrame();
            continue;
          }

          // 4. Recheck capturedAt age (<2000ms / future <= 1000ms) AFTER decode
          const currentTime = now ? now() : Date.now();
          const capturedTime = Date.parse(frameToProcess.capturedAt);
          if (!Number.isFinite(capturedTime)) {
            releaseMediaImage(decodedImg);
            nextToDecode = takeNextPendingFrame();
            continue;
          }
          const ageMs = currentTime - capturedTime;
          const futureMs = capturedTime - currentTime;
          if (ageMs >= 2000 || futureMs > 1000) {
            // Frame became stale during decoding!
            releaseMediaImage(decodedImg);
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
          const openingFrame = committedSessionId === null || sessionChanged || viewChanged;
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

          // Before any preview, a widening transit gap can let raw playback
          // overtake the first track. Only reserve time on the second JPEG,
          // bounded by one matching interval and the existing image TTL.
          if (
            livePlayback &&
            overlayMetadataVersion === 2 &&
            !openingFrame &&
            matchedSessionId === null &&
            previousDecodeWasOpening &&
            retainedRawFrames.length === 1 &&
            bufferRawUntil === 0 &&
            ageMs > MAX_EXACT_LIVE_BUFFER_MS &&
            ageMs - (lastDecodeAt - retainedRawFrames[0]!.capturedMs) > STARTUP_TRANSIT_GROWTH_MS
          ) {
            bufferRawUntil = currentTime + MAX_EXACT_LIVE_BUFFER_MS;
            playoutDelayMs = EMPTY_SCENE_DELAY_MS;
          }
          viewerFrontier.current = { sessionId: frameToProcess.sessionId, sequence: seq };
          committedSessionId = frameToProcess.sessionId;
          if ('close' in decodedImg) bitmaps.add(decodedImg);
          retainedRawFrames = retainDecodedRawFrame(
            retainedRawFrames,
            { image: decodedImg, frame: frameToProcess },
            {
              expectedCameraExternalId: cameraExternalId,
              nowMs: currentTime,
              maxFrames:
                livePlayback && currentTime < personBufferUntil
                  ? LIVE_PERSON_FRAME_LIMIT
                  : undefined,
            },
          );
          frameRing.current = retainedRawFrames;

          if (
            recoverySequenceFloor !== null &&
            currentTime < rejoinUntil &&
            // Leave one delivery interval to publish fresh pixels before the old frame expires.
            currentTime + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS < rawExpiresAt
          ) {
            nextToDecode = takeNextPendingFrame();
            continue;
          }

          // Once raw playback resumes, a late pair must not rewind visible pixels.
          const lag = lastMatched
            ? Date.parse(frameToProcess.capturedAt) - lastMatched.capturedMs
            : Infinity;
          // A fresh opening pair can be followed by slower raw frames. Bridge
          // that transition only within the existing person deadline.
          if (openingFrame) {
            initialTransit = ageMs;
            openingUntil = currentTime + MAX_MATCHED_PRESENTATION_AGE_MS;
          }
          const slowPersonBurst =
            currentTime < personBufferUntil &&
            currentTime < bufferRawUntil + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS &&
            ageMs > MAX_EXACT_LIVE_BUFFER_MS;
          const inTransitWindow = currentTime < transitBufferUntil || slowPersonBurst;
          // Hand back to buffered video before the expiring pair would jump straight to the newest decoded image.
          // Reserve one decode interval and a 60 Hz paint tick before expiry.
          // Bursty delivery must still leave at least one 25 fps frame to paint.
          const decodeInterval = currentTime - lastDecodeAt;
          lastDecodeAt = currentTime;
          previousDecodeWasOpening = openingFrame;
          // With room for a full jitter interval, reserve one source frame
          // rather than extrapolating a single network stall as decode time.
          const reserveMs =
            slowPersonBurst &&
            ageMs + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS * 2 < MAX_MATCHED_PRESENTATION_AGE_MS
              ? Math.min(decodeInterval, 1000 / 15)
              : decodeInterval;
          const transitReserve = currentTime < Math.max(personBufferUntil, transitBufferUntil);
          // A burst can end at any point before the next 15 fps capture.
          // Before the first analysis preserve the shorter exact-pair window
          // for late people. After handback allow a full 15 fps decode interval.
          const reserveFps =
            !lastMatched && currentTime < personBufferUntil && lastAnalysisAt === undefined
              ? 25
              : 15;
          // If the first JPEG was faster than the following burst, the usual
          // reserve can skip a still-displayable exact pair. Keep one 25 fps
          // interval plus a paint tick, only until the opening buffer drains.
          const congested =
            livePlayback &&
            currentTime < openingUntil &&
            decodeInterval >= 1000 / 25 &&
            currentTime < Math.max(transitBufferUntil, bufferRawUntil + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS) &&
            !retainedOverlayCandidates.some((o) => o.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW') &&
            ageMs > MAX_MATCHED_PRESENTATION_AGE_MS - 2 * DEFAULT_MAX_MOVING_OVERLAY_LAG_MS &&
            ageMs - initialTransit > DEFAULT_MAX_MOVING_OVERLAY_LAG_MS;
          // While a queued burst drains faster than 25 fps, reserve the longer of a decode or paint tick.
          const handbackBufferedCapture =
            currentTime -
            MAX_MATCHED_PRESENTATION_AGE_MS +
            (currentTime < drainingUntil && decodeInterval < 1000 / 25
              ? Math.max(decodeInterval, 1000 / 60)
              : congested
              ? 1000 / 25 + 1000 / 60
              : transitReserve
              ? Math.min(
                  DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
                  Math.max(1000 / reserveFps, reserveMs) + 1000 / 60,
                )
              : DEFAULT_MAX_MOVING_OVERLAY_LAG_MS);
          const resumeRaw =
            livePlayback &&
            !(
              lastMatched &&
              lag >= 0 &&
              lag <= lastMatched.livePairBudgetMs &&
              (!inTransitWindow || lastMatched.capturedMs > handbackBufferedCapture)
            );
          // During a brief detector gap keep moving through retained pixels, leaving
          // headroom for the next exact analysis. The watermark can never go back.
          const floor = recoverySequenceFloor ?? lastMatched?.sequence;
          // A congested stream can deliver tracked metadata before the first
          // preview. Reserve a short window for that first person, without
          // extending pixel lifetime or delaying a healthy low-latency feed.
          // Allow one extra jitter interval only when a recent person has
          // fresh video. Leave room for rendering before the 2 s capture TTL.
          const freshVideo = ageMs <= MAX_EXACT_LIVE_BUFFER_MS;
          const recentPerson = currentTime < personBufferUntil;
          // Leave one jitter interval after the normal playout budget. At
          // one second without analysis hand control back to moving raw video.
          const holdForLatePair =
            recentPerson &&
            freshVideo &&
            (playoutDelayMs > 0 ||
              (lastAnalysisAt !== undefined &&
                currentTime - lastAnalysisAt > EMPTY_SCENE_DELAY_MS &&
                currentTime - lastAnalysisAt <
                  MAX_PLAYOUT_DELAY_MS + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS));
          const slowAnalysis =
            lastAnalysisAt !== undefined && currentTime - lastAnalysisAt > MAX_PLAYOUT_DELAY_MS;
          const personDelay = freshVideo
            ? slowAnalysis
              ? MAX_TRACKED_PERSON_BUFFER_MS
              : MAX_PLAYOUT_DELAY_MS + DEFAULT_MAX_MOVING_OVERLAY_LAG_MS
            : MAX_PLAYOUT_DELAY_MS;
          // Reserve a full detector cycle on fresh video as an empty scene
          // changes. Keep raw playback moving when delivery itself is slow.
          const emptyDelay =
            freshVideo &&
            lastAnalysisAt !== undefined &&
            currentTime - lastAnalysisAt > EMPTY_SCENE_DELAY_MS
              ? MAX_TRACKED_PERSON_BUFFER_MS / 2
              : EMPTY_SCENE_DELAY_MS;
          const delayMs = holdForLatePair
            ? personDelay
            : Math.min(
                recentPerson ? personDelay : emptyDelay,
                Math.max(
                  inTransitWindow ? DEFAULT_MAX_MOVING_OVERLAY_LAG_MS : 0,
                  bufferRawUntil -
                    currentTime +
                    playoutDelayMs +
                    (bufferRawUntil - currentTime > DEFAULT_MAX_MOVING_OVERLAY_LAG_MS
                      ? DEFAULT_MAX_MOVING_OVERLAY_LAG_MS
                      : 0),
                ),
              );
          const delayed =
            resumeRaw &&
            (currentTime < bufferRawUntil || inTransitWindow || congested) &&
            floor !== undefined &&
            !retainedOverlayCandidates.some(
              (o) =>
                o.overlayStage === 'TRACKED_ANALYSIS' && isExactPendingRawMatch(frameToProcess, o),
            )
              ? retainedRawFrames.find(
                  (entry) =>
                    entry.sequence >= floor &&
                    entry.capturedMs >= capturedTime - (congested ? Math.max(delayMs, EMPTY_SCENE_DELAY_MS) : delayMs) &&
                    entry.capturedMs > handbackBufferedCapture,
                )
              : undefined;
          const visibleFrame = delayed?.frame ?? frameToProcess;
          resumeExpiry = undefined;
          rawExpiresAt = (delayed?.capturedMs ?? capturedTime) + 2000;
          const visibleTtl = Math.max(0, rawExpiresAt - currentTime);
          if (resumeRaw && lastMatched) {
            // An expired pair must never advance the visible watermark after fallback.
            if (matchedTtlTimerRef.current) clearTimeout(matchedTtlTimerRef.current);
            matchedTtlTimerRef.current = null;
            cancelRelease();
            lastMatched = null;
          }
          if (resumeRaw || recoverySequenceFloor !== null) {
            recoverySequenceFloor = BigInt(visibleFrame.sequenceNumber);
          }
          const matchedFromFrame =
            visibleTtl > 0 && !delayed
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
              image: delayed?.image ?? decodedImg,
              frame: visibleFrame,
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
              committedFrameRemainingTtlMs: visibleTtl,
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
          clearFrameDeadline();
          // 6. TTL uses REMAINING capture lifetime, not flat 2000ms after decoding!
          if (stallTimerRef.current) {
            clearTimeout(stallTimerRef.current);
            stallTimerRef.current = null;
          }

          if (visibleTtl <= 0) {
            armFrameDeadline(STALLED_FRAME_GRACE_MS);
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
              // Only the transport preference survives until recovery or a session change.
              hasMatchedPresentation: matchedSessionId === frameToProcess.sessionId,
              status: 'STALLED',
              error: null,
              errorStatus: null,
            });
          } else {
            const expireVisible = () => {
              if (generationRef.current !== streamGeneration || controller.signal.aborted) {
                return;
              }
              // An exact analysis may advance the displayed JPEG between decodes.
              // Expire at its capture deadline, never at metadata arrival + TTL.
              const expiryTime = now ? now() : Date.now();
              const remaining = rawExpiresAt - expiryTime;
              if (remaining > 0 && receivedSessionId === frameToProcess.sessionId) {
                stallTimerRef.current = setTimeout(expireVisible, remaining);
                return;
              }
              stallTimerRef.current = null;
              armFrameDeadline(STALLED_FRAME_GRACE_MS);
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
                  committedFrameRemainingTtlMs: null,
                  status: 'STALLED',
                }));
                return;
              }
              if (!handoff || retainedOverlaySessionId !== receivedSessionId) clearOverlayState();
              // A cached opener or a buffered startup JPEG can expire between decodes.
              // Retain the timing budget for the next pair, never the expired pixels.
              // An expired visible JPEG can trail several already decoded frames.
              const holdForNextAnalysis =
                livePlayback &&
                !handoff &&
                (openingFrame || (delayed !== undefined && currentTime < openingUntil)) &&
                visibleTtl < EMPTY_SCENE_DELAY_MS &&
                matchedSessionId === frameToProcess.sessionId;
              const stillFresh =
                livePlayback && !handoff && overlayMetadataVersion === 2
                  ? pruneDecodedRawFrames(retainedRawFrames, {
                      expectedSessionId: frameToProcess.sessionId,
                      nowMs: expiryTime,
                    }).filter((entry) =>
                      entry.sequence > BigInt(visibleFrame.sequenceNumber) &&
                      (recoverySequenceFloor === null || entry.sequence > recoverySequenceFloor) &&
                      (!lastMatched || entry.sequence > lastMatched.sequence) &&
                      entry.capturedMs + MAX_MATCHED_PRESENTATION_AGE_MS > Math.max(rawExpiresAt, expiryTime),
                    )
                  : [];
              // Clearing expired pixels must not discard the ordering floor for
              // newer JPEGs decoded during this same opening burst.
              const openingDeadline = openingUntil;
              const previousDecodeAt = lastDecodeAt;
              const draining =
                (stillFresh.length >= 2 || (stillFresh.length === 1 && drainingUntil > expiryTime)) &&
                expiryTime < openingDeadline &&
                delayed !== undefined &&
                (transitBufferUntil > expiryTime || bufferRawUntil > expiryTime);
              clearMatchedState();
              if (draining) {
                openingUntil = openingDeadline;
                drainingUntil = openingDeadline;
                lastDecodeAt = previousDecodeAt;
                recoverySequenceFloor = stillFresh[0]!.sequence;
              }
              if (stillFresh.length) resumeExpiry = expireVisible;
              retainedRawFrames = stillFresh;
              frameRing.current = stillFresh;
              if (holdForNextAnalysis || draining) {
                // A cached opener can expire before the next burst even starts. Allow
                // one extra delivery interval without extending any individual JPEG TTL.
                bufferRawUntil =
                  (now ? now() : Date.now()) +
                  MAX_TRACKED_PERSON_BUFFER_MS +
                  DEFAULT_MAX_MOVING_OVERLAY_LAG_MS;
                // If the opener expired before a second JPEG arrived, absorb one source interval.
                if (openingFrame && !stillFresh.length) bufferRawUntil += 1000 / 15;
                playoutDelayMs = MAX_PLAYOUT_DELAY_MS;
                transitBufferUntil = bufferRawUntil;
                personBufferUntil = bufferRawUntil;
              }
              // A delayed opener can expire while several newer JPEGs are
              // already decoded. Bridge without inheriting any expired overlay.
              const bridge = draining ? stillFresh[0] : undefined;
              if (bridge) {
                rawExpiresAt = bridge.capturedMs + MAX_MATCHED_PRESENTATION_AGE_MS;
                resumeExpiry = undefined;
                stallTimerRef.current = setTimeout(expireVisible, rawExpiresAt - expiryTime);
              }
              setCommittedState({
                scopeKey: currentScopeKey,
                image: bridge?.image ?? null,
                frame: bridge?.frame ?? null,
                committedFrameRemainingTtlMs: bridge ? rawExpiresAt - expiryTime : null,
                overlayMetadata: retainedOverlayCandidates.at(-1) ?? null,
                overlayCandidates: [...retainedOverlayCandidates],
                matchedPresentation: null,
                // Only the transport preference survives until recovery or a session change.
                hasMatchedPresentation: matchedSessionId === frameToProcess.sessionId,
                status: bridge ? 'LIVE' : 'STALLED',
                error: null,
                errorStatus: null,
              });
            };
            stallTimerRef.current = setTimeout(expireVisible, visibleTtl);
          }

          // Check if a retained tracked frame or newer frame arrived while decoding
          nextToDecode = takeNextPendingFrame();
        }
      } finally {
        isDecoding = false;
        pendingFrame = null;
        pendingTrackedFrame = null;
        burst.length = 0;
      }
    };

    const flushCatchUp = () => {
      cancelCatchUp();
      if (isDecoding || generationRef.current !== streamGeneration || controller.signal.aborted)
        return;
      const next = takeNextPendingFrame();
      if (next) void runDecodeLoop(next);
    };

    const onFrame = (incomingFrame: CameraMediaFrame, decoded?: CameraMediaImage) => {
      if (generationRef.current !== streamGeneration || controller.signal.aborted) {
        releaseMediaImage(decoded);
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
        repeatsViewerFrame(incomingFrame, viewerFrontier.current) ||
        (pendingFrame?.sessionId === incomingFrame.sessionId &&
          incomingSeq <= BigInt(pendingFrame.sequenceNumber))
      )
        return;
      if (receivedSessionId !== null && receivedSessionId !== incomingFrame.sessionId) {
        // Never evict a retired identity while this subscription can still replay it.
        // If a noisy source exhausts the bound, use the existing reconnect deadline.
        if (retiredSessions.size >= 64) {
          armFrameDeadline();
          return;
        }
        retiredSessions.add(receivedSessionId);
        cancelRelease();
        inFlightDecodeGeneration++;
        armFrameDeadline();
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
        if (
          livePlayback &&
          isDecoding &&
          requestedMetadataVersion === 2 &&
          pendingFrame &&
          pendingFrame.sessionId === incomingFrame.sessionId &&
          pendingFrame.width === incomingFrame.width &&
          pendingFrame.height === incomingFrame.height
        ) {
          rememberBurst(pendingFrame);
        } else burst.length = 0;
        releaseMediaImage(decoded);
        pendingFrame = incomingFrame;
      } else {
        runDecodeLoop(incomingFrame, decoded);
      }
      return true;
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
        ].sort((a, b) => {
          const aSequence = BigInt(a.sequenceNumber);
          const bSequence = BigInt(b.sequenceNumber);
          return aSequence < bSequence ? -1 : aSequence > bSequence ? 1 : 0;
        });
        if (retainedOverlayCandidates.length > MAX_RETAINED_OVERLAY_CANDIDATES) {
          // Keep the only tracked result when newer previews would evict it.
          const keepFirst =
            livePlayback &&
            retainedOverlayCandidates[0]?.overlayStage === 'TRACKED_ANALYSIS' &&
            !retainedOverlayCandidates.slice(1).some((o) => o.overlayStage === 'TRACKED_ANALYSIS');
          retainedOverlayCandidates.splice(keepFirst ? 1 : 0, 1);
        }
      }
      if (
        livePlayback &&
        incomingOverlay.sessionId === committedSessionId &&
        incomingOverlay.overlayStage === 'TRACKED_ANALYSIS' &&
        currentTime - (retainedRawFrames.at(-1)?.capturedMs ?? currentTime) >
          MAX_EXACT_LIVE_BUFFER_MS
      ) {
        transitBufferUntil = currentTime + MAX_TRACKED_PERSON_BUFFER_MS;
      }
      if (
        livePlayback &&
        incomingOverlay.sessionId === committedSessionId &&
        incomingOverlay.overlayStage === 'TRACKED_ANALYSIS' &&
        (incomingOverlay.detections.length || incomingOverlay.zoneDetections.length)
      ) {
        preferTrackedUntil = currentTime + MAX_EXACT_LIVE_BUFFER_MS;
        personBufferUntil = currentTime + MAX_MATCHED_PRESENTATION_AGE_MS;
        // Rejoin from the visible preview without rewinding to an older person.
        if (
          lastMatched?.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
          incomingSequence < lastMatched.sequence &&
          currentTime >= nextRejoinAt &&
          lastMatched.capturedMs - Date.parse(incomingOverlay.capturedAt) <=
            MAX_EXACT_LIVE_BUFFER_MS
        ) {
          recoverySequenceFloor = lastMatched.sequence;
          rejoinUntil = preferTrackedUntil;
          nextRejoinAt = currentTime + REJOIN_COOLDOWN_MS;
        }
      }
      // A delayed preview confirms that analysis is active even if playback
      // suppressed its paint. Keep the matching reserve through the first burst.
      if (
        livePlayback &&
        incomingOverlay.sessionId === committedSessionId &&
        incomingOverlay.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
        currentTime < bufferRawUntil &&
        ageMs > MAX_EXACT_LIVE_BUFFER_MS &&
        transitBufferUntil === 0 &&
        lastAnalysisAt === undefined &&
        matchedSessionId === null
      ) {
        transitBufferUntil = currentTime + MAX_TRACKED_PERSON_BUFFER_MS;
        bufferRawUntil = transitBufferUntil;
        playoutDelayMs = MAX_PLAYOUT_DELAY_MS;
      }
      // A late first analysis can arrive before its preliminary preview.
      // Keep room for the next exact pair without extending any image lifetime.
      const personPacket =
        incomingOverlay.overlayStage === 'TRACKED_ANALYSIS' &&
        (incomingOverlay.detections.length > 0 || incomingOverlay.zoneDetections.length > 0);
      if (
        livePlayback &&
        incomingOverlay.sessionId === committedSessionId &&
        incomingOverlay.overlayStage === 'TRACKED_ANALYSIS' &&
        !personPacket
      ) {
        emptyTransitionUntil = currentTime + MAX_TRACKED_PERSON_BUFFER_MS;
      }
      // A low-cadence detector may have no preliminary packets between
      // people. Renew the buffer on its next sample, not on every fast frame.
      const spacedPerson =
        personPacket &&
        lastPersonAt !== undefined &&
        currentTime - lastPersonAt > EMPTY_SCENE_DELAY_MS;
      const sparsePerson =
        personPacket &&
        ageMs > MAX_EXACT_LIVE_BUFFER_MS &&
        (lastPersonAt === undefined || currentTime - lastPersonAt > EMPTY_SCENE_DELAY_MS);
      if (personPacket) lastPersonAt = currentTime;
      const latePerson =
        currentTime < personBufferUntil &&
        currentTime - Date.parse(incomingOverlay.capturedAt) > MAX_MATCHED_PRESENTATION_AGE_MS / 2;
      if (
        livePlayback &&
        incomingOverlay.sessionId === committedSessionId &&
        incomingOverlay.overlayStage === 'TRACKED_ANALYSIS' &&
        (spacedPerson ||
          currentTime < emptyTransitionUntil ||
          latePerson ||
          sparsePerson ||
          retainedOverlayCandidates.some((o) => o.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW'))
      ) {
        // Allow more jitter for slower detector cycles. Reduce the delay near expiry.
        const period =
          lastAnalysisAt === undefined ? MAX_EXACT_LIVE_BUFFER_MS : currentTime - lastAnalysisAt;
        lastAnalysisAt = currentTime;
        // One quick result does not mean the detector has caught up.
        if (latePerson || sparsePerson || period > MAX_TRACKED_PERSON_BUFFER_MS / 2)
          playoutDelayMs = MAX_PLAYOUT_DELAY_MS;
        else if (currentTime < personBufferUntil && playoutDelayMs === MAX_PLAYOUT_DELAY_MS)
          playoutDelayMs = MAX_PLAYOUT_DELAY_MS - DEFAULT_MAX_MOVING_OVERLAY_LAG_MS;
        else playoutDelayMs = 0;
        bufferRawUntil =
          currentTime +
          MAX_TRACKED_PERSON_BUFFER_MS +
          (currentTime < personBufferUntil && ageMs > MAX_EXACT_LIVE_BUFFER_MS
            ? DEFAULT_MAX_MOVING_OVERLAY_LAG_MS
            : 0);
      }
      // A preview can arrive after the analysis rather than before it.
      const personDeadline =
        lastMatched?.matchedAt !== undefined
          ? lastMatched.matchedAt + MAX_EXACT_LIVE_BUFFER_MS
          : preferTrackedUntil;
      if (
        livePlayback &&
        incomingOverlay.sessionId === committedSessionId &&
        incomingOverlay.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
        currentTime < personDeadline &&
        personDeadline + MAX_TRACKED_PERSON_BUFFER_MS - MAX_EXACT_LIVE_BUFFER_MS > bufferRawUntil
      ) {
        playoutDelayMs = MAX_PLAYOUT_DELAY_MS;
        bufferRawUntil = personDeadline + MAX_TRACKED_PERSON_BUFFER_MS - MAX_EXACT_LIVE_BUFFER_MS;
      }
      const snapshotCandidates = [...retainedOverlayCandidates];
      const newestOverlay = snapshotCandidates[snapshotCandidates.length - 1]!;
      const activeSessionForMatch = committedSessionId ?? incomingOverlay.sessionId;
      retainedRawFrames = pruneDecodedRawFrames(retainedRawFrames, {
        expectedSessionId: activeSessionForMatch,
        maxFrames:
          livePlayback && currentTime < personBufferUntil ? LIVE_PERSON_FRAME_LIMIT : undefined,
        nowMs: currentTime,
      });
      frameRing.current = retainedRawFrames;
      const exactMatch = resolveExactMatchForSession(
        activeSessionForMatch,
        currentTime,
        incomingSequence,
      );

      // A buffered JPEG can match after the previous visible image expired.
      // Restore it only within the same live session and its own capture deadline.
      let recovered = false;
      if (
        livePlayback &&
        exactMatch &&
        exactMatch.frame.sessionId === committedSessionId &&
        committedSessionId === receivedSessionId
      ) {
        const deadline = Date.parse(exactMatch.frame.capturedAt) + MAX_MATCHED_PRESENTATION_AGE_MS;
        if (stallTimerRef.current) {
          rawExpiresAt = Math.max(rawExpiresAt, deadline);
        } else if (resumeExpiry && deadline > rawExpiresAt && deadline > currentTime) {
          clearFrameDeadline();
          rawExpiresAt = deadline;
          stallTimerRef.current = setTimeout(resumeExpiry, deadline - currentTime);
          resumeExpiry = undefined;
          recovered = true;
        }
      }
      setCommittedState((prev) => {
        // Keep replacement metadata buffered until its JPEG is decoded.
        if (
          prev.scopeKey !== currentScopeKey ||
          (prev.frame && prev.frame.sessionId !== newestOverlay.sessionId)
        )
          return prev;
        return {
          ...prev,
          ...(livePlayback &&
          exactMatch &&
          ((recovered && !prev.frame && prev.status === 'STALLED') ||
            (prev.frame &&
              BigInt(exactMatch.frame.sequenceNumber) > BigInt(prev.frame.sequenceNumber)))
            ? {
                frame: exactMatch.frame,
                image: exactMatch.image,
                committedFrameRemainingTtlMs: Math.max(
                  0,
                  Date.parse(exactMatch.frame.capturedAt) +
                    MAX_MATCHED_PRESENTATION_AGE_MS -
                    currentTime,
                ),
                status: recovered ? ('LIVE' as const) : prev.status,
              }
            : {}),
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
        } else if (isDecoding && (packet.detections.length || packet.zoneDetections.length)) {
          const exact = burst.find((frame) => isExactPendingRawMatch(frame, packet));
          if (exact) pendingTrackedFrame = exact;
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
    armFrameDeadline();
    // The Backend caps each viewer at ten minutes. Re-open an authenticated
    // socket on scheduled EOF or one live transport failure. Do not extend the last frame's stall timer.
    const socket = new AbortController();
    viewerSocket.current = socket;
    const transportSignal = AbortSignal.any([controller.signal, socket.signal]);
    const watchViewer = async () => {
      let next = warm.current;
      warm.current = null;
      let replacement: ReturnType<typeof prepareViewer> | undefined;
      let replacementDeadline: ReturnType<typeof setTimeout> | undefined;
      const cancelReplacement = () => {
        clearTimeout(replacementDeadline);
        replacement?.close();
        replacement = undefined;
      };
      for (;;) {
        const openedAt = now ? now() : Date.now();
        // A half-open socket emits neither EOF nor network errors. Only race
        // the pixel TTL on established, high-cadence live feeds. Slow sources
        // and cold handshakes keep the normal no-frame deadline.
        const attempt = new AbortController();
        const signal = AbortSignal.any([transportSignal, attempt.signal]);
        let silence: ReturnType<typeof setTimeout> | undefined;
        let previous = 0;
        let fastFrames = 0;
        let freshSince: number | undefined;
        let accepted = viewerFrontier.current;
        const receive = (frame: CameraMediaFrame, image?: CameraMediaImage) => {
          if (signal.aborted) {
            releaseMediaImage(image);
            return;
          }
          if (!onFrame(frame, image) || !livePlayback || requestedMetadataVersion !== 2) return;
          const at = now ? now() : Date.now();
          // A burst near the image expiry boundary is not a recovered live feed.
          // Keep the existing race alive while the first socket drains its backlog.
          accepted = { sessionId: frame.sessionId, sequence: BigInt(frame.sequenceNumber) };
          if (at - Date.parse(frame.capturedAt) <= MAX_PLAYOUT_DELAY_MS) {
            cancelReplacement();
            if (freshSince === undefined || at - previous > 300) freshSince = at;
          } else {
            freshSince = undefined;
          }
          fastFrames =
            at - previous <= 300 ? Math.min(10, fastFrames + 1) : Math.max(0, fastFrames - 2);
          previous = at;
          clearTimeout(silence);
          if (
            fastFrames < 8 ||
            (at - openedAt < TRANSPORT_RECOVERY_WINDOW_MS &&
              (freshSince === undefined || at - freshSince < FAST_VIEWER_MIN_RUNTIME_MS)) ||
            at < policy.nextTransportRecoveryAt
          )
            return;
          silence = setTimeout(() => {
            if (
              !signal.aborted &&
              !document.hidden &&
              generationRef.current === streamGeneration &&
              !replacement &&
              rawExpiresAt > 0
            ) {
              policy.nextTransportRecoveryAt =
                (now ? now() : Date.now()) + TRANSPORT_RECOVERY_WINDOW_MS;
              const candidate = prepareViewer(
                managementClient,
                token,
                siteId,
                cameraId,
                cameraExternalId,
                viewerFrontier.current,
              );
              replacement = candidate;
              replacementDeadline = setTimeout(cancelReplacement, LIVE_RECONNECT_DEADLINE_MS);
              void candidate.prepared.then(() => {
                if (replacement !== candidate || signal.aborted) return;
                if (candidate.shouldReplace(now ? now() : Date.now(), accepted, retiredSessions))
                  attempt.abort();
                else cancelReplacement();
              });
            }
          }, FAST_VIEWER_SILENCE_MS);
        };
        transportSignal.addEventListener('abort', cancelReplacement, { once: true });
        try {
          const pending = next;
          next = null;
          if (pending && pending.token === token && requestedMetadataVersion === 2) {
            await pending.adopt(signal, receive, onOverlayV2Metadata);
          } else {
            pending?.close();
            await managementClient.streamCameraVideo(token, siteId, cameraId, receive, {
              signal,
              expectedCameraExternalId: cameraExternalId,
              now,
              ...(requestedMetadataVersion !== undefined
                ? {
                    transport: 'websocket' as const,
                    overlayMetadataVersion: requestedMetadataVersion,
                    ...(requestedMetadataVersion === 2
                      ? { onOverlayV2Metadata }
                      : { onOverlayMetadata }),
                  }
                : {}),
            });
          }
        } catch (err) {
          // A suspended renderer can lose a live socket. Do not add two more
          // seconds of blackout after the renderer resumes. Only retry a
          // previously productive stream, never an HTTP or protocol rejection.
          const failedAt = now ? now() : Date.now();
          if (
            attempt.signal.aborted &&
            !transportSignal.aborted &&
            err instanceof ApiError &&
            err.code === 'cancelled'
          ) {
            next = replacement ?? null;
            replacement = undefined;
            continue;
          }
          if (
            !(err instanceof ApiError) ||
            err.code !== 'network' ||
            err.status !== undefined ||
            requestedMetadataVersion !== 2 ||
            generationRef.current !== streamGeneration ||
            transportSignal.aborted ||
            document.hidden ||
            rawExpiresAt === 0 ||
            failedAt < policy.nextTransportRecoveryAt
          )
            throw err;
          policy.nextTransportRecoveryAt = failedAt + TRANSPORT_RECOVERY_WINDOW_MS;
          clearFrameDeadline();
          armFrameDeadline();
          continue;
        } finally {
          clearTimeout(silence);
          transportSignal.removeEventListener('abort', cancelReplacement);
          cancelReplacement();
        }
        const endedAt = now ? now() : Date.now();
        if (
          requestedMetadataVersion !== 2 ||
          generationRef.current !== streamGeneration ||
          transportSignal.aborted ||
          document.hidden ||
          endedAt - openedAt < TRANSPORT_RECOVERY_WINDOW_MS ||
          endedAt < policy.nextTransportRecoveryAt ||
          endedAt >= rawExpiresAt
        )
          return;
        // A relay can close cleanly before the ten-minute cap. Share the
        // network retry budget and leave the original pixel expiry untouched.
        policy.nextTransportRecoveryAt = endedAt + TRANSPORT_RECOVERY_WINDOW_MS;
        clearFrameDeadline();
        armFrameDeadline();
      }
    };
    void watchViewer()
      .then(() => {
        // Graceful stream EOF reached
        if (generationRef.current !== streamGeneration || transportSignal.aborted) {
          return;
        }
        clearFrameDeadline();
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
        if (generationRef.current !== streamGeneration || transportSignal.aborted) {
          return;
        }
        clearFrameDeadline();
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
      clearFrameDeadline();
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
    bitmaps,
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
    committedFrameRemainingTtlMs: isScopeMatch
      ? (committedState.committedFrameRemainingTtlMs ?? null)
      : null,
    status: activeStatus,
    error: activeError,
    errorStatus: activeErrorStatus,
    isStreaming: activeStatus === 'LIVE',
    retry,
  };
}
