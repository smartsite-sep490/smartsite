import { RequestError } from '../ui/RequestError';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { userErrorMessage } from '../../i18n/messages';
import { FormField } from '../ui/FormField';
import { WorkflowReload, WorkflowServerError } from './workflow-validation';
import { attachToastHost } from '../ui/toast-manager';
export { WorkflowCommandForm as CommandForm } from './WorkflowCommandForm';
import { translate as tr } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import '../safety-episodes/tracked-episode-workspace-catalog';
import {
  type WorkflowProps,
  fieldClass,
  buttonClass,
  cardClass,
  date,
  label,
  photo,
} from './safety-workflow';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PropsWithChildren,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { type SafetyAlertResponse, type SafetyAuditResponse } from '@smartsite/api-client';
export function Field({
  name,
  label: caption,
  required = false,
  type = 'text',
  defaultValue,
  maxLength = 10000,
  max,
  step,
}: {
  name: string;
  label: string;
  required?: boolean;
  type?: string;
  defaultValue?: string;
  maxLength?: number;
  max?: string;
  step?: string;
}) {
  useTranslation();

  return (
    <FormField name={name} label={caption} required={required}>
      {type === 'textarea' ? (
        <textarea
          className={fieldClass + ' min-h-28 resize-y'}
          rows={4}
          name={name}
          required={required}
          maxLength={maxLength}
          defaultValue={defaultValue}
        />
      ) : (
        <input
          className={fieldClass}
          name={name}
          type={type}
          max={max}
          step={step}
          data-validation={
            ['zoneId', 'sourceAlertId', 'sourceIncidentId'].includes(name) ? 'uuid' : undefined
          }
          required={required}
          maxLength={maxLength}
          defaultValue={defaultValue}
        />
      )}
    </FormField>
  );
}
export function ResultFields({
  onFileChange,
  includeResult = true,
}: { onFileChange?: (file?: File) => void; includeResult?: boolean } = {}) {
  useTranslation();

  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>(),
    [error, setError] = useState<unknown>();
  return (
    <>
      {includeResult && (
        <Field
          name="resultDescription"
          label={tr('common.result_description')}
          type="textarea"
          required
        />
      )}
      <FormField
        name="file"
        label={tr(includeResult ? 'safetyForm.photo' : 'incidentCreate.initialPhoto')}
        hint={tr('safetyForm.photoHint')}
        error={error ? userErrorMessage(error) : undefined}
      >
        <input
          ref={input}
          className={fieldClass}
          type="file"
          name="file"
          accept="image/jpeg"
          onChange={(e) => {
            try {
              const form = new FormData();
              const next = e.currentTarget.files?.[0];
              if (!next) return;
              if (!next.size) throw new Error(tr('safety_ux.empty_file'));
              form.set('file', next);
              const accepted = photo(form);
              setFile(accepted);
              onFileChange?.(accepted);
              setError(undefined);
            } catch (error) {
              e.currentTarget.value = '';
              setError(error);
            }
          }}
        />
      </FormField>
      {file && (
        <div className="space-y-2 rounded-lg bg-[var(--surface-bone)] p-3">
          <p className="break-words text-sm">
            {tr('safety_workflow_ui.value_value_kib', {
              value1: file.name,
              value2: (file.size / 1024).toFixed(1),
            })}
          </p>
          <BlobImage blob={file} alt={tr('common.selected_result_photo')} />
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              if (input.current) input.current.value = '';
              setFile(undefined);
              onFileChange?.(undefined);
              setError(undefined);
            }}
          >
            {tr('common.remove_photo')}
          </button>
        </div>
      )}
    </>
  );
}
export { RequestError } from '../ui/RequestError';
export function StatusBadge({ value, text: caption }: { value: string; text?: string }) {
  useTranslation();

  const tone = ['VERIFIED', 'APPROVED', 'ACCEPTED', 'PASS'].includes(value)
    ? 'bg-[var(--semantic-green-bg)] text-[var(--semantic-green-text)]'
    : ['REJECTED', 'CONFIRMED', 'CRITICAL', 'HIGH', 'FAIL'].includes(value)
      ? 'bg-[var(--semantic-red-bg)] text-[var(--semantic-red-text)]'
      : ['IN_PROGRESS', 'SUBMITTED', 'COMPLETED', 'NEEDS_MORE_EVIDENCE'].includes(value)
        ? 'bg-[var(--semantic-blue-bg)] text-[var(--semantic-blue-text)]'
        : ['CLOSED', 'CANCELLED', 'DISMISSED', 'LOW'].includes(value)
          ? 'bg-[var(--surface-bone)] text-[var(--text-secondary)]'
          : 'bg-[var(--semantic-amber-bg)] text-[var(--semantic-amber-text)]';
  return (
    <span className={'inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ' + tone}>
      {caption ?? label(value)}
    </span>
  );
}
export function Dialog({
  title,
  children,
  onClose,
  pending = false,
  error,
  reload,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  pending?: boolean;
  error?: unknown;
  reload?: () => void;
}) {
  useTranslation();

  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    const detachToastHost = attachToastHost(dialog);
    return () => {
      detachToastHost();
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!pending) onClose();
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return;
        if (e.key === 'Tab') {
          const controls = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              'button, input, select, textarea, a[href], summary, [tabindex]',
            ),
          ).filter(
            (control) =>
              !control.matches(':disabled, [hidden]') &&
              control.tabIndex >= 0 &&
              !control.closest('details:not([open]) > :not(summary)'),
          );
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (
            first &&
            last &&
            ((e.shiftKey && document.activeElement === first) ||
              (!e.shiftKey && document.activeElement === last))
          ) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          if (!pending) onClose();
        }
      }}
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl flex-col overflow-visible open:flex rounded-2xl border border-[var(--border)] bg-white p-0 text-[var(--text-body)] shadow-xl backdrop:bg-black/40"
    >
      <div className="z-10 flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border)] bg-white p-5">
        <h2 id={id} className="text-xl font-bold text-[var(--text-heading)]">
          {title}
        </h2>
        <button type="button" className={buttonClass} disabled={pending} onClick={onClose}>
          {tr('common.cancel')}
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-5">
        <WorkflowServerError.Provider value={error}>
          <WorkflowReload.Provider value={reload}>{children}</WorkflowReload.Provider>
        </WorkflowServerError.Provider>
      </div>
    </dialog>
  );
}
export function Assignee({
  p,
  role,
  value,
  onChange,
  contractorId,
  autoSelectSingle = false,
}: {
  p: WorkflowProps;
  role: 'SAFETY_OFFICER' | 'CONTRACTOR_REPRESENTATIVE';
  value?: string;
  onChange?: (value: string) => void;
  contractorId?: string;
  autoSelectSingle?: boolean;
}) {
  useTranslation();

  const [offset, setOffset] = useState(0);
  const [choice, setChoice] = useState({ id: '', name: '' });
  const query = useQuery({
    queryKey: [
      'safety-workflow',
      p.apiUrl,
      p.scope,
      p.siteId,
      'assignees',
      role,
      contractorId ?? '',
      offset,
    ],
    queryFn: ({ signal }) =>
      p.client.listSafetyAssignees(
        p.token,
        p.siteId,
        role,
        { offset, limit: 20, ...(contractorId ? { contractorId } : {}) },
        { signal },
      ),
    retry: false,
  });
  const selected = onChange
    ? (value ?? '')
    : choice.id ||
      (autoSelectSingle && !query.isError && query.data?.total === 1
        ? (query.data.items[0]?.id ?? '')
        : '');
  return (
    <div>
      <FormField
        name={onChange ? 'assigneeFilter' : 'assignedTo'}
        label={onChange ? tr('common.assigned_to') : tr('common.assignee')}
        required={!onChange}
        hint={!onChange && query.data?.total === 0 ? tr('safetyUi.noEligibleAssignees') : undefined}
      >
        <SmartNativeSelect
          className={fieldClass}
          name={onChange ? 'assigneeFilter' : 'assignedTo'}
          required={!onChange}
          value={selected}
          onChange={(e) => {
            const id = e.target.value;
            setChoice({
              id,
              name: e.target.selectedOptions[0]?.textContent ?? tr('common.selected_officer'),
            });
            onChange?.(id);
          }}
        >
          <option value="">
            {onChange
              ? tr('common.all_assignees')
              : role === 'CONTRACTOR_REPRESENTATIVE'
                ? tr('safety_workflow_ui.choose_a_contractor_representative')
                : tr('safety_workflow_ui.choose_an_active_officer')}
          </option>
          {selected && !query.data?.items.some((u) => u.id === selected) && (
            <option value={selected}>
              {choice.id === selected ? choice.name : tr('common.selected_officer')}
            </option>
          )}
          {query.data?.items.map((user) => (
            <option key={user.id} value={user.id}>
              {user.displayName}
            </option>
          ))}
        </SmartNativeSelect>
      </FormField>
      {query.isPending && (
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          {tr('common.loading_assignees')}
        </p>
      )}
      <RequestError error={query.error} retry={() => void query.refetch()} />
      {query.data && query.data.total > 20 && (
        <div className="mt-2 flex gap-2">
          <button
            className={buttonClass}
            type="button"
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - 20))}
          >
            {tr('common.previous_assignees')}
          </button>
          <button
            className={buttonClass}
            type="button"
            disabled={offset + 20 >= query.data.total}
            onClick={() => setOffset(offset + 20)}
          >
            {tr('common.more_assignees')}
          </button>
        </div>
      )}
    </div>
  );
}
export function OfficerName({
  p,
  role,
  id,
  contractorId,
}: {
  p: WorkflowProps;
  role: 'SAFETY_OFFICER' | 'CONTRACTOR_REPRESENTATIVE';
  id: string;
  contractorId?: string;
}) {
  useTranslation();

  const allowed = p.user.roleAssignments.some(
    (r) =>
      r.siteId === p.siteId &&
      r.role === (role === 'SAFETY_OFFICER' ? 'SITE_MANAGER' : 'SAFETY_OFFICER'),
  );
  const query = useQuery({
    queryKey: [
      'safety-workflow',
      p.apiUrl,
      p.scope,
      p.siteId,
      'assignees',
      role,
      contractorId ?? '',
      0,
    ],
    queryFn: ({ signal }) =>
      p.client.listSafetyAssignees(
        p.token,
        p.siteId,
        role,
        { offset: 0, limit: 20, ...(contractorId ? { contractorId } : {}) },
        { signal },
      ),
    enabled: allowed && id !== p.user.id,
    retry: false,
  });
  return (
    <>
      {id === p.user.id
        ? tr('common.you')
        : (query.data?.items.find((u) => u.id === id)?.displayName ??
          tr('safety_workflow_ui.assigned_account_historical_or_unavailable'))}
    </>
  );
}
export function Audit({ items }: { items: SafetyAuditResponse[] }) {
  useTranslation();

  return (
    <section className={cardClass}>
      <h3 className="font-bold">{tr('common.activity_history')}</h3>
      {!items.length && (
        <p className="text-sm text-[var(--text-secondary)]">{tr('common.no_activity_yet')}</p>
      )}
      <ol className="space-y-4">
        {items.map((item) => (
          <li key={item.id} className="border-l-2 border-[var(--accent)] pl-4 text-sm">
            <div className="flex flex-wrap justify-between gap-2">
              <strong>
                {item.resourceType === 'INCIDENT'
                  ? ((
                      {
                        assign: tr('common.case_handed_over'),
                        start: tr('common.handling_started'),
                        submit: tr('common.handling_outcome_reported'),
                        review:
                          item.changes.decision === 'REJECTED'
                            ? tr('common.result_returned_legacy')
                            : tr('common.handling_outcome_recorded'),
                        'correct-responsibility': tr('common.responsibility_corrected'),
                      } as Record<string, string>
                    )[item.action] ?? label(item.action))
                  : item.resourceType === 'CHECKLIST'
                    ? ((
                        {
                          create: tr('labels.CHECKLIST_ASSIGNED'),
                          start: tr('safety_workspace.checklist_started'),
                          submit: tr('safety_workspace.checklist_reported'),
                          review:
                            item.changes.decision === 'RETURNED'
                              ? tr('labels.CHECKLIST_RETURNED')
                              : tr('labels.CHECKLIST_RECORDED'),
                          cancel: tr('safety_workspace.checklist_cancelled'),
                        } as Record<string, string>
                      )[item.action] ?? label(item.action))
                    : label(item.action)}
              </strong>
              <time className="text-xs text-[var(--text-secondary)]">{date(item.occurredAt)}</time>
            </div>
            <p className="mt-1">
              {tr('common.by_value', {
                value1: item.actorName ?? tr('common.account_unavailable'),
              })}
            </p>
            {typeof item.changes.assignedToName === 'string' && (
              <p>{tr('common.recipient_value', { value1: item.changes.assignedToName })}</p>
            )}
            {typeof item.changes.contractorName === 'string' && (
              <p>{tr('common.contractor_value', { value1: item.changes.contractorName })}</p>
            )}
            {item.reason && <p className="mt-2 whitespace-pre-wrap break-words">{item.reason}</p>}
            {typeof item.changes.resultDescription === 'string' && (
              <p className="mt-2 break-words">{item.changes.resultDescription}</p>
            )}
            {typeof item.changes.resultSummary === 'string' && (
              <p className="mt-2 break-words">{item.changes.resultSummary}</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
export function Pager({
  offset,
  total,
  onChange,
}: {
  offset: number;
  total: number;
  onChange: (offset: number) => void;
}) {
  useTranslation();

  if (!total && !offset) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-[var(--text-secondary)]">
      <button
        className={buttonClass}
        type="button"
        disabled={!offset}
        onClick={() => onChange(Math.max(0, offset - 20))}
      >
        {tr('common.previous')}
      </button>
      <span>
        {tr('common.value_value_of_value', {
          value1: total ? offset + 1 : 0,
          value2: Math.min(offset + 20, total),
          value3: total,
        })}
      </span>
      <button
        className={buttonClass}
        type="button"
        disabled={offset + 20 >= total}
        onClick={() => onChange(offset + 20)}
      >
        {tr('common.next')}
      </button>
    </div>
  );
}
export function Evidence({
  p,
  type,
  id,
  evidenceId,
}: {
  p: WorkflowProps;
  type: 'incidents';
  id: string;
  evidenceId: string;
}) {
  useTranslation();

  const query = useQuery({
    queryKey: ['safety-workflow', p.apiUrl, p.scope, p.siteId, type, id, 'evidence', evidenceId],
    queryFn: ({ signal }) =>
      p.client.getWorkflowEvidence(p.token, p.siteId, type, id, evidenceId, { signal }),
    retry: false,
  });
  return (
    <>
      <RequestError error={query.error} retry={() => void query.refetch()} />
      {query.isPending && (
        <p className="text-sm text-[var(--text-secondary)]">{tr('common.loading_photo')}</p>
      )}
      {query.data && (
        <BlobImage blob={query.data} alt={tr('common.submitted_corrective_evidence')} />
      )}
    </>
  );
}
export function BlobImage({ blob, alt }: { blob: Blob; alt: string }) {
  useTranslation();

  const ref = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const image = ref.current;
    if (!image) return;
    const url = URL.createObjectURL(blob);
    image.src = url;
    return () => {
      image.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [blob]);
  return (
    <img
      ref={ref}
      className="max-h-80 max-w-full rounded-lg border border-[var(--border)] object-contain"
      alt={alt}
    />
  );
}
const normAlertId = (value: string) => value.trim().toLowerCase();

function mergeInitialSelectedAlerts(
  initialAlertId?: string,
  initialAlertIds?: readonly string[],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of [...(initialAlertIds ?? []), ...(initialAlertId ? [initialAlertId] : [])]) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    const key = normAlertId(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function ConfirmedAlerts({
  p,
  initialAlertId,
  initialAlertIds,
  mode = 'create',
  inspectedAlerts,
  onSelectionChange,
  onAllSeededDroppedChange,
}: {
  p: WorkflowProps;
  initialAlertId?: string;
  initialAlertIds?: readonly string[];
  mode?: 'create' | 'link';
  inspectedAlerts?: readonly Pick<
    SafetyAlertResponse,
    'id' | 'status' | 'incidentId' | 'candidateSubtype' | 'lastDetectedAt'
  >[];
  onSelectionChange?: (ids: string[]) => void;
  onAllSeededDroppedChange?: (allDropped: boolean) => void;
}) {
  useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);

  const [initialSeedNorms] = useState<ReadonlySet<string>>(
    () => new Set(mergeInitialSelectedAlerts(initialAlertId, initialAlertIds).map(normAlertId)),
  );
  const [offset, setOffset] = useState(0),
    [selected, setSelected] = useState<string[]>(() =>
      mergeInitialSelectedAlerts(initialAlertId, initialAlertIds),
    );
  const [droppedLinkedIds, setDroppedLinkedIds] = useState<string[]>([]);
  const [knownAlerts, setKnownAlerts] = useState<
    Record<string, { candidateSubtype: string; lastDetectedAt: string }>
  >({});
  useEffect(() => {
    onSelectionChange?.(selected);
  }, [selected, onSelectionChange]);
  const allSeededDropped =
    initialSeedNorms.size > 0 && selected.length === 0 && droppedLinkedIds.length > 0;
  useEffect(() => {
    onAllSeededDroppedChange?.(allSeededDropped);
  }, [allSeededDropped, onAllSeededDroppedChange]);
  const query = useQuery({
    queryKey: ['safety-workflow', p.apiUrl, p.scope, p.siteId, 'confirmed-alerts', offset],
    queryFn: ({ signal }) =>
      p.client.listSafetyAlerts(
        p.token,
        p.siteId,
        { offset, limit: 20, status: 'CONFIRMED' },
        { signal },
      ),
    retry: false,
  });
  const combinedSourceItems = [
    ...(query.data?.items ?? []),
    ...(inspectedAlerts ?? []),
  ];
  const syncSignature = combinedSourceItems
    .map((a) => `${normAlertId(a.id)}:${a.status}:${a.incidentId ?? ''}:${a.lastDetectedAt}`)
    .join('|');
  const [lastSyncedSig, setLastSyncedSig] = useState('');
  if (syncSignature !== lastSyncedSig) {
    setLastSyncedSig(syncSignature);
    const updates: Record<string, { candidateSubtype: string; lastDetectedAt: string }> = {};
    let changed = false;
    for (const alert of combinedSourceItems) {
      const key = normAlertId(alert.id);
      const existing = knownAlerts[key];
      if (
        !existing ||
        existing.candidateSubtype !== alert.candidateSubtype ||
        existing.lastDetectedAt !== alert.lastDetectedAt
      ) {
        updates[key] = {
          candidateSubtype: alert.candidateSubtype,
          lastDetectedAt: alert.lastDetectedAt,
        };
        changed = true;
      }
    }
    if (changed) {
      setKnownAlerts((prev) => ({ ...prev, ...updates }));
    }
  }
  const ineligibleNorms = new Set(
    combinedSourceItems
      .filter((alert) => Boolean(alert.incidentId) || alert.status !== 'CONFIRMED')
      .map((alert) => normAlertId(alert.id)),
  );
  const newlyDroppedLinked = selected.filter((id) => ineligibleNorms.has(normAlertId(id)));
  if (newlyDroppedLinked.length > 0) {
    setSelected(selected.filter((id) => !ineligibleNorms.has(normAlertId(id))));
    setDroppedLinkedIds((prev) => {
      const seen = new Set(prev.map(normAlertId));
      const merged = [...prev];
      for (const id of newlyDroppedLinked) {
        if (!seen.has(normAlertId(id))) {
          seen.add(normAlertId(id));
          merged.push(id);
        }
      }
      return merged;
    });
  }
  const selectedNorms = new Set(selected.map(normAlertId));
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-semibold">{tr('safetyForm.alerts')}</legend>
      {droppedLinkedIds.length > 0 && (
        <p
          role="status"
          data-testid="confirmed-alerts-dropped-linked-notice"
          className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs font-medium text-amber-950"
        >
          {tSafety(
            mode === 'link' ? 'unifiedInbox.droppedLinkedSelection' : 'unifiedInbox.droppedLinkedSeed',
            { count: droppedLinkedIds.length },
          )}
        </p>
      )}
      {selected.map((id) => (
        <input key={id} type="hidden" name="alertIds" value={id} />
      ))}
      {selected.map((id, index) => {
        const key = normAlertId(id);
        const meta =
          combinedSourceItems.find((alert) => normAlertId(alert.id) === key) ?? knownAlerts[key];
        const chipLabel = meta
          ? tr('safety_workflow_ui.remove_selected_alert_detail', {
              value1: `${tr('ppeNotifications.' + meta.candidateSubtype, {
                defaultValue: label(meta.candidateSubtype),
              })} · ${date(meta.lastDetectedAt)}`,
            })
          : tr('safety_workflow_ui.remove_selected_alert_value', { value1: index + 1 });
        return (
          <button
            key={id}
            className={buttonClass}
            type="button"
            onClick={() => setSelected(selected.filter((value) => normAlertId(value) !== key))}
          >
            {chipLabel}
          </button>
        );
      })}
      {query.isPending && <p>{tr('common.loading_confirmed_alerts')}</p>}
      <RequestError error={query.error} retry={() => void query.refetch()} />
      {query.data?.items
        .filter((a) => !a.incidentId)
        .map((alert, index) => (
          <label
            className="flex items-center gap-3 rounded-lg border border-[var(--border)] p-3 text-sm"
            key={alert.id}
          >
            <input
              type="checkbox"
              checked={selectedNorms.has(normAlertId(alert.id))}
              onChange={(e) => {
                const alertKey = normAlertId(alert.id);
                setSelected(
                  e.target.checked
                    ? [...selected.filter((id) => normAlertId(id) !== alertKey), alert.id]
                    : selected.filter((id) => normAlertId(id) !== alertKey),
                );
              }}
            />
            <span>
              {tr('safetyUi.sourceAlert', { number: offset + index + 1 })} ·{' '}
              {label(alert.alertType)} ·{' '}
              {tr('ppeNotifications.' + alert.candidateSubtype, {
                defaultValue: tr('labels.ALERTS'),
              })}{' '}
              · {alert.zoneId ? tr('safetyUi.zoneRecorded') : tr('common.no_resolved_zone')} ·{' '}
              {date(alert.lastDetectedAt)}
            </span>
          </label>
        ))}
      {query.data && !query.data.items.some((a) => !a.incidentId) && (
        <p className="text-sm text-[var(--text-secondary)]">
          {tr(
            'safety_workflow_ui.no_unlinked_confirmed_alert_on_this_page_you_can_create_a_manual_incident',
          )}
        </p>
      )}
      {query.data && query.data.total > 20 && (
        <Pager offset={offset} total={query.data.total} onChange={setOffset} />
      )}
    </fieldset>
  );
}

export function WorkflowDetailTabs({
  value,
  onChange,
  options,
  panelId,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  panelId: string;
}) {
  return (
    <div role="tablist" aria-label={tr('safetyUi.detailSections')} className="workflow-detail-tabs">
      {options.map((option, index) => (
        <button
          key={option.value}
          id={panelId + '-' + option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          aria-controls={panelId}
          tabIndex={value === option.value ? 0 : -1}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? options.length - 1
                  : (index + (event.key === 'ArrowRight' ? 1 : -1) + options.length) %
                    options.length;
            onChange(options[next]!.value);
            const tabs =
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                '[role="tab"]',
              );
            tabs?.[next]?.focus();
          }}
          className={value === option.value ? 'is-active' : ''}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function WorkflowSplit({
  children,
  className = 'workflow-split',
}: PropsWithChildren<{ className?: string }>) {
  return <div className={className}>{children}</div>;
}
