import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { isValidRtspEndpoint } from './rtspEndpoint';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { IconEye } from '../icons';
import { CAMERA_BUTTON_STYLES, CAMERA_FIELD_STYLES } from './camera-dialog-styles';
import {
  browserCameraUplinkClient,
  BrowserCameraUplinkError,
  cameraSourceClient,
  SourceSetupError,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
  type CameraSourceDraft,
  type SmartSiteManagementClient,
  type SourceTestResult,
} from '@smartsite/api-client';
import './camera-source-copy';
import { BrowserCameraUplinkPanel } from './BrowserCameraUplinkPanel';
import { CameraConnectedLivePreview } from './CameraConnectedLivePreview';
import type { BrowserCameraFrameEncoder } from './useBrowserCameraUplink';
import { useSessionBrowserCameraUplink } from './useSessionBrowserCameraUplink';
import {
  getCameraResumeButtonCopyKey,
  getCameraResumeKnownConflictCopyKey,
} from './camera-resume-conflict';
import {
  useCameraSourceResumeController,
  type CameraSourceResumeController,
} from './useCameraSourceResumeController';

export interface CameraSourceSetupProps {
  apiUrl: string;
  token: string;
  siteId: string;
  camera: {
    id: string;
    siteId?: string;
    name: string;
    configurationVersion?: number;
    status?: 'ACTIVE' | 'INACTIVE';
  };
  setupKey: readonly unknown[];
  canWrite: boolean;
  watchLiveHref?: string;
  previewClient?: SmartSiteManagementClient;
  sessionScope?: string;
  isVisible?: boolean;
  onUnauthorized: () => void;
  onOpenRegions?: () => void;
  client?: CameraSourceClient;
  browserUplinkClient?: BrowserCameraUplinkClient;
  browserUplinkFrameEncoder?: BrowserCameraFrameEncoder;
  embedded?: boolean;
  resumeController?: CameraSourceResumeController;
}

function resolveScopedWatchLiveHref({
  watchLiveHref,
  siteId,
  cameraId,
  cameraSiteId,
  isCameraInactive,
  blockedByAuth,
}: {
  watchLiveHref?: string;
  siteId: string;
  cameraId: string;
  cameraSiteId?: string;
  isCameraInactive: boolean;
  blockedByAuth: boolean;
}): string | null {
  if (
    !watchLiveHref ||
    isCameraInactive ||
    blockedByAuth ||
    !siteId.trim() ||
    !cameraId.trim() ||
    (cameraSiteId !== undefined && cameraSiteId !== siteId)
  ) {
    return null;
  }
  if (!watchLiveHref.startsWith('/ppe?') && !watchLiveHref.startsWith('/zones?')) {
    return null;
  }
  const queryStart = watchLiveHref.indexOf('?');
  const params = new URLSearchParams(watchLiveHref.slice(queryStart + 1));
  if (params.get('siteId') !== siteId || params.get('cameraId') !== cameraId) {
    return null;
  }
  return watchLiveHref;
}

type SelectableSourceKind = 'WEBCAM' | 'RTSP' | 'BROWSER';

type PendingApplyCommand = {
  apiUrl: string;
  siteId: string;
  cameraId: string;
  hostId: string;
  commandId: string;
  receiptId: string;
  expectedRevision: number;
};

type ApplyMutationVariables = {
  command: PendingApplyCommand;
  abort: AbortController;
  gen: number;
  isRetry: boolean;
};

function isRetryableSourceApplyError(error: unknown): boolean {
  if (error instanceof SourceSetupError) {
    return error.status >= 500 || error.status === 408 || error.status === 429;
  }
  return true;
}

function readNowMs(): number {
  return Date.now();
}

export function CameraSourceSetupPanel(props: CameraSourceSetupProps) {
  // Scope replacement unmounts the old draft and aborts any secret-bearing request.
  return (
    <SourceWorkspace
      key={JSON.stringify([props.setupKey, props.siteId, props.camera.id])}
      {...props}
    />
  );
}
function SourceWorkspace({
  apiUrl,
  token,
  siteId,
  camera,
  setupKey,
  canWrite,
  watchLiveHref,
  previewClient,
  sessionScope,
  isVisible = true,
  onUnauthorized,
  onOpenRegions,
  client = cameraSourceClient,
  browserUplinkClient,
  browserUplinkFrameEncoder,
  embedded = false,
  resumeController: externalController,
}: CameraSourceSetupProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE),
    id = useId();
  const inRouterContext = useInRouterContext();
  const [kind, setKind] = useState<SelectableSourceKind>('WEBCAM');
  const [userSelectedKind, setUserSelectedKind] = useState(false);
  const [device, setDevice] = useState(''),
    [endpoint, setEndpoint] = useState('');
  const [username, setUsername] = useState(''),
    [password, setPassword] = useState('');
  const [pending, setPending] = useState(false),
    [result, setResult] = useState<SourceTestResult | null>(null);
  const [testedTarget, setTestedTarget] = useState<{
    hostId: string;
    sourceRevision: number;
    observedHostRevision: number | undefined;
    applySupported: boolean;
  } | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [pendingApply, setPendingApply] = useState<PendingApplyCommand | null>(null);
  const [applyFailureKind, setApplyFailureKind] = useState<'transient' | 'conflict' | null>(null);
  const [showChangeSource, setShowChangeSource] = useState(false);
  const [error, setError] = useState(''),
    [now, setNow] = useState(() => Date.now());
  const operation = useRef<{ version: number; abort?: AbortController }>({ version: 0 });
  const mountedRef = useRef(true);
  const applyGenRef = useRef(0);
  const applyAbortRef = useRef<AbortController | null>(null);
  const applySubmitLockRef = useRef(false);
  const resumeSubmitLockRef = useRef(false);
  const uplinkAuthFailureNotifiedRef = useRef(false);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const hostSelectRef = useRef<HTMLSelectElement>(null);
  const cache = useQueryClient();
  const resolvedBrowserUplinkClient = browserUplinkClient ?? browserCameraUplinkClient;

  const internalController = useCameraSourceResumeController({
    apiUrl,
    token,
    siteId,
    camera,
    setupKey,
    canWrite,
    enabled: !externalController,
    onUnauthorized,
    client,
  });
  const controller = externalController ?? internalController;
  const {
    hosts,
    hostAccessDenied,
    availableHosts,
    hostId,
    host,
    caps,
    resumeHost,
    resumeCaps,
    selectHostId,
    resuming,
    revoked,
    markRevoked,
    setSourceBusy,
    refreshingCaps,
    refreshHosts,
    onSourceApplied,
    resumeKnownConflict,
    selectedSourceKind: controllerSelectedSourceKind,
    isBrowserMode,
    isBrowserStreamActive,
    isBrowserStopping,
    checkingBrowserAck,
    syncBrowserState,
    checkBrowserAck,
    triggerResume,
  } = controller;

  const isCameraInactive = camera.status === 'INACTIVE';
  const browserUplinkStatus = useQuery({
    queryKey: [...setupKey, 'camera-browser-uplink-status', siteId, camera.id],
    retry: false,
    enabled: Boolean(siteId && camera.id && !revoked && !hostAccessDenied),
    queryFn: ({ signal }) =>
      resolvedBrowserUplinkClient.status(apiUrl, token, siteId, camera.id, signal),
  });

  const browserUplinkAccessDenied =
    browserUplinkStatus.error instanceof BrowserCameraUplinkError &&
    [401, 403].includes(browserUplinkStatus.error.status);

  const scopedBrowserUplinkStatus =
    !revoked &&
    !hostAccessDenied &&
    !browserUplinkAccessDenied &&
    !browserUplinkStatus.isError &&
    browserUplinkStatus.data &&
    browserUplinkStatus.data.siteId.toLowerCase() === siteId.toLowerCase() &&
    browserUplinkStatus.data.cameraId.toLowerCase() === camera.id.toLowerCase()
      ? browserUplinkStatus.data
      : null;

  const browserUplinkSupported = scopedBrowserUplinkStatus?.supported === true;
  type BrowserUplinkUnavailableReason =
    | 'PHYSICAL_SOURCE_BOUND'
    | 'STATIC_PREVIEW_SOURCE'
    | 'FEATURE_DISABLED'
    | 'STATUS_QUERY_ERROR'
    | 'ACCESS_DENIED'
    | 'UNKNOWN';
  const browserUplinkUnavailableReason: BrowserUplinkUnavailableReason | null =
    browserUplinkSupported || browserUplinkStatus.isPending
      ? null
      : revoked || hostAccessDenied || browserUplinkAccessDenied
        ? 'ACCESS_DENIED'
        : browserUplinkStatus.isError
          ? 'STATUS_QUERY_ERROR'
          : scopedBrowserUplinkStatus?.unsupportedReason === 'PHYSICAL_SOURCE_BOUND'
            ? 'PHYSICAL_SOURCE_BOUND'
            : scopedBrowserUplinkStatus?.unsupportedReason === 'STATIC_PREVIEW_SOURCE'
              ? 'STATIC_PREVIEW_SOURCE'
              : scopedBrowserUplinkStatus?.unsupportedReason === 'FEATURE_DISABLED'
                ? 'FEATURE_DISABLED'
                : 'UNKNOWN';
  const handleBrowserUplinkRevoked = useCallback(() => {
    markRevoked();
    setPassword('');
    onUnauthorized();
  }, [markRevoked, onUnauthorized]);

  const browserUplinkPolicyKnown =
    (!browserUplinkStatus.isPending &&
      (!browserUplinkStatus.isError || browserUplinkAccessDenied)) ||
    revoked ||
    hostAccessDenied;

  const browserUplink = useSessionBrowserCameraUplink(
    {
      apiUrl,
      token,
      siteId,
      cameraId: camera.id,
      cameraName: camera.name,
      supported: browserUplinkSupported,
      canWrite: canWrite && !revoked && !hostAccessDenied && !browserUplinkAccessDenied,
      cameraInactive: isCameraInactive,
      onRevoked: handleBrowserUplinkRevoked,
      client: resolvedBrowserUplinkClient,
      frameEncoder: browserUplinkFrameEncoder,
    },
    browserUplinkPolicyKnown,
  );

  const hasAvailableHost = availableHosts.length > 0;
  const hasUsableHost = Boolean(!hosts.isPending && !hosts.isError && hasAvailableHost);
  const showSourcePicker =
    hasUsableHost ||
    browserUplinkSupported ||
    (!hosts.isPending && !hosts.isError && !revoked && canWrite);
  const isBrowserCaptureActiveOrStopping =
    browserUplink.phase === 'starting' ||
    browserUplink.phase === 'uploading' ||
    browserUplink.phase === 'stopping' ||
    scopedBrowserUplinkStatus?.state === 'ACTIVE';
  const defaultKind: SelectableSourceKind =
    browserUplinkSupported &&
    (isBrowserCaptureActiveOrStopping || controllerSelectedSourceKind === 'BROWSER')
      ? 'BROWSER'
      : !hasUsableHost && !hosts.isPending && browserUplinkSupported
        ? 'BROWSER'
        : hasUsableHost
          ? availableHosts.some((entry) => entry.capabilities?.sourceKinds.includes('WEBCAM'))
            ? 'WEBCAM'
            : availableHosts.some((entry) => entry.capabilities?.sourceKinds.includes('RTSP'))
              ? 'RTSP'
              : browserUplinkSupported
                ? 'BROWSER'
                : 'WEBCAM'
          : kind;
  const effectiveKind: SelectableSourceKind = userSelectedKind ? kind : defaultKind;

  const localSource = effectiveKind === 'WEBCAM';
  const inventoryHosts = hostId ? (host?.available ? [host] : []) : availableHosts;
  const sourceOptions = localSource
    ? inventoryHosts.flatMap((entry) => {
        if (!entry.capabilities?.sourceKinds.includes('WEBCAM')) return [];
        const sources = entry.capabilities.webcams;
        return sources.map((source) => ({
          ...source,
          host: entry,
          key: `${entry.id}:${source.id}`,
          value: inventoryHosts.length > 1 ? `${entry.id}:${source.id}` : source.id,
        }));
      })
    : [];
  const selectedSource = sourceOptions.find((item) => item.key === device);
  const sourceLabelCounts = new Map<string, number>();
  for (const { label } of sourceOptions) {
    sourceLabelCounts.set(label, (sourceLabelCounts.get(label) ?? 0) + 1);
  }
  const sourceChoices = sourceOptions.map((item) => (
    <option key={item.key} value={item.value}>
      {sourceLabelCounts.get(item.label) === 1 ? item.label : `${item.label} · ${item.host.label}`}
    </option>
  ));
  const rtspCandidateHosts = hostId
    ? host?.available && host.capabilities?.sourceKinds.includes('RTSP')
      ? [host]
      : []
    : availableHosts.filter((entry) => entry.capabilities?.sourceKinds.includes('RTSP'));
  const automaticRtsp =
    effectiveKind === 'RTSP' &&
    !hostId &&
    rtspCandidateHosts.length > 1 &&
    Boolean(
      client.probeAutomaticRtsp &&
      rtspCandidateHosts.some((entry) => entry.automaticRtspProbeSupported),
    );
  const inferredRtspHost =
    effectiveKind === 'RTSP' && !hostId && rtspCandidateHosts.length === 1
      ? rtspCandidateHosts[0]
      : undefined;
  const routeHost = localSource ? selectedSource?.host : (host ?? inferredRtspHost);
  const currentTestedHost = testedTarget
    ? availableHosts.find((entry) => entry.id === testedTarget.hostId)
    : undefined;
  const testedHostAvailable = Boolean(currentTestedHost);
  const testedSourceAvailable =
    testedHostAvailable && (!localSource || selectedSource?.host.id === testedTarget?.hostId);
  const currentHostRevision = currentTestedHost?.capabilities?.sourceRevision;
  const testedTargetUnchanged = Boolean(
    testedTarget &&
    currentTestedHost?.capabilities?.applySupported === true &&
    (currentHostRevision === testedTarget.observedHostRevision ||
      currentHostRevision === testedTarget.sourceRevision),
  );
  const canApplyTestedSource = testedSourceAvailable && testedTarget?.applySupported === true;

  const abortInFlightApply = useCallback(() => {
    applyGenRef.current += 1;
    applyAbortRef.current?.abort();
    applyAbortRef.current = null;
    applySubmitLockRef.current = false;
  }, []);

  const applying = useMutation({
    mutationFn: async ({ command, abort, gen, isRetry }: ApplyMutationVariables) => {
      if (
        !mountedRef.current ||
        abort.signal.aborted ||
        gen !== applyGenRef.current ||
        isCameraInactive ||
        revoked ||
        hostAccessDenied ||
        browserUplinkAccessDenied ||
        !canWrite ||
        hosts.isError ||
        !result ||
        result.sourceKind !== 'LIVE' ||
        result.receiptId !== command.receiptId ||
        !canApplyTestedSource ||
        !testedTarget ||
        !testedTargetUnchanged ||
        testedTarget.hostId !== command.hostId ||
        testedTarget.sourceRevision !== command.expectedRevision ||
        command.apiUrl !== apiUrl ||
        command.siteId !== siteId ||
        command.cameraId !== camera.id ||
        !client.apply ||
        resuming.isPending ||
        (isRetry && resuming.isSuccess) ||
        Date.now() >= Date.parse(result.expiresAt)
      )
        throw new SourceSetupError(409);
      return client.apply(
        command.apiUrl,
        token,
        command.siteId,
        command.cameraId,
        command.hostId,
        {
          commandId: command.commandId,
          receiptId: command.receiptId,
          expectedRevision: command.expectedRevision,
        },
        abort.signal,
      );
    },
    retry: false,
    onSuccess: (_data, variables) => {
      if (applyAbortRef.current === variables.abort) {
        applyAbortRef.current = null;
      }
      if (variables.gen === applyGenRef.current) {
        applySubmitLockRef.current = false;
      }
      if (
        !mountedRef.current ||
        variables.abort.signal.aborted ||
        variables.gen !== applyGenRef.current ||
        revoked ||
        hostAccessDenied ||
        browserUplinkAccessDenied
      ) {
        return;
      }
      setSourceBusy(false);
      setPendingApply(null);
      setApplyFailureKind(null);
      setConfirmApply(false);
      setShowChangeSource(false);
      setPassword('');
      onSourceApplied();
      void cache.invalidateQueries({
        predicate: (q) =>
          q.queryKey.includes(siteId) &&
          !q.queryKey.includes('camera-source-hosts') &&
          !q.queryKey.includes('camera-browser-uplink-status-progress'),
      });
    },
    onError: (e, variables) => {
      if (applyAbortRef.current === variables.abort) {
        applyAbortRef.current = null;
      }
      if (variables.gen === applyGenRef.current) {
        applySubmitLockRef.current = false;
      }
      if (
        !mountedRef.current ||
        variables.abort.signal.aborted ||
        variables.gen !== applyGenRef.current ||
        revoked ||
        hostAccessDenied ||
        browserUplinkAccessDenied
      ) {
        return;
      }
      setSourceBusy(false);
      setConfirmApply(false);
      if (e instanceof SourceSetupError && [401, 403].includes(e.status)) {
        setPendingApply(null);
        setApplyFailureKind(null);
        markRevoked();
        setPassword('');
        onUnauthorized();
        return;
      }
      if (isRetryableSourceApplyError(e)) {
        setApplyFailureKind('transient');
        return;
      }
      setPendingApply(null);
      setApplyFailureKind('conflict');
      if (e instanceof SourceSetupError && e.status === 409) {
        void refreshHosts();
      }
    },
  });

  useEffect(() => {
    setSourceBusy(pending || applying.isPending);
    return () => {
      setSourceBusy(false);
    };
  }, [pending, applying.isPending, setSourceBusy]);

  useEffect(() => {
    if (resuming.isPending || resuming.isSuccess) {
      setPendingApply(null);
      setApplyFailureKind((prev) => (prev === 'transient' ? null : prev));
      setConfirmApply(false);
    }
    if (!resuming.isPending) {
      resumeSubmitLockRef.current = false;
    }
  }, [resuming.isPending, resuming.isSuccess, resuming.status]);

  const browserUplinkServerActive = scopedBrowserUplinkStatus?.state === 'ACTIVE';

  useEffect(() => {
    syncBrowserState({
      selectedSourceKind: effectiveKind,
      browserPhase: browserUplink.phase,
      browserUplinkSupported,
      browserUplinkServerActive,
    });
  }, [
    browserUplink.phase,
    browserUplinkServerActive,
    browserUplinkSupported,
    effectiveKind,
    syncBrowserState,
  ]);

  const displayedPassword = resuming.isSuccess || revoked ? '' : password;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operation.current.version++;
      operation.current.abort?.abort();
      abortInFlightApply();
      resumeSubmitLockRef.current = false;
    };
  }, [abortInFlightApply]);
  useEffect(() => {
    if (!result) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [result]);
  useEffect(() => {
    if (hostAccessDenied) {
      operation.current.version++;
      operation.current.abort?.abort();
      abortInFlightApply();
    }
  }, [abortInFlightApply, hostAccessDenied]);
  useEffect(() => {
    if (
      browserUplinkAccessDenied &&
      !hostAccessDenied &&
      !controller.browserUplinkAccessDenied &&
      !revoked &&
      !uplinkAuthFailureNotifiedRef.current
    ) {
      uplinkAuthFailureNotifiedRef.current = true;
      operation.current.version++;
      operation.current.abort?.abort();
      abortInFlightApply();
      markRevoked();
      setPassword('');
      onUnauthorized();
    }
  }, [
    abortInFlightApply,
    browserUplinkAccessDenied,
    controller.browserUplinkAccessDenied,
    hostAccessDenied,
    markRevoked,
    onUnauthorized,
    revoked,
  ]);

  const supported =
    effectiveKind !== 'BROWSER' &&
    (automaticRtsp ||
      (localSource
        ? inventoryHosts.some((entry) => entry.capabilities?.sourceKinds.includes(effectiveKind))
        : Boolean(
            routeHost?.available && routeHost.capabilities?.sourceKinds.includes(effectiveKind),
          )));
  const reset = () => {
    operation.current.version++;
    operation.current.abort?.abort();
    applyGenRef.current += 1;
    applySubmitLockRef.current = false;
    setPending(false);
    setResult(null);
    setTestedTarget(null);
    setConfirmApply(false);
    setPendingApply(null);
    setApplyFailureKind(null);
    setError('');
  };
  const change = (update: () => void) => {
    if (applying.isPending || resuming.isPending) return;
    reset();
    applying.reset();
    update();
  };
  const trimmedEndpoint = endpoint.trim();
  const rtspInvalid =
    effectiveKind === 'RTSP' && trimmedEndpoint.length > 0 && !isValidRtspEndpoint(trimmedEndpoint);
  const draft: CameraSourceDraft | null =
    effectiveKind === 'WEBCAM' && selectedSource
      ? { kind: effectiveKind, deviceId: selectedSource.id }
      : effectiveKind === 'RTSP' && trimmedEndpoint && !rtspInvalid
        ? {
            kind: effectiveKind,
            endpoint: trimmedEndpoint,
            ...(username || password ? { username, password } : {}),
          }
        : null;
  const canTest = Boolean(
    canWrite &&
    !revoked &&
    !hosts.isError &&
    hasUsableHost &&
    supported &&
    draft &&
    !pending &&
    !applying.isPending &&
    !resuming.isPending,
  );
  async function test() {
    if (!canTest || !hasUsableHost || !draft || (!automaticRtsp && !routeHost)) return;
    applying.reset();
    reset();
    const version = operation.current.version,
      abort = new AbortController();
    operation.current.abort = abort;
    setPending(true);
    try {
      const automatic =
        automaticRtsp && draft.kind === 'RTSP' && client.probeAutomaticRtsp
          ? await client.probeAutomaticRtsp(apiUrl, token, siteId, camera.id, draft, abort.signal)
          : null;
      const target = automatic
        ? {
            hostId: automatic.hostId,
            sourceRevision: automatic.sourceRevision,
            observedHostRevision: availableHosts.find((entry) => entry.id === automatic.hostId)
              ?.capabilities?.sourceRevision,
            applySupported: true,
          }
        : routeHost && {
            hostId: routeHost.id,
            sourceRevision: routeHost.capabilities?.sourceRevision ?? 0,
            observedHostRevision: routeHost.capabilities?.sourceRevision,
            applySupported: routeHost.capabilities?.applySupported === true,
          };
      if (!target) return;
      const value =
        automatic?.result ??
        (await client.probe(apiUrl, token, siteId, camera.id, target.hostId, draft, abort.signal));
      if (operation.current.version !== version || abort.signal.aborted) return;
      setTestedTarget(target);
      setResult(value);
      setNow(readNowMs());
    } catch (e) {
      if (operation.current.version !== version || abort.signal.aborted) return;
      const status = e instanceof SourceSetupError ? e.status : undefined;
      if (status === 401 || status === 403) {
        markRevoked();
        setPassword('');
        setError('cameraSource.forbidden');
        if (status === 401) onUnauthorized();
      } else if (status === 409) setError('cameraSource.busy');
      else if (status === 400 && draft.kind === 'RTSP') setError('cameraSource.rtspRejected');
      else if (status === 504 && draft.kind === 'RTSP') setError('cameraSource.rtspTimeout');
      else if (status === 503) setError('cameraSource.probeUnavailable');
      else setError('cameraSource.error');
    } finally {
      if (operation.current.version === version) setPending(false);
    }
  }
  const blocked = revoked || !canWrite || applying.isPending || resuming.isPending;
  if (hostAccessDenied || browserUplinkAccessDenied || revoked) {
    return (
      <section
        role="alert"
        className="mt-5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
      >
        {t('cameraSource.forbidden')}
      </section>
    );
  }
  const activeResult = result && testedSourceAvailable && !hosts.isError ? result : null;
  const isExpired = Boolean(activeResult && now >= Date.parse(activeResult.expiresAt));
  const matchesPendingApply = Boolean(
    pendingApply &&
    activeResult &&
    testedTarget &&
    testedTargetUnchanged &&
    pendingApply.apiUrl === apiUrl &&
    pendingApply.siteId === siteId &&
    pendingApply.cameraId === camera.id &&
    pendingApply.hostId === testedTarget.hostId &&
    pendingApply.receiptId === activeResult.receiptId &&
    pendingApply.expectedRevision === testedTarget.sourceRevision,
  );
  const showRetryApplyAction = Boolean(
    applying.isError &&
    applyFailureKind === 'transient' &&
    matchesPendingApply &&
    !resuming.isPending &&
    !resuming.isSuccess,
  );
  const triggerApply = (retryExisting: boolean) => {
    if (
      applySubmitLockRef.current ||
      resumeSubmitLockRef.current ||
      blocked ||
      pending ||
      isCameraInactive ||
      hosts.isError ||
      applying.isSuccess ||
      resuming.isPending ||
      (retryExisting && resuming.isSuccess) ||
      !activeResult ||
      activeResult.sourceKind !== 'LIVE' ||
      Date.now() >= Date.parse(activeResult.expiresAt) ||
      !canApplyTestedSource ||
      !testedTarget ||
      !testedTargetUnchanged ||
      !client.apply
    ) {
      return;
    }
    let command: PendingApplyCommand;
    if (retryExisting) {
      if (!pendingApply || applyFailureKind !== 'transient' || !matchesPendingApply) {
        return;
      }
      command = pendingApply;
    } else {
      if (applying.isError) return;
      command = {
        apiUrl,
        siteId,
        cameraId: camera.id,
        hostId: testedTarget.hostId,
        commandId: crypto.randomUUID(),
        receiptId: activeResult.receiptId,
        expectedRevision: testedTarget.sourceRevision,
      };
      setPendingApply(command);
      setApplyFailureKind(null);
    }
    applyGenRef.current += 1;
    const gen = applyGenRef.current;
    applyAbortRef.current?.abort();
    const abort = new AbortController();
    applyAbortRef.current = abort;
    applySubmitLockRef.current = true;
    setSourceBusy(true);
    applying.mutate({ command, abort, gen, isRetry: retryExisting });
  };
  const handleResumeClick = () => {
    if (
      resumeSubmitLockRef.current ||
      applySubmitLockRef.current ||
      blocked ||
      pending ||
      refreshingCaps ||
      hosts.isError ||
      resuming.isPending ||
      resuming.isSuccess
    ) {
      return;
    }
    resumeSubmitLockRef.current = true;
    setPendingApply(null);
    setApplyFailureKind((prev) => (prev === 'transient' ? null : prev));
    setConfirmApply(false);
    triggerResume();
  };
  const remainingSeconds =
    activeResult && !isExpired
      ? Math.max(1, Math.ceil((Date.parse(activeResult.expiresAt) - now) / 1000))
      : 0;
  const stage2Tone =
    effectiveKind === 'BROWSER' && browserUplinkSupported && browserUplink.phase === 'uploading'
      ? {
          dot: 'bg-teal-600',
          text: 'text-teal-900',
          key: 'cameraSource.stage2BrowserUploading' as const,
        }
      : pending
        ? { dot: 'bg-teal-600', text: 'text-teal-900', key: 'cameraSource.stage2Pending' as const }
        : activeResult
          ? isExpired
            ? {
                dot: 'bg-rose-600',
                text: 'text-rose-800',
                key: 'cameraSource.stage2Expired' as const,
              }
            : activeResult.sourceKind === 'REPLAY'
              ? {
                  dot: 'bg-amber-600',
                  text: 'text-amber-900',
                  key: 'cameraSource.stage2Replay' as const,
                }
              : {
                  dot: 'bg-emerald-600',
                  text: 'text-emerald-800',
                  key: 'cameraSource.stage2Live' as const,
                }
          : error
            ? {
                dot: 'bg-rose-600',
                text: 'text-rose-800',
                key: 'cameraSource.stage2Error' as const,
              }
            : {
                dot: 'bg-slate-400',
                text: 'text-slate-700',
                key: 'cameraSource.stage2Idle' as const,
              };
  const stage4Status = applying.isSuccess
    ? {
        dot: 'bg-emerald-600',
        text: 'text-emerald-800',
        key: 'cameraSource.stage4Running' as const,
      }
    : resuming.isSuccess
      ? { dot: 'bg-teal-600', text: 'text-teal-900', key: 'cameraSource.stage4Resumed' as const }
      : activeResult?.sourceKind === 'REPLAY' && !isExpired
        ? {
            dot: 'bg-amber-600',
            text: 'text-amber-900',
            key: 'cameraSource.stage4ReplayLocked' as const,
          }
        : {
            dot: 'bg-slate-400',
            text: 'text-slate-700',
            key: 'cameraSource.stage4CheckBelow' as const,
          };

  const stageSummaryList = (
    <dl
      data-testid="camera-source-stage-summary"
      aria-label={t('cameraSource.stagesLabel')}
      className="grid grid-cols-1 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-slate-50/40 sm:grid-cols-2 sm:divide-x [&>*:nth-child(odd)]:sm:divide-y-0 [&>*:nth-child(n+3)]:sm:border-t [&>*:nth-child(n+3)]:sm:border-slate-200"
    >
      <div className="min-w-0 px-3.5 py-2.5 space-y-1">
        <dt className="text-xs font-medium text-slate-600">{t('cameraSource.stage1Label')}</dt>
        <dd className="flex items-start gap-2 text-sm font-semibold text-slate-900 tabular-nums">
          <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#0F172A]" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {t('cameraSource.stage1Done', {
              name: camera.name,
              version: camera.configurationVersion ?? 0,
            })}
          </span>
        </dd>
        <p className="text-xs leading-5 text-slate-600">{t('cameraSource.stage1MetaOnly')}</p>
      </div>
      <div className="min-w-0 px-3.5 py-2.5 space-y-1">
        <dt className="text-xs font-medium text-slate-600">{t('cameraSource.stage2Label')}</dt>
        <dd className={`flex items-start gap-2 text-sm font-semibold ${stage2Tone.text}`}>
          <span
            aria-hidden="true"
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${stage2Tone.dot}`}
          />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {t(stage2Tone.key, { count: browserUplink.framesUploaded })}
          </span>
        </dd>
      </div>
      <div className="min-w-0 px-3.5 py-2.5 space-y-1">
        <dt className="text-xs font-medium text-slate-600">{t('cameraSource.stage3Label')}</dt>
        <dd className="flex items-start gap-2 text-sm font-semibold text-slate-900 tabular-nums">
          <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-slate-600" />
          <span>
            {t('cameraSource.stage3Value', { version: camera.configurationVersion ?? 0 })}
          </span>
        </dd>
        <p className="text-xs leading-5 text-slate-600">{t('cameraSource.stage3Note')}</p>
      </div>
      <div className="min-w-0 px-3.5 py-2.5 space-y-1">
        <dt className="text-xs font-medium text-slate-600">{t('cameraSource.stage4Label')}</dt>
        <dd
          className={`flex items-start gap-2 text-sm font-semibold tabular-nums ${stage4Status.text}`}
        >
          <span
            aria-hidden="true"
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${stage4Status.dot}`}
          />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {t(stage4Status.key, { version: camera.configurationVersion ?? 0 })}
          </span>
        </dd>
      </div>
    </dl>
  );

  const hasConfiguredHosts = Boolean(hosts.data && hosts.data.length > 0);
  const allHostsOffline = Boolean(hasConfiguredHosts && !hasAvailableHost);
  const isEmptyHostList = Boolean(!hosts.isPending && !hosts.isError && hosts.data?.length === 0);
  const hasMultipleHosts = (hosts.data?.length ?? 0) > 1;
  const needsHostSelection =
    effectiveKind === 'RTSP' && !hostId && rtspCandidateHosts.length > 1 && !automaticRtsp;
  const unavailableHosts = hosts.data?.filter((entry) => !entry.available) ?? [];
  const allCameraUnbound =
    unavailableHosts.length > 0 &&
    unavailableHosts.every((entry) => entry.reason === 'CAMERA_UNBOUND');
  const allAgentUnavailable =
    unavailableHosts.length > 0 &&
    unavailableHosts.every((entry) => entry.reason === 'AGENT_UNAVAILABLE');
  const unavailableGate = allCameraUnbound
    ? {
        state: 'unbound' as const,
        headingKey: 'cameraSource.unboundHeading' as const,
        bodyKey: 'cameraSource.unboundBody' as const,
      }
    : allAgentUnavailable
      ? {
          state: 'agent-unavailable' as const,
          headingKey: 'cameraSource.agentUnavailableHeading' as const,
          bodyKey: 'cameraSource.agentUnavailableBody' as const,
        }
      : {
          state: 'unavailable' as const,
          headingKey: 'cameraSource.allHostsOfflineHeading' as const,
          bodyKey: 'cameraSource.allHostsOffline' as const,
        };
  const selectedUnavailableKey =
    host?.reason === 'CAMERA_UNBOUND'
      ? ('cameraSource.unboundSelected' as const)
      : host?.reason === 'AGENT_UNAVAILABLE'
        ? ('cameraSource.agentUnavailableSelected' as const)
        : ('cameraSource.unavailable' as const);

  const connectionStatus =
    hosts.isPending || pending || applying.isPending || browserUplink.phase === 'starting'
      ? {
          state: 'checking' as const,
          dot: 'bg-teal-600 animate-pulse',
          pill: 'border-teal-200 bg-teal-50 text-teal-900',
          key: 'cameraSource.statusChecking' as const,
        }
      : browserUplinkSupported && browserUplink.phase === 'uploading'
        ? {
            state: 'browser-uploading' as const,
            dot: 'bg-teal-600',
            pill: 'border-teal-200 bg-teal-50 text-teal-900',
            key: 'cameraSource.statusBrowserUploading' as const,
          }
        : applying.isSuccess
          ? {
              state: 'activation-acknowledged' as const,
              dot: 'bg-teal-600',
              pill: 'border-teal-200 bg-teal-50 text-teal-900',
              key: 'cameraSource.statusConnected' as const,
            }
          : activeResult && !isExpired
            ? {
                state: 'tested' as const,
                dot: 'bg-sky-600',
                pill: 'border-sky-200 bg-sky-50 text-sky-900',
                key: 'cameraSource.statusTested' as const,
              }
            : {
                state: 'not-checked' as const,
                dot: 'bg-slate-400',
                pill: 'border-slate-200 bg-slate-50 text-slate-700',
                key: 'cameraSource.statusNotConnected' as const,
              };

  const hasLiveApplyCta = Boolean(
    activeResult &&
    !isExpired &&
    activeResult.sourceKind === 'LIVE' &&
    !isCameraInactive &&
    !hosts.isError &&
    canApplyTestedSource &&
    canWrite &&
    !applying.isSuccess,
  );

  const safeWatchLiveHref = resolveScopedWatchLiveHref({
    watchLiveHref,
    siteId,
    cameraId: camera.id,
    cameraSiteId: camera.siteId,
    isCameraInactive,
    blockedByAuth: revoked || hostAccessDenied || browserUplinkAccessDenied,
  });

  const renderWatchLiveLink = (priority: 'primary' | 'secondary') => {
    if (!safeWatchLiveHref) return null;
    const className = `${
      priority === 'primary' ? CAMERA_BUTTON_STYLES.primary : CAMERA_BUTTON_STYLES.secondary
    } min-h-11 sm:min-h-9 gap-1.5 w-full sm:w-auto`;
    const content = (
      <>
        <IconEye className="h-4 w-4 shrink-0" />
        <span>{t('cameraSource.watchLive')}</span>
      </>
    );
    return inRouterContext ? (
      <Link data-testid="camera-source-watch-live" className={className} to={safeWatchLiveHref}>
        {content}
      </Link>
    ) : (
      <a data-testid="camera-source-watch-live" className={className} href={safeWatchLiveHref}>
        {content}
      </a>
    );
  };

  const showBoundPhysicalWatchBanner = Boolean(
    browserUplinkUnavailableReason === 'PHYSICAL_SOURCE_BOUND' &&
    effectiveKind !== 'BROWSER' &&
    !applying.isSuccess &&
    safeWatchLiveHref,
  );

  const canRenderLivePreview = Boolean(
    previewClient && sessionScope && !isCameraInactive && !revoked,
  );

  const boundWatchBanner = showBoundPhysicalWatchBanner ? (
    <div
      data-testid="camera-source-connected-watch"
      role="status"
      className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/75 p-3 text-xs sm:text-sm text-emerald-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-[14rem] flex-1 font-medium leading-snug">
          {t('cameraSource.connectedWatchBody')}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {renderWatchLiveLink(hasLiveApplyCta ? 'secondary' : 'primary')}
          {onOpenRegions && (
            <button
              type="button"
              className={`${CAMERA_BUTTON_STYLES.secondary} min-h-11 sm:min-h-9 w-full sm:w-auto`}
              onClick={onOpenRegions}
            >
              {t('cameraSource.nextConfigureRegions')}
            </button>
          )}
        </div>
      </div>
      {canRenderLivePreview && previewClient && sessionScope && (
        <CameraConnectedLivePreview
          apiUrl={apiUrl}
          client={previewClient}
          token={token}
          sessionScope={sessionScope}
          siteId={siteId}
          cameraId={camera.id}
          cameraName={camera.name}
          enabled={isVisible && !isCameraInactive && !revoked}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  ) : null;

  const connectedAfterApplyBanner = applying.isSuccess ? (
    <div
      data-testid="camera-source-connected-stage"
      role="status"
      className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 text-xs sm:text-sm text-emerald-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-[14rem] flex-1 font-medium leading-snug">{t('cameraSource.running')}</p>
        <div className="flex flex-wrap items-center gap-2">
          {renderWatchLiveLink('primary')}
          {onOpenRegions && (
            <button
              type="button"
              data-testid="camera-source-next-regions"
              className={`${
                safeWatchLiveHref ? CAMERA_BUTTON_STYLES.secondary : CAMERA_BUTTON_STYLES.primary
              } min-h-11 sm:min-h-9 w-full sm:w-auto`}
              onClick={onOpenRegions}
            >
              {t('cameraSource.nextConfigureRegions')}
            </button>
          )}
          {showSourcePicker && (
            <button
              type="button"
              data-testid="camera-source-change-toggle"
              aria-expanded={showChangeSource}
              className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9 w-full sm:w-auto`}
              onClick={() => setShowChangeSource((prev) => !prev)}
            >
              {t(showChangeSource ? 'cameraSource.hideChangeSource' : 'cameraSource.changeSource')}
            </button>
          )}
        </div>
      </div>
      {canRenderLivePreview && previewClient && sessionScope && (
        <CameraConnectedLivePreview
          apiUrl={apiUrl}
          client={previewClient}
          token={token}
          sessionScope={sessionScope}
          siteId={siteId}
          cameraId={camera.id}
          cameraName={camera.name}
          enabled={isVisible && !isCameraInactive && !revoked}
          fallbackFrame={result?.frame ?? null}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  ) : null;

  const openConnectionDetailsAndFocus = () => {
    if (detailsRef.current) {
      detailsRef.current.open = true;
    }
    hostSelectRef.current?.focus();
  };

  const hasSiteWebcamCapability = availableHosts.some((entry) =>
    entry.capabilities?.sourceKinds.includes('WEBCAM'),
  );
  const hasSiteRtspCapability = availableHosts.some((entry) =>
    entry.capabilities?.sourceKinds.includes('RTSP'),
  );
  const knownPhysicalTargetKind: 'WEBCAM' | 'RTSP' | null =
    hasSiteWebcamCapability && !hasSiteRtspCapability
      ? 'WEBCAM'
      : hasSiteRtspCapability && !hasSiteWebcamCapability
        ? 'RTSP'
        : null;

  const browserOptionBadgeKey = browserUplinkStatus.isPending
    ? ('cameraSource.statusChecking' as const)
    : browserUplinkSupported
      ? ('cameraSource.badgeBrowserReady' as const)
      : browserUplinkUnavailableReason === 'PHYSICAL_SOURCE_BOUND'
        ? ('cameraSource.badgeBoundToOtherSource' as const)
        : browserUplinkUnavailableReason === 'STATIC_PREVIEW_SOURCE'
          ? ('cameraSource.badgeStaticPreview' as const)
          : browserUplinkUnavailableReason === 'STATUS_QUERY_ERROR'
            ? ('cameraSource.badgeStatusError' as const)
            : browserUplinkUnavailableReason === 'FEATURE_DISABLED'
              ? ('cameraSource.badgeFeatureDisabled' as const)
              : ('cameraSource.badgeUnavailable' as const);

  const browserOptionHelpKey = browserUplinkStatus.isPending
    ? ('cameraSource.loading' as const)
    : browserUplinkSupported
      ? ('cameraSource.BROWSERReadyHelp' as const)
      : browserUplinkUnavailableReason === 'PHYSICAL_SOURCE_BOUND'
        ? ('cameraSource.BROWSERBoundPhysicalHelp' as const)
        : browserUplinkUnavailableReason === 'STATIC_PREVIEW_SOURCE'
          ? ('cameraSource.BROWSERStaticPreviewHelp' as const)
          : browserUplinkUnavailableReason === 'STATUS_QUERY_ERROR'
            ? ('cameraSource.BROWSERStatusErrorHelp' as const)
            : browserUplinkUnavailableReason === 'ACCESS_DENIED'
              ? ('cameraSource.BROWSERAccessDeniedHelp' as const)
              : browserUplinkUnavailableReason === 'FEATURE_DISABLED'
                ? ('cameraSource.BROWSERFeatureDisabledHelp' as const)
                : ('cameraSource.BROWSERHelp' as const);

  const renderSourceOption = (
    option: SelectableSourceKind,
    secondary = false,
    badgeKey?:
      | 'cameraSource.statusChecking'
      | 'cameraSource.badgeUnavailable'
      | 'cameraSource.badgeFeatureDisabled'
      | 'cameraSource.badgeBoundToOtherSource'
      | 'cameraSource.badgeStaticPreview'
      | 'cameraSource.badgeStatusError'
      | 'cameraSource.badgeBrowserReady',
  ) => (
    <label
      key={option}
      className={`min-w-0 cursor-pointer rounded-lg border px-2.5 py-1.5 transition-colors focus-within:ring-2 focus-within:ring-[#0F172A] ${
        effectiveKind === option
          ? 'border-[#0F172A] bg-slate-50 ring-1 ring-[#0F172A]/10'
          : secondary
            ? 'border-slate-200/90 bg-slate-50/45 hover:border-slate-300 hover:bg-white'
            : 'border-slate-200 bg-white hover:border-slate-400'
      }`}
    >
      <span className="flex items-start gap-2">
        <input
          className="mt-0.5 shrink-0 accent-[#0F172A]"
          type="radio"
          name={`${id}-kind`}
          checked={effectiveKind === option}
          onChange={() =>
            change(() => {
              if (effectiveKind === 'BROWSER' && option !== 'BROWSER') {
                const shouldRefreshStatus = browserUplinkServerActive;
                void browserUplink.stop('SOURCE_SWITCHED', false).finally(() => {
                  if (shouldRefreshStatus) {
                    void cache.invalidateQueries({
                      queryKey: [...setupKey, 'camera-browser-uplink-status', siteId, camera.id],
                    });
                  }
                });
              }
              setUserSelectedKind(true);
              setKind(option);
              setPassword('');
            })
          }
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs sm:text-sm font-semibold leading-snug text-slate-950">
              {t(`cameraSource.${option}`)}
            </span>
            {badgeKey && (
              <span
                className={`inline-flex items-center rounded-md border px-1.5 text-[11px] leading-4 font-medium ${
                  badgeKey === 'cameraSource.badgeBrowserReady'
                    ? 'border-teal-200 bg-teal-50/90 text-teal-900'
                    : badgeKey === 'cameraSource.badgeStatusError'
                      ? 'border-rose-200 bg-rose-50/90 text-rose-900'
                      : badgeKey === 'cameraSource.badgeBoundToOtherSource' ||
                          badgeKey === 'cameraSource.badgeStaticPreview'
                        ? 'border-slate-300 bg-slate-100 text-slate-700'
                        : option === 'BROWSER'
                          ? 'border-amber-200 bg-amber-50/90 text-amber-900'
                          : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                {t(badgeKey)}
              </span>
            )}
          </span>
          <span className="block text-xs leading-snug text-slate-600">
            {t(option === 'BROWSER' ? browserOptionHelpKey : `cameraSource.${option}Help`)}
          </span>
        </span>
      </span>
    </label>
  );

  const browserAlternativeHint =
    browserUplinkSupported && effectiveKind !== 'BROWSER' ? (
      <p
        data-testid="camera-source-browser-alternative-note"
        className="max-w-[65ch] text-xs leading-relaxed text-slate-700 break-words"
      >
        {t('cameraSource.browserAlternativeNote')}
      </p>
    ) : null;

  const switchToBrowserAction =
    browserUplinkSupported && effectiveKind !== 'BROWSER' ? (
      <button
        type="button"
        data-testid="camera-source-switch-to-browser"
        className={CAMERA_BUTTON_STYLES.primary}
        disabled={blocked || pending || applying.isPending}
        onClick={() =>
          change(() => {
            setUserSelectedKind(true);
            setKind('BROWSER');
            setPassword('');
          })
        }
      >
        {t('cameraSource.switchToBrowserCamera')}
      </button>
    ) : null;

  const physicalHostPrerequisite = hosts.isPending ? (
    <div
      role="status"
      aria-live="polite"
      data-testid="camera-source-host-loading"
      className="flex min-w-0 items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-slate-700"
    >
      <span
        aria-hidden="true"
        className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-slate-400"
      />
      <p className="min-w-0 leading-relaxed">{t('cameraSource.loading')}</p>
    </div>
  ) : hosts.isError ? (
    <div
      role="alert"
      data-testid="camera-source-host-prerequisite"
      data-host-state="error"
      className="min-w-0 space-y-3 rounded-xl border border-rose-200 border-l-[3px] border-l-rose-600 bg-rose-50/80 p-4 text-rose-950"
    >
      <div className="space-y-1">
        <h3 className="text-sm font-semibold tracking-tight text-rose-950">
          {t('cameraSource.hostFetchErrorHeading')}
        </h3>
        <p className="max-w-[65ch] text-sm leading-relaxed text-rose-900 break-words">
          {t('cameraSource.hostFetchError')}
        </p>
        {browserAlternativeHint}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={CAMERA_BUTTON_STYLES.compactSecondary}
          disabled={hosts.isFetching || pending || applying.isPending}
          onClick={() => {
            reset();
            void refreshHosts();
          }}
        >
          {t(hosts.isFetching ? 'cameraSource.refreshing' : 'cameraSource.retryHosts')}
        </button>
        {switchToBrowserAction}
      </div>
    </div>
  ) : isEmptyHostList ? (
    <div
      role="status"
      data-testid="camera-source-host-prerequisite"
      data-host-state="empty"
      className="min-w-0 space-y-3 rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/60 p-4 text-slate-800"
    >
      <div className="space-y-1">
        <p className="text-xs font-medium tracking-wide text-amber-800">
          {t('cameraSource.prerequisiteLabel')}
        </p>
        <h3 className="text-sm font-semibold tracking-tight text-slate-950">
          {t('cameraSource.noHostsHeading')}
        </h3>
        <p className="max-w-[65ch] text-sm leading-relaxed text-slate-700 break-words">
          {t('cameraSource.noHosts')}
        </p>
        {browserAlternativeHint}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={CAMERA_BUTTON_STYLES.secondary}
          disabled={hosts.isFetching || pending || applying.isPending}
          onClick={() => {
            reset();
            void refreshHosts();
          }}
        >
          {t(hosts.isFetching ? 'cameraSource.refreshing' : 'cameraSource.refresh')}
        </button>
        {switchToBrowserAction}
      </div>
    </div>
  ) : allHostsOffline ? (
    <div
      role="status"
      data-testid="camera-source-host-prerequisite"
      data-host-state={unavailableGate.state}
      className="min-w-0 space-y-3 rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/60 p-4 text-slate-800"
    >
      <div className="space-y-1">
        <p className="text-xs font-medium tracking-wide text-amber-800">
          {t('cameraSource.prerequisiteLabel')}
        </p>
        <h3 className="text-sm font-semibold tracking-tight text-slate-950">
          {t(unavailableGate.headingKey)}
        </h3>
        <p
          data-testid="camera-source-prerequisite-message"
          className="max-w-[65ch] text-sm leading-relaxed text-slate-700 break-words"
        >
          {t(unavailableGate.bodyKey)}
        </p>
        {browserAlternativeHint}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={CAMERA_BUTTON_STYLES.secondary}
          disabled={hosts.isFetching || pending || applying.isPending}
          onClick={() => {
            reset();
            void refreshHosts();
          }}
        >
          {t(hosts.isFetching ? 'cameraSource.refreshing' : 'cameraSource.refresh')}
        </button>
        {switchToBrowserAction}
      </div>
      <details
        data-testid="camera-source-unavailable-details"
        className="group min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700"
      >
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-0.5 font-medium text-slate-700 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
          <span>{t('cameraSource.technicalDetailsToggle')}</span>
          <span
            aria-hidden="true"
            className="text-xs text-slate-400 transition-transform duration-150 group-open:rotate-180"
          >
            ▾
          </span>
        </summary>
        <ul className="mt-2 space-y-1.5 border-t border-slate-200 pt-2">
          {unavailableHosts.map((entry) => (
            <li key={entry.id} className="min-w-0 break-words leading-relaxed">
              <span className="font-semibold text-slate-900">{entry.label}</span>{' '}
              <span className="font-mono text-[11px] text-slate-500">({entry.id})</span>
              {' — '}
              <span>
                {t(
                  entry.reason === 'CAMERA_UNBOUND'
                    ? 'cameraSource.reasonDetail.CAMERA_UNBOUND'
                    : entry.reason === 'AGENT_UNAVAILABLE'
                      ? 'cameraSource.reasonDetail.AGENT_UNAVAILABLE'
                      : 'cameraSource.reasonDetail.UNKNOWN',
                )}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  ) : null;

  const testActionControls = (
    <div className="flex flex-wrap gap-2 pt-0.5">
      <button
        type="button"
        className={`${
          hasLiveApplyCta || applying.isSuccess || showBoundPhysicalWatchBanner
            ? CAMERA_BUTTON_STYLES.secondary
            : CAMERA_BUTTON_STYLES.primary
        } min-h-11 sm:min-h-10`}
        disabled={!canTest}
        onClick={() => void test()}
      >
        {t(pending ? 'cameraSource.testing' : 'cameraSource.test')}
      </button>
      {pending && (
        <button
          type="button"
          className={`${CAMERA_BUTTON_STYLES.secondary} min-h-11 sm:min-h-10`}
          onClick={reset}
        >
          {t('cameraSource.cancel')}
        </button>
      )}
    </div>
  );

  const rtspFormSection = (
    <div className="max-w-3xl space-y-2.5 border-t border-slate-200/80 pt-3">
      <fieldset className="space-y-2.5" disabled={blocked}>
        <div className="space-y-1">
          <label htmlFor={`${id}-endpoint`} className={CAMERA_FIELD_STYLES.label}>
            {t('cameraSource.endpoint')}
          </label>
          <input
            id={`${id}-endpoint`}
            value={endpoint}
            autoComplete="off"
            aria-invalid={rtspInvalid}
            aria-describedby={
              rtspInvalid ? `${id}-rtsp-error ${id}-rtsp-reachability` : `${id}-rtsp-reachability`
            }
            placeholder={t('cameraSource.endpointExample')}
            className={CAMERA_FIELD_STYLES.input}
            onChange={(e) => change(() => setEndpoint(e.target.value))}
          />
          {rtspInvalid && (
            <p
              id={`${id}-rtsp-error`}
              role="alert"
              data-testid="camera-source-rtsp-error"
              className={CAMERA_FIELD_STYLES.error}
            >
              {t('cameraSource.rtspValidationError')}
            </p>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={`${id}-username`} className={CAMERA_FIELD_STYLES.label}>
              {t('cameraSource.username')}
            </label>
            <input
              id={`${id}-username`}
              value={username}
              autoComplete="off"
              className={CAMERA_FIELD_STYLES.input}
              onChange={(e) => change(() => setUsername(e.target.value))}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-password`} className={CAMERA_FIELD_STYLES.label}>
              {t('cameraSource.password')}
            </label>
            <input
              id={`${id}-password`}
              type="password"
              value={displayedPassword}
              autoComplete="new-password"
              className={CAMERA_FIELD_STYLES.input}
              onChange={(e) => change(() => setPassword(e.target.value))}
            />
          </div>
        </div>
        <p
          id={`${id}-rtsp-reachability`}
          data-testid="camera-source-rtsp-reachability"
          className="text-xs leading-relaxed text-slate-600"
        >
          {t('cameraSource.credentialHelp')}
        </p>
      </fieldset>
      {testActionControls}
    </div>
  );

  return (
    <section
      data-testid="camera-source-setup-panel"
      className={
        embedded
          ? 'min-w-0 scroll-mt-20 overflow-hidden border-t border-slate-100 bg-white'
          : 'min-w-0 scroll-mt-20 overflow-hidden rounded-xl border border-slate-200 bg-white'
      }
      aria-labelledby={`${id}-heading`}
    >
      <header
        className={
          embedded
            ? 'relative border-b border-slate-100 bg-slate-50/40 px-3.5 py-2'
            : 'border-b border-slate-200 px-4 py-3.5 sm:px-5'
        }
      >
        {!embedded && (
          <p className="text-sm font-semibold text-slate-700 tabular-nums">{camera.name}</p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2
              id={`${id}-heading`}
              tabIndex={-1}
              className={
                embedded
                  ? 'sr-only scroll-mt-20 focus:outline-none'
                  : 'mt-0.5 scroll-mt-20 text-lg font-bold tracking-tight text-slate-950 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900'
              }
            >
              {t('cameraSource.title')}
            </h2>
            <span
              data-testid="camera-source-connection-status"
              data-connection-status={connectionStatus.state}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${connectionStatus.pill}`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${connectionStatus.dot}`}
              />
              {t(connectionStatus.key)}
            </span>
            {isCameraInactive && (
              <span
                data-testid="camera-source-inactive-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700"
              >
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                {t(
                  hasUsableHost
                    ? 'cameraSource.inactiveBadge'
                    : 'cameraSource.inactiveBadgeBlocked',
                )}
              </span>
            )}
          </div>
          {embedded && (
            <details
              data-testid="camera-source-stages-disclosure"
              className="group min-w-0 text-xs text-slate-600"
            >
              <summary className="inline-flex min-h-7 cursor-pointer list-none items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
                <span>{t('cameraSetup.sourceStageSummaryDisclosure')}</span>
                <span
                  aria-hidden="true"
                  className="text-xs text-slate-400 transition-transform duration-150 group-open:rotate-180"
                >
                  ▾
                </span>
              </summary>
              <div className="mt-2">{stageSummaryList}</div>
            </details>
          )}
        </div>
        {!embedded && (
          <p className="mt-0.5 max-w-3xl text-sm leading-relaxed text-slate-600">
            {t('cameraSource.intro')}
          </p>
        )}
      </header>
      <div className={embedded ? 'space-y-2.5 px-3.5 py-2.5' : 'space-y-4 p-4 sm:p-5'}>
        {isCameraInactive && !embedded && (
          <p
            role="status"
            data-testid="camera-source-inactive-notice"
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs sm:text-sm leading-snug text-slate-700"
          >
            {t(
              hasUsableHost
                ? 'cameraSource.inactivePrepNotice'
                : 'cameraSource.inactiveBlockedNotice',
            )}
          </p>
        )}
        {!embedded && stageSummaryList}
        {connectedAfterApplyBanner}
        {boundWatchBanner}

        {!showSourcePicker ? (
          physicalHostPrerequisite
        ) : applying.isSuccess && !showChangeSource ? null : (
          <>
            <fieldset className="min-w-0 space-y-2" disabled={blocked}>
              <legend className="sr-only">{t('cameraSource.title')}</legend>
              <div data-testid="camera-source-group-live" className="space-y-1">
                <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                  {t('cameraSource.groupLive')}
                </p>
                <div className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-3">
                  {renderSourceOption('BROWSER', !browserUplinkSupported, browserOptionBadgeKey)}
                  {renderSourceOption('RTSP')}
                  {renderSourceOption('WEBCAM')}
                </div>
              </div>
            </fieldset>
            {effectiveKind === 'BROWSER' ? (
              browserUplinkSupported ? (
                <BrowserCameraUplinkPanel
                  cameraName={camera.name}
                  canWrite={canWrite}
                  cameraInactive={isCameraInactive}
                  disabled={blocked}
                  controller={browserUplink}
                  watchLiveHref={safeWatchLiveHref}
                  onOpenRegions={onOpenRegions}
                />
              ) : browserUplinkStatus.isPending ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="camera-source-browser-checking"
                  className="flex min-w-0 items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-slate-700"
                >
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-slate-400"
                  />
                  <p className="min-w-0 leading-relaxed">{t('cameraSource.loading')}</p>
                </div>
              ) : (
                <div
                  role={
                    browserUplinkUnavailableReason === 'STATUS_QUERY_ERROR' ? 'alert' : 'status'
                  }
                  data-testid="camera-source-browser-unavailable"
                  data-browser-unavailable-reason={browserUplinkUnavailableReason ?? 'UNKNOWN'}
                  className={
                    browserUplinkUnavailableReason === 'STATUS_QUERY_ERROR'
                      ? 'space-y-2 rounded-xl border border-rose-200 border-l-[3px] border-l-rose-600 bg-rose-50/80 px-3.5 py-2.5 text-sm text-rose-950'
                      : browserUplinkUnavailableReason === 'PHYSICAL_SOURCE_BOUND' ||
                          browserUplinkUnavailableReason === 'STATIC_PREVIEW_SOURCE'
                        ? 'space-y-2 rounded-xl border border-slate-300 border-l-[3px] border-l-slate-700 bg-slate-50/90 px-3.5 py-2.5 text-sm text-slate-900'
                        : 'space-y-1 rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-800'
                  }
                >
                  <p className="font-semibold text-slate-950">
                    {t(
                      browserUplinkUnavailableReason === 'PHYSICAL_SOURCE_BOUND'
                        ? 'cameraSource.browserPhysicalBoundHeading'
                        : browserUplinkUnavailableReason === 'STATIC_PREVIEW_SOURCE'
                          ? 'cameraSource.browserStaticPreviewHeading'
                          : browserUplinkUnavailableReason === 'STATUS_QUERY_ERROR'
                            ? 'cameraSource.browserStatusErrorHeading'
                            : browserUplinkUnavailableReason === 'ACCESS_DENIED'
                              ? 'cameraSource.browserAccessDeniedHeading'
                              : browserUplinkUnavailableReason === 'FEATURE_DISABLED'
                                ? 'cameraSource.browserFeatureDisabledHeading'
                                : 'cameraSource.browserUnavailableHeading',
                    )}
                  </p>
                  <p className="max-w-[70ch] text-xs sm:text-sm leading-relaxed text-slate-700">
                    {t(
                      browserUplinkUnavailableReason === 'PHYSICAL_SOURCE_BOUND'
                        ? 'cameraSource.browserPhysicalBoundBody'
                        : browserUplinkUnavailableReason === 'STATIC_PREVIEW_SOURCE'
                          ? 'cameraSource.browserStaticPreviewBody'
                          : browserUplinkUnavailableReason === 'STATUS_QUERY_ERROR'
                            ? 'cameraSource.browserStatusErrorBody'
                            : browserUplinkUnavailableReason === 'ACCESS_DENIED'
                              ? 'cameraSource.browserAccessDeniedBody'
                              : browserUplinkUnavailableReason === 'FEATURE_DISABLED'
                                ? 'cameraSource.browserFeatureDisabledBody'
                                : 'cameraSource.browserUnavailable',
                    )}
                  </p>
                  {browserUplinkUnavailableReason === 'PHYSICAL_SOURCE_BOUND' && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {!applying.isSuccess && renderWatchLiveLink('primary')}
                      <button
                        type="button"
                        data-testid="camera-source-view-physical-btn"
                        data-physical-target-kind={knownPhysicalTargetKind ?? 'NEUTRAL'}
                        className={CAMERA_BUTTON_STYLES.compactSecondary}
                        disabled={blocked}
                        onClick={() =>
                          change(() => {
                            if (knownPhysicalTargetKind) {
                              setUserSelectedKind(true);
                              setKind(knownPhysicalTargetKind);
                            } else {
                              setUserSelectedKind(false);
                              setKind('WEBCAM');
                            }
                            setPassword('');
                          })
                        }
                      >
                        {t(
                          knownPhysicalTargetKind === 'RTSP'
                            ? 'cameraSource.viewPhysicalSourceAction'
                            : knownPhysicalTargetKind === 'WEBCAM'
                              ? 'cameraSource.viewSiteWebcamSourceAction'
                              : 'cameraSource.managePhysicalSourceAction',
                        )}
                      </button>
                    </div>
                  )}
                  {browserUplinkUnavailableReason === 'STATUS_QUERY_ERROR' && (
                    <div className="pt-0.5">
                      <button
                        type="button"
                        data-testid="camera-source-browser-status-retry"
                        className={CAMERA_BUTTON_STYLES.compactSecondary}
                        disabled={browserUplinkStatus.isFetching}
                        onClick={() => {
                          void browserUplinkStatus.refetch();
                        }}
                      >
                        {t(
                          browserUplinkStatus.isFetching
                            ? 'cameraSource.refreshing'
                            : 'cameraSource.retryBrowserStatus',
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )
            ) : !hasUsableHost ? (
              <>
                {physicalHostPrerequisite}
                {effectiveKind === 'RTSP' && rtspFormSection}
              </>
            ) : (
              <>
                {needsHostSelection && (
                  <div
                    role="status"
                    data-testid="camera-source-host-choice-required"
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-800"
                  >
                    <p className="min-w-0 flex-1 leading-relaxed break-words">
                      {t('cameraSource.multipleHostsPrompt')}
                    </p>
                    <button
                      type="button"
                      className={CAMERA_BUTTON_STYLES.compactSecondary}
                      disabled={blocked}
                      onClick={openConnectionDetailsAndFocus}
                    >
                      {t('cameraSource.chooseConnectionAction')}
                    </button>
                  </div>
                )}
                {host && !host.available && !allHostsOffline && (
                  <p role="status" className="text-sm text-amber-900">
                    {t(selectedUnavailableKey)}
                  </p>
                )}
                {(routeHost ?? host)?.capabilities?.applySupported === false && (
                  <p
                    role="status"
                    data-testid="camera-source-test-only-note"
                    className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs leading-relaxed text-slate-700"
                  >
                    {t('cameraSource.testOnlyNote')}
                  </p>
                )}
                {(host?.available || (!hostId && hasAvailableHost && !needsHostSelection)) &&
                  !supported && (
                    <p role="status" className="text-sm text-amber-900">
                      {t('cameraSource.unsupported')}
                    </p>
                  )}
                {effectiveKind === 'RTSP'
                  ? rtspFormSection
                  : supported && (
                      <div className="max-w-3xl space-y-2.5 border-t border-slate-200/80 pt-3">
                        {effectiveKind === 'WEBCAM' && (
                          <div className="space-y-1.5">
                            <p
                              data-testid="camera-source-webcam-scope"
                              className="text-xs leading-relaxed text-slate-600"
                            >
                              {t('cameraSource.webcamScope')}
                            </p>
                            <label htmlFor={`${id}-device`} className={CAMERA_FIELD_STYLES.label}>
                              {t('cameraSource.device')}
                            </label>
                            <SmartNativeSelect
                              id={`${id}-device`}
                              className={CAMERA_FIELD_STYLES.input}
                              value={selectedSource?.value ?? ''}
                              disabled={blocked || sourceOptions.length === 0}
                              onChange={(e) =>
                                change(() =>
                                  setDevice(
                                    sourceOptions.find((item) => item.value === e.target.value)
                                      ?.key ?? '',
                                  ),
                                )
                              }
                            >
                              <option value="">{t('cameraSource.chooseDevice')}</option>
                              {sourceChoices}
                            </SmartNativeSelect>
                            {sourceOptions.length === 0 && (
                              <p
                                role="status"
                                data-testid="camera-source-empty-devices"
                                className="rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2 text-xs leading-relaxed text-slate-700"
                              >
                                {t('cameraSource.emptyWebcams')}
                              </p>
                            )}
                          </div>
                        )}
                        {testActionControls}
                      </div>
                    )}
                <details
                  ref={detailsRef}
                  data-testid="camera-source-connection-details"
                  className="group min-w-0 border-t border-slate-200/80 pt-2.5 text-sm text-slate-700"
                >
                  <summary className="inline-flex cursor-pointer list-none flex-wrap items-center gap-1.5 rounded-md py-0.5 text-xs font-medium text-slate-600 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
                    <span>{t('cameraSource.connectionDetailsToggle')}</span>
                    {needsHostSelection && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                        {t('cameraSource.connectionDetailsNeeded')}
                      </span>
                    )}
                    <span
                      aria-hidden="true"
                      className="text-xs text-slate-400 transition-transform duration-150 group-open:rotate-180"
                    >
                      ▾
                    </span>
                  </summary>
                  <div className="mt-2 space-y-2.5 rounded-lg border border-slate-200/90 bg-slate-50/50 px-3 py-2.5">
                    <p className="max-w-[65ch] text-xs leading-relaxed text-slate-600">
                      {t('cameraSource.hostHelp')}
                    </p>
                    {!hasMultipleHosts && host ? (
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <p
                            data-testid="camera-source-bound-host"
                            className="min-w-0 break-words text-xs text-slate-700"
                          >
                            <span className="font-medium text-slate-600">
                              {t('cameraSource.host')}:{' '}
                            </span>
                            <span className="font-semibold text-slate-950">{host.label}</span>
                          </p>
                          <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                            {t('cameraSource.technicalHostId', { id: host.id })}
                            {caps?.sourceRevision !== undefined
                              ? ` · ${t('cameraSource.technicalRevision', { revision: caps.sourceRevision })}`
                              : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          className={CAMERA_BUTTON_STYLES.compactSecondary}
                          disabled={hosts.isFetching || pending || applying.isPending}
                          onClick={() => {
                            reset();
                            void refreshHosts();
                          }}
                        >
                          {t(hosts.isFetching ? 'cameraSource.refreshing' : 'cameraSource.refresh')}
                        </button>
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-wrap items-end gap-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <label className={CAMERA_FIELD_STYLES.label} htmlFor={`${id}-host`}>
                            {t('cameraSource.host')}
                          </label>
                          <SmartNativeSelect
                            ref={hostSelectRef}
                            id={`${id}-host`}
                            className={CAMERA_FIELD_STYLES.input}
                            value={hostId}
                            disabled={blocked || hosts.isPending}
                            onChange={(e) =>
                              change(() => {
                                selectHostId(e.target.value);
                                setDevice('');
                                setPassword('');
                              })
                            }
                          >
                            <option value="">{t('cameraSource.chooseHost')}</option>
                            {hosts.data?.map((h) => (
                              <option key={h.id} value={h.id}>
                                {h.label}
                                {h.available
                                  ? ''
                                  : ` — ${t(
                                      h.reason === 'CAMERA_UNBOUND'
                                        ? 'cameraSource.reasonShort.CAMERA_UNBOUND'
                                        : h.reason === 'AGENT_UNAVAILABLE'
                                          ? 'cameraSource.reasonShort.AGENT_UNAVAILABLE'
                                          : 'cameraSource.offline',
                                    )}`}
                              </option>
                            ))}
                          </SmartNativeSelect>
                        </div>
                        <button
                          type="button"
                          className={CAMERA_BUTTON_STYLES.secondary}
                          disabled={hosts.isFetching || pending || applying.isPending}
                          onClick={() => {
                            reset();
                            void refreshHosts();
                          }}
                        >
                          {t(hosts.isFetching ? 'cameraSource.refreshing' : 'cameraSource.refresh')}
                        </button>
                      </div>
                    )}
                  </div>
                </details>
              </>
            )}
          </>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50/80 p-3 text-sm text-rose-900"
          >
            {t(error)}
          </p>
        )}
        {isBrowserMode &&
          !isCameraInactive &&
          !externalController &&
          canWrite &&
          camera.configurationVersion !== undefined &&
          (isBrowserStreamActive ||
            isBrowserStopping ||
            (effectiveKind === 'BROWSER' && browserUplinkSupported)) && (
            <aside
              id="camera-source-resume-section"
              data-testid="camera-source-browser-config-card"
              className="space-y-3 rounded-xl border border-slate-200 border-l-[3px] border-l-teal-700 bg-slate-50/50 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-950">
                  {t('cameraSource.savedConfiguration')}
                </h3>
                <span className="font-mono text-xs font-semibold tabular-nums text-slate-600">
                  {t('cameraSource.stage3Value', { version: camera.configurationVersion })}
                </span>
              </div>
              {isBrowserStopping ? (
                <p
                  role="status"
                  data-testid="camera-browser-stopping-status"
                  className="text-sm leading-relaxed text-slate-700"
                >
                  {t('cameraSource.browserStoppingNote')}
                </p>
              ) : isBrowserStreamActive ? (
                <>
                  <p className="text-sm leading-relaxed text-slate-700">
                    {t('cameraSource.browserAutoApplyNote')}
                  </p>
                  <button
                    type="button"
                    data-testid="camera-source-browser-ack-btn"
                    className={CAMERA_BUTTON_STYLES.secondary}
                    disabled={blocked || pending || revoked}
                    onClick={checkBrowserAck}
                  >
                    {t('cameraSource.browserCheckStatus')}
                  </button>
                  {checkingBrowserAck && (
                    <p
                      role="status"
                      data-testid="camera-browser-ack-status"
                      className="text-sm font-medium text-teal-900"
                    >
                      {t('cameraSource.browserAckCheckingNote')}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-sm leading-relaxed text-slate-700">
                  {t('cameraSource.browserStartToApplyNote')}
                </p>
              )}
            </aside>
          )}
        {!isBrowserMode &&
          (hasUsableHost ||
            resuming.isPending ||
            resuming.isSuccess ||
            resuming.isError ||
            Boolean(resumeKnownConflict)) &&
          !isCameraInactive &&
          !externalController &&
          resumeHost?.available &&
          resumeCaps?.configurationResumeSupported === true &&
          client.resume &&
          camera.configurationVersion !== undefined && (
            <aside
              id="camera-source-resume-section"
              data-testid="camera-source-resume-card"
              className="space-y-3 rounded-xl border border-slate-200 border-l-[3px] border-l-teal-700 bg-slate-50/50 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-950">
                  {t('cameraSource.savedConfiguration')}
                </h3>
                <span className="font-mono text-xs font-semibold tabular-nums text-slate-600">
                  {t('cameraSource.stage3Value', { version: camera.configurationVersion })}
                </span>
              </div>
              <p className="text-sm leading-relaxed text-slate-700">
                {t('cameraSource.resumeHelp')}
              </p>
              <button
                type="button"
                className={CAMERA_BUTTON_STYLES.secondary}
                disabled={
                  blocked || pending || refreshingCaps || hosts.isError || resuming.isSuccess
                }
                onClick={handleResumeClick}
              >
                {t(
                  getCameraResumeButtonCopyKey({
                    isPending: resuming.isPending,
                    knownConflict: resumeKnownConflict,
                    isError: resuming.isError,
                  }),
                )}
              </button>
              {resuming.isSuccess && (
                <p role="status" className="text-sm font-medium text-teal-900">
                  {t('cameraSource.resumeStarted')}
                </p>
              )}
              {resumeKnownConflict && (
                <p
                  role="alert"
                  data-testid="camera-resume-known-conflict"
                  data-conflict-kind={resumeKnownConflict}
                  className="text-sm font-medium text-amber-950"
                >
                  {t(getCameraResumeKnownConflictCopyKey(resumeKnownConflict))}
                </p>
              )}
              {!resumeKnownConflict && resuming.isError && (
                <p role="alert" className="text-sm font-medium text-rose-900">
                  {t('cameraSource.resumeError')}
                </p>
              )}
            </aside>
          )}
        {applying.isError && (
          <p
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50/80 p-3 text-sm text-rose-900"
          >
            {t(
              applyFailureKind === 'conflict'
                ? 'cameraSource.applyConflictError'
                : 'cameraSource.applyError',
            )}
          </p>
        )}
        {activeResult && !applying.isSuccess && (
          <figure className="max-w-3xl space-y-3 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <figcaption className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-950">
                {t('cameraSource.tested')}
              </span>
              <span className="flex flex-wrap items-center gap-3">
                {!isExpired && (
                  <span className="text-xs font-medium tabular-nums text-slate-600">
                    {t('cameraSource.liveExpiresIn', { seconds: remainingSeconds })}
                  </span>
                )}
                <span
                  className={`inline-flex items-center gap-1.5 text-sm font-semibold ${
                    isExpired
                      ? 'text-rose-800'
                      : activeResult.sourceKind === 'REPLAY'
                        ? 'text-amber-900'
                        : 'text-emerald-800'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-full ${
                      isExpired
                        ? 'bg-rose-600'
                        : activeResult.sourceKind === 'REPLAY'
                          ? 'bg-amber-600'
                          : 'bg-emerald-600'
                    }`}
                  />
                  {t(
                    activeResult.sourceKind === 'REPLAY'
                      ? 'cameraSource.replay'
                      : 'cameraSource.live',
                  )}
                </span>
              </span>
            </figcaption>
            <img
              src={activeResult.frame.imageDataUrl}
              alt={t('cameraSource.preview', { camera: camera.name })}
              width={activeResult.frame.width}
              height={activeResult.frame.height}
              className="max-h-96 w-full rounded-lg bg-slate-950 object-contain"
            />
            <p className="text-sm leading-relaxed text-slate-700">
              {t(isExpired ? 'cameraSource.expired' : 'cameraSource.notApplied')}
            </p>
            {activeResult.sourceKind === 'REPLAY' && (
              <p className="rounded-lg border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/70 px-3 py-2 text-xs text-slate-700">
                {t('cameraSource.replayNoLiveApply')}
              </p>
            )}
            {isCameraInactive && activeResult.sourceKind === 'LIVE' && !isExpired && (
              <p
                role="status"
                data-testid="camera-source-inactive-enable-required"
                className="rounded-lg border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/70 px-3 py-2 text-xs text-slate-700"
              >
                {t('cameraSource.inactiveEnableToActivate')}
              </p>
            )}
            {!isCameraInactive &&
              !hosts.isError &&
              canApplyTestedSource &&
              canWrite &&
              activeResult.sourceKind === 'LIVE' &&
              !applying.isSuccess && (
                <div className="space-y-2.5">
                  <p
                    data-testid="camera-source-shared-notice"
                    className="text-xs leading-relaxed text-slate-600"
                  >
                    {t('cameraSource.sharedPersistenceNote')}
                  </p>
                  {showRetryApplyAction ? (
                    <button
                      type="button"
                      data-testid="camera-source-apply-retry-btn"
                      className={CAMERA_BUTTON_STYLES.primary}
                      disabled={
                        blocked ||
                        hosts.isError ||
                        isExpired ||
                        !canApplyTestedSource ||
                        !testedTargetUnchanged
                      }
                      onClick={() => triggerApply(true)}
                    >
                      {t(applying.isPending ? 'cameraSource.applying' : 'cameraSource.retryApply')}
                    </button>
                  ) : confirmApply ? (
                    <div
                      role="region"
                      aria-label={t('cameraSource.apply')}
                      data-testid="camera-source-apply-confirm"
                      className="space-y-2.5 rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/80 p-3 text-sm text-slate-800"
                    >
                      <p className="leading-relaxed">
                        {t('cameraSource.confirmApplyPrompt', { camera: camera.name })}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={CAMERA_BUTTON_STYLES.primary}
                          disabled={
                            blocked ||
                            hosts.isError ||
                            applying.isError ||
                            isExpired ||
                            !testedTargetUnchanged
                          }
                          onClick={() => triggerApply(false)}
                        >
                          {t(
                            applying.isPending
                              ? 'cameraSource.applying'
                              : 'cameraSource.confirmApplyBtn',
                          )}
                        </button>
                        <button
                          type="button"
                          className={CAMERA_BUTTON_STYLES.secondary}
                          disabled={applying.isPending}
                          onClick={() => setConfirmApply(false)}
                        >
                          {t('cameraSource.cancelApplyConfirm')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={CAMERA_BUTTON_STYLES.primary}
                      disabled={
                        blocked ||
                        hosts.isError ||
                        applying.isError ||
                        isExpired ||
                        !testedTargetUnchanged
                      }
                      onClick={() => setConfirmApply(true)}
                    >
                      {t(applying.isPending ? 'cameraSource.applying' : 'cameraSource.apply')}
                    </button>
                  )}
                </div>
              )}
          </figure>
        )}
        {hasUsableHost && !embedded && (
          <p className="border-t border-slate-200 pt-3 text-sm leading-relaxed text-slate-600">
            {t('cameraSource.next')}
          </p>
        )}
      </div>
    </section>
  );
}
