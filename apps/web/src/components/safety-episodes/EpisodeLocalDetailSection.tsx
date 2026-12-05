import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { useContext, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { SafetyEpisode, SafetyEpisodeInboxPage } from '@smartsite/api-client';
import { useTranslation } from 'react-i18next';
import type { useManagementClient } from '../../features/auth/auth-session';
import { uiLocale } from '../../i18n';
import { localizedLabel } from '../../i18n/labels';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import './tracked-episode-workspace-catalog';
import { IconHardHat } from '../icons';
import { Badge, Button } from '../ui';
import { EpisodeEvidence } from './EpisodeEvidence';
import { EpisodeRequestIdentificationLink } from './EpisodeRequestIdentificationLink';
import { EpisodeWorkflowLinks } from './EpisodeWorkflowLinks';
import { SafetyInboxContext } from './safety-inbox-context';
import {
  buildLinkedIncidentHref,
  buildMultiAlertIncidentHref,
  classifyEpisodeFindingForIncident,
  eligibleConfirmedAlertIds,
  resolveSelectedEligibleAlertIds,
  type EpisodeFindingIneligibleReason,
} from './tracked-episode-finding-link';

const LOCAL_INELIGIBLE_REASON_KEY: Record<EpisodeFindingIneligibleReason, string> = {
  ALREADY_LINKED: 'unifiedInbox.reasonAlreadyLinked',
  PENDING_REVIEW: 'unifiedInbox.reasonPendingReview',
  DISMISSED: 'unifiedInbox.reasonDismissed',
  CLOSED: 'unifiedInbox.reasonClosed',
  LINK_STATUS_UNAVAILABLE: 'unifiedInbox.reasonLinkUnavailable',
  INVALID_STATUS: 'unifiedInbox.reasonInvalidStatus',
};

type EpisodeInboxRow = SafetyEpisodeInboxPage['items'][number];

const formatObservedDate = (value: string) => new Date(value).toLocaleString(uiLocale());

export interface EpisodeInboxFiltersProps {
  loadedCount: number;
  totalCount: number | string;
  unreadCount: number | string;
  refreshDisabled: boolean;
  refreshLoading: boolean;
  showUpdatesBanner: boolean;
  loadUpdatesDisabled: boolean;
  siteId: string;
  readStatus: 'ALL' | 'UNREAD';
  canonicalSites: readonly string[];
  siteNames: ReadonlyMap<string, string>;
  hasMoreSites: boolean;
  isFetchingNextSitesPage: boolean;
  onRefresh: () => void;
  onLoadUpdates: () => void;
  onFilterChange: (key: 'siteId' | 'readStatus', value: string) => void;
  onLoadMoreSites: () => void;
}

export function EpisodeInboxFilters({
  loadedCount,
  totalCount,
  unreadCount,
  refreshDisabled,
  refreshLoading,
  showUpdatesBanner,
  loadUpdatesDisabled,
  siteId,
  readStatus,
  canonicalSites,
  siteNames,
  hasMoreSites,
  isFetchingNextSitesPage,
  onRefresh,
  onLoadUpdates,
  onFilterChange,
  onLoadMoreSites,
}: EpisodeInboxFiltersProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 sm:px-5 sm:py-3.5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[min(100%,18rem)] flex-1">
          <h1
            id="episode-inbox-heading"
            className="text-2xl sm:text-[1.75rem] font-bold tracking-tight text-slate-950"
          >
            {t('episodes.title')}
          </h1>
          <p className="mt-0.5 text-sm text-slate-600 tabular-nums">
            {t('episodes.count', {
              loaded: loadedCount,
              total: totalCount,
              unread: unreadCount,
            })}
          </p>
        </div>
        <Button
          variant="outline"
          disabled={refreshDisabled}
          isLoading={refreshLoading}
          onClick={onRefresh}
        >
          {t('episodes.refresh')}
        </Button>
      </header>
      {showUpdatesBanner && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-teal-700/30 border-l-[3px] border-l-teal-700 bg-teal-50/70 px-3.5 py-2.5 text-sm text-teal-950"
        >
          <p className="font-medium">{t('episodes.newItems')}</p>
          <Button variant="outline" disabled={loadUpdatesDisabled} onClick={onLoadUpdates}>
            {t('episodes.loadUpdates')}
          </Button>
        </div>
      )}
      <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2 lg:max-w-3xl">
        <label className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2 text-sm font-medium text-slate-700">
          <span className="shrink-0 text-slate-600">{t('episodes.site')}</span>
          <SmartNativeSelect
            className="block h-9 w-full min-w-0 truncate rounded-lg border border-slate-200 bg-white px-2.5 text-sm font-medium text-slate-900 transition-colors hover:border-slate-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800"
            value={siteId}
            onChange={(e) => onFilterChange('siteId', e.target.value)}
          >
            <option value="">{t('episodes.allSites')}</option>
            {canonicalSites.map((id) => (
              <option key={id} value={id}>
                {siteNames.get(id.toLowerCase()) ?? t('episodes.siteNamePending')}
              </option>
            ))}
          </SmartNativeSelect>
        </label>
        <label className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2 text-sm font-medium text-slate-700">
          <span className="shrink-0 text-slate-600">{t('episodes.filter')}</span>
          <SmartNativeSelect
            className="block h-9 w-full min-w-0 truncate rounded-lg border border-slate-200 bg-white px-2.5 text-sm font-medium text-slate-900 transition-colors hover:border-slate-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800"
            value={readStatus}
            onChange={(e) => onFilterChange('readStatus', e.target.value)}
          >
            <option value="ALL">{t('episodes.all')}</option>
            <option value="UNREAD">{t('episodes.unread')}</option>
          </SmartNativeSelect>
        </label>
      </div>
      {hasMoreSites && (
        <Button variant="ghost" onClick={onLoadMoreSites} disabled={isFetchingNextSitesPage}>
          {t('episodes.moreSites')}
        </Button>
      )}
    </div>
  );
}

export interface EpisodeQueueListProps {
  rows: readonly EpisodeInboxRow[];
  selectedId?: string;
  siteNames: ReadonlyMap<string, string>;
  cameraNames: ReadonlyMap<string, string>;
  hasNextPage: boolean;
  isFetchNextPageError: boolean;
  isFetchingNextPage: boolean;
  nextPageForbidden: boolean;
  onSelectRow: (id: string) => void;
  onLoadMore: () => void;
}

export function EpisodeQueueList({
  rows,
  selectedId,
  siteNames,
  cameraNames,
  hasNextPage,
  isFetchNextPageError,
  isFetchingNextPage,
  nextPageForbidden,
  onSelectRow,
  onLoadMore,
}: EpisodeQueueListProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-2.5" aria-label={t('episodes.list')}>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white divide-y divide-slate-200/80">
        {rows.map((row) => {
          const cameraKey = `${row.episode.siteId.toLowerCase()}::${row.episode.cameraId.toLowerCase()}`;
          const cameraLabel = cameraNames.get(cameraKey);
          const siteLabel =
            siteNames.get(row.episode.siteId.toLowerCase()) ?? t('episodes.siteNamePending');
          const subjectLabel =
            row.episode.subject.kind === 'EVENT_LOCAL'
              ? t('episodes.subject', {
                  number: row.episode.subject.personObservationIndex + 1,
                })
              : t('episodes.trackedSubject');
          const isSelected = row.id === selectedId;
          return (
            <button
              type="button"
              key={row.id}
              aria-pressed={isSelected}
              className={`block w-full border-l-[3px] px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-800 ${
                isSelected
                  ? 'border-l-slate-900 bg-slate-100/75'
                  : row.unread
                    ? 'border-l-teal-700 bg-white hover:bg-slate-50/90'
                    : 'border-l-transparent bg-slate-50/30 hover:bg-white'
              }`}
              onClick={() => onSelectRow(row.id)}
            >
              <span className="flex items-start justify-between gap-2">
                <strong
                  className={`min-w-0 text-sm leading-snug break-words ${
                    row.unread || isSelected
                      ? 'font-semibold text-slate-950'
                      : 'font-medium text-slate-800'
                  }`}
                >
                  {cameraLabel ? `${siteLabel} · ${cameraLabel}` : subjectLabel}
                </strong>
                <span
                  className={`mt-0.5 inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap ${
                    row.unread ? 'font-semibold text-teal-800' : 'text-slate-500'
                  }`}
                >
                  {row.unread && (
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-teal-700" />
                  )}
                  {t(row.unread ? 'episodes.unread' : 'episodes.read')}
                </span>
              </span>
              <span className="mt-0.5 block text-xs leading-snug text-slate-600 break-words">
                {cameraLabel ? subjectLabel : siteLabel}
              </span>
              <span className="mt-2 flex flex-wrap items-center justify-between gap-2 tabular-nums">
                <span
                  className={
                    row.episode.findingCount > 0
                      ? 'inline-flex items-center gap-1.5 text-sm font-semibold text-amber-800'
                      : 'text-sm text-slate-500'
                  }
                >
                  {row.episode.findingCount > 0 && (
                    <IconHardHat className="h-4 w-4 shrink-0 text-amber-600" />
                  )}
                  <span>{t('episodes.findings', { count: row.episode.findingCount })}</span>
                </span>
                <time className="text-xs text-slate-500" dateTime={row.episode.firstObservedAt}>
                  {formatObservedDate(row.episode.firstObservedAt)}
                </time>
              </span>
            </button>
          );
        })}
      </div>
      {(hasNextPage || isFetchNextPageError) && (
        <Button
          className="w-full"
          variant="outline"
          onClick={onLoadMore}
          disabled={isFetchingNextPage || nextPageForbidden}
        >
          {t(isFetchingNextPage ? 'episodes.loading' : 'episodes.more')}
        </Button>
      )}
    </div>
  );
}

export interface EpisodeLocalDetailSectionProps {
  apiUrl: string;
  client: ReturnType<typeof useManagementClient>;
  token: string;
  scope: string;
  episode: SafetyEpisode & {
    subject: Extract<SafetyEpisode['subject'], { kind: 'EVENT_LOCAL' }>;
  };
  originRecipientId: string;
  renderRevisionAction: () => ReactNode;
}

export function EpisodeLocalDetailSection({
  apiUrl,
  client,
  token,
  scope,
  episode,
  originRecipientId,
  renderRevisionAction,
}: EpisodeLocalDetailSectionProps) {
  const { t } = useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const episodeScopeKey = `${scope}:${episode.siteId}:${episode.id}`;
  const inbox = useContext(SafetyInboxContext);
  const [selectionState, setSelectionState] = useState<{
    scopeKey: string;
    deselected: ReadonlySet<string>;
  }>(() => ({ scopeKey: episodeScopeKey, deselected: new Set() }));
  const deselectedIds =
    selectionState.scopeKey === episodeScopeKey ? selectionState.deselected : new Set<string>();

  const eligibleConfirmedIds = eligibleConfirmedAlertIds(episode.findings);
  const selectedEligibleIds = resolveSelectedEligibleAlertIds(episode.findings, deselectedIds);
  const createMultiIncidentHref =
    selectedEligibleIds.length > 0
      ? buildMultiAlertIncidentHref(episode.siteId, selectedEligibleIds)
      : null;

  const toggleFindingSelection = (alertId: string, checked: boolean) => {
    const key = alertId.trim().toLowerCase();
    const next = new Set(deselectedIds);
    if (checked) next.delete(key);
    else next.add(key);
    setSelectionState({ scopeKey: episodeScopeKey, deselected: next });
  };

  return (
    <>
      <div>
        <h2 className="text-xl font-semibold">
          {t('episodes.subject', { number: episode.subject.personObservationIndex + 1 })}
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          {t(
            episode.identityDecision?.action === 'RESOLVE'
              ? 'episodes.identityRecorded'
              : 'episodes.identityUnknown',
          )}
        </p>
      </div>
      <ul className="divide-y divide-slate-200">
        {episode.findings.map((finding) => {
          const label = t('ppeNotifications.' + finding.candidateSubtype, {
            defaultValue: localizedLabel(finding.candidateSubtype),
          });
          const eligibility = classifyEpisodeFindingForIncident(finding);
          const isCheckedForIncident =
            eligibility.eligible && !deselectedIds.has(finding.alertId.trim().toLowerCase());
          const linkedIncidentHref = finding.incidentId
            ? buildLinkedIncidentHref(episode.siteId, finding.incidentId)
            : null;
          const linkedActionLabel = tSafety('trackedWorkspace.viewLinkedIncidentAction');
          return (
            <li
              key={finding.alertId}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  data-testid={`episode-finding-checkbox-${finding.alertId}`}
                  aria-label={tSafety('unifiedInbox.selectFindingForIncident', { label })}
                  checked={isCheckedForIncident}
                  disabled={!eligibility.eligible}
                  onChange={(event) =>
                    toggleFindingSelection(finding.alertId, event.target.checked)
                  }
                  className="mt-1 h-4 w-4 shrink-0 rounded border-slate-400 accent-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
                />
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm text-slate-950">{label}</strong>
                    {linkedIncidentHref && (
                      <Badge
                        variant="info"
                        className="text-xs! font-medium! normal-case! tracking-normal!"
                      >
                        {tSafety('trackedWorkspace.linkedToIncidentBadge')}
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                    <span>{localizedLabel(finding.status)}</span>
                    {!eligibility.eligible && (
                      <span
                        data-testid={`episode-finding-ineligible-reason-${finding.alertId}`}
                        className="text-slate-500"
                      >
                        · {tSafety(LOCAL_INELIGIBLE_REASON_KEY[eligibility.reason])}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {linkedIncidentHref && (
                  <Link
                    to={linkedIncidentHref}
                    aria-label={`${linkedActionLabel}: ${label}`}
                    data-testid={`episode-local-linked-incident-${finding.alertId}`}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    {linkedActionLabel}
                  </Link>
                )}
                <Link
                  className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold"
                  aria-label={`${t('episodes.findingAction')}: ${label}`}
                  to={
                    inbox?.findingHref(episode.siteId, finding.alertId) ??
                    `/incidents?${new URLSearchParams({
                      siteId: episode.siteId,
                      alertId: finding.alertId,
                    })}`
                  }
                >
                  {t('episodes.findingAction')}
                </Link>
              </div>
            </li>
          );
        })}
      </ul>
      {eligibleConfirmedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {selectedEligibleIds.length === 0 && (
            <p className="text-xs text-slate-600">
              {tSafety('unifiedInbox.selectAtLeastOneFinding')}
            </p>
          )}
          {createMultiIncidentHref ? (
            <Link
              to={createMultiIncidentHref}
              data-testid="episode-local-create-incident-cta"
              className="inline-flex items-center rounded-lg bg-[var(--action-primary)] px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-[var(--action-primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              {tSafety('unifiedInbox.createIncidentFromSelected', {
                count: selectedEligibleIds.length,
              })}
            </Link>
          ) : (
            <button
              type="button"
              disabled
              data-testid="episode-local-create-incident-cta"
              className="inline-flex cursor-not-allowed items-center rounded-lg bg-[var(--action-primary)] px-3 py-2 text-sm font-semibold text-white opacity-50"
            >
              {tSafety('unifiedInbox.createIncidentFromSelected', { count: 0 })}
            </button>
          )}
        </div>
      )}
      <EpisodeEvidence
        key={episode.id}
        apiUrl={apiUrl}
        client={client}
        token={token}
        scope={scope}
        episode={episode}
      />
      <EpisodeWorkflowLinks episode={episode} />
      <EpisodeRequestIdentificationLink
        siteId={episode.siteId}
        episodeId={episode.id}
        originRecipientId={originRecipientId}
        client={client}
        token={token}
        scope={scope}
      />
      <details className="text-sm text-slate-600">
        <summary className="cursor-pointer">{t('episodes.technical')}</summary>
        <dl className="mt-2 grid gap-2 break-all">
          <dt>{t('episodes.camera')}</dt>
          <dd>{episode.cameraId}</dd>
          <dt>{t('episodes.revision')}</dt>
          <dd>{episode.contentRevision}</dd>
          <dt>{t('episodes.event')}</dt>
          <dd>{episode.subject.eventId}</dd>
        </dl>
      </details>
      {renderRevisionAction()}
    </>
  );
}
