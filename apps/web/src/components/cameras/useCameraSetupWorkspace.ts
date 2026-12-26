import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CameraResponse, SiteResponse } from '@smartsite/contracts/management';
import type { SharedSession } from '../../types/shared-session';
import { useManagementClient } from '../../features/auth/auth-session';
import { deriveZonePpeCapabilities, getOpaqueTokenNonce } from '../ppe/zone-ppe-scope';
import { buildCameraSetupTourSteps } from '../safety/safetyTaskTourModel';
import { publishUpdatedSetupCamera, refreshCameraSetupCaches } from './camera-setup-cache';
import { buildCameraSelectionSearch } from './camera-navigation';
import { sanitizeSafetyQueryId } from '../safety-episodes/safetyUrlParams';
import type { CameraSetupOpenHandler, CameraSetupOpenKind } from './CameraSetupWorkflow';
import { setupErrorStatus, useSetupCatalog } from './useSetupCatalog';

export function useCameraSetupWorkspace(
  apiUrl: string,
  session: SharedSession,
  options?: { hasRegionDraft?: boolean; ppeDraftSiteId?: string | null },
) {
  const client = useManagementClient(apiUrl);
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<{
    kind: CameraSetupOpenKind;
    siteId: string;
    cameraId?: string;
    createdZoneId?: string;
    awaitingCameraParam?: boolean;
  } | null>(null);
  const [selectedRegionCamera, setSelectedRegionCamera] = useState<{
    siteId: string;
    cameraId: string;
  } | null>(null);
  const [recentCreatedCamera, setRecentCreatedCamera] = useState<CameraResponse | null>(null);
  const [revoked, setRevoked] = useState(false);
  const signedOut = useRef(false);
  const mounted = useRef(true);
  const activeLookupAbortRef = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeLookupAbortRef.current?.abort();
      activeLookupAbortRef.current = null;
    };
  }, []);

  const preserveDraftSiteId =
    (dialog?.kind === 'register' ? dialog.siteId : null) ??
    (options?.hasRegionDraft && dialog?.kind === 'regions' ? dialog.siteId : null) ??
    options?.ppeDraftSiteId ??
    null;
  const credentialId = getOpaqueTokenNonce(cache, session.accessToken);
  const key = [
    'camera-setup',
    apiUrl,
    session.sessionScope,
    session.user.id,
    credentialId,
    session.user.roleAssignments,
  ];

  const siteCatalog = useSetupCatalog<SiteResponse>([...key, 'sites'], !revoked, (offset, signal) =>
    client.listSites(session.accessToken, { offset, limit: 20 }, { signal }),
  );
  const isAllowedSite = (row: SiteResponse) =>
    session.user.roleAssignments.some(
      (r) => r.siteId === row.id && ['SITE_MANAGER', 'SAFETY_OFFICER'].includes(r.role),
    );
  const sites = {
    ...siteCatalog,
    rows: siteCatalog.rows.filter(isAllowedSite),
    retainedRows: siteCatalog.retainedRows.filter(isAllowedSite),
  };
  const requestedSite = params.get('siteId');
  const normalSite = requestedSite
    ? sites.rows.find((row) => row.id === requestedSite)
    : sites.rows[0];
  const isTransientSiteBaseError =
    sites.baseError && sites.status !== 401 && sites.status !== 403 && sites.status !== 404;
  const preservedDraftSite =
    !normalSite &&
    preserveDraftSiteId &&
    isTransientSiteBaseError &&
    (!requestedSite || requestedSite === preserveDraftSiteId)
      ? sites.retainedRows.find((row) => row.id === preserveDraftSiteId)
      : undefined;
  const preserveSiteForDraft = Boolean(preservedDraftSite);
  const site = normalSite ?? preservedDraftSite;
  useEffect(() => {
    const requestedAllowed = session.user.roleAssignments.some(
      (r) => r.siteId === requestedSite && ['SITE_MANAGER', 'SAFETY_OFFICER'].includes(r.role),
    );
    if (
      !revoked &&
      (!sites.rows.length || (requestedAllowed && !site)) &&
      siteCatalog.hasNextPage &&
      !siteCatalog.isFetching &&
      !siteCatalog.error
    )
      siteCatalog.loadMore();
  }, [revoked, sites.rows.length, requestedSite, site, session.user.roleAssignments, siteCatalog]);
  const capabilities = deriveZonePpeCapabilities(session.user, site?.id);
  const canReadZones =
    !revoked &&
    session.user.roleAssignments.some(
      ({ role, siteId }) =>
        siteId === site?.id && ['SITE_MANAGER', 'SAFETY_OFFICER'].includes(role),
    );
  const canReadCameras = session.user.roleAssignments.some(
    ({ role, siteId }) => siteId === site?.id && ['SITE_MANAGER', 'SAFETY_OFFICER'].includes(role),
  );

  // Overlap the two catalog reads only for assigned deep links. Selection and
  // all device actions still require a site returned by the current API session.
  const catalogSiteId =
    site?.id ??
    (sites.isPending &&
    requestedSite &&
    sanitizeSafetyQueryId(params.get('cameraId')) &&
    session.user.roleAssignments.some(
      ({ role, siteId }) =>
        siteId === requestedSite && ['SITE_MANAGER', 'SAFETY_OFFICER'].includes(role),
    )
      ? requestedSite
      : undefined);
  const cameras = useSetupCatalog<CameraResponse>(
    [...key, catalogSiteId, 'cameras'],
    Boolean(catalogSiteId && !revoked),
    (offset, signal) =>
      client.listCameras(session.accessToken, catalogSiteId!, { offset, limit: 20 }, { signal }),
  );
  const retainedSiteCameraRows = site
    ? cameras.retainedRows.filter((row) => row.siteId === site.id)
    : [];
  const isTransientCameraBaseError =
    cameras.baseError && cameras.status !== 401 && cameras.status !== 403 && cameras.status !== 404;
  const preserveCamerasForDraft = Boolean(
    site &&
    preserveDraftSiteId === site.id &&
    isTransientCameraBaseError &&
    retainedSiteCameraRows.length > 0,
  );
  const loadedRows = preserveCamerasForDraft
    ? retainedSiteCameraRows
    : cameras.rows.filter((row) => row.siteId === site?.id);
  const pendingCreatedCamera =
    site &&
    !revoked &&
    !sites.baseError &&
    !cameras.baseError &&
    recentCreatedCamera &&
    recentCreatedCamera.siteId === site.id &&
    !loadedRows.some((row) => row.id === recentCreatedCamera.id)
      ? recentCreatedCamera
      : null;
  const rows = pendingCreatedCamera ? [pendingCreatedCamera, ...loadedRows] : loadedRows;
  const canManageCameras =
    capabilities.canManageRegions &&
    (!sites.baseError || preserveSiteForDraft) &&
    (!cameras.baseError || preserveCamerasForDraft);
  const canAccessTourZones = canManageCameras || capabilities.canManageZones || canReadZones;
  const hasTourCameraContext = Boolean(
    site && canReadCameras && !cameras.baseError && rows.some((row) => row.type === 'ZONE'),
  );
  const setupTourSteps = useMemo(
    () =>
      buildCameraSetupTourSteps({
        canManageCameras,
        canAccessZones: canAccessTourZones,
        hasCameraContext: hasTourCameraContext,
      }),
    [canManageCameras, canAccessTourZones, hasTourCameraContext],
  );

  const selectedCamera = rows.find((row) => row.id === dialog?.cameraId && row.type === 'ZONE');
  const dialogScope = useRef({ dialog, siteId: site?.id });
  useLayoutEffect(() => {
    dialogScope.current = { dialog, siteId: site?.id };
  }, [dialog, site?.id]);

  const isCurrentDialog = () =>
    mounted.current &&
    dialogScope.current.dialog === dialog &&
    dialogScope.current.siteId === site?.id;

  const requestedCameraId = params.get('cameraId');
  const loadedReturnCamera =
    !revoked && !sites.baseError && !cameras.baseError && requestedCameraId
      ? rows.find((row) => row.id === requestedCameraId && row.type === 'ZONE')
      : undefined;
  const explicitDialogCameraId =
    site &&
    !revoked &&
    !sites.baseError &&
    !cameras.baseError &&
    canReadCameras &&
    canManageCameras &&
    selectedRegionCamera?.siteId === site.id &&
    selectedRegionCamera.cameraId === requestedCameraId
      ? selectedRegionCamera.cameraId
      : null;
  const shouldFetchSelectedCamera = Boolean(site && explicitDialogCameraId && !loadedReturnCamera);

  useLayoutEffect(() => {
    if (!shouldFetchSelectedCamera) {
      activeLookupAbortRef.current?.abort();
      activeLookupAbortRef.current = null;
    }
    return () => {
      activeLookupAbortRef.current?.abort();
      activeLookupAbortRef.current = null;
    };
  }, [shouldFetchSelectedCamera, site?.id, explicitDialogCameraId]);

  const selectedCameraQuery = useQuery({
    queryKey: [...key, site?.id, 'selected-camera', explicitDialogCameraId],
    enabled: shouldFetchSelectedCamera,
    queryFn: async ({ signal }) => {
      activeLookupAbortRef.current?.abort();
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', abort, { once: true });
      activeLookupAbortRef.current = controller;
      try {
        const camera = await client.getCamera(
          session.accessToken,
          site!.id,
          explicitDialogCameraId!,
          { signal: controller.signal },
        );
        controller.signal.throwIfAborted();
        if (
          !camera ||
          camera.id !== explicitDialogCameraId ||
          camera.siteId !== site!.id ||
          camera.type !== 'ZONE' ||
          camera.status !== 'ACTIVE'
        ) {
          throw new Error('Invalid selected camera metadata');
        }
        return camera;
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
    retry: false,
    gcTime: 0,
  });

  const selectedCameraStatus = setupErrorStatus(selectedCameraQuery.error);
  const verifiedDialogCamera =
    shouldFetchSelectedCamera &&
    selectedCameraQuery.isSuccess &&
    !selectedCameraQuery.isFetching &&
    !selectedCameraQuery.isError &&
    selectedCameraQuery.data?.id === explicitDialogCameraId &&
    selectedCameraQuery.data.siteId === site?.id &&
    selectedCameraQuery.data.status === 'ACTIVE'
      ? selectedCameraQuery.data
      : undefined;

  const returnParams = new URLSearchParams(site ? { siteId: site.id } : {});
  const returnCamera =
    !revoked && !sites.baseError && !cameras.baseError
      ? explicitDialogCameraId && loadedReturnCamera?.status === 'INACTIVE'
        ? undefined
        : (loadedReturnCamera ?? verifiedDialogCamera)
      : undefined;
  if (returnCamera) returnParams.set('cameraId', returnCamera.id);

  const isAccountActive =
    !session.user.mustChangePassword &&
    (!('isActive' in session.user) || (session.user as { isActive?: boolean }).isActive !== false);
  const canOpenMonitoring =
    isAccountActive &&
    Boolean(site?.id) &&
    session.user.roleAssignments.some(
      (role) =>
        (role.role === 'SAFETY_OFFICER' || role.role === 'SITE_MANAGER') &&
        role.siteId === site?.id,
    );

  const isDialogCameraMatched =
    !dialog?.cameraId ||
    dialog.cameraId === requestedCameraId ||
    (Boolean(dialog.awaitingCameraParam) && requestedCameraId === null);
  const activeDialog =
    dialog &&
    !revoked &&
    site?.id === dialog?.siteId &&
    (dialog.kind === 'register'
      ? capabilities.canManageRegions &&
        (!sites.baseError || preserveSiteForDraft) &&
        (!cameras.baseError || isTransientCameraBaseError)
      : dialog.kind === 'manage'
        ? Boolean(selectedCamera && canManageCameras && !cameras.baseError && !sites.baseError)
        : dialog.kind === 'regions'
          ? canManageCameras &&
            isDialogCameraMatched &&
            (!dialog.cameraId || !selectedCamera || selectedCamera.status === 'ACTIVE')
          : !sites.baseError && (canReadZones || capabilities.canManageZones))
      ? dialog
      : null;

  if (dialog && !activeDialog) {
    setDialog(null);
  } else if (
    dialog?.awaitingCameraParam &&
    dialog.cameraId &&
    requestedCameraId === dialog.cameraId
  ) {
    setDialog({ ...dialog, awaitingCameraParam: false });
  }
  if (!revoked && (sites.status === 401 || cameras.status === 401 || selectedCameraStatus === 401))
    setRevoked(true);

  useEffect(() => {
    if (!revoked) return;
    if (!signedOut.current) {
      signedOut.current = true;
      session.onSignOut?.();
    }
  }, [revoked, session]);

  const refreshCameras = (cameraId?: string) => {
    if (!site) return;
    refreshCameraSetupCaches(cache, key, apiUrl, session.sessionScope, site.id, cameraId);
  };

  const unauthorized = () => {
    if (!isCurrentDialog()) return;
    setRevoked(true);
    if (!signedOut.current) {
      signedOut.current = true;
      session.onSignOut?.();
    }
  };

  const syncCameraSelection = (
    cameraId?: string,
    stripActionParams = false,
    action?: 'ppe' | 'regions',
  ) => {
    if (!site) {
      return;
    }
    const nextParams = buildCameraSelectionSearch(
      params.toString(),
      { siteId: site.id, cameraId },
      stripActionParams ? ['action', 'regionId', 'zoneId'] : [],
    );
    if (action) nextParams.set('action', action);
    if (nextParams.toString() !== params.toString()) {
      setParams(nextParams, { replace: true });
    }
  };

  const syncActiveRegionZoneParam = (zoneId: string) => {
    if (!site || !canManageCameras || params.get('action') !== 'regions') {
      return;
    }
    const safeZoneId = sanitizeSafetyQueryId(zoneId);
    const nextParams = new URLSearchParams(params.toString());
    if (safeZoneId) {
      nextParams.set('zoneId', safeZoneId);
    } else {
      nextParams.delete('zoneId');
    }
    if (nextParams.toString() !== params.toString()) {
      setParams(nextParams, { replace: true });
    }
  };

  const syncActiveRegionCameraParam = (cameraId?: string, allowUnloaded = false) => {
    if (!site || !canManageCameras || !cameraId) {
      return;
    }
    const loadedRow = rows.find((row) => row.id === cameraId);
    if (loadedRow ? loadedRow.status !== 'ACTIVE' || loadedRow.type !== 'ZONE' : !allowUnloaded) {
      return;
    }
    setSelectedRegionCamera({ siteId: site.id, cameraId });
    // Keep the inline picker and the route scoped to the same camera on Back/Forward.
    setDialog((current) =>
      current?.kind === 'regions' && current.siteId === site.id && current.cameraId !== cameraId
        ? { ...current, cameraId }
        : current,
    );
    syncCameraSelection(
      cameraId,
      cameraId !== requestedCameraId || params.get('action') !== 'regions',
      'regions',
    );
  };

  const open: CameraSetupOpenHandler = (kind, cameraId, trigger) => {
    if (!site) return;
    const targetCamera = cameraId ? rows.find((row) => row.id === cameraId) : undefined;
    if (
      targetCamera &&
      ((kind === 'regions' && (targetCamera.type === 'GATE' || targetCamera.status !== 'ACTIVE')) ||
        (kind === 'manage' && targetCamera.type === 'GATE'))
    ) {
      return;
    }
    if (kind === 'regions') {
      syncActiveRegionCameraParam(cameraId, false);
    }
    if (trigger?.isConnected && !trigger.disabled && document.activeElement !== trigger) {
      trigger.focus();
    }
    setDialog({
      kind,
      siteId: site.id,
      cameraId,
      awaitingCameraParam:
        kind === 'regions' && Boolean(cameraId) && cameraId !== requestedCameraId,
    });
  };

  const continueToCreatedZone = (cameraId: string, zoneId: string) => {
    const id = sanitizeSafetyQueryId(zoneId);
    if (
      !site ||
      !id ||
      !canManageCameras ||
      !rows.some((row) => row.id === cameraId && row.type === 'ZONE' && row.status === 'ACTIVE')
    )
      return;
    const next = buildCameraSelectionSearch(params.toString(), { siteId: site.id, cameraId }, [
      'regionId',
    ]);
    next.set('action', 'regions');
    next.set('zoneId', id);
    setSelectedRegionCamera({ siteId: site.id, cameraId });
    setDialog({
      createdZoneId: id,
      kind: 'regions',
      siteId: site.id,
      cameraId,
      awaitingCameraParam: cameraId !== requestedCameraId,
    });
    setParams(next, { replace: true });
  };
  const close = () => setDialog(null);

  const selectSite = (nextSiteId: string) => {
    close();
    setSelectedRegionCamera(null);
    setRecentCreatedCamera(null);
    setParams(buildCameraSelectionSearch('', { siteId: nextSiteId }));
  };

  const rememberCreatedCamera = (camera: CameraResponse) => {
    if (!site || camera.siteId !== site.id) return;
    setRecentCreatedCamera(camera);
  };

  const handleStatusUnauthorized = (targetSiteId: string) => {
    if (mounted.current && dialogScope.current.siteId === targetSiteId) {
      setRecentCreatedCamera(null);
      setRevoked(true);
    }
  };

  const publishCameraUpdate = (targetSiteId: string, updatedCamera: CameraResponse) => {
    setRecentCreatedCamera((current) =>
      current &&
      current.id === updatedCamera.id &&
      current.siteId === targetSiteId &&
      current.configurationVersion <= updatedCamera.configurationVersion
        ? updatedCamera
        : current,
    );
    publishUpdatedSetupCamera(
      cache,
      key,
      apiUrl,
      session.sessionScope,
      targetSiteId,
      updatedCamera,
    );
  };

  const common = {
    client,
    apiUrl,
    token: session.accessToken,
    sessionScope: session.sessionScope,
    credentialId,
    siteId: site?.id ?? '',
    siteName: site?.name ?? '',
    tourUserId: session.user.id,
    canManageCamera: capabilities.canManageRegions,
    onClose: () => {
      if (isCurrentDialog()) close();
    },
    onUnauthorized: unauthorized,
  };

  const isSessionRevoked =
    revoked || sites.status === 401 || cameras.status === 401 || selectedCameraStatus === 401;
  const tourScopeKey = `${apiUrl}:${session.sessionScope}:${credentialId}:${site?.id ?? 'none'}:${canManageCameras ? 'manage' : canReadZones ? 'read' : 'limited'}`;
  const isTourMetadataReady =
    Boolean(site) &&
    !sites.isPending &&
    !sites.baseError &&
    !sites.settledEmpty &&
    (!canReadCameras || (!cameras.isPending && !cameras.baseError));
  const isTourAuthorized =
    !revoked &&
    isTourMetadataReady &&
    !activeDialog &&
    sites.status !== 401 &&
    cameras.status !== 401 &&
    selectedCameraStatus !== 401;

  return {
    client,
    key,
    params,
    sites,
    cameras,
    requestedSite,
    site,
    rows,
    capabilities,
    canReadZones,
    canReadCameras,
    canManageCameras,
    preserveSiteForDraft,
    preserveCamerasForDraft,
    canAccessTourZones,
    canOpenMonitoring,
    setupTourSteps,
    tourScopeKey,
    isTourAuthorized,
    returnParams,
    activeDialog,
    selectedCamera,
    revoked,
    isSessionRevoked,
    common,
    isCurrentDialog,
    open,
    close,
    selectSite,
    rememberCreatedCamera,
    refreshCameras,
    publishCameraUpdate,
    syncCameraSelection,
    syncActiveRegionCameraParam,
    syncActiveRegionZoneParam,
    continueToCreatedZone,
    handleStatusUnauthorized,
  };
}
