import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import {
  cameraSourceClient,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
} from '@smartsite/api-client';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { CAMERA_FIELD_STYLES } from './camera-dialog-styles';
import {
  getCameraResumeButtonCopyKey,
  getCameraResumeKnownConflictCopyKey,
} from './camera-resume-conflict';
import './camera-source-copy';
import {
  useCameraApplicationStatus,
  type CameraApplicationStatusContext,
} from './useCameraApplicationStatus';
import {
  useCameraSourceResumeController,
  type CameraSourceResumeController,
} from './useCameraSourceResumeController';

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
  browserUplinkClient?: BrowserCameraUplinkClient;
  controller?: CameraSourceResumeController;
  alwaysShowWhenSupported?: boolean;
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

function CameraApplySavedBarView({
  camera,
  canWrite,
  statusContext,
  client = cameraSourceClient,
  controller,
  alwaysShowWhenSupported = false,
}: CameraApplySavedBarProps & { controller: CameraSourceResumeController }) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const hostSelectId = useId();
  const appStatus = useCameraApplicationStatus(camera, statusContext);
  const isWorkerLoadedCurrent = appStatus.effectiveState === 'LOADED';
  const needsSetup = Boolean(
    appStatus.verifiedPayload && appStatus.effectiveReasonCode === 'CONFIGURATION_NOT_ISSUED',
  );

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

  if (!canWrite || revoked || hostAccessDenied || browserUplinkAccessDenied) {
    return null;
  }

  if (isBrowserMode) {
    const showBrowserApplyBar =
      isBrowserStreamActive ||
      isBrowserStopping ||
      (selectedSourceKind === 'BROWSER' && browserUplinkSupported);
    if (!showBrowserApplyBar) {
      return null;
    }
    if (!alwaysShowWhenSupported && isWorkerLoadedCurrent && !isBrowserStopping) {
      return null;
    }

    return (
      <div
        id="camera-sticky-apply-bar"
        data-testid="camera-sticky-apply-bar"
        data-apply-mode="browser"
        className="min-w-0 rounded-lg border border-slate-200 border-l-[3px] border-l-teal-700 bg-slate-50/90 px-2.5 py-1.5 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-semibold text-slate-950">
              {t('cameraSource.savedConfiguration')}
            </span>
            <span className="font-mono font-semibold tabular-nums text-slate-600">
              v{camera.configurationVersion}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {needsSetup ? (
              <p
                role="status"
                data-testid="camera-setup-incomplete-guidance"
                className="max-w-sm text-xs font-medium text-amber-900"
              >
                {t('cameraSource.completeSetupFirst')}
              </p>
            ) : isBrowserStopping ? (
              <p
                role="status"
                data-testid="camera-browser-stopping-status"
                className="text-xs font-medium text-slate-700"
              >
                {t('cameraSource.browserStoppingNote')}
              </p>
            ) : isBrowserStreamActive ? (
              <button
                type="button"
                data-testid="camera-sticky-browser-ack-btn"
                className="inline-flex min-h-8 items-center justify-center rounded-lg border border-teal-700/30 bg-white px-3 py-1 text-xs font-semibold text-teal-900 transition-colors hover:border-teal-700/60 hover:bg-teal-50/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                disabled={appStatus.query.isFetching || revoked}
                onClick={checkBrowserAck}
              >
                {t(
                  appStatus.query.isFetching
                    ? 'cameraSource.browserCheckingStatus'
                    : 'cameraSource.browserCheckStatus',
                )}
              </button>
            ) : (
              <p
                data-testid="camera-browser-start-guidance"
                className="max-w-md text-xs font-medium text-slate-700"
              >
                {t('cameraSource.browserStartToApplyNote')}
              </p>
            )}
          </div>
        </div>
        {!needsSetup && !isBrowserStopping && isBrowserStreamActive && (
          <>
            {isWorkerLoadedCurrent ? (
              <p
                role="status"
                data-testid="camera-browser-config-confirmed"
                className="mt-1 text-xs font-medium text-emerald-900"
              >
                {t('cameraSource.browserConfigConfirmed')}
              </p>
            ) : (
              <>
                <p className="mt-1 text-xs text-slate-700">
                  {t('cameraSource.browserAutoApplyNote')}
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
            )}
          </>
        )}
      </div>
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
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
      >
        <span>
          {t(
            hosts.isError || hosts.data?.length
              ? 'cameraSource.agentUnavailableHeading'
              : 'cameraSource.noHostsHeading',
          )}
        </span>
        <button
          type="button"
          data-testid="camera-recheck-ai-host"
          className="rounded-lg border border-amber-400 bg-white px-3 py-2 font-semibold hover:bg-amber-100 disabled:opacity-60"
          disabled={hosts.isFetching || sourceBusy}
          onClick={() => void hosts.refetch()}
        >
          {t(hosts.isFetching ? 'cameraSource.statusChecking' : 'cameraSource.retryHosts')}
        </button>
      </div>
    );
  }

  if (!supportsResumeOnSelected && !hasMultipleResumableHosts) {
    return null;
  }

  if (
    !alwaysShowWhenSupported &&
    isWorkerLoadedCurrent &&
    !resuming.isPending &&
    !resuming.isSuccess &&
    !resuming.isError &&
    !resumeKnownConflict
  ) {
    return null;
  }

  const blocked = sourceBusy || refreshingCaps || hosts.isError || resuming.isPending || revoked;

  return (
    <div
      id="camera-sticky-apply-bar"
      data-testid="camera-sticky-apply-bar"
      className="min-w-0 rounded-lg border border-slate-200 border-l-[3px] border-l-teal-700 bg-slate-50/90 px-2.5 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold text-slate-950">
            {t('cameraSource.savedConfiguration')}
          </span>
          <span className="font-mono font-semibold tabular-nums text-slate-600">
            v{camera.configurationVersion}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {hasMultipleResumableHosts && (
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
              <div className="mt-1.5 min-w-[14rem] rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm lg:absolute lg:right-0 lg:z-20">
                <label
                  htmlFor={hostSelectId}
                  className="mb-1 block text-xs font-semibold text-slate-800"
                >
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
          )}
          {needsSetup ? (
            <p
              role="status"
              data-testid="camera-setup-incomplete-guidance"
              className="max-w-sm text-xs font-medium text-amber-900"
            >
              {t('cameraSource.completeSetupFirst')}
            </p>
          ) : (
            <button
              type="button"
              data-testid="camera-sticky-apply-btn"
              className="inline-flex min-h-8 items-center justify-center rounded-lg border border-teal-700/30 bg-white px-3 py-1 text-xs font-semibold text-teal-900 transition-colors hover:border-teal-700/60 hover:bg-teal-50/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              disabled={!supportsResumeOnSelected || blocked || resuming.isSuccess}
              onClick={triggerResume}
            >
              {t(
                getCameraResumeButtonCopyKey({
                  isPending: resuming.isPending,
                  knownConflict: resumeKnownConflict,
                  isError: resuming.isError,
                }),
              )}
            </button>
          )}
        </div>
      </div>
      {!isWorkerLoadedCurrent &&
        !needsSetup &&
        !resuming.isSuccess &&
        !resuming.isPending &&
        !resuming.isError && (
          <p className="mt-1 text-sm text-slate-700">{t('cameraSource.applyExplanation')}</p>
        )}
      {resuming.isSuccess && !isWorkerLoadedCurrent && (
        <p role="status" className="mt-1 text-xs font-medium text-teal-900">
          {t('cameraSource.resumeStarted')}
        </p>
      )}
      {resumeKnownConflict && (
        <p
          role="alert"
          data-testid="camera-resume-known-conflict"
          data-conflict-kind={resumeKnownConflict}
          className="mt-1 text-xs font-medium text-amber-950"
        >
          {t(getCameraResumeKnownConflictCopyKey(resumeKnownConflict))}
        </p>
      )}
      {!resumeKnownConflict && resuming.isError && (
        <p role="alert" className="mt-1 text-xs font-medium text-rose-900">
          {t('cameraSource.resumeError')}
        </p>
      )}
    </div>
  );
}
