import { useId, useLayoutEffect, useRef, type Ref, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { CameraResponse } from '@smartsite/contracts/management';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { CAMERA_BUTTON_STYLES } from './camera-dialog-styles';
import {
  registerCameraDialogPrimitivesCopy,
  type CameraDialogTranslationKey,
} from './camera-dialog-primitives-copy';

registerCameraDialogPrimitivesCopy();

export interface CameraDiscardBannerProps {
  disabled?: boolean;
  onBeforeFocus?: (previousFocus: HTMLElement | null) => void;
  onKeepEditing: () => void;
  onDiscardChanges: () => void;
}

export function CameraDiscardBanner({
  disabled = false,
  onBeforeFocus,
  onKeepEditing,
  onDiscardChanges,
}: CameraDiscardBannerProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const promptId = useId();
  const bannerRef = useRef<HTMLDivElement>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const capturedReturnFocusRef = useRef(false);

  useLayoutEffect(() => {
    if (!disabled) {
      if (!capturedReturnFocusRef.current) {
        capturedReturnFocusRef.current = true;
        const active =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (active && !bannerRef.current?.contains(active)) {
          onBeforeFocus?.(active);
        }
      }
      keepEditingRef.current?.focus();
    }
  }, [disabled, onBeforeFocus]);

  return (
    <div
      ref={bannerRef}
      onKeyDown={(event) => {
        if (!disabled && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onKeepEditing();
        }
      }}
      className="min-w-0 scroll-mt-20 space-y-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5"
    >
      <p id={promptId} className="text-sm font-medium leading-relaxed text-amber-950 break-words">
        {t('cameraSetup.discardPrompt')}
      </p>
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          ref={keepEditingRef}
          type="button"
          aria-describedby={promptId}
          disabled={disabled}
          onClick={onKeepEditing}
          className={`${CAMERA_BUTTON_STYLES.secondary} min-h-11 scroll-mt-28 sm:min-h-10`}
        >
          {t('zoneSetup.dialog.keepEditing')}
        </button>
        <button
          type="button"
          aria-describedby={promptId}
          disabled={disabled}
          onClick={onDiscardChanges}
          className={`${CAMERA_BUTTON_STYLES.primary} min-h-11 scroll-mt-28 sm:min-h-10`}
        >
          {t('zoneSetup.dialog.discardChanges')}
        </button>
      </div>
    </div>
  );
}

export interface CameraFeedbackNoticeProps {
  kind: 'error' | 'success';
  messageKey: CameraDialogTranslationKey;
  params?: Record<string, string | number>;
}

export function CameraFeedbackNotice({ kind, messageKey, params }: CameraFeedbackNoticeProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  return (
    <p
      role={kind === 'error' ? 'alert' : 'status'}
      className={`min-w-0 rounded-xl border px-3.5 py-2.5 text-sm font-medium leading-relaxed break-words ${
        kind === 'error'
          ? 'border-rose-200 bg-rose-50 text-rose-900'
          : 'border-emerald-200 bg-emerald-50 text-emerald-900'
      }`}
    >
      {t(messageKey, params)}
    </p>
  );
}

export interface CameraManagementMetadataCardProps {
  siteName: string;
  camera: CameraResponse;
}

export function CameraManagementMetadataCard({
  siteName,
  camera,
}: CameraManagementMetadataCardProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const isActive = camera.status === 'ACTIVE';
  return (
    <div className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-sm text-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        <span className="min-w-0 flex-1 text-sm font-semibold text-slate-950 break-words">
          {siteName}
        </span>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold tabular-nums ${
            isActive ? 'text-emerald-800' : 'text-slate-600'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${isActive ? 'bg-emerald-600' : 'bg-slate-400'}`}
          />
          {t(isActive ? 'cameraSetup.manage.statusActive' : 'cameraSetup.manage.statusInactive')} ·
          v{camera.configurationVersion}
        </span>
      </div>
      <p className="text-sm leading-relaxed text-slate-600 break-words">
        {t('cameraSetup.manage.metadataNote')}
      </p>
    </div>
  );
}

export interface CameraConflictBannerProps {
  isRefreshing: boolean;
  onRefresh: () => void;
  refreshButtonRef?: Ref<HTMLButtonElement>;
}

export function CameraConflictBanner({
  isRefreshing,
  onRefresh,
  refreshButtonRef,
}: CameraConflictBannerProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-sm text-amber-950">
      <span className="min-w-0 flex-1 leading-relaxed break-words">
        {t('cameraSetup.manage.conflictNotice')}
      </span>
      <button
        ref={refreshButtonRef}
        type="button"
        disabled={isRefreshing}
        onClick={onRefresh}
        className="inline-flex shrink-0 items-center justify-center rounded-xl border border-amber-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-amber-950 transition-colors hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-900 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
      >
        {isRefreshing ? t('cameraSetup.manage.refreshing') : t('cameraSetup.manage.refreshCamera')}
      </button>
    </div>
  );
}

export interface CameraActivationSectionProps {
  status: 'ACTIVE' | 'INACTIVE';
  confirmStatusChange: boolean;
  disabled: boolean;
  savingStatus: boolean;
  onOpenConfirm: () => void;
  onCancelConfirm: () => void;
  onConfirmStatus: () => void;
  triggerButtonRef?: RefObject<HTMLButtonElement | null>;
  confirmContainerRef?: RefObject<HTMLDivElement | null>;
}

export function CameraActivationSection({
  status,
  confirmStatusChange,
  disabled,
  savingStatus,
  onOpenConfirm,
  onCancelConfirm,
  onConfirmStatus,
  triggerButtonRef,
  confirmContainerRef,
}: CameraActivationSectionProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const confirmationPromptId = useId();
  const isActive = status === 'ACTIVE';
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const internalConfirmContainerRef = useRef<HTMLDivElement>(null);
  const resolvedTriggerRef = triggerButtonRef ?? internalTriggerRef;
  const resolvedConfirmContainerRef = confirmContainerRef ?? internalConfirmContainerRef;
  const cancelConfirmRef = useRef<HTMLButtonElement>(null);
  const shouldRestoreTriggerFocusRef = useRef(false);

  useLayoutEffect(() => {
    if (confirmStatusChange) {
      cancelConfirmRef.current?.focus();
    } else if (shouldRestoreTriggerFocusRef.current) {
      shouldRestoreTriggerFocusRef.current = false;
      resolvedTriggerRef.current?.focus();
    }
  }, [confirmStatusChange, resolvedTriggerRef]);

  return (
    <div className="min-w-0 space-y-3 border-t border-slate-200 pt-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3 min-w-0">
        <div className="min-w-0 flex-1 space-y-1">
          <h4 className="text-sm font-semibold text-slate-900 break-words">
            {t('cameraSetup.manage.activationHeading')}
          </h4>
          <p className="text-sm leading-relaxed text-slate-600 break-words">
            {isActive
              ? t('cameraSetup.manage.deactivationNote')
              : t('cameraSetup.manage.activationNote')}
          </p>
        </div>

        {!confirmStatusChange ? (
          <button
            ref={resolvedTriggerRef}
            type="button"
            disabled={disabled}
            onClick={onOpenConfirm}
            className={`inline-flex shrink-0 items-center justify-center rounded-xl border px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
              isActive
                ? 'border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100 focus-visible:outline-rose-800'
                : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 focus-visible:outline-emerald-800'
            }`}
          >
            {isActive ? t('cameraSetup.manage.deactivateBtn') : t('cameraSetup.manage.activateBtn')}
          </button>
        ) : null}
      </div>

      {confirmStatusChange && (
        <div
          ref={resolvedConfirmContainerRef}
          onKeyDown={(event) => {
            if (!disabled && event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              shouldRestoreTriggerFocusRef.current = true;
              onCancelConfirm();
            }
          }}
          className="min-w-0 space-y-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5"
        >
          <p
            id={confirmationPromptId}
            className="text-sm font-medium leading-relaxed text-amber-950 break-words"
          >
            {isActive
              ? t('cameraSetup.manage.confirmDeactivatePrompt')
              : t('cameraSetup.manage.confirmActivatePrompt')}
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              ref={cancelConfirmRef}
              type="button"
              aria-describedby={confirmationPromptId}
              disabled={disabled}
              onClick={() => {
                shouldRestoreTriggerFocusRef.current = true;
                onCancelConfirm();
              }}
              className={CAMERA_BUTTON_STYLES.compactSecondary}
            >
              {t('zoneSetup.action.cancel')}
            </button>
            <button
              type="button"
              aria-describedby={confirmationPromptId}
              disabled={disabled}
              onClick={onConfirmStatus}
              className={`inline-flex items-center justify-center rounded-xl px-3.5 py-1.5 text-sm font-semibold text-white transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
                isActive
                  ? 'bg-rose-700 hover:bg-rose-800 focus-visible:outline-rose-800'
                  : 'bg-emerald-700 hover:bg-emerald-800 focus-visible:outline-emerald-800'
              }`}
            >
              {savingStatus
                ? t('cameraSetup.manage.updatingStatus')
                : isActive
                  ? t('cameraSetup.manage.confirmDeactivateBtn')
                  : t('cameraSetup.manage.confirmActivateBtn')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
