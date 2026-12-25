import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { IconCamera, IconCheck, IconX } from '../icons';
import {
  getOpaqueTokenNonce,
  registerCameraRegionPanelCatalog,
  type ZonePpeCameraRegionPanelProps,
} from './camera-region-panel-catalog';
import { CameraRegionList } from './CameraRegionList';
import { doesRegionNeedViewRevalidation } from './cameraRegionReferenceUtils';
import { extractRegionPolygonCoordinates } from './region-polygon-geometry';
import { CameraRegionReferenceStatusCard } from './CameraRegionReferenceControls';
import { CameraRegionSelectionControls } from './CameraRegionSelectionControls';
import { CameraZonePolicyPanel } from './CameraZonePolicyPanel';
import { regionPolygonEditorCatalog } from './region-polygon-editor-catalog';
import { useZonePpeCameraRegionPanel } from './useZonePpeCameraRegionPanel';
import { ZonePpeCameraRegionDrawer } from './ZonePpeCameraRegionDrawer';

void regionPolygonEditorCatalog;

export type { ZonePpeCameraRegionPanelProps };

registerCameraRegionPanelCatalog();

export function ZonePpeCameraRegionPanel(props: ZonePpeCameraRegionPanelProps) {
  const queries = useQueryClient();
  const internalNonce = useMemo(
    () => getOpaqueTokenNonce(queries, props.token),
    [queries, props.token],
  );
  return (
    <ZonePpeCameraRegionPanelContent
      key={JSON.stringify([
        props.apiUrl,
        props.sessionScope,
        props.siteId,
        props.credentialId,
        internalNonce,
        props.initialCameraId ?? '',
      ])}
      {...props}
      internalNonce={internalNonce}
      zones={props.zones.filter((zone) => zone.siteId === props.siteId)}
    />
  );
}

function ZonePpeCameraRegionPanelContent(
  props: ZonePpeCameraRegionPanelProps & { internalNonce: number },
) {
  registerCameraRegionPanelCatalog();
  const {
    embedded = false,
    catalogUnavailable = false,
    apiUrl,
    token,
    sessionScope,
    credentialId,
    siteId,
    tourUserId,
    onDraftStateChange,
    onDrawingActiveChange,
    onClose,
    internalNonce,
  } = props;
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const panel = useZonePpeCameraRegionPanel(props);
  const zones = panel.zones;
  const savedRegions = useRef<HTMLDivElement>(null);
  const [drawerDraft, setDrawerDraft] = useState({ dirty: false, saving: false });
  const [zonePolicyDraft, setZonePolicyDraft] = useState({ dirty: false, saving: false });
  const [pendingScopeSwitch, setPendingScopeSwitch] = useState<
    { kind: 'zone'; id: string } | { kind: 'camera'; id: string } | null
  >(null);
  const combinedDirty = drawerDraft.dirty || zonePolicyDraft.dirty;
  const combinedSaving = drawerDraft.saving || zonePolicyDraft.saving;
  useLayoutEffect(() => {
    onDraftStateChange?.({ dirty: combinedDirty, saving: combinedSaving });
  }, [combinedDirty, combinedSaving, onDraftStateChange]);
  useLayoutEffect(() => {
    onDrawingActiveChange?.(panel.isCurrentScopeActive);
    return () => {
      onDrawingActiveChange?.(false);
    };
  }, [panel.isCurrentScopeActive, onDrawingActiveChange]);
  const handleDrawerDraftChange = useCallback((state: { dirty: boolean; saving: boolean }) => {
    setDrawerDraft(state);
    if (!state.dirty) setPendingScopeSwitch(null);
  }, []);
  const handleZonePolicyDraftChange = useCallback((state: { dirty: boolean; saving: boolean }) => {
    setZonePolicyDraft(state);
    if (!state.dirty) setPendingScopeSwitch(null);
  }, []);
  const hasActiveRegionPanelDraft =
    (panel.isCurrentScopeActive && drawerDraft.dirty) || zonePolicyDraft.dirty;
  const keepDraftButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!pendingScopeSwitch || !hasActiveRegionPanelDraft) return;
    // The picker restores focus as it closes. Move it to the safe action afterwards.
    const frame = requestAnimationFrame(() => keepDraftButton.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [pendingScopeSwitch, hasActiveRegionPanelDraft]);
  const requestZoneChange = (zoneId: string) => {
    if (combinedSaving || zoneId === panel.selectedZoneId) return;
    if (hasActiveRegionPanelDraft) {
      setPendingScopeSwitch({ kind: 'zone', id: zoneId });
      return;
    }
    setPendingScopeSwitch(null);
    panel.handleZoneChange(zoneId);
  };
  const requestCameraChange = (cameraId: string) => {
    if (combinedSaving || cameraId === panel.selectedCameraId) return;
    if (embedded && props.onSelectCamera) {
      setPendingScopeSwitch(null);
      panel.handleCameraChange(cameraId);
      return;
    }
    if (hasActiveRegionPanelDraft) {
      setPendingScopeSwitch({ kind: 'camera', id: cameraId });
      return;
    }
    setPendingScopeSwitch(null);
    panel.handleCameraChange(cameraId);
  };
  const viewRevision = panel.statusCardReference?.issuedReference.viewRevision ?? null;
  const reviewRegions = panel.visibleAllCameraRegions.flatMap((region) => {
    if (
      !region.isActive ||
      !doesRegionNeedViewRevalidation(region.geometryConfirmation, viewRevision)
    )
      return [];
    const zone = zones.find((item) => item.id === region.zoneId);
    const points = extractRegionPolygonCoordinates(region.polygon);
    return zone && points ? [{ region, zone, points }] : [];
  });
  const requestBeforeDrawing =
    !panel.canStartDrawing &&
    panel.canRequestReference &&
    Boolean(panel.selectedCamera && panel.selectedZone);
  const activeLinks = panel.visibleLinkedRegions.filter((region) => region.isActive);
  const linkState = activeLinks.some((region) =>
    doesRegionNeedViewRevalidation(region.geometryConfirmation, viewRevision),
  )
    ? 'review'
    : panel.regionsInfiniteQuery.hasNextPage ||
        panel.allFetchedRegions.length < panel.regionServerTotal
      ? 'more'
      : activeLinks.length > 0
        ? 'saved'
        : panel.visibleLinkedRegions.length > 0
          ? 'inactive'
          : 'none';
  const startDrawingHintKey = panel.canStartDrawing
    ? 'regionSetup.action.startDrawingHint'
    : zones.length === 0
      ? 'regionSetup.action.hintNoZones'
      : !panel.selectedCamera
        ? 'regionSetup.action.hintNoActiveCamera'
        : panel.statusCardReference &&
            (panel.isStatusCardReferenceExpired ||
              panel.statusCardReference.configurationVersion !==
                panel.selectedCamera.configurationVersion)
          ? 'regionSetup.action.hintExpiredOrRevision'
          : 'regionSetup.action.hintNeedReference';

  const showLinkStatus =
    panel.selectedZone &&
    panel.canRequestReference &&
    !panel.isCurrentScopeActive &&
    panel.regionsInfiniteQuery.isSuccess &&
    !panel.regionsInfiniteQuery.isFetching;
  const referenceControls = (
    <CameraRegionReferenceStatusCard
      reference={panel.statusCardReference}
      isExpired={panel.isStatusCardReferenceExpired}
      expectedConfigurationVersion={panel.selectedCamera?.configurationVersion ?? null}
      isLoading={panel.configReference.isLoading}
      error={panel.configReference.error}
      canRequest={panel.canRequestReference}
      isDrawingActive={panel.isCurrentScopeActive}
      compactEmpty={embedded}
      onRequestReference={panel.handleRequestReference}
    />
  );
  const isEmptyReferenceInline =
    embedded &&
    !panel.isCurrentScopeActive &&
    !panel.statusCardReference &&
    !panel.configReference.error;
  const drawControls = (
    <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5">
      <div className="flex min-w-0 sm:flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
        <button
          type="button"
          aria-busy={panel.configReference.isLoading}
          onClick={requestBeforeDrawing ? panel.handleRequestAndDraw : panel.handleStartDrawing}
          disabled={
            (!panel.canStartDrawing && !requestBeforeDrawing) ||
            panel.configReference.isLoading ||
            Boolean(panel.pendingEditRegionId)
          }
          className="min-h-11 sm:min-h-9 w-full sm:w-auto rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-slate-800 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]"
        >
          {panel.configReference.isLoading
            ? t('regionSetup.reference.loadingBtn')
            : t(
                requestBeforeDrawing
                  ? 'regionSetup.action.requestAndDraw'
                  : 'regionSetup.action.startDrawing',
              )}
        </button>

        <span
          data-testid="region-start-drawing-hint"
          className="min-w-0 basis-full sm:basis-48 sm:flex-1 text-xs text-slate-600"
        >
          {t(requestBeforeDrawing ? 'regionSetup.action.requestAndDrawHint' : startDrawingHintKey)}
        </span>
      </div>
      {isEmptyReferenceInline && (
        <div className="self-start sm:self-center">{referenceControls}</div>
      )}
    </div>
  );
  return (
    <div
      role={embedded ? undefined : 'region'}
      aria-label={embedded ? undefined : t('regionSetup.sectionAria')}
      className={
        embedded
          ? 'space-y-3 min-w-0'
          : 'rounded-2xl border border-slate-200/80 bg-white p-6 space-y-5 min-w-0 w-full max-w-full shadow-sm'
      }
    >
      {!embedded && (
        <div className="flex items-center justify-between border-b border-slate-200/80 pb-4 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-900 flex-shrink-0">
              <IconCamera className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 break-words [overflow-wrap:anywhere]">
                {t('regionSetup.title')}
              </h3>
              <p className="text-xs text-slate-500 break-words [overflow-wrap:anywhere] mt-0.5">
                {t('regionSetup.subtitle')}
              </p>
            </div>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t('regionSetup.closeAria')}
              className="rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-800 transition-colors cursor-pointer flex-shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              <IconX className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {panel.successFeedback && (
        <div
          role="status"
          data-testid="region-saved-feedback"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-2 min-w-0 w-full"
        >
          <div className="flex items-start gap-2 min-w-0">
            <IconCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold break-words">{panel.successFeedback}</p>
              {panel.savedRegionInfo && (
                <p className="text-emerald-800 break-words">
                  {t('regionSetup.feedback.reloadHint', {
                    configVersion: panel.savedRegionInfo.configurationVersion,
                  })}
                </p>
              )}
            </div>
          </div>
          {panel.savedRegionInfo && (panel.canRequestReference || props.onOpenApply) && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {props.onOpenApply && reviewRegions.length === 0 && (
                <button
                  type="button"
                  data-testid="region-saved-jump-to-apply"
                  onClick={props.onOpenApply}
                  className="min-h-11 sm:min-h-9 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 transition-colors cursor-pointer"
                >
                  {t('regionSetup.feedback.jumpToApplyBtn')}
                </button>
              )}
              {panel.canRequestReference && (
                <button
                  type="button"
                  data-testid="region-saved-reload-reference"
                  disabled={panel.configReference.isLoading}
                  onClick={panel.handleRequestReference}
                  className="min-h-11 sm:min-h-9 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {t('regionSetup.feedback.reloadReferenceBtn', {
                    configVersion: panel.savedRegionInfo.configurationVersion,
                  })}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {!embedded && (
        <CameraRegionSelectionControls
          zones={zones}
          selectedZoneId={panel.selectedZoneId}
          onZoneChange={requestZoneChange}
          selectedCameraId={panel.selectedCameraId}
          onCameraChange={requestCameraChange}
          allFetchedCameras={panel.allFetchedCameras}
          visibleActiveCameras={panel.visibleActiveCameras}
          cameraServerTotal={panel.cameraServerTotal}
          isCamerasInitialLoading={panel.isCamerasInitialLoading}
          cameraError={panel.cameraError}
          isCameraBaseError={panel.isCameraBaseError}
          isTransientNextCameraError={panel.isTransientNextCameraError}
          isFetchingCameras={panel.camerasInfiniteQuery.isFetching}
          hasNextCameraPage={Boolean(panel.camerasInfiniteQuery.hasNextPage)}
          isSaving={combinedSaving}
          onRetryInitialCameras={() => {
            if (panel.camerasInfiniteQuery.isFetching) return;
            void panel.camerasInfiniteQuery.refetch({ cancelRefetch: false });
          }}
          onFetchNextCameras={() => {
            if (panel.camerasInfiniteQuery.isFetching) return;
            void panel.camerasInfiniteQuery.fetchNextPage({ cancelRefetch: false });
          }}
        />
      )}

      {pendingScopeSwitch && hasActiveRegionPanelDraft && (
        <div
          role="alert"
          data-testid="region-scope-discard-prompt"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
        >
          <span className="font-medium">{t('regionSetup.drawer.discardPrompt')}</span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={combinedSaving}
              ref={keepDraftButton}
              onClick={() => {
                setPendingScopeSwitch(null);
                document.getElementById(`select-${pendingScopeSwitch.kind}-link`)?.focus();
              }}
              className="rounded-lg border border-slate-300 bg-white min-h-11 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {t('regionSetup.drawer.keepEditing')}
            </button>
            <button
              type="button"
              disabled={combinedSaving}
              onClick={() => {
                const target = pendingScopeSwitch;
                setPendingScopeSwitch(null);
                if (target.kind === 'zone') {
                  setDrawerDraft({ dirty: false, saving: false });
                  setZonePolicyDraft({ dirty: false, saving: false });
                  onDraftStateChange?.({ dirty: false, saving: false });
                  panel.handleZoneChange(target.id);
                  return;
                }
                if (panel.handleCameraChange(target.id)) {
                  setDrawerDraft({ dirty: false, saving: false });
                  setZonePolicyDraft({ dirty: false, saving: false });
                  onDraftStateChange?.({ dirty: false, saving: false });
                }
              }}
              className="rounded-lg bg-rose-600 min-h-11 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-700 cursor-pointer"
            >
              {t('regionSetup.drawer.confirmDiscard')}
            </button>
          </div>
        </div>
      )}

      <div
        data-testid="region-observation-section"
        className={embedded ? 'min-w-0 divide-y divide-slate-200/80' : 'min-w-0 space-y-3'}
      >
        {embedded && !panel.isCurrentScopeActive ? (
          <div data-testid="region-action-area" className="min-w-0 space-y-2.5 pb-3.5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0 flex-1 sm:max-w-md">
                <CameraRegionSelectionControls
                  zones={zones}
                  selectedZoneId={panel.selectedZoneId}
                  onZoneChange={requestZoneChange}
                  selectedCameraId={panel.selectedCameraId}
                  onCameraChange={requestCameraChange}
                  allFetchedCameras={panel.allFetchedCameras}
                  visibleActiveCameras={panel.visibleActiveCameras}
                  cameraServerTotal={panel.cameraServerTotal}
                  isCamerasInitialLoading={panel.isCamerasInitialLoading}
                  cameraError={panel.cameraError}
                  isCameraBaseError={panel.isCameraBaseError}
                  isTransientNextCameraError={panel.isTransientNextCameraError}
                  isFetchingCameras={panel.camerasInfiniteQuery.isFetching}
                  hasNextCameraPage={Boolean(panel.camerasInfiniteQuery.hasNextPage)}
                  isSaving={combinedSaving}
                  hideCameraSelector
                  hideZoneTechnicalDetails
                  onRetryInitialCameras={() => {
                    if (panel.camerasInfiniteQuery.isFetching) return;
                    void panel.camerasInfiniteQuery.refetch({ cancelRefetch: false });
                  }}
                  onFetchNextCameras={() => {
                    if (panel.camerasInfiniteQuery.isFetching) return;
                    void panel.camerasInfiniteQuery.fetchNextPage({ cancelRefetch: false });
                  }}
                />
              </div>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:justify-end">
                {isEmptyReferenceInline && referenceControls}
                <button
                  type="button"
                  aria-busy={panel.configReference.isLoading}
                  onClick={
                    requestBeforeDrawing ? panel.handleRequestAndDraw : panel.handleStartDrawing
                  }
                  disabled={
                    (!panel.canStartDrawing && !requestBeforeDrawing) ||
                    panel.configReference.isLoading ||
                    Boolean(panel.pendingEditRegionId)
                  }
                  className={`${
                    isEmptyReferenceInline ? 'w-full sm:w-auto' : 'col-span-2 w-full sm:w-auto'
                  } min-h-11 sm:min-h-10 shrink-0 rounded-xl bg-[#0F172A] px-3 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-slate-800 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]`}
                >
                  {panel.configReference.isLoading
                    ? t('regionSetup.reference.loadingBtn')
                    : t(
                        requestBeforeDrawing
                          ? 'regionSetup.action.requestAndDraw'
                          : 'regionSetup.action.startDrawing',
                      )}
                </button>
              </div>
            </div>
            {(zones.length === 0 || !panel.selectedCamera) && (
              <p data-testid="region-start-drawing-hint" className="text-xs text-slate-600">
                {t(startDrawingHintKey)}
              </p>
            )}
            {showLinkStatus && panel.selectedZone && linkState !== 'saved' && (
              <div
                data-testid="region-link-next"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-950"
              >
                <p
                  role="status"
                  className="flex min-w-0 flex-1 basis-56 items-center gap-1.5 [overflow-wrap:anywhere]"
                >
                  <span>
                    {t(`regionSetup.link.${linkState}`, {
                      zone: panel.selectedZone.name,
                      total: activeLinks.length,
                    })}
                  </span>
                </p>
                {linkState !== 'none' && (
                  <button
                    type="button"
                    className="min-h-11 sm:min-h-8 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer"
                    onClick={() => {
                      savedRegions.current?.focus({ preventScroll: true });
                      savedRegions.current?.scrollIntoView?.({ block: 'start' });
                    }}
                  >
                    {t('regionSetup.link.list')}
                  </button>
                )}
              </div>
            )}
            {!isEmptyReferenceInline && referenceControls}
          </div>
        ) : embedded && panel.isCurrentScopeActive ? (
          <div className="pb-3">
            <CameraRegionSelectionControls
              zones={zones}
              selectedZoneId={panel.selectedZoneId}
              onZoneChange={requestZoneChange}
              selectedCameraId={panel.selectedCameraId}
              onCameraChange={requestCameraChange}
              allFetchedCameras={panel.allFetchedCameras}
              visibleActiveCameras={panel.visibleActiveCameras}
              cameraServerTotal={panel.cameraServerTotal}
              isCamerasInitialLoading={panel.isCamerasInitialLoading}
              cameraError={panel.cameraError}
              isCameraBaseError={panel.isCameraBaseError}
              isTransientNextCameraError={panel.isTransientNextCameraError}
              isFetchingCameras={panel.camerasInfiniteQuery.isFetching}
              hasNextCameraPage={Boolean(panel.camerasInfiniteQuery.hasNextPage)}
              isSaving={combinedSaving}
              hideCameraSelector
              hideZoneTechnicalDetails
              onRetryInitialCameras={() => {
                if (panel.camerasInfiniteQuery.isFetching) return;
                void panel.camerasInfiniteQuery.refetch({ cancelRefetch: false });
              }}
              onFetchNextCameras={() => {
                if (panel.camerasInfiniteQuery.isFetching) return;
                void panel.camerasInfiniteQuery.fetchNextPage({ cancelRefetch: false });
              }}
            />
          </div>
        ) : (
          !panel.isCurrentScopeActive && (
            <div
              data-testid="region-action-area"
              className="min-w-0 space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/55 p-3"
            >
              {showLinkStatus && panel.selectedZone && (
                <div
                  data-testid="region-link-next"
                  className={`flex flex-wrap items-center justify-between gap-2 text-xs ${
                    linkState === 'saved'
                      ? 'text-slate-600'
                      : 'rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-950'
                  }`}
                >
                  <p
                    role="status"
                    className="flex min-w-0 flex-1 basis-56 items-center gap-1.5 [overflow-wrap:anywhere]"
                  >
                    {linkState === 'saved' && (
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
                      />
                    )}
                    <span>
                      {t(`regionSetup.link.${linkState}`, {
                        zone: panel.selectedZone.name,
                        total: activeLinks.length,
                      })}
                    </span>
                  </p>
                  {linkState !== 'none' && (
                    <button
                      type="button"
                      className={
                        linkState === 'saved'
                          ? 'inline-flex min-h-11 sm:min-h-6 items-center rounded-md px-1.5 py-0.5 text-xs font-medium text-slate-600 underline decoration-slate-300 underline-offset-4 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer'
                          : 'min-h-11 sm:min-h-8 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer'
                      }
                      onClick={() => {
                        savedRegions.current?.focus({ preventScroll: true });
                        savedRegions.current?.scrollIntoView?.({ block: 'start' });
                      }}
                    >
                      {t('regionSetup.link.list')}
                    </button>
                  )}
                </div>
              )}

              {drawControls}

              {!isEmptyReferenceInline && referenceControls}
            </div>
          )
        )}

        {panel.editInterrupted && (
          <p
            role="alert"
            className={embedded ? 'px-3.5 py-2.5 text-sm text-amber-900' : 'text-sm text-amber-900'}
          >
            {t('regionSetup.review.interrupted')}
          </p>
        )}
        {!panel.isCurrentScopeActive && panel.canRequestReference && reviewRegions.length > 0 && (
          <section
            aria-label={t('regionSetup.review.title')}
            className={
              embedded
                ? 'bg-amber-50/80 px-3.5 py-3 text-sm text-amber-950'
                : 'rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950'
            }
          >
            <h3 className="font-semibold">
              {t('regionSetup.review.title')} ({reviewRegions.length})
            </h3>
            <p className="mt-1">{t('regionSetup.review.hint')}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {reviewRegions.map(({ region, zone, points }, index) => (
                <button
                  key={region.id}
                  type="button"
                  className="min-h-11 max-w-full break-words rounded-lg border border-amber-600 bg-white px-3 py-2 font-semibold hover:bg-amber-100 disabled:opacity-60"
                  disabled={
                    drawerDraft.dirty ||
                    drawerDraft.saving ||
                    panel.configReference.isLoading ||
                    panel.regionsInfiniteQuery.isFetching
                  }
                  onClick={() => panel.handleEditSavedRegion(region, points)}
                >
                  {panel.pendingEditRegionId === region.id && panel.configReference.isLoading
                    ? t('regionSetup.list.loadingReferenceForEdit')
                    : t('regionSetup.review.action', { zone: zone.name, index: index + 1 })}
                </button>
              ))}
            </div>
            {panel.regionsInfiniteQuery.hasNextPage && <p>{t('regionSetup.review.more')}</p>}
          </section>
        )}

        {(panel.activeMutationScopeError || panel.isCurrentScopeActive) && (
          <div
            className={
              embedded
                ? panel.isCurrentScopeActive
                  ? 'space-y-2.5 py-3'
                  : 'space-y-3 py-3'
                : panel.isCurrentScopeActive
                  ? 'space-y-2.5'
                  : 'space-y-3'
            }
          >
            {panel.activeMutationScopeError && (
              <p
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
              >
                {t(
                  panel.activeMutationScopeError.status === 401
                    ? 'regionSetup.error.401'
                    : panel.activeMutationScopeError.status === 403
                      ? 'regionSetup.error.403'
                      : 'regionSetup.reference.error.404',
                )}
              </p>
            )}

            {panel.isCurrentScopeActive && referenceControls}

            {panel.isCurrentScopeActive &&
              panel.drawingScope &&
              panel.selectedCamera &&
              panel.selectedZone && (
                <ZonePpeCameraRegionDrawer
                  key={`${apiUrl}:${sessionScope}:${internalNonce}:${siteId}:${panel.selectedCameraId}:${panel.selectedZoneId}:${panel.drawingScope.editingRegion?.id ?? 'new'}`}
                  apiUrl={apiUrl}
                  client={panel.client}
                  token={token}
                  sessionScope={sessionScope}
                  credentialId={credentialId}
                  internalNonce={internalNonce}
                  siteId={siteId}
                  selectedCamera={panel.selectedCamera}
                  selectedZone={panel.selectedZone}
                  frozenReference={panel.drawingScope.reference}
                  candidateReference={panel.candidateReference}
                  editingRegion={panel.drawingScope.editingRegion}
                  tourUserId={tourUserId}
                  lastSavedDraft={panel.lastSavedDraft}
                  saveDisabled={catalogUnavailable}
                  isLoadingReference={panel.configReference.isLoading}
                  onRequestFreshReference={panel.handleRequestReference}
                  onAcceptCandidateReference={panel.handleAcceptCandidateReference}
                  onScopeRevoked={panel.handleScopeRevoked}
                  onCancelCandidateReview={panel.handleCancelCandidateReview}
                  onSaveSuccess={panel.handleSaveSuccess}
                  onDraftStateChange={handleDrawerDraftChange}
                  onClose={() => {
                    setPendingScopeSwitch(null);
                    setDrawerDraft({ dirty: false, saving: false });
                    onDraftStateChange?.({ dirty: false, saving: false });
                    panel.handleCloseDrawer();
                  }}
                />
              )}
          </div>
        )}

        <div
          ref={savedRegions}
          tabIndex={-1}
          role="group"
          aria-label={t('regionSetup.list.heading')}
          className={
            embedded
              ? 'scroll-mt-24 py-3 focus-visible:outline-2 focus-visible:outline-offset-2'
              : 'scroll-mt-24 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2'
          }
        >
          <CameraRegionList
            embeddedInSection={embedded}
            selectedCameraId={panel.selectedCameraId}
            selectedZone={panel.selectedZone}
            zones={zones}
            currentViewRevision={viewRevision}
            isCameraBaseError={panel.isCameraBaseError}
            isLoadingCameras={panel.camerasInfiniteQuery.isLoading}
            allFetchedRegions={panel.allFetchedRegions}
            allCameraRegions={panel.visibleAllCameraRegions}
            visibleLinkedRegions={panel.visibleLinkedRegions}
            regionServerTotal={panel.regionServerTotal}
            isRegionsInitialLoading={panel.isRegionsInitialLoading}
            regionError={panel.regionError}
            isRegionBaseError={panel.isRegionBaseError}
            isTransientNextRegionError={panel.isTransientNextRegionError}
            isFetchingRegions={panel.regionsInfiniteQuery.isFetching}
            hasNextRegionPage={Boolean(panel.regionsInfiniteQuery.hasNextPage)}
            canStartDrawing={panel.canStartDrawing}
            canRequestReference={panel.canRequestReference}
            isLoadingReference={panel.configReference.isLoading}
            pendingEditRegionId={panel.pendingEditRegionId}
            isCurrentScopeActive={panel.isCurrentScopeActive}
            onStartEditingRegion={panel.handleStartEditingRegion}
            onEditSavedRegion={panel.handleEditSavedRegion}
            onRetryInitialRegions={() => {
              if (panel.regionsInfiniteQuery.isFetching) return;
              void panel.regionsInfiniteQuery.refetch({ cancelRefetch: false });
            }}
            onFetchNextRegions={() => {
              if (panel.regionsInfiniteQuery.isFetching) return;
              void panel.regionsInfiniteQuery.fetchNextPage({ cancelRefetch: false });
            }}
          />
        </div>
      </div>

      <CameraZonePolicyPanel
        key={`${siteId}:${panel.selectedZoneId}`}
        client={panel.client}
        token={token}
        siteId={siteId}
        cameraId={panel.selectedCameraId || undefined}
        zone={panel.selectedZone}
        disabled={drawerDraft.saving || drawerDraft.dirty || catalogUnavailable}
        credentialNonce={internalNonce}
        onSaved={panel.handleZoneSaved}
        onDraftStateChange={handleZonePolicyDraftChange}
        onUnauthorized={props.onUnauthorized}
      />
    </div>
  );
}
