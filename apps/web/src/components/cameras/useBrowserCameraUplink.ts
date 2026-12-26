import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ApiError,
  browserCameraUplinkClient,
  BrowserCameraContinuousStreamError,
  BrowserCameraUplinkError,
  type BrowserCameraContinuousStreamSession,
  type BrowserCameraUplinkClient,
} from '@smartsite/api-client';
import {
  BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
  BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS,
  BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
  BROWSER_CAMERA_UPLINK_MIN_INTERVAL_MS,
  BROWSER_CAMERA_UPLINK_START_LEASE_TTL_MS,
  type BrowserCameraUplinkStartResponse,
  type BrowserCameraUplinkStopReason,
} from '@smartsite/contracts/browser-camera-uplink';
import {
  acquireBrowserCameraStream,
  BrowserCameraCaptureError,
  encodeVideoFrameToJpeg,
  enumerateBrowserVideoDevices,
  releaseBrowserCameraStream,
  type BrowserCameraDevice,
  type EncodedBrowserFrame,
} from './browserCameraCapture';

export type BrowserCameraUplinkPhase =
  'idle' | 'starting' | 'uploading' | 'stopping' | 'stopped' | 'lease-held' | 'error' | 'revoked';

export type BrowserCameraUplinkIssue =
  | 'UNSUPPORTED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'DEVICE_BUSY'
  | 'TRACK_ENDED'
  | 'LEASE_HELD'
  | 'LEASE_EXPIRED'
  | 'VIEW_DIMENSIONS_CHANGED'
  | 'FRAME_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'UPLOAD_FAILED'
  | null;

export type BrowserCameraFrameEncoder = (
  video: HTMLVideoElement,
  limits: { maxWidth: number; maxHeight: number; maxBytes: number },
) => Promise<EncodedBrowserFrame>;

function getSessionReauth(
  session: BrowserCameraContinuousStreamSession,
): ((token: string, signal?: AbortSignal) => Promise<void>) | null {
  if (session.ready.supportsReauth !== true || typeof session.reauth !== 'function') {
    return null;
  }
  return session.reauth.bind(session);
}

export interface UseBrowserCameraUplinkOptions {
  apiUrl: string;
  token: string;
  siteId: string;
  cameraId: string;
  supported: boolean;
  canWrite: boolean;
  cameraInactive: boolean;
  onRevoked: () => void;
  refreshAccessToken?: (failedToken: string) => Promise<string>;
  client?: BrowserCameraUplinkClient;
  frameEncoder?: BrowserCameraFrameEncoder;
}

export interface BrowserCameraUplinkController {
  stream?: MediaStream | null;
  transportMode?: 'idle' | 'wss' | 'http-fallback';
  transportOwned?: boolean;
  blockedByActiveCapture?: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  phase: BrowserCameraUplinkPhase;
  issue: BrowserCameraUplinkIssue;
  devices: BrowserCameraDevice[];
  selectedDeviceId: string;
  selectDeviceId: (deviceId: string) => void;
  framesUploaded: number;
  framesDropped: number;
  lastAcceptedAt: string | null;
  uplinkStalled?: boolean;
  intervalMs: number;
  start: () => Promise<void>;
  stop: (reason?: BrowserCameraUplinkStopReason, keepalive?: boolean) => Promise<void>;
  revoke?: () => void;
}

const defaultFrameEncoder: BrowserCameraFrameEncoder = (video, limits) =>
  encodeVideoFrameToJpeg(video, limits);

const CONTINUOUS_UPGRADE_INITIAL_DELAY_MS = 5_000;
const MONITOR_ACK_TIMEOUT_MS = 10_000;
const CONTINUOUS_UPGRADE_MAX_DELAY_MS = 30_000;
const CONTINUOUS_UPGRADE_MAX_BACKOFF_EXPONENT = 3;
const CONTINUOUS_BOOTSTRAP_PROBE_DELAY_MS = 5_000;
const CONTINUOUS_BOOTSTRAP_MAX_PROBES = 6;
const CONTINUOUS_RTT_EWMA_ALPHA = 0.25;
const CONTINUOUS_RTT_SAMPLE_MAX_MS = 3_000;
// Bound HTTP->WSS handover drain to keep the first WSS frame within the 2s continuity window.
const CONTINUOUS_HANDOVER_HTTP_DRAIN_BUDGET_MS = 1_800;

function nowMonotonicMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function useBrowserCameraUplink({
  apiUrl,
  token,
  siteId,
  cameraId,
  supported,
  canWrite,
  cameraInactive,
  onRevoked,
  refreshAccessToken,
  client = browserCameraUplinkClient,
  frameEncoder = defaultFrameEncoder,
}: UseBrowserCameraUplinkOptions): BrowserCameraUplinkController {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const attachedVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackEndedListenerRef = useRef<(() => void) | null>(null);
  const leaseRef = useRef<BrowserCameraUplinkStartResponse | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const httpFallbackEpochRef = useRef(0);
  const httpFallbackActiveRef = useRef(false);
  const continuousStreamRef = useRef<BrowserCameraContinuousStreamSession | null>(null);
  const continuousStreamTokenRef = useRef<string | null>(null);
  const pendingHandoverRef = useRef<{
    session: BrowserCameraContinuousStreamSession;
    token: string;
    timer: ReturnType<typeof setTimeout> | null;
    wake: () => void;
  } | null>(null);
  const continuousLoopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const continuousUpgradeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const upgradeProbeAbortRef = useRef<AbortController | null>(null);
  const upgradeProbeTokenRef = useRef<string | null>(null);
  const wssSessionAbortRef = useRef<AbortController | null>(null);
  const continuousTransportEpochRef = useRef(0);
  const rotateContinuousTransportTokenRef = useRef<((nextToken: string) => void) | null>(null);
  const reauthInFlightRef = useRef(false);
  const reauthAttemptTokenRef = useRef<string | null>(null);
  const reauthQueuedTokenRef = useRef<string | null>(null);
  const reauthAbortRef = useRef<AbortController | null>(null);
  const reauthCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReauthCompletedMsRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const startingRef = useRef(false);
  const sequenceRef = useRef(0);
  const serverEpochRef = useRef(0);
  const lastCapturedAtMsRef = useRef(0);
  const inFlightRef = useRef(false);
  const httpInFlightRef = useRef<{ promise: Promise<void>; startedAtMonotonicMs: number } | null>(
    null,
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const pendingStopRef = useRef<Promise<void> | null>(null);
  const hasToken = Boolean(token.trim());
  const eligibleRef = useRef(supported && canWrite && !cameraInactive && hasToken);
  const mountedRef = useRef(true);
  const scopeResetNeededRef = useRef(false);
  const tokenRef = useRef(token);
  const lastNonEmptyTokenRef = useRef(token);
  const onRevokedRef = useRef(onRevoked);
  const refreshAccessTokenRef = useRef(refreshAccessToken);
  const pendingTokenRefreshRef = useRef<{
    failedToken: string;
    promise: Promise<
      | { outcome: 'refreshed'; token: string }
      | { outcome: 'transient' }
      | { outcome: 'cancelled' }
      | { outcome: 'revoke' }
    >;
  } | null>(null);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingTokenRefreshRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (tokenRef.current !== token) {
      pendingTokenRefreshRef.current = null;
    }
    tokenRef.current = token;
    if (token.trim()) {
      lastNonEmptyTokenRef.current = token;
    }
    onRevokedRef.current = onRevoked;
    refreshAccessTokenRef.current = refreshAccessToken;
  }, [onRevoked, refreshAccessToken, token]);

  const scopeKey = `${apiUrl}\u0000${siteId}\u0000${cameraId}`;
  const scopeKeyRef = useRef(scopeKey);
  useLayoutEffect(() => {
    scopeKeyRef.current = scopeKey;
  }, [scopeKey]);
  useLayoutEffect(() => {
    eligibleRef.current = supported && canWrite && !cameraInactive && hasToken;
  }, [supported, canWrite, cameraInactive, hasToken]);

  const [phase, setPhase] = useState<BrowserCameraUplinkPhase>('idle');
  const [transportMode, setTransportMode] = useState<'idle' | 'wss' | 'http-fallback'>('idle');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [issueState, setIssueState] = useState<{
    scope: string;
    value: BrowserCameraUplinkIssue;
  }>({ scope: scopeKey, value: null });
  const setIssue = useCallback(
    (
      next:
        | BrowserCameraUplinkIssue
        | ((current: BrowserCameraUplinkIssue) => BrowserCameraUplinkIssue),
    ) => {
      const activeScope = scopeKeyRef.current;
      setIssueState((prev) => {
        const currentValue = prev.scope === activeScope ? prev.value : null;
        const nextValue = typeof next === 'function' ? next(currentValue) : next;
        if (prev.scope === activeScope && prev.value === nextValue) return prev;
        return { scope: activeScope, value: nextValue };
      });
    },
    [],
  );
  const issue: BrowserCameraUplinkIssue = issueState.scope === scopeKey ? issueState.value : null;
  const [devices, setDevices] = useState<BrowserCameraDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [framesUploaded, setFramesUploaded] = useState(0);
  const [framesDropped, setFramesDropped] = useState(0);
  const [lastAcceptedAt, setLastAcceptedAt] = useState<string | null>(null);
  const [intervalMs, setIntervalMs] = useState(BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS);
  // Receipt progress drives monitor freshness across both transports. A camera
  // can keep playing locally while its upload is blocked. Leave capture alive.
  const [stalledAtSequence, setStalledAtSequence] = useState<number | null>(null);
  useEffect(() => {
    if (phase !== 'uploading') return;
    const timer = window.setTimeout(
      () => setStalledAtSequence(framesUploaded),
      MONITOR_ACK_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [phase, framesUploaded]);

  useEffect(() => {
    if (!supported || !canWrite || cameraInactive) return;
    const mediaDevices = navigator.mediaDevices;
    let cancelled = false;
    let revision = 0;
    const refreshDevices = async () => {
      const requestedRevision = ++revision;
      const available = await enumerateBrowserVideoDevices(mediaDevices);
      if (!cancelled && requestedRevision === revision) setDevices(available);
    };
    void refreshDevices();
    mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => {
      cancelled = true;
      mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
    };
  }, [supported, canWrite, cameraInactive]);
  const setQueuedReauthToken = (next: string | null) => {
    reauthQueuedTokenRef.current = next;
  };

  const clearInBandReauth = useCallback(() => {
    if (reauthCooldownTimerRef.current !== null) {
      clearTimeout(reauthCooldownTimerRef.current);
      reauthCooldownTimerRef.current = null;
    }
    reauthAbortRef.current?.abort();
    reauthAbortRef.current = null;
    reauthInFlightRef.current = false;
    reauthAttemptTokenRef.current = null;
    reauthQueuedTokenRef.current = null;
    lastReauthCompletedMsRef.current = null;
  }, []);

  const consumeQueuedReauthToken = (): string | null => {
    const queued = reauthQueuedTokenRef.current;
    reauthQueuedTokenRef.current = null;
    return queued;
  };

  const nextCapturedAtIso = useCallback(() => {
    const capturedMs = Math.max(
      Math.floor(serverEpochRef.current + nowMonotonicMs()),
      lastCapturedAtMsRef.current,
    );
    lastCapturedAtMsRef.current = capturedMs;
    return new Date(capturedMs).toISOString();
  }, []);

  const clearPendingHandover = useCallback((closeSession = true) => {
    const pending = pendingHandoverRef.current;
    if (!pending) return;
    pendingHandoverRef.current = null;
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    if (closeSession) {
      pending.session.close();
    }
    pending.wake();
  }, []);

  const clearTimerAndAbort = useCallback(() => {
    httpFallbackEpochRef.current += 1;
    continuousTransportEpochRef.current += 1;
    httpFallbackActiveRef.current = false;
    rotateContinuousTransportTokenRef.current = null;
    clearInBandReauth();
    clearPendingHandover(true);
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (continuousLoopTimerRef.current !== null) {
      clearTimeout(continuousLoopTimerRef.current);
      continuousLoopTimerRef.current = null;
    }
    if (continuousUpgradeTimerRef.current !== null) {
      clearTimeout(continuousUpgradeTimerRef.current);
      continuousUpgradeTimerRef.current = null;
    }
    upgradeProbeAbortRef.current?.abort();
    upgradeProbeAbortRef.current = null;
    upgradeProbeTokenRef.current = null;
    wssSessionAbortRef.current?.abort();
    wssSessionAbortRef.current = null;
    if (continuousStreamRef.current) {
      const activeStream = continuousStreamRef.current;
      continuousStreamRef.current = null;
      continuousStreamTokenRef.current = null;
      activeStream.close();
    }
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    httpInFlightRef.current = null;
  }, [clearInBandReauth, clearPendingHandover]);

  const releaseLocalMedia = useCallback(() => {
    const currentStream = streamRef.current;
    const endedCb = trackEndedListenerRef.current;
    if (currentStream && endedCb) {
      for (const track of currentStream.getVideoTracks()) {
        track.removeEventListener('ended', endedCb);
      }
    }
    trackEndedListenerRef.current = null;
    streamRef.current = null;
    setStream(null);
    const targetVideo = videoRef.current ?? attachedVideoRef.current;
    attachedVideoRef.current = null;
    releaseBrowserCameraStream(currentStream, targetVideo);
  }, []);

  const tryRefreshTokenOnce = useCallback(
    async (
      failedToken: string,
      options?: { allowWhenIneligible?: boolean },
    ): Promise<
      | { outcome: 'refreshed'; token: string }
      | { outcome: 'transient' }
      | { outcome: 'cancelled' }
      | { outcome: 'revoke' }
    > => {
      const allowWhenIneligible = options?.allowWhenIneligible === true;
      const isStillActiveSession = () =>
        mountedRef.current &&
        Boolean(tokenRef.current.trim()) &&
        (allowWhenIneligible || eligibleRef.current);

      if (!isStillActiveSession()) {
        return { outcome: 'cancelled' };
      }
      const latest = tokenRef.current;
      if (latest.trim() && latest !== failedToken) {
        return { outcome: 'refreshed', token: latest };
      }
      const refreshFn = refreshAccessTokenRef.current;
      if (!refreshFn) {
        return { outcome: 'revoke' };
      }
      if (pendingTokenRefreshRef.current?.failedToken === failedToken) {
        return pendingTokenRefreshRef.current.promise;
      }
      const promise = (async (): Promise<
        | { outcome: 'refreshed'; token: string }
        | { outcome: 'transient' }
        | { outcome: 'cancelled' }
        | { outcome: 'revoke' }
      > => {
        try {
          const nextToken = await refreshFn(failedToken);
          if (!isStillActiveSession()) {
            return { outcome: 'cancelled' };
          }
          if (tokenRef.current !== failedToken) {
            return { outcome: 'refreshed', token: tokenRef.current };
          }
          if (!nextToken || !nextToken.trim()) {
            return { outcome: 'revoke' };
          }
          tokenRef.current = nextToken;
          lastNonEmptyTokenRef.current = nextToken;
          return { outcome: 'refreshed', token: nextToken };
        } catch (refreshErr) {
          if (
            !isStillActiveSession() ||
            (refreshErr instanceof ApiError && refreshErr.code === 'cancelled')
          ) {
            return { outcome: 'cancelled' };
          }
          if (tokenRef.current !== failedToken) {
            return { outcome: 'refreshed', token: tokenRef.current };
          }
          if (
            refreshErr instanceof ApiError &&
            (refreshErr.code === 'network' ||
              refreshErr.code === 'timeout' ||
              (refreshErr.code === 'http' &&
                refreshErr.status !== undefined &&
                refreshErr.status >= 500))
          ) {
            return { outcome: 'transient' };
          }
          return { outcome: 'revoke' };
        }
      })();
      pendingTokenRefreshRef.current = { failedToken, promise };
      try {
        return await promise;
      } finally {
        if (pendingTokenRefreshRef.current?.promise === promise) {
          pendingTokenRefreshRef.current = null;
        }
      }
    },
    [],
  );

  const stopLeaseBestEffort = useCallback(
    async (
      leaseId: string,
      reason: BrowserCameraUplinkStopReason,
      keepalive: boolean,
      ownerToken?: string,
    ) => {
      const stopToken =
        ownerToken ?? (tokenRef.current.trim() ? tokenRef.current : lastNonEmptyTokenRef.current);
      const stopPromise = (async () => {
        try {
          await client.stop(
            apiUrl,
            stopToken,
            siteId,
            cameraId,
            { leaseId, reason },
            { keepalive },
          );
        } catch (stopErr) {
          if (
            !keepalive &&
            reason !== 'AUTH_REVOKED' &&
            stopErr instanceof BrowserCameraUplinkError &&
            stopErr.status === 401 &&
            mountedRef.current &&
            tokenRef.current.trim()
          ) {
            const refreshed = await tryRefreshTokenOnce(stopToken, { allowWhenIneligible: true });
            if (refreshed.outcome === 'refreshed' && mountedRef.current) {
              try {
                await client.stop(
                  apiUrl,
                  refreshed.token,
                  siteId,
                  cameraId,
                  { leaseId, reason },
                  { keepalive: false },
                );
              } catch {
                // Teardown is best-effort; backend lease TTL bounds orphaned state.
              }
            }
          }
          // Teardown is best-effort; backend lease TTL bounds orphaned state.
        }
      })();
      if (!keepalive) {
        pendingStopRef.current = stopPromise;
      }
      try {
        await stopPromise;
      } finally {
        if (pendingStopRef.current === stopPromise) {
          pendingStopRef.current = null;
        }
      }
    },
    [apiUrl, cameraId, client, siteId, tryRefreshTokenOnce],
  );

  const cancelCaptureSilently = useCallback(() => {
    generationRef.current += 1;
    startingRef.current = false;
    clearTimerAndAbort();
    releaseLocalMedia();
    leaseRef.current = null;
    setTransportMode('idle');
    setPhase('stopped');
    setIssue(null);
  }, [clearTimerAndAbort, releaseLocalMedia, setIssue]);

  const revokeCapture = useCallback(() => {
    generationRef.current += 1;
    startingRef.current = false;
    clearTimerAndAbort();
    releaseLocalMedia();
    leaseRef.current = null;
    setTransportMode('idle');
    setPhase('revoked');
    setIssue(null);
    onRevokedRef.current();
  }, [clearTimerAndAbort, releaseLocalMedia, setIssue]);

  const teardownAndNotifyStop = useCallback(
    async (
      reason: BrowserCameraUplinkStopReason,
      keepalive: boolean,
      nextPhase?: BrowserCameraUplinkPhase,
      nextIssue?: BrowserCameraUplinkIssue,
    ) => {
      const generation = ++generationRef.current;
      startingRef.current = false;
      clearTimerAndAbort();
      releaseLocalMedia();

      const activeLease = leaseRef.current;
      leaseRef.current = null;
      sequenceRef.current = 0;
      lastCapturedAtMsRef.current = 0;
      setTransportMode('idle');

      const deferStoppedPhase = Boolean(nextPhase === 'stopped' && !keepalive && activeLease);
      if (nextPhase && !deferStoppedPhase) {
        setPhase(nextPhase);
        setIssue(nextIssue ?? null);
      }

      if (activeLease) {
        await stopLeaseBestEffort(activeLease.leaseId, reason, keepalive);
      }

      if (deferStoppedPhase && generation === generationRef.current) {
        setPhase(nextPhase!);
        setIssue(nextIssue ?? null);
      }
    },
    [clearTimerAndAbort, releaseLocalMedia, setIssue, stopLeaseBestEffort],
  );

  const stop = useCallback(
    async (reason: BrowserCameraUplinkStopReason = 'USER_STOPPED', keepalive = false) => {
      const hadMediaOrLease = leaseRef.current !== null || streamRef.current !== null;
      const wasStarting = startingRef.current;
      if (!hadMediaOrLease && !wasStarting) {
        setPhase('idle');
        setIssue(null);
        return;
      }
      if (!keepalive && hadMediaOrLease) {
        setPhase('stopping');
      }
      const nextPhase: BrowserCameraUplinkPhase = hadMediaOrLease ? 'stopped' : 'idle';
      await teardownAndNotifyStop(reason, keepalive, nextPhase, null);
    },
    [setIssue, teardownAndNotifyStop],
  );

  const pushSingleFrame = useCallback(
    async (generation: number, lease: BrowserCameraUplinkStartResponse, fallbackEpoch: number) => {
      if (
        generation !== generationRef.current ||
        leaseRef.current?.leaseId !== lease.leaseId ||
        fallbackEpoch !== httpFallbackEpochRef.current ||
        continuousStreamRef.current !== null ||
        pendingHandoverRef.current !== null ||
        !eligibleRef.current
      ) {
        return;
      }
      if (inFlightRef.current) {
        setFramesDropped((count) => count + 1);
        return;
      }
      const video = videoRef.current;
      if (!video) return;

      inFlightRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      let resolveInFlight!: () => void;
      const inFlightEntry = {
        promise: new Promise<void>((resolve) => {
          resolveInFlight = resolve;
        }),
        startedAtMonotonicMs: nowMonotonicMs(),
      };
      httpInFlightRef.current = inFlightEntry;
      // Fence late HTTP settlements/409s once a newer fallback epoch or WSS takeover owns the lease.
      const isStaleUpload = () =>
        generation !== generationRef.current ||
        controller.signal.aborted ||
        !eligibleRef.current ||
        fallbackEpoch !== httpFallbackEpochRef.current ||
        continuousStreamRef.current !== null;

      try {
        if (!canvasRef.current && typeof document !== 'undefined') {
          canvasRef.current = document.createElement('canvas');
        }
        const captureFrame = () =>
          frameEncoder === defaultFrameEncoder
            ? encodeVideoFrameToJpeg(video, {
                maxWidth: lease.maxWidth,
                maxHeight: lease.maxHeight,
                maxBytes: lease.maxFrameBytes,
                canvas: canvasRef.current ?? undefined,
              })
            : frameEncoder(video, {
                maxWidth: lease.maxWidth,
                maxHeight: lease.maxHeight,
                maxBytes: lease.maxFrameBytes,
              });
        const encoded = await captureFrame();
        if (isStaleUpload() || pendingHandoverRef.current !== null) {
          return;
        }

        const nextSeq = sequenceRef.current + 1;
        sequenceRef.current = nextSeq;
        const framePayload = {
          leaseId: lease.leaseId,
          sequence: nextSeq,
          capturedAt: nextCapturedAtIso(),
          width: encoded.width,
          height: encoded.height,
          jpegBytes: encoded.jpegBytes,
        };
        const attemptToken = tokenRef.current;
        let receipt;
        try {
          receipt = await client.uploadFrame(
            apiUrl,
            attemptToken,
            siteId,
            cameraId,
            framePayload,
            controller.signal,
          );
        } catch (firstErr) {
          if (isStaleUpload()) {
            return;
          }
          if (firstErr instanceof BrowserCameraUplinkError && firstErr.status === 401) {
            const refreshed = await tryRefreshTokenOnce(attemptToken);
            if (isStaleUpload()) {
              return;
            }
            if (refreshed.outcome === 'refreshed') {
              if (pendingHandoverRef.current !== null) {
                return;
              }
              // Refresh can outlive the rejected image; retry once with newly captured pixels.
              const fresh = await captureFrame();
              if (isStaleUpload() || pendingHandoverRef.current !== null) return;
              inFlightEntry.startedAtMonotonicMs = nowMonotonicMs();
              receipt = await client.uploadFrame(
                apiUrl,
                refreshed.token,
                siteId,
                cameraId,
                {
                  leaseId: lease.leaseId,
                  sequence: ++sequenceRef.current,
                  capturedAt: nextCapturedAtIso(),
                  width: fresh.width,
                  height: fresh.height,
                  jpegBytes: fresh.jpegBytes,
                },
                controller.signal,
              );
            } else if (refreshed.outcome === 'cancelled') {
              cancelCaptureSilently();
              return;
            } else if (refreshed.outcome === 'transient') {
              setIssue('UPLOAD_FAILED');
              return;
            } else {
              revokeCapture();
              return;
            }
          } else {
            throw firstErr;
          }
        }
        if (isStaleUpload()) {
          return;
        }
        setFramesUploaded((prev) => Math.max(prev, receipt.sequence));
        setLastAcceptedAt(receipt.acceptedAt);
        setIssue((current) =>
          current === 'RATE_LIMITED' || current === 'FRAME_TOO_LARGE' || current === 'UPLOAD_FAILED'
            ? null
            : current,
        );
      } catch (err) {
        if (isStaleUpload()) return;
        if (err instanceof BrowserCameraCaptureError) {
          if (err.code === 'VIDEO_NOT_READY') {
            return;
          }
          if (err.code === 'FRAME_TOO_LARGE') {
            setIssue('FRAME_TOO_LARGE');
            return;
          }
          setIssue('UPLOAD_FAILED');
          return;
        }
        if (err instanceof BrowserCameraUplinkError) {
          if (err.status === 401 || err.status === 403) {
            revokeCapture();
            return;
          }
          if (err.code === 'VIEW_DIMENSIONS_CHANGED') {
            await teardownAndNotifyStop('CLIENT_ERROR', false, 'error', 'VIEW_DIMENSIONS_CHANGED');
            return;
          }
          if (err.status === 409 || err.code === 'LEASE_HELD') {
            await teardownAndNotifyStop('CLIENT_ERROR', false, 'lease-held', 'LEASE_HELD');
            return;
          }
          if (err.code === 'LEASE_EXPIRED' || err.code === 'LEASE_NOT_FOUND') {
            await teardownAndNotifyStop('CLIENT_ERROR', false, 'error', 'LEASE_EXPIRED');
            return;
          }
          if (err.code === 'RATE_LIMITED' || err.status === 429) {
            setIssue('RATE_LIMITED');
            return true;
          }
        }
        setIssue('UPLOAD_FAILED');
      } finally {
        if (abortRef.current === controller) {
          inFlightRef.current = false;
          abortRef.current = null;
        }
        if (httpInFlightRef.current === inFlightEntry) {
          httpInFlightRef.current = null;
        }
        resolveInFlight();
      }
    },
    [
      apiUrl,
      cameraId,
      cancelCaptureSilently,
      client,
      frameEncoder,
      nextCapturedAtIso,
      revokeCapture,
      setIssue,
      siteId,
      teardownAndNotifyStop,
      tryRefreshTokenOnce,
    ],
  );

  const start = useCallback(async () => {
    if (!supported || !canWrite || cameraInactive || !tokenRef.current.trim()) return;

    // Claim generation ownership synchronously before awaiting stop or media acquisition.
    const generation = ++generationRef.current;
    startingRef.current = true;
    clearTimerAndAbort();
    releaseLocalMedia();
    const previousLease = leaseRef.current;
    leaseRef.current = null;
    sequenceRef.current = 0;
    lastCapturedAtMsRef.current = 0;

    setTransportMode('idle');
    setPhase('starting');
    setIssue(null);
    setFramesUploaded(0);
    setStalledAtSequence(null);
    setFramesDropped(0);
    setLastAcceptedAt(null);

    if (previousLease) {
      await stopLeaseBestEffort(previousLease.leaseId, 'SOURCE_SWITCHED', false);
    } else if (pendingStopRef.current) {
      await pendingStopRef.current;
    }

    if (generation !== generationRef.current || !eligibleRef.current) {
      if (generation === generationRef.current) {
        startingRef.current = false;
        setPhase('idle');
      }
      return;
    }

    try {
      const stream = await acquireBrowserCameraStream({
        deviceId: selectedDeviceId || undefined,
        maxWidth: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
        maxHeight: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
      });
      if (generation !== generationRef.current || !eligibleRef.current) {
        releaseBrowserCameraStream(stream);
        if (generation === generationRef.current) {
          startingRef.current = false;
          setPhase('idle');
        }
        return;
      }

      // Once attached, teardown owns release. Late callbacks must not stop a detached stream twice.
      streamRef.current = stream;
      setStream(stream);
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        attachedVideoRef.current = video;
        await video.play();
      }
      if (generation !== generationRef.current || !eligibleRef.current) {
        if (streamRef.current === stream) {
          releaseLocalMedia();
        }
        if (generation === generationRef.current) {
          startingRef.current = false;
          setPhase('idle');
        }
        return;
      }

      const enumerated = await enumerateBrowserVideoDevices();
      if (generation !== generationRef.current || !eligibleRef.current) {
        if (streamRef.current === stream) {
          releaseLocalMedia();
        }
        if (generation === generationRef.current) {
          startingRef.current = false;
          setPhase('idle');
        }
        return;
      }
      setDevices(enumerated);
      const activeTrack = stream.getVideoTracks()[0];
      const activeDeviceId = activeTrack?.getSettings?.().deviceId ?? selectedDeviceId;
      if (activeDeviceId) {
        setSelectedDeviceId(activeDeviceId);
      }
      const matchedLabel =
        enumerated.find((item) => item.deviceId === activeDeviceId)?.label ?? undefined;

      if (!sessionIdRef.current) {
        sessionIdRef.current =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `browser-uplink-${Date.now()}`;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const startCommand = {
        clientSessionId: sessionIdRef.current,
        ...(matchedLabel ? { deviceLabel: matchedLabel } : {}),
        targetIntervalMs: BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS,
      };
      let startAttemptToken = tokenRef.current;
      let startSentAt = nowMonotonicMs();
      let started: BrowserCameraUplinkStartResponse;
      try {
        started = await client.start(
          apiUrl,
          startAttemptToken,
          siteId,
          cameraId,
          startCommand,
          controller.signal,
        );
      } catch (startErr) {
        if (
          generation !== generationRef.current ||
          controller.signal.aborted ||
          !eligibleRef.current
        ) {
          if (generation === generationRef.current) {
            cancelCaptureSilently();
          }
          return;
        }
        if (startErr instanceof BrowserCameraUplinkError && startErr.status === 401) {
          const refreshed = await tryRefreshTokenOnce(startAttemptToken);
          if (
            generation !== generationRef.current ||
            controller.signal.aborted ||
            !eligibleRef.current
          ) {
            if (generation === generationRef.current) {
              cancelCaptureSilently();
            }
            return;
          }
          if (refreshed.outcome === 'refreshed') {
            startAttemptToken = refreshed.token;
            startSentAt = nowMonotonicMs();
            started = await client.start(
              apiUrl,
              startAttemptToken,
              siteId,
              cameraId,
              startCommand,
              controller.signal,
            );
          } else if (refreshed.outcome === 'cancelled') {
            cancelCaptureSilently();
            return;
          } else if (refreshed.outcome === 'transient') {
            throw new BrowserCameraUplinkError(503, 'HTTP_ERROR');
          } else {
            throw startErr;
          }
        } else {
          throw startErr;
        }
      }
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (
        generation !== generationRef.current ||
        controller.signal.aborted ||
        !eligibleRef.current
      ) {
        if (streamRef.current === stream) {
          releaseLocalMedia();
        }
        if (generation === generationRef.current) {
          startingRef.current = false;
          setPhase('idle');
        }
        // A delayed start may resolve after another account takes over this tab.
        void stopLeaseBestEffort(started.leaseId, 'SOURCE_SWITCHED', true, startAttemptToken);
        return;
      }

      const handleTrackEnded = () => {
        if (generation !== generationRef.current) return;
        void teardownAndNotifyStop('TRACK_ENDED', true, 'error', 'TRACK_ENDED');
      };
      trackEndedListenerRef.current = handleTrackEnded;
      for (const track of stream.getVideoTracks()) {
        track.addEventListener('ended', handleTrackEnded);
      }

      // Anchor both transports to the server-issued lease and elapsed time on this device.
      const midpoint = (startSentAt + nowMonotonicMs()) / 2;
      serverEpochRef.current =
        Date.parse(started.leaseExpiresAt) - BROWSER_CAMERA_UPLINK_START_LEASE_TTL_MS - midpoint;
      leaseRef.current = started;
      let hasConnectedWssForLease = false;
      let bootstrapProbesUsed = 0;
      sequenceRef.current = 0;
      lastCapturedAtMsRef.current = 0;
      startingRef.current = false;
      const effectiveInterval = Math.max(
        BROWSER_CAMERA_UPLINK_MIN_INTERVAL_MS,
        started.recommendedIntervalMs || BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS,
      );
      setIntervalMs(effectiveInterval);
      setPhase('uploading');
      setIssue(null);

      const startHttpFallback = () => {
        if (
          generation !== generationRef.current ||
          leaseRef.current?.leaseId !== started.leaseId ||
          !eligibleRef.current
        ) {
          return;
        }
        if (continuousLoopTimerRef.current !== null) {
          clearTimeout(continuousLoopTimerRef.current);
          continuousLoopTimerRef.current = null;
        }
        wssSessionAbortRef.current?.abort();
        wssSessionAbortRef.current = null;
        clearInBandReauth();
        clearPendingHandover(true);
        if (continuousStreamRef.current) {
          const oldStream = continuousStreamRef.current;
          continuousStreamRef.current = null;
          continuousStreamTokenRef.current = null;
          oldStream.close();
        }
        const fallbackEpoch = ++httpFallbackEpochRef.current;
        httpFallbackActiveRef.current = true;
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        abortRef.current?.abort();
        abortRef.current = null;
        inFlightRef.current = false;
        httpInFlightRef.current = null;
        setTransportMode('http-fallback');
        setIntervalMs(effectiveInterval);
        const isCurrentHttpFallback = () =>
          generation === generationRef.current &&
          leaseRef.current?.leaseId === started.leaseId &&
          continuousStreamRef.current === null &&
          fallbackEpoch === httpFallbackEpochRef.current &&
          eligibleRef.current;
        const captureNext = async () => {
          if (!isCurrentHttpFallback()) return;
          const captureStartedAt = performance.now();
          // Keep counting missed capture slots while I/O is pending, without queuing frames.
          const countMissedSlot = () => {
            if (!isCurrentHttpFallback()) return;
            if (pendingHandoverRef.current === null) {
              setFramesDropped((count) => count + 1);
            }
            timerRef.current = setTimeout(countMissedSlot, effectiveInterval);
          };
          timerRef.current = setTimeout(countMissedSlot, effectiveInterval);
          const rateLimited = await pushSingleFrame(generation, started, fallbackEpoch);
          if (!isCurrentHttpFallback()) return;
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          // Slow uploads resume with a fresh capture; a 429 retains a full cadence cooldown.
          const delay = rateLimited
            ? effectiveInterval
            : Math.ceil(Math.max(0, effectiveInterval - (performance.now() - captureStartedAt)));
          timerRef.current = setTimeout(() => {
            void captureNext();
          }, delay);
        };
        void captureNext();
      };

      const handleContinuousStreamFailure = async (
        err: unknown,
        options: {
          retryAttempt?: number;
          activeSession?: BrowserCameraContinuousStreamSession;
          attemptToken?: string;
        } = {},
      ) => {
        if (generation !== generationRef.current) return;
        if (options.activeSession && continuousStreamRef.current !== options.activeSession) {
          return;
        }
        if (err instanceof BrowserCameraContinuousStreamError) {
          if (err.code === 'FORBIDDEN' || err.code === 'REVOKED') {
            clearInBandReauth();
            const latestToken = tokenRef.current;
            const isStaleTokenClose =
              options.attemptToken !== undefined &&
              latestToken.trim().length > 0 &&
              latestToken !== options.attemptToken;
            if (isStaleTokenClose) {
              if (options.activeSession) {
                if (continuousStreamRef.current === options.activeSession) {
                  continuousStreamRef.current = null;
                  continuousStreamTokenRef.current = null;
                }
                options.activeSession.close();
              }
              if (!httpFallbackActiveRef.current) {
                startHttpFallback();
              }
              if (
                leaseRef.current?.leaseId === started.leaseId &&
                eligibleRef.current &&
                continuousStreamRef.current === null &&
                upgradeProbeAbortRef.current === null
              ) {
                void openContinuousSession(latestToken, 0);
              }
              return;
            }
            revokeCapture();
            return;
          }
          if (err.code === 'UNAUTHORIZED') {
            clearInBandReauth();
            const attemptToken = options.attemptToken ?? tokenRef.current;
            if (options.activeSession) {
              if (continuousStreamRef.current === options.activeSession) {
                continuousStreamRef.current = null;
                continuousStreamTokenRef.current = null;
              }
              options.activeSession.close();
            }
            const transportEpoch = continuousTransportEpochRef.current;
            const refreshed = await tryRefreshTokenOnce(attemptToken);
            if (
              generation !== generationRef.current ||
              leaseRef.current?.leaseId !== started.leaseId ||
              !eligibleRef.current
            ) {
              return;
            }
            if (refreshed.outcome === 'cancelled') {
              cancelCaptureSilently();
              return;
            }
            if (refreshed.outcome === 'revoke') {
              revokeCapture();
              return;
            }
            if (
              transportEpoch !== continuousTransportEpochRef.current ||
              continuousStreamRef.current !== null ||
              pendingHandoverRef.current !== null ||
              upgradeProbeAbortRef.current !== null
            ) {
              return;
            }
            if (!httpFallbackActiveRef.current) {
              startHttpFallback();
            }
            if (refreshed.outcome === 'refreshed') {
              if (refreshed.token !== attemptToken) {
                void openContinuousSession(refreshed.token, 0);
              } else {
                scheduleUpgradeRetry(0);
              }
            }
            return;
          }
          if (err.code === 'VIEW_DIMENSIONS_CHANGED') {
            await teardownAndNotifyStop('CLIENT_ERROR', false, 'error', 'VIEW_DIMENSIONS_CHANGED');
            return;
          }
          if (err.code === 'LEASE_HELD') {
            await teardownAndNotifyStop('CLIENT_ERROR', false, 'lease-held', 'LEASE_HELD');
            return;
          }
          if (err.code === 'LEASE_EXPIRED' || err.code === 'LEASE_NOT_FOUND') {
            await teardownAndNotifyStop('CLIENT_ERROR', false, 'error', 'LEASE_EXPIRED');
            return;
          }
          if (err.code === 'CLOSED') {
            return;
          }
        }
        if (err instanceof BrowserCameraUplinkError && (err.status === 401 || err.status === 403)) {
          revokeCapture();
          return;
        }
        if (options.activeSession) {
          if (continuousStreamRef.current === options.activeSession) {
            clearInBandReauth();
            continuousStreamRef.current = null;
            continuousStreamTokenRef.current = null;
          }
          options.activeSession.close();
        }
        if (!httpFallbackActiveRef.current) {
          startHttpFallback();
        }
        if (
          options.retryAttempt !== undefined &&
          (err instanceof BrowserCameraContinuousStreamError
            ? err.code === 'CONTINUOUS_INGEST_UNAVAILABLE' ||
              err.code === 'NETWORK_ERROR' ||
              err.code === 'UNAVAILABLE' ||
              err.code === 'FRAME_STALE' ||
              err.code === 'RATE_LIMITED'
            : true)
        ) {
          scheduleUpgradeRetry(options.retryAttempt);
        }
      };

      const resolveActiveAttemptToken = (
        activeSession: BrowserCameraContinuousStreamSession | null,
        fallbackToken: string,
        closeCode: BrowserCameraContinuousStreamError['code'],
      ) => {
        if (activeSession !== null && continuousStreamRef.current === activeSession) {
          if (
            (closeCode === 'REVOKED' || closeCode === 'FORBIDDEN') &&
            reauthInFlightRef.current &&
            reauthAttemptTokenRef.current
          ) {
            return reauthAttemptTokenRef.current;
          }
          if (continuousStreamTokenRef.current) {
            return continuousStreamTokenRef.current;
          }
        }
        return fallbackToken;
      };

      const makeRemoteCloseHandler = (
        getSession: () => BrowserCameraContinuousStreamSession | null,
        attemptToken: string,
        connectSignal: AbortSignal,
      ) => {
        return (closeErr: BrowserCameraContinuousStreamError) => {
          const activeSession = getSession();
          const isPendingHandover =
            activeSession !== null && pendingHandoverRef.current?.session === activeSession;
          if (
            generation !== generationRef.current ||
            leaseRef.current?.leaseId !== started.leaseId ||
            (activeSession !== null
              ? continuousStreamRef.current !== activeSession && !isPendingHandover
              : connectSignal.aborted)
          ) {
            return;
          }
          const effectiveAttemptToken = resolveActiveAttemptToken(
            activeSession,
            attemptToken,
            closeErr.code,
          );
          if (isPendingHandover) {
            clearPendingHandover(true);
          }
          if (activeSession !== null && continuousStreamRef.current === activeSession) {
            clearInBandReauth();
          }
          if (continuousLoopTimerRef.current !== null) {
            clearTimeout(continuousLoopTimerRef.current);
            continuousLoopTimerRef.current = null;
          }
          void handleContinuousStreamFailure(closeErr, {
            retryAttempt: 0,
            activeSession: isPendingHandover ? undefined : (activeSession ?? undefined),
            attemptToken: effectiveAttemptToken,
          });
        };
      };

      const startContinuousWssLoop = (
        session: BrowserCameraContinuousStreamSession,
        attemptToken: string,
      ) => {
        if (
          generation !== generationRef.current ||
          leaseRef.current?.leaseId !== started.leaseId ||
          !eligibleRef.current
        ) {
          session.close();
          return;
        }
        clearPendingHandover(pendingHandoverRef.current?.session !== session);
        httpFallbackEpochRef.current += 1;
        continuousTransportEpochRef.current += 1;
        httpFallbackActiveRef.current = false;
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (continuousUpgradeTimerRef.current !== null) {
          clearTimeout(continuousUpgradeTimerRef.current);
          continuousUpgradeTimerRef.current = null;
        }
        upgradeProbeAbortRef.current?.abort();
        upgradeProbeAbortRef.current = null;
        upgradeProbeTokenRef.current = null;
        // Abort only if a stalled HTTP upload exceeded the bounded handover drain deadline.
        abortRef.current?.abort();
        abortRef.current = null;
        inFlightRef.current = false;
        httpInFlightRef.current = null;

        wssSessionAbortRef.current?.abort();
        const sessionController = new AbortController();
        wssSessionAbortRef.current = sessionController;
        clearInBandReauth();

        continuousStreamRef.current = session;
        hasConnectedWssForLease = true;
        continuousStreamTokenRef.current = attemptToken;
        setTransportMode('wss');
        const maxInFlight = Math.min(
          BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
          Math.max(1, session.ready.maxInFlight ?? 1),
        );
        let currentIntervalMs = Math.max(
          BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
          session.ready.targetIntervalMs,
        );
        setIntervalMs(currentIntervalMs);

        let nextTickDeadlineMs = nowMonotonicMs();
        let lastDispatchedAtMs = 0;
        let smoothedRttMs: number | null = null;
        let droppedWhileFull = false;
        let sessionFailed = false;
        let inFlightCount = 0;
        let encoding = false;
        let sessionCanvas: HTMLCanvasElement | null = null;

        const isCurrentSession = () =>
          !sessionFailed &&
          generation === generationRef.current &&
          !sessionController.signal.aborted &&
          leaseRef.current?.leaseId === started.leaseId &&
          continuousStreamRef.current === session &&
          eligibleRef.current;

        const scheduleNextTick = (delayMs: number) => {
          if (!isCurrentSession()) return;
          if (continuousLoopTimerRef.current !== null) {
            clearTimeout(continuousLoopTimerRef.current);
          }
          continuousLoopTimerRef.current = setTimeout(
            () => {
              continuousLoopTimerRef.current = null;
              void runOneWssTick();
            },
            Math.max(0, Math.ceil(delayMs)),
          );
        };

        const handleSessionError = async (wssErr: unknown) => {
          if (
            sessionFailed ||
            generation !== generationRef.current ||
            sessionController.signal.aborted
          ) {
            return;
          }
          sessionFailed = true;
          if (continuousLoopTimerRef.current !== null) {
            clearTimeout(continuousLoopTimerRef.current);
            continuousLoopTimerRef.current = null;
          }
          if (wssSessionAbortRef.current === sessionController) {
            wssSessionAbortRef.current = null;
          }
          sessionController.abort();
          const closeCode =
            wssErr instanceof BrowserCameraContinuousStreamError ? wssErr.code : 'UNAVAILABLE';
          const effectiveAttemptToken = resolveActiveAttemptToken(session, attemptToken, closeCode);
          clearInBandReauth();
          await handleContinuousStreamFailure(wssErr, {
            retryAttempt: 0,
            activeSession: session,
            attemptToken: effectiveAttemptToken,
          });
        };

        const runOneWssTick = async () => {
          if (!isCurrentSession()) return;
          if (session.closed) {
            await handleSessionError(
              session.closeError ??
                new BrowserCameraContinuousStreamError(
                  'CONTINUOUS_INGEST_UNAVAILABLE',
                  'Continuous ingest stream closed',
                ),
            );
            return;
          }

          const tickStartMs = nowMonotonicMs();
          nextTickDeadlineMs =
            tickStartMs - nextTickDeadlineMs > currentIntervalMs
              ? tickStartMs + currentIntervalMs
              : nextTickDeadlineMs + currentIntervalMs;

          // Strict latest-only backpressure: never queue old bitmaps/JPEGs when the
          // bounded in-flight window (1..3) or single-canvas encoder is saturated.
          if (encoding || inFlightCount >= maxInFlight) {
            droppedWhileFull = true;
            setFramesDropped((count) => count + 1);
            scheduleNextTick(nextTickDeadlineMs - nowMonotonicMs());
            return;
          }
          const activeVideo = videoRef.current;
          if (!activeVideo) return;

          encoding = true;
          let encoded: EncodedBrowserFrame;
          try {
            if (!sessionCanvas && typeof document !== 'undefined') {
              sessionCanvas = document.createElement('canvas');
            }
            const maxBytes = Math.min(started.maxFrameBytes, session.ready.maxFrameBytes);
            encoded =
              frameEncoder === defaultFrameEncoder
                ? await encodeVideoFrameToJpeg(activeVideo, {
                    maxWidth: started.maxWidth,
                    maxHeight: started.maxHeight,
                    maxBytes,
                    canvas: sessionCanvas ?? undefined,
                  })
                : await frameEncoder(activeVideo, {
                    maxWidth: started.maxWidth,
                    maxHeight: started.maxHeight,
                    maxBytes,
                  });
          } catch (encodeErr) {
            if (!isCurrentSession()) return;
            if (encodeErr instanceof BrowserCameraCaptureError) {
              if (encodeErr.code === 'FRAME_TOO_LARGE') {
                setIssue('FRAME_TOO_LARGE');
              } else if (encodeErr.code !== 'VIDEO_NOT_READY') {
                setIssue('UPLOAD_FAILED');
              }
              scheduleNextTick(nextTickDeadlineMs - nowMonotonicMs());
              return;
            }
            await handleSessionError(encodeErr);
            return;
          } finally {
            encoding = false;
          }

          if (!isCurrentSession()) return;
          if (inFlightCount >= maxInFlight) {
            droppedWhileFull = true;
            setFramesDropped((count) => count + 1);
            scheduleNextTick(nextTickDeadlineMs - nowMonotonicMs());
            return;
          }

          const nextSeq = sequenceRef.current + 1;
          sequenceRef.current = nextSeq;
          const capturedAt = nextCapturedAtIso();
          inFlightCount += 1;
          const dispatchedAtMs = nowMonotonicMs();
          lastDispatchedAtMs = dispatchedAtMs;
          droppedWhileFull = false;

          void session
            .sendFrame(
              {
                sequence: nextSeq,
                capturedAt,
                width: encoded.width,
                height: encoded.height,
                jpegBytes: encoded.jpegBytes,
              },
              sessionController.signal,
            )
            .then(
              (ack) => {
                inFlightCount = Math.max(0, inFlightCount - 1);
                if (!isCurrentSession()) return;
                const sampleRttMs = Math.min(
                  CONTINUOUS_RTT_SAMPLE_MAX_MS,
                  Math.max(0, nowMonotonicMs() - dispatchedAtMs),
                );
                smoothedRttMs =
                  smoothedRttMs === null
                    ? sampleRttMs
                    : smoothedRttMs + CONTINUOUS_RTT_EWMA_ALPHA * (sampleRttMs - smoothedRttMs);
                const rttPacedIntervalMs = Math.ceil(smoothedRttMs / maxInFlight);
                const nextInterval = Math.max(
                  BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
                  ack.recommendedIntervalMs,
                  rttPacedIntervalMs,
                );
                currentIntervalMs = nextInterval;
                setFramesUploaded((prev) => Math.max(prev, ack.sequence));
                setLastAcceptedAt(ack.receivedAt);
                setIntervalMs(nextInterval);
                setIssue((current) =>
                  current === 'RATE_LIMITED' ||
                  current === 'FRAME_TOO_LARGE' ||
                  current === 'UPLOAD_FAILED'
                    ? null
                    : current,
                );
                // When a slot frees after saturation, capture a fresh frame without
                // bursting faster than currentIntervalMs.
                if (droppedWhileFull && !encoding && inFlightCount < maxInFlight) {
                  const elapsedSinceDispatch = nowMonotonicMs() - lastDispatchedAtMs;
                  const wakeDelay = Math.max(0, currentIntervalMs - elapsedSinceDispatch);
                  nextTickDeadlineMs = nowMonotonicMs() + wakeDelay;
                  scheduleNextTick(wakeDelay);
                }
              },
              (wssErr) => {
                inFlightCount = Math.max(0, inFlightCount - 1);
                void handleSessionError(wssErr);
              },
            );

          // Pipeline next tick immediately without awaiting this frame's WAN ACK.
          scheduleNextTick(nextTickDeadlineMs - nowMonotonicMs());
        };

        void runOneWssTick();
      };

      const openContinuousSession = async (probeToken: string, retryAttempt: number) => {
        if (
          typeof client.openContinuousStream !== 'function' ||
          generation !== generationRef.current ||
          leaseRef.current?.leaseId !== started.leaseId ||
          continuousStreamRef.current !== null ||
          pendingHandoverRef.current !== null ||
          upgradeProbeAbortRef.current !== null ||
          !eligibleRef.current ||
          !probeToken.trim()
        ) {
          return;
        }
        const probeController = new AbortController();
        continuousTransportEpochRef.current += 1;
        upgradeProbeAbortRef.current = probeController;
        upgradeProbeTokenRef.current = probeToken;
        let openedSession: BrowserCameraContinuousStreamSession | null = null;
        try {
          const session = await client.openContinuousStream(
            apiUrl,
            probeToken,
            siteId,
            cameraId,
            started.leaseId,
            probeController.signal,
            makeRemoteCloseHandler(() => openedSession, probeToken, probeController.signal),
          );
          openedSession = session;
          if (upgradeProbeAbortRef.current === probeController) {
            upgradeProbeAbortRef.current = null;
            upgradeProbeTokenRef.current = null;
          }
          if (
            generation !== generationRef.current ||
            probeController.signal.aborted ||
            leaseRef.current?.leaseId !== started.leaseId ||
            !eligibleRef.current
          ) {
            session.close();
            return;
          }
          if (session.closed) {
            await handleContinuousStreamFailure(
              session.closeError ??
                new BrowserCameraContinuousStreamError(
                  'CONTINUOUS_INGEST_UNAVAILABLE',
                  'Continuous ingest stream closed before handover',
                ),
              { retryAttempt: 0, attemptToken: probeToken },
            );
            return;
          }
          const latestTokenBeforeDrain = tokenRef.current;
          if (
            latestTokenBeforeDrain.trim() &&
            latestTokenBeforeDrain !== probeToken &&
            getSessionReauth(session) === null
          ) {
            session.close();
            void openContinuousSession(latestTokenBeforeDrain, 0);
            return;
          }
          // Bounded drain for a fresh in-flight HTTP bridge frame so slow-WAN startup handover
          // preserves <=2s capture continuity without ever blocking behind a stalled HTTP socket.
          const pendingHttp = httpInFlightRef.current;
          if (pendingHttp !== null) {
            const elapsedMs = Math.max(0, nowMonotonicMs() - pendingHttp.startedAtMonotonicMs);
            const remainingDrainMs = Math.max(
              0,
              CONTINUOUS_HANDOVER_HTTP_DRAIN_BUDGET_MS - elapsedMs,
            );
            if (remainingDrainMs > 0) {
              if (continuousUpgradeTimerRef.current !== null) {
                clearTimeout(continuousUpgradeTimerRef.current);
                continuousUpgradeTimerRef.current = null;
              }
              let settled = false;
              let resolveWait!: () => void;
              const waitPromise = new Promise<void>((resolve) => {
                resolveWait = resolve;
              });
              const wake = () => {
                if (settled) return;
                settled = true;
                resolveWait();
              };
              const pendingEntry = {
                session,
                token: probeToken,
                timer: setTimeout(wake, Math.ceil(remainingDrainMs)),
                wake,
              };
              pendingHandoverRef.current = pendingEntry;
              void pendingHttp.promise.then(wake);
              await waitPromise;
              const stillOwned = pendingHandoverRef.current === pendingEntry;
              if (stillOwned) {
                clearPendingHandover(false);
              }
              if (
                !stillOwned ||
                generation !== generationRef.current ||
                probeController.signal.aborted ||
                leaseRef.current?.leaseId !== started.leaseId ||
                !eligibleRef.current
              ) {
                session.close();
                return;
              }
              if (session.closed) {
                await handleContinuousStreamFailure(
                  session.closeError ??
                    new BrowserCameraContinuousStreamError(
                      'CONTINUOUS_INGEST_UNAVAILABLE',
                      'Continuous ingest stream closed during handover',
                    ),
                  { retryAttempt: 0, attemptToken: probeToken },
                );
                return;
              }
            }
          }
          const latestToken = tokenRef.current;
          if (latestToken.trim() && latestToken !== probeToken) {
            if (getSessionReauth(session) !== null) {
              startContinuousWssLoop(session, probeToken);
              void runInBandReauth(session, latestToken);
              return;
            }
            session.close();
            void openContinuousSession(latestToken, 0);
            return;
          }
          startContinuousWssLoop(session, probeToken);
        } catch (probeErr) {
          if (upgradeProbeAbortRef.current === probeController) {
            upgradeProbeAbortRef.current = null;
            upgradeProbeTokenRef.current = null;
          }
          if (
            generation !== generationRef.current ||
            probeController.signal.aborted ||
            leaseRef.current?.leaseId !== started.leaseId ||
            !eligibleRef.current
          ) {
            return;
          }
          await handleContinuousStreamFailure(probeErr, {
            retryAttempt,
            attemptToken: probeToken,
          });
        }
      };

      const scheduleUpgradeRetry = (attempt: number) => {
        if (
          typeof client.openContinuousStream !== 'function' ||
          generation !== generationRef.current ||
          leaseRef.current?.leaseId !== started.leaseId ||
          continuousStreamRef.current !== null ||
          pendingHandoverRef.current !== null ||
          upgradeProbeAbortRef.current !== null ||
          !eligibleRef.current
        ) {
          return;
        }
        if (continuousUpgradeTimerRef.current !== null) {
          clearTimeout(continuousUpgradeTimerRef.current);
        }
        const useBootstrapProbe =
          !hasConnectedWssForLease && bootstrapProbesUsed < CONTINUOUS_BOOTSTRAP_MAX_PROBES;
        let delayMs: number;
        let nextAttempt: number;
        if (useBootstrapProbe) {
          bootstrapProbesUsed += 1;
          delayMs = CONTINUOUS_BOOTSTRAP_PROBE_DELAY_MS;
          nextAttempt = bootstrapProbesUsed < CONTINUOUS_BOOTSTRAP_MAX_PROBES ? 0 : 1;
        } else {
          delayMs = Math.min(
            CONTINUOUS_UPGRADE_MAX_DELAY_MS,
            CONTINUOUS_UPGRADE_INITIAL_DELAY_MS *
              2 ** Math.min(attempt, CONTINUOUS_UPGRADE_MAX_BACKOFF_EXPONENT),
          );
          nextAttempt = attempt + 1;
        }
        continuousUpgradeTimerRef.current = setTimeout(() => {
          continuousUpgradeTimerRef.current = null;
          void openContinuousSession(tokenRef.current, nextAttempt);
        }, delayMs);
      };

      const runInBandReauth = async (
        session: BrowserCameraContinuousStreamSession,
        targetToken: string,
      ): Promise<void> => {
        if (
          generation !== generationRef.current ||
          leaseRef.current?.leaseId !== started.leaseId ||
          !eligibleRef.current ||
          continuousStreamRef.current !== session ||
          session.closed ||
          !targetToken.trim()
        ) {
          return;
        }
        const reauthFn = getSessionReauth(session);
        if (!reauthFn) return;

        if (!reauthInFlightRef.current && continuousStreamTokenRef.current === targetToken) {
          if (reauthCooldownTimerRef.current !== null) {
            clearTimeout(reauthCooldownTimerRef.current);
            reauthCooldownTimerRef.current = null;
          }
          setQueuedReauthToken(null);
          return;
        }
        if (reauthInFlightRef.current) {
          if (reauthAttemptTokenRef.current === targetToken) {
            setQueuedReauthToken(null);
          } else {
            setQueuedReauthToken(targetToken);
          }
          return;
        }

        if (lastReauthCompletedMsRef.current !== null) {
          const elapsedMs = nowMonotonicMs() - lastReauthCompletedMsRef.current;
          const remainingMs =
            elapsedMs < 0
              ? BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS
              : Math.max(0, BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS - elapsedMs);
          if (remainingMs > 0) {
            setQueuedReauthToken(targetToken);
            if (reauthCooldownTimerRef.current === null) {
              const scheduledTransportEpoch = continuousTransportEpochRef.current;
              reauthCooldownTimerRef.current = setTimeout(() => {
                reauthCooldownTimerRef.current = null;
                const queued = consumeQueuedReauthToken();
                if (
                  generation !== generationRef.current ||
                  leaseRef.current?.leaseId !== started.leaseId ||
                  !eligibleRef.current ||
                  continuousStreamRef.current !== session ||
                  continuousTransportEpochRef.current !== scheduledTransportEpoch ||
                  session.closed ||
                  reauthInFlightRef.current
                ) {
                  return;
                }
                const latestProp = tokenRef.current;
                const nextToken = latestProp.trim() ? latestProp : queued;
                if (
                  nextToken &&
                  nextToken.trim() &&
                  nextToken !== continuousStreamTokenRef.current
                ) {
                  void runInBandReauth(session, nextToken);
                }
              }, Math.ceil(remainingMs));
            }
            return;
          }
        }

        if (reauthCooldownTimerRef.current !== null) {
          clearTimeout(reauthCooldownTimerRef.current);
          reauthCooldownTimerRef.current = null;
        }

        const sessionTransportEpoch = continuousTransportEpochRef.current;
        const controller = new AbortController();
        reauthInFlightRef.current = true;
        reauthAttemptTokenRef.current = targetToken;
        setQueuedReauthToken(null);
        reauthAbortRef.current = controller;

        const isCurrentReauthAttempt = () =>
          reauthAbortRef.current === controller &&
          generation === generationRef.current &&
          !controller.signal.aborted &&
          leaseRef.current?.leaseId === started.leaseId &&
          eligibleRef.current &&
          continuousStreamRef.current === session &&
          continuousTransportEpochRef.current === sessionTransportEpoch;

        try {
          await reauthFn(targetToken, controller.signal);
          if (!isCurrentReauthAttempt()) {
            return;
          }
          reauthAbortRef.current = null;
          reauthInFlightRef.current = false;
          reauthAttemptTokenRef.current = null;
          if (session.closed) {
            setQueuedReauthToken(null);
            return;
          }
          // Adopt rotated token and anchor the 1000ms cooldown strictly after matching ACK on the active socket/scope.
          continuousStreamTokenRef.current = targetToken;
          lastReauthCompletedMsRef.current = nowMonotonicMs();

          const queued = consumeQueuedReauthToken();
          const latestProp = tokenRef.current;
          const nextToken =
            latestProp.trim() && latestProp !== targetToken
              ? latestProp
              : queued && queued.trim() && queued !== targetToken
                ? queued
                : null;
          if (nextToken && nextToken !== continuousStreamTokenRef.current) {
            void runInBandReauth(session, nextToken);
          }
        } catch (reauthErr) {
          if (!isCurrentReauthAttempt()) {
            return;
          }
          reauthAbortRef.current = null;
          reauthInFlightRef.current = false;
          reauthAttemptTokenRef.current = null;
          setQueuedReauthToken(null);
          if (continuousLoopTimerRef.current !== null) {
            clearTimeout(continuousLoopTimerRef.current);
            continuousLoopTimerRef.current = null;
          }
          wssSessionAbortRef.current?.abort();
          wssSessionAbortRef.current = null;
          await handleContinuousStreamFailure(reauthErr, {
            retryAttempt: 0,
            activeSession: session,
            attemptToken: targetToken,
          });
        }
      };

      rotateContinuousTransportTokenRef.current = (nextToken: string) => {
        if (
          typeof client.openContinuousStream !== 'function' ||
          generation !== generationRef.current ||
          leaseRef.current?.leaseId !== started.leaseId ||
          !eligibleRef.current ||
          !nextToken.trim()
        ) {
          return;
        }
        const activeSession = continuousStreamRef.current;
        if (activeSession !== null) {
          if (
            !reauthInFlightRef.current &&
            reauthCooldownTimerRef.current === null &&
            continuousStreamTokenRef.current === nextToken
          ) {
            return;
          }
          if (getSessionReauth(activeSession) !== null) {
            void runInBandReauth(activeSession, nextToken);
            return;
          }
          if (continuousUpgradeTimerRef.current !== null) {
            clearTimeout(continuousUpgradeTimerRef.current);
            continuousUpgradeTimerRef.current = null;
          }
          upgradeProbeAbortRef.current?.abort();
          upgradeProbeAbortRef.current = null;
          upgradeProbeTokenRef.current = null;
          // Keep HTTP fallback renewing the active lease while the rotated WSS handshake is in flight.
          startHttpFallback();
          void openContinuousSession(nextToken, 0);
          return;
        }
        const pendingHandover = pendingHandoverRef.current;
        if (pendingHandover !== null) {
          if (
            pendingHandover.token === nextToken ||
            getSessionReauth(pendingHandover.session) !== null
          ) {
            return;
          }
          clearPendingHandover(true);
          if (continuousUpgradeTimerRef.current !== null) {
            clearTimeout(continuousUpgradeTimerRef.current);
            continuousUpgradeTimerRef.current = null;
          }
          void openContinuousSession(nextToken, 0);
          return;
        }
        if (upgradeProbeAbortRef.current !== null) {
          if (upgradeProbeTokenRef.current === nextToken) {
            return;
          }
          if (continuousUpgradeTimerRef.current !== null) {
            clearTimeout(continuousUpgradeTimerRef.current);
            continuousUpgradeTimerRef.current = null;
          }
          upgradeProbeAbortRef.current.abort();
          upgradeProbeAbortRef.current = null;
          upgradeProbeTokenRef.current = null;
          void openContinuousSession(nextToken, 0);
          return;
        }
        if (httpFallbackActiveRef.current && continuousUpgradeTimerRef.current === null) {
          scheduleUpgradeRetry(0);
        }
      };

      if (typeof client.openContinuousStream === 'function') {
        await openContinuousSession(tokenRef.current, 0);
      } else {
        startHttpFallback();
      }
    } catch (err) {
      if (abortRef.current && generation === generationRef.current) {
        abortRef.current = null;
      }
      if (generation !== generationRef.current) return;
      startingRef.current = false;
      clearTimerAndAbort();
      releaseLocalMedia();
      leaseRef.current = null;
      setTransportMode('idle');

      if (err instanceof BrowserCameraCaptureError) {
        setPhase('error');
        setIssue(
          err.code === 'UNSUPPORTED' ||
            err.code === 'PERMISSION_DENIED' ||
            err.code === 'NOT_FOUND' ||
            err.code === 'DEVICE_BUSY'
            ? err.code
            : 'UPLOAD_FAILED',
        );
        return;
      }

      if (err instanceof BrowserCameraUplinkError) {
        if (err.status === 401 || err.status === 403) {
          setPhase('revoked');
          setIssue(null);
          onRevokedRef.current();
          return;
        }
        if (err.code === 'VIEW_DIMENSIONS_CHANGED') {
          setPhase('error');
          setIssue('VIEW_DIMENSIONS_CHANGED');
          return;
        }
        if (err.status === 409 || err.code === 'LEASE_HELD') {
          setPhase('lease-held');
          setIssue('LEASE_HELD');
          return;
        }
        if (err.code === 'RATE_LIMITED' || err.status === 429) {
          setPhase('error');
          setIssue('RATE_LIMITED');
          return;
        }
      }

      setPhase('error');
      setIssue('UPLOAD_FAILED');
    }
  }, [
    apiUrl,
    cameraId,
    cameraInactive,
    canWrite,
    cancelCaptureSilently,
    clearInBandReauth,
    clearPendingHandover,
    clearTimerAndAbort,
    client,
    frameEncoder,
    nextCapturedAtIso,
    pushSingleFrame,
    releaseLocalMedia,
    revokeCapture,
    selectedDeviceId,
    setIssue,
    siteId,
    stopLeaseBestEffort,
    supported,
    teardownAndNotifyStop,
    tryRefreshTokenOnce,
  ]);

  // Immediately stop capture, timer, and lease if capability, write access, token presence, or camera active state drops mid-stream.
  useEffect(() => {
    const eligible = supported && canWrite && !cameraInactive && hasToken;
    eligibleRef.current = eligible;
    if (eligible) return;
    const isActive =
      leaseRef.current !== null ||
      streamRef.current !== null ||
      startingRef.current ||
      phase === 'starting' ||
      phase === 'uploading';
    if (!isActive) return;
    const reason: BrowserCameraUplinkStopReason =
      !canWrite || !hasToken ? 'AUTH_REVOKED' : 'SOURCE_SWITCHED';
    void teardownAndNotifyStop(reason, false, 'stopped', null);
  }, [supported, canWrite, cameraInactive, hasToken, phase, teardownAndNotifyStop]);

  // Proactively reconnect active WSS / in-flight probes when the app rotates JWT,
  // preserving the active lease and webcam stream so the old JWT never hits expiry on the socket.
  useEffect(() => {
    if (!token.trim() || !eligibleRef.current) return;
    rotateContinuousTransportTokenRef.current?.(token);
  }, [token]);

  // Reliable unload cleanup using Fetch keepalive:true + Authorization header (sendBeacon cannot carry Bearer auth).
  useEffect(() => {
    const onPageHide = () => {
      if (!leaseRef.current && !streamRef.current && !startingRef.current) return;
      void teardownAndNotifyStop('PAGE_HIDDEN', true, 'stopped', null);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [teardownAndNotifyStop]);

  // Guaranteed stream + lease teardown on unmount or scope change.
  // Run in layout phase so old-scope cleanup (and its old-token stop) completes
  // before DOM observers or user clicks can start a new scope.
  useLayoutEffect(() => {
    if (scopeResetNeededRef.current) {
      scopeResetNeededRef.current = false;
      const resetGeneration = generationRef.current;
      void Promise.resolve().then(() => {
        if (!mountedRef.current || generationRef.current !== resetGeneration) return;
        setStream(null);
        setTransportMode('idle');
        setPhase((current) =>
          current === 'starting' || current === 'uploading' || current === 'stopping'
            ? 'stopped'
            : current,
        );
        setIssue(null);
      });
    }
    const videoEl = videoRef.current;
    return () => {
      pendingTokenRefreshRef.current = null;
      const wasActive =
        leaseRef.current !== null || streamRef.current !== null || startingRef.current;
      generationRef.current += 1;
      httpFallbackEpochRef.current += 1;
      continuousTransportEpochRef.current += 1;
      httpFallbackActiveRef.current = false;
      rotateContinuousTransportTokenRef.current = null;
      if (reauthCooldownTimerRef.current !== null) {
        clearTimeout(reauthCooldownTimerRef.current);
        reauthCooldownTimerRef.current = null;
      }
      reauthAbortRef.current?.abort();
      reauthAbortRef.current = null;
      reauthInFlightRef.current = false;
      reauthAttemptTokenRef.current = null;
      reauthQueuedTokenRef.current = null;
      lastReauthCompletedMsRef.current = null;
      startingRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (continuousLoopTimerRef.current !== null) {
        clearTimeout(continuousLoopTimerRef.current);
        continuousLoopTimerRef.current = null;
      }
      if (continuousUpgradeTimerRef.current !== null) {
        clearTimeout(continuousUpgradeTimerRef.current);
        continuousUpgradeTimerRef.current = null;
      }
      upgradeProbeAbortRef.current?.abort();
      upgradeProbeAbortRef.current = null;
      upgradeProbeTokenRef.current = null;
      wssSessionAbortRef.current?.abort();
      wssSessionAbortRef.current = null;
      if (pendingHandoverRef.current) {
        const pending = pendingHandoverRef.current;
        pendingHandoverRef.current = null;
        if (pending.timer !== null) {
          clearTimeout(pending.timer);
          pending.timer = null;
        }
        pending.session.close();
        pending.wake();
      }
      if (continuousStreamRef.current) {
        const activeStream = continuousStreamRef.current;
        continuousStreamRef.current = null;
        continuousStreamTokenRef.current = null;
        activeStream.close();
      }
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = false;
      httpInFlightRef.current = null;
      lastCapturedAtMsRef.current = 0;

      const currentStream = streamRef.current;
      const endedCb = trackEndedListenerRef.current;
      if (currentStream && endedCb) {
        for (const track of currentStream.getVideoTracks()) {
          track.removeEventListener('ended', endedCb);
        }
      }
      trackEndedListenerRef.current = null;
      streamRef.current = null;
      const targetVideo = attachedVideoRef.current ?? videoEl;
      attachedVideoRef.current = null;
      releaseBrowserCameraStream(currentStream, targetVideo);

      const activeLease = leaseRef.current;
      leaseRef.current = null;
      if (wasActive) {
        scopeResetNeededRef.current = true;
      }
      if (activeLease) {
        const cleanupToken = tokenRef.current.trim()
          ? tokenRef.current
          : lastNonEmptyTokenRef.current;
        void client
          .stop(
            apiUrl,
            cleanupToken,
            siteId,
            cameraId,
            { leaseId: activeLease.leaseId, reason: 'SOURCE_SWITCHED' },
            { keepalive: true },
          )
          .catch(() => {});
      }
    };
  }, [apiUrl, cameraId, client, setIssue, siteId]);

  const selectDeviceId = useCallback(
    (nextId: string) => {
      setSelectedDeviceId(nextId);
      if (leaseRef.current || streamRef.current || startingRef.current) {
        void stop('SOURCE_SWITCHED', false);
      }
    },
    [stop],
  );

  const effectivePhase: BrowserCameraUplinkPhase =
    !canWrite || !hasToken
      ? phase === 'uploading' || phase === 'starting' || phase === 'revoked'
        ? 'revoked'
        : phase
      : (!supported || cameraInactive) && (phase === 'uploading' || phase === 'starting')
        ? 'stopped'
        : phase;
  const effectiveIssue: BrowserCameraUplinkIssue =
    !canWrite || !hasToken || !supported || cameraInactive ? null : issue;

  return {
    stream,
    transportMode,
    videoRef,
    phase: effectivePhase,
    uplinkStalled: effectivePhase === 'uploading' && stalledAtSequence === framesUploaded,
    issue: effectiveIssue,
    devices,
    selectedDeviceId,
    selectDeviceId,
    framesUploaded,
    framesDropped,
    lastAcceptedAt,
    intervalMs,
    start,
    stop,
    revoke: revokeCapture,
  };
}

export const BROWSER_CAMERA_UPLINK_DEFAULT_BOUNDS = {
  maxWidth: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
  maxHeight: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
  maxBytes: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES,
  intervalMs: BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS,
} as const;
