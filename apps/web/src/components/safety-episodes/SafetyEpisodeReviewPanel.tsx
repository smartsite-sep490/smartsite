import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useIsMutating, useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { ApiError, type SmartSiteManagementClient } from '@smartsite/api-client';
import {
  MAX_SAFETY_EPISODE_REVIEW_DECISIONS,
  type SafetyEpisodeReviewCommand,
} from '@smartsite/contracts/safety-episodes';
import { useTranslation } from 'react-i18next';
import { localizedLabel } from '../../i18n/labels';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { refreshSafetyInbox } from './refresh-safety-inbox';
import {
  buildLinkedIncidentHref,
  buildMultiAlertIncidentHref,
  classifyEpisodeFindingForIncident,
  resolveSelectedEligibleAlertIds,
} from './tracked-episode-finding-link';

export interface SubjectFindingItem {
  alertId: string;
  alertType?: string;
  candidateSubtype: string;
  status: string;
  alertRevision?: number;
  incidentId?: string | null;
}

export interface SubjectFindings {
  findings: SubjectFindingItem[];
  contentRevision?: number;
}

type Decision = SafetyEpisodeReviewCommand['decisions'][number];
type DraftDecision = Omit<Decision, 'commandId' | 'targetStatus'> & {
  targetStatus: Decision['targetStatus'] | '';
};

const primaryButton =
  'rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50';
const secondaryButton =
  'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const siteAlertQueries = ['safety-alerts', 'safety-alert', 'safety-workflow'];

export function SafetyEpisodeReviewPanel({
  client,
  token,
  scope,
  siteId,
  episodeId,
  findings,
  findingsKey,
  suggestedWorkerId,
  refreshing,
  personNumber,
  onStartReview,
  areaAccess,
}: {
  client: Pick<SmartSiteManagementClient, 'reviewSafetyEpisode'>;
  token: string;
  scope: string;
  siteId: string;
  episodeId: string;
  findings: readonly SubjectFindingItem[];
  findingsKey: QueryKey;
  suggestedWorkerId?: string;
  refreshing: boolean;
  personNumber: number;
  onStartReview?: () => void;
  areaAccess?: ReactNode;
}) {
  const { t } = useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [draft, setDraft] = useState<{ mixed: boolean; decisions: DraftDecision[] }>();
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<'complete' | 'conflict' | 'error'>();
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const requestRef = useRef<{ fingerprint: string; command: SafetyEpisodeReviewCommand } | null>(
    null,
  );
  const sendingRef = useRef(false);
  const mutationKey = ['safety-episode-review', scope, siteId, episodeId];
  const isSaving = useIsMutating({ mutationKey, exact: true }) > 0;

  const refreshWorkspace = () =>
    Promise.all([
      refreshSafetyInbox(queryClient, scope),
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[3] === siteId && siteAlertQueries.includes(String(queryKey[0])),
      }),
    ]);

  function closeEditor() {
    setDraft(undefined);
    setReason('');
    requestRef.current = null;
  }

  const review = useMutation({
    mutationKey,
    mutationFn: (command: SafetyEpisodeReviewCommand) =>
      client.reviewSafetyEpisode(token, siteId, episodeId, command),
    onSuccess: async ({ findings: savedFindings }) => {
      await queryClient.cancelQueries({ queryKey: findingsKey, exact: true });
      const results = new Map(savedFindings.map((finding) => [finding.alertId, finding]));
      queryClient.setQueryData<SubjectFindings>(
        findingsKey,
        (current) =>
          current && {
            ...current,
            findings: current.findings.map((finding) => ({
              ...finding,
              ...results.get(finding.alertId),
            })),
          },
      );
      closeEditor();
      setMessage('complete');
      await refreshWorkspace();
    },
    onError: async (error) => {
      if (error instanceof ApiError && error.status === 409) {
        closeEditor();
        setMessage('conflict');
        await refreshWorkspace();
      } else {
        setMessage('error');
      }
    },
    onSettled: () => {
      sendingRef.current = false;
    },
  });

  const labelFor = (finding: SubjectFindingItem) =>
    t('ppeNotifications.' + finding.candidateSubtype, {
      defaultValue: localizedLabel(finding.candidateSubtype),
    });
  const pending = findings.filter((finding) => finding.status === 'PENDING_REVIEW');
  const batchTooLarge = pending.length > MAX_SAFETY_EPISODE_REVIEW_DECISIONS;
  const canReview =
    pending.length > 0 &&
    !batchTooLarge &&
    pending.every(
      ({ alertRevision }) =>
        typeof alertRevision === 'number' && Number.isInteger(alertRevision) && alertRevision >= 0,
    );
  const selectedIds = resolveSelectedEligibleAlertIds(findings, excludedIds);
  const incidentHref = buildMultiAlertIncidentHref(siteId, selectedIds);
  const reasonLength = reason.trim().length;
  const readyToSave =
    draft && draft.decisions.every((decision) => decision.targetStatus) && reasonLength >= 5;
  const busy = isSaving || refreshing;

  function startReview(targetStatus: DraftDecision['targetStatus']) {
    const decisions = pending.flatMap<DraftDecision>(({ alertId, alertRevision }) =>
      alertRevision === undefined
        ? []
        : [{ alertId, expectedRevision: alertRevision, targetStatus }],
    );
    setMessage(undefined);
    setDraft({ mixed: !targetStatus, decisions });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!readyToSave || busy || sendingRef.current) return;
    const decisions = draft.decisions.filter((decision): decision is Omit<Decision, 'commandId'> =>
      Boolean(decision.targetStatus),
    );
    const trimmedReason = reason.trim();
    const fingerprint = JSON.stringify([trimmedReason, decisions]);
    if (requestRef.current?.fingerprint !== fingerprint) {
      requestRef.current = {
        fingerprint,
        command: {
          reason: trimmedReason,
          decisions: decisions.map((decision) => ({ ...decision, commandId: crypto.randomUUID() })),
        },
      };
    }
    sendingRef.current = true;
    setMessage(undefined);
    onStartReview?.();
    review.mutate(requestRef.current.command);
  }

  return (
    <div className="space-y-3">
      <div
        data-testid={findings.length ? `frame-subject-findings-${personNumber}` : undefined}
        className="space-y-3"
      >
        {[
          {
            title: 'frameInbox.ppeSection',
            items: findings.filter((f) => f.alertType !== 'RESTRICTED_ZONE_INTRUSION'),
            context: null,
          },
          {
            title: 'frameInbox.areaAccessSection',
            items: findings.filter((f) => f.alertType === 'RESTRICTED_ZONE_INTRUSION'),
            context: areaAccess,
          },
        ].map(
          ({ title, items, context }) =>
            (items.length > 0 || context) && (
              <section key={title} aria-label={tSafety(title)} className="min-w-0 space-y-2">
                <h4 className="text-sm font-semibold text-slate-700">{tSafety(title)}</h4>
                {context}
                {items.length > 0 && (
                  <ul
                    aria-label={tSafety(title)}
                    className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white px-3"
                  >
                    {items.map((finding) => {
                      const label = labelFor(finding);
                      const eligibility = classifyEpisodeFindingForIncident(finding);
                      const linkedIncident = finding.incidentId
                        ? buildLinkedIncidentHref(siteId, finding.incidentId)
                        : null;
                      return (
                        <li
                          key={finding.alertId}
                          className="flex flex-wrap items-center gap-2 py-2 text-sm"
                        >
                          {eligibility.eligible && (
                            <input
                              type="checkbox"
                              aria-label={tSafety('unifiedInbox.selectFindingForIncident', {
                                label,
                              })}
                              checked={selectedIds.includes(eligibility.alertId)}
                              className="h-4 w-4 accent-teal-800"
                              onChange={(event) => {
                                const checked = event.currentTarget.checked;
                                const id = eligibility.alertId.toLowerCase();
                                setExcludedIds((previous) => {
                                  const next = new Set(previous);
                                  if (checked) next.delete(id);
                                  else next.add(id);
                                  return next;
                                });
                              }}
                            />
                          )}
                          <span className="mr-auto font-medium text-slate-900">{label}</span>
                          <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">
                            {localizedLabel(finding.status)}
                          </span>
                          {linkedIncident && (
                            <Link to={linkedIncident} className="text-xs font-semibold underline">
                              {tSafety('caseReview.linkedIncident')}
                            </Link>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ),
        )}
      </div>

      {message && (
        <p
          role={message === 'complete' ? 'status' : 'alert'}
          className={
            message === 'complete'
              ? 'rounded-lg bg-teal-50 px-3 py-2 text-sm text-teal-950'
              : 'rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950'
          }
        >
          {tSafety('caseReview.' + message)}
        </p>
      )}
      {!canReview && pending.length > 0 && (
        <p className="text-sm text-amber-900">
          {tSafety(batchTooLarge ? 'caseReview.tooMany' : 'caseReview.missingRevision')}
        </p>
      )}
      {canReview && !draft && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            className={primaryButton}
            onClick={() => startReview('CONFIRMED')}
          >
            {tSafety('caseReview.confirmAll', { count: pending.length })}
          </button>
          {pending.length > 1 ? (
            <button
              type="button"
              disabled={busy}
              className={secondaryButton}
              onClick={() => startReview('')}
            >
              {tSafety('caseReview.mixed')}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              className={secondaryButton}
              onClick={() => startReview('DISMISSED')}
            >
              {tSafety('caseReview.dismiss')}
            </button>
          )}
        </div>
      )}

      {draft && (
        <form onSubmit={submit} className="rounded-lg border border-slate-200 bg-white p-3">
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            {draft.mixed &&
              draft.decisions.map((decision) => {
                const finding = findings.find((item) => item.alertId === decision.alertId);
                return (
                  <label
                    key={decision.alertId}
                    className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium"
                  >
                    <span>{finding ? labelFor(finding) : decision.alertId}</span>
                    <select
                      value={decision.targetStatus}
                      className="rounded-md border border-slate-300 bg-white px-2 py-1.5"
                      onChange={(event) => {
                        const targetStatus = event.currentTarget
                          .value as DraftDecision['targetStatus'];
                        setDraft({
                          ...draft,
                          decisions: draft.decisions.map((item) =>
                            item.alertId === decision.alertId ? { ...item, targetStatus } : item,
                          ),
                        });
                      }}
                    >
                      <option value="">{tSafety('caseReview.choose')}</option>
                      <option value="CONFIRMED">{tSafety('caseReview.confirm')}</option>
                      <option value="DISMISSED">{tSafety('caseReview.dismiss')}</option>
                    </select>
                  </label>
                );
              })}
            <label htmlFor={reasonId} className="block text-sm font-semibold text-slate-900">
              {tSafety('caseReview.reason')}
            </label>
            <textarea
              id={reasonId}
              required
              minLength={5}
              maxLength={1000}
              rows={2}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              value={reason}
              onChange={(event) => setReason(event.currentTarget.value)}
            />
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={!readyToSave} className={primaryButton}>
                {tSafety('caseReview.save')}
              </button>
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  closeEditor();
                  setMessage(undefined);
                }}
              >
                {t('common.cancel')}
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {incidentHref && !draft && (
        <Link
          to={incidentHref}
          state={
            suggestedWorkerId &&
            selectedIds.some((id) =>
              findings.some((f) => f.alertId === id && f.alertType === 'PPE_VIOLATION'),
            )
              ? { incidentHref, suggestedWorkerId }
              : undefined
          }
          className="inline-flex rounded-lg bg-teal-800 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-900"
        >
          {tSafety('caseReview.createIncident', { count: selectedIds.length })}
        </Link>
      )}
    </div>
  );
}
