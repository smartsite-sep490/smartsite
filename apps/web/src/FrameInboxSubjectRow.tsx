import { usePpePersonLabel } from './components/safety-episodes/usePpePersonLabel';
import { parseSafetyFrameConfirmedIdentity } from '@smartsite/contracts/safety-episodes';
import { useContext, useEffect, useId, useState } from 'react';
import type { SafetyEpisodeReadResponse } from '@smartsite/contracts/safety-episodes';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '@smartsite/api-client';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconEye,
  IconHardHat,
} from './components/icons';
import {
  sanitizeSafetyFrameKey,
  sanitizeSafetyQueryId,
  sanitizeSafetyUuid,
} from './components/safety-episodes/safetyUrlParams';
import { useManagementClient } from './features/auth/auth-session';
import i18n from './i18n';
import { hasRegisteredFeatureKey } from './i18n/feature-catalog-registry';
import { localizedLabel } from './i18n/labels';
import { SAFETY_NAMESPACE } from './i18n/runtime';
import './components/safety-episodes/tracked-episode-workspace-catalog';
import { PersonPhoto, type FrameCase } from './FrameInboxMedia';
import { SafetyInboxContext } from './components/safety-episodes/safety-inbox-context';
import {
  SafetyEpisodeReviewPanel,
  type SubjectFindingItem,
} from './components/safety-episodes/SafetyEpisodeReviewPanel';
import {
  hasLinkedPpeSuggestion,
  selectCachedCaseFaceSuggestion,
} from './components/safety-episodes/tracked-face-suggestion-catalog';
import { TrackedFaceSuggestionBadge } from './components/safety-episodes/TrackedFaceSuggestionBadge';

function humanizeSnakeCode(code: string): string {
  const normalized = code.trim().replaceAll('_', ' ').toLowerCase();
  return normalized ? normalized[0]!.toUpperCase() + normalized.slice(1) : code;
}

function zoneToneClass(status: FrameCase['zoneEntries'][number]['status']) {
  if (status === 'DENIED') {
    return 'border-slate-200/80 border-l-rose-600 bg-rose-50/45 text-rose-950';
  }
  if (status === 'PENDING') {
    return 'border-slate-200/80 border-l-amber-500 bg-amber-50/45 text-amber-950';
  }
  if (status === 'ALLOWED') {
    return 'border-slate-200/80 border-l-emerald-600 bg-emerald-50/40 text-emerald-950';
  }
  return 'border-slate-200/80 border-l-slate-400 bg-slate-50/80 text-slate-700';
}

export function FrameInboxSubjectRow({
  client,
  token,
  scope,
  siteId,
  frameCameraId,
  cameraId,
  frameKey,
  entry,
  inlineReview = false,
  retained = false,
  onStartReview,
  onRetainedAccessRevoked,
  personNumber,
  personPhotoOpen,
  isTourTarget = false,
  isAckPending = false,
  onMarkCaseRead,
  onTogglePersonPhoto,
}: {
  client: ReturnType<typeof useManagementClient>;
  token: string;
  scope: string;
  siteId: string;
  frameCameraId: string;
  cameraId?: string;
  frameKey: string;
  entry: FrameCase;
  inlineReview?: boolean;
  retained?: boolean;
  onStartReview?: () => void;
  onRetainedAccessRevoked?: () => void;
  personNumber: number;
  personPhotoOpen: boolean;
  isTourTarget?: boolean;
  isAckPending?: boolean;
  onMarkCaseRead?: (revision: number) => Promise<SafetyEpisodeReadResponse | undefined>;
  onTogglePersonPhoto: () => void;
}) {
  const { t } = useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const handoffHintId = useId();
  const [seenRevision, setSeenRevision] = useState(0);
  const inbox = useContext(SafetyInboxContext);
  const isTrackedFrame = frameKey.startsWith('tracked:');
  const personLabel = usePpePersonLabel();
  const summary = personLabel(
    isTrackedFrame ? entry : { ...entry, confirmedIdentity: undefined, faceSuggestions: undefined },
    siteId,
    personNumber,
  );
  const confirmed = isTrackedFrame
    ? parseSafetyFrameConfirmedIdentity(entry.confirmedIdentity, siteId, entry.source)
    : null;
  const linkedPpeSuggestion =
    !confirmed && isTrackedFrame && hasLinkedPpeSuggestion(entry)
      ? selectCachedCaseFaceSuggestion(entry.faceSuggestions, siteId)
      : null;
  const hasAllowedZone = Boolean(entry.zoneEntries?.some((zone) => zone.status === 'ALLOWED'));
  const canLoadFindings =
    (entry.findingCount > 0 ||
      Boolean(inbox && (entry.hasZoneFinding || entry.zoneEntries?.length))) &&
    (isTrackedFrame
      ? typeof client.getTrackedEpisode === 'function'
      : typeof client.getSafetyEpisode === 'function');

  const findingsKey = [
    'frame-subject-findings',
    scope,
    siteId,
    frameCameraId,
    frameKey,
    isTrackedFrame ? 'tracked' : 'event',
    entry.recipientId,
    entry.episodeId,
    entry.contentRevision,
  ];
  const findingsQuery = useQuery({
    queryKey: findingsKey,
    queryFn: async ({ signal }) => {
      const detail = isTrackedFrame
        ? await client.getTrackedEpisode(token, siteId, entry.episodeId, { signal })
        : await client.getSafetyEpisode(token, siteId, entry.episodeId, { signal });
      const rawFindings: SubjectFindingItem[] = Array.isArray(detail?.findings)
        ? detail.findings
        : [];
      // The inbox shows reviewable Zone alerts separately from Zone assessment status.
      const findings = inbox
        ? rawFindings
        : rawFindings.filter(
            (finding) => !finding.alertType || finding.alertType === 'PPE_VIOLATION',
          );
      return { findings, contentRevision: detail?.contentRevision };
    },
    enabled: canLoadFindings,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: retained ? 10_000 : false,
  });

  function formatZoneReason(reasonCode: string): string {
    const code = reasonCode.trim().toUpperCase().replaceAll(' ', '_');
    const featureKey = 'frameInbox.zoneReason.' + code;
    if (hasRegisteredFeatureKey(featureKey)) return tSafety(featureKey);
    if (i18n.exists('ppeNotifications.' + code)) return t('ppeNotifications.' + code);
    if (i18n.exists('labels.' + code)) return localizedLabel(code);
    return /^[A-Z0-9_]+$/.test(reasonCode.trim()) ? humanizeSnakeCode(code) : reasonCode;
  }

  const findingsForbidden =
    findingsQuery.error instanceof ApiError &&
    [401, 403, 404].includes(findingsQuery.error.status ?? 0);
  useEffect(() => {
    if (retained && findingsForbidden) onRetainedAccessRevoked?.();
  }, [findingsForbidden, onRetainedAccessRevoked, retained]);
  const findings = findingsQuery.isError ? [] : (findingsQuery.data?.findings ?? []);
  const contentRevision = inlineReview
    ? Math.max(entry.contentRevision, findingsQuery.data?.contentRevision ?? 0)
    : entry.contentRevision;
  const unread = contentRevision > Math.max(seenRevision, entry.unread ? 0 : entry.contentRevision);
  const safeSiteId = sanitizeSafetyQueryId(siteId);
  const safeRecipientId = sanitizeSafetyQueryId(entry.recipientId);
  const safeFrameKey = sanitizeSafetyFrameKey(frameKey);
  const safeCameraId = sanitizeSafetyUuid(cameraId)?.toLowerCase();
  const caseParams = new URLSearchParams({ tab: 'episodes' });
  if (safeSiteId) caseParams.set('siteId', safeSiteId);
  if (safeRecipientId) caseParams.set('recipientId', safeRecipientId);
  if (safeFrameKey) caseParams.set('frameKey', safeFrameKey);
  if (safeCameraId) caseParams.set('cameraId', safeCameraId);
  if (inbox) caseParams.set('alertStatus', inbox.status);
  if (inbox?.alertType) caseParams.set('alertType', inbox.alertType);

  const areaAccess = entry.zoneEntries?.length ? (
    <div className="space-y-1.5">
      {entry.zoneEntries.map((zone) => (
        <div
          key={zone.requestId}
          data-zone-status={zone.status}
          className={`min-w-0 space-y-1 rounded-r-md border border-l-[3px] px-3 py-2 text-sm ${zoneToneClass(zone.status)}`}
        >
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
            <span className="min-w-0 break-words font-semibold [overflow-wrap:anywhere]">
              {zone.zoneName?.trim() || tSafety('frameInbox.unnamedZone')}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold">
              {zone.status === 'DENIED' ? (
                <IconAlertTriangle className="h-4 w-4 text-rose-700" />
              ) : zone.status === 'PENDING' ? (
                <IconClock className="h-4 w-4 text-amber-700" />
              ) : null}
              {t(`frameInbox.zoneStatus.${zone.status}`)}
            </span>
          </div>
          <p className="break-words text-xs leading-relaxed [overflow-wrap:anywhere]">
            {zone.status === 'PENDING'
              ? t('frameInbox.zonePendingHint')
              : zone.reasonCode
                ? formatZoneReason(zone.reasonCode)
                : tSafety('frameInbox.zoneReasonMissing')}
          </p>
          {zone.laterFrame && (
            <p className="text-xs text-slate-500">{tSafety('frameInbox.laterFrameBadge')}</p>
          )}
        </div>
      ))}
    </div>
  ) : null;

  return (
    <li
      data-testid={`frame-subject-row-${personNumber}`}
      className={`min-w-0 border-l-[3px] px-4 py-3.5 transition-colors ${
        unread ? 'border-l-teal-700 bg-white' : 'border-l-transparent bg-slate-50/35'
      }`}
    >
      <div
        data-tour-anchor={isTourTarget ? 'frame-inbox-subject-status' : undefined}
        className="min-w-0 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <span
              aria-hidden="true"
              className={`inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs font-semibold tabular-nums ${
                unread ? 'bg-[#0F172A] text-white' : 'bg-slate-200 text-slate-700'
              }`}
            >
              {personNumber}
            </span>
            <h3 className="text-sm font-semibold text-slate-950">
              {summary.hasItems ? summary.title : t('frameInbox.person', { number: personNumber })}
            </h3>
            {entry.findingCount > 0 && (
              <span
                data-testid={`frame-subject-ppe-count-${personNumber}`}
                className="inline-flex items-center gap-1.5 text-sm font-semibold tabular-nums text-amber-800"
              >
                <IconHardHat className="h-4 w-4 shrink-0 text-amber-600" />
                <span>{t('frameInbox.findings', { count: entry.findingCount })}</span>
              </span>
            )}
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 text-xs [overflow-wrap:anywhere]">
            {contentRevision > 1 && (
              <span
                data-testid={`frame-subject-revision-${personNumber}`}
                className={`tabular-nums ${
                  unread ? 'font-semibold text-teal-800' : 'text-slate-500'
                }`}
              >
                {tSafety(
                  unread ? 'frameInbox.caseUpdatedRevision' : 'frameInbox.caseSeenRevision',
                  { revision: contentRevision },
                )}
              </span>
            )}
            {linkedPpeSuggestion && !summary.hasItems && (
              <TrackedFaceSuggestionBadge
                suggestions={entry.faceSuggestions}
                siteId={siteId}
                variant="subject"
              />
            )}
            <span
              data-testid={`frame-subject-identity-${personNumber}`}
              className={linkedPpeSuggestion ? 'font-medium text-amber-900' : 'text-slate-600'}
            >
              {summary.hasItems && summary.named ? (
                summary.subtitle
              ) : confirmed ? (
                <span className="font-semibold text-emerald-800">
                  {tSafety('trackedFaceSuggestion.confirmed')}: {confirmed.worker.displayName} (
                  {confirmed.worker.externalId})
                </span>
              ) : linkedPpeSuggestion ? (
                tSafety('frameInbox.identityAwaitingSafetyConfirmation')
              ) : hasAllowedZone ? (
                tSafety('frameInbox.identitySeparateFromZoneAllowed')
              ) : (
                tSafety('frameInbox.identityUnconfirmedBadge')
              )}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 ${
                unread ? 'font-semibold text-teal-800' : 'text-slate-500'
              }`}
            >
              {unread && (
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-teal-700" />
              )}
              {t(unread ? 'episodes.unread' : 'episodes.read')}
            </span>
          </div>
        </div>

        {canLoadFindings && findingsQuery.isPending && (
          <p role="status" className="text-sm text-slate-600">
            {t('frameInbox.subjectFindingsLoading')}
          </p>
        )}
        {canLoadFindings && findingsQuery.isError && (
          <div
            role="alert"
            data-testid={`frame-subject-findings-error-${personNumber}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-sm text-amber-950"
          >
            <span>
              {findingsForbidden
                ? t('frameInbox.unavailable')
                : tSafety('frameInbox.subjectFindingsError')}
            </span>
            {!findingsForbidden && (
              <button
                type="button"
                disabled={findingsQuery.isFetching}
                onClick={() => void findingsQuery.refetch()}
                className="inline-flex h-8 items-center rounded-md border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-950 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:opacity-50"
              >
                {t('common.retry')}
              </button>
            )}
          </div>
        )}

        {inlineReview ? (
          <SafetyEpisodeReviewPanel
            client={client}
            token={token}
            scope={scope}
            siteId={siteId}
            episodeId={entry.episodeId}
            findings={findings}
            findingsKey={findingsKey}
            suggestedWorkerId={linkedPpeSuggestion?.worker.id}
            refreshing={findingsQuery.isFetching}
            personNumber={personNumber}
            onStartReview={onStartReview}
            areaAccess={areaAccess}
          />
        ) : (
          <div
            data-testid={findings.length ? `frame-subject-findings-${personNumber}` : undefined}
            className="space-y-3"
          >
            {[
              {
                title: 'frameInbox.ppeSection',
                items: findings.filter(
                  (finding) => finding.alertType !== 'RESTRICTED_ZONE_INTRUSION',
                ),
                context: null,
              },
              {
                title: 'frameInbox.areaAccessSection',
                items: findings.filter(
                  (finding) => finding.alertType === 'RESTRICTED_ZONE_INTRUSION',
                ),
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
                        className="divide-y divide-amber-200/60 border-l-2 border-l-amber-500 bg-amber-50/35 px-3 py-0.5"
                      >
                        {items.map((finding) => (
                          <li
                            key={finding.alertId}
                            className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                          >
                            <span className="inline-flex items-center gap-2 font-medium text-slate-900">
                              {finding.alertType === 'RESTRICTED_ZONE_INTRUSION' ? (
                                <IconAlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                              ) : (
                                <IconHardHat className="h-4 w-4 shrink-0 text-amber-600" />
                              )}
                              <span>
                                {t('ppeNotifications.' + finding.candidateSubtype, {
                                  defaultValue: localizedLabel(finding.candidateSubtype),
                                })}
                              </span>
                            </span>
                            <span className="text-xs font-semibold text-amber-900">
                              {localizedLabel(finding.status)}
                            </span>
                            {inbox && (
                              <Link
                                className="text-sm font-semibold underline"
                                to={inbox.findingHref(siteId, finding.alertId)}
                                aria-label={`${tSafety('trackedWorkspace.reviewFindingAction')}: ${localizedLabel(finding.candidateSubtype)}`}
                              >
                                {tSafety('trackedWorkspace.reviewFindingAction')}
                              </Link>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                ),
            )}
          </div>
        )}

        {!entry.source && (!inlineReview || !entry.frameEvidence) && (
          <div
            data-testid={`frame-subject-crop-missing-${personNumber}`}
            className="flex flex-wrap items-center gap-1.5 text-sm text-amber-900"
          >
            <IconAlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span className="font-medium">{t('frameInbox.personEvidenceMissing')}</span>
            <span aria-hidden="true" className="text-slate-400">
              ·
            </span>
            <span className="text-slate-600">{t('frameInbox.evidenceInCase')}</span>
          </div>
        )}
      </div>

      <div
        data-tour-anchor={isTourTarget ? 'frame-inbox-open-case' : undefined}
        className="mt-3 flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {entry.source && (
            <button
              type="button"
              aria-pressed={personPhotoOpen}
              onClick={onTogglePersonPhoto}
              className={`inline-flex h-9 w-full sm:w-auto items-center justify-center gap-1.5 rounded-lg border px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 ${
                personPhotoOpen
                  ? 'border-teal-700/60 bg-teal-50/80 text-teal-950'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
              }`}
            >
              <IconEye className="h-4 w-4 shrink-0" />
              <span>
                {t(
                  personPhotoOpen
                    ? 'frameInbox.hidePersonEvidence'
                    : 'frameInbox.viewPersonEvidence',
                  { number: personNumber },
                )}
              </span>
            </button>
          )}
          {unread && onMarkCaseRead && (
            <button
              type="button"
              data-testid={`frame-subject-mark-read-${personNumber}`}
              disabled={isAckPending || (inlineReview && findingsQuery.isFetching)}
              onClick={async () => {
                try {
                  const result = await onMarkCaseRead(contentRevision);
                  if (result) setSeenRevision(result.seenRevision);
                } catch {
                  // FrameInboxCards renders the read error.
                }
              }}
              className="inline-flex h-9 w-full sm:w-auto items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <IconCheck className="h-4 w-4 shrink-0 text-slate-500" />
              <span>
                {isAckPending ? t('frameInbox.markingRead') : tSafety('frameInbox.markCaseRead')}
              </span>
            </button>
          )}
        </div>

        <Link
          aria-describedby={handoffHintId}
          className="inline-flex h-9 w-full sm:w-auto sm:ml-auto items-center justify-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          to={`/incidents?${caseParams}`}
        >
          <span>{t('frameInbox.openCase', { number: personNumber })}</span>
          <IconChevronRight className="h-4 w-4 shrink-0" />
        </Link>
        <span
          id={handoffHintId}
          data-testid={`frame-subject-handoff-hint-${personNumber}`}
          className="sr-only"
        >
          {tSafety('frameInbox.caseReviewHint')}
        </span>
      </div>

      {entry.source && personPhotoOpen && (
        <PersonPhoto
          key={`${siteId}:${frameCameraId}:${frameKey}:${entry.recipientId}:${entry.episodeId}:${entry.source.alertId}:${entry.source.eventId}:${entry.source.personObservationIndex}:${entry.source.evidenceIndex}:${entry.source.sha256}`}
          client={client}
          token={token}
          scope={scope}
          siteId={siteId}
          frameCameraId={frameCameraId}
          frameKey={frameKey}
          entry={entry}
          personNumber={personNumber}
        />
      )}
    </li>
  );
}
