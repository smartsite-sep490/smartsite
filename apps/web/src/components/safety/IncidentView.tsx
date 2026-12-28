import { SafetyInboxContext, SafetyInboxScopeContext } from '../safety-episodes/safety-inbox-context';
import { refreshSafetyInbox } from '../safety-episodes/refresh-safety-inbox';
import { incidentDraft } from './incident-draft';
import { useIncidentWorkers } from './use-incident-workers';
import { FormField } from '../ui/FormField';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { translate as tr } from '../../i18n';
import { useTranslation } from 'react-i18next';
import '../safety-episodes/tracked-episode-workspace-catalog';
import { IncidentOccurrenceFields } from './IncidentCreationFields';
import { useIncidentOccurrence } from './use-incident-occurrence';
import {
  type WorkflowProps,
  type WithoutCommandId,
  hasRole,
  resetWorkflowDetailScroll,
  text,
  ids,
  deadline,
  date,
  label,
  fieldClass,
  buttonClass,
  primaryClass,
  cardClass,
  useWorkflowCommand,
  useWorkflowTarget,
} from './safety-workflow';
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@smartsite/api-client';
import type {
  ConfirmIncidentResponsibilityCommand,
  CorrectIncidentResponsibilityCommand,
  TransferCorrectiveActionCommand,
  CreateIncidentCommand,
  CorrectiveActionResponse,
  IncidentDetailResponse,
  IncidentSeverity,
  SafetyAlertDetailResponse,
  VersionCommand,
  ReasonCommand,
  LinkIncidentAlertsCommand,
  AssignCorrectiveActionCommand,
  SubmitSafetyResultCommand,
  ReviewSubmissionCommand,
  ReopenIncidentCommand,
} from '@smartsite/api-client';
import {
  WorkflowDetailTabs,
  WorkflowSplit,
  ConfirmedAlerts,
  Assignee,
  Field,
  ResultFields,
  CommandForm,
  RequestError,
  Audit,
  Pager,
  Evidence,
  BlobImage,
  Dialog,
  StatusBadge,
} from './SafetyWorkflowUi';
export interface IncidentViewProps extends WorkflowProps {
  embedded?: boolean;
  context?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  initialAlertId?: string;
  initialAlertIds?: readonly string[];
  suggestedWorkerId?: string;
  initialIncidentId?: string;
  onOpenChecklist?: (id: string) => void;
  initialActionId?: string;
  onSelect?: (incidentId: string) => void;
  onSourceConsumed?: (createdIncidentId?: string) => void;
}

function resolveInitialCreateAlerts(
  initialAlertId?: string,
  initialAlertIds?: readonly string[],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of [...(initialAlertIds ?? []), ...(initialAlertId ? [initialAlertId] : [])]) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}
const statuses = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'CLOSED', 'REOPENED'];
type Command =
  | ConfirmIncidentResponsibilityCommand
  | CorrectIncidentResponsibilityCommand
  | TransferCorrectiveActionCommand
  | VersionCommand
  | ReasonCommand
  | LinkIncidentAlertsCommand
  | AssignCorrectiveActionCommand
  | SubmitSafetyResultCommand
  | ReviewSubmissionCommand
  | ReopenIncidentCommand;
type Editor = {
  op:
    | 'responsibility'
    | 'handover'
    | 'correct-responsibility'
    | 'transfer'
    | 'create'
    | 'link'
    | 'assign'
    | 'submit'
    | 'review'
    | 'reopen';
  actionId?: string;
  submissionId?: string;
  decision?: 'APPROVED' | 'REJECTED';
};
const titles = {
  get handover() {
    return tr('workflowUi.confirmHandover');
  },
  get responsibility() {
    return tr('common.confirm_responsibility');
  },
  get 'correct-responsibility'() {
    return tr('common.correct_responsibility');
  },
  get transfer() {
    return tr('common.transfer_action');
  },
  get create() {
    return tr('common.new_incident');
  },
  get link() {
    return tr('common.link_alerts');
  },
  get assign() {
    return tr('incident_view.hand_over_to_contractor');
  },
  get submit() {
    return tr('common.report_handling_outcome');
  },
  get review() {
    return tr('common.record_handling_outcome');
  },
  get reopen() {
    return tr('common.reopen_incident');
  },
};
export function IncidentView(p: IncidentViewProps) {
  useTranslation();
  const cache = useQueryClient();

  const inbox = useContext(SafetyInboxContext);
  const workspaceScope = useContext(SafetyInboxScopeContext);
  const inboxScope = inbox?.scope ?? workspaceScope ?? p.scope;
  const safety = hasRole(p, 'SAFETY_OFFICER'),
    representative = hasRole(p, 'CONTRACTOR_REPRESENTATIVE');
  const [resultFile, setResultFile] = useState<File>();
  const [initialFile, setInitialFile] = useState<File>();
  const [handoverPending, setHandoverPending] = useState(false);
  const incomingCreateAlerts = resolveInitialCreateAlerts(p.initialAlertId, p.initialAlertIds);
  const incomingCreateAlertsKey = incomingCreateAlerts.join(',');
  const [createAlertIds, setCreateAlertIds] = useState<string[]>(incomingCreateAlerts);
  const [selected, setSelected] = useState(p.initialIncidentId ?? ''),
    [status, setStatus] = useState(''),
    [assignedTo, setAssignedTo] = useState(''),
    [offset, setOffset] = useState(0),
    [mobileDetail, setMobileDetail] = useState(!!p.initialIncidentId),
    [editor, setEditor] = useState<Editor | undefined>(
      incomingCreateAlerts.length > 0 ? { op: 'create' } : undefined,
    );
  const [previousIncomingCreateAlertsKey, setPreviousIncomingCreateAlertsKey] =
    useState(incomingCreateAlertsKey);
  if (previousIncomingCreateAlertsKey !== incomingCreateAlertsKey) {
    setPreviousIncomingCreateAlertsKey(incomingCreateAlertsKey);
    if (incomingCreateAlerts.length > 0) {
      setInitialFile(undefined);
      setCreateAlertIds(incomingCreateAlerts);
      setEditor({ op: 'create' });
    }
  }
  const [previousIncidentLink, setPreviousIncidentLink] = useState(p.initialIncidentId);
  const occurrence = useIncidentOccurrence(p, createAlertIds, editor?.op === 'create');
  const linkedCreate = editor?.op === 'create' && createAlertIds.length > 0;
  const draft = incidentDraft(occurrence.alerts);
  const findingList = draft.findings.map((label) => '• ' + label).join('\n');
  const pendingReviews = occurrence.alerts
    .filter((a) => a.status === 'PENDING_REVIEW')
    .map(({ id, revision }) => ({ alertId: id, expectedRevision: revision }));
  if (previousIncidentLink !== p.initialIncidentId) {
    setPreviousIncidentLink(p.initialIncidentId);
    if (p.initialIncidentId) {
      setSelected(p.initialIncidentId);
      setMobileDetail(true);
    }
  }
  const finish = (id: string) => {
    setSelected(id);
    setMobileDetail(true);
    setEditor(undefined);
    setResultFile(undefined);
    setInitialFile(undefined);
    p.onSourceConsumed?.();
  };
  const mutation = useWorkflowCommand<IncidentDetailResponse>(p, finish);
  const list = useQuery({
    queryKey: [
      'safety-workflow',
      p.apiUrl,
      p.scope,
      p.siteId,
      'incidents',
      status,
      assignedTo,
      offset,
    ],
    queryFn: ({ signal }) =>
      p.client.listIncidents(
        p.token,
        p.siteId,
        { offset, limit: 20, ...(status ? { status } : {}), ...(assignedTo ? { assignedTo } : {}) },
        { signal },
      ),
    retry: false,
  });
  const detail = useQuery({
    queryKey: ['safety-workflow', p.apiUrl, p.scope, p.siteId, 'incident', selected],
    queryFn: ({ signal }) => p.client.getIncident(p.token, p.siteId, selected, { signal }),
    enabled: !!selected,
    staleTime: 0,
    retry: false,
  });
  const reload = () => {
    mutation.reset();
    void list.refetch();
    if (selected) void detail.refetch();
  };
  const open = (next: Editor) => {
    mutation.reset();
    setResultFile(undefined);
    if (next.op === 'create') {
      setInitialFile(undefined);
      setCreateAlertIds([]);
    }
    setEditor(next);
  };
  const command = (
    op:
      | 'responsibility'
      | 'correct-responsibility'
      | 'transfer'
      | 'link'
      | 'assign'
      | 'start'
      | 'submit'
      | 'review'
      | 'reopen',
    input: WithoutCommandId<Command>,
    actionId?: string,
    file?: File,
    onConflict?: () => void,
  ) => {
    if (!detail.data) return;
    const id = detail.data.id;
    const isCurrent = captureTarget();
    mutation.mutate({
      fingerprint: JSON.stringify({ id, op, input, actionId }),
      file,
      ...(onConflict ? { onConflict } : {}),
      ...(op === 'start'
        ? {
            onCommitted: (resource: IncidentDetailResponse) => {
              if (!isCurrent() || resource.id !== id || resource.status === 'CLOSED') return;
              const started = resource.actions.find((item) => item.id === actionId);
              if (
                !started ||
                started.supersededAt ||
                started.assignedTo !== p.user.id ||
                started.status !== 'IN_PROGRESS'
              )
                return;
              cache.setQueryData(
                ['safety-workflow', p.apiUrl, p.scope, p.siteId, 'incident', id],
                resource,
              );
              setChosenAction(actionId!);
              setDetailTab('handling');
              setResultFile(undefined);
              setEditor({ op: 'submit', actionId });
            },
          }
        : op === 'link' || op === 'review' || op === 'reopen'
          ? {
              onCommitted: (resource: IncidentDetailResponse) => {
                finish(resource.id);
                if (
                  op === 'link' ||
                  (resource.alerts.length > 0 &&
                    (op === 'reopen' || resource.status === 'CLOSED'))
                )
                  void refreshSafetyInbox(cache, inboxScope);
              },
            }
          : {}),
      run: (commandId, signal) =>
        p.client.incidentCommand(
          p.token,
          p.siteId,
          id,
          op,
          { ...input, commandId } as Command,
          actionId,
          file,
          { signal },
        ),
    });
  };
  const linkedActionId = selected === p.initialIncidentId ? p.initialActionId : undefined;
  const [previousActionLink, setPreviousActionLink] = useState(linkedActionId);
  const [requestedTab, setDetailTab] = useState(p.initialActionId ? 'handling' : 'summary');
  const panelId = useId();
  const detailScroll = useRef<HTMLDivElement>(null);
  const [actionFooter, setActionFooter] = useState<HTMLDivElement | null>(null);
  const [chosenAction, setChosenAction] = useState(p.initialActionId ?? '');
  const captureTarget = useWorkflowTarget(
    JSON.stringify([
      p.apiUrl,
      p.scope,
      p.siteId,
      p.token,
      selected,
      chosenAction,
      p.initialActionId,
    ]),
  );
  const [shownIncident, setShownIncident] = useState(p.initialIncidentId ?? '');
  if (shownIncident !== selected) {
    setShownIncident(selected);
    setChosenAction(p.initialIncidentId === selected ? (p.initialActionId ?? '') : '');
    setDetailTab(p.initialIncidentId === selected && p.initialActionId ? 'handling' : 'summary');
    setEditor(undefined);
    setResultFile(undefined);
  }
  if (previousActionLink !== linkedActionId) {
    setPreviousActionLink(linkedActionId);
    setChosenAction(linkedActionId ?? '');
    setDetailTab(linkedActionId ? 'handling' : 'summary');
  }
  const changeDetailTab = (next: string) => {
    setDetailTab(next);
    resetWorkflowDetailScroll(detailScroll.current);
  };
  const current = detail.data,
    action = current?.actions.find((a) => a.id === editor?.actionId);
  const contractorView = representative && !safety;
  const contractorAlert = contractorView && !!current?.alerts.length;
  const detailTab = contractorAlert && requestedTab === 'summary' ? 'handling' : requestedTab;
  const editorBlocked =
    !!editor &&
    (editor.op === 'submit'
      ? !representative ||
        !action ||
        !!action.supersededAt ||
        action.assignedTo !== p.user.id ||
        action.status !== 'IN_PROGRESS'
      : editor.op === 'review'
        ? !safety ||
          !action ||
          action.status !== 'SUBMITTED' ||
          current?.status === 'CLOSED' ||
          !!action.supersededAt ||
          !action.submissions.some(
            (s) =>
              s.id === editor.submissionId && s.status === 'PENDING' && s.submittedBy !== p.user.id,
          )
        : false);
  const editorDisabled =
    editorBlocked ||
    (editor?.op === 'create'
      ? occurrence.loading || !!occurrence.error || occurrence.sourcesUnavailable
      : detail.isFetching || detail.isError);
  const currentIncidentId = current?.id;
  useEffect(() => {
    if (linkedActionId && currentIncidentId) {
      document.getElementById('action-' + linkedActionId)?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [linkedActionId, currentIncidentId]);
  const currentActions = current?.actions.filter((a) => !a.supersededAt) ?? [];
  const unavailableTarget =
    !!linkedActionId &&
    !!current &&
    !current.actions.some((a) => a.id === linkedActionId && (safety || a.assignedTo === p.user.id));
  const handlingActionId =
    chosenAction || currentActions.find((a) => safety || a.assignedTo === p.user.id)?.id;
  const handlingIndex = current?.actions.findIndex((a) => a.id === handlingActionId) ?? -1;

  return (
    <div className="workflow-incident-screen">
      {!p.embedded && (
        <div
          className={
            (mobileDetail ? 'hidden lg:flex ' : 'flex ') +
            'flex-wrap items-start justify-between gap-3'
          }
        >
          <div>
            {p.onBack && (
              <button className={buttonClass} onClick={p.onBack}>
                {p.backLabel}
              </button>
            )}
            <h2 className="text-xl font-bold">
              {representative && !safety ? tr('common.my_assigned_cases') : tr('common.incidents')}
            </h2>
            {!p.context && (
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                {representative && !safety
                  ? tr('incident_view.handle_cases_independently_and_report_the_outcome_to_safety')
                  : tr(
                      'incident_view.confirm_responsibility_hand_over_to_the_contractor_and_record_the_handling_outcome',
                    )}
              </p>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            {p.context}
            {safety && (
              <button
                className={primaryClass}
                disabled={mutation.isPending}
                onClick={() => open({ op: 'create' })}
              >
                {tr('common.new_incident')}
              </button>
            )}
          </div>
        </div>
      )}
      {!editor && <RequestError error={mutation.error} retry={reload} />}
      <div
        className={
          (mobileDetail ? 'hidden lg:flex ' : 'flex ') +
          'workflow-filter-toolbar flex-wrap items-center gap-3'
        }
      >
        <label className="workflow-filter-field text-sm font-semibold">
          {tr('common.status')}
          <SmartNativeSelect
            className={fieldClass}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">{tr('common.all_statuses_8ee573')}</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </SmartNativeSelect>
        </label>
        {safety && (
          <Assignee
            p={p}
            role="CONTRACTOR_REPRESENTATIVE"
            value={assignedTo}
            onChange={(value) => {
              setAssignedTo(value);
              setOffset(0);
            }}
          />
        )}
        <button
          className={buttonClass}
          aria-label={tr('common.refresh_incidents')}
          onClick={reload}
        >
          {tr('common.refresh')}
        </button>
      </div>
      <WorkflowSplit className="workflow-split grid items-start gap-5 lg:grid-cols-[minmax(240px,0.65fr)_minmax(0,1.35fr)]">
        <section
          aria-label={tr('common.incident_list')}
          className={'workflow-list-pane min-w-0 ' + (mobileDetail ? 'hidden lg:flex' : '')}
        >
          <div className="workflow-list-items custom-scrollbar space-y-3">
            {list.isPending && <p className={cardClass}>{tr('common.loading_incidents')}</p>}
            <RequestError error={list.error} retry={() => void list.refetch()} />
            {list.data && !list.data.items.length && (
              <p className={cardClass + ' text-sm text-[var(--text-secondary)]'}>
                {tr('common.no_incidents_found')}
              </p>
            )}
            {list.data?.items.map((item) => (
              <button
                key={item.id}
                className={
                  cardClass +
                  ' w-full text-left transition-colors hover:bg-[var(--surface-bone)] ' +
                  (selected === item.id ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : '')
                }
                aria-current={selected === item.id ? 'true' : undefined}
                onClick={() => {
                  setSelected(item.id);
                  p.onSelect?.(item.id);
                  setMobileDetail(true);
                  resetWorkflowDetailScroll(detailScroll.current);
                  mutation.reset();
                }}
              >
                <strong className="line-clamp-2 break-words text-sm">{item.title}</strong>
                <div className="workflow-list-statuses flex flex-wrap gap-2">
                  <span className="text-xs">
                    <StatusBadge value={item.status} />
                  </span>
                  <span className="text-xs">
                    <StatusBadge value={item.severity} />
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  {tr('common.occurred_value', { value1: date(item.occurredAt) })}
                </p>
              </button>
            ))}
          </div>
          {list.data && <Pager offset={offset} total={list.data.total} onChange={setOffset} />}
        </section>
        <section
          aria-label={tr('common.incident_detail')}
          className={'workflow-detail-pane min-w-0 ' + (!mobileDetail ? 'hidden lg:flex' : '')}
        >
          <button className={buttonClass + ' lg:hidden'} onClick={() => setMobileDetail(false)}>
            {tr('common.back_to_incidents')}
          </button>
          {!selected && (
            <div className={cardClass + ' py-14 text-center'}>
              <h3 className="font-bold">{tr('common.select_an_incident')}</h3>
              <p className="text-sm text-[var(--text-secondary)]">
                {tr('incident_view.view_its_source_alerts_corrective_actions_and_history_here')}
              </p>
            </div>
          )}
          {detail.isPending && selected && (
            <p className={cardClass}>{tr('common.loading_incident')}</p>
          )}
          <RequestError error={detail.error} retry={() => void detail.refetch()} />
          {current && (
            <>
              <div className="workflow-detail-navigation">
                <header className="workflow-detail-heading">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <h3 className="min-w-0 break-words text-xl font-bold">{current.title}</h3>
                    <div className="flex gap-2">
                      <span className="text-xs">
                        {tr('common.status_755c8b')}
                        <StatusBadge value={current.status} />
                      </span>
                      <span className="text-xs">
                        {tr('safety_workspace.severity')}
                        <StatusBadge value={current.severity} />
                      </span>
                    </div>
                  </div>
                </header>
                <WorkflowDetailTabs
                  value={detailTab}
                  onChange={changeDetailTab}
                  panelId={panelId}
                  options={[
                    ...(contractorAlert
                      ? []
                      : [{ value: 'summary', label: tr('safetyUi.summary') }]),
                    { value: 'handling', label: tr('safetyUi.handling') },
                    { value: 'evidence', label: tr('safetyUi.evidence') },
                    { value: 'history', label: tr('safetyUi.history') },
                  ]}
                />
              </div>
              <div
                ref={detailScroll}
                role="tabpanel"
                id={panelId}
                aria-labelledby={panelId + '-' + detailTab}
                className="workflow-detail-content custom-scrollbar space-y-4"
              >
                <article
                  hidden={contractorAlert ? detailTab !== 'handling' : detailTab !== 'summary'}
                  className={cardClass}
                >
                  <p className="whitespace-pre-wrap break-words text-sm leading-6">
                    {current.description}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {tr('common.occurred_valuevalue', {
                      value1: date(current.occurredAt),
                      value2:
                        current.closedAt && ' · ' + label('CLOSED') + ' ' + date(current.closedAt),
                    })}
                  </p>
                  {contractorAlert && (
                    <details className="text-sm">
                      <summary className="cursor-pointer">
                        {tr('common.responsibility')} ·{' '}
                        {current.contractorName ?? tr('common.contractor_unavailable')}
                      </summary>
                      {current.responsibilityReason && (
                        <p className="whitespace-pre-wrap">{current.responsibilityReason}</p>
                      )}
                      {current.responsibilityConfirmedAt && (
                        <p className="text-xs text-[var(--text-secondary)]">
                          {tr('common.confirmed')} {date(current.responsibilityConfirmedAt)}
                        </p>
                      )}
                      <p>
                        {tr('common.reported_by_value', {
                          value1: current.reportedByName ?? tr('common.account_unavailable'),
                        })}
                      </p>
                    </details>
                  )}
                  {!contractorAlert && (
                    <p className="text-sm">
                      {tr('common.reported_by_value', {
                        value1: current.reportedByName ?? tr('common.account_unavailable'),
                      })}
                    </p>
                  )}
                  {contractorAlert && (
                    <p className="text-sm">
                      {current.workerIds?.length
                        ? current.workers?.length
                          ? tr('incidentCreate.workers') +
                            ' · ' +
                            current.workers
                              .map((w) => w.displayName + ' · ' + w.externalId)
                              .join(', ')
                          : tr('common.worker_references_unavailable')
                        : tr(
                            'incident_view.worker_identity_unknown_the_contractor_can_handle_the_case_after_safety_confirms_r',
                          )}
                    </p>
                  )}
                  {current.zoneId && (
                    <p className="text-sm">
                      {tr('common.zone_value_22c565', {
                        value1: current.zoneName ?? tr('common.zone_unavailable'),
                      })}
                    </p>
                  )}
                  {!current.zoneId && new Set(current.alerts.map((a) => a.zoneId)).size > 1 && (
                    <p>{tr('incidentCreate.multipleZones')}</p>
                  )}
                  {current.initialEvidence && (
                    <section className="space-y-2">
                      <h3 className="font-bold">{tr('incidentCreate.initialPhoto')}</h3>
                      <Evidence
                        p={p}
                        type="incidents"
                        id={current.id}
                        evidenceId={current.initialEvidence.id}
                      />
                    </section>
                  )}
                  {!contractorAlert && (
                    <section className="space-y-2 rounded-lg bg-[var(--surface-bone)] p-4">
                      <h3 className="font-bold">{tr('common.responsibility')}</h3>
                      <p className="text-sm">
                        {current.contractorId ? (
                          <strong>
                            {current.contractorName ?? tr('common.contractor_unavailable')}
                          </strong>
                        ) : (
                          tr('incident_view.unresolved_safety_must_confirm_the_contractor')
                        )}
                      </p>
                      <p className="text-sm">
                        {current.workerIds?.length
                          ? current.workers?.length
                            ? current.workers
                                .map((w) => w.displayName + ' · ' + w.externalId)
                                .join(', ')
                            : tr('common.worker_references_unavailable')
                          : tr(
                              'incident_view.worker_identity_unknown_the_contractor_can_handle_the_case_after_safety_confirms_r',
                            )}
                      </p>
                      {current.responsibilityReason && (
                        <p className="whitespace-pre-wrap text-sm">
                          {current.responsibilityReason}
                        </p>
                      )}
                      {safety &&
                        (current.status !== 'CLOSED' || !current.contractorId) &&
                        (current.contractorId || current.status === 'CLOSED') && (
                          <button
                            className={current.contractorId ? buttonClass : primaryClass}
                            disabled={mutation.isPending}
                            onClick={() => open({ op: 'responsibility' })}
                          >
                            {tr('common.confirm_responsibility')}
                          </button>
                        )}
                      {safety && current.contractorId && current.actions.length > 0 && (
                        <button
                          className={buttonClass}
                          disabled={mutation.isPending}
                          onClick={() => open({ op: 'correct-responsibility' })}
                        >
                          {tr('common.correct_responsibility')}
                        </button>
                      )}
                      {current.responsibilityConfirmedAt && (
                        <p className="text-xs text-[var(--text-secondary)]">
                          {tr('common.confirmed')} {date(current.responsibilityConfirmedAt)}
                        </p>
                      )}
                    </section>
                  )}
                  {current.status !== 'CLOSED' &&
                    currentActions.some((a) => a.status === 'CLOSED') && (
                      <p className="text-sm">{tr('incident_view.other_actions_remain_open')}</p>
                    )}
                </article>
                <div hidden={detailTab !== 'evidence'} className="space-y-4">
                  {current.sourceChecklist && (
                    <section className={cardClass}>
                      <h3 className="font-bold">{tr('safety_workspace.checklist_finding')}</h3>
                      <p className="text-sm">{current.sourceChecklist.description}</p>
                      <strong className="text-sm">{current.sourceChecklist.itemText}</strong>
                      <p className="whitespace-pre-wrap text-sm">{current.sourceChecklist.note}</p>
                      {p.onOpenChecklist && (
                        <button
                          className={buttonClass}
                          onClick={() => p.onOpenChecklist!(current.sourceChecklist!.assignmentId)}
                        >
                          {tr('safety_workspace.view_source_checklist_and_evidence')}
                        </button>
                      )}
                    </section>
                  )}

                  <section className={cardClass}>
                    <h3 className="font-bold">
                      {tr('common.source_alerts')}{' '}
                      <span className="text-[var(--text-secondary)]">
                        ({current.alerts.length})
                      </span>
                    </h3>
                    {!current.alerts.length && (
                      <p className="text-sm text-[var(--text-secondary)]">
                        {current.sourceChecklistResultId
                          ? tr(
                              'safety_workspace.created_from_a_recorded_checklist_finding_no_linked_ai_alert',
                            )
                          : tr('incident_view.manual_incident_no_source_alert')}
                      </p>
                    )}
                    {current.alerts.map((alert, index) => (
                      <SourceAlert
                        key={alert.id}
                        p={p}
                        incidentId={current.id}
                        alertId={alert.id}
                        position={index + 1}
                      />
                    ))}
                  </section>
                </div>
                <section hidden={detailTab !== 'handling'} className="space-y-3">
                  {unavailableTarget && <p role="status">{tr('safetyUi.handoverUnavailable')}</p>}
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold">
                      {tr('common.handovers_value_current', { value1: currentActions.length })}
                    </h3>
                    <span className="text-xs text-[var(--text-secondary)]">
                      {tr('common.value_outcomes_recorded', {
                        value1: currentActions.filter((a) => a.status === 'CLOSED').length,
                      })}
                    </span>
                  </div>
                  {!current.actions.length && (
                    <p className={cardClass + ' text-sm text-[var(--text-secondary)]'}>
                      {tr('common.no_handover_yet')}
                    </p>
                  )}
                  {current.actions.map((a) => (
                    <Action
                      key={a.id}
                      p={p}
                      incident={current}
                      action={a}
                      footer={
                        a.id === handlingActionId && detailTab === 'handling' ? actionFooter : null
                      }
                      selected={a.id === handlingActionId}
                      onSelect={() => setChosenAction(a.id)}
                      pending={mutation.isPending || unavailableTarget}
                      checkedAt={detail.dataUpdatedAt}
                      command={command}
                      open={open}
                    />
                  ))}
                </section>
                <div hidden={detailTab !== 'history'}>
                  <Audit items={current.audit} />
                </div>
              </div>
              {detailTab === 'summary' && safety && (
                <footer className="workflow-detail-footer">
                  {' '}
                  {safety && (
                    <div className="flex flex-wrap gap-2">
                      {current.status === 'CLOSED' ? (
                        <button
                          className={primaryClass}
                          disabled={mutation.isPending || !current.contractorId}
                          onClick={() => open({ op: 'reopen' })}
                        >
                          {tr('common.reopen_incident')}
                        </button>
                      ) : (
                        <>
                          <button
                            className={currentActions.length ? buttonClass : primaryClass}
                            disabled={mutation.isPending}
                            onClick={() =>
                              open({ op: current.contractorId ? 'assign' : 'handover' })
                            }
                          >
                            {current.contractorId
                              ? tr('incident_view.hand_over_to_contractor')
                              : tr('workflowUi.confirmHandover')}
                          </button>
                          <button
                            className={buttonClass}
                            disabled={mutation.isPending}
                            onClick={() => open({ op: 'link' })}
                          >
                            {tr('common.link_alerts')}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </footer>
              )}
              {detailTab === 'handling' && (
                <footer className="workflow-detail-footer">
                  {handlingIndex >= 0 && (!contractorView || current.actions.length > 1) && (
                    <p className="w-full text-xs text-[var(--text-secondary)]">
                      {tr('safetyUi.handoverNumber', { number: handlingIndex + 1 })}
                      {!contractorView && <> · {current.actions[handlingIndex]?.description}</>}
                    </p>
                  )}
                  <div ref={setActionFooter} className="flex flex-wrap items-center gap-2" />
                  {!current.actions.length && (
                    <div>
                      {' '}
                      {safety && (
                        <div className="flex flex-wrap gap-2">
                          {current.status === 'CLOSED' ? (
                            <button
                              className={primaryClass}
                              disabled={mutation.isPending || !current.contractorId}
                              onClick={() => open({ op: 'reopen' })}
                            >
                              {tr('common.reopen_incident')}
                            </button>
                          ) : (
                            <>
                              <button
                                className={currentActions.length ? buttonClass : primaryClass}
                                disabled={mutation.isPending}
                                onClick={() =>
                                  open({ op: current.contractorId ? 'assign' : 'handover' })
                                }
                              >
                                {current.contractorId
                                  ? tr('incident_view.hand_over_to_contractor')
                                  : tr('workflowUi.confirmHandover')}
                              </button>
                              <button
                                className={buttonClass}
                                disabled={mutation.isPending}
                                onClick={() => open({ op: 'link' })}
                              >
                                {tr('common.link_alerts')}
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </footer>
              )}
            </>
          )}
        </section>
      </WorkflowSplit>
      {editor && (
        <Dialog
          title={titles[editor.op]}
          pending={mutation.isPending || handoverPending}
          onClose={() => {
            setEditor(undefined);
            setResultFile(undefined);
            p.onSourceConsumed?.();
          }}
          error={
            editor.op === 'handover'
              ? detail.error
              : (mutation.error ?? (editor.op !== 'create' ? detail.error : undefined))
          }
          reload={reload}
        >
          {editorBlocked && <p role="alert">{tr('safety_ux.action_no_longer_available')}</p>}
          {editor.op === 'handover' && current ? (
            <IncidentHandoverForm
              key={current.id}
              p={p}
              incident={current}
              disabled={
                detail.isFetching || detail.isError || !safety || current.status === 'CLOSED'
              }
              onPendingChange={setHandoverPending}
              onDone={() => {
                setEditor(undefined);
                p.onSourceConsumed?.();
              }}
            />
          ) : (
            <CommandForm
              key={linkedCreate ? createAlertIds.join(',') : editor.op}
              validate={editor.op === 'create' ? occurrence.validate : undefined}
              pending={mutation.isPending}
              disabled={editorDisabled}
              label={
                editor.op === 'create'
                  ? tr('common.create_incident')
                  : editor.op === 'review'
                    ? tr('common.record_handling_outcome')
                    : titles[editor.op]
              }
              onSubmit={(form) => {
                if (editorDisabled) return;
                if (editor.op === 'create') {
                  const input: Omit<CreateIncidentCommand, 'commandId'> = {
                    title: text(form, 'title'),
                    description: [findingList, text(form, 'description')]
                      .filter(Boolean)
                      .join('\n\n'),
                    ...(pendingReviews.length ? { pendingReviews } : {}),
                    severity: text(form, 'severity') as IncidentSeverity,
                    ...(createAlertIds.length
                      ? {}
                      : { occurredAt: new Date(text(form, 'occurredAt')).toISOString() }),
                    zoneId: text(form, 'zoneId') || null,
                    alertIds: createAlertIds,
                    ...(createAlertIds.length
                      ? {
                          contractorId: text(form, 'contractorId'),
                          workerIds: ids(form, 'workerIds'),
                          responsibilityReason: text(form, 'reason'),
                          initialAction: {
                            assignedTo: text(form, 'assignedTo'),
                            description: text(form, 'actionDescription'),
                            dueAt: deadline(form),
                          },
                        }
                      : {}),
                  };
                  mutation.mutate({
                    fingerprint: JSON.stringify(input),
                    file: createAlertIds.length ? undefined : initialFile,
                    onCommitted: (resource: IncidentDetailResponse) => {
                      setSelected(resource.id);
                      setMobileDetail(true);
                      setEditor(undefined);
                      setResultFile(undefined);
                      setInitialFile(undefined);
                      if (linkedCreate) void refreshSafetyInbox(cache, inboxScope);
                      p.onSourceConsumed?.(resource.id);
                    },
                    onConflict: () => {
                      void cache.invalidateQueries({
                        queryKey: [
                          'safety-workflow',
                          p.apiUrl,
                          p.scope,
                          p.siteId,
                          'occurrence-source',
                        ],
                      });
                    },
                    run: (commandId, signal) =>
                      p.client.createIncident(
                        p.token,
                        p.siteId,
                        { ...input, commandId },
                        { signal },
                        createAlertIds.length ? undefined : initialFile,
                      ),
                  });
                  return;
                }
                if (!current) return;
                if (editor.op === 'correct-responsibility')
                  command('correct-responsibility', {
                    expectedVersion: current.version,
                    contractorId: text(form, 'contractorId'),
                    workerIds: ids(form, 'workerIds'),
                    reason: text(form, 'reason'),
                    assignedTo: text(form, 'assignedTo'),
                    description: text(form, 'description'),
                    dueAt: deadline(form),
                  } as CorrectIncidentResponsibilityCommand);
                else if (editor.op === 'responsibility')
                  command('responsibility', {
                    expectedVersion: current.version,
                    contractorId: text(form, 'contractorId'),
                    workerIds: ids(form, 'workerIds'),
                    reason: text(form, 'reason'),
                  } as ConfirmIncidentResponsibilityCommand);
                else if (editor.op === 'transfer' && action)
                  command(
                    'transfer',
                    {
                      expectedVersion: action.version,
                      assignedTo: text(form, 'assignedTo'),
                      reason: text(form, 'reason'),
                    } as TransferCorrectiveActionCommand,
                    action.id,
                  );
                else if (editor.op === 'link')
                  command(
                    'link',
                    {
                      expectedVersion: current.version,
                      alertIds: ids(form, 'alertIds'),
                    } as LinkIncidentAlertsCommand,
                    undefined,
                    undefined,
                    () => {
                      void cache.invalidateQueries({
                        queryKey: [
                          'safety-workflow',
                          p.apiUrl,
                          p.scope,
                          p.siteId,
                          'confirmed-alerts',
                        ],
                      });
                      void detail.refetch();
                    },
                  );
                else if (editor.op === 'assign' || editor.op === 'reopen')
                  command(editor.op, {
                    expectedVersion: current.version,
                    assignedTo: text(form, 'assignedTo'),
                    description: text(form, 'description'),
                    dueAt: deadline(form),
                    ...(editor.op === 'reopen' ? { reason: text(form, 'reason') } : {}),
                  } as AssignCorrectiveActionCommand | ReopenIncidentCommand);
                else if (action && editor.op === 'submit')
                  command(
                    'submit',
                    {
                      expectedVersion: action.version,
                      resultDescription: text(form, 'resultDescription'),
                    } as SubmitSafetyResultCommand,
                    action.id,
                    resultFile,
                  );
                else if (action && editor.op === 'review')
                  command(
                    'review',
                    {
                      expectedVersion: action.version,
                      submissionId: editor.submissionId!,
                      decision: text(form, 'decision') as ReviewSubmissionCommand['decision'],
                      reason: text(form, 'reason'),
                    } as ReviewSubmissionCommand,
                    action.id,
                  );
              }}
            >
              {editor.op === 'create' && (
                <>
                  {linkedCreate && (
                    <h3 className="font-semibold">{tr('incidentCreate.details')}</h3>
                  )}
                  {(!linkedCreate || occurrence.alerts.length === createAlertIds.length) && (
                    <>
                      <Field
                        name="title"
                        label={tr('common.title')}
                        required
                        maxLength={200}
                        defaultValue={draft.title}
                      />
                      {linkedCreate && (
                        <div className="space-y-2">
                          <ul className="divide-y rounded-lg border">
                            {draft.findings.map((line) => (
                              <li className="px-3 py-2 text-sm font-medium" key={line}>
                                {line}
                              </li>
                            ))}
                          </ul>
                          {!occurrence.sourcesUnavailable && !!pendingReviews.length && (
                            <p className="text-sm">{tr('incidentCreate.pending')}</p>
                          )}
                        </div>
                      )}
                      <Field
                        name="description"
                        label={linkedCreate ? tr('incidentCreate.notes') : tr('common.description')}
                        required={!linkedCreate}
                        maxLength={linkedCreate ? 9998 - findingList.length : 10000}
                        type="textarea"
                      />
                    </>
                  )}
                  <FormField name="severity" label={tr('common.severity')} required>
                    <SmartNativeSelect className={fieldClass} name="severity">
                      {['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((s) => (
                        <option key={s} value={s}>
                          {label(s)}
                        </option>
                      ))}
                    </SmartNativeSelect>
                  </FormField>
                  <IncidentOccurrenceFields p={p} source={occurrence} />
                  {!createAlertIds.length && (
                    <ResultFields
                      key="initial-photo"
                      includeResult={false}
                      onFileChange={setInitialFile}
                    />
                  )}
                  {createAlertIds.length > 0 && (
                    <ResponsibilityFields
                      p={p}
                      handover
                      creating
                      alerts={occurrence.alerts}
                      suggestedWorkerId={p.suggestedWorkerId}
                    />
                  )}
                </>
              )}
              {(editor.op === 'responsibility' || editor.op === 'correct-responsibility') &&
                current && (
                  <ResponsibilityFields
                    p={p}
                    incident={current}
                    handover={editor.op === 'correct-responsibility'}
                  />
                )}
              {editor.op === 'transfer' && current && (
                <>
                  <Assignee
                    p={p}
                    role="CONTRACTOR_REPRESENTATIVE"
                    contractorId={current.contractorId ?? undefined}
                  />
                  <Field
                    name="reason"
                    label={tr('common.transfer_reason')}
                    type="textarea"
                    required
                    maxLength={2000}
                  />
                  <p className="text-sm">
                    {tr(
                      'incident_view.the_action_returns_to_assigned_earlier_submissions_and_reviews_are_preserved',
                    )}
                  </p>
                </>
              )}
              {editor.op === 'link' && <ConfirmedAlerts p={p} />}
              {(editor.op === 'assign' || editor.op === 'reopen') && (
                <>
                  {editor.op === 'reopen' && (
                    <Field
                      name="reason"
                      label={tr('common.reopening_reason')}
                      type="textarea"
                      required
                    />
                  )}
                  <Assignee
                    p={p}
                    role="CONTRACTOR_REPRESENTATIVE"
                    contractorId={current?.contractorId ?? undefined}
                  />
                  <Field
                    name="description"
                    label={tr('common.handling_request')}
                    type="textarea"
                    required
                  />
                  <Field name="dueAt" label={tr('safetyForm.deadline')} type="datetime-local" />
                </>
              )}
              {editor.op === 'submit' && <ResultFields onFileChange={setResultFile} />}
              {editor.op === 'review' && (
                <>
                  <FormField name="decision" label={tr('incident_view.review_decision')} required>
                    <SmartNativeSelect
                      className={fieldClass}
                      name="decision"
                      required
                      defaultValue={editor.decision ?? 'APPROVED'}
                    >
                      <option value="APPROVED">
                        {tr('incident_view.verify_and_close_action')}
                      </option>
                      <option value="REJECTED">{tr('incident_view.return_for_rework')}</option>
                    </SmartNativeSelect>
                  </FormField>
                  <Field
                    name="reason"
                    label={tr('common.recording_note')}
                    type="textarea"
                    required
                    maxLength={2000}
                  />
                </>
              )}
            </CommandForm>
          )}
        </Dialog>
      )}
    </div>
  );
}
function Action({
  p,
  incident,
  action,
  pending,
  checkedAt,
  command,
  open,
  footer,
  selected,
  onSelect,
}: {
  footer?: HTMLElement | null;
  selected?: boolean;
  onSelect?: () => void;
  p: WorkflowProps;
  incident: IncidentDetailResponse;
  action: CorrectiveActionResponse;
  pending: boolean;
  checkedAt: number;
  command: (op: 'start', input: WithoutCommandId<VersionCommand>, actionId: string) => void;
  open: (editor: Editor) => void;
}) {
  useTranslation();

  const mine =
    !action.supersededAt &&
    hasRole(p, 'CONTRACTOR_REPRESENTATIVE') &&
    action.assignedTo === p.user.id;
  const waiting = action.supersededAt
      ? []
      : action.submissions.filter((s) => s.status === 'PENDING'),
    history = action.submissions.filter((s) => action.supersededAt || s.status !== 'PENDING');
  const result = (submission: CorrectiveActionResponse['submissions'][number]) => (
    <section
      key={submission.id}
      className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface-bone)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge value={submission.status} />
        <time className="text-xs text-[var(--text-secondary)]">
          {tr('common.submitted_value', { value1: date(submission.submittedAt) })}
        </time>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{submission.resultDescription}</p>
      <p className="text-xs">
        {tr('common.reported_by_value', {
          value1: submission.submittedByName ?? tr('common.account_unavailable'),
        })}
      </p>
      {submission.reviewedBy && (
        <p className="text-xs">
          {tr('common.recorded_by_value', {
            value1: submission.reviewedByName ?? tr('common.account_unavailable'),
          })}
        </p>
      )}
      {submission.reviewNote && (
        <p className="text-sm">
          {tr('incident_view.review_value_value', {
            value1: submission.reviewNote,
            value2: date(submission.reviewedAt),
          })}
        </p>
      )}
      {submission.evidence && (
        <Evidence p={p} type="incidents" id={incident.id} evidenceId={submission.evidence.id} />
      )}
      {!action.supersededAt &&
        hasRole(p, 'SAFETY_OFFICER') &&
        action.status === 'SUBMITTED' &&
        incident.status !== 'CLOSED' &&
        submission.status === 'PENDING' &&
        submission.submittedBy !== p.user.id && (
          <ActionControl footer={footer}>
            <>
              <button
                className={primaryClass}
                disabled={pending}
                onClick={() =>
                  open({
                    op: 'review',
                    actionId: action.id,
                    submissionId: submission.id,
                    decision: 'APPROVED',
                  })
                }
              >
                {tr('safetyUi.approveResult')}
              </button>
              <button
                className={buttonClass}
                disabled={pending}
                onClick={() =>
                  open({
                    op: 'review',
                    actionId: action.id,
                    submissionId: submission.id,
                    decision: 'REJECTED',
                  })
                }
              >
                {tr('safetyUi.returnResult')}
              </button>
            </>
          </ActionControl>
        )}
    </section>
  );
  return (
    <article
      id={'action-' + action.id}
      className={cardClass + (selected ? ' ring-1 ring-[var(--accent)]' : '')}
    >
      <p className="text-xs font-semibold text-[var(--text-secondary)]">
        {tr('safetyUi.handoverNumber', {
          number: incident.actions.findIndex((item) => item.id === action.id) + 1,
        })}
      </p>
      {action.supersededAt && (
        <p className="text-sm font-semibold">
          {tr('common.superseded_handover')} {date(action.supersededAt)}
          <br />
          {action.supersededReason}
        </p>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h4 className="min-w-0 break-words font-semibold">
          <button type="button" className="text-left" aria-pressed={selected} onClick={onSelect}>
            {action.description}
          </button>
        </h4>
        <StatusBadge value={action.status} />
      </div>
      <p className="text-xs text-[var(--text-secondary)]">
        {tr('incident_view.value_deadline_value', {
          value1: action.assignedToName ?? tr('common.account_unavailable'),
          value2: date(action.dueAt),
        })}
      </p>
      {action.dueAt &&
        new Date(action.dueAt).getTime() < checkedAt &&
        action.status !== 'CLOSED' && (
          <p className="text-xs font-semibold text-[var(--semantic-red-text)]">
            {tr('common.past_deadline')}
          </p>
        )}
      {!action.supersededAt &&
        hasRole(p, 'SAFETY_OFFICER') &&
        incident.status !== 'CLOSED' &&
        action.status !== 'CLOSED' && (
          <div className="space-y-2">
            <ActionControl footer={footer}>
              <button
                className={buttonClass}
                disabled={pending || !incident.contractorId || waiting.length > 0}
                onClick={() => open({ op: 'transfer', actionId: action.id })}
              >
                {tr('common.transfer_action')}
              </button>
            </ActionControl>
            {waiting.length > 0 && (
              <p className="text-xs">
                {tr('incident_view.review_the_pending_result_before_transferring_this_action')}
              </p>
            )}
          </div>
        )}
      {mine && action.status === 'ASSIGNED' && (
        <ActionControl footer={footer}>
          <button
            className={primaryClass}
            disabled={pending}
            onClick={() => command('start', { expectedVersion: action.version }, action.id)}
          >
            {tr('common.start_handling')}
          </button>
        </ActionControl>
      )}
      {mine && action.status === 'IN_PROGRESS' && (
        <ActionControl footer={footer}>
          <button
            className={primaryClass}
            disabled={pending}
            onClick={() => open({ op: 'submit', actionId: action.id })}
          >
            {tr('common.report_handling_outcome')}
          </button>
        </ActionControl>
      )}
      {waiting.length > 0 && (
        <div className="space-y-3">
          <h5 className="text-sm font-bold">{tr('common.awaiting_safety_recording')}</h5>
          {waiting.map(result)}
        </div>
      )}
      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">
            {tr('common.submission_history_value', { value1: history.length })}
          </summary>
          <div className="mt-3 space-y-3">{history.map(result)}</div>
        </details>
      )}
    </article>
  );
}

function ActionControl({ footer, children }: { footer?: HTMLElement | null; children: ReactNode }) {
  return footer ? createPortal(children, footer) : children;
}

function SourceAlert({
  position,
  p,
  incidentId,
  alertId,
}: {
  position: number;
  p: WorkflowProps;
  incidentId: string;
  alertId: string;
}) {
  useTranslation();

  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: [
      'safety-workflow',
      p.apiUrl,
      p.scope,
      p.siteId,
      'incident-alert',
      incidentId,
      alertId,
    ],
    queryFn: ({ signal }) =>
      p.client.getIncidentAlert(p.token, p.siteId, incidentId, alertId, { signal }),
    enabled: open,
    retry: false,
  });
  return (
    <section className="space-y-2">
      <button className={buttonClass} onClick={() => setOpen(!open)}>
        {tr('safetyUi.sourceAlert', { number: position })}
      </button>
      {open && (
        <>
          <RequestError error={query.error} retry={() => void query.refetch()} />
          {query.isPending && <p>{tr('common.loading_source_evidence')}</p>}
          {query.data && (
            <>
              <p>
                {tr('incident_view.value_value_value_observations', {
                  value1: label(query.data.alertType),
                  value2: label(query.data.status),
                  value3: query.data.detectionCount,
                })}
              </p>
              {query.data.detections.map((d) =>
                d.evidence.map((e) => (
                  <CameraPhoto
                    key={d.eventId + ':' + e.index}
                    p={p}
                    incidentId={incidentId}
                    alert={query.data!}
                    eventId={d.eventId}
                    index={e.index}
                  />
                )),
              )}
              {query.data.reviews.map((r) => (
                <p key={r.id}>
                  {label(r.toStatus)}: {r.reason} · {date(r.createdAt)}
                </p>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}
function CameraPhoto({
  p,
  incidentId,
  alert,
  eventId,
  index,
}: {
  p: WorkflowProps;
  incidentId: string;
  alert: SafetyAlertDetailResponse;
  eventId: string;
  index: number;
}) {
  useTranslation();

  const query = useQuery({
    queryKey: [
      'safety-workflow',
      p.apiUrl,
      p.scope,
      p.siteId,
      'camera-evidence',
      incidentId,
      alert.id,
      eventId,
      index,
    ],
    queryFn: ({ signal }) =>
      p.client.getIncidentAlertEvidence(p.token, p.siteId, incidentId, alert.id, eventId, index, {
        signal,
      }),
    retry: false,
  });
  return (
    <>
      <RequestError error={query.error} retry={() => void query.refetch()} />
      {query.data && <BlobImage blob={query.data} alt={tr('common.original_camera_observation')} />}
    </>
  );
}

function IncidentHandoverForm({
  p,
  incident,
  disabled,
  onDone,
  onPendingChange,
}: {
  p: WorkflowProps;
  incident: IncidentDetailResponse;
  disabled: boolean;
  onDone: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const cache = useQueryClient();
  const captureTarget = useWorkflowTarget(
    JSON.stringify([p.apiUrl, p.scope, p.siteId, p.token, incident.id]),
  );
  const [confirmed, setConfirmed] = useState(false);
  const confirmationAttempt = useRef<
    | {
        input: WithoutCommandId<ConfirmIncidentResponsibilityCommand>;
        assignment?: Omit<WithoutCommandId<AssignCorrectiveActionCommand>, 'expectedVersion'>;
      }
    | undefined
  >(undefined);
  const assignmentAttempt = useRef<WithoutCommandId<AssignCorrectiveActionCommand> | undefined>(
    undefined,
  );
  const assignment = useWorkflowCommand<IncidentDetailResponse>(p);
  const confirmation = useWorkflowCommand<IncidentDetailResponse>(p);
  const pending = assignment.isPending || confirmation.isPending;
  useEffect(() => {
    onPendingChange(pending);
    return () => onPendingChange(false);
  }, [pending, onPendingChange]);
  const uncertain = (error: unknown) =>
    error instanceof ApiError && (!error.status || error.status >= 500);
  const confirmationUncertain = uncertain(confirmation.error);
  const assignmentUncertain = uncertain(assignment.error);
  const error = confirmation.error ?? assignment.error;
  const commit = (resource: IncidentDetailResponse) => {
    cache.setQueryData(
      ['safety-workflow', p.apiUrl, p.scope, p.siteId, 'incident', incident.id],
      resource,
    );
  };
  const assign = (
    input: WithoutCommandId<AssignCorrectiveActionCommand>,
    isCurrent: () => boolean,
  ) => {
    assignmentAttempt.current = input;
    assignment.mutate({
      fingerprint: JSON.stringify({ id: incident.id, operation: 'assign', input }),
      run: (commandId, signal) =>
        p.client.incidentCommand(
          p.token,
          p.siteId,
          incident.id,
          'assign',
          { ...input, commandId },
          undefined,
          undefined,
          { signal },
        ),
      onCommitted: (resource) => {
        if (!isCurrent() || resource.id !== incident.id) return;
        commit(resource);
        onDone();
      },
    });
  };
  return (
    <CommandForm
      error={error}
      pending={pending}
      disabled={disabled}
      label={
        confirmationUncertain
          ? tr('workflowUi.retryConfirmation')
          : confirmed
            ? tr('incident_view.hand_over_to_contractor')
            : tr('workflowUi.confirmHandover')
      }
      secondaryAction={
        !confirmed &&
        !confirmationUncertain && (
          <button
            type="submit"
            name="responsibilityOnly"
            value="true"
            formNoValidate
            className={buttonClass}
          >
            {tr('workflowUi.onlyResponsibility')}
          </button>
        )
      }
      onSubmit={(form) => {
        if (disabled || pending) return;
        const isCurrent = captureTarget();
        if (confirmed) {
          const input =
            assignmentUncertain && assignmentAttempt.current
              ? assignmentAttempt.current
              : {
                  expectedVersion: incident.version,
                  assignedTo: text(form, 'assignedTo'),
                  description: text(form, 'actionDescription'),
                  dueAt: deadline(form),
                };
          assign(input, isCurrent);
          return;
        }
        const only = text(form, 'responsibilityOnly') === 'true';
        const attempt =
          confirmationUncertain && confirmationAttempt.current
            ? confirmationAttempt.current
            : {
                input: {
                  expectedVersion: incident.version,
                  contractorId: text(form, 'contractorId'),
                  workerIds: ids(form, 'workerIds'),
                  reason: text(form, 'reason'),
                },
                ...(only
                  ? {}
                  : {
                      assignment: {
                        assignedTo: text(form, 'assignedTo'),
                        description: text(form, 'actionDescription'),
                        dueAt: deadline(form),
                      },
                    }),
              };
        if (!attempt.input.contractorId || !attempt.input.reason.trim())
          throw new Error(tr('workflowUi.responsibilityRequired'));
        confirmationAttempt.current = attempt;
        confirmation.mutate({
          feedback: only,
          fingerprint: JSON.stringify({
            id: incident.id,
            operation: 'responsibility',
            input: attempt.input,
          }),
          run: (commandId, signal) =>
            p.client.incidentCommand(
              p.token,
              p.siteId,
              incident.id,
              'responsibility',
              { ...attempt.input, commandId },
              undefined,
              undefined,
              { signal },
            ),
          onCommitted: (resource) => {
            if (!isCurrent() || resource.id !== incident.id) return;
            commit(resource);
            if (!attempt.assignment) {
              onDone();
              return;
            }
            setConfirmed(true);
            assign({ ...attempt.assignment, expectedVersion: resource.version }, isCurrent);
          },
        });
      }}
    >
      {confirmed && assignment.isError && (
        <p role="status" className="rounded-lg bg-[var(--semantic-amber-bg)] p-3 text-sm">
          {tr('workflowUi.partialHandover')}
        </p>
      )}
      {(confirmationUncertain || assignmentUncertain) && (
        <p className="text-sm">{tr('workflowUi.retrySameRequest')}</p>
      )}
      <ResponsibilityFields
        p={p}
        incident={incident}
        handover
        creating
        responsibilityLocked={confirmed || confirmationUncertain}
        handoverLocked={confirmationUncertain || assignmentUncertain}
      />
    </CommandForm>
  );
}

function ResponsibilityFields({
  p,
  alerts = [],
  suggestedWorkerId,
  incident,
  handover = false,
  creating = false,
  responsibilityLocked = false,
  handoverLocked = false,
}: {
  p: WorkflowProps;
  incident?: IncidentDetailResponse;
  handover?: boolean;
  creating?: boolean;
  alerts?: SafetyAlertDetailResponse[];
  suggestedWorkerId?: string;
  responsibilityLocked?: boolean;
  handoverLocked?: boolean;
}) {
  useTranslation();

  const [contractorId, setContractorId] = useState(incident?.contractorId ?? '');
  const [contractorOffset, setContractorOffset] = useState(0);
  const workers = useIncidentWorkers(
    p,
    contractorId,
    alerts,
    incident?.workerIds ?? [],
    suggestedWorkerId,
  );
  const contractors = useQuery({
    queryKey: ['safety-workflow', p.apiUrl, p.scope, p.siteId, 'contractors', contractorOffset],
    queryFn: ({ signal }) =>
      p.client.listSafetyContractors(
        p.token,
        p.siteId,
        { offset: contractorOffset, limit: 20 },
        { signal },
      ),
    retry: false,
  });
  return (
    <>
      {alerts.length > 0 && (
        <h3 className="border-t border-[var(--border)] pt-4 font-semibold">
          {tr('incidentCreate.responsibility')}
        </h3>
      )}
      <fieldset className="contents" disabled={responsibilityLocked}>
        <FormField name="contractorId" label={tr('common.responsible_contractor')} required>
          <SmartNativeSelect
            className={fieldClass}
            name="contractorId"
            required
            value={contractorId}
            onChange={(e) => {
              setContractorId(e.target.value);
              workers.reset();
            }}
          >
            <option value="">
              {tr('incident_view.choose_a_contractor_participating_in_this_site')}
            </option>
            {contractorId && !contractors.data?.items.some((c) => c.id === contractorId) && (
              <option value={contractorId}>{tr('common.current_confirmed_contractor')}</option>
            )}
            {contractors.data?.items.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SmartNativeSelect>
        </FormField>
        {contractors.isPending && <p>{tr('common.loading_contractors')}</p>}
        <RequestError error={contractors.error} retry={() => void contractors.refetch()} />
        {contractors.data && contractors.data.total > 20 && (
          <Pager
            offset={contractorOffset}
            total={contractors.data.total}
            onChange={setContractorOffset}
          />
        )}
        {contractorId && (
          <fieldset className="space-y-2">
            <legend className="w-full text-sm font-semibold">
              {tr(alerts.length ? 'incidentCreate.workers' : 'safetyForm.workers')}
              <span className="float-right text-xs font-normal">
                {tr('common.value_selected', {
                  value1: workers.chosen.length + workers.verified.size,
                })}
              </span>
            </legend>
            {!alerts.length && (
              <p className="text-sm">
                {tr(
                  'incident_view.select_only_workers_you_have_verified_leave_empty_when_identity_is_unknown_camera',
                )}
              </p>
            )}
            {workers.suggested.size > 0 && (
              <p className="text-sm">{tr('incidentCreate.checkWorkers')}</p>
            )}
            {workers.loading && !workers.error && <p>{tr('common.loading_workers')}</p>}
            <RequestError error={workers.error} retry={workers.retry} />
            {Array.from(workers.verified.values(), (w) => (
              <label key={w.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked disabled />
                {w.displayName} · {w.contractorName}
                <span className="text-xs font-semibold">{tr('incidentCreate.verified')}</span>
              </label>
            ))}
            {workers.wrongContractor && <p role="alert">{tr('incidentCreate.wrongContractor')}</p>}
            {workers.items.map((w) => (
              <label key={w.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={workers.chosen.includes(w.id)}
                  onChange={(e) => workers.toggle(w.id, e.target.checked)}
                />
                {w.displayName} · {w.externalId}
                {workers.suggested.has(w.id) && (
                  <span className="rounded bg-[var(--semantic-amber-bg)] px-2 py-1 text-xs font-semibold">
                    {tr('incidentCreate.suggested')}
                  </span>
                )}
              </label>
            ))}
            {!workers.loading && !workers.error && !workers.total && !workers.verified.size && (
              <p>
                {tr(
                  'incident_view.no_active_workers_registered_for_this_contractor_identity_may_remain_unknown',
                )}
              </p>
            )}
            {workers.total > 20 && (
              <Pager offset={workers.offset} total={workers.total} onChange={workers.setOffset} />
            )}
          </fieldset>
        )}
        <input
          type="hidden"
          name="workerIds"
          value={workers.chosen.join(',')}
          disabled={
            alerts.length > 0 && (workers.wrongContractor || workers.loading || !!workers.error)
          }
        />
        <Field
          name="reason"
          label={
            handover && !creating
              ? tr('common.correction_reason')
              : tr('incidentCreate.responsibilityReason')
          }
          hint={alerts.length ? undefined : tr('incidentCreate.responsibilityHint')}
          type="textarea"
          required
          maxLength={2000}
        />
      </fieldset>
      {handover && (
        <fieldset className="contents" disabled={handoverLocked}>
          {alerts.length > 0 && (
            <h3 className="border-t border-[var(--border)] pt-4 font-semibold">
              {tr('incidentCreate.action')}
            </h3>
          )}
          <Assignee
            key={contractorId}
            p={p}
            role="CONTRACTOR_REPRESENTATIVE"
            contractorId={contractorId || undefined}
            disabled={!contractorId}
          />
          <Field
            name={creating ? 'actionDescription' : 'description'}
            label={tr('common.handling_request')}
            type="textarea"
            required
          />
          <Field name="dueAt" label={tr('safetyForm.deadline')} type="datetime-local" />
          {!creating && (
            <p className="text-sm">
              {tr(
                'incident_view.previous_handovers_and_reports_are_preserved_for_safety_the_previous_contractor_lo',
              )}
            </p>
          )}
        </fieldset>
      )}
    </>
  );
}
