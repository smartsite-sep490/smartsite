import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  cameraSourceClient,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
  type SmartSiteManagementClient,
} from '@smartsite/api-client';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { CAMERA_BUTTON_STYLES, CAMERA_FIELD_STYLES } from './camera-dialog-styles';
import {
  getCameraResumeButtonCopyKey,
  getCameraResumeKnownConflictCopyKey,
} from './camera-resume-conflict';
import './camera-source-copy';
import {
  useCameraApplicationStatus,
  type CameraApplicationStatusContext,
  type CameraApplicationStatusResult,
} from './useCameraApplicationStatus';
import {
  useCameraSourceResumeController,
  type CameraSourceResumeController,
} from './useCameraSourceResumeController';

type ApplyBarTone = 'confirmed' | 'error' | 'warning' | 'default';

const BAR_SURFACE_CLASSES: Record<ApplyBarTone, string> = {
  confirmed:
    'min-w-0 rounded-lg border border-emerald-200 border-l-[3px] border-l-emerald-600 bg-emerald-50/40 px-3 py-2 text-xs',
  error:
    'min-w-0 rounded-lg border border-rose-200 border-l-[3px] border-l-rose-600 bg-rose-50/40 px-3 py-2 text-xs',
  warning:
    'min-w-0 rounded-lg border border-amber-200 border-l-[3px] border-l-amber-600 bg-amber-50/50 px-3 py-2 text-xs',
  default:
    'min-w-0 rounded-lg border border-slate-200 border-l-[3px] border-l-teal-700 bg-slate-50/90 px-3 py-2 text-xs',
};

const DOCKED_BAR_SURFACE_CLASSES: Record<ApplyBarTone, string> = {
  confirmed:
    'min-w-0 rounded-xl border border-emerald-200 bg-white px-3 py-2 sm:px-3.5 sm:py-2.5 text-xs shadow-[0_8px_24px_rgba(15,23,42,0.10)]',
  error:
    'min-w-0 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 sm:px-3.5 sm:py-2.5 text-xs shadow-[0_8px_24px_rgba(15,23,42,0.10)]',
  warning:
    'min-w-0 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 sm:px-3.5 sm:py-2.5 text-xs shadow-[0_8px_24px_rgba(15,23,42,0.10)]',
  default:
    'min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 sm:px-3.5 sm:py-2.5 text-xs shadow-[0_8px_24px_rgba(15,23,42,0.12)]',
};

const PRIMARY_APPLY_BTN_CLASS =
  'inline-flex min-h-11 sm:min-h-8 items-center justify-center rounded-lg border border-teal-700/45 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-950 transition-colors hover:border-teal-700/75 hover:bg-teal-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-500 cursor-pointer';

const DOCKED_PRIMARY_APPLY_BTN_CLASS =
  'inline-flex min-h-11 sm:min-h-8 w-full sm:w-auto items-center justify-center rounded-lg bg-[#0F172A] px-3.5 py-1 text-xs font-semibold text-white transition-all hover:bg-slate-800 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 cursor-pointer';

const BROWSER_ACK_BTN_CLASS =
  'inline-flex min-h-11 sm:min-h-8 items-center justify-center rounded-lg border border-teal-700/30 bg-white px-3 py-1 text-xs font-semibold text-teal-900 transition-colors hover:border-teal-700/60 hover:bg-teal-50/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer';

interface DerivedApplyStatus {
  isWorkerLoadedCurrent: boolean;
  rawAppStatus: CameraApplicationStatus | undefined;
  needsSetup: boolean;
  isCameraInactive: boolean;
  needsViewRecovery: boolean;
  isRejected: boolean;
  isRejectedSessionRecoverable: boolean;
  isAppliedCurrent: boolean;
}

function deriveApplyStatus(
  appStatus: CameraApplicationStatusResult,
  resuming: { isPending: boolean; isError: boolean },
  resumeKnownConflict: string | null,
): DerivedApplyStatus {
  const isWorkerLoadedCurrent = appStatus.effectiveState === 'LOADED';
  const rawAppStatus = appStatus.verifiedPayload?.status;
  const needsSetup = Boolean(
    appStatus.verifiedPayload && appStatus.effectiveReasonCode === 'CONFIGURATION_NOT_ISSUED',
  );
  const isCameraInactive = Boolean(
    appStatus.verifiedPayload && appStatus.effectiveReasonCode === 'CAMERA_INACTIVE',
  );
  const needsViewRecovery = Boolean(
    rawAppStatus &&
    !needsSetup &&
    !isCameraInactive &&
    (rawAppStatus.viewValidity === 'NEEDS_REVALIDATION' ||
      rawAppStatus.viewValidity === 'UNAVAILABLE' ||
      appStatus.effectiveReasonCode === 'VIEW_UNAVAILABLE'),
  );
  const isRejected = Boolean(
    appStatus.verifiedPayload &&
    !needsSetup &&
    !isCameraInactive &&
    !needsViewRecovery &&
    appStatus.effectiveState === 'REJECTED',
  );
  const isRejectedSessionRecoverable = Boolean(
    isRejected &&
    (appStatus.effectiveReasonCode === 'NO_WORKER_GENERATION' ||
      appStatus.effectiveReasonCode === 'WORKER_GENERATION_STALE'),
  );
  const isAppliedCurrent = Boolean(
    isWorkerLoadedCurrent &&
    !needsSetup &&
    !isCameraInactive &&
    !needsViewRecovery &&
    !resuming.isPending &&
    !resuming.isError &&
    !resumeKnownConflict,
  );

  return {
    isWorkerLoadedCurrent,
    rawAppStatus,
    needsSetup,
    isCameraInactive,
    needsViewRecovery,
    isRejected,
    isRejectedSessionRecoverable,
    isAppliedCurrent,
  };
}

export interface CameraApplySavedBarProps {
  apiUrl: string;
  token: string;
  siteId: string;
  camera: { id: string; siteId: string; name: string; configurationVersion: number };
  setupKey: readonly unknown[];
  canWrite: boolean;
  statusContext?: CameraApplicationStatusContext;
  onUnauthorized: () => void;
  client?: CameraSourceClient;
  policyClient?: Pick<SmartSiteManagementClient, 'readSavedPpePolicy'> &
    Partial<Pick<SmartSiteManagementClient, 'readSavedPpePolicyV21'>>;
  browserUplinkClient?: BrowserCameraUplinkClient;
  controller?: CameraSourceResumeController;
  alwaysShowWhenSupported?: boolean;
  suppressHostUnavailableNotice?: boolean;
  suppressNavDuplicates?: boolean;
  docked?: boolean;
  onOpenRegions?: (trigger: HTMLButtonElement) => void;
  onOpenPpe?: (trigger: HTMLButtonElement) => void;
  onOpenSource?: (trigger: HTMLButtonElement) => void;
}

export function CameraApplySavedBar(props: CameraApplySavedBarProps) {
  const internalController = useCameraSourceResumeController({
    apiUrl: props.apiUrl,
    token: props.token,
    siteId: props.siteId,
    camera: props.camera,
    setupKey: props.setupKey,
    canWrite: props.canWrite,
    enabled: !props.controller && props.canWrite,
    onUnauthorized: props.onUnauthorized,
    client: props.client ?? cameraSourceClient,
    browserUplinkClient: props.browserUplinkClient,
  });
  const controller = props.controller ?? internalController;

  return <CameraApplySavedBarView {...props} controller={controller} />;
}

function CameraApplyBarShell({
  mode,
  tone,
  docked = false,
  configurationVersion,
  statusBadge,
  actions,
  children,
}: {
  mode?: 'browser';
  tone: ApplyBarTone;
  docked?: boolean;
  configurationVersion: number;
  statusBadge: ReactNode;
  actions: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const dotTone =
    tone === 'confirmed'
      ? 'bg-emerald-600'
      : tone === 'error'
        ? 'bg-rose-600'
        : tone === 'warning'
          ? 'bg-amber-500'
          : 'bg-teal-600';
  return (
    <div
      id="camera-sticky-apply-bar"
      data-testid="camera-sticky-apply-bar"
      data-apply-mode={mode}
      data-apply-docked={docked ? 'true' : undefined}
      className={docked ? DOCKED_BAR_SURFACE_CLASSES[tone] : BAR_SURFACE_CLASSES[tone]}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
          {docked && (
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dotTone}`} />
          )}
          <span className="font-semibold text-slate-950">
            {t('cameraSource.savedConfiguration')}
          </span>
          <span className="font-mono font-semibold tabular-nums text-slate-600">
            v{configurationVersion}
          </span>
          {statusBadge}
        </div>
        {actions ? (
          <div
            className={
              docked
                ? 'flex w-full sm:w-auto flex-wrap items-center gap-1.5'
                : 'flex flex-wrap items-center gap-1.5'
            }
          >
            {actions}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function CameraApplySavedBarView({
  policyClient,
  setupKey,
  token,
  siteId,
  camera,
  canWrite,
  statusContext,
  client = cameraSourceClient,
  controller,
  alwaysShowWhenSupported = false,
  suppressHostUnavailableNotice = false,
  suppressNavDuplicates = false,
  docked = false,
  onOpenRegions,
  onOpenPpe,
  onOpenSource,
}: CameraApplySavedBarProps & { controller: CameraSourceResumeController }) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const hostSelectId = useId();
  const submitLockRef = useRef(false);
  const [clickSeq, setClickSeq] = useState(0);
  const appStatus = useCameraApplicationStatus(camera, statusContext);

  const {
    hosts,
    availableHosts,
    hostAccessDenied,
    browserUplinkAccessDenied,
    resumableHosts,
    resumeHostId,
    resumeHost,
    resumeCaps,
    selectHostId,
    resuming,
    revoked,
    sourceBusy,
    refreshingCaps,
    refreshHosts,
    resumeKnownConflict,
    selectedSourceKind,
    browserUplinkSupported,
    isBrowserMode,
    isBrowserStreamActive,
    isBrowserStopping,
    checkingBrowserAck,
    checkBrowserAck,
    triggerResume,
  } = controller;

  const {
    isWorkerLoadedCurrent,
    rawAppStatus,
    needsSetup,
    isCameraInactive,
    needsViewRecovery,
    isRejected,
    isRejectedSessionRecoverable,
    isAppliedCurrent,
  } = deriveApplyStatus(appStatus, resuming, resumeKnownConflict);

  useEffect(() => {
    if (!resuming.isPending) {
      submitLockRef.current = false;
    }
  }, [
    resuming.isPending,
    resuming.status,
    resumeKnownConflict,
    camera.id,
    camera.configurationVersion,
    resumeHostId,
    clickSeq,
  ]);

  // A webcam upload is not evidence that a worker has a usable policy.
  const canGuideBrowser = Boolean(
    policyClient &&
    canWrite &&
    !revoked &&
    !hostAccessDenied &&
    !browserUplinkAccessDenied &&
    isBrowserMode &&
    isBrowserStreamActive &&
    !isBrowserStopping &&
    !isCameraInactive &&
    statusContext?.enabled &&
    camera.siteId === siteId &&
    rawAppStatus?.desiredRevision === camera.configurationVersion &&
    (needsSetup || appStatus.effectiveReasonCode === 'NO_WORKER_GENERATION'),
  );
  const needsBrowserReference = canGuideBrowser && rawAppStatus?.viewValidity === 'UNAVAILABLE';
  const checkPolicy = canGuideBrowser && !needsViewRecovery && !needsBrowserReference;
  const policy = useQuery({
    queryKey: [
      ...setupKey,
      'ppe-policy',
      siteId,
      camera.id,
      'browser-start',
      camera.configurationVersion,
    ],
    enabled: checkPolicy,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!policyClient) throw new Error('Policy reader unavailable');
      const args = [token, siteId, camera.id, null, { signal }] as const;
      const expanded = await policyClient.readSavedPpePolicyV21?.(...args);
      if (expanded && expanded.policy !== null) return false;
      const saved = await policyClient.readSavedPpePolicy(...args);
      return (
        saved.cameraId === camera.id &&
        saved.configurationVersion === camera.configurationVersion &&
        saved.policy === null
      );
    },
  });
  const needsBrowserPolicy = checkPolicy && policy.isSuccess && policy.data === true;

  if (!canWrite || revoked || hostAccessDenied || browserUplinkAccessDenied) {
    return null;
  }

  const savedVsAppliedBadge =
    rawAppStatus && !isWorkerLoadedCurrent
      ? rawAppStatus.reportedRevision !== null &&
        rawAppStatus.reportedRevision !== camera.configurationVersion
        ? t('cameraSource.reportedDiffBadge', { version: rawAppStatus.reportedRevision })
        : rawAppStatus.reportedRevision === null
          ? t('cameraSource.notYetConfirmedBadge')
          : null
      : null;

  const showConfirmedBadge =
    isAppliedCurrent && (!isBrowserMode || (isBrowserStreamActive && !isBrowserStopping));

  const statusBadge = showConfirmedBadge ? (
    <span
      data-testid="camera-apply-confirmed-badge"
      className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-900"
    >
      {t('cameraSource.appliedConfirmedBadge')}
    </span>
  ) : savedVsAppliedBadge ? (
    <span
      data-testid="camera-apply-saved-vs-reported"
      className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-amber-950"
    >
      {savedVsAppliedBadge}
    </span>
  ) : null;

  const openRegionsButton = onOpenRegions ? (
    <button
      type="button"
      data-testid="camera-apply-open-regions"
      className={CAMERA_BUTTON_STYLES.compactSecondary}
      onClick={(event) => onOpenRegions(event.currentTarget)}
    >
      {t('cameraSource.openRegionsAction')}
    </button>
  ) : null;

  const openPpeButton = onOpenPpe ? (
    <button
      type="button"
      data-testid="camera-apply-open-ppe"
      className={CAMERA_BUTTON_STYLES.compactSecondary}
      onClick={(event) => onOpenPpe(event.currentTarget)}
    >
      {t('cameraSource.openPpeAction')}
    </button>
  ) : null;

  const openSourceButton = onOpenSource ? (
    <button
      type="button"
      data-testid="camera-apply-open-source"
      className={CAMERA_BUTTON_STYLES.compactSecondary}
      onClick={(event) => onOpenSource(event.currentTarget)}
    >
      {t('cameraSource.openSourceAction')}
    </button>
  ) : null;

  if (isBrowserMode) {
    const showBrowserApplyBar =
      isBrowserStreamActive ||
      isBrowserStopping ||
      (selectedSourceKind === 'BROWSER' && browserUplinkSupported);
    if (!showBrowserApplyBar) {
      return null;
    }
    if (!alwaysShowWhenSupported && isAppliedCurrent && !isBrowserStopping) {
      return null;
    }
    if (
      !needsBrowserPolicy &&
      !needsBrowserReference &&
      suppressNavDuplicates &&
      (needsViewRecovery || needsSetup) &&
      !isBrowserStopping
    ) {
      return null;
    }

    const browserTone: ApplyBarTone =
      needsBrowserPolicy || needsSetup || isCameraInactive || needsViewRecovery
        ? 'warning'
        : isRejected && isBrowserStreamActive && !isBrowserStopping
          ? 'error'
          : showConfirmedBadge
            ? 'confirmed'
            : 'default';

    const browserActions = needsBrowserReference ? (
      openRegionsButton
    ) : needsBrowserPolicy ? (
      openPpeButton
    ) : needsSetup ? (
      <>
        {openSourceButton}
        {openRegionsButton}
        {openPpeButton}
      </>
    ) : isCameraInactive || isBrowserStopping ? null : isBrowserStreamActive ? (
      <>
        {needsViewRecovery && (
          <>
            {openSourceButton}
            {openRegionsButton}
          </>
        )}
        {isRejected && !needsViewRecovery && (
          <>
            {openRegionsButton}
            {openPpeButton}
          </>
        )}
        <button
          type="button"
          data-testid="camera-sticky-browser-ack-btn"
          className={BROWSER_ACK_BTN_CLASS}
          disabled={appStatus.query.isFetching || revoked}
          onClick={checkBrowserAck}
        >
          {t(
            appStatus.query.isFetching
              ? 'cameraSource.browserCheckingStatus'
              : 'cameraSource.browserCheckStatus',
          )}
        </button>
      </>
    ) : (
      openSourceButton
    );

    const browserBody = needsBrowserReference ? (
      <p role="status" className="mt-1 text-xs text-amber-900">
        {t('cameraSource.browserReferenceNeeded')}
      </p>
    ) : needsBrowserPolicy ? (
      <p
        role="status"
        data-testid="camera-browser-policy-needed"
        className="mt-1 text-xs text-amber-900"
      >
        {t('cameraSource.browserPolicyNeeded')}
      </p>
    ) : needsSetup ? (
      <p
        role="status"
        data-testid="camera-setup-incomplete-guidance"
        className="mt-1.5 text-xs font-medium leading-relaxed text-amber-900"
      >
        {t('cameraSource.completeSetupFirst')}
      </p>
    ) : isCameraInactive ? (
      <p
        role="status"
        data-testid="camera-apply-inactive-guidance"
        className="mt-1.5 text-xs font-medium leading-relaxed text-amber-900"
      >
        {t('cameraSource.cameraInactiveGuidance')}
      </p>
    ) : isBrowserStopping ? (
      <p
        role="status"
        data-testid="camera-browser-stopping-status"
        className="mt-1.5 text-xs font-medium leading-relaxed text-slate-700"
      >
        {t('cameraSource.browserStoppingNote')}
      </p>
    ) : !isBrowserStreamActive ? (
      <p
        data-testid="camera-browser-start-guidance"
        className="mt-1.5 text-xs font-medium leading-relaxed text-slate-700"
      >
        {t('cameraSource.browserStartToApplyNote')}
      </p>
    ) : needsViewRecovery ? (
      <>
        <p
          role="status"
          data-testid="camera-apply-view-recovery-guidance"
          className="mt-1.5 text-xs font-medium leading-relaxed text-amber-900"
        >
          {t('cameraSource.viewRecoveryGuidance')}
        </p>
        {checkingBrowserAck && (
          <p
            role="status"
            data-testid="camera-browser-ack-status"
            className="mt-1 text-xs font-medium text-teal-900"
          >
            {t('cameraSource.browserAckCheckingNote')}
          </p>
        )}
      </>
    ) : isAppliedCurrent ? (
      <p
        role="status"
        data-testid="camera-browser-config-confirmed"
        className="mt-1.5 text-xs font-medium leading-relaxed text-emerald-900"
      >
        {t('cameraSource.browserConfigConfirmed')}
      </p>
    ) : isRejected ? (
      <>
        <p
          role="alert"
          data-testid="camera-apply-rejected-guidance"
          className="mt-1.5 text-xs font-medium leading-relaxed text-rose-900"
        >
          {t('cameraSource.rejectedConfigGuidance', { version: camera.configurationVersion })}
        </p>
        {checkingBrowserAck && (
          <p
            role="status"
            data-testid="camera-browser-ack-status"
            className="mt-1 text-xs font-medium text-teal-900"
          >
            {t('cameraSource.browserAckCheckingNote')}
          </p>
        )}
      </>
    ) : (
      <>
        {!checkingBrowserAck && (
          <p className="mt-1.5 text-xs leading-relaxed text-slate-700">
            {t('cameraSource.browserAutoApplyNote')}
          </p>
        )}
        {checkingBrowserAck && (
          <p
            role="status"
            data-testid="camera-browser-ack-status"
            className="mt-1 text-xs font-medium text-teal-900"
          >
            {t('cameraSource.browserAckCheckingNote')}
          </p>
        )}
      </>
    );

    return (
      <CameraApplyBarShell
        mode="browser"
        tone={browserTone}
        docked={docked}
        configurationVersion={camera.configurationVersion}
        statusBadge={needsBrowserPolicy || needsBrowserReference ? null : statusBadge}
        actions={browserActions}
      >
        {browserBody}
      </CameraApplyBarShell>
    );
  }

  if (!client.resume) {
    return null;
  }

  const supportsResumeOnSelected = Boolean(
    resumeHost?.available && resumeCaps?.configurationResumeSupported === true,
  );
  const hasMultipleResumableHosts = resumableHosts.length > 1;

  if (hosts.isError || (hosts.isSuccess && !availableHosts.length)) {
    if (suppressHostUnavailableNotice) {
      return null;
    }
    const unavailableHosts = hosts.data?.filter((entry) => !entry.available) ?? [];
    const hostUnavailableState = hosts.isError
      ? ({ state: 'error', headingKey: 'cameraSource.hostFetchErrorHeading' } as const)
      : !hosts.data?.length
        ? ({ state: 'empty', headingKey: 'cameraSource.noHostsHeading' } as const)
        : unavailableHosts.length > 0 &&
            unavailableHosts.every((entry) => entry.reason === 'CAMERA_UNBOUND')
          ? ({ state: 'unbound', headingKey: 'cameraSource.unboundHeading' } as const)
          : unavailableHosts.length > 0 &&
              unavailableHosts.every((entry) => entry.reason === 'AGENT_UNAVAILABLE')
            ? ({
                state: 'agent-unavailable',
                headingKey: 'cameraSource.agentUnavailableHeading',
              } as const)
            : ({
                state: 'unavailable',
                headingKey: 'cameraSource.allHostsOfflineHeading',
              } as const);
    return (
      <div
        role="status"
        data-host-state={hostUnavailableState.state}
        className={
          docked
            ? 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 sm:px-3.5 sm:py-2.5 text-xs text-amber-950 shadow-[0_8px_24px_rgba(15,23,42,0.10)]'
            : 'flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950'
        }
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-semibold text-amber-950">{t(hostUnavailableState.headingKey)}</p>
          <p
            data-testid="camera-host-recovery-hint"
            className="leading-relaxed text-amber-900 break-words [overflow-wrap:anywhere]"
          >
            {t('cameraSource.hostUnavailableKeepRecord')}
          </p>
        </div>
        <button
          type="button"
          data-testid="camera-recheck-ai-host"
          className={
            docked
              ? 'inline-flex min-h-11 sm:min-h-8 w-full sm:w-auto shrink-0 items-center justify-center rounded-lg border border-amber-400 bg-white px-3 py-1 text-xs font-semibold hover:bg-amber-100 disabled:opacity-60 cursor-pointer'
              : 'inline-flex min-h-11 sm:min-h-8 shrink-0 items-center justify-center rounded-lg border border-amber-400 bg-white px-3 py-1 text-xs font-semibold hover:bg-amber-100 disabled:opacity-60 cursor-pointer'
          }
          disabled={hosts.isFetching || sourceBusy}
          onClick={() => void refreshHosts()}
        >
          {t(hosts.isFetching ? 'cameraSource.statusChecking' : 'cameraSource.retryHosts')}
        </button>
      </div>
    );
  }

  if (!supportsResumeOnSelected && !hasMultipleResumableHosts) {
    return null;
  }

  if (!alwaysShowWhenSupported && isAppliedCurrent && !resuming.isSuccess) {
    return null;
  }
  if (
    suppressNavDuplicates &&
    (needsViewRecovery || needsSetup) &&
    !resumeKnownConflict &&
    !resuming.isPending &&
    !resuming.isError
  ) {
    return null;
  }

  const showPhysicalApplyButton =
    !needsSetup &&
    !isCameraInactive &&
    !needsViewRecovery &&
    !isAppliedCurrent &&
    (!isRejected ||
      (isRejectedSessionRecoverable && !resuming.isSuccess) ||
      resuming.isPending ||
      resuming.isError ||
      Boolean(resumeKnownConflict));

  const blocked =
    sourceBusy ||
    refreshingCaps ||
    hosts.isError ||
    resuming.isPending ||
    revoked ||
    appStatus.query.isFetching;

  const handleTriggerResume = () => {
    if (
      submitLockRef.current ||
      !supportsResumeOnSelected ||
      blocked ||
      resuming.isSuccess ||
      !showPhysicalApplyButton
    ) {
      return;
    }
    submitLockRef.current = true;
    setClickSeq((seq) => seq + 1);
    triggerResume();
  };

  const physicalTone: ApplyBarTone =
    needsSetup || isCameraInactive || needsViewRecovery || Boolean(resumeKnownConflict)
      ? 'warning'
      : isRejected || (!resumeKnownConflict && resuming.isError)
        ? 'error'
        : isAppliedCurrent
          ? 'confirmed'
          : 'default';

  const hostSelector =
    hasMultipleResumableHosts && showPhysicalApplyButton ? (
      <details
        data-testid="camera-apply-host-details"
        className="group relative min-w-0 text-xs text-slate-700"
      >
        <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
          <span>{t('cameraSource.connectionDetailsToggle')}</span>
          {!resumeHostId && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.25 text-[11px] font-semibold text-amber-900">
              {t('cameraSource.connectionDetailsNeeded')}
            </span>
          )}
        </summary>
        <div
          className={
            docked
              ? 'mt-1.5 min-w-[14rem] rounded-xl border border-slate-200 bg-white p-2.5 shadow-md lg:absolute lg:bottom-full lg:right-0 lg:z-20 lg:mb-2 lg:mt-0'
              : 'mt-1.5 min-w-[14rem] rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm lg:absolute lg:right-0 lg:z-20'
          }
        >
          <label htmlFor={hostSelectId} className="mb-1 block text-xs font-semibold text-slate-800">
            {t('cameraSource.host')}
          </label>
          <select
            id={hostSelectId}
            aria-label={t('cameraSource.host')}
            value={resumeHostId}
            disabled={blocked}
            onChange={(event) => selectHostId(event.target.value)}
            className={`${CAMERA_FIELD_STYLES.input} min-h-8 py-1 text-xs`}
          >
            <option value="">{t('cameraSource.chooseHost')}</option>
            {resumableHosts.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </div>
      </details>
    ) : null;

  const physicalActions = (
    <>
      {hostSelector}
      {resuming.isSuccess &&
        appStatus.canQuery &&
        !isAppliedCurrent &&
        !needsSetup &&
        !needsViewRecovery &&
        !isCameraInactive && (
          <button
            type="button"
            className={CAMERA_BUTTON_STYLES.compactSecondary}
            disabled={appStatus.query.isFetching}
            onClick={() => void appStatus.query.refetch()}
          >
            {t(
              appStatus.query.isFetching
                ? 'cameraSource.browserCheckingStatus'
                : 'cameraSource.refreshReceipt',
            )}
          </button>
        )}
      {needsSetup && (
        <>
          {openSourceButton}
          {openRegionsButton}
          {openPpeButton}
        </>
      )}
      {needsViewRecovery && (
        <>
          {openSourceButton}
          {openRegionsButton}
        </>
      )}
      {isRejected &&
        !needsSetup &&
        !isCameraInactive &&
        !needsViewRecovery &&
        !resuming.isPending &&
        !resuming.isError &&
        !resumeKnownConflict && (
          <>
            {openRegionsButton}
            {openPpeButton}
            {openSourceButton}
          </>
        )}
      {showPhysicalApplyButton && (
        <button
          type="button"
          data-testid="camera-sticky-apply-btn"
          className={docked ? DOCKED_PRIMARY_APPLY_BTN_CLASS : PRIMARY_APPLY_BTN_CLASS}
          disabled={!supportsResumeOnSelected || blocked || resuming.isSuccess}
          onClick={handleTriggerResume}
        >
          {resuming.isSuccess
            ? t('cameraSource.resumeSentWaiting')
            : t(
                getCameraResumeButtonCopyKey({
                  isPending: resuming.isPending,
                  knownConflict: resumeKnownConflict,
                  isError: resuming.isError,
                }),
              )}
        </button>
      )}
    </>
  );

  const physicalBody = resumeKnownConflict ? (
    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
      <p
        role="alert"
        data-testid="camera-resume-known-conflict"
        data-conflict-kind={resumeKnownConflict}
        className="min-w-0 flex-1 text-xs font-medium leading-relaxed text-amber-950"
      >
        {t(getCameraResumeKnownConflictCopyKey(resumeKnownConflict))}
      </p>
      {resumeKnownConflict === 'PPE_POLICY_REQUIRED' && onOpenPpe && (
        <button
          type="button"
          data-testid="camera-conflict-open-ppe"
          className={CAMERA_BUTTON_STYLES.compactSecondary}
          onClick={(event) => onOpenPpe(event.currentTarget)}
        >
          {t('cameraSource.openPpeAction')}
        </button>
      )}
      {resumeKnownConflict === 'BROWSER_UPLINK_ACTIVE' && onOpenSource && (
        <button
          type="button"
          data-testid="camera-conflict-open-source"
          className={CAMERA_BUTTON_STYLES.compactSecondary}
          onClick={(event) => onOpenSource(event.currentTarget)}
        >
          {t('cameraSource.openSourceAction')}
        </button>
      )}
    </div>
  ) : resuming.isError ? (
    <p role="alert" className="mt-1.5 text-xs font-medium leading-relaxed text-rose-900">
      {t('cameraSource.resumeError')}
    </p>
  ) : needsSetup ? (
    <p
      role="status"
      data-testid="camera-setup-incomplete-guidance"
      className="mt-1.5 text-xs font-medium leading-relaxed text-amber-900"
    >
      {t('cameraSource.completeSetupFirst')}
    </p>
  ) : isCameraInactive ? (
    <p
      role="status"
      data-testid="camera-apply-inactive-guidance"
      className="mt-1.5 text-xs font-medium leading-relaxed text-amber-900"
    >
      {t('cameraSource.cameraInactiveGuidance')}
    </p>
  ) : needsViewRecovery ? (
    <p
      role="status"
      data-testid="camera-apply-view-recovery-guidance"
      className="mt-1.5 text-xs font-medium leading-relaxed text-amber-900"
    >
      {t('cameraSource.viewRecoveryGuidance')}
    </p>
  ) : isAppliedCurrent ? (
    <p
      role="status"
      data-testid="camera-apply-confirmed-note"
      className="mt-1.5 text-xs font-medium leading-relaxed text-emerald-900"
    >
      {t('cameraSource.appliedConfirmedNote', { version: camera.configurationVersion })}
    </p>
  ) : resuming.isSuccess && !isWorkerLoadedCurrent && !isRejected ? (
    <p role="status" className="mt-1.5 text-xs font-medium leading-relaxed text-teal-900">
      {t('cameraSource.resumeStarted')}
    </p>
  ) : isRejected ? (
    <p
      role="alert"
      data-testid="camera-apply-rejected-guidance"
      data-rejected-kind={isRejectedSessionRecoverable ? 'session-recoverable' : 'configuration'}
      className="mt-1.5 text-xs font-medium leading-relaxed text-rose-900"
    >
      {t(
        isRejectedSessionRecoverable
          ? 'cameraSource.rejectedSessionGuidance'
          : 'cameraSource.rejectedConfigGuidance',
        { version: camera.configurationVersion },
      )}
    </p>
  ) : !docked && !isWorkerLoadedCurrent && !resuming.isPending ? (
    <p className="mt-1.5 text-xs leading-relaxed text-slate-700">
      {t('cameraSource.applyExplanation')}
    </p>
  ) : null;

  return (
    <CameraApplyBarShell
      tone={physicalTone}
      docked={docked}
      configurationVersion={camera.configurationVersion}
      statusBadge={statusBadge}
      actions={physicalActions}
    >
      {physicalBody}
    </CameraApplyBarShell>
  );
}
