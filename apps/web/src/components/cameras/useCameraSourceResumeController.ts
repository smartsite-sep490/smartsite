import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  cameraSourceClient,
  SourceSetupError,
  type CameraSourceClient,
  type SourceHost,
} from '@smartsite/api-client';
import type { SourceConfigurationResumeCommand } from '@smartsite/contracts';
import {
  classifyCameraResumeError,
  type CameraResumeKnownConflictKind,
} from './camera-resume-conflict';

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
}

export interface CameraSourceResumeController {
  hosts: ReturnType<typeof useQuery<SourceHost[]>>;
  hostAccessDenied: boolean;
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
  canResume: boolean;
  triggerResume: () => void;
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
}: CameraSourceResumeControllerOptions): CameraSourceResumeController {
  const cache = useQueryClient();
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

  const revoked = revokedScope === scopeKey;
  const sourceBusy = sourceBusyState.scope === scopeKey ? sourceBusyState.busy : false;
  const refreshingCaps = capsRefreshState.scope === scopeKey && capsRefreshState.status !== 'idle';

  const sourceBusyRef = useRef(false);
  const refreshingCapsRef = useRef(false);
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

  const hosts = useQuery({
    queryKey: [...setupKey, 'camera-source-hosts', siteId, cameraId],
    retry: false,
    enabled: Boolean(enabled && siteId && cameraId && !revoked),
    queryFn: ({ signal }) => client.hosts(apiUrl, token, siteId, cameraId, signal),
  });

  const hostAccessDenied =
    hosts.error instanceof SourceSetupError && [401, 403].includes(hosts.error.status);
  const isAccessRevoked = revoked || hostAccessDenied;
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
        refreshingCapsRef.current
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
            !q.queryKey.includes('camera-source-hosts'),
        });
        return;
      }
      setKnownConflictState(null);
    },
  });

  const { isPending: resumePending, reset: resetResume } = resuming;

  useEffect(() => {
    if (hostAccessDenied && authFailureScopeRef.current !== scopeKey) {
      authFailureScopeRef.current = scopeKey;
      resumeAbortRef.current?.abort();
      resumeCommand.current = undefined;
      setKnownConflictState(null);
      resetResume();
      onUnauthorized();
    }
  }, [hostAccessDenied, onUnauthorized, resetResume, scopeKey]);

  useEffect(() => {
    activeScopeRef.current = scopeKey;
    sourceBusyRef.current = sourceBusy;
    refreshingCapsRef.current = refreshingCaps;
  }, [scopeKey, sourceBusy, refreshingCaps]);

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
      void cache.invalidateQueries({
        predicate: (q) =>
          q.queryKey.includes('application-status') &&
          q.queryKey.includes(siteId) &&
          q.queryKey.includes(cameraId),
      });
    refresh();
    const timer = setInterval(refresh, 2000);
    const deadline = setTimeout(() => clearInterval(timer), 30000);
    return () => {
      clearInterval(timer);
      clearTimeout(deadline);
    };
  }, [resuming.isSuccess, cache, siteId, cameraId]);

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

  const canResume = Boolean(
    enabled &&
    canWrite &&
    !revoked &&
    !hostAccessDenied &&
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
      sourceBusyRef.current ||
      refreshingCapsRef.current ||
      hosts.isError ||
      resuming.isPending ||
      resuming.isSuccess
    ) {
      return;
    }
    resuming.mutate();
  }, [hosts.isError, resuming]);

  return {
    hosts,
    hostAccessDenied,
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
    canResume,
    triggerResume,
  };
}
