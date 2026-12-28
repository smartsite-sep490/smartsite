import { canonicalSubtype } from '../safety/incident-draft';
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
  MAX_MULTI_ALERT_IDS,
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
type DraftDecision = Omit<Decision, 'commandId'>;
type DraftItem = {
  decision: DraftDecision;
  alertKey: string;
  isPpe: boolean;
  isZone: boolean;
};
const isPpeFinding = (f: SubjectFindingItem) =>
  f.alertType === 'PPE_VIOLATION' ||
  (!f.alertType && canonicalSubtype(f.candidateSubtype).startsWith('PPE_'));
const isZoneFinding = (f: SubjectFindingItem) =>
  f.alertType === 'RESTRICTED_ZONE_INTRUSION' ||
  (!f.alertType && canonicalSubtype(f.candidateSubtype).startsWith('ZONE_ENTRY_'));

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
  const [draft, setDraft] = useState<DraftItem[]>();
  const [outcome, setOutcome] = useState('');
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
    setOutcome('');
    requestRef.current = null;
  }

  const review = useMutation({
    mutationKey,
    mutationFn: (command: SafetyEpisodeReviewCommand) =>
      client.reviewSafetyEpisode(token, siteId, episodeId, command),
    onSuccess: async ({ findings: savedFindings }) => {
      await queryClient.cancelQueries({ queryKey: findingsKey, exact: true });
      const results = new Map(
        savedFindings.map((finding) => [finding.alertId.trim().toLowerCase(), finding]),
      );
      queryClient.setQueryData<SubjectFindings>(
        findingsKey,
        (current) =>
          current && {
            ...current,
            findings: current.findings.map((finding) => ({
              ...finding,
              ...results.get(finding.alertId.trim().toLowerCase()),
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
    t('ppeNotifications.' + canonicalSubtype(finding.candidateSubtype), {
      defaultValue: localizedLabel(finding.candidateSubtype),
    });
  const normalizedFindings: { finding: SubjectFindingItem; key: string; selectable: boolean }[] =
    [];
  const seenByKey = new Map<string, number>();
  let hasUnavailableLinkStatus = false;
  let hasIncompleteFindingData = false;

  for (let i = 0; i < findings.length; i += 1) {
    const raw = findings[i]!;
    const alertId = raw.alertId.trim();
    const reviewableStatus = raw.status === 'PENDING_REVIEW' || raw.status === 'CONFIRMED';
    if (!alertId) {
      if (reviewableStatus) hasIncompleteFindingData = true;
      normalizedFindings.push({ finding: raw, key: `invalid-${i}`, selectable: false });
      continue;
    }
    const key = alertId.toLowerCase();
    const existingIndex = seenByKey.get(key);
    if (existingIndex !== undefined) {
      const existing = normalizedFindings[existingIndex]!;
      const same =
        existing.finding.status === raw.status &&
        existing.finding.alertRevision === raw.alertRevision &&
        existing.finding.incidentId === raw.incidentId &&
        existing.finding.alertType === raw.alertType &&
        existing.finding.candidateSubtype === raw.candidateSubtype;
      if (!same) {
        existing.selectable = false;
        if (
          reviewableStatus ||
          existing.finding.status === 'PENDING_REVIEW' ||
          existing.finding.status === 'CONFIRMED'
        ) {
          hasIncompleteFindingData = true;
        }
      }
      continue;
    }
    const finding = alertId === raw.alertId ? raw : { ...raw, alertId };
    if (reviewableStatus && finding.incidentId === undefined) {
      hasUnavailableLinkStatus = true;
    }
    const selectable = reviewableStatus && finding.incidentId === null;
    seenByKey.set(key, normalizedFindings.length);
    normalizedFindings.push({ finding, key, selectable });
  }

  const available = normalizedFindings
    .filter((entry) => entry.selectable)
    .map((entry) => entry.finding);
  const selected = available.filter((f) => !excludedIds.has(f.alertId.toLowerCase()));
  const selectedIds = selected.map((f) => f.alertId);
  const selectedKeySet = new Set(selected.map((f) => f.alertId.toLowerCase()));
  const draftKeySet = draft ? new Set(draft.map((item) => item.alertKey)) : null;
  const batchTooLarge = selected.length > MAX_SAFETY_EPISODE_REVIEW_DECISIONS;
  const canReview =
    selected.length > 0 &&
    !batchTooLarge &&
    selected.every((f) => Number.isInteger(f.alertRevision) && f.alertRevision! >= 0);
  const busy = isSaving || refreshing;
  const incidentHref =
    !busy && selected.length <= MAX_MULTI_ALERT_IDS
      ? buildMultiAlertIncidentHref(siteId, selectedIds)
      : null;
  const hasPending = selected.some((f) => f.status === 'PENDING_REVIEW');
  const hasConfirmed = selected.some((f) => f.status === 'CONFIRMED');
  const onsite = draft?.[0]?.decision.targetStatus === 'CLOSED';
  const allowPpeOutcome = Boolean(draft?.length && draft.every((item) => item.isPpe));
  const allowZoneOutcome = Boolean(draft?.length && draft.every((item) => item.isZone));
  const activeOutcome =
    outcome === 'reminded' ||
    outcome === 'other' ||
    (outcome === 'ppe' && allowPpeOutcome) ||
    (outcome === 'zone' && allowZoneOutcome)
      ? outcome
      : '';
  const custom = !onsite || activeOutcome === 'other';
  const trimmedReason = custom
    ? reason.trim()
    : [activeOutcome && tSafety('caseReview.' + activeOutcome), reason.trim()]
        .filter(Boolean)
        .join(' — ');
  const readyToSave =
    Boolean(draft?.length) &&
    (!onsite || Boolean(activeOutcome)) &&
    trimmedReason.length >= 5 &&
    trimmedReason.length <= 1000;
  const showingMissingRevision = Boolean(
    !draft && available.length > 0 && selected.length > 0 && !canReview && !batchTooLarge,
  );

  function startReview(targetStatus: 'CLOSED' | 'DISMISSED') {
    if (busy || !canReview || (targetStatus === 'DISMISSED' && hasConfirmed)) return;
    const items: DraftItem[] = selected.map((f) => ({
      decision: {
        alertId: f.alertId,
        expectedRevision: f.alertRevision!,
        targetStatus,
      },
      alertKey: f.alertId.toLowerCase(),
      isPpe: isPpeFinding(f),
      isZone: isZoneFinding(f),
    }));
    setMessage(undefined);
    setOutcome('');
    setReason('');
    requestRef.current = null;
    setDraft(items);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !readyToSave || busy || sendingRef.current) return;
    const decisions = draft.map((item) => item.decision);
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
            items: normalizedFindings.filter(({ finding }) => !isZoneFinding(finding)),
            context: null,
          },
          {
            title: 'frameInbox.areaAccessSection',
            items: normalizedFindings.filter(({ finding }) => isZoneFinding(finding)),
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
                    {items.map((entry) => {
                      const { finding } = entry;
                      const label = labelFor(finding);
                      const resolved = finding.status === 'CLOSED' && finding.incidentId === null;
                      const linkedIncident = finding.incidentId
                        ? buildLinkedIncidentHref(siteId, finding.incidentId)
                        : null;
                      return (
                        <li
                          key={entry.key}
                          className="flex flex-wrap items-center gap-2 py-2 text-sm"
                        >
                          {entry.selectable && (
                            <input
                              type="checkbox"
                              aria-label={tSafety('caseReview.select', {
                                label,
                              })}
                              disabled={!!draft || busy}
                              checked={
                                draftKeySet
                                  ? draftKeySet.has(entry.key)
                                  : selectedKeySet.has(entry.key)
                              }
                              className="h-4 w-4 accent-teal-800"
                              onChange={(event) => {
                                const checked = event.currentTarget.checked;
                                setExcludedIds((previous) => {
                                  const next = new Set(previous);
                                  if (checked) next.delete(entry.key);
                                  else next.add(entry.key);
                                  return next;
                                });
                              }}
                            />
                          )}
                          <span className="mr-auto font-medium text-slate-900">{label}</span>
                          <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">
                            {resolved
                              ? tSafety('caseReview.onsite')
                              : localizedLabel(finding.status)}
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
      {!draft && hasUnavailableLinkStatus && (
        <p role="status" className="text-sm text-amber-900">
          {tSafety('unifiedInbox.reasonLinkUnavailable')}
        </p>
      )}
      {!draft && hasIncompleteFindingData && !showingMissingRevision && (
        <p role="status" className="text-sm text-amber-900">
          {tSafety('caseReview.missingRevision')}
        </p>
      )}
      {!draft && available.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {!selected.length && (
            <p className="text-sm">{tSafety('unifiedInbox.selectAtLeastOneFinding')}</p>
          )}
          {!!selected.length && !canReview && (
            <p className="text-sm text-amber-900">
              {tSafety(batchTooLarge ? 'caseReview.tooMany' : 'caseReview.missingRevision')}
            </p>
          )}
          {selected.length > MAX_MULTI_ALERT_IDS && (
            <p className="text-sm">{tSafety('caseReview.limit', { count: MAX_MULTI_ALERT_IDS })}</p>
          )}
          {hasPending && hasConfirmed && (
            <p className="w-full text-sm text-slate-600">{tSafety('caseReview.pendingOnly')}</p>
          )}
          {hasPending && (
            <button
              type="button"
              disabled={busy || !canReview || hasConfirmed}
              className={secondaryButton}
              onClick={() => startReview('DISMISSED')}
            >
              {tSafety('caseReview.dismiss')}
            </button>
          )}
          <button
            type="button"
            disabled={busy || !canReview}
            className={secondaryButton}
            onClick={() => startReview('CLOSED')}
          >
            {tSafety('caseReview.onsite')}
          </button>
          {incidentHref && (canReview || !hasPending) && (
            <Link
              to={incidentHref}
              state={
                suggestedWorkerId && selected.some(isPpeFinding)
                  ? { incidentHref, suggestedWorkerId }
                  : undefined
              }
              className={primaryButton}
            >
              {tSafety('caseReview.createIncident', { count: selectedIds.length })}
            </Link>
          )}
        </div>
      )}
      {draft && (
        <form onSubmit={submit} className="rounded-lg border border-slate-200 bg-white p-3">
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <legend className="font-semibold">
              {tSafety(onsite ? 'caseReview.onsite' : 'caseReview.dismiss')} ({draft.length})
            </legend>
            {onsite && (
              <label className="block text-sm">
                {tSafety('caseReview.outcome')}
                <select
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2"
                  value={activeOutcome}
                  onChange={(e) => setOutcome(e.target.value)}
                >
                  <option value="">{tSafety('caseReview.choose')}</option>
                  <option value="reminded">{tSafety('caseReview.reminded')}</option>
                  {allowPpeOutcome && <option value="ppe">{tSafety('caseReview.ppe')}</option>}
                  {allowZoneOutcome && <option value="zone">{tSafety('caseReview.zone')}</option>}
                  <option value="other">{tSafety('caseReview.other')}</option>
                </select>
              </label>
            )}
            <label htmlFor={reasonId} className="block text-sm font-semibold text-slate-900">
              {tSafety(custom ? 'caseReview.reason' : 'caseReview.note')}
            </label>
            <textarea
              id={reasonId}
              required={custom}
              minLength={custom ? 5 : undefined}
              maxLength={custom ? 1000 : 900}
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
    </div>
  );
}
