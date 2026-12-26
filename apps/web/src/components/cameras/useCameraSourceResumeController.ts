import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BrowserCameraUplinkError,
  cameraSourceClient,
  SourceSetupError,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
  type CameraSourceKind,
  type SourceHost,
} from '@smartsite/api-client';
import type { SourceConfigurationResumeCommand } from '@smartsite/contracts';
import {
  classifyCameraResumeError,
  type CameraResumeKnownConflictKind,
} from './camera-resume-conflict';
import type { BrowserCameraUplinkPhase } from './useBrowserCameraUplink';
import { BrowserCaptureContext } from './useSessionBrowserCameraUplink';

export interface CameraBrowserModeSnapshot {
  selectedSourceKind: CameraSourceKind | 'BROWSER';
  browserPhase: BrowserCameraUplinkPhase;
  browserUplinkSupported: boolean;
  browserUplinkServerActive: boolean;
}

export interface CameraSourceResumeControllerOptions {
  apiUrl: string;
  token: string;
  siteId: string;
  camera: { id: string; name: string; configurationVersion?: number } | null;
  setupKey: readonly unknown[];
  canWrite: boolean;
  enabled: boolean;
  onUnauthorized: () => void;
  client?: CameraSourceClient;
  browserUplinkClient?: BrowserCameraUplinkClient;
}

export interface CameraSourceResumeController {
  hosts: ReturnType<typeof useQuery<SourceHost[]>>;
  hostAccessDenied: boolean;
  browserUplinkAccessDenied: boolean;
  availableHosts: SourceHost[];
  resumableHosts: SourceHost[];
  hostId: string;
  host: SourceHost | undefined;
  caps: SourceHost['capabilities'] | undefined;
  resumeHostId: string;
  resumeHost: SourceHost | undefined;
  resumeCaps: SourceHost['capabilities'] | undefined;
  selectHostId: (nextHostId: string) => void;
  resuming: ReturnType<typeof useMutation<unknown, unknown, void>>;
  revoked: boolean;
  markRevoked: () => void;
  sourceBusy: boolean;
  setSourceBusy: (busy: boolean) => void;
  refreshingCaps: boolean;
  refreshHosts: () => Promise<void>;
  onSourceApplied: () => void;
  resumeKnownConflict: CameraResumeKnownConflictKind | null;
  selectedSourceKind: CameraSourceKind | 'BROWSER' | null;
  browserUplinkSupported: boolean;
  isBrowserMode: boolean;
  isBrowserStreamActive: boolean;
  isBrowserStopping: boolean;
  checkingBrowserAck: boolean;
  syncBrowserState: (snapshot: CameraBrowserModeSnapshot) => void;
  checkBrowserAck: () => void;
  canResume: boolean;
  triggerResume: () => boolean;
}

export function useCameraSourceResumeController({
  apiUrl,
  token,
  siteId,
  camera,
  setupKey,
  canWrite,
  enabled,
  onUnauthorized,
  client = cameraSourceClient,
  browserUplinkClient,
}: CameraSourceResumeControllerOptions): CameraSourceResumeController {
  const cache = useQueryClient();
  const sharedBrowserCapture = useContext(BrowserCaptureContext);
  const cameraId = camera?.id ?? '';
  const configVersion = camera?.configurationVersion;
  const scopeKey = JSON.stringify([setupKey, siteId, cameraId]);

  const [hostState, setHostState] = useState<{ scope: string; id: string | null }>({
    scope: scopeKey,
    id: null,
  });
  const [revokedScope, setRevokedScope] = useState<string | null>(null);
  const [sourceBusyState, setSourceBusyState] = useState<{ scope: string; busy: boolean }>({
    scope: scopeKey,
    busy: false,
  });
  const [capsRefreshState, setCapsRefreshState] = useState<{
    scope: string;
    status: 'idle' | 'refreshing' | 'failed';
  }>({ scope: scopeKey, status: 'idle' });
  const [knownConflictState, setKnownConflictState] = useState<{
    scope: string;
    hostId: string;
    kind: CameraResumeKnownConflictKind;
  } | null>(null);
  const [browserState, setBrowserState] = useState<{
    scope: string;
    selectedSourceKind: CameraSourceKind | 'BROWSER' | null;
    browserPhase: BrowserCameraUplinkPhase | null;
    browserUplinkSupported: boolean;
    browserUplinkServerActive: boolean;
  }>({
    scope: scopeKey,
    selectedSourceKind: null,
    browserPhase: null,
    browserUplinkSupported: false,
    browserUplinkServerActive: false,
  });
  const [browserAckState, setBrowserAckState] = useState<{
    scope: string;
    version: number | undefined;
    active: boolean;
    seq: number;
  }>({
    scope: scopeKey,
    version: configVersion,
    active: false,
    seq: 0,
  });

  const revoked = revokedScope === scopeKey;
  const sourceBusy = sourceBusyState.scope === scopeKey ? sourceBusyState.busy : false;

  const sourceBusyRef = useRef(false);
  const refreshingCapsRef = useRef(false);
  const isBrowserModeRef = useRef(false);
  const capsRefreshSeqRef = useRef(0);
  const activeScopeRef = useRef(scopeKey);
  const resumeAbortRef = useRef<AbortController | null>(null);
  const resumeCommand = useRef<SourceConfigurationResumeCommand | undefined>(undefined);
  const resumeScope = useRef<{ scope: string; hostId: string; version: number | undefined }>({
    scope: scopeKey,
    hostId: '',
    version: configVersion,
  });
  const authFailureScopeRef = useRef<string | null>(null);
  const prevBrowserPhaseRef = useRef<{
    scope: string;
    phase: BrowserCameraUplinkPhase | null;
  }>({ scope: scopeKey, phase: null });

  const hosts = useQuery({
    queryKey: [...setupKey, 'camera-source-hosts', siteId, cameraId],
    retry: false,
    enabled: Boolean(enabled && siteId && cameraId && !revoked),
    queryFn: ({ signal }) => client.hosts(apiUrl, token, siteId, cameraId, signal),
  });

  // A focus/reconnect refetch can recover the same scoped host query without
  // going through refreshHosts. Keep the lock only while the failure persists.
  const refreshingCaps =
    capsRefreshState.scope === scopeKey &&
    (capsRefreshState.status === 'refreshing' ||
      (capsRefreshState.status === 'failed' && !hosts.isSuccess));

  const hostAccessDenied =
    hosts.error instanceof SourceSetupError && [401, 403].includes(hosts.error.status);

  const hasBrowserUplinkQuery = Boolean(
    enabled && browserUplinkClient && siteId && cameraId && !revoked && !hostAccessDenied,
  );

  const browserUplinkStatus = useQuery({
    queryKey: hasBrowserUplinkQuery
      ? [...setupKey, 'camera-browser-uplink-status', siteId, cameraId]
      : ['__disabled__', 'camera-browser-uplink-status', scopeKey],
    retry: false,
    enabled: hasBrowserUplinkQuery,
    queryFn: hasBrowserUplinkQuery
      ? ({ signal }) => browserUplinkClient!.status(apiUrl, token, siteId, cameraId, signal)
      : skipToken,
  });

  const browserUplinkAccessDenied =
    Boolean(browserUplinkClient) &&
    browserUplinkStatus.error instanceof BrowserCameraUplinkError &&
    [401, 403].includes(browserUplinkStatus.error.status);

  const isAccessRevoked = revoked || hostAccessDenied || browserUplinkAccessDenied;

  const scopedQueryBrowserUplink =
    !isAccessRevoked &&
    !browserUplinkStatus.isError &&
    browserUplinkStatus.data &&
    browserUplinkStatus.data.siteId.toLowerCase() === siteId.toLowerCase() &&
    browserUplinkStatus.data.cameraId.toLowerCase() === cameraId.toLowerCase()
      ? browserUplinkStatus.data
      : null;

  const matchesSharedBrowserCapture = Boolean(
    sharedBrowserCapture?.target &&
    cameraId &&
    sharedBrowserCapture.target.apiUrl === apiUrl &&
    sharedBrowserCapture.target.siteId === siteId &&
    sharedBrowserCapture.target.cameraId === cameraId,
  );
  const sharedBrowserPhase: BrowserCameraUplinkPhase | null = matchesSharedBrowserCapture
    ? sharedBrowserCapture!.controller.phase
    : null;
  const providerOwnsStatusPoll = Boolean(
    matchesSharedBrowserCapture && sharedBrowserCapture?.statusPollingActive,
  );

  const scopedBrowser = browserState.scope === scopeKey ? browserState : null;
  const selectedSourceKind = isAccessRevoked ? null : (scopedBrowser?.selectedSourceKind ?? null);
  const effectiveBrowserPhase = isAccessRevoked
    ? null
    : (sharedBrowserPhase ?? scopedBrowser?.browserPhase ?? null);
  const browserUplinkSupported =
    !isAccessRevoked &&
    Boolean(scopedQueryBrowserUplink?.supported ?? scopedBrowser?.browserUplinkSupported);
  const serverBrowserActive =
    !isAccessRevoked &&
    Boolean(
      scopedQueryBrowserUplink
        ? scopedQueryBrowserUplink.state === 'ACTIVE'
        : scopedBrowser?.browserUplinkServerActive,
    );
  const isBrowserStopping = !isAccessRevoked && effectiveBrowserPhase === 'stopping';
  const isLocalBrowserActive =
    !isAccessRevoked &&
    (effectiveBrowserPhase === 'starting' || effectiveBrowserPhase === 'uploading');
  const isBrowserStreamActive = !isBrowserStopping && (isLocalBrowserActive || serverBrowserActive);
  const isBrowserMode =
    !isAccessRevoked &&
    (selectedSourceKind === 'BROWSER' || isBrowserStreamActive || isBrowserStopping);
  const checkingBrowserAck = Boolean(
    !isAccessRevoked &&
    isBrowserMode &&
    browserAckState.active &&
    browserAckState.scope === scopeKey &&
    browserAckState.version === configVersion,
  );
  const selectedHostId = !isAccessRevoked && hostState.scope === scopeKey ? hostState.id : null;

  const availableHosts = isAccessRevoked ? [] : (hosts.data?.filter((h) => h.available) ?? []);
  const resumableHosts = availableHosts.filter(
    (h) => h.capabilities?.configurationResumeSupported === true,
  );
  const isSelectedHostValid =
    selectedHostId !== null &&
    (selectedHostId === '' || Boolean(hosts.data?.some((h) => h.id === selectedHostId)));
  const hostId = isAccessRevoked
    ? ''
    : isSelectedHostValid
      ? selectedHostId
      : availableHosts.length === 1
        ? availableHosts[0]!.id
        : '';
  const host = isAccessRevoked ? undefined : hosts.data?.find((h) => h.id === hostId);
  const caps = host?.capabilities;
  const resumeHost = isAccessRevoked
    ? undefined
    : hostId
      ? host
      : resumableHosts.length === 1
        ? resumableHosts[0]
        : undefined;
  const resumeHostId = resumeHost?.id ?? '';
  const resumeCaps = resumeHost?.capabilities;
  const resumeKnownConflict =
    !isAccessRevoked &&
    !isBrowserMode &&
    knownConflictState?.scope === scopeKey &&
    knownConflictState.hostId === resumeHostId
      ? knownConflictState.kind
      : null;

  const { refetch: refetchHosts } = hosts;

  const refreshHosts = useCallback(async () => {
    const seq = ++capsRefreshSeqRef.current;
    refreshingCapsRef.current = true;
    setCapsRefreshState({ scope: scopeKey, status: 'refreshing' });
    try {
      const next = await refetchHosts({ cancelRefetch: true });
      if (capsRefreshSeqRef.current !== seq || activeScopeRef.current !== scopeKey) return;
      if (next.isError) {
        refreshingCapsRef.current = true;
        setCapsRefreshState({ scope: scopeKey, status: 'failed' });
        return;
      }
      refreshingCapsRef.current = false;
      setCapsRefreshState({ scope: scopeKey, status: 'idle' });
    } catch {
      if (capsRefreshSeqRef.current !== seq || activeScopeRef.current !== scopeKey) return;
      refreshingCapsRef.current = true;
      setCapsRefreshState({ scope: scopeKey, status: 'failed' });
    }
  }, [scopeKey, refetchHosts]);

  const resuming = useMutation({
    mutationFn: async () => {
      if (
        !enabled ||
        !client.resume ||
        !cameraId ||
        resumeCaps?.configurationResumeSupported !== true ||
        configVersion === undefined ||
        !canWrite ||
        isAccessRevoked ||
        !resumeHostId ||
        hosts.isError ||
        sourceBusyRef.current ||
        refreshingCapsRef.current ||
        isBrowserMode ||
        isBrowserModeRef.current
      ) {
        throw new SourceSetupError(409);
      }
      const command = resumeCommand.current ?? {
        commandId: crypto.randomUUID(),
        expectedRevision: resumeCaps.sourceRevision ?? 0,
        expectedConfigurationVersion: configVersion,
      };
      resumeCommand.current = command;
      const controller = new AbortController();
      resumeAbortRef.current = controller;
      return client.resume(
        apiUrl,
        token,
        siteId,
        cameraId,
        resumeHostId,
        command,
        controller.signal,
      );
    },
    retry: false,
    onMutate: () => {
      setKnownConflictState(null);
    },
    onSuccess: () => {
      if (activeScopeRef.current !== scopeKey) return;
      setKnownConflictState(null);
      void hosts.refetch();
    },
    onError: (e) => {
      if (activeScopeRef.current !== scopeKey) return;
      if (e instanceof SourceSetupError && [401, 403].includes(e.status)) {
        resumeAbortRef.current?.abort();
        resumeCommand.current = undefined;
        setKnownConflictState(null);
        setHostState({ scope: scopeKey, id: null });
        setRevokedScope(scopeKey);
        onUnauthorized();
        return;
      }
      const classified = classifyCameraResumeError(e);
      if (classified.isKnownTerminal) {
        resumeCommand.current = undefined;
        setKnownConflictState({ scope: scopeKey, hostId: resumeHostId, kind: classified.kind });
        void refreshHosts();
        void cache.invalidateQueries({
          predicate: (q) =>
            (q.queryKey.includes(siteId) || q.queryKey.includes(cameraId)) &&
            !q.queryKey.includes('camera-source-hosts') &&
            !q.queryKey.includes('camera-browser-uplink-status-progress'),
        });
        return;
      }
      setKnownConflictState(null);
    },
  });

  const { isPending: resumePending, reset: resetResume } = resuming;

  useEffect(() => {
    if (
      (hostAccessDenied || browserUplinkAccessDenied) &&
      authFailureScopeRef.current !== scopeKey
    ) {
      authFailureScopeRef.current = scopeKey;
      resumeAbortRef.current?.abort();
      resumeCommand.current = undefined;
      setKnownConflictState(null);
      resetResume();
      onUnauthorized();
    }
  }, [browserUplinkAccessDenied, hostAccessDenied, onUnauthorized, resetResume, scopeKey]);

  useEffect(() => {
    activeScopeRef.current = scopeKey;
    sourceBusyRef.current = sourceBusy;
    refreshingCapsRef.current = refreshingCaps;
    isBrowserModeRef.current = isBrowserMode;
  }, [scopeKey, sourceBusy, refreshingCaps, isBrowserMode]);

  useEffect(() => {
    const prev =
      prevBrowserPhaseRef.current.scope === scopeKey ? prevBrowserPhaseRef.current.phase : null;
    prevBrowserPhaseRef.current = { scope: scopeKey, phase: effectiveBrowserPhase };
    if (!siteId || !cameraId || !serverBrowserActive) return;
    const becameStopped =
      (effectiveBrowserPhase === 'stopped' || effectiveBrowserPhase === 'idle') &&
      (prev === 'uploading' || prev === 'stopping' || prev === 'starting');
    if (becameStopped) {
      void cache.invalidateQueries({
        queryKey: [...setupKey, 'camera-browser-uplink-status', siteId, cameraId],
      });
    }
  }, [cache, cameraId, effectiveBrowserPhase, scopeKey, serverBrowserActive, setupKey, siteId]);

  useEffect(() => {
    if (!isBrowserMode || resumePending) return;
    resumeCommand.current = undefined;
    resetResume();
  }, [isBrowserMode, resumePending, resetResume]);

  useEffect(() => {
    return () => {
      resumeAbortRef.current?.abort();
    };
  }, [scopeKey]);

  useEffect(() => {
    if (resumePending && resumeScope.current.scope === scopeKey) return;
    if (
      resumeScope.current.scope !== scopeKey ||
      resumeScope.current.hostId !== resumeHostId ||
      resumeScope.current.version !== configVersion
    ) {
      if (resumeScope.current.scope !== scopeKey) {
        resumeAbortRef.current?.abort();
      }
      if (resumeScope.current.scope !== scopeKey || resumeScope.current.hostId !== resumeHostId) {
        setKnownConflictState(null);
      }
      resetResume();
      resumeCommand.current = undefined;
      resumeScope.current = { scope: scopeKey, hostId: resumeHostId, version: configVersion };
    }
  }, [scopeKey, resumeHostId, configVersion, resumePending, resetResume]);

  useEffect(() => {
    if (!resuming.isSuccess || !siteId || !cameraId) return;
    // Only application receipts: refetching a reference image could retire the view.
    const refresh = () =>
      void cache.invalidateQueries(
        {
          predicate: (q) =>
            q.queryKey.includes('application-status') &&
            q.queryKey.includes(siteId) &&
            q.queryKey.includes(cameraId),
        },
        { cancelRefetch: false },
      );
    refresh();
    const timer = setInterval(refresh, 2000);
    const deadline = setTimeout(() => clearInterval(timer), 30000);
    return () => {
      clearInterval(timer);
      clearTimeout(deadline);
    };
  }, [resuming.isSuccess, cache, siteId, cameraId]);

  const browserAckSeq = checkingBrowserAck ? browserAckState.seq : 0;

  useEffect(() => {
    if (!checkingBrowserAck || browserAckSeq === 0 || !siteId || !cameraId) return;
    // Only application receipts (and browser uplink status only when Provider is not already polling):
    // refetching a reference image could retire the view, and cancelRefetch:false avoids aborting slow 3-8s requests.
    const refresh = () => {
      void cache.invalidateQueries(
        {
          predicate: (q) =>
            q.queryKey.includes('application-status') &&
            q.queryKey.includes(siteId) &&
            q.queryKey.includes(cameraId),
        },
        { cancelRefetch: false },
      );
      if (!providerOwnsStatusPoll) {
        void cache.invalidateQueries(
          {
            predicate: (q) =>
              q.queryKey.includes('camera-browser-uplink-status') &&
              !q.queryKey.includes('camera-browser-uplink-status-progress') &&
              q.queryKey.includes(siteId) &&
              q.queryKey.includes(cameraId),
          },
          { cancelRefetch: false },
        );
      }
    };
    const hasFreshLoadedReceipt = () => {
      const queries = cache.getQueriesData<{
        status?: { applicationState?: string; desiredRevision?: number };
      }>({
        predicate: (q) =>
          q.queryKey.includes('application-status') &&
          q.queryKey.includes(siteId) &&
          q.queryKey.includes(cameraId),
      });
      return queries.some(
        ([, data]) =>
          data?.status?.applicationState === 'LOADED' &&
          (configVersion === undefined || data.status.desiredRevision === configVersion),
      );
    };
    refresh();
    const timer = setInterval(() => {
      if (hasFreshLoadedReceipt()) {
        clearInterval(timer);
        setBrowserAckState((prev) =>
          prev.active && prev.seq === browserAckSeq ? { ...prev, active: false } : prev,
        );
        return;
      }
      refresh();
    }, 2000);
    const deadline = setTimeout(() => {
      clearInterval(timer);
      setBrowserAckState((prev) =>
        prev.active && prev.seq === browserAckSeq ? { ...prev, active: false } : prev,
      );
    }, 30000);
    return () => {
      clearInterval(timer);
      clearTimeout(deadline);
    };
  }, [
    browserAckSeq,
    cache,
    cameraId,
    checkingBrowserAck,
    configVersion,
    providerOwnsStatusPoll,
    siteId,
  ]);

  const selectHostId = useCallback(
    (nextHostId: string) => {
      setKnownConflictState(null);
      setHostState({ scope: scopeKey, id: nextHostId });
    },
    [scopeKey],
  );

  const markRevoked = useCallback(() => {
    resumeAbortRef.current?.abort();
    resumeCommand.current = undefined;
    setKnownConflictState(null);
    resetResume();
    setHostState({ scope: scopeKey, id: null });
    setRevokedScope(scopeKey);
  }, [resetResume, scopeKey]);

  const setSourceBusy = useCallback(
    (busy: boolean) => {
      sourceBusyRef.current = busy;
      setSourceBusyState({ scope: scopeKey, busy });
    },
    [scopeKey],
  );

  const onSourceApplied = useCallback(() => {
    resumeAbortRef.current?.abort();
    resumeCommand.current = undefined;
    setKnownConflictState(null);
    resetResume();
    resumeScope.current = { scope: scopeKey, hostId: resumeHostId, version: configVersion };
    void refreshHosts();
  }, [scopeKey, resumeHostId, configVersion, resetResume, refreshHosts]);

  const syncBrowserState = useCallback(
    (snapshot: CameraBrowserModeSnapshot) => {
      const nextIsBrowserMode =
        snapshot.selectedSourceKind === 'BROWSER' ||
        snapshot.browserPhase === 'starting' ||
        snapshot.browserPhase === 'uploading' ||
        snapshot.browserPhase === 'stopping' ||
        snapshot.browserUplinkServerActive;
      isBrowserModeRef.current = nextIsBrowserMode;
      if (nextIsBrowserMode) {
        setKnownConflictState(null);
      }
      setBrowserState((prev) => {
        if (
          prev.scope === scopeKey &&
          prev.selectedSourceKind === snapshot.selectedSourceKind &&
          prev.browserPhase === snapshot.browserPhase &&
          prev.browserUplinkSupported === snapshot.browserUplinkSupported &&
          prev.browserUplinkServerActive === snapshot.browserUplinkServerActive
        ) {
          return prev;
        }
        return {
          scope: scopeKey,
          selectedSourceKind: snapshot.selectedSourceKind,
          browserPhase: snapshot.browserPhase,
          browserUplinkSupported: snapshot.browserUplinkSupported,
          browserUplinkServerActive: snapshot.browserUplinkServerActive,
        };
      });
    },
    [scopeKey],
  );

  const checkBrowserAck = useCallback(() => {
    if (!enabled || isAccessRevoked || !siteId || !cameraId) return;
    setBrowserAckState((prev) => ({
      scope: scopeKey,
      version: configVersion,
      active: true,
      seq: prev.seq + 1,
    }));
  }, [cameraId, configVersion, enabled, isAccessRevoked, scopeKey, siteId]);

  const canResume = Boolean(
    enabled &&
    canWrite &&
    !isAccessRevoked &&
    !isBrowserMode &&
    !hosts.isError &&
    !sourceBusy &&
    !refreshingCaps &&
    !resuming.isPending &&
    !resuming.isSuccess &&
    client.resume &&
    resumeHost?.available &&
    resumeCaps?.configurationResumeSupported === true &&
    configVersion !== undefined,
  );

  const triggerResume = useCallback(() => {
    if (
      isBrowserMode ||
      isBrowserModeRef.current ||
      sourceBusyRef.current ||
      refreshingCapsRef.current ||
      hosts.isError ||
      resuming.isPending ||
      resuming.isSuccess
    ) {
      return false;
    }
    resuming.mutate();
    return true;
  }, [hosts.isError, isBrowserMode, resuming]);

  return {
    hosts,
    hostAccessDenied,
    browserUplinkAccessDenied,
    availableHosts,
    resumableHosts,
    hostId,
    host,
    caps,
    resumeHostId,
    resumeHost,
    resumeCaps,
    selectHostId,
    resuming,
    revoked,
    markRevoked,
    sourceBusy,
    setSourceBusy,
    refreshingCaps,
    refreshHosts,
    onSourceApplied,
    resumeKnownConflict,
    selectedSourceKind,
    browserUplinkSupported,
    isBrowserMode,
    isBrowserStreamActive,
    isBrowserStopping,
    checkingBrowserAck,
    syncBrowserState,
    checkBrowserAck,
    canResume,
    triggerResume,
  };
}
