import { useCallback, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { hashKey, notifyManager, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { SavedPpePolicy } from '@smartsite/api-client';
import type { CameraResponse, RegionResponse } from '@smartsite/contracts/management';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import type { ZonePpeCapabilities } from '../ppe/zone-ppe-scope';
import type { useSetupCatalog } from './useSetupCatalog';
import { CAMERA_BUTTON_STYLES } from './camera-dialog-styles';
import './camera-setup-catalog-copy';
import type { CameraApplicationStatusContext } from './CameraApplicationStatusSummary';
import {
  CameraSetupContextBar,
  CameraSetupRowMetadata,
  type CameraGuidedStepEvidence,
  type CameraStepScrollRequest,
  type CameraWorkspaceTask,
} from './CameraSetupContextPanel';
import { CameraSetupChecklist } from './CameraSetupTour';
import { CameraSetupWorkflow, type CameraSetupOpenHandler } from './CameraSetupWorkflow';
import {
  CameraPpePolicyPanel,
  type CameraPpeContext,
  type PolicyDraftState,
} from './CameraPpePolicyPanel';
import { CameraGateBoundaryCard } from './CameraGateBoundaryCard';
import {
  buildGateConfigurationHref,
  registerCameraGateBoundaryCopy,
} from './camera-gate-boundary-copy';

registerCameraGateBoundaryCopy();

// A probe belongs to the camera, not to the visible tab. Do not start new
// source work when a deep link opens only a region or PPE policy.
function SourceTask({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);
  if (!visited && !visible) return null;
  return <div hidden={!visible}>{children}</div>;
}

function useObservedQueryState<TData>(queryKey: readonly unknown[] | null) {
  const queryClient = useQueryClient();
  const serializedKey = queryKey ? hashKey(queryKey) : null;
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!serializedKey) return () => {};
      // A mounted editor can add queries during render. React must only
      // observe the selected step after TanStack has batched those changes.
      const notify = notifyManager.batchCalls(onStoreChange);
      return queryClient.getQueryCache().subscribe((event) => {
        if (
          (event.type === 'added' || event.type === 'updated' || event.type === 'removed') &&
          event.query.queryHash === serializedKey
        )
          notify();
      });
    },
    [queryClient, serializedKey],
  );
  const getSnapshot = useCallback(() => {
    if (!queryKey) return undefined;
    return queryClient.getQueryState<TData>(queryKey);
  }, [queryClient, queryKey]);
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined);
}

// Observes already-fetched per-step region and PPE policy cache entries without issuing extra API
// requests, keeping individual step badges honest even when global application status is LOADED.
function CameraGuidedStepEvidenceGate({
  selectedCamera,
  policyContext,
  enabled,
  children,
}: {
  selectedCamera: CameraResponse | null;
  policyContext?: CameraPpeContext;
  enabled: boolean;
  children: (evidence: CameraGuidedStepEvidence | undefined) => ReactNode;
}) {
  const setupKey = policyContext?.setupKey;
  const policySiteId = policyContext?.siteId;
  const selectedCameraId = selectedCamera?.id;
  const canObserve = Boolean(
    enabled &&
    selectedCamera &&
    selectedCamera.status === 'ACTIVE' &&
    setupKey &&
    policySiteId &&
    selectedCameraId,
  );
  const regionsQueryKey = useMemo(
    () =>
      canObserve && setupKey && selectedCameraId
        ? [...setupKey, 'ppe-policy', selectedCameraId, 'regions']
        : null,
    [canObserve, setupKey, selectedCameraId],
  );
  const ppeQueryKey = useMemo(
    () =>
      canObserve && setupKey && policySiteId && selectedCameraId
        ? [...setupKey, 'ppe-policy', policySiteId, selectedCameraId, 'camera']
        : null,
    [canObserve, policySiteId, selectedCameraId, setupKey],
  );

  const regionsState = useObservedQueryState<RegionResponse[]>(regionsQueryKey);
  const ppeState = useObservedQueryState<SavedPpePolicy & { expanded?: boolean }>(ppeQueryKey);

  const evidence: CameraGuidedStepEvidence | undefined = useMemo(() => {
    if (!canObserve || !selectedCameraId) return undefined;

    let regions: CameraGuidedStepEvidence['regions'] = { state: 'unknown' };
    if (
      regionsState?.status === 'success' &&
      regionsState.fetchStatus !== 'fetching' &&
      !regionsState.isInvalidated &&
      Array.isArray(regionsState.data) &&
      regionsState.data.every((row) => row.cameraId === selectedCameraId)
    ) {
      const activeRegions = regionsState.data.filter((row) => row.isActive);
      if (activeRegions.length === 0) {
        regions = { state: 'not-configured', activeCount: 0 };
      } else if (
        activeRegions.some((row) => row.geometryConfirmation?.status !== 'MANUALLY_CONFIRMED')
      ) {
        regions = { state: 'attention', activeCount: activeRegions.length };
      } else {
        regions = { state: 'configured', activeCount: activeRegions.length };
      }
    }

    let ppe: CameraGuidedStepEvidence['ppe'] = { state: 'unknown' };
    if (
      ppeState?.status === 'success' &&
      ppeState.fetchStatus !== 'fetching' &&
      !ppeState.isInvalidated &&
      ppeState.data &&
      ppeState.data.cameraId === selectedCameraId
    ) {
      ppe = { state: ppeState.data.policy !== null ? 'configured' : 'not-configured' };
    }

    return { source: 'unknown', regions, ppe };
  }, [canObserve, ppeState, regionsState, selectedCameraId]);

  return <>{children(evidence)}</>;
}

export function CameraSetupCatalog({
  siteId,
  siteCode,
  siteName,
  canOpenMonitoring = false,
  capabilities,
  canReadCameras,
  canReadZones = false,
  cameras,
  rows,
  requestedCameraId = null,
  focusedCameraId: controlledFocusedCameraId,
  onFocusCamera,
  cameraError,
  open,
  statusContext,
  policyContext,
  sourceSetupStage,
  applySavedBar,
  inlineRegionStage,
  inlineRegionHasFooter = false,
  activeTask: controlledActiveTask,
  stepScrollRequest,
  onSelectTask,
  ppeExpandSignal: controlledPpeExpandSignal,
  autoExpandPpeCameraId = null,
  regionDraft,
  isRegionDrawingActive = false,
  ppeDraft,
  ppeReset = 0,
  onPpeDraftChange,
  onOpenApply,
  preserveCamerasForDraft = false,
  hasSiteError = false,
  hideHeader = false,
}: {
  siteId?: string;
  siteCode?: string;
  siteName?: string;
  canOpenMonitoring?: boolean;
  capabilities: ZonePpeCapabilities;
  canReadCameras: boolean;
  canReadZones?: boolean;
  cameras: ReturnType<typeof useSetupCatalog<CameraResponse>>;
  rows: CameraResponse[];
  requestedCameraId?: string | null;
  focusedCameraId?: string | null;
  onFocusCamera?: (cameraId: string, trigger?: HTMLElement) => void;
  cameraError: ReactNode;
  open: CameraSetupOpenHandler;
  statusContext?: CameraApplicationStatusContext;
  policyContext?: CameraPpeContext;
  sourceSetupStage?: ReactNode;
  applySavedBar?: ReactNode;
  inlineRegionStage?: ReactNode;
  inlineRegionHasFooter?: boolean;
  activeTask?: CameraWorkspaceTask | null;
  stepScrollRequest?: CameraStepScrollRequest | null;
  onSelectTask?: (
    task: CameraWorkspaceTask,
    trigger?: HTMLButtonElement,
    cameraId?: string,
  ) => void;
  ppeExpandSignal?: number;
  autoExpandPpeCameraId?: string | null;
  regionDraft?: PolicyDraftState;
  isRegionDrawingActive?: boolean;
  ppeDraft?: PolicyDraftState;
  ppeReset?: number;
  onPpeDraftChange?: (state: PolicyDraftState) => void;
  onOpenApply?: () => void;
  preserveCamerasForDraft?: boolean;
  hasSiteError?: boolean;
  hideHeader?: boolean;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const catalogId = useId();
  const [lastRequestedId, setLastRequestedId] = useState(requestedCameraId);
  const [focusOverrideId, setInternalFocusedCameraId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [internalTask, setInternalTask] = useState<{
    cameraId: string;
    task: CameraWorkspaceTask;
  } | null>(null);
  const [ppeExpandRequest, setPpeExpandRequest] = useState<{
    cameraId: string;
    seq: number;
  } | null>(null);
  if (lastRequestedId !== requestedCameraId) {
    setLastRequestedId(requestedCameraId);
    if (focusOverrideId !== null) {
      setInternalFocusedCameraId(null);
    }
  }
  const internalFocusedCameraId = lastRequestedId === requestedCameraId ? focusOverrideId : null;
  const focusedCameraId =
    controlledFocusedCameraId !== undefined ? controlledFocusedCameraId : internalFocusedCameraId;
  const setFocusedCameraId = (cameraId: string, trigger?: HTMLElement) => {
    setInternalFocusedCameraId(cameraId);
    onFocusCamera?.(cameraId, trigger);
  };
  const isCatalogUnavailable = cameras.baseError || hasSiteError;
  const canManageCameras =
    capabilities.canManageRegions && (!cameras.baseError || preserveCamerasForDraft);
  const canWriteZones = capabilities.canManageZones || canManageCameras;
  const isDraftSaving = Boolean(ppeDraft?.saving || regionDraft?.saving);
  const shouldDockYieldSticky = Boolean(
    isRegionDrawingActive ||
    regionDraft?.dirty ||
    regionDraft?.saving ||
    ppeDraft?.dirty ||
    ppeDraft?.saving,
  );
  const hasLoadedCameraPages = Boolean(cameras.data?.pages.length) && !cameras.baseError;
  const scopedRows = siteId ? rows.filter((row) => row.siteId === siteId) : rows;
  const enabledCount = scopedRows.filter((row) => row.status === 'ACTIVE').length;
  const disabledCount = scopedRows.length - enabledCount;
  const filteredRows =
    statusFilter === 'enabled'
      ? scopedRows.filter((row) => row.status === 'ACTIVE')
      : statusFilter === 'disabled'
        ? scopedRows.filter((row) => row.status !== 'ACTIVE')
        : scopedRows;
  const selectedCamera =
    (focusedCameraId ? scopedRows.find((row) => row.id === focusedCameraId) : undefined) ??
    (requestedCameraId ? scopedRows.find((row) => row.id === requestedCameraId) : undefined) ??
    scopedRows.find((row) => row.type === 'ZONE' && row.status === 'ACTIVE') ??
    scopedRows.find((row) => row.type === 'ZONE') ??
    scopedRows[0] ??
    null;
  const isSelectedGateCamera = selectedCamera?.type === 'GATE';
  const isSelectedDisabled = Boolean(selectedCamera && selectedCamera.status !== 'ACTIVE');
  const effectiveActiveTask: CameraWorkspaceTask | null = isSelectedGateCamera
    ? null
    : controlledActiveTask !== undefined
      ? controlledActiveTask
      : !selectedCamera || selectedCamera.status !== 'ACTIVE'
        ? null
        : inlineRegionStage
          ? 'regions'
          : internalTask?.cameraId === selectedCamera.id
            ? internalTask.task
            : sourceSetupStage
              ? 'source'
              : null;
  const handleSelectTask = (
    task: CameraWorkspaceTask,
    trigger?: HTMLButtonElement,
    targetCameraId?: string,
  ) => {
    if (onSelectTask) {
      onSelectTask(task, trigger, targetCameraId);
      return;
    }
    const cameraId = targetCameraId ?? selectedCamera?.id;
    if (!cameraId) return;
    if (!focusedCameraId || (targetCameraId && targetCameraId !== selectedCamera?.id)) {
      setFocusedCameraId(cameraId);
    }
    if (task === 'regions') {
      open('regions', cameraId, trigger);
      setInternalTask({ cameraId, task: 'regions' });
      return;
    }
    setInternalTask({ cameraId, task });
    if (task === 'ppe') {
      setPpeExpandRequest((prev) => ({ cameraId, seq: (prev?.seq ?? 0) + 1 }));
    }
  };
  const activePpeExpandSignal =
    controlledPpeExpandSignal !== undefined
      ? controlledPpeExpandSignal
      : ppeExpandRequest && selectedCamera && ppeExpandRequest.cameraId === selectedCamera.id
        ? ppeExpandRequest.seq
        : 0;
  const showLinkedCameraNotice = Boolean(
    requestedCameraId &&
    !scopedRows.some((row) => row.id === requestedCameraId) &&
    hasLoadedCameraPages &&
    !cameras.error &&
    !cameras.isFetching,
  );
  const showPartialPageNotice = Boolean(
    !cameras.error &&
    !cameras.isFetching &&
    cameras.hasNextPage &&
    scopedRows.length === 0 &&
    !showLinkedCameraNotice,
  );
  const button = CAMERA_BUTTON_STYLES.secondary;
  const showMasterDetail =
    canReadCameras && (!cameras.baseError || preserveCamerasForDraft) && scopedRows.length > 0;
  const hasMobileCatalogControls = Boolean(
    cameraError || showLinkedCameraNotice || (!cameras.baseError && cameras.hasNextPage),
  );
  const siteHeadingLabel =
    siteCode && siteName ? `${siteCode} · ${siteName}` : (siteName ?? siteCode ?? '');
  const primarySurface = 'min-w-0';
  const railInlineAction =
    'inline-flex min-h-7 items-center rounded-md px-1.5 py-0.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-[#0F172A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] cursor-pointer';
  return (
    <div>
      <section className={primarySurface} aria-label={t('cameraSetup.cameras')}>
        {!hideHeader && (
          <div
            data-testid="camera-setup-command-bar"
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-slate-200/80 pb-2.5"
          >
            <div className="min-w-0 flex flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <h2
                data-testid="camera-setup-site-heading"
                className="text-sm font-bold tracking-tight text-slate-950"
              >
                {t('cameraSetup.cameras')}
                {siteHeadingLabel && <span className="sr-only"> · {siteHeadingLabel}</span>}
              </h2>
              {hasLoadedCameraPages && (
                <span
                  data-testid="camera-setup-inventory-summary"
                  className="inline-flex items-center rounded-md border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-600"
                >
                  {cameras.hasNextPage
                    ? t('cameraSetup.inventorySummaryPaged', {
                        enabled: enabledCount,
                        loaded: scopedRows.length,
                        total: Math.max(cameras.total, scopedRows.length),
                      })
                    : t('cameraSetup.inventorySummary', {
                        enabled: enabledCount,
                        total: Math.max(cameras.total, scopedRows.length),
                      })}
                </span>
              )}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:justify-end">
              <CameraSetupWorkflow
                canWriteZones={canWriteZones && !isCatalogUnavailable}
                canReadZones={canReadZones && !isCatalogUnavailable}
                canManageCameras={canManageCameras && !isCatalogUnavailable}
                primaryRegister={!showMasterDetail && !cameras.settledEmpty}
                open={open}
              />
            </div>
          </div>
        )}
        {canReadCameras && showMasterDetail && (
          <div
            data-testid="camera-setup-workspace-grid"
            className={`${hideHeader ? 'mt-0.5' : 'mt-3'} grid grid-cols-1 items-start gap-4 lg:grid-cols-[15.25rem_minmax(0,1fr)] xl:grid-cols-[15.75rem_minmax(0,1fr)]`}
          >
            <div
              data-testid="camera-setup-source-rail"
              className={`${
                hasMobileCatalogControls
                  ? 'min-w-0 space-y-2 lg:space-y-0 lg:flex lg:flex-col lg:gap-2'
                  : 'hidden min-w-0 lg:flex lg:flex-col lg:gap-2'
              } lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)]`}
            >
              {hasLoadedCameraPages && (
                <div
                  className={
                    !cameras.baseError && cameras.hasNextPage
                      ? 'shrink-0 flex flex-wrap items-center justify-between gap-2 px-0.5'
                      : 'sr-only'
                  }
                >
                  <p className="text-xs font-medium text-slate-600 tabular-nums">
                    {t('cameraSetup.count', { loaded: scopedRows.length, total: cameras.total })}
                  </p>
                </div>
              )}
              {cameraError}
              {scopedRows.length > 1 && disabledCount > 0 && (
                <div
                  role="group"
                  aria-label={t('cameraSetup.filterLabel')}
                  data-testid="camera-setup-status-filter"
                  className="hidden lg:grid lg:grid-cols-3 shrink-0 items-center gap-0.5 rounded-lg bg-slate-100/90 p-0.5 ring-1 ring-inset ring-slate-200/80"
                >
                  {(
                    [
                      ['all', 'cameraSetup.filterAll', scopedRows.length],
                      ['enabled', 'cameraSetup.filterEnabled', enabledCount],
                      ['disabled', 'cameraSetup.filterDisabled', disabledCount],
                    ] as const
                  ).map(([value, key, count]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={statusFilter === value}
                      className={
                        statusFilter === value
                          ? 'inline-flex min-h-7 items-center justify-center rounded-md bg-white px-1.5 py-0.5 text-[11px] font-semibold text-slate-950 shadow-2xs ring-1 ring-slate-200/80 cursor-pointer'
                          : 'inline-flex min-h-7 items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] cursor-pointer'
                      }
                      onClick={() => setStatusFilter(value)}
                    >
                      {t(key, { count })}
                    </button>
                  ))}
                </div>
              )}
              <ul
                data-testid="camera-setup-source-list"
                className="hidden lg:block lg:min-h-0 lg:flex-initial divide-y divide-slate-200/75 lg:overflow-x-hidden lg:overflow-y-auto lg:overscroll-contain lg:scroll-py-2 rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
              >
                {filteredRows.length === 0 ? (
                  <li
                    data-testid="camera-setup-filter-empty"
                    className="space-y-2 px-3 py-3 text-xs text-slate-600"
                  >
                    <p>{t('cameraSetup.filterEmpty')}</p>
                    <button
                      type="button"
                      className={CAMERA_BUTTON_STYLES.compactSecondary}
                      onClick={() => setStatusFilter('all')}
                    >
                      {t('cameraSetup.filterReset')}
                    </button>
                  </li>
                ) : (
                  filteredRows.map((row) => {
                    const isEnabled = row.status === 'ACTIVE';
                    const isGateCamera = row.type === 'GATE';
                    const isSelectedCamera = selectedCamera?.id === row.id;
                    const nameId = `${catalogId}-camera-name-${row.id}`;
                    const hintId = `${catalogId}-inactive-hint-${row.id}`;
                    const gateConfigHref = isGateCamera
                      ? buildGateConfigurationHref(siteId || row.siteId, row.gateId)
                      : '';
                    return (
                      <li
                        key={row.id}
                        aria-labelledby={nameId}
                        aria-current={isSelectedCamera ? 'true' : undefined}
                        className={`min-w-0 border-l-[3px] px-2.5 py-2 transition-colors ${
                          isSelectedCamera
                            ? 'border-l-[#0F172A] bg-slate-100/80'
                            : 'border-l-transparent bg-white hover:bg-slate-50/80'
                        }`}
                      >
                        <div className="flex min-w-0 items-start justify-between gap-1.5">
                          {rows.length > 1 ? (
                            <button
                              type="button"
                              aria-pressed={isSelectedCamera}
                              aria-label={t(
                                isSelectedCamera
                                  ? 'cameraSetup.selectedCameraBtn'
                                  : 'cameraSetup.selectCameraBtn',
                                { code: row.code },
                              )}
                              disabled={!isSelectedCamera && isDraftSaving}
                              onClick={(event) => setFocusedCameraId(row.id, event.currentTarget)}
                              className="group min-w-0 flex-1 cursor-pointer rounded-md px-0.5 py-0.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <span
                                id={nameId}
                                className={`block min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-[13px] leading-snug tracking-tight ${
                                  isSelectedCamera
                                    ? 'font-semibold text-slate-950'
                                    : isEnabled
                                      ? 'font-medium text-slate-800 group-hover:text-slate-950'
                                      : 'font-medium text-slate-500 group-hover:text-slate-800'
                                }`}
                              >
                                {row.name}
                              </span>
                              <div className="mt-1">
                                <CameraSetupRowMetadata
                                  row={row}
                                  isEnabled={isEnabled}
                                  showTechnicalDetails={false}
                                />
                              </div>
                            </button>
                          ) : (
                            <div className="min-w-0 flex-1 px-0.5 py-0.5">
                              <h3
                                id={nameId}
                                className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-[13px] leading-snug font-semibold tracking-tight text-slate-950"
                              >
                                {row.name}
                              </h3>
                              <div className="mt-1">
                                <CameraSetupRowMetadata
                                  row={row}
                                  isEnabled={isEnabled}
                                  showTechnicalDetails={false}
                                />
                              </div>
                            </div>
                          )}
                          {!isGateCamera && !isEnabled && canManageCameras && (
                            <button
                              type="button"
                              disabled={isDraftSaving || isCatalogUnavailable}
                              className={`${railInlineAction} mt-0.5 shrink-0 disabled:cursor-not-allowed disabled:opacity-50`}
                              aria-label={t('cameraSetup.manage', { name: row.name })}
                              aria-describedby={hintId}
                              onClick={(event) => {
                                setFocusedCameraId(row.id, event.currentTarget);
                                open('manage', row.id, event.currentTarget);
                              }}
                            >
                              {t('cameraSetup.manageAction')}
                            </button>
                          )}
                        </div>
                        {isGateCamera ? (
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-1 px-0.5">
                            <p className="text-[11px] leading-4 text-slate-500">
                              {t('cameraSetup.gateRowHint')}
                            </p>
                            <Link className={`${railInlineAction} shrink-0`} to={gateConfigHref}>
                              {t('cameraSetup.gateOpenConfigAction')}
                            </Link>
                          </div>
                        ) : (
                          !isEnabled &&
                          canManageCameras && (
                            <p id={hintId} className="sr-only">
                              {t('cameraSetup.inactiveHint')}
                            </p>
                          )
                        )}
                      </li>
                    );
                  })
                )}
              </ul>
              {showLinkedCameraNotice && (
                <p
                  role="status"
                  data-testid="camera-setup-linked-notice"
                  className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-600"
                >
                  {t(
                    cameras.hasNextPage
                      ? 'cameraSetup.linkedCameraMore'
                      : 'cameraSetup.linkedCameraUnavailable',
                  )}
                </p>
              )}
              {!cameras.baseError && cameras.hasNextPage && (
                <div className="shrink-0 pt-0.5 lg:pt-1">
                  <button
                    type="button"
                    data-testid="camera-setup-load-more"
                    className={`${button} w-full`}
                    disabled={cameras.isFetching}
                    onClick={cameras.loadMore}
                  >
                    {t('cameraSetup.camerasMore')}
                  </button>
                </div>
              )}
            </div>

            <div
              data-testid="camera-setup-detail-pane"
              className="min-w-0 space-y-2.5 pb-6 sm:pb-4"
            >
              <CameraGuidedStepEvidenceGate
                selectedCamera={selectedCamera}
                policyContext={policyContext}
                enabled={!cameras.isPending && !isSelectedGateCamera}
              >
                {(stepEvidence) => (
                  <CameraSetupContextBar
                    compact
                    siteId={siteId}
                    siteCode={siteCode}
                    siteName={siteName}
                    rows={scopedRows}
                    selectedCamera={selectedCamera}
                    canManageCameras={canManageCameras}
                    catalogUnavailable={isCatalogUnavailable}
                    canOpenMonitoring={canOpenMonitoring}
                    open={open}
                    onSelectCamera={scopedRows.length > 1 ? setFocusedCameraId : undefined}
                    hasSourceTask={!isSelectedGateCamera && Boolean(sourceSetupStage)}
                    activeTask={effectiveActiveTask}
                    regionDraft={regionDraft}
                    ppeDraft={ppeDraft}
                    onSelectTask={handleSelectTask}
                    onOpenPpePolicy={
                      policyContext && selectedCamera && !isSelectedGateCamera
                        ? () => handleSelectTask('ppe', undefined, selectedCamera.id)
                        : undefined
                    }
                    statusContext={isSelectedGateCamera ? undefined : statusContext}
                    hasExternalApplyBar={Boolean(!isSelectedGateCamera && applySavedBar)}
                    diagnosticsSlot={
                      !cameras.isPending && !isSelectedGateCamera ? (
                        <CameraSetupChecklist
                          compact
                          siteId={siteId}
                          selectedCamera={selectedCamera}
                          policyContext={policyContext}
                          statusContext={statusContext}
                        />
                      ) : undefined
                    }
                    disabledStageSlot={
                      selectedCamera && !isSelectedGateCamera && isSelectedDisabled ? (
                        <div
                          data-testid="camera-setup-disabled-stage"
                          className="flex min-w-0 flex-wrap items-center justify-between gap-2"
                        >
                          <p className="min-w-0 flex-1 text-xs sm:text-sm leading-snug text-slate-800 break-words [overflow-wrap:anywhere]">
                            <span className="font-semibold text-slate-950">
                              {t('cameraSetup.disabledStageHeading')}:{' '}
                            </span>
                            {t(
                              canManageCameras
                                ? 'cameraSetup.disabledStageBody'
                                : 'cameraSetup.disabledStageReadOnlyBody',
                              {
                                name: selectedCamera.name,
                                code: selectedCamera.code,
                                version: selectedCamera.configurationVersion,
                              },
                            )}
                          </p>
                          {canManageCameras && (
                            <button
                              type="button"
                              disabled={isDraftSaving || isCatalogUnavailable}
                              className="inline-flex min-h-9 sm:min-h-8 shrink-0 items-center justify-center rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                              onClick={(event) =>
                                open('manage', selectedCamera.id, event.currentTarget)
                              }
                            >
                              {t('cameraSetup.disabledStageAction', { code: selectedCamera.code })}
                            </button>
                          )}
                        </div>
                      ) : undefined
                    }
                    stepEvidence={stepEvidence}
                    stepScrollRequest={stepScrollRequest}
                    stepBodies={
                      selectedCamera && !isSelectedGateCamera
                        ? {
                            source: sourceSetupStage ? (
                              <SourceTask
                                key={`${siteId ?? selectedCamera.siteId}:${selectedCamera.id}`}
                                visible={isSelectedDisabled || effectiveActiveTask === 'source'}
                              >
                                {sourceSetupStage}
                              </SourceTask>
                            ) : undefined,
                            regions:
                              !isSelectedDisabled && inlineRegionStage ? (
                                <div hidden={effectiveActiveTask !== 'regions'}>
                                  {inlineRegionStage}
                                </div>
                              ) : undefined,
                            regionsHasInlineFooter:
                              !isSelectedDisabled && Boolean(inlineRegionStage)
                                ? inlineRegionHasFooter
                                : false,
                            ppe:
                              policyContext &&
                              (isSelectedDisabled ||
                                effectiveActiveTask === 'ppe' ||
                                ppeDraft?.dirty ||
                                ppeDraft?.saving ||
                                ppeDraft?.hasError ||
                                (!sourceSetupStage && effectiveActiveTask === null)) ? (
                                <div
                                  hidden={
                                    !isSelectedDisabled &&
                                    effectiveActiveTask !== 'ppe' &&
                                    (Boolean(sourceSetupStage) || effectiveActiveTask !== null)
                                  }
                                  className={
                                    isSelectedDisabled
                                      ? 'border-t border-slate-200/80 bg-slate-50/40'
                                      : undefined
                                  }
                                >
                                  <CameraPpePolicyPanel
                                    onDraftStateChange={onPpeDraftChange}
                                    key={`${siteId ?? selectedCamera.siteId}:${selectedCamera.id}:${ppeReset}`}
                                    cameraId={selectedCamera.id}
                                    camera={selectedCamera}
                                    context={policyContext}
                                    statusContext={statusContext}
                                    canWrite={canManageCameras}
                                    saveDisabled={isCatalogUnavailable}
                                    embeddedInTab
                                    defaultOpen={
                                      !isSelectedDisabled &&
                                      (effectiveActiveTask === 'ppe' ||
                                        autoExpandPpeCameraId === selectedCamera.id)
                                    }
                                    onOpenChange={
                                      !isSelectedDisabled
                                        ? (isOpen) => {
                                            if (isOpen && effectiveActiveTask !== 'ppe') {
                                              handleSelectTask('ppe', undefined, selectedCamera.id);
                                            }
                                          }
                                        : undefined
                                    }
                                    onOpenReference={
                                      !isSelectedDisabled
                                        ? (trigger) => open('regions', selectedCamera.id, trigger)
                                        : undefined
                                    }
                                    onOpenApply={onOpenApply}
                                    visible={
                                      isSelectedDisabled ||
                                      effectiveActiveTask === 'ppe' ||
                                      (!sourceSetupStage && effectiveActiveTask === null)
                                    }
                                    expandSignal={activePpeExpandSignal}
                                  />
                                </div>
                              ) : undefined,
                          }
                        : undefined
                    }
                  />
                )}
              </CameraGuidedStepEvidenceGate>
              {selectedCamera && !isSelectedGateCamera && applySavedBar ? (
                <div
                  data-testid="camera-setup-apply-dock"
                  data-dock-sticky={shouldDockYieldSticky ? 'false' : 'true'}
                  className={
                    shouldDockYieldSticky
                      ? 'empty:hidden'
                      : 'sticky bottom-2 sm:bottom-3 z-20 max-h-[40vh] overflow-y-auto overscroll-contain lg:max-h-none lg:overflow-visible empty:hidden'
                  }
                >
                  {applySavedBar}
                </div>
              ) : null}
              {selectedCamera && isSelectedGateCamera ? (
                <CameraGateBoundaryCard camera={selectedCamera} siteId={siteId} />
              ) : null}
            </div>
          </div>
        )}
        {canReadCameras && !showMasterDetail && (
          <div className="mt-3 space-y-3">
            {!cameras.baseError && !canManageCameras && (
              <CameraSetupContextBar
                siteId={siteId}
                siteCode={siteCode}
                siteName={siteName}
                rows={rows}
                selectedCamera={selectedCamera}
                canManageCameras={canManageCameras}
                catalogUnavailable={isCatalogUnavailable}
                canOpenMonitoring={canOpenMonitoring}
                open={open}
                statusContext={statusContext}
              />
            )}
            {cameras.isPending && (
              <p
                role="status"
                className="rounded-xl border border-slate-200/70 bg-slate-50/60 px-4 py-3 text-sm text-slate-500"
              >
                {t('cameraSetup.loading')}
              </p>
            )}
            {cameraError}
            {cameras.settledEmpty && (
              <div
                role="status"
                data-testid="camera-setup-empty-catalog"
                className="space-y-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-5 py-6 text-center"
              >
                <p className="text-base font-semibold text-slate-900">
                  {t('cameraSetup.noCameras')}
                </p>
                <p className="mx-auto max-w-xl text-sm leading-relaxed text-slate-600">
                  {t(
                    canManageCameras
                      ? 'cameraSetup.emptyStepFlowManager'
                      : 'cameraSetup.emptyStepFlowReadOnly',
                  )}
                </p>
                {canManageCameras && (
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      className={CAMERA_BUTTON_STYLES.primary}
                      onClick={(event) => open('register', undefined, event.currentTarget)}
                    >
                      {t('cameraSetup.emptyStep2Action')}
                    </button>
                    {canWriteZones && (
                      <button
                        type="button"
                        className={CAMERA_BUTTON_STYLES.secondary}
                        onClick={(event) => open('zones', undefined, event.currentTarget)}
                      >
                        {t('cameraSetup.emptyStep1Action')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {!cameras.baseError && !cameras.isPending && (
              <details
                data-testid="camera-setup-diagnostics-disclosure"
                className="group min-w-0 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs text-slate-600"
              >
                <summary
                  data-tour-anchor="camera-setup-diagnostics"
                  className="inline-flex min-h-11 sm:min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg font-medium text-slate-600 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
                >
                  <span>{t('cameraSetup.diagnosticsDisclosure')}</span>
                  <span
                    aria-hidden="true"
                    className="text-xs text-slate-400 transition-transform duration-150 group-open:rotate-180"
                  >
                    ▾
                  </span>
                </summary>
                <div className="mt-2 border-t border-slate-200/80 pt-2.5">
                  <CameraSetupChecklist
                    compact
                    siteId={siteId}
                    selectedCamera={selectedCamera}
                    policyContext={policyContext}
                    statusContext={statusContext}
                  />
                </div>
              </details>
            )}
            {showLinkedCameraNotice && (
              <p
                role="status"
                className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600"
              >
                {t(
                  cameras.hasNextPage
                    ? 'cameraSetup.linkedCameraMore'
                    : 'cameraSetup.linkedCameraUnavailable',
                )}
              </p>
            )}
            {showPartialPageNotice && (
              <p role="status" className="text-sm text-slate-600">
                {t('cameraSetup.partial')}
              </p>
            )}
            {!cameras.baseError && cameras.hasNextPage && (
              <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  className={button}
                  disabled={cameras.isFetching}
                  onClick={cameras.loadMore}
                >
                  {t('cameraSetup.camerasMore')}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
