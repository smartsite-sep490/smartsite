import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { CameraApplySavedBar } from './CameraApplySavedBar';
import { useCameraDraftNavigation } from './useCameraDraftNavigation';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import type { CameraStepScrollRequest, CameraWorkspaceTask } from './CameraSetupContextPanel';
import { useCameraSourceResumeController } from './useCameraSourceResumeController';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { browserCameraUplinkClient } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import type { SharedSession } from '../../types/shared-session';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { getOpaqueTokenNonce, getZonePpeScopeKey } from '../ppe/zone-ppe-scope';
import { registerZonePpeDialogCopy } from '../ppe/zone-ppe-dialog-copy';
import { ZonePpeSetupDialog } from '../ppe/ZonePpeSetupDialog';
import { ZonePpeSetupPanel, type ZonePpeSetupPanelProps } from '../ppe/ZonePpeSetupPanel';
import { CameraDiscardBanner } from './CameraDialogPrimitives';
import { CAMERA_BUTTON_STYLES } from './camera-dialog-styles';
import { buildCameraSelectionSearch } from './camera-navigation';
import { sanitizeSafetyQueryId } from '../safety-episodes/safetyUrlParams';
import { invalidateScopedRegionCaches } from './camera-setup-cache';
import './camera-setup-catalog-copy';
import './camera-setup-workspace-copy';
import { CameraManagementDialog } from './CameraManagementDialog';
import { CameraRegistrationDialog } from './CameraRegistrationDialog';
import { CameraSetupCatalog } from './CameraSetupCatalog';
import type { PolicyDraftState } from './CameraPpePolicyPanel';
import { CameraSetupTour } from './CameraSetupTour';
import {
  CameraSetupWorkflow,
  type CameraSetupOpenHandler,
  type CameraSetupOpenKind,
} from './CameraSetupWorkflow';
import { useCameraSetupWorkspace } from './useCameraSetupWorkspace';

registerZonePpeDialogCopy();

const button = CAMERA_BUTTON_STYLES.secondary;

const WORKSPACE_TABBABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isElementVisibleInRoot(el: HTMLElement, root: HTMLElement): boolean {
  if (!el.isConnected || !root.contains(el)) return false;
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  for (let node: HTMLElement | null = el; node && node !== root; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function isFocusableInWorkspace(
  el: HTMLElement | null,
  root: HTMLElement | null,
): el is HTMLElement {
  if (!el || !root || !isElementVisibleInRoot(el, root)) return false;
  if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  return el.tabIndex >= 0 || el.hasAttribute('tabindex');
}

function findFirstFocusableInContainer(
  container: HTMLElement,
  root: HTMLElement,
  selector: string,
): HTMLElement | null {
  for (const candidate of container.querySelectorAll<HTMLElement>(selector)) {
    if (isFocusableInWorkspace(candidate, root)) return candidate;
  }
  return null;
}

function findWorkspaceFallbackFocusTarget(
  root: HTMLElement,
  options: {
    inlineRegionStage: HTMLElement | null;
    isInlineRegionsOpen: boolean;
    hasDirtyPpeDraft: boolean;
  },
): HTMLElement | null {
  const { inlineRegionStage, isInlineRegionsOpen, hasDirtyPpeDraft } = options;
  if (isInlineRegionsOpen && inlineRegionStage && root.contains(inlineRegionStage)) {
    return (
      findFirstFocusableInContainer(
        inlineRegionStage,
        root,
        '[role="alert"][tabindex="-1"], p[tabindex="-1"], h4[tabindex="-1"]',
      ) ?? findFirstFocusableInContainer(inlineRegionStage, root, WORKSPACE_TABBABLE_SELECTOR)
    );
  }
  if (hasDirtyPpeDraft) {
    return (
      findFirstFocusableInContainer(root, root, '[role="alert"][tabindex="-1"]') ??
      findFirstFocusableInContainer(root, root, 'h4[tabindex="-1"]') ??
      findFirstFocusableInContainer(root, root, WORKSPACE_TABBABLE_SELECTOR)
    );
  }
  return findFirstFocusableInContainer(root, root, WORKSPACE_TABBABLE_SELECTOR);
}

function useWorkspaceDiscardFocus({
  hasPendingExit,
  isInlineRegionsOpen,
  hasDirtyPpeDraft,
}: {
  hasPendingExit: boolean;
  isInlineRegionsOpen: boolean;
  hasDirtyPpeDraft: boolean;
}) {
  const workspaceRootRef = useRef<HTMLDivElement>(null);
  const inlineRegionStageRef = useRef<HTMLElement>(null);
  const discardReturnFocusRef = useRef<HTMLElement | null>(null);
  const [restoreSeq, setRestoreSeq] = useState(0);
  const handledRestoreSeqRef = useRef(0);

  const attachInlineRegionStage = useCallback((node: HTMLElement | null) => {
    inlineRegionStageRef.current = node;
  }, []);

  const rememberOrigin = useCallback((explicitTrigger?: HTMLElement | null) => {
    const root = workspaceRootRef.current;
    if (!root) return;
    if (explicitTrigger && explicitTrigger.isConnected && root.contains(explicitTrigger)) {
      discardReturnFocusRef.current = explicitTrigger;
      return;
    }
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (active && active.isConnected && root.contains(active)) {
      discardReturnFocusRef.current = active;
      return;
    }
    discardReturnFocusRef.current = null;
  }, []);

  const captureFromBanner = useCallback((previousFocus: HTMLElement | null) => {
    const root = workspaceRootRef.current;
    if (
      !discardReturnFocusRef.current &&
      root &&
      previousFocus &&
      previousFocus.isConnected &&
      root.contains(previousFocus)
    ) {
      discardReturnFocusRef.current = previousFocus;
    }
  }, []);

  const clearOrigin = useCallback(() => {
    discardReturnFocusRef.current = null;
  }, []);

  const requestRestore = useCallback(() => {
    setRestoreSeq((seq) => seq + 1);
  }, []);

  useEffect(() => {
    if (hasPendingExit) return;
    if (restoreSeq === 0 || restoreSeq === handledRestoreSeqRef.current) {
      discardReturnFocusRef.current = null;
      return;
    }
    handledRestoreSeqRef.current = restoreSeq;
    const root = workspaceRootRef.current;
    const origin = discardReturnFocusRef.current;
    discardReturnFocusRef.current = null;
    if (!root) return;
    const target =
      (isFocusableInWorkspace(origin, root) ? origin : null) ??
      findWorkspaceFallbackFocusTarget(root, {
        inlineRegionStage: inlineRegionStageRef.current,
        isInlineRegionsOpen,
        hasDirtyPpeDraft,
      });
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'nearest' });
  }, [restoreSeq, hasPendingExit, isInlineRegionsOpen, hasDirtyPpeDraft]);

  return {
    workspaceRootRef,
    inlineRegionStageRef,
    attachInlineRegionStage,
    rememberOrigin,
    captureFromBanner,
    clearOrigin,
    requestRestore,
  };
}

export type CameraSetupViewProps = { apiUrl: string; sharedSession: SharedSession | null };

export function CameraSetupView({ apiUrl, sharedSession }: CameraSetupViewProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const cache = useQueryClient();
  if (!sharedSession?.accessToken || !sharedSession.sessionScope)
    return <p role="status">{t('cameraSetup.session')}</p>;
  const roles = sharedSession.user.roleAssignments;
  const allowed =
    !sharedSession.user.mustChangePassword &&
    roles.some((role) => role.role === 'SITE_MANAGER' && role.siteId !== null);
  if (!allowed) return <p role="alert">{t('cameraSetup.denied')}</p>;
  const key = JSON.stringify([
    apiUrl,
    sharedSession.sessionScope,
    sharedSession.user.id,
    getOpaqueTokenNonce(cache, sharedSession.accessToken),
    roles,
  ]);
  return <SetupWorkspace key={key} apiUrl={apiUrl} session={sharedSession} />;
}

function SetupWorkspace({ apiUrl, session }: { apiUrl: string; session: SharedSession }) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [inlineRegionDraft, setInlineRegionDraft] = useState({ dirty: false, saving: false });
  const [ppeDraftState, setPpeDraftState] = useState<{
    scopeKey: string;
    state: PolicyDraftState;
  } | null>(null);
  const ppeDraftSiteId =
    ppeDraftState &&
    (ppeDraftState.state.dirty || ppeDraftState.state.saving || ppeDraftState.state.hasError)
      ? ppeDraftState.scopeKey.slice(0, Math.max(0, ppeDraftState.scopeKey.indexOf(':'))) || null
      : null;
  const {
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
  } = useCameraSetupWorkspace(apiUrl, session, {
    hasRegionDraft: inlineRegionDraft.dirty || inlineRegionDraft.saving,
    ppeDraftSiteId,
  });

  const requestedCameraId = params.get('cameraId');
  const requestedAction = params.get('action');
  const requestedRegionId = params.get('regionId') ?? undefined;
  const requestedZoneId = sanitizeSafetyQueryId(params.get('zoneId')) ?? undefined;
  const autoOpenedActionRef = useRef<string | null>(null);
  const [focusSelection, setFocusSelection] = useState<{
    siteId: string;
    requestedId: string | null;
    cameraId: string;
  } | null>(null);
  const [taskSelection, setTaskSelection] = useState<{
    scopeKey: string;
    task: CameraWorkspaceTask;
  } | null>(null);
  const [ppeExpandRequest, setPpeExpandRequest] = useState<{
    siteId: string;
    cameraId: string;
    seq: number;
  } | null>(null);
  const [stepScrollRequest, setStepScrollRequest] = useState<CameraStepScrollRequest | null>(null);
  const requestStepScroll = useCallback((cameraId: string, task: CameraWorkspaceTask) => {
    setStepScrollRequest((prev) => ({
      cameraId,
      task,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, []);
  const [ppeReset, setPpeReset] = useState(0);
  const [inlineRegionDrawingActive, setInlineRegionDrawingActive] = useState(false);
  const focusedCameraId =
    site && focusSelection?.siteId === site.id && focusSelection.requestedId === requestedCameraId
      ? focusSelection.cameraId
      : null;
  const siteRows = site ? rows.filter((row) => row.siteId === site.id) : rows;
  const matchedRequestedCamera = requestedCameraId
    ? (siteRows.find((row) => row.id === requestedCameraId) ?? null)
    : null;
  const catalogSelectedCamera =
    (focusedCameraId ? siteRows.find((row) => row.id === focusedCameraId) : undefined) ??
    matchedRequestedCamera ??
    siteRows.find((row) => row.type === 'ZONE' && row.status === 'ACTIVE') ??
    siteRows.find((row) => row.type === 'ZONE') ??
    siteRows[0] ??
    null;
  const isSelectedZoneCamera = catalogSelectedCamera?.type === 'ZONE';
  const activePpeScopeKey =
    site && catalogSelectedCamera && catalogSelectedCamera.type !== 'GATE'
      ? `${site.id}:${catalogSelectedCamera.id}`
      : null;
  const ppeDraft: PolicyDraftState =
    activePpeScopeKey && ppeDraftState?.scopeKey === activePpeScopeKey
      ? ppeDraftState.state
      : { dirty: false, saving: false, hasError: false };
  const [pendingInlineExit, setPendingInlineExit] = useState<
    | { kind: 'close' }
    | { kind: 'focus'; cameraId: string }
    | { kind: 'site'; siteId: string }
    | { kind: 'navigate'; to: string }
    | { kind: 'task'; task: 'source' | 'ppe'; cameraId?: string }
    | {
        kind: 'open';
        openKind: CameraSetupOpenKind;
        cameraId?: string;
        trigger?: HTMLButtonElement | null;
      }
    | null
  >(null);
  const [parkedRegion, setParkedRegion] = useState<string | null>(null);
  const [prevRequestedAction, setPrevRequestedAction] = useState(requestedAction);
  if (prevRequestedAction !== requestedAction) {
    setPrevRequestedAction(requestedAction);
    if (requestedAction === 'regions' && parkedRegion !== null) {
      setParkedRegion(null);
    }
  }
  const hasRegionEditor = Boolean(site && activeDialog?.kind === 'regions' && canManageCameras);
  const isInlineRegionsOpen = hasRegionEditor && activeDialog?.cameraId !== parkedRegion;
  const hasEditor = hasRegionEditor || ppeDraft.dirty || ppeDraft.saving;
  const editorDraft = {
    dirty: ppeDraft.dirty || (hasRegionEditor && inlineRegionDraft.dirty),
    saving: ppeDraft.saving || (hasRegionEditor && inlineRegionDraft.saving),
  };
  const navigation = useCameraDraftNavigation(editorDraft);
  const blockedRoute =
    navigation?.state === 'blocked' && editorDraft.dirty && !editorDraft.saving ? navigation : null;
  const isHardCatalogFailure =
    (sites.baseError && !preserveSiteForDraft) || (cameras.baseError && !preserveCamerasForDraft);
  if (
    isHardCatalogFailure &&
    (pendingInlineExit !== null ||
      parkedRegion !== null ||
      ppeExpandRequest !== null ||
      stepScrollRequest !== null)
  ) {
    if (pendingInlineExit !== null) setPendingInlineExit(null);
    if (parkedRegion !== null) setParkedRegion(null);
    if (ppeExpandRequest !== null) setPpeExpandRequest(null);
    if (stepScrollRequest !== null) setStepScrollRequest(null);
  } else if (!hasEditor && pendingInlineExit !== null) {
    setPendingInlineExit(null);
  }
  const effectivePendingInlineExit =
    hasEditor && editorDraft.dirty && !editorDraft.saving
      ? (blockedRoute ?? pendingInlineExit)
      : null;
  const handlePpeDraft = useCallback(
    (state: PolicyDraftState) => {
      const scopeKey = state.scopeKey ?? '';
      if (!state.dirty && !state.saving && !state.hasError) {
        setPpeDraftState((prev) => (!prev || prev.scopeKey === scopeKey ? null : prev));
        return;
      }
      setPpeDraftState({ scopeKey, state });
      if (state.saving) setPendingInlineExit(null);
    },
    [setPendingInlineExit],
  );
  const {
    workspaceRootRef,
    inlineRegionStageRef,
    attachInlineRegionStage: handleInlineRegionStageElement,
    rememberOrigin: rememberDiscardOrigin,
    captureFromBanner: captureDiscardFocusFromBanner,
    clearOrigin: clearDiscardOrigin,
    requestRestore: requestRestoreEditorFocus,
  } = useWorkspaceDiscardFocus({
    hasPendingExit: Boolean(effectivePendingInlineExit),
    isInlineRegionsOpen,
    hasDirtyPpeDraft: ppeDraft.dirty,
  });
  const keepEditing = () => {
    blockedRoute?.reset();
    setPendingInlineExit(null);
    setStepScrollRequest(null);
    requestRestoreEditorFocus();
  };

  const invalidateRegionSetupCaches = (targetSiteId: string) => {
    void cache.invalidateQueries({ queryKey: [...key, 'ppe-policy'] });
    void cache.invalidateQueries({ queryKey: [...key, targetSiteId] });
  };

  const applyCameraFocusSwitch = (cameraId: string) => {
    if (!site) return;
    setParkedRegion(null);
    setCreatedFocusRequest(null);
    const switchingCamera = cameraId !== catalogSelectedCamera?.id;
    if (switchingCamera) {
      setPpeExpandRequest(null);
      setStepScrollRequest(null);
    }
    setPendingInlineExit(null);
    setFocusSelection({
      siteId: site.id,
      requestedId: cameraId,
      cameraId,
    });
    if (isInlineRegionsOpen) {
      const nextCam = rows.find((row) => row.id === cameraId);
      if (nextCam?.status === 'INACTIVE' || nextCam?.type === 'GATE') {
        invalidateRegionSetupCaches(site.id);
        close();
        syncCameraSelection(cameraId, true);
      } else if (
        nextCam?.status === 'ACTIVE' &&
        nextCam.type === 'ZONE' &&
        cameraId !== activeDialog?.cameraId
      ) {
        open('regions', cameraId);
      } else if (!nextCam && cameraId !== activeDialog?.cameraId) {
        syncActiveRegionCameraParam(cameraId, true);
      } else {
        syncCameraSelection(cameraId, switchingCamera);
      }
      return;
    }
    if (activeDialog?.kind === 'regions') {
      invalidateRegionSetupCaches(site.id);
      close();
      syncCameraSelection(cameraId, true);
      return;
    }
    syncCameraSelection(cameraId, switchingCamera);
  };

  const guardedSelectSite = (nextSiteId: string, trigger?: HTMLElement | null) => {
    if (!nextSiteId || nextSiteId === site?.id) return;
    if (hasEditor) {
      if (editorDraft.saving) return;
      if (editorDraft.dirty) {
        rememberDiscardOrigin(trigger);
        // Let the data router own this transition so one confirmation can resume it.
        if (navigation) {
          void navigate({
            search: buildCameraSelectionSearch('', { siteId: nextSiteId }).toString(),
          });
          return;
        }
        setPendingInlineExit({ kind: 'site', siteId: nextSiteId });
        return;
      }
      if (site) invalidateRegionSetupCaches(site.id);
    }
    setParkedRegion(null);
    setPendingInlineExit(null);
    setFocusSelection(null);
    setTaskSelection(null);
    setPpeExpandRequest(null);
    setStepScrollRequest(null);
    setPpeDraftState(null);
    setCreatedFocusRequest(null);
    selectSite(nextSiteId);
  };

  const guardedOpen: CameraSetupOpenHandler = (openKind, cameraId, trigger) => {
    if (!site) return;
    if (openKind !== 'regions' && (sites.baseError || cameras.baseError)) {
      return;
    }
    const targetCamera = cameraId ? rows.find((row) => row.id === cameraId) : undefined;
    if (
      targetCamera &&
      ((openKind === 'regions' &&
        (targetCamera.type === 'GATE' || targetCamera.status !== 'ACTIVE')) ||
        (openKind === 'manage' && targetCamera.type === 'GATE'))
    ) {
      return;
    }
    if (hasEditor) {
      if (editorDraft.saving) return;
      if (openKind === 'regions' && cameraId && cameraId === catalogSelectedCamera?.id) {
        setParkedRegion(null);
        requestStepScroll(cameraId, 'regions');
        if (!hasRegionEditor) open('regions', cameraId, trigger);
        else syncCameraSelection(cameraId, true, 'regions');
        return;
      }
      if (editorDraft.dirty) {
        rememberDiscardOrigin(trigger);
        setPendingInlineExit({ kind: 'open', openKind, cameraId, trigger });
        return;
      }
      if (openKind !== 'regions') {
        setParkedRegion(null);
        invalidateRegionSetupCaches(site.id);
      }
    }
    setPendingInlineExit(null);
    if (openKind === 'regions' && cameraId) {
      requestStepScroll(cameraId, 'regions');
    }
    open(openKind, cameraId, trigger);
  };

  const closeInlineRegionsAndRestore = (targetCameraId?: string) => {
    if (!site) return;
    setParkedRegion(null);
    invalidateRegionSetupCaches(site.id);
    close();
    const restoredCameraId = targetCameraId ?? catalogSelectedCamera?.id;
    const restoredCamera = restoredCameraId
      ? rows.find((row) => row.id === restoredCameraId)
      : undefined;
    if (
      (ppeDraft.dirty || ppeDraft.hasError) &&
      restoredCameraId &&
      restoredCamera?.type === 'ZONE' &&
      restoredCamera.status === 'ACTIVE'
    ) {
      syncCameraSelection(restoredCameraId, true, 'ppe');
      setTaskSelection({
        scopeKey: `${site.id}:${restoredCameraId}:ppe:${restoredCameraId}`,
        task: 'ppe',
      });
      setPpeExpandRequest((prev) => ({
        siteId: site.id,
        cameraId: restoredCameraId,
        seq: (prev?.seq ?? 0) + 1,
      }));
      return;
    }
    syncCameraSelection(targetCameraId, true);
  };

  const requestCloseInlineRegions = () => {
    if (!isCurrentDialog() || !site || editorDraft.saving) return;
    if (inlineRegionDraft.dirty) {
      rememberDiscardOrigin();
      setPendingInlineExit({ kind: 'close' });
      return;
    }
    setPendingInlineExit(null);
    closeInlineRegionsAndRestore(activeDialog?.cameraId);
  };

  const confirmDiscardEditor = () => {
    if (!site || editorDraft.saving) return;
    clearDiscardOrigin();
    const pending = effectivePendingInlineExit;
    setParkedRegion(null);
    if (
      pending &&
      (!('kind' in pending) || pending.kind !== 'close') &&
      (ppeDraft.dirty || ppeDraft.hasError)
    ) {
      setPpeReset((n) => n + 1);
      setPpeDraftState(null);
    }
    setInlineRegionDraft({ dirty: false, saving: false });
    setPendingInlineExit(null);
    if (pending && 'proceed' in pending) {
      invalidateRegionSetupCaches(site.id);
      setFocusSelection(null);
      setTaskSelection(null);
      setPpeExpandRequest(null);
      setStepScrollRequest(null);
      setPpeDraftState(null);
      close();
      pending.proceed();
      return;
    }
    if (pending?.kind === 'site') {
      invalidateRegionSetupCaches(site.id);
      setFocusSelection(null);
      setTaskSelection(null);
      setPpeExpandRequest(null);
      setStepScrollRequest(null);
      setPpeDraftState(null);
      selectSite(pending.siteId);
      return;
    }
    if (pending?.kind === 'navigate') {
      invalidateRegionSetupCaches(site.id);
      setStepScrollRequest(null);
      close();
      void navigate(pending.to);
      return;
    }
    if (pending?.kind === 'open') {
      if (pending.cameraId) {
        const switchingCamera = pending.cameraId !== catalogSelectedCamera?.id;
        setFocusSelection({
          siteId: site.id,
          requestedId: pending.cameraId,
          cameraId: pending.cameraId,
        });
        if (pending.openKind !== 'regions') {
          syncCameraSelection(pending.cameraId, switchingCamera);
        }
      }
      if (pending.openKind !== 'regions') {
        invalidateRegionSetupCaches(site.id);
      } else if (pending.cameraId) {
        requestStepScroll(pending.cameraId, 'regions');
      }
      open(pending.openKind, pending.cameraId, pending.trigger ?? undefined);
      return;
    }
    if (pending?.kind === 'focus') {
      applyCameraFocusSwitch(pending.cameraId);
      return;
    }
    if (pending?.kind === 'task') {
      invalidateRegionSetupCaches(site.id);
      close();
      const targetId = pending.cameraId ?? catalogSelectedCamera?.id;
      if (targetId) {
        const switchingCamera = targetId !== catalogSelectedCamera?.id;
        if (switchingCamera) {
          setFocusSelection({
            siteId: site.id,
            requestedId: targetId,
            cameraId: targetId,
          });
        }
        const nextAction = pending.task === 'ppe' ? 'ppe' : '';
        syncCameraSelection(targetId, true, nextAction || undefined);
        const nextMatchedId = rows.some((row) => row.id === targetId)
          ? targetId
          : (matchedRequestedCamera?.id ?? '');
        const nextScopeKey = `${site.id}:${targetId}:${nextAction}:${nextMatchedId}`;
        setTaskSelection({ scopeKey: nextScopeKey, task: pending.task });
        requestStepScroll(targetId, pending.task);
        if (pending.task === 'ppe') {
          setPpeExpandRequest((prev) => ({
            siteId: site.id,
            cameraId: targetId,
            seq: (prev?.seq ?? 0) + 1,
          }));
        }
      }
      return;
    }
    closeInlineRegionsAndRestore(activeDialog?.cameraId);
  };
  const deepLinkActionScope =
    site && matchedRequestedCamera && requestedAction
      ? `${site.id}:${matchedRequestedCamera.id}:${requestedAction}:${requestedRegionId ?? ''}`
      : null;
  useEffect(() => {
    if (requestedAction !== 'regions') {
      const wasAutoOpenedForRegions = autoOpenedActionRef.current !== null;
      autoOpenedActionRef.current = null;
      if (
        wasAutoOpenedForRegions &&
        isInlineRegionsOpen &&
        !editorDraft.dirty &&
        !editorDraft.saving
      ) {
        close();
      }
      return;
    }
    // A header modal replaces even a fully loaded region editor. Only the inline
    // Zone creator returns there, so do not resurrect the other drafts on reload.
    const replacesRegions =
      activeDialog &&
      activeDialog.kind !== 'regions' &&
      (activeDialog.kind !== 'zones' || activeDialog.cameraId !== matchedRequestedCamera?.id);
    const actionKey = replacesRegions ? `dismiss:${deepLinkActionScope}` : deepLinkActionScope;
    if (
      !deepLinkActionScope ||
      autoOpenedActionRef.current === actionKey ||
      !site ||
      !matchedRequestedCamera ||
      (focusedCameraId && focusedCameraId !== matchedRequestedCamera.id) ||
      !canManageCameras ||
      revoked ||
      sites.baseError ||
      cameras.baseError
    ) {
      return;
    }
    if (matchedRequestedCamera.type === 'ZONE' && matchedRequestedCamera.status === 'ACTIVE') {
      autoOpenedActionRef.current = actionKey;
      // The user can open a modal while the regions URL is still settling.
      // Consume the delayed navigation without unmounting the newer form.
      if (activeDialog && activeDialog.kind !== 'regions') {
        if (replacesRegions) syncCameraSelection(matchedRequestedCamera.id, true);
        return;
      }
      open('regions', matchedRequestedCamera.id);
    }
  }, [
    deepLinkActionScope,
    syncCameraSelection,
    activeDialog,
    site,
    matchedRequestedCamera,
    focusedCameraId,
    canManageCameras,
    revoked,
    sites.baseError,
    cameras.baseError,
    requestedAction,
    isInlineRegionsOpen,
    editorDraft.dirty,
    editorDraft.saving,
    open,
    close,
  ]);
  const isSourceSetupVisible = Boolean(
    import.meta.env.VITE_SMARTSITE_ENABLE_SOURCE_SETUP === 'true' &&
    catalogSelectedCamera &&
    isSelectedZoneCamera &&
    (!sites.baseError || preserveSiteForDraft) &&
    (!cameras.baseError || preserveCamerasForDraft) &&
    !revoked,
  );
  const sharedResumeController = useCameraSourceResumeController({
    apiUrl,
    token: session.accessToken,
    siteId: site?.id ?? '',
    camera: isSelectedZoneCamera ? catalogSelectedCamera : null,
    setupKey: key,
    canWrite:
      canManageCameras &&
      !sites.baseError &&
      !cameras.baseError &&
      isSelectedZoneCamera &&
      catalogSelectedCamera?.status === 'ACTIVE',
    enabled: Boolean(
      isSourceSetupVisible &&
      !sites.baseError &&
      !cameras.baseError &&
      site &&
      catalogSelectedCamera &&
      isSelectedZoneCamera,
    ),
    onUnauthorized: () => {
      if (site) handleStatusUnauthorized(site.id);
    },
    browserUplinkClient: browserCameraUplinkClient,
  });
  const currentTaskScopeKey = `${site?.id ?? ''}:${catalogSelectedCamera?.id ?? ''}:${requestedAction ?? ''}:${matchedRequestedCamera?.id ?? ''}`;
  const activeTask: CameraWorkspaceTask | null =
    !catalogSelectedCamera || !isSelectedZoneCamera || catalogSelectedCamera.status !== 'ACTIVE'
      ? null
      : isInlineRegionsOpen
        ? 'regions'
        : taskSelection?.scopeKey === currentTaskScopeKey
          ? taskSelection.task
          : requestedAction === 'ppe' &&
              matchedRequestedCamera &&
              matchedRequestedCamera.type === 'ZONE' &&
              catalogSelectedCamera.id === matchedRequestedCamera.id
            ? 'ppe'
            : isSourceSetupVisible
              ? 'source'
              : null;

  const handleSelectWorkspaceTask = (
    nextTask: CameraWorkspaceTask,
    trigger?: HTMLButtonElement,
    targetCameraId?: string,
  ) => {
    if (!site) return;
    setCreatedFocusRequest(null);
    const effectiveCameraId = targetCameraId ?? catalogSelectedCamera?.id;
    if (!effectiveCameraId) return;
    if (editorDraft.saving) return;
    const switchingCamera = effectiveCameraId !== catalogSelectedCamera?.id;
    if (nextTask === 'ppe' && activeTask === 'ppe' && !switchingCamera) {
      setPendingInlineExit(null);
      requestStepScroll(effectiveCameraId, 'ppe');
      setPpeExpandRequest((prev) => ({
        siteId: site.id,
        cameraId: effectiveCameraId,
        seq: (prev?.seq ?? 0) + 1,
      }));
      return;
    }
    if (nextTask === 'regions') {
      if (activeTask === 'regions' && !switchingCamera) {
        requestCloseInlineRegions();
        return;
      }
      if (effectiveCameraId !== catalogSelectedCamera?.id) {
        if (hasEditor) {
          if (editorDraft.saving) return;
          if (editorDraft.dirty) {
            rememberDiscardOrigin(trigger);
            setPendingInlineExit({
              kind: 'open',
              openKind: 'regions',
              cameraId: effectiveCameraId,
              trigger,
            });
            return;
          }
        }
        setFocusSelection({
          siteId: site.id,
          requestedId: effectiveCameraId,
          cameraId: effectiveCameraId,
        });
      } else {
        setPendingInlineExit(null);
      }
      guardedOpen('regions', effectiveCameraId, trigger);
      return;
    }
    if (hasEditor && switchingCamera) {
      if (editorDraft.dirty) {
        rememberDiscardOrigin(trigger);
        setPendingInlineExit({ kind: 'task', task: nextTask, cameraId: effectiveCameraId });
        return;
      }
      setParkedRegion(null);
      invalidateRegionSetupCaches(site.id);
      close();
    }
    if (!switchingCamera) {
      setPendingInlineExit(null);
    }
    if (hasRegionEditor && !switchingCamera) {
      setParkedRegion(effectiveCameraId);
    }
    if (switchingCamera) {
      setFocusSelection({
        siteId: site.id,
        requestedId: effectiveCameraId,
        cameraId: effectiveCameraId,
      });
    }
    const nextAction = nextTask === 'ppe' ? 'ppe' : '';
    syncCameraSelection(effectiveCameraId, true, nextAction || undefined);
    const nextMatchedId = rows.some((row) => row.id === effectiveCameraId)
      ? effectiveCameraId
      : (matchedRequestedCamera?.id ?? '');
    const nextScopeKey = `${site.id}:${effectiveCameraId}:${nextAction}:${nextMatchedId}`;
    setTaskSelection({ scopeKey: nextScopeKey, task: nextTask });
    requestStepScroll(effectiveCameraId, nextTask);
    if (nextTask === 'ppe') {
      setPpeExpandRequest((prev) => ({
        siteId: site.id,
        cameraId: effectiveCameraId,
        seq: (prev?.seq ?? 0) + 1,
      }));
    } else if (switchingCamera) {
      setPpeExpandRequest(null);
    }
  };

  const [applyFocusRequestSeq, setApplyFocusRequestSeq] = useState(0);
  const handledApplyFocusSeqRef = useRef(0);
  const [createdFocusRequest, setCreatedFocusRequest] = useState<{
    siteId: string;
    cameraId: string;
  } | null>(null);
  const handledCreation = useRef<typeof createdFocusRequest>(null);
  const pendingPostCreateScrollRef = useRef<HTMLElement | null>(null);
  const prevModalKindRef = useRef<'register' | 'zones' | 'manage' | null>(null);

  useEffect(() => {
    // Each creation has its own request, even after a tab switch cancels one.
    if (!createdFocusRequest || activeDialog || site?.id !== createdFocusRequest.siteId) {
      handledCreation.current = createdFocusRequest;
      pendingPostCreateScrollRef.current = null;
      return;
    }
    if (createdFocusRequest === handledCreation.current) return;
    if (catalogSelectedCamera?.id !== createdFocusRequest.cameraId) return;
    const root = workspaceRootRef.current;
    if (!root) return;
    const active = document.activeElement;
    const focusIsOwned =
      !active ||
      active === document.body ||
      active === document.documentElement ||
      root.contains(active);
    if (!focusIsOwned) {
      handledCreation.current = createdFocusRequest;
      pendingPostCreateScrollRef.current = null;
      return;
    }
    const sourceHeading = isSourceSetupVisible
      ? root.querySelector<HTMLElement>(
          '[data-testid="camera-source-setup-panel"] h2[tabindex="-1"]',
        )
      : null;
    const fallbackRegion = root.querySelector<HTMLElement>(
      '[data-testid="camera-setup-sticky-header"] [role="region"][tabindex="-1"]',
    );
    const target =
      sourceHeading && isElementVisibleInRoot(sourceHeading, root)
        ? sourceHeading
        : fallbackRegion && isElementVisibleInRoot(fallbackRegion, root)
          ? fallbackRegion
          : null;
    if (!target) return;
    handledCreation.current = createdFocusRequest;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    pendingPostCreateScrollRef.current =
      sourceHeading && target === sourceHeading && sharedResumeController.hosts.isPending
        ? target
        : null;
  }, [
    activeDialog,
    catalogSelectedCamera?.id,
    createdFocusRequest,
    isSourceSetupVisible,
    sharedResumeController.hosts.isPending,
    site?.id,
    workspaceRootRef,
  ]);

  useEffect(() => {
    const currentModalKind =
      activeDialog && activeDialog.kind !== 'regions' ? activeDialog.kind : null;
    const prevModalKind = prevModalKindRef.current;
    prevModalKindRef.current = currentModalKind;
    const hasPendingCreation = Boolean(
      createdFocusRequest && createdFocusRequest !== handledCreation.current,
    );
    const root = workspaceRootRef.current;
    const active = document.activeElement;
    const focusLostOrOutsideStage =
      !active ||
      active === document.body ||
      active === document.documentElement ||
      (Boolean(root?.contains(active)) && !inlineRegionStageRef.current?.contains(active));
    if (prevModalKind === 'zones' && activeDialog?.kind === 'regions' && focusLostOrOutsideStage) {
      inlineRegionStageRef.current?.focus({ preventScroll: true });
    }
    if (!prevModalKind || activeDialog || hasPendingCreation) return;
    if (!root) return;
    if (active && active !== document.body && active !== document.documentElement) return;
    const preferredSelector =
      prevModalKind === 'register'
        ? '[data-tour-anchor="camera-setup-source"]'
        : prevModalKind === 'zones'
          ? '[data-tour-anchor="camera-setup-zone-draw"]'
          : null;
    const candidates = [
      preferredSelector ? root.querySelector<HTMLElement>(preferredSelector) : null,
      root.querySelector<HTMLElement>(
        '[data-testid="camera-setup-sticky-header"] [role="region"][tabindex="-1"]',
      ),
      root.querySelector<HTMLElement>('select#camera-setup-site'),
    ];
    const fallback = candidates.find((el) => isFocusableInWorkspace(el, root));
    fallback?.focus({ preventScroll: true });
  }, [activeDialog, createdFocusRequest, inlineRegionStageRef, workspaceRootRef]);

  useEffect(() => {
    const target = pendingPostCreateScrollRef.current;
    if (!target || sharedResumeController.hosts.isPending) return;
    pendingPostCreateScrollRef.current = null;
    if (target.isConnected && document.activeElement === target) {
      target.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    }
  }, [sharedResumeController.hosts.isPending, sharedResumeController.hosts.data]);

  useEffect(() => {
    if (
      applyFocusRequestSeq === 0 ||
      applyFocusRequestSeq === handledApplyFocusSeqRef.current ||
      activeTask !== 'source'
    ) {
      return;
    }
    const stickyBar = document.getElementById('camera-sticky-apply-bar');
    if (!stickyBar) return;
    handledApplyFocusSeqRef.current = applyFocusRequestSeq;
    stickyBar.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    const applyBtn = stickyBar.querySelector('button');
    if (applyBtn instanceof HTMLButtonElement && !applyBtn.disabled) {
      applyBtn.focus();
    }
  }, [applyFocusRequestSeq, activeTask, sharedResumeController.hosts.data]);

  const handleJumpToApplyWorker = isSourceSetupVisible
    ? () => {
        const stickyBar = document.getElementById('camera-sticky-apply-bar');
        if (stickyBar) {
          stickyBar.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
          const applyBtn = stickyBar.querySelector('button');
          if (applyBtn instanceof HTMLButtonElement && !applyBtn.disabled) {
            applyBtn.focus();
          }
          return;
        }
        setApplyFocusRequestSeq((seq) => seq + 1);
        handleSelectWorkspaceTask('source');
      }
    : undefined;
  const headerReturnParams = new URLSearchParams(returnParams);
  if (
    site &&
    !sites.baseError &&
    !cameras.baseError &&
    focusedCameraId &&
    catalogSelectedCamera?.id === focusedCameraId &&
    catalogSelectedCamera.type === 'ZONE' &&
    catalogSelectedCamera.status === 'ACTIVE'
  ) {
    headerReturnParams.set('cameraId', catalogSelectedCamera.id);
  } else if (
    site &&
    !sites.baseError &&
    !cameras.baseError &&
    !headerReturnParams.has('cameraId') &&
    !requestedCameraId &&
    catalogSelectedCamera?.type === 'ZONE' &&
    catalogSelectedCamera.status === 'ACTIVE'
  ) {
    headerReturnParams.set('cameraId', catalogSelectedCamera.id);
  } else if (
    catalogSelectedCamera?.type === 'GATE' ||
    (catalogSelectedCamera && catalogSelectedCamera.status !== 'ACTIVE')
  ) {
    headerReturnParams.delete('cameraId');
  }
  const hasSelectedCameraMonitorStrip = Boolean(
    site &&
    canReadCameras &&
    !sites.baseError &&
    !cameras.baseError &&
    catalogSelectedCamera &&
    catalogSelectedCamera.type === 'ZONE' &&
    catalogSelectedCamera.status === 'ACTIVE',
  );

  const errorNotice = (catalog: typeof sites | typeof cameras, isCameraCatalog = false) =>
    catalog.error && (
      <div
        role="alert"
        className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
      >
        <p>
          {t(
            catalog.status === 403 || catalog.status === 404
              ? 'cameraSetup.forbidden'
              : 'cameraSetup.error',
          )}
        </p>
        {catalog.baseError && catalog.status !== 401 && (
          <button
            className={button}
            type="button"
            disabled={catalog.isFetching}
            aria-busy={catalog.isFetching || undefined}
            onClick={() => {
              void catalog.refetch().then((result) => {
                if (isCameraCatalog && !result.isError && site) {
                  invalidateScopedRegionCaches(cache, apiUrl, session.sessionScope, site.id);
                }
              });
            }}
          >
            {t('cameraSetup.retry')}
          </button>
        )}
      </div>
    );

  if (isSessionRevoked) return <p role="alert">{t('cameraSetup.session')}</p>;

  const inlineRegionScopeKey =
    site && activeDialog?.kind === 'regions' && canManageCameras
      ? getZonePpeScopeKey(cache, {
          ...common,
          section: 'regions',
          canReadZones,
          canManageZones: capabilities.canManageZones,
          canManageRegions: canManageCameras,
        })
      : null;

  const inlineRegionPanelProps: ZonePpeSetupPanelProps | null =
    site && activeDialog?.kind === 'regions' && canManageCameras
      ? {
          ...common,
          section: 'regions',
          initialCameraId: activeDialog.cameraId,
          initialRegionId:
            requestedAction === 'regions' &&
            matchedRequestedCamera &&
            activeDialog.cameraId === matchedRequestedCamera.id
              ? requestedRegionId
              : undefined,
          initialZoneId:
            activeDialog.createdZoneId ??
            (requestedAction === 'regions' &&
            matchedRequestedCamera &&
            activeDialog.cameraId === matchedRequestedCamera.id
              ? requestedZoneId
              : undefined),
          onOpenZones: () => {
            if (isCurrentDialog() && capabilities.canManageZones) {
              guardedOpen('zones', activeDialog.cameraId);
            }
          },
          onSelectZone: (zoneId) => {
            if (!isCurrentDialog() || editorDraft.saving) return;
            syncActiveRegionZoneParam(zoneId);
          },
          onSelectCamera: (cameraId) => {
            if (!isCurrentDialog() || editorDraft.saving) return false;
            if (editorDraft.dirty && cameraId !== catalogSelectedCamera?.id) {
              rememberDiscardOrigin();
              setPendingInlineExit({ kind: 'focus', cameraId });
              return false;
            }
            syncActiveRegionCameraParam(cameraId, true);
            return true;
          },
          onOpenApply: handleJumpToApplyWorker,
          canReadZones,
          canManageZones: capabilities.canManageZones,
          canManageRegions: canManageCameras,
          catalogUnavailable: sites.baseError || cameras.baseError,
          onClose: requestCloseInlineRegions,
          onDraftStateChange: setInlineRegionDraft,
          onDrawingActiveChange: setInlineRegionDrawingActive,
        }
      : null;

  const isSourcePanelDisplayed = Boolean(
    isSourceSetupVisible &&
    canReadCameras &&
    catalogSelectedCamera &&
    isSelectedZoneCamera &&
    catalogSelectedCamera.status === 'ACTIVE' &&
    activeTask === 'source' &&
    !isInlineRegionsOpen,
  );

  const sourceSetupStage =
    site && isSourceSetupVisible && catalogSelectedCamera ? (
      <CameraSourceSetupPanel
        embedded
        apiUrl={apiUrl}
        token={session.accessToken}
        siteId={site.id}
        camera={catalogSelectedCamera}
        setupKey={key}
        canWrite={canManageCameras && !sites.baseError && !cameras.baseError}
        resumeController={sharedResumeController}
        previewClient={client}
        sessionScope={session.sessionScope}
        isVisible={isSourcePanelDisplayed}
        watchLiveHref={
          canOpenMonitoring &&
          !sites.baseError &&
          !cameras.baseError &&
          catalogSelectedCamera.type === 'ZONE' &&
          catalogSelectedCamera.status === 'ACTIVE' &&
          catalogSelectedCamera.siteId === site.id &&
          site.id.trim() &&
          catalogSelectedCamera.id.trim()
            ? `/ppe?${new URLSearchParams({
                siteId: site.id,
                cameraId: catalogSelectedCamera.id,
              }).toString()}`
            : undefined
        }
        onUnauthorized={() => handleStatusUnauthorized(site.id)}
      />
    ) : undefined;

  const returnCameraId =
    activeDialog?.kind === 'zones' &&
    canManageCameras &&
    (!requestedCameraId || requestedCameraId === activeDialog.cameraId) &&
    rows.some(
      (row) => row.id === activeDialog.cameraId && row.status === 'ACTIVE' && row.type !== 'GATE',
    )
      ? activeDialog.cameraId
      : null;
  const isCatalogUnavailable = cameras.baseError || sites.baseError;
  const headerCanManageCameras =
    capabilities.canManageRegions && (!cameras.baseError || preserveCamerasForDraft);
  const headerCanWriteZones = capabilities.canManageZones || headerCanManageCameras;
  const headerHasLoadedCameraPages = Boolean(cameras.data?.pages.length) && !cameras.baseError;
  const headerEnabledCount = siteRows.filter((row) => row.status === 'ACTIVE').length;
  const headerShowMasterDetail =
    canReadCameras && (!cameras.baseError || preserveCamerasForDraft) && siteRows.length > 0;
  const headerSiteHeadingLabel =
    site?.code && site?.name ? `${site.code} · ${site.name}` : (site?.name ?? site?.code ?? '');

  const siteSelectorControls = (
    <>
      <h1 className="sr-only">{t('cameraSetup.title')}</h1>
      <div className="flex min-w-0 w-full items-center gap-2 sm:w-auto sm:min-w-[15rem] sm:max-w-sm">
        <label
          className="shrink-0 text-xs font-semibold text-slate-600"
          htmlFor="camera-setup-site"
        >
          {t('cameraSetup.site')}
        </label>
        <div className="min-w-0 flex-1 overflow-hidden">
          <SmartNativeSelect
            id="camera-setup-site"
            value={site?.id ?? ''}
            disabled={sites.baseError || sites.isPending || editorDraft.saving}
            className="min-h-10 sm:min-h-8 h-auto w-full min-w-0 max-w-full rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-xs sm:text-[13px] font-medium text-slate-900 shadow-2xs transition-colors hover:border-slate-300 focus-visible:border-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
            onChange={(event) => {
              guardedSelectSite(event.target.value, event.currentTarget);
            }}
          >
            <option value="" disabled>
              {t('cameraSetup.chooseSite')}
            </option>
            {(sites.rows.length > 0 ? sites.rows : site ? [site] : []).map((row) => (
              <option key={row.id} value={row.id}>
                {row.code} · {row.name}
              </option>
            ))}
          </SmartNativeSelect>
        </div>
        {sites.hasNextPage && !sites.baseError && (
          <button
            className={CAMERA_BUTTON_STYLES.compactSecondary}
            type="button"
            disabled={sites.isFetching}
            onClick={sites.loadMore}
          >
            {t('cameraSetup.sitesMore')}
          </button>
        )}
      </div>
      {site && (
        <>
          <h2 data-testid="camera-setup-site-heading" className="sr-only">
            {t('cameraSetup.cameras')}
            {headerSiteHeadingLabel ? ` · ${headerSiteHeadingLabel}` : ''}
          </h2>
          {headerHasLoadedCameraPages && (
            <span
              data-testid="camera-setup-inventory-summary"
              className="inline-flex items-center rounded-md border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-600"
            >
              {cameras.hasNextPage
                ? t('cameraSetup.inventorySummaryPaged', {
                    enabled: headerEnabledCount,
                    loaded: siteRows.length,
                    total: Math.max(cameras.total, siteRows.length),
                  })
                : t('cameraSetup.inventorySummary', {
                    enabled: headerEnabledCount,
                    total: Math.max(cameras.total, siteRows.length),
                  })}
            </span>
          )}
        </>
      )}
    </>
  );

  const headerUtilityControls = (
    <div className="flex w-full sm:w-auto min-w-0 flex-wrap items-center gap-1.5 sm:justify-end lg:shrink-0 [&_[data-testid=safety-task-tour-invitation]]:hidden sm:[&_[data-testid=safety-task-tour-invitation]]:flex">
      <span className="hidden sm:inline-flex">
        <CameraSetupTour
          userId={session.user.id}
          tourScopeKey={`${tourScopeKey}:${catalogSelectedCamera?.id ?? 'none'}`}
          isAuthorized={isTourAuthorized}
          hasSiteScope={Boolean(site && !sites.isPending && !sites.baseError)}
          canManageCameras={canManageCameras}
          canAccessZones={canAccessTourZones}
          selectedCamera={catalogSelectedCamera}
        />
      </span>
      {canOpenMonitoring && !hasSelectedCameraMonitorStrip && (
        <nav
          className="inline-flex items-stretch divide-x divide-slate-200 overflow-hidden rounded-lg border border-slate-200/90 bg-slate-50/60"
          aria-label={t('cameraSetup.monitor')}
        >
          <Link
            className="inline-flex min-h-9 sm:min-h-8 items-center justify-center px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-white hover:text-slate-950 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap"
            to={site ? `/ppe?${headerReturnParams}` : '/ppe'}
          >
            {t('cameraSetup.monitorPpe')}
          </Link>
          <Link
            className="inline-flex min-h-9 sm:min-h-8 items-center justify-center px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-white hover:text-slate-950 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap"
            to={site ? `/zones?${headerReturnParams}` : '/zones'}
          >
            {t('cameraSetup.monitorZones')}
          </Link>
        </nav>
      )}
      {site && (
        <CameraSetupWorkflow
          canWriteZones={headerCanWriteZones && !isCatalogUnavailable}
          canReadZones={canReadZones && !isCatalogUnavailable}
          canManageCameras={headerCanManageCameras && !isCatalogUnavailable}
          primaryRegister={!headerShowMasterDetail && !cameras.settledEmpty}
          open={guardedOpen}
        />
      )}
    </div>
  );

  const siteNotices = (
    <>
      {sites.isPending && (
        <p role="status" className="mt-2 text-xs text-slate-600">
          {t('cameraSetup.loading')}
        </p>
      )}
      {errorNotice(sites)}
      {sites.settledEmpty && (
        <p role="status" className="mt-2 text-xs text-slate-600">
          {t('cameraSetup.noSites')}
        </p>
      )}
      {Boolean(
        requestedSite && !site && !sites.isPending && !sites.baseError && sites.rows.length > 0,
      ) && (
        <p role="status" className="mt-2 text-xs text-slate-700">
          {t('cameraSetup.linkedSelection')}
        </p>
      )}
    </>
  );

  return (
    <div
      ref={workspaceRootRef}
      className="mx-auto w-full min-w-0 max-w-[90rem] space-y-2.5 pb-8"
      onClickCapture={(event) => {
        if (!editorDraft.dirty && !editorDraft.saving) {
          return;
        }
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          !(event.target instanceof Element)
        ) {
          return;
        }
        const anchor = event.target.closest('a[href]');
        if (!anchor || anchor.getAttribute('target') === '_blank') return;
        const href = anchor.getAttribute('href');
        if (!href || !href.startsWith('/') || href.startsWith('//')) return;
        event.preventDefault();
        event.stopPropagation();
        if (editorDraft.saving) return;
        rememberDiscardOrigin(anchor instanceof HTMLElement ? anchor : null);
        if (navigation) {
          void navigate(href);
          return;
        }
        setPendingInlineExit({ kind: 'navigate', to: href });
      }}
    >
      <header
        data-tour-anchor="camera-setup-scope"
        data-testid="camera-setup-command-bar"
        className="border-b border-slate-200/80 pb-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
            {siteSelectorControls}
          </div>
          {headerUtilityControls}
        </div>
        {siteNotices}
      </header>
      {site && !isInlineRegionsOpen && effectivePendingInlineExit && (
        <CameraDiscardBanner
          disabled={editorDraft.saving}
          onBeforeFocus={captureDiscardFocusFromBanner}
          onKeepEditing={keepEditing}
          onDiscardChanges={confirmDiscardEditor}
        />
      )}
      {site && (
        <CameraSetupCatalog
          hideHeader
          regionDraft={inlineRegionDraft}
          isRegionDrawingActive={isInlineRegionsOpen && inlineRegionDrawingActive}
          ppeDraft={ppeDraft}
          onPpeDraftChange={handlePpeDraft}
          ppeReset={ppeReset}
          key={site.id}
          activeTask={activeTask}
          stepScrollRequest={stepScrollRequest}
          onSelectTask={handleSelectWorkspaceTask}
          ppeExpandSignal={
            ppeExpandRequest &&
            site &&
            catalogSelectedCamera &&
            ppeExpandRequest.siteId === site.id &&
            ppeExpandRequest.cameraId === catalogSelectedCamera.id
              ? ppeExpandRequest.seq
              : 0
          }
          autoExpandPpeCameraId={
            requestedAction === 'ppe' &&
            matchedRequestedCamera &&
            matchedRequestedCamera.type === 'ZONE'
              ? matchedRequestedCamera.id
              : null
          }
          onOpenApply={handleJumpToApplyWorker}
          applySavedBar={
            isSourceSetupVisible &&
            !sites.baseError &&
            !cameras.baseError &&
            catalogSelectedCamera &&
            isSelectedZoneCamera &&
            catalogSelectedCamera.status === 'ACTIVE' &&
            canManageCameras ? (
              <CameraApplySavedBar
                policyClient={client}
                apiUrl={apiUrl}
                token={session.accessToken}
                siteId={site.id}
                camera={catalogSelectedCamera}
                setupKey={key}
                canWrite={canManageCameras}
                controller={sharedResumeController}
                alwaysShowWhenSupported={false}
                suppressHostUnavailableNotice={isSourcePanelDisplayed}
                suppressNavDuplicates
                docked
                onOpenRegions={
                  activeTask !== 'regions'
                    ? (trigger) => handleSelectWorkspaceTask('regions', trigger)
                    : undefined
                }
                onOpenPpe={
                  canReadCameras && activeTask !== 'ppe'
                    ? (trigger) => handleSelectWorkspaceTask('ppe', trigger)
                    : undefined
                }
                onOpenSource={
                  activeTask !== 'source'
                    ? (trigger) => handleSelectWorkspaceTask('source', trigger)
                    : undefined
                }
                statusContext={{
                  setupKey: key,
                  token: session.accessToken,
                  siteId: site.id,
                  client,
                  enabled: Boolean(
                    canReadCameras && !revoked && !sites.baseError && !cameras.baseError,
                  ),
                  onUnauthorized: () => {
                    handleStatusUnauthorized(site.id);
                  },
                }}
                onUnauthorized={() => handleStatusUnauthorized(site.id)}
              />
            ) : undefined
          }
          sourceSetupStage={sourceSetupStage}
          siteId={site.id}
          siteCode={site.code}
          siteName={site.name}
          canOpenMonitoring={canOpenMonitoring && !sites.baseError && !cameras.baseError}
          capabilities={capabilities}
          canReadZones={canReadZones}
          canReadCameras={canReadCameras}
          cameras={cameras}
          rows={rows}
          requestedCameraId={requestedCameraId}
          focusedCameraId={focusedCameraId}
          onFocusCamera={(cameraId, trigger) => {
            if (!site || cameraId === catalogSelectedCamera?.id) return;
            if (hasEditor) {
              if (editorDraft.saving) return;
              if (editorDraft.dirty) {
                rememberDiscardOrigin(trigger);
                setPendingInlineExit({ kind: 'focus', cameraId });
                return;
              }
            }
            applyCameraFocusSwitch(cameraId);
          }}
          cameraError={errorNotice(cameras, true)}
          preserveCamerasForDraft={preserveCamerasForDraft}
          hasSiteError={sites.baseError}
          open={guardedOpen}
          inlineRegionHasFooter
          inlineRegionStage={
            inlineRegionPanelProps && inlineRegionScopeKey ? (
              <InlineRegionSetupStage
                key={`regions:${activeDialog?.cameraId ?? ''}:${inlineRegionScopeKey}`}
                onStageElement={handleInlineRegionStageElement}
                panelProps={inlineRegionPanelProps}
                visible={isInlineRegionsOpen}
                confirmDiscard={isInlineRegionsOpen && Boolean(effectivePendingInlineExit)}
                saving={editorDraft.saving}
                nextPpeStepNumber={isSourceSetupVisible ? 3 : 2}
                onNextPpe={
                  canReadCameras &&
                  !revoked &&
                  (!sites.baseError || preserveSiteForDraft) &&
                  (!cameras.baseError || preserveCamerasForDraft) &&
                  catalogSelectedCamera?.type !== 'GATE'
                    ? (trigger) => handleSelectWorkspaceTask('ppe', trigger)
                    : undefined
                }
                onBeforeFocus={captureDiscardFocusFromBanner}
                onKeepEditing={keepEditing}
                onDiscardChanges={confirmDiscardEditor}
              />
            ) : undefined
          }
          policyContext={
            canReadCameras &&
            !revoked &&
            (!sites.baseError || preserveSiteForDraft) &&
            (!cameras.baseError || preserveCamerasForDraft) &&
            catalogSelectedCamera?.type !== 'GATE'
              ? {
                  setupKey: key,
                  token: session.accessToken,
                  siteId: site.id,
                  client,
                  onUnauthorized: () => handleStatusUnauthorized(site.id),
                  onPolicySaved: (savedCameraId) =>
                    invalidateScopedRegionCaches(
                      cache,
                      apiUrl,
                      session.sessionScope,
                      site.id,
                      savedCameraId,
                    ),
                }
              : undefined
          }
          statusContext={
            catalogSelectedCamera?.type === 'GATE'
              ? undefined
              : {
                  setupKey: key,
                  token: session.accessToken,
                  siteId: site.id,
                  client,
                  enabled: Boolean(
                    canReadCameras && !revoked && !sites.baseError && !cameras.baseError,
                  ),
                  onUnauthorized: () => {
                    handleStatusUnauthorized(site.id);
                  },
                }
          }
        />
      )}
      {site && activeDialog?.kind === 'register' && (
        <CameraRegistrationDialog
          {...common}
          catalogNotice={
            sites.baseError
              ? errorNotice(sites)
              : cameras.baseError
                ? errorNotice(cameras, true)
                : null
          }
          open
          onCreated={(createdCamera?: CameraResponse) => {
            if (
              !isCurrentDialog() ||
              !site ||
              revoked ||
              sites.baseError ||
              cameras.baseError ||
              (createdCamera && createdCamera.siteId !== site.id)
            ) {
              return;
            }
            if (createdCamera) {
              rememberCreatedCamera(createdCamera);
              setParkedRegion(null);
              setTaskSelection(null);
              setFocusSelection({
                siteId: site.id,
                requestedId: createdCamera.id,
                cameraId: createdCamera.id,
              });
              setCreatedFocusRequest({
                siteId: site.id,
                cameraId: createdCamera.id,
              });
              syncCameraSelection(createdCamera.id, true);
            }
            close();
            refreshCameras(createdCamera?.id);
          }}
        />
      )}
      {site && activeDialog?.kind === 'manage' && selectedCamera && canManageCameras && (
        <CameraManagementDialog
          {...common}
          open
          camera={selectedCamera}
          onUpdated={(updatedCamera) => {
            if (
              !isCurrentDialog() ||
              !site ||
              revoked ||
              sites.baseError ||
              cameras.baseError ||
              !updatedCamera ||
              updatedCamera.id !== selectedCamera.id ||
              updatedCamera.siteId !== site.id ||
              updatedCamera.configurationVersion < selectedCamera.configurationVersion
            ) {
              return;
            }
            publishCameraUpdate(site.id, updatedCamera);
          }}
        />
      )}
      {site && activeDialog?.kind === 'zones' && (
        <ZonePpeSetupDialog
          key={`zones:${activeDialog.cameraId ?? ''}`}
          {...common}
          onClose={() => {
            if (!isCurrentDialog()) return;
            if (returnCameraId) {
              open('regions', returnCameraId);
              return;
            }
            close();
          }}
          onContinueToCamera={
            returnCameraId
              ? (id) => {
                  if (isCurrentDialog()) continueToCreatedZone(returnCameraId, id);
                }
              : undefined
          }
          section="zones"
          canReadZones={canReadZones}
          canManageZones={capabilities.canManageZones}
          canManageRegions={canManageCameras}
        />
      )}
    </div>
  );
}

function InlineRegionSetupStage({
  onStageElement,
  panelProps,
  visible,
  confirmDiscard,
  saving,
  nextPpeStepNumber,
  onNextPpe,
  onBeforeFocus,
  onKeepEditing,
  onDiscardChanges,
}: {
  onStageElement?: (node: HTMLElement | null) => void;
  panelProps: ZonePpeSetupPanelProps;
  visible: boolean;
  confirmDiscard: boolean;
  saving: boolean;
  nextPpeStepNumber?: number;
  onNextPpe?: (trigger: HTMLButtonElement) => void;
  onBeforeFocus?: (previousFocus: HTMLElement | null) => void;
  onKeepEditing: () => void;
  onDiscardChanges: () => void;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const stageRef = useRef<HTMLElement>(null);
  const wasVisibleRef = useRef(visible);
  const attachStage = useCallback(
    (node: HTMLElement | null) => {
      stageRef.current = node;
      onStageElement?.(node);
    },
    [onStageElement],
  );
  const onDraftStateChange = panelProps.onDraftStateChange;
  useLayoutEffect(() => {
    return () => {
      onDraftStateChange?.({ dirty: false, saving: false });
    };
  }, [onDraftStateChange]);

  useEffect(() => {
    if (!confirmDiscard) return;
    stageRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [confirmDiscard]);

  useEffect(() => {
    const wasVisible = wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (!wasVisible && visible) {
      const errorAlert = stageRef.current?.querySelector<HTMLElement>(
        '[role="alert"][tabindex="-1"]',
      );
      if (errorAlert) {
        errorAlert.focus({ preventScroll: true });
        errorAlert.scrollIntoView?.({ block: 'center', behavior: 'instant' });
      }
    }
  }, [visible]);

  return (
    <section
      ref={attachStage}
      tabIndex={-1}
      data-testid="camera-setup-inline-region-stage"
      aria-label={t('regionSetup.title')}
      className="min-w-0 scroll-mt-20 border-t border-slate-100 bg-white px-3.5 py-2.5 space-y-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
    >
      <h3 className="sr-only">{t('regionSetup.title')}</h3>
      {confirmDiscard && (
        <CameraDiscardBanner
          disabled={saving}
          onBeforeFocus={onBeforeFocus}
          onKeepEditing={onKeepEditing}
          onDiscardChanges={onDiscardChanges}
        />
      )}
      <ZonePpeSetupPanel {...panelProps} embedded />
      {onNextPpe && nextPpeStepNumber !== undefined && (
        <div
          data-testid="camera-region-step-footer"
          className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-2"
        >
          <button
            type="button"
            data-testid="camera-step-next-ppe"
            disabled={saving}
            className="scroll-mb-36 sm:scroll-mb-24 inline-flex min-h-11 sm:min-h-8 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={(event) => onNextPpe(event.currentTarget)}
          >
            {t('cameraSetup.stepNextPpe', { step: nextPpeStepNumber })}
          </button>
        </div>
      )}
    </section>
  );
}
