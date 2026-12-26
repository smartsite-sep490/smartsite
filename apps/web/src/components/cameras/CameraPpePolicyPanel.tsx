import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  type SavedPpePolicyV21 as SavedPpePolicy,
  type SmartSiteManagementClient,
} from '@smartsite/api-client';
import { parseCameraObservationZones } from '@smartsite/contracts/camera-observation-zones';
import {
  parseCameraPpePolicyV21 as parseCameraPpePolicy,
  type CameraPolicyPpeItemV21 as PpeItem,
} from '@smartsite/contracts/camera-ppe-policy-v21';
import {
  parseCameraPpePolicy as parseLegacyCameraPolicy,
  parseRegionPpePolicy as parseLegacyRegionPolicy,
} from '@smartsite/contracts/camera-ppe-policy';
import type { CameraResponse } from '@smartsite/contracts/management';
import { PPE_FAMILY_CATALOG } from '@smartsite/contracts/ppe-items';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { CAMERA_BUTTON_STYLES, CAMERA_FIELD_STYLES } from './camera-dialog-styles';
import { CameraDiscardBanner } from './CameraDialogPrimitives';
import {
  CameraDefaultImpactCard,
  CameraDefaultSummaryCard,
  EffectivePpePreviewBox,
  RegionEffectivePolicyList,
  SavedVsAppliedBanner,
  type RegionPolicyItemView,
  type ZoneIdentity,
} from './CameraPpeOverview';
import {
  useCameraApplicationStatus,
  type CameraApplicationStatusContext,
} from './useCameraApplicationStatus';
import {
  PPE_FAMILY_LABEL_KEY,
  PPE_ITEM_LABEL_KEY,
  PPE_UNSUPPORTED_REASON_KEY,
  registerCameraPpePolicyCopy,
  type CameraPpeCopyKey,
} from './camera-ppe-policy-copy';
import {
  parsePolicyDraft,
  parseSavedCameraPolicy,
  resolveDraftEffectivePreview,
  resolvePpeMutationErrorKey,
  resolveRegionEffectivePolicy,
  resolveSavedVsAppliedState,
  type PpePolicyDraft,
} from './camera-ppe-policy-model';

registerCameraPpePolicyCopy();

type Client = Pick<
  SmartSiteManagementClient,
  | 'readSavedPpePolicy'
  | 'listRegions'
  | 'initializePpePolicy'
  | 'updateCameraPpePolicy'
  | 'updateRegionPpePolicy'
  | 'activateRegionWithPpePolicy'
> &
  Partial<
    Pick<
      SmartSiteManagementClient,
      | 'listZones'
      | 'getCameraObservationZones'
      | 'readSavedPpePolicyV21'
      | 'initializePpePolicyV21'
      | 'updateCameraPpePolicyV21'
      | 'updateRegionPpePolicyV21'
      | 'activateRegionWithPpePolicyV21'
    >
  >;

export interface CameraPpeContext {
  client: Client;
  token: string;
  siteId: string;
  setupKey: readonly unknown[];
  onUnauthorized: () => void;
  onPolicySaved?: (cameraId: string) => void;
}

const empty: PpePolicyDraft = { mode: '' };

const SELECTABLE_PPE_CATALOG = PPE_FAMILY_CATALOG.filter((entry) => entry.policySelectable);
const NON_SELECTABLE_PPE_CATALOG = PPE_FAMILY_CATALOG.filter((entry) => !entry.policySelectable);

function readHttpStatus(error: unknown): number | undefined {
  if (error instanceof ApiError && typeof error.status === 'number') return error.status;
  if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number') {
    return error.status;
  }
  return undefined;
}

function isUnauthorizedError(error: unknown): boolean {
  return readHttpStatus(error) === 401;
}

function readHardDenialStatus(error: unknown): 401 | 403 | 404 | null {
  const status = readHttpStatus(error);
  if (status === 401 || status === 403 || status === 404) return status;
  return null;
}

export function PolicyFields({
  value,
  onChange,
  allowInherit,
  label,
  readOnly = false,
  scopeKey,
  allowMask = false,
  focusTarget,
  flat = false,
}: {
  focusTarget?: React.Ref<HTMLFieldSetElement>;
  value: PpePolicyDraft;
  onChange: (draft: PpePolicyDraft) => void;
  allowInherit: boolean;
  label: string;
  readOnly?: boolean;
  scopeKey?: string;
  allowMask?: boolean;
  flat?: boolean;
}) {
  const selectableCatalog: readonly { item: PpeItem }[] = allowMask
    ? [...SELECTABLE_PPE_CATALOG, { item: 'MASK' }]
    : SELECTABLE_PPE_CATALOG;
  const nonSelectableCatalog = NON_SELECTABLE_PPE_CATALOG.filter(
    (entry) => !allowMask || entry.item !== 'MASK',
  );
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const fieldId = useId();
  const readinessGuidanceId = `${fieldId}-readiness-guidance`;
  const explicitErrorId = `${fieldId}-explicit-error`;
  const disabledErrorId = `${fieldId}-disabled-error`;
  const [remembered, setRemembered] = useState<{
    scopeKey: string | undefined;
    requiredPpe: readonly PpeItem[];
    reason: string;
  }>(() => ({
    scopeKey,
    requiredPpe: value.requiredPpe ?? [],
    reason: value.reason ?? '',
  }));
  const activeRememberedPpe =
    remembered.scopeKey === scopeKey ? remembered.requiredPpe : (value.requiredPpe ?? []);
  const activeRememberedReason =
    remembered.scopeKey === scopeKey ? remembered.reason : (value.reason ?? '');

  const isExplicitEmpty =
    !readOnly && value.mode === 'EXPLICIT' && (value.requiredPpe?.length ?? 0) === 0;
  const rawReason = value.reason ?? '';
  const trimmedReason = rawReason.trim();
  const hasInvalidReasonFormat = trimmedReason.length > 500 || /[\p{Cc}\p{Cs}]/u.test(rawReason);
  const disabledValidationKey: CameraPpeCopyKey | null =
    !readOnly && value.mode === 'DISABLED'
      ? trimmedReason.length === 0
        ? 'cameraPpe.validationDisabledReasonRequired'
        : hasInvalidReasonFormat
          ? 'cameraPpe.validationDisabledReasonInvalid'
          : null
      : null;

  const activeFieldsetErrorId = isExplicitEmpty
    ? explicitErrorId
    : disabledValidationKey
      ? disabledErrorId
      : undefined;
  const explicitGroupDescribedBy = [readinessGuidanceId, isExplicitEmpty ? explicitErrorId : null]
    .filter(Boolean)
    .join(' ');

  return (
    <fieldset
      ref={focusTarget}
      tabIndex={focusTarget ? -1 : undefined}
      aria-describedby={activeFieldsetErrorId}
      className={
        flat
          ? 'grid scroll-mt-28 gap-2.5 min-w-0 focus:outline-2 focus:outline-offset-2 focus:outline-slate-900'
          : 'grid scroll-mt-28 gap-2.5 rounded-xl border border-slate-200 bg-white p-3 min-w-0 focus:outline-2 focus:outline-offset-2 focus:outline-slate-900'
      }
    >
      <legend className={flat ? 'sr-only' : 'px-1 text-xs font-semibold text-slate-600'}>
        {label}
      </legend>
      <label className="grid gap-1 text-xs font-semibold text-slate-700">
        <span>{t('cameraPpe.mode')}</span>
        <SmartNativeSelect
          className={`${CAMERA_FIELD_STYLES.input} h-auto min-h-11 sm:min-h-10`}
          value={value.mode}
          onChange={(event) => {
            const nextMode = event.target.value;
            const currentPpe =
              value.mode === 'EXPLICIT' && value.requiredPpe?.length
                ? value.requiredPpe
                : activeRememberedPpe;
            const currentReason =
              value.mode === 'DISABLED' && value.reason ? value.reason : activeRememberedReason;
            setRemembered({ scopeKey, requiredPpe: currentPpe, reason: currentReason });
            if (nextMode === 'EXPLICIT') {
              onChange({
                mode: 'EXPLICIT',
                ...(currentPpe.length > 0 ? { requiredPpe: [...currentPpe] } : {}),
              });
              return;
            }
            if (nextMode === 'DISABLED') {
              onChange({
                mode: 'DISABLED',
                ...(currentReason ? { reason: currentReason } : {}),
              });
              return;
            }
            onChange({ mode: nextMode });
          }}
        >
          <option value="">{t('cameraPpe.choose')}</option>
          <option value="EXPLICIT">{t('cameraPpe.EXPLICIT')}</option>
          <option value="DISABLED">{t('cameraPpe.DISABLED')}</option>
          {allowInherit && <option value="INHERIT">{t('cameraPpe.INHERIT')}</option>}
        </SmartNativeSelect>
      </label>
      {value.mode === 'EXPLICIT' && (
        <div className="grid gap-2 min-w-0">
          <div
            role="group"
            aria-label={t('cameraPpe.requiredItemsGroup')}
            aria-describedby={explicitGroupDescribedBy}
            className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2 sm:flex sm:flex-wrap min-w-0"
          >
            {selectableCatalog.map(({ item }) => {
              const isChecked = value.requiredPpe?.includes(item) ?? false;
              const itemDescribedBy = [
                readinessGuidanceId,
                isExplicitEmpty ? explicitErrorId : null,
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <label
                  key={item}
                  className={`inline-flex min-h-11 sm:min-h-9 w-full sm:w-auto items-center gap-2 rounded-lg border px-3 py-2 sm:py-1.5 text-sm font-medium cursor-pointer transition-colors min-w-0 ${
                    isChecked
                      ? 'border-slate-900 bg-slate-900/[0.05] text-slate-950'
                      : 'border-slate-200 bg-slate-50/50 text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 rounded border-slate-300 accent-slate-900"
                    checked={isChecked}
                    aria-invalid={isExplicitEmpty ? 'true' : undefined}
                    aria-describedby={itemDescribedBy}
                    onChange={(event) =>
                      onChange({
                        mode: 'EXPLICIT',
                        requiredPpe: event.target.checked
                          ? [...(value.requiredPpe ?? []), item]
                          : (value.requiredPpe ?? []).filter((entry) => entry !== item),
                      })
                    }
                  />
                  <span className="min-w-0 break-words leading-snug">
                    {t(PPE_ITEM_LABEL_KEY[item])}
                  </span>
                </label>
              );
            })}
          </div>
          <p
            id={readinessGuidanceId}
            data-testid="ppe-readiness-guidance"
            className="text-xs leading-relaxed text-slate-600 break-words"
          >
            {t('cameraPpe.readinessGuidanceNote')}
          </p>
          {isExplicitEmpty && (
            <p
              id={explicitErrorId}
              data-testid="ppe-policy-explicit-validation"
              className="text-xs font-medium text-rose-700 break-words"
            >
              {t('cameraPpe.validationExplicitEmpty')}
            </p>
          )}
          {nonSelectableCatalog.length > 0 && (
            <details
              data-testid="ppe-catalog-not-selectable"
              className="group min-w-0 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-3 py-2 text-xs text-slate-600"
            >
              <summary className="flex min-h-10 sm:min-h-7 cursor-pointer list-none items-center justify-between gap-2 py-0.5 font-medium text-slate-700 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
                <span className="min-w-0 break-words">
                  {t('cameraPpe.catalogUnsupportedSummary', {
                    unsupportedCount: nonSelectableCatalog.length,
                    totalCount: PPE_FAMILY_CATALOG.length,
                    names: nonSelectableCatalog
                      .map((entry) => t(PPE_FAMILY_LABEL_KEY[entry.item]))
                      .join(', '),
                  })}
                </span>
                <span
                  aria-hidden="true"
                  className="shrink-0 text-xs text-slate-500 transition-transform duration-150 group-open:rotate-180"
                >
                  ▾
                </span>
              </summary>
              <div className="mt-2 space-y-2 border-t border-slate-200/80 pt-2">
                <ul className="space-y-1.5">
                  {nonSelectableCatalog.map((entry) => (
                    <li
                      key={entry.item}
                      data-ppe-family={entry.item}
                      data-unsupported-reason={entry.unsupportedReasonCode}
                      data-observation-semantics={entry.observationSemantics}
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 space-y-0.5"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-slate-800">
                          {t(PPE_FAMILY_LABEL_KEY[entry.item])}
                        </span>
                        <span className="rounded bg-amber-50 border border-amber-200/80 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                          {t(
                            entry.observationSemantics === 'PRESENT_ONLY'
                              ? 'cameraPpe.catalogSemanticsPresentOnly'
                              : 'cameraPpe.catalogSemanticsContractPending',
                          )}
                        </span>
                      </div>
                      <p className="text-xs leading-snug text-slate-600 break-words">
                        {t(PPE_UNSUPPORTED_REASON_KEY[entry.unsupportedReasonCode])}
                      </p>
                    </li>
                  ))}
                </ul>
                <p
                  data-testid="ppe-catalog-boundary-note"
                  className="text-xs leading-snug text-slate-500 break-words"
                >
                  {t('cameraPpe.catalogBoundaryNote', {
                    totalCount: PPE_FAMILY_CATALOG.length,
                    selectableCount: selectableCatalog.length,
                    unsupportedCount: nonSelectableCatalog.length,
                  })}
                </p>
              </div>
            </details>
          )}
        </div>
      )}
      {value.mode === 'DISABLED' && (
        <div className="grid gap-1.5 min-w-0">
          <label className="grid gap-1 text-sm font-medium text-slate-800">
            <span>{t('cameraPpe.reason')}</span>
            <input
              className={`${CAMERA_FIELD_STYLES.input} min-h-11 sm:min-h-10`}
              value={value.reason ?? ''}
              maxLength={500}
              aria-invalid={disabledValidationKey ? 'true' : undefined}
              aria-describedby={disabledValidationKey ? disabledErrorId : undefined}
              onChange={(event) => onChange({ mode: 'DISABLED', reason: event.target.value })}
            />
          </label>
          {disabledValidationKey && (
            <p
              id={disabledErrorId}
              data-testid="ppe-policy-disabled-validation"
              className="text-xs font-medium text-rose-700 break-words"
            >
              {t(disabledValidationKey)}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

export type PolicyDraftState = {
  dirty: boolean;
  saving: boolean;
  hasError?: boolean;
  scopeKey?: string;
};

export function CameraPpePolicyPanel({
  onDraftStateChange,
  context,
  cameraId,
  canWrite,
  saveDisabled = false,
  camera,
  statusContext,
  visible = true,
  expandSignal = 0,
  defaultOpen = false,
  embeddedInTab = false,
  onOpenChange,
  onOpenReference,
  onOpenApply,
}: {
  context: CameraPpeContext;
  cameraId: string;
  canWrite: boolean;
  saveDisabled?: boolean;
  camera?: CameraResponse;
  statusContext?: CameraApplicationStatusContext;
  visible?: boolean;
  expandSignal?: number;
  onDraftStateChange?: (state: PolicyDraftState) => void;
  defaultOpen?: boolean;
  embeddedInTab?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  onOpenReference?: (trigger: HTMLButtonElement) => void;
  onOpenApply?: () => void;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const panelScopeKey = `${context.siteId}:${cameraId}`;
  const [panelState, setPanelState] = useState<{
    scope: string;
    manualOpen: boolean;
    editor: PolicyDraftState;
    confirmClose: boolean;
    dismissedSignal: number;
  }>(() => ({
    scope: panelScopeKey,
    manualOpen: defaultOpen,
    editor: { dirty: false, saving: false, hasError: false, scopeKey: panelScopeKey },
    confirmClose: false,
    dismissedSignal: 0,
  }));
  const scopedPanel =
    panelState.scope === panelScopeKey
      ? panelState
      : {
          scope: panelScopeKey,
          manualOpen: defaultOpen,
          editor: { dirty: false, saving: false, hasError: false, scopeKey: panelScopeKey },
          confirmClose: false,
          dismissedSignal: 0,
        };
  const { manualOpen, editor, confirmClose, dismissedSignal } = scopedPanel;
  const handleEditorStateChange = useCallback(
    (nextEditor: PolicyDraftState) => {
      setPanelState((prev) => {
        const base =
          prev.scope === panelScopeKey
            ? prev
            : {
                scope: panelScopeKey,
                manualOpen: defaultOpen,
                editor: { dirty: false, saving: false, hasError: false, scopeKey: panelScopeKey },
                confirmClose: false,
                dismissedSignal: 0,
              };
        if (
          prev.scope === panelScopeKey &&
          base.editor.dirty === nextEditor.dirty &&
          base.editor.saving === nextEditor.saving &&
          Boolean(base.editor.hasError) === Boolean(nextEditor.hasError)
        ) {
          return prev;
        }
        return {
          ...base,
          editor: { ...nextEditor, scopeKey: panelScopeKey },
        };
      });
    },
    [panelScopeKey, defaultOpen],
  );
  useLayoutEffect(() => {
    onDraftStateChange?.({ ...editor, scopeKey: panelScopeKey });
  }, [editor, panelScopeKey, onDraftStateChange]);
  useLayoutEffect(
    () => () =>
      onDraftStateChange?.({
        dirty: false,
        saving: false,
        hasError: false,
        scopeKey: panelScopeKey,
      }),
    [panelScopeKey, onDraftStateChange],
  );
  const sectionRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const open = manualOpen || (expandSignal > 0 && expandSignal !== dismissedSignal);

  useEffect(() => {
    // Wait for the router to reveal the parked editor before scrolling.
    if (
      visible &&
      !editor.hasError &&
      expandSignal > 0 &&
      expandSignal !== dismissedSignal &&
      !sectionRef.current?.contains(document.activeElement)
    ) {
      // A tall panel can span the viewport. Nearest then leaves the heading offscreen.
      if (embeddedInTab) toggleRef.current?.focus({ preventScroll: true });
      if (!embeddedInTab || !sectionRef.current?.closest('[data-testid^="camera-guided-step-"]')) {
        sectionRef.current?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
      }
    }
  }, [visible, editor.hasError, expandSignal, dismissedSignal, embeddedInTab]);

  const closeEditor = () => {
    setPanelState({
      scope: panelScopeKey,
      manualOpen: false,
      editor: { dirty: false, saving: false, hasError: false, scopeKey: panelScopeKey },
      confirmClose: false,
      dismissedSignal: expandSignal,
    });
    onOpenChange?.(false);
  };
  const toggleOpen = () => {
    if (open) {
      if (editor.saving) return;
      if (editor.dirty) {
        setPanelState({ ...scopedPanel, confirmClose: true });
      } else {
        closeEditor();
      }
    } else {
      setPanelState({ ...scopedPanel, manualOpen: true });
      onOpenChange?.(true);
    }
  };

  return (
    <section
      ref={sectionRef}
      data-testid="camera-ppe-policy-panel"
      data-tour-anchor={embeddedInTab ? undefined : 'camera-setup-ppe-policy'}
      className={
        embeddedInTab
          ? 'min-w-0 scroll-mt-20 bg-white px-3.5 py-3 sm:px-4'
          : 'min-w-0 scroll-mt-20 rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
      }
    >
      <div
        className={
          embeddedInTab && open ? 'sr-only' : 'flex flex-wrap items-center justify-between gap-2'
        }
      >
        <div className="min-w-0 space-y-0.5">
          <button
            type="button"
            ref={toggleRef}
            aria-expanded={open}
            disabled={editor.saving}
            className={
              embeddedInTab && open
                ? 'inline-flex min-h-11 sm:min-h-7 items-center gap-1.5 rounded-lg text-left text-xs font-semibold text-slate-600 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer'
                : 'inline-flex min-h-11 sm:min-h-9 items-center gap-2 rounded-lg text-left text-base font-bold tracking-tight text-slate-950 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer'
            }
            onClick={toggleOpen}
          >
            <span>{t('cameraPpe.title')}</span>
            <span aria-hidden="true" className="text-xs font-medium text-slate-500">
              {open ? '▾' : '▸'}
            </span>
          </button>
          {(!embeddedInTab || !open) && (
            <p className="text-sm text-slate-600 leading-relaxed">{t('cameraPpe.subtitle')}</p>
          )}
        </div>
      </div>
      {open && confirmClose && editor.dirty && (
        <CameraDiscardBanner
          disabled={editor.saving}
          onKeepEditing={() => setPanelState({ ...scopedPanel, confirmClose: false })}
          onDiscardChanges={closeEditor}
        />
      )}
      {open && (
        <PolicyEditor
          onDraftStateChange={handleEditorStateChange}
          key={JSON.stringify([context.siteId, cameraId, canWrite])}
          context={context}
          cameraId={cameraId}
          canWrite={canWrite}
          saveDisabled={saveDisabled}
          camera={camera}
          statusContext={statusContext}
          embeddedInTab={embeddedInTab}
          returnFocusSignal={visible ? expandSignal : 0}
          onOpenReference={onOpenReference}
          onOpenApply={onOpenApply}
        />
      )}
    </section>
  );
}

function PolicyEditor({
  onDraftStateChange,
  context,
  cameraId,
  canWrite,
  saveDisabled = false,
  camera: cameraRecord,
  statusContext,
  embeddedInTab = false,
  returnFocusSignal = 0,
  onOpenReference,
  onOpenApply,
}: {
  onDraftStateChange: (state: PolicyDraftState) => void;
  context: CameraPpeContext;
  cameraId: string;
  canWrite: boolean;
  saveDisabled?: boolean;
  camera?: CameraResponse;
  statusContext?: CameraApplicationStatusContext;
  embeddedInTab?: boolean;
  returnFocusSignal?: number;
  onOpenReference?: (trigger: HTMLButtonElement) => void;
  onOpenApply?: () => void;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const cache = useQueryClient();
  const { client, token, siteId } = context;
  const key = useMemo(
    () => [...context.setupKey, 'ppe-policy', siteId, cameraId],
    [context.setupKey, siteId, cameraId],
  );
  const args = [token, siteId, cameraId] as const;
  const expanded = Boolean(
    client.readSavedPpePolicyV21 &&
    client.initializePpePolicyV21 &&
    client.updateCameraPpePolicyV21 &&
    client.updateRegionPpePolicyV21 &&
    client.activateRegionWithPpePolicyV21,
  );
  const [regionId, setRegionId] = useState('');
  const [cameraDraft, setCameraDraft] = useState<PpePolicyDraft>();
  // Anchor each editable scope to the version the operator actually saw.
  const [draftVersions, setDraftVersions] = useState<Record<string, number>>({});
  const [bindings, setBindings] = useState<Record<string, PpePolicyDraft>>({});
  const draft = regionId ? bindings[regionId] : cameraDraft;
  const otherDraftCount = Object.keys(bindings).filter((id) => id !== regionId).length;
  const firstIncomplete = useRef<HTMLFieldSetElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const saveErrorAlertRef = useRef<HTMLDivElement>(null);
  const reviewAlertRef = useRef<HTMLDivElement>(null);
  const denialAlertRef = useRef<HTMLDivElement>(null);
  const restoreFocusAfterReviewRef = useRef(false);
  const saveErrorSeqRef = useRef(0);
  const [saveErrorFocus, setSaveErrorFocus] = useState<{
    seq: number;
    kind: 'mutation' | 'conflict' | 'denial';
  } | null>(null);
  const lastFocusedSaveErrorRef = useRef<{
    seq: number;
    target: 'denial' | 'review' | 'mutation';
  } | null>(null);
  const prevReturnFocusSignalRef = useRef(returnFocusSignal);
  const saveHintId = useId();
  const reviewAlertId = useId();
  const saveErrorId = useId();
  const queueSaveErrorFocus = (kind: 'mutation' | 'conflict' | 'denial') => {
    saveErrorSeqRef.current += 1;
    setSaveErrorFocus({ seq: saveErrorSeqRef.current, kind });
  };
  const focusFeedback = (element: HTMLElement | null) => {
    if (!element) return;
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  };
  const clearDraft = ({ regionId, initial }: { regionId: string; initial: boolean }) => {
    setDraftVersions((prev) => {
      if (initial) return {};
      const remaining = { ...prev };
      delete remaining[regionId];
      return remaining;
    });
    if (!regionId) setCameraDraft(undefined);
    if (initial) setBindings({});
    else if (regionId)
      setBindings((prev) => {
        const next = { ...prev };
        delete next[regionId];
        return next;
      });
  };
  const [receipt, setReceipt] = useState<number>();
  const receiptRef = useRef<HTMLParagraphElement>(null);
  const retryRequested = useRef(false);
  const [deletedRegionNotice, setDeletedRegionNotice] = useState(false);
  const [latchedDenial, setLatchedDenial] = useState<{
    scope: string;
    status: 401 | 403 | 404;
  } | null>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const scopeHintId = useId();
  const focusEditor = () => {
    editorHeading.current?.focus({ preventScroll: true });
    editorHeading.current?.scrollIntoView?.({ block: 'start' });
  };
  const submittingRef = useRef(false);
  const currentZoneScope = `${siteId.trim().toLowerCase()}::${cameraId.trim().toLowerCase()}::${token}`;
  const activeZoneScopeRef = useRef(currentZoneScope);
  const isScopeDenied = latchedDenial?.scope === currentZoneScope;

  const camera = useQuery({
    queryKey: [...key, 'camera'],
    queryFn: async ({ signal }) => {
      if (expanded) {
        const saved = await client.readSavedPpePolicyV21!(...args, null, { signal });
        if (saved.policy !== null) return { ...saved, expanded: true };
      }
      return { ...(await client.readSavedPpePolicy(...args, null, { signal })), expanded: false };
    },
    enabled: !isScopeDenied,
    retry: false,
  });

  const regions = useQuery({
    queryKey: [...key, 'regions'],
    enabled: !isScopeDenied,
    queryFn: async ({ signal }) => {
      const first = await client.listRegions(...args, { limit: 100 }, { signal });
      const rows = [...first.items];
      while (rows.length < first.total) {
        const next = await client.listRegions(
          ...args,
          { offset: rows.length, limit: 100 },
          { signal },
        );
        if (!next.items.length || next.total !== first.total) {
          throw new Error('Region inventory changed');
        }
        rows.push(...next.items);
      }
      if (
        new Set(rows.map((row) => row.id)).size !== rows.length ||
        rows.some((row) => row.cameraId !== cameraId)
      ) {
        throw new Error('Invalid Region inventory');
      }
      return rows;
    },
    retry: false,
  });

  const listZonesFn = client.listZones;
  const obsZonesFn = client.getCameraObservationZones;
  useLayoutEffect(() => {
    activeZoneScopeRef.current = currentZoneScope;
    submittingRef.current = false;
    lastFocusedSaveErrorRef.current = null;
    return () => {
      activeZoneScopeRef.current = '';
      submittingRef.current = false;
    };
  }, [currentZoneScope]);

  const zones = useQuery({
    queryKey: [...key, 'zones', siteId.trim().toLowerCase(), cameraId.trim().toLowerCase()],
    enabled:
      !isScopeDenied && (typeof obsZonesFn === 'function' || typeof listZonesFn === 'function'),
    queryFn: async ({ signal }) => {
      const map = new Map<string, ZoneIdentity>();
      const requestScope = currentZoneScope;
      const expectedSite = siteId.trim().toLowerCase();
      const expectedCamera = cameraId.trim().toLowerCase();
      const isCurrentScope = () => !signal.aborted && activeZoneScopeRef.current === requestScope;

      // Configuration writers are Site Managers; their Zone metadata API is listZones.
      // The monitoring projection intentionally requires Officer/Admin access.
      if (
        typeof obsZonesFn === 'function' &&
        (!canWrite || typeof listZonesFn !== 'function') &&
        isCurrentScope()
      ) {
        try {
          const firstRaw = await obsZonesFn.call(
            client,
            token,
            siteId,
            cameraId,
            { offset: 0, limit: 20 },
            { signal },
          );
          if (isCurrentScope()) {
            const first = parseCameraObservationZones(firstRaw);
            if (
              first.siteId.trim().toLowerCase() === expectedSite &&
              first.cameraId.trim().toLowerCase() === expectedCamera
            ) {
              const items = [...first.items];
              while (items.length < first.total && items.length < 64 && isCurrentScope()) {
                const nextRaw = await obsZonesFn.call(
                  client,
                  token,
                  siteId,
                  cameraId,
                  { offset: items.length, limit: 20 },
                  { signal },
                );
                if (!isCurrentScope()) break;
                const next = parseCameraObservationZones(nextRaw);
                if (
                  next.siteId.trim().toLowerCase() !== expectedSite ||
                  next.cameraId.trim().toLowerCase() !== expectedCamera ||
                  !next.items.length ||
                  next.total !== first.total
                ) {
                  break;
                }
                items.push(...next.items);
              }
              if (isCurrentScope()) {
                for (const item of items) {
                  map.set(item.id.trim().toLowerCase(), {
                    id: item.id,
                    code: item.code,
                    name: item.name,
                  });
                }
              }
            }
          }
        } catch (error) {
          if (isUnauthorizedError(error)) throw error;
        }
      }

      if (typeof listZonesFn === 'function' && isCurrentScope()) {
        try {
          const first = await listZonesFn.call(
            client,
            token,
            siteId,
            { offset: 0, limit: 100 },
            { signal },
          );
          const items = [...first.items];
          while (items.length < first.total && isCurrentScope()) {
            const next = await listZonesFn.call(
              client,
              token,
              siteId,
              { offset: items.length, limit: 100 },
              { signal },
            );
            if (!next.items.length || next.total !== first.total) break;
            items.push(...next.items);
          }
          if (isCurrentScope()) {
            for (const entry of items) {
              // Verify exact siteId scope and store identity only; never reuse legacy Zone requiredPpe.
              if (
                typeof entry?.id === 'string' &&
                typeof entry?.code === 'string' &&
                entry.code.trim().length > 0 &&
                typeof entry?.name === 'string' &&
                entry.name.trim().length > 0 &&
                typeof entry?.siteId === 'string' &&
                entry.siteId.trim().toLowerCase() === expectedSite
              ) {
                const normId = entry.id.trim().toLowerCase();
                if (!map.has(normId)) {
                  map.set(normId, { id: entry.id, code: entry.code, name: entry.name });
                }
              }
            }
          }
        } catch (error) {
          if (isUnauthorizedError(error)) throw error;
        }
      }

      return isCurrentScope() ? map : new Map<string, ZoneIdentity>();
    },
    retry: false,
  });

  const regionRows = useMemo(
    () => (isScopeDenied ? [] : (regions.data ?? [])),
    [isScopeDenied, regions.data],
  );
  const regionPolicyQueries = useQueries({
    queries: regionRows.map((row) => ({
      queryKey: [...key, 'region', row.id, camera.data?.expanded ? '2.1.0' : '2.0.0'],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        camera.data?.expanded
          ? client.readSavedPpePolicyV21!(...args, row.id, { signal })
          : client.readSavedPpePolicy(...args, row.id, { signal }),
      enabled: Boolean(!isScopeDenied && regions.data && (!expanded || camera.data)),
      retry: false,
    })),
  });

  const regionQueryById = useMemo(() => {
    const map = new Map<string, (typeof regionPolicyQueries)[number]>();
    regionRows.forEach((row, index) => {
      const entry = regionPolicyQueries[index];
      if (entry) map.set(row.id, entry);
    });
    return map;
  }, [regionRows, regionPolicyQueries]);

  const selectedRegionQuery = regionId ? regionQueryById.get(regionId) : undefined;
  const selected = regionRows.find((row) => row.id === regionId);
  const saved: SavedPpePolicy | undefined = regionId ? selectedRegionQuery?.data : camera.data;
  const initial = camera.data?.policy === null;
  const active = regionRows.filter((row) => row.isActive);

  const savedConfigurationVersion =
    camera.data?.configurationVersion ?? cameraRecord?.configurationVersion;
  const activeStatusContext =
    statusContext && savedConfigurationVersion !== undefined ? statusContext : undefined;
  const applicationStatus = useCameraApplicationStatus(
    {
      id: cameraId,
      siteId,
      configurationVersion: savedConfigurationVersion ?? 0,
    },
    activeStatusContext,
  );
  const savedVsApplied = resolveSavedVsAppliedState({
    savedConfigurationVersion,
    statusContext: activeStatusContext,
    statusResult: applicationStatus,
  });

  const value: PpePolicyDraft =
    draft ??
    (saved?.policy
      ? ({
          ...saved.policy,
          ...('requiredPpe' in saved.policy ? { requiredPpe: [...saved.policy.requiredPpe] } : {}),
        } as PpePolicyDraft)
      : empty);
  const policy = parsePolicyDraft(value);
  const choices = active.map((row) => ({
    regionId: row.id,
    policy: parsePolicyDraft(bindings[row.id] ?? empty),
  }));

  const requestsMask = (candidate: ReturnType<typeof parsePolicyDraft> | undefined) =>
    candidate?.mode === 'EXPLICIT' && candidate.requiredPpe.includes('MASK');
  const needsMask =
    requestsMask(policy) || (initial && choices.some((choice) => requestsMask(choice.policy)));
  const upgrading =
    expanded &&
    needsMask &&
    !camera.data?.expanded &&
    !initial &&
    (!regionId || selected?.isActive);
  const upgradeBindings = active.map((row) => ({
    regionId: row.id,
    policy: row.id === regionId ? policy : regionQueryById.get(row.id)?.data?.policy,
  }));

  const submit = (
    currentToken: string,
    {
      commandId,
      expectedConfigurationVersion,
    }: {
      commandId: string;
      expectedConfigurationVersion: number;
    },
  ) => {
    const requestArgs = [currentToken, siteId, cameraId] as const;
    if (!saved || !policy) throw new Error('Invalid policy');
    const input = { commandId, expectedConfigurationVersion, policy };
    if (expanded && ((initial && needsMask) || upgrading)) {
      const cameraPolicy = regionId
        ? parseSavedCameraPolicy(camera.data)
        : parseCameraPpePolicy(policy);
      const retained = initial ? choices : upgradeBindings;
      if (!cameraPolicy || retained.some((choice) => !choice.policy))
        throw new Error('PPE policies are unavailable');
      return client.initializePpePolicyV21!(...requestArgs, {
        commandId,
        expectedConfigurationVersion,
        policy: cameraPolicy,
        regionPolicies: retained.flatMap((choice) =>
          choice.policy ? [{ regionId: choice.regionId, policy: choice.policy }] : [],
        ),
      });
    }
    if (camera.data?.expanded) {
      if (regionId)
        return selected?.isActive
          ? client.updateRegionPpePolicyV21!(...requestArgs, regionId, input)
          : client.activateRegionWithPpePolicyV21!(...requestArgs, regionId, input);
      if (policy.mode === 'INHERIT') throw new Error('Invalid camera policy');
      return client.updateCameraPpePolicyV21!(...requestArgs, { ...input, policy });
    }
    const legacyPolicy = parseLegacyRegionPolicy(policy);
    if (!legacyPolicy) throw new Error('Invalid legacy policy');
    const legacyInput = { ...input, policy: legacyPolicy };
    if (regionId) {
      return selected?.isActive
        ? client.updateRegionPpePolicy(...requestArgs, regionId, legacyInput)
        : client.activateRegionWithPpePolicy(...requestArgs, regionId, legacyInput);
    }
    if (policy.mode === 'INHERIT') throw new Error('Invalid camera policy');
    const legacyCameraPolicy = parseLegacyCameraPolicy(policy);
    if (!legacyCameraPolicy) throw new Error('Invalid camera policy');
    const cameraInput = { ...input, policy: legacyCameraPolicy };
    return initial
      ? client.initializePpePolicy(...requestArgs, {
          ...cameraInput,
          regionPolicies: choices.flatMap((choice) =>
            choice.policy && parseLegacyRegionPolicy(choice.policy)
              ? [{ regionId: choice.regionId, policy: parseLegacyRegionPolicy(choice.policy)! }]
              : [],
          ),
        })
      : client.updateCameraPpePolicy(...requestArgs, cameraInput);
  };

  const submittedModeRef = useRef<{ initial: boolean; regionId: string; scope: string }>({
    initial: false,
    regionId: '',
    scope: currentZoneScope,
  });
  // A retry keeps the exact command and endpoint, but authenticates with the active token.
  type SaveAttempt = (currentToken: string) => ReturnType<typeof submit>;
  const mutation = useMutation({
    mutationFn: async (send: SaveAttempt) => {
      try {
        return await send(token);
      } finally {
        submittingRef.current = false;
      }
    },
    onSuccess: async (result) => {
      const lastSubmit = submittedModeRef.current;
      if (activeZoneScopeRef.current !== lastSubmit.scope) return;
      setSaveErrorFocus(null);
      setReceipt(result.configurationVersion);
      clearDraft(lastSubmit);
      setAttempt(undefined);
      // setupKey already includes the nested policy queries. Refetching key
      // afterward restarts their loading state after the first refresh settles.
      await cache.invalidateQueries({ queryKey: context.setupKey });
      if (
        statusContext?.setupKey &&
        JSON.stringify(statusContext.setupKey) !== JSON.stringify(context.setupKey)
      ) {
        await cache.invalidateQueries({ queryKey: statusContext.setupKey });
      }
      context.onPolicySaved?.(cameraId);
    },
    onError: (error) => {
      if (activeZoneScopeRef.current !== submittedModeRef.current.scope) return;
      if (isUnauthorizedError(error)) context.onUnauthorized();
      const hardStatus = readHardDenialStatus(error);
      if (hardStatus !== null) {
        setAttempt(undefined);
        setReceipt(undefined);
        if (hardStatus === 403 || hardStatus === 404) {
          queueSaveErrorFocus('denial');
        }
        setLatchedDenial({ scope: currentZoneScope, status: hardStatus });
        return;
      }
      if (error instanceof ApiError && error.status === 409) {
        queueSaveErrorFocus('conflict');
        setAttempt(undefined);
        void cache.invalidateQueries({ queryKey: context.setupKey });
        if (
          statusContext?.setupKey &&
          JSON.stringify(statusContext.setupKey) !== JSON.stringify(context.setupKey)
        ) {
          void cache.invalidateQueries({ queryKey: statusContext.setupKey });
        }
        return;
      }
      const errorStatus = readHttpStatus(error);
      if (errorStatus === 400 || errorStatus === 422) {
        setAttempt(undefined);
      }
      queueSaveErrorFocus('mutation');
    },
  });

  const [attempt, setAttempt] = useState<SaveAttempt>();
  // F1: If the selected region disappeared after a reload/404 retry, exit the deleted scope cleanly.
  const isDeletedSelectedRegion = Boolean(
    !isScopeDenied && regionId !== '' && regions.isSuccess && !regions.isFetching && !selected,
  );
  if (isDeletedSelectedRegion) {
    const staleRegionId = regionId;
    setRegionId('');
    setDeletedRegionNotice(true);
    setAttempt(undefined);
    setSaveErrorFocus(null);
    setBindings((prev) => {
      if (!(staleRegionId in prev)) return prev;
      const next = { ...prev };
      delete next[staleRegionId];
      return next;
    });
    setDraftVersions((prev) => {
      if (!(staleRegionId in prev)) return prev;
      const next = { ...prev };
      delete next[staleRegionId];
      return next;
    });
  }
  useEffect(() => {
    if (deletedRegionNotice && (mutation.isError || mutation.isSuccess)) {
      mutation.reset();
    }
  }, [deletedRegionNotice, mutation]);
  const rememberVersion = (scope = regionId) => {
    if (!saved) return;
    setDraftVersions((prev) => {
      const next = { ...prev };
      let changed = false;
      if (next[scope] === undefined) {
        next[scope] = saved.configurationVersion;
        changed = true;
      }
      if (initial && scope !== '' && next[''] === undefined) {
        next[''] = saved.configurationVersion;
        changed = true;
      }
      return changed ? next : prev;
    });
  };
  const changeDraft = (next: PpePolicyDraft) => {
    rememberVersion();
    if (regionId) setBindings((prev) => ({ ...prev, [regionId]: next }));
    else setCameraDraft(next);
    setAttempt(undefined);
    setReceipt(undefined);
    setDeletedRegionNotice(false);
    setSaveErrorFocus(null);
    mutation.reset();
  };
  const selectTarget = (nextRegionId: string) => {
    if (initial || mutation.isPending || nextRegionId === regionId) return;
    restoreFocusAfterReviewRef.current = false;
    setRegionId(nextRegionId);
    setAttempt(undefined);
    setReceipt(undefined);
    setDeletedRegionNotice(false);
    setSaveErrorFocus(null);
    mutation.reset();
  };

  const freshHardDenialStatus =
    readHardDenialStatus(camera.error) ??
    readHardDenialStatus(regions.error) ??
    (regionId ? readHardDenialStatus(selectedRegionQuery?.error) : null);
  if (freshHardDenialStatus !== null && !isScopeDenied) {
    setLatchedDenial({ scope: currentZoneScope, status: freshHardDenialStatus });
  }
  const activeDenialStatus = isScopeDenied ? latchedDenial.status : freshHardDenialStatus;

  const unauthorizedError =
    [camera.error, regions.error, zones.error, ...regionPolicyQueries.map((q) => q.error)].find(
      isUnauthorizedError,
    ) ?? null;
  useEffect(() => {
    if (unauthorizedError || activeDenialStatus === 401) context.onUnauthorized();
  }, [activeDenialStatus, unauthorizedError, context]);

  useEffect(() => {
    if (activeDenialStatus === null) return;
    void cache.cancelQueries({ queryKey: key });
    cache.removeQueries({ queryKey: key });
  }, [activeDenialStatus, cache, key]);

  const failed =
    activeDenialStatus === null &&
    (camera.isError || regions.isError || Boolean(regionId && selectedRegionQuery?.isError));
  const isRetryingPolicies =
    camera.isFetching || regions.isFetching || Boolean(regionId && selectedRegionQuery?.isFetching);
  const ready = Boolean(activeDenialStatus === null && camera.data && saved && regions.data);

  // Keep focus on a stable container while Retry replaces its own button.
  // Do not move it back if the operator has already navigated elsewhere.
  const retryAnchor = useRef<HTMLDivElement>(null);
  const loadError = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isRetryingPolicies || document.activeElement !== retryAnchor.current) return;
    if (activeDenialStatus !== null) focusFeedback(denialAlertRef.current);
    else if (failed) focusFeedback(loadError.current);
    else if (ready) focusFeedback(editorHeading.current);
  }, [activeDenialStatus, failed, isRetryingPolicies, ready]);

  const cameraPolicyParsed = parseSavedCameraPolicy(camera.data);
  const zonesById = zones.data;
  const zoneCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of regionRows) {
      const normZoneId = row.zoneId.trim().toLowerCase();
      counts.set(normZoneId, (counts.get(normZoneId) ?? 0) + 1);
    }
    return counts;
  }, [regionRows]);
  const regionIndexById = useMemo(
    () => new Map(regionRows.map((row, idx) => [row.id, idx + 1])),
    [regionRows],
  );
  const formatScopedRegionLabel = (row: (typeof regionRows)[number], indexOneBased: number) => {
    const normZoneId = row.zoneId.trim().toLowerCase();
    const zone = zonesById?.get(normZoneId);
    const regionBadge = t('cameraPpe.regionNumberBadge', { index: indexOneBased });
    const versionMeta = t('cameraPpe.regionVersionMeta', { version: row.version });
    if (zone) {
      return (zoneCounts.get(normZoneId) ?? 1) > 1
        ? `${zone.name} · ${regionBadge} (${versionMeta})`
        : `${zone.name} (${regionBadge} · ${versionMeta})`;
    }
    return `${t('cameraPpe.regionUnresolvedLabel', { index: indexOneBased })} (${versionMeta})`;
  };
  const regionOverviewItems: RegionPolicyItemView[] = regionRows.map((row, idx) => {
    const q = regionQueryById.get(row.id);
    const normZoneId = row.zoneId.trim().toLowerCase();
    const effective = resolveRegionEffectivePolicy({
      cameraPolicy: cameraPolicyParsed,
      regionSaved: q?.data,
      isLoading: Boolean(!q || q.isPending || q.isFetching),
      isError: Boolean(q?.isError),
    });
    return {
      region: row,
      regionIndex: idx + 1,
      sameZoneCount: zoneCounts.get(normZoneId) ?? 1,
      zone: zonesById?.get(normZoneId),
      saved: q?.data,
      effective,
      isSelected: regionId === row.id,
    };
  });

  const initialCameraDraftPolicy = initial ? parseCameraPpePolicy(policy) : cameraPolicyParsed;
  const missingRegion =
    initial && policy ? active.find((_, index) => !choices[index]?.policy) : undefined;
  const incompleteScope = !policy ? selected : missingRegion;
  const incompleteLabel = incompleteScope
    ? formatScopedRegionLabel(incompleteScope, regionIndexById.get(incompleteScope.id) ?? 1)
    : t('cameraPpe.camera');
  const needsInput = !policy || Boolean(missingRegion);
  // Mask adoption republishes every active policy. A newer camera revision
  // cannot protect an older region snapshot from being written back.
  const refreshingUpgrade =
    upgrading &&
    (camera.isFetching ||
      regions.isFetching ||
      active.some((row) => regionQueryById.get(row.id)?.isFetching));
  const inconsistentUpgrade =
    upgrading &&
    active.some((row) => {
      const query = regionQueryById.get(row.id);
      return (
        !query?.isSuccess || query.data.configurationVersion !== camera.data?.configurationVersion
      );
    });
  const upgradeBlocked =
    refreshingUpgrade ||
    inconsistentUpgrade ||
    (upgrading && upgradeBindings.some((choice) => !choice.policy));
  const dirtyScope = draft !== undefined || (initial && Object.keys(bindings).length > 0);
  const draftVersion = draftVersions[regionId];
  // An uncertain retry must replay the exact original command, even after refetch.
  const needsReview =
    dirtyScope &&
    !attempt &&
    draftVersion !== undefined &&
    saved !== undefined &&
    draftVersion !== saved.configurationVersion;
  useEffect(() => {
    if (!restoreFocusAfterReviewRef.current || needsReview) return;
    restoreFocusAfterReviewRef.current = false;
    if (saveButtonRef.current && !saveButtonRef.current.disabled) {
      saveButtonRef.current.focus();
    } else {
      editorHeading.current?.focus({ preventScroll: true });
    }
  }, [needsReview]);
  const versionConflict = mutation.error instanceof ApiError && mutation.error.status === 409;
  const referenceRequired =
    canWrite &&
    onOpenReference &&
    (applicationStatus.verifiedPayload?.status.viewValidity === 'UNAVAILABLE' ||
      applicationStatus.verifiedPayload?.status.viewValidity === 'NEEDS_REVALIDATION');
  // Once the newer policy is visible, review replaces a redundant reload prompt.
  const showMutationError =
    mutation.isError &&
    activeDenialStatus === null &&
    !(versionConflict && needsReview && !referenceRequired && ready && !failed);
  useEffect(() => {
    if (!mutation.isSuccess || receipt === undefined || !retryRequested.current) return;
    retryRequested.current = false;
    const target = receiptRef.current;
    if (target && !target.closest('[hidden]') && document.activeElement === document.body) {
      focusFeedback(target);
      // Saving can resize the workspace as the draft notice and action bar retire.
      const frame = requestAnimationFrame(() => {
        if (document.activeElement !== target) return;
        const bounds = target.getBoundingClientRect();
        if (bounds.bottom > window.innerHeight || bounds.top < 0) {
          target.scrollIntoView?.({ block: 'center', behavior: 'instant' });
        }
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [receipt, mutation.isSuccess]);
  useEffect(() => {
    if (!saveErrorFocus || mutation.isPending) return;
    let target: 'denial' | 'review' | 'mutation' | null = null;
    let element: HTMLElement | null = null;
    if (
      saveErrorFocus.kind === 'denial' &&
      (activeDenialStatus === 403 || activeDenialStatus === 404)
    ) {
      target = 'denial';
      element = denialAlertRef.current;
    } else if (showMutationError) {
      target = 'mutation';
      element = saveErrorAlertRef.current;
    } else if (saveErrorFocus.kind === 'conflict' && needsReview && saved) {
      target = 'review';
      element = reviewAlertRef.current;
    }
    if (!target || !element) return;
    const prev = lastFocusedSaveErrorRef.current;
    if (prev && prev.seq === saveErrorFocus.seq && prev.target === target) return;
    lastFocusedSaveErrorRef.current = { seq: saveErrorFocus.seq, target };
    focusFeedback(element);
  }, [
    saveErrorFocus,
    mutation.isPending,
    activeDenialStatus,
    showMutationError,
    needsReview,
    saved,
  ]);
  useEffect(() => {
    const prev = prevReturnFocusSignalRef.current;
    prevReturnFocusSignalRef.current = returnFocusSignal;
    if (returnFocusSignal <= 0 || returnFocusSignal === prev || mutation.isPending) return;
    let element: HTMLElement | null = null;
    if (activeDenialStatus === 403 || activeDenialStatus === 404) {
      element = denialAlertRef.current;
    } else if (showMutationError) {
      element = saveErrorAlertRef.current;
    } else if (needsReview && saved) {
      element = reviewAlertRef.current;
    }
    if (element) focusFeedback(element);
  }, [
    returnFocusSignal,
    mutation.isPending,
    activeDenialStatus,
    showMutationError,
    needsReview,
    saved,
  ]);
  const saveButtonDescribedBy = [
    needsReview && saved
      ? reviewAlertId
      : needsInput || upgradeBlocked
        ? saveHintId
        : saveHintId + '-target',
    showMutationError ? saveErrorId : null,
  ]
    .filter(Boolean)
    .join(' ');
  const hasDraft = canWrite && (cameraDraft !== undefined || Object.keys(bindings).length > 0);
  const hasActiveSaveError = Boolean(
    showMutationError || activeDenialStatus === 403 || activeDenialStatus === 404,
  );
  useLayoutEffect(() => {
    onDraftStateChange({
      dirty: hasDraft,
      saving: mutation.isPending,
      hasError: hasActiveSaveError,
    });
  }, [hasDraft, mutation.isPending, hasActiveSaveError, onDraftStateChange]);
  const editingCameraDraftPolicy =
    !initial && !regionId
      ? (parseCameraPpePolicy(policy) ?? cameraPolicyParsed)
      : cameraPolicyParsed;
  const editingRegionPreview =
    !initial && regionId && value.mode
      ? resolveDraftEffectivePreview(cameraPolicyParsed, policy)
      : null;
  const selectedScopeLabel = selected
    ? formatScopedRegionLabel(selected, regionIndexById.get(selected.id) ?? 1)
    : regionId
      ? t('cameraPpe.region')
      : t('cameraPpe.camera');
  const editingScopeKind: 'initial' | 'region' | 'camera' = initial
    ? 'initial'
    : regionId
      ? 'region'
      : 'camera';
  const inheritingRegionCount = initial
    ? active.filter((row) => bindings[row.id]?.mode === 'INHERIT').length
    : regionOverviewItems.filter((item) => item.saved?.policy?.mode === 'INHERIT').length;
  const saveTargetText = initial
    ? active.length > 0
      ? t('cameraPpe.saveTargetInitial', { count: active.length })
      : t('cameraPpe.saveTargetInitialCameraOnly')
    : regionId
      ? !selected?.isActive
        ? t('cameraPpe.saveTargetActivateRegion', { scope: selectedScopeLabel })
        : dirtyScope
          ? t('cameraPpe.saveTargetRegionDraft', { scope: selectedScopeLabel })
          : t('cameraPpe.saveTargetRegionClean', { scope: selectedScopeLabel })
      : dirtyScope
        ? t('cameraPpe.saveTargetCameraDraft')
        : t('cameraPpe.saveTargetCameraClean');
  const denialCopyKey: CameraPpeCopyKey =
    activeDenialStatus === 403
      ? 'cameraPpe.failed403'
      : activeDenialStatus === 404
        ? 'cameraPpe.failed404'
        : 'cameraPpe.error';
  const canSubmitSave = Boolean(
    canWrite &&
    !saveDisabled &&
    ready &&
    !failed &&
    !isRetryingPolicies &&
    saved &&
    !needsReview &&
    !mutation.isPending &&
    !needsInput &&
    !upgradeBlocked &&
    (!regionId || Boolean(selected)),
  );
  const mutationErrorStatus = readHttpStatus(mutation.error);
  const canRetrySaveInErrorAlert = Boolean(
    canSubmitSave && !versionConflict && mutationErrorStatus !== 400 && mutationErrorStatus !== 422,
  );
  const handleSavePolicy = (retry = false) => {
    if (!canSubmitSave || !saved || submittingRef.current) return;
    retryRequested.current = retry;
    submittingRef.current = true;
    submittedModeRef.current = { initial, regionId, scope: currentZoneScope };
    const payload = {
      commandId: crypto.randomUUID(),
      expectedConfigurationVersion: saved.configurationVersion,
    };
    const send: SaveAttempt = attempt ?? ((currentToken) => submit(currentToken, payload));
    setAttempt(() => send);
    mutation.mutate(send);
  };

  return (
    <div
      ref={retryAnchor}
      tabIndex={-1}
      className={embeddedInTab ? 'grid gap-3 text-sm min-w-0' : 'mt-4 grid gap-4 text-sm min-w-0'}
    >
      {activeDenialStatus !== null ? (
        <div
          ref={denialAlertRef}
          tabIndex={-1}
          role="alert"
          data-testid="camera-ppe-denial-error"
          className="scroll-mt-28 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-900 flex flex-wrap items-center justify-between gap-2 focus:outline-2 focus:outline-offset-2 focus:outline-slate-900"
        >
          <span>{t(denialCopyKey)}</span>
          {activeDenialStatus !== 401 && (
            <button
              type="button"
              className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
              onClick={() => {
                retryAnchor.current?.focus({ preventScroll: true });
                setSaveErrorFocus(null);
                mutation.reset();
                setLatchedDenial(null);
              }}
            >
              {t('cameraPpe.retry')}
            </button>
          )}
        </div>
      ) : failed ? (
        <div
          ref={loadError}
          tabIndex={-1}
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-900 flex flex-wrap items-center gap-2"
        >
          <span>
            {t('cameraPpe.error')}
            {hasDraft ? ` ${t('cameraPpe.draftPreservedHint')}` : ''}
          </span>
          <button
            type="button"
            disabled={isRetryingPolicies}
            aria-busy={isRetryingPolicies || undefined}
            className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
            onClick={() => {
              if (isRetryingPolicies) return;
              retryAnchor.current?.focus({ preventScroll: true });
              void cache.invalidateQueries({ queryKey: key });
            }}
          >
            {t(isRetryingPolicies ? 'cameraPpe.retrying' : 'cameraPpe.retry')}
          </button>
        </div>
      ) : !ready ? (
        <p role="status" className="text-sm text-slate-600">
          {t('cameraPpe.loading')}
        </p>
      ) : (
        <>
          {deletedRegionNotice && (
            <p
              role="status"
              data-testid="camera-ppe-deleted-region-notice"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-950"
            >
              {t('cameraPpe.deletedRegionFallback')}
            </p>
          )}
          <div
            className={
              embeddedInTab
                ? 'flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between'
                : 'grid gap-2.5'
            }
          >
            <div
              className={
                embeddedInTab &&
                Boolean(onOpenApply) &&
                (savedVsApplied.kind === 'applied' ||
                  savedVsApplied.kind === 'not-yet-applied' ||
                  savedVsApplied.kind === 'checking')
                  ? 'sr-only'
                  : embeddedInTab
                    ? 'min-w-0 w-full sm:w-auto sm:flex-1 sm:min-w-[16rem]'
                    : 'min-w-0 flex-1'
              }
            >
              <SavedVsAppliedBanner
                compact={embeddedInTab}
                state={savedVsApplied}
                ppePolicyConfigured={!initial}
                onRefreshStatus={
                  applicationStatus.canQuery
                    ? () => {
                        void applicationStatus.query.refetch();
                      }
                    : undefined
                }
                isRefreshingStatus={applicationStatus.query.isFetching}
                onOpenApply={onOpenApply}
              />
            </div>
            <details
              data-testid="camera-ppe-capability-note"
              className={
                embeddedInTab
                  ? 'group min-w-0 w-full sm:w-auto py-0.5 text-xs text-slate-500'
                  : 'group min-w-0 w-full sm:w-auto rounded-lg border border-slate-200 bg-slate-50/50 px-2.5 py-1.5 text-xs text-slate-600'
              }
            >
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium text-slate-600 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
                <span>{t('cameraPpe.capabilityNoteSummary')}</span>
                <span
                  aria-hidden="true"
                  className="text-xs text-slate-400 transition-transform duration-150 group-open:rotate-180"
                >
                  ▾
                </span>
              </summary>
              <div className="mt-1.5 max-w-md space-y-1 leading-relaxed">
                <p>{t('cameraPpe.capabilityTruthNote')}</p>
                <p>{t('cameraPpe.modelCapabilityDistinction')}</p>
              </div>
            </details>
          </div>
          {!embeddedInTab &&
            ((initial &&
              applicationStatus.verifiedPayload?.status.viewValidity === 'UNAVAILABLE') ||
              applicationStatus.verifiedPayload?.status.viewValidity === 'NEEDS_REVALIDATION') && (
              <div
                role="status"
                data-testid="camera-ppe-reference-guidance"
                className="rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/75 p-3 text-sm text-slate-800 space-y-2"
              >
                <p>
                  {t(
                    initial &&
                      applicationStatus.verifiedPayload?.status.viewValidity === 'UNAVAILABLE'
                      ? 'cameraPpe.referenceRequired'
                      : 'cameraPpe.referenceRevalidationRequired',
                  )}
                </p>
                {canWrite && onOpenReference && (
                  <button
                    type="button"
                    className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
                    onClick={(event) => onOpenReference(event.currentTarget)}
                  >
                    {t('cameraPpe.openReference')}
                  </button>
                )}
              </div>
            )}

          {(() => {
            const compactOverview = embeddedInTab && canWrite;
            const Overview = compactOverview ? 'details' : 'div';
            const showSavedOverview = !(
              embeddedInTab &&
              initial &&
              regionOverviewItems.length === 0
            );
            return (
              <div
                className={
                  showSavedOverview && !compactOverview
                    ? 'grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,0.92fr)_minmax(22rem,1.08fr)] items-start'
                    : 'grid grid-cols-1 gap-4 items-start'
                }
              >
                {showSavedOverview && (
                  <Overview
                    data-testid="camera-ppe-saved-overview"
                    className={
                      embeddedInTab
                        ? 'space-y-2.5 min-w-0'
                        : 'rounded-xl border border-slate-200 bg-slate-50/40 p-3 space-y-3 min-w-0'
                    }
                  >
                    {compactOverview ? (
                      <summary className="cursor-pointer rounded-md py-1 text-xs font-medium text-slate-600 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2">
                        {t('cameraPpe.savedOverviewHeading')}
                      </summary>
                    ) : (
                      <div className="space-y-0.5">
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                          {t('cameraPpe.savedOverviewHeading')}
                        </h4>
                        {!embeddedInTab && (
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {t('cameraPpe.savedOverviewHint')}
                          </p>
                        )}
                      </div>
                    )}
                    {camera.data && (
                      <CameraDefaultSummaryCard
                        cameraSaved={camera.data}
                        cameraPolicy={cameraPolicyParsed}
                        canEdit={canWrite && !initial && !mutation.isPending}
                        isEditingCamera={regionId === ''}
                        onSelectCameraDefault={() => {
                          selectTarget('');
                          focusEditor();
                        }}
                      />
                    )}

                    <RegionEffectivePolicyList
                      items={regionOverviewItems}
                      savedVsApplied={savedVsApplied}
                      canEdit={canWrite && !initial && !mutation.isPending}
                      onSelectRegion={(targetRegionId) => {
                        selectTarget(targetRegionId);
                        focusEditor();
                      }}
                      onRetryRegion={(targetRegionId) => {
                        void regionQueryById.get(targetRegionId)?.refetch();
                      }}
                    />
                  </Overview>
                )}

                <div
                  data-testid="camera-ppe-editor-pane"
                  data-draft-state={canWrite && dirtyScope ? 'unsaved' : 'saved'}
                  className={`xl:sticky xl:top-4 space-y-3 min-w-0 transition-colors ${
                    embeddedInTab
                      ? canWrite && dirtyScope
                        ? 'rounded-xl border border-slate-300 bg-white p-3 shadow-2xs'
                        : 'border-t border-slate-100 pt-3'
                      : canWrite && dirtyScope
                        ? 'rounded-xl border border-slate-300 bg-white p-3 sm:p-3.5 shadow-2xs'
                        : 'rounded-xl border border-slate-300 bg-white p-3 sm:p-3.5'
                  }`}
                >
                  <div
                    className={
                      compactOverview && !initial && !dirtyScope
                        ? 'sr-only focus-within:not-sr-only'
                        : 'flex flex-wrap items-center justify-between gap-2'
                    }
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <h4
                        ref={editorHeading}
                        tabIndex={-1}
                        aria-describedby={scopeHintId}
                        className="scroll-mt-28 rounded text-sm font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2"
                      >
                        {t('cameraPpe.editorHeading')}
                      </h4>
                      {canWrite && dirtyScope ? (
                        <span
                          data-testid="camera-ppe-unsaved-draft"
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-100/90 px-2 py-0.5 text-xs font-semibold text-slate-800"
                        >
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 rounded-full bg-amber-500"
                          />
                          {t('cameraPpe.unsavedDraftBadge')}
                        </span>
                      ) : (
                        canWrite &&
                        !initial &&
                        saved?.savedRevision && (
                          <span
                            data-testid="camera-ppe-saved-match-badge"
                            className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                          >
                            {t('cameraPpe.draftMatchesSaved')}
                          </span>
                        )
                      )}
                    </div>
                    <p className="text-xs font-mono text-slate-600 tabular-nums">
                      {saved?.savedRevision
                        ? t('cameraPpe.current', { revision: saved.savedRevision })
                        : t('cameraPpe.absent')}
                    </p>
                  </div>

                  <div
                    id={scopeHintId}
                    data-testid="camera-ppe-editor-scope-badge"
                    data-editing-scope={editingScopeKind}
                    className={
                      compactOverview && editingScopeKind === 'camera'
                        ? 'sr-only'
                        : `rounded-xl border px-3 py-1.5 text-xs leading-snug space-y-0.5 ${
                            editingScopeKind === 'region'
                              ? 'border-sky-200 bg-sky-50/90 text-sky-950'
                              : 'border-slate-200 bg-slate-50/80 text-slate-800'
                          }`
                    }
                  >
                    <p className="font-semibold break-words">
                      {editingScopeKind === 'initial'
                        ? t('cameraPpe.scopeBannerInitial')
                        : editingScopeKind === 'region'
                          ? t('cameraPpe.scopeBannerRegion', { scope: selectedScopeLabel })
                          : t('cameraPpe.scopeBannerCamera')}
                    </p>
                    <p className={embeddedInTab ? 'sr-only' : 'opacity-90 break-words'}>
                      {editingScopeKind === 'initial'
                        ? t('cameraPpe.scopeBannerInitialHint')
                        : editingScopeKind === 'region'
                          ? t('cameraPpe.scopeBannerRegionHint')
                          : t('cameraPpe.scopeBannerCameraHint')}
                    </p>
                  </div>

                  {!canWrite && (
                    <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                      {t('cameraPpe.readOnlyNotice')}
                    </p>
                  )}

                  {canWrite && regionId && cameraDraft && (
                    <div
                      role="status"
                      data-testid="camera-ppe-parked-camera-notice"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/80 px-3 py-2 text-xs text-slate-800"
                    >
                      <p className="min-w-0 flex-1 break-words">{t('cameraPpe.parkedCamera')}</p>
                      <button
                        type="button"
                        data-testid="camera-ppe-switch-camera-draft"
                        disabled={mutation.isPending}
                        className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9 shrink-0`}
                        onClick={() => {
                          selectTarget('');
                          focusEditor();
                        }}
                      >
                        {t('cameraPpe.switchToCameraDraft')}
                      </button>
                    </div>
                  )}
                  {!initial && canWrite && otherDraftCount > 0 && (
                    <div
                      role="status"
                      data-testid="camera-ppe-preserved-region-drafts"
                      className="rounded-xl border border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/80 px-3 py-2 text-xs text-slate-800 space-y-1"
                    >
                      <p className="font-medium break-words">
                        {t('cameraPpe.preservedRegionDrafts', { count: otherDraftCount })}
                      </p>
                      {!regionId && (
                        <p className="text-xs leading-relaxed text-slate-600 break-words">
                          {t('cameraPpe.parkedRegionsSaveNote')}
                        </p>
                      )}
                    </div>
                  )}

                  {!initial && (
                    <label className="grid gap-1 text-xs font-semibold text-slate-700">
                      <span>{t('cameraPpe.target')}</span>
                      <SmartNativeSelect
                        className={`${CAMERA_FIELD_STYLES.input} h-auto min-h-11 sm:min-h-10`}
                        value={regionId}
                        disabled={mutation.isPending}
                        onChange={(event) => selectTarget(event.target.value)}
                      >
                        <option value="">{t('cameraPpe.camera')}</option>
                        {regionRows.map((row, idx) => (
                          <option key={row.id} value={row.id}>
                            {formatScopedRegionLabel(row, idx + 1)}
                            {canWrite && bindings[row.id] && row.id !== regionId
                              ? ` · ${t('cameraPpe.unsavedDraftBadge')}`
                              : ''}
                          </option>
                        ))}
                      </SmartNativeSelect>
                    </label>
                  )}
                  {selected &&
                    (() => {
                      const selectedZone = zonesById?.get(selected.zoneId.trim().toLowerCase());
                      return (
                        <details
                          data-testid="camera-ppe-editor-tech"
                          className="text-xs text-slate-500"
                        >
                          <summary className="inline-flex min-h-10 sm:min-h-8 cursor-pointer items-center rounded select-none font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
                            {t('cameraPpe.technicalIdsSummary')}
                          </summary>
                          <div className="mt-1 space-y-0.5 font-mono text-xs text-slate-600 break-all">
                            {selectedZone && (
                              <p>{t('cameraPpe.technicalZoneCode', { code: selectedZone.code })}</p>
                            )}
                            <p>{t('cameraPpe.technicalRegionId', { id: selected.id })}</p>
                            <p>{t('cameraPpe.technicalZoneId', { id: selected.zoneId })}</p>
                          </div>
                        </details>
                      );
                    })()}

                  <fieldset
                    disabled={!canWrite || mutation.isPending}
                    className="grid gap-3 min-w-0"
                  >
                    <PolicyFields
                      flat={embeddedInTab && !(initial && active.length > 0)}
                      focusTarget={!policy ? firstIncomplete : undefined}
                      key={`${cameraId}:${regionId || 'camera'}:${saved?.configurationVersion ?? 0}:${saved?.savedRevision ?? 'none'}`}
                      scopeKey={`${cameraId}:${regionId || 'camera'}:${saved?.configurationVersion ?? 0}:${saved?.savedRevision ?? 'none'}`}
                      label={selectedScopeLabel}
                      value={value}
                      onChange={changeDraft}
                      allowMask={
                        expanded &&
                        (!regionId || Boolean(selected?.isActive) || Boolean(camera.data?.expanded))
                      }
                      allowInherit={Boolean(regionId)}
                      readOnly={!canWrite}
                    />
                    {canWrite && value.mode === 'DISABLED' && (
                      <p
                        role="note"
                        data-testid="camera-ppe-disable-impact-warning"
                        className={`rounded-lg border px-3 py-2 text-xs leading-relaxed break-words ${
                          regionId
                            ? 'border-sky-200 bg-sky-50/70 text-sky-950'
                            : 'border-slate-200 border-l-[3px] border-l-amber-500 bg-slate-50/75 text-slate-700 font-medium'
                        }`}
                      >
                        {regionId
                          ? t('cameraPpe.disableImpactRegion')
                          : inheritingRegionCount > 0
                            ? t('cameraPpe.disableImpactCameraWithCount', {
                                count: inheritingRegionCount,
                              })
                            : t('cameraPpe.disableImpactCamera')}
                      </p>
                    )}
                    {!initial && !regionId && regionOverviewItems.length > 0 && (
                      <CameraDefaultImpactCard
                        items={regionOverviewItems}
                        draftCameraPolicy={editingCameraDraftPolicy}
                        showEffectiveBadges={dirtyScope}
                      />
                    )}
                    {!initial && regionId && value.mode && (
                      <EffectivePpePreviewBox effective={editingRegionPreview} />
                    )}
                    {initial &&
                      canWrite &&
                      active.map((row) => {
                        const draftEntry = bindings[row.id] ?? empty;
                        const parsedEntry = parsePolicyDraft(draftEntry);
                        const preview = draftEntry.mode
                          ? resolveDraftEffectivePreview(initialCameraDraftPolicy, parsedEntry)
                          : null;
                        return (
                          <div key={row.id} className="grid gap-2">
                            <PolicyFields
                              focusTarget={
                                missingRegion?.id === row.id ? firstIncomplete : undefined
                              }
                              label={formatScopedRegionLabel(row, regionIndexById.get(row.id) ?? 1)}
                              allowMask={expanded}
                              allowInherit
                              value={draftEntry}
                              onChange={(next) => {
                                rememberVersion(row.id);
                                setBindings((prev) => ({ ...prev, [row.id]: next }));
                                setAttempt(undefined);
                                setReceipt(undefined);
                                setSaveErrorFocus(null);
                                mutation.reset();
                              }}
                            />
                            {draftEntry.mode && <EffectivePpePreviewBox effective={preview} />}
                          </div>
                        );
                      })}
                    {canWrite && (needsInput || upgradeBlocked) && (
                      <div
                        data-testid="camera-ppe-save-blocker"
                        className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2 text-xs text-slate-700"
                      >
                        <p id={saveHintId} role="status">
                          {t(
                            needsInput
                              ? 'cameraPpe.saveBlocked'
                              : refreshingUpgrade
                                ? 'cameraPpe.checkingVersions'
                                : inconsistentUpgrade
                                  ? 'cameraPpe.versionMismatch'
                                  : 'cameraPpe.upgradeBlocked',
                          )}
                        </p>
                        {!needsInput && inconsistentUpgrade && !refreshingUpgrade && (
                          <button
                            type="button"
                            className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
                            onClick={() => void cache.invalidateQueries({ queryKey: key })}
                          >
                            {t('cameraPpe.reloadPolicies')}
                          </button>
                        )}
                        {needsInput && (
                          <button
                            type="button"
                            className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
                            onClick={() => firstIncomplete.current?.focus()}
                          >
                            {t('cameraPpe.completePolicy', { scope: incompleteLabel })}
                          </button>
                        )}
                      </div>
                    )}
                    {canWrite && (
                      <div
                        data-testid="camera-ppe-save-bar"
                        className={
                          embeddedInTab
                            ? 'mt-1 border-t border-slate-100 pt-2.5 space-y-2'
                            : '-mx-3 -mb-3 sm:-mx-3.5 sm:-mb-3.5 mt-1 rounded-b-xl border-t border-slate-200 bg-slate-50/70 px-3 py-3 sm:px-3.5 space-y-2'
                        }
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p
                            id={saveHintId + '-target'}
                            data-testid="camera-ppe-save-target"
                            className="text-xs font-medium text-slate-700 leading-relaxed break-words"
                          >
                            {saveTargetText}
                          </p>
                          {mutation.isPending && (
                            <span role="status" className="text-xs font-semibold text-slate-900">
                              {t('cameraPpe.savingInProgress')}
                            </span>
                          )}
                        </div>
                        {needsReview && saved && (
                          <div
                            ref={reviewAlertRef}
                            id={reviewAlertId}
                            tabIndex={-1}
                            role="alert"
                            data-testid="camera-ppe-review-alert"
                            className="scroll-mt-28 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950 focus:outline-2 focus:outline-offset-2 focus:outline-slate-900"
                          >
                            <p>
                              {t('cameraPpe.versionChanged', {
                                from: draftVersion,
                                to: saved.configurationVersion,
                              })}
                            </p>
                            <button
                              type="button"
                              className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
                              disabled={
                                mutation.isPending ||
                                camera.isFetching ||
                                selectedRegionQuery?.isFetching
                              }
                              onClick={() => {
                                setSaveErrorFocus(null);
                                restoreFocusAfterReviewRef.current = true;
                                setDraftVersions((prev) => {
                                  if (initial) {
                                    const next: Record<string, number> = {
                                      ...prev,
                                      '': saved.configurationVersion,
                                    };
                                    for (const id of Object.keys(bindings)) {
                                      next[id] = saved.configurationVersion;
                                    }
                                    return next;
                                  }
                                  return {
                                    ...prev,
                                    [regionId]: saved.configurationVersion,
                                  };
                                });
                                mutation.reset();
                              }}
                            >
                              {t('cameraPpe.keepAfterReview', {
                                version: saved.configurationVersion,
                              })}
                            </button>
                          </div>
                        )}
                        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                          <button
                            ref={saveButtonRef}
                            type="button"
                            aria-busy={mutation.isPending || undefined}
                            className={`${CAMERA_BUTTON_STYLES.primary} scroll-mb-32 sm:scroll-mb-24 min-h-11 w-full sm:min-h-10 sm:w-auto justify-center`}
                            aria-describedby={saveButtonDescribedBy}
                            disabled={!canSubmitSave}
                            onClick={() => handleSavePolicy()}
                          >
                            {t(
                              initial
                                ? 'cameraPpe.initialize'
                                : regionId && !selected?.isActive
                                  ? 'cameraPpe.activation'
                                  : 'cameraPpe.save',
                            )}
                          </button>
                          {dirtyScope && (
                            <button
                              type="button"
                              className={`${CAMERA_BUTTON_STYLES.secondary} min-h-11 w-full sm:min-h-10 sm:w-auto justify-center`}
                              onClick={() => {
                                clearDraft({ regionId, initial });
                                setAttempt(undefined);
                                setSaveErrorFocus(null);
                                mutation.reset();
                              }}
                            >
                              {t('cameraPpe.resetDraft')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </fieldset>
                </div>
              </div>
            );
          })()}
        </>
      )}
      {receipt !== undefined && (
        <p
          ref={receiptRef}
          tabIndex={-1}
          data-testid="camera-ppe-save-receipt"
          role="status"
          className="focus:outline-2 focus:outline-offset-2 focus:outline-emerald-900 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-medium text-emerald-900"
        >
          {t('cameraPpe.saved', { revision: receipt })}
        </p>
      )}
      {showMutationError && (
        <div
          ref={saveErrorAlertRef}
          id={saveErrorId}
          tabIndex={-1}
          role="alert"
          data-testid="camera-ppe-save-error"
          className="scroll-mt-28 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-rose-900 space-y-2 focus:outline-2 focus:outline-offset-2 focus:outline-slate-900"
        >
          <p>{t(resolvePpeMutationErrorKey(mutation.error))}</p>
          {canRetrySaveInErrorAlert && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="camera-ppe-save-error-retry"
                disabled={mutation.isPending}
                aria-busy={mutation.isPending || undefined}
                className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
                onClick={() => handleSavePolicy(true)}
              >
                {t('cameraPpe.retrySave')}
              </button>
            </div>
          )}
          {versionConflict && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="camera-ppe-409-reload-policy"
                className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
                onClick={() => {
                  // The retry button disappears on reset. Keep focus in the
                  // editor unless a newer revision needs explicit review.
                  focusFeedback(editorHeading.current);
                  queueSaveErrorFocus('conflict');
                  mutation.reset();
                  void cache.invalidateQueries({ queryKey: key });
                }}
              >
                {t('cameraPpe.retry')}
              </button>
              {referenceRequired && (
                <button
                  type="button"
                  data-testid="camera-ppe-409-open-reference"
                  className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-9`}
                  onClick={(event) => onOpenReference(event.currentTarget)}
                >
                  {t('cameraPpe.openReference')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
