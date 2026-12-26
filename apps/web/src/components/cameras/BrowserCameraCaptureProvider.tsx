import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  browserCameraUplinkClient,
  BrowserCameraUplinkError,
} from '@smartsite/api-client';
import { useAuth } from '../../features/auth/auth-session';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import {
  useBrowserCameraUplink,
  type BrowserCameraUplinkController,
} from './useBrowserCameraUplink';
import {
  BrowserCaptureContext,
  sameBrowserCaptureCamera,
  type BrowserCaptureTarget,
} from './useSessionBrowserCameraUplink';

const BROWSER_UPLINK_STATUS_POLL_INTERVAL_MS = 2_000;
const PROACTIVE_REFRESH_LEAD_MS = 60_000;
const PROACTIVE_REFRESH_MAX_TIMER_DELAY_MS = 2_000_000_000;
const PROACTIVE_REFRESH_TRANSIENT_RETRY_DELAYS_MS = [5_000, 10_000, 20_000] as const;

function isTransientRefreshError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === 'network' ||
      error.code === 'timeout' ||
      (error.code === 'http' && error.status !== undefined && error.status >= 500))
  );
}

registerFeatureCatalog({
  en: {
    'cameraCapture.delayed':
      '{{camera}} · Upload delayed. AI cannot update. Keep this tab open to retry.',
    'cameraCapture.ongoing': '{{camera}} · Keep this tab open to stream. AI runs separately.',
    'cameraCapture.count': '{{count}} frames uploaded',
    'cameraCapture.stop': 'Stop browser camera',
    'cameraCapture.otherCamera':
      'Stop the ongoing browser capture before selecting another camera.',
  },
  vi: {
    'cameraCapture.delayed':
      '{{camera}} · Gửi hình bị chậm. AI chưa cập nhật được. Giữ tab này mở để thử lại.',
    'cameraCapture.ongoing': '{{camera}} · Giữ tab này mở để phát webcam. AI xử lý riêng.',
    'cameraCapture.count': 'Đã gửi {{count}} khung hình',
    'cameraCapture.stop': 'Dừng camera trình duyệt',
    'cameraCapture.otherCamera': 'Dừng phiên camera đang chạy trước khi chọn camera khác.',
  },
});

/** Owns local media only. Backend status and authorization remain authoritative. */
export function BrowserCameraCaptureProvider({
  apiUrl,
  token,
  authorizedSiteIds,
  onRevoked,
  refreshAccessToken,
  children,
}: {
  apiUrl: string;
  token: string;
  authorizedSiteIds: readonly string[];
  onRevoked: () => void;
  refreshAccessToken?: (failedToken: string) => Promise<string>;
  children: ReactNode;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const queryClient = useQueryClient();
  const auth = useAuth();
  const [target, setTarget] = useState<BrowserCaptureTarget | null>(null);
  const pendingStartRef = useRef<{ siteId: string; cameraId: string } | null>(null);
  const mountedRef = useRef(true);
  const latestTokenRef = useRef(token);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    latestTokenRef.current = token;
  }, [token]);

  const authManager = auth.manager;
  const authEpoch = auth.epoch;

  const effectiveRefreshAccessToken = useMemo(() => {
    const baseRefresh =
      refreshAccessToken ??
      (authManager
        ? (failedToken: string) => authManager.adapter(authEpoch).refreshAccessToken(failedToken)
        : undefined);
    if (!baseRefresh) return undefined;
    return async (failedToken: string): Promise<string> => {
      const nextToken = await baseRefresh(failedToken);
      if (
        mountedRef.current &&
        nextToken.trim() &&
        latestTokenRef.current.trim() &&
        latestTokenRef.current === failedToken
      ) {
        latestTokenRef.current = nextToken;
      }
      return nextToken;
    };
  }, [authEpoch, authManager, refreshAccessToken]);

  const isTargetAuthorized = Boolean(target?.canWrite && authorizedSiteIds.includes(target.siteId));
  const controller = useBrowserCameraUplink({
    apiUrl,
    token,
    siteId: target?.siteId ?? '',
    cameraId: target?.cameraId ?? '',
    supported: target?.supported ?? false,
    canWrite: isTargetAuthorized,
    cameraInactive: target?.cameraInactive ?? true,
    onRevoked,
    refreshAccessToken: effectiveRefreshAccessToken,
    client: target?.client,
    frameEncoder: target?.frameEncoder,
  });
  const busy = ['starting', 'uploading', 'stopping'].includes(controller.phase);
  const { phase, framesUploaded, stop, revoke, videoRef } = controller;
  const revokeRef = useRef(revoke);
  useLayoutEffect(() => {
    revokeRef.current = revoke;
  }, [revoke]);

  const statusPollingEnabled = Boolean(
    target &&
    phase === 'uploading' &&
    framesUploaded >= 1 &&
    Boolean(token.trim()) &&
    target.supported &&
    isTargetAuthorized &&
    !target.cameraInactive,
  );

  const authSnapshot = authManager?.getSnapshot();
  const serverAccessTokenExpiresAt =
    authSnapshot &&
    authSnapshot.token === token &&
    (authEpoch === undefined || authSnapshot.epoch === authEpoch)
      ? (authSnapshot.response?.accessTokenExpiresAt ?? null)
      : null;

  const proactiveRefreshEnabled = Boolean(
    target &&
    phase === 'uploading' &&
    Boolean(token.trim()) &&
    target.supported &&
    isTargetAuthorized &&
    !target.cameraInactive &&
    Boolean(serverAccessTokenExpiresAt),
  );

  useEffect(() => {
    if (!proactiveRefreshEnabled || !effectiveRefreshAccessToken || !serverAccessTokenExpiresAt) {
      return;
    }
    const expiresAtMs = Date.parse(serverAccessTokenExpiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let transientAttempt = 0;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const isStillValidContext = () => {
      if (cancelled || !mountedRef.current) return false;
      if (!latestTokenRef.current.trim() || latestTokenRef.current !== token) return false;
      if (authManager) {
        const current = authManager.getSnapshot();
        if (current.token !== token) return false;
        if (authEpoch !== undefined && current.epoch !== authEpoch) return false;
      }
      return true;
    };

    const runProactiveRefresh = async () => {
      if (!isStillValidContext() || Date.now() >= expiresAtMs) return;
      try {
        await effectiveRefreshAccessToken(token);
      } catch (refreshErr) {
        if (!isStillValidContext()) return;
        if (refreshErr instanceof ApiError && refreshErr.code === 'cancelled') return;
        if (isTransientRefreshError(refreshErr)) {
          const retryDelayMs = PROACTIVE_REFRESH_TRANSIENT_RETRY_DELAYS_MS[transientAttempt];
          if (retryDelayMs !== undefined && Date.now() + retryDelayMs < expiresAtMs) {
            transientAttempt += 1;
            clearTimer();
            timer = setTimeout(() => {
              timer = null;
              void runProactiveRefresh();
            }, retryDelayMs);
          }
          return;
        }
        revokeRef.current?.();
      }
    };

    const targetTriggerMs = expiresAtMs - PROACTIVE_REFRESH_LEAD_MS;
    const armTriggerTimer = () => {
      if (!isStillValidContext()) return;
      const remainingMs = targetTriggerMs - Date.now();
      clearTimer();
      if (remainingMs <= 0) {
        void runProactiveRefresh();
        return;
      }
      const nextHopMs = Math.min(remainingMs, PROACTIVE_REFRESH_MAX_TIMER_DELAY_MS);
      timer = setTimeout(() => {
        timer = null;
        armTriggerTimer();
      }, nextHopMs);
    };

    armTriggerTimer();
    return () => {
      cancelled = true;
      clearTimer();
    };
  }, [
    authEpoch,
    authManager,
    effectiveRefreshAccessToken,
    proactiveRefreshEnabled,
    serverAccessTokenExpiresAt,
    token,
    target?.siteId,
    target?.cameraId,
  ]);
  const statusClient = target?.client ?? browserCameraUplinkClient;
  const statusPollSiteId = target?.siteId ?? '';
  const statusPollCameraId = target?.cameraId ?? '';
  const statusPollQueryKey = useMemo(
    () =>
      [
        'browser-capture-provider',
        'camera-browser-uplink-status-progress',
        apiUrl,
        statusPollSiteId,
        statusPollCameraId,
      ] as const,
    [apiUrl, statusPollCameraId, statusPollSiteId],
  );

  useEffect(() => {
    if (!statusPollingEnabled) return;
    return () => {
      void queryClient.cancelQueries({ queryKey: statusPollQueryKey });
    };
  }, [queryClient, statusPollQueryKey, statusPollingEnabled]);

  useQuery({
    queryKey: statusPollQueryKey,
    enabled: statusPollingEnabled,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchIntervalInBackground: true,
    refetchInterval: (query) =>
      statusPollingEnabled && query.state.fetchStatus !== 'fetching'
        ? BROWSER_UPLINK_STATUS_POLL_INTERVAL_MS
        : false,
    queryFn: async ({ signal }) => {
      const attemptToken = latestTokenRef.current;
      try {
        return await statusClient.status(
          apiUrl,
          attemptToken,
          statusPollSiteId,
          statusPollCameraId,
          signal,
        );
      } catch (err) {
        if (signal.aborted || !mountedRef.current) throw err;
        if (err instanceof BrowserCameraUplinkError && err.status === 403) {
          if (latestTokenRef.current === attemptToken) {
            revokeRef.current?.();
          }
          throw err;
        }
        if (err instanceof BrowserCameraUplinkError && err.status === 401) {
          if (!effectiveRefreshAccessToken) {
            if (latestTokenRef.current === attemptToken) {
              revokeRef.current?.();
            }
            throw err;
          }
          let refreshedToken: string;
          try {
            refreshedToken = await effectiveRefreshAccessToken(attemptToken);
          } catch (refreshErr) {
            if (
              signal.aborted ||
              !mountedRef.current ||
              (refreshErr instanceof ApiError && refreshErr.code === 'cancelled')
            ) {
              throw refreshErr;
            }
            if (!isTransientRefreshError(refreshErr) && latestTokenRef.current === attemptToken) {
              revokeRef.current?.();
            }
            throw refreshErr;
          }
          if (signal.aborted || !mountedRef.current || !latestTokenRef.current.trim()) throw err;
          const retryToken =
            latestTokenRef.current !== attemptToken ? latestTokenRef.current : refreshedToken;
          if (!retryToken.trim()) {
            if (latestTokenRef.current === attemptToken) {
              revokeRef.current?.();
            }
            throw err;
          }
          try {
            return await statusClient.status(
              apiUrl,
              retryToken,
              statusPollSiteId,
              statusPollCameraId,
              signal,
            );
          } catch (retryErr) {
            if (
              !signal.aborted &&
              mountedRef.current &&
              latestTokenRef.current === retryToken &&
              retryErr instanceof BrowserCameraUplinkError &&
              (retryErr.status === 401 || retryErr.status === 403)
            ) {
              revokeRef.current?.();
            }
            throw retryErr;
          }
        }
        throw err;
      }
    },
  });

  const register = useCallback(
    (next: BrowserCaptureTarget) => {
      setTarget((current) => {
        if (busy && !sameBrowserCaptureCamera(current, next)) return current;
        if (
          current &&
          sameBrowserCaptureCamera(current, next) &&
          current.supported === next.supported &&
          current.canWrite === next.canWrite &&
          current.cameraInactive === next.cameraInactive &&
          current.cameraName === next.cameraName &&
          current.client === next.client &&
          current.frameEncoder === next.frameEncoder
        )
          return current;
        // Retain no route-owned callbacks after the setup panel unmounts.
        return { ...next, onRevoked: () => {} };
      });
    },
    [busy],
  );
  const sharedController: BrowserCameraUplinkController = {
    ...controller,
    transportOwned: true,
    start: async () => {
      if (busy || !target) return;
      const pending = pendingStartRef.current;
      if (pending?.siteId === target.siteId && pending.cameraId === target.cameraId) return;
      const attempt = { siteId: target.siteId, cameraId: target.cameraId };
      pendingStartRef.current = attempt;
      try {
        await controller.start();
      } finally {
        if (pendingStartRef.current === attempt) pendingStartRef.current = null;
      }
    },
  };
  return (
    <BrowserCaptureContext.Provider
      value={{
        target,
        controller: sharedController,
        register,
        busy,
        statusPollingActive: statusPollingEnabled,
      }}
    >
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        className="sr-only"
        width={640}
        height={480}
      />
      {busy && (
        <div
          role={controller.uplinkStalled ? 'alert' : 'status'}
          data-testid="browser-capture-ongoing"
          data-capture-state={controller.uplinkStalled ? 'stalled' : 'uploading'}
          className={`sticky top-0 z-40 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm ${
            controller.uplinkStalled
              ? 'border-amber-300 bg-amber-50 text-amber-950'
              : 'border-teal-200 bg-teal-50 text-teal-950'
          }`}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 break-words [overflow-wrap:anywhere]">
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${
                controller.uplinkStalled ? 'bg-amber-600' : 'bg-teal-600'
              }`}
            />
            <span>
              {controller.uplinkStalled
                ? t('cameraCapture.delayed', { camera: target?.cameraName })
                : t('cameraCapture.ongoing', { camera: target?.cameraName })}
              {!controller.uplinkStalled && (
                <span aria-hidden="true" data-upload-count="" className="tabular-nums">
                  {' · '}
                  {t('cameraCapture.count', { count: framesUploaded })}
                </span>
              )}
            </span>
          </span>
          <button
            type="button"
            className={`inline-flex min-h-11 sm:min-h-8 shrink-0 cursor-pointer items-center justify-center rounded border px-3 py-1 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50 ${
              controller.uplinkStalled
                ? 'border-amber-700 bg-white/80 hover:bg-amber-100'
                : 'border-teal-700 bg-white/80 hover:bg-teal-100'
            }`}
            onClick={() => void stop('USER_STOPPED')}
            disabled={phase === 'stopping'}
          >
            {t('cameraCapture.stop')}
          </button>
        </div>
      )}
      {children}
    </BrowserCaptureContext.Provider>
  );
}
