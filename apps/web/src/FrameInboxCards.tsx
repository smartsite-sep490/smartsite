import {
  usePpePersonLabel,
  visiblePpeLabels,
} from './components/safety-episodes/usePpePersonLabel';
import { useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { SafetyFrameInboxPage } from '@smartsite/api-client';
import type { SafetyAlertInboxPage } from '@smartsite/contracts/safety-episodes';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconClock,
  IconHardHat,
} from './components/icons';
import type { useManagementClient } from './features/auth/auth-session';
import './frame-inbox-catalog';
import { uiLocale } from './i18n';
import { localizedLabel } from './i18n/labels';
import { SAFETY_NAMESPACE } from './i18n/runtime';
import './components/safety-episodes/tracked-episode-workspace-catalog';
import { FrameMissingEvidenceNotice, FramePhoto, type FrameCase } from './FrameInboxMedia';
import { FrameInboxSubjectRow } from './FrameInboxSubjectRow';
import { SafetyInboxContext } from './components/safety-episodes/safety-inbox-context';
import { FrameCachedFaceSuggestionsSummary } from './components/safety-episodes/TrackedFaceSuggestionBadge';
import {
  collectConfirmedFrameWorkers,
  MAX_COLLAPSED_WORKERS,
  collectCachedFrameFaceSuggestions,
  hasLinkedPpeSuggestion,
} from './components/safety-episodes/tracked-face-suggestion-catalog';

const FRAME_INBOX_SCOPE_KEY = 'frameInbox.scopeCountNote';

export type FrameInboxItem = SafetyFrameInboxPage['items'][number];

export interface FrameInboxCardsProps {
  client: ReturnType<typeof useManagementClient>;
  token: string;
  scope: string;
  items: readonly SafetyAlertInboxPage['items'][number][];
  cameraId?: string;
  frameKey?: string;
  bellVisit?: string;
  canDisplayCases?: boolean;
  onRefetch: () => Promise<unknown>;
}

function frameIdentity(frame: FrameInboxItem): string {
  return JSON.stringify([frame.siteId, frame.cameraId, frame.frameKey]);
}

function buildSubjectCropKey(frameIdentity: string, entry: FrameCase): string {
  const src = entry.source;
  return JSON.stringify([
    frameIdentity,
    entry.recipientId,
    entry.episodeId,
    src?.alertId ?? '',
    src?.eventId ?? '',
    src?.personObservationIndex ?? -1,
    src?.evidenceIndex ?? -1,
    src?.sha256 ?? '',
  ]);
}

export function FrameInboxCards({
  client,
  token,
  scope,
  items,
  cameraId,
  frameKey,
  bellVisit,
  canDisplayCases = true,
  onRefetch,
}: FrameInboxCardsProps) {
  const { t } = useTranslation();
  const personLabel = usePpePersonLabel();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const queryClient = useQueryClient();
  const isMountedRef = useRef(true);
  const [open, setOpen] = useState<string>();
  const [lastVisit, setLastVisit] = useState(bellVisit);
  if (lastVisit !== bellVisit) {
    setLastVisit(bellVisit);
    if (bellVisit && open === '') setOpen(undefined);
  }
  const evidenceRef = useRef<HTMLElement>(null);
  const [activeRecipientId, setActiveRecipientId] = useState<string>();
  const [openFrame, setOpenFrame] = useState<FrameInboxItem>();
  const [openPersonCropIds, setOpenPersonCropIds] = useState<Record<string, boolean>>({});
  const [selectedFrameKeys, setSelectedFrameKeys] = useState<Record<string, boolean>>({});
  const inbox = useContext(SafetyInboxContext);
  const frames = items.filter((item) => 'frameKey' in item);
  const inlineReview = inbox?.mode === 'frames' && !inbox.activeAlertId;
  const currentOpenFrame = frames.find(
    (frame) => open === frameIdentity(frame) || (open === undefined && frame.frameKey === frameKey),
  );
  const targetVisible =
    !!currentOpenFrame && currentOpenFrame.frameKey === frameKey && canDisplayCases;
  const scrolledVisit = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      !window.matchMedia?.('(max-width: 639px)').matches ||
      !bellVisit ||
      !targetVisible ||
      scrolledVisit.current === bellVisit ||
      !evidenceRef.current
    )
      return;
    scrolledVisit.current = bellVisit;
    evidenceRef.current.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, [bellVisit, targetVisible]);
  const pinnedFrameIsOpen =
    openFrame &&
    (open === frameIdentity(openFrame) || (open === undefined && openFrame.frameKey === frameKey));
  const retainedFrame =
    inlineReview && canDisplayCases && pinnedFrameIsOpen && !currentOpenFrame
      ? openFrame
      : undefined;
  const displayItems = retainedFrame ? [retainedFrame, ...items] : items;

  function toggleFrame(key: string, expanded: boolean) {
    setOpen(expanded ? '' : key);
    setOpenFrame(undefined);
    setActiveRecipientId(undefined);
    setOpenPersonCropIds({});
  }

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const read = useMutation({
    mutationFn: async (
      cases: ReadonlyArray<{ recipientId: string; contentRevision: number; unread?: boolean }>,
    ) => {
      const targets = cases.filter((entry) => entry.unread !== false);
      if (!targets.length) return;
      const results = await Promise.allSettled(
        targets.map((entry) =>
          client.readSafetyEpisodeInbox(token, entry.recipientId, {
            seenRevision: entry.contentRevision,
          }),
        ),
      );
      await Promise.all([
        isMountedRef.current ? onRefetch() : Promise.resolve(),
        queryClient.invalidateQueries({ queryKey: ['notification-bell-ppe-inbox'] }),
      ]);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
      if (isMountedRef.current) setSelectedFrameKeys({});
      return results[0]?.status === 'fulfilled' ? results[0].value : undefined;
    },
  });

  const unreadFramesWithKeys = frames
    .map((frame) => ({
      frame,
      key: JSON.stringify([frame.siteId, frame.cameraId, frame.frameKey]),
    }))
    .filter(({ frame }) => frame.unread);
  const selectedUnreadFrames = unreadFramesWithKeys.filter(({ key }) => selectedFrameKeys[key]);
  const allPageUnreadSelected =
    unreadFramesWithKeys.length > 0 && selectedUnreadFrames.length === unreadFramesWithKeys.length;
  const batchTargetFrames =
    selectedUnreadFrames.length > 0 ? selectedUnreadFrames : unreadFramesWithKeys;
  const batchTargetCases = batchTargetFrames.flatMap(({ frame }) =>
    frame.cases.filter((entry) => entry.unread),
  );

  const firstExpandedIndex = frames.findIndex((frame) => {
    const key = JSON.stringify([frame.siteId, frame.cameraId, frame.frameKey]);
    return open === key || (open === undefined && frame.frameKey === frameKey);
  });
  const tourFrame = frames[firstExpandedIndex] ?? frames[0];

  const hasMultiUnread = unreadFramesWithKeys.length > 1;
  const hasSelection = selectedUnreadFrames.length > 0;
  const rowOuterGridClass = hasMultiUnread
    ? 'grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 lg:grid-cols-[20px_minmax(0,1fr)_36px] lg:items-center lg:gap-3'
    : 'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 lg:grid-cols-[minmax(0,1fr)_36px] lg:items-center lg:gap-3';
  const rowColumnsGridClass =
    'grid w-full min-w-0 grid-cols-1 gap-1.5 lg:grid-cols-[132px_minmax(175px,1.15fr)_122px_minmax(220px,1.55fr)_104px] lg:items-center lg:gap-4';

  return (
    <>
      {read.isError && (
        <div className="p-4 border-b border-slate-200">
          <p
            role="alert"
            className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-950"
          >
            {t('frameInbox.readError')}
          </p>
        </div>
      )}
      {displayItems.length > 0 && (
        <div className="divide-y divide-slate-200/80">
          {hasMultiUnread && hasSelection ? (
            <div
              data-testid="frame-inbox-batch-bar"
              className="flex flex-wrap items-center justify-between gap-3 bg-[#0F172A] px-4 py-2.5 text-white sm:px-5"
            >
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <label className="inline-flex cursor-pointer select-none items-center gap-2.5 font-medium">
                  <input
                    type="checkbox"
                    checked={allPageUnreadSelected}
                    disabled={read.isPending}
                    aria-label={tSafety('frameInbox.selectAllUnreadPage', {
                      count: unreadFramesWithKeys.length,
                    })}
                    className="h-4 w-4 rounded border-slate-400 accent-teal-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    onChange={(event) => {
                      if (event.target.checked) {
                        const next: Record<string, boolean> = {};
                        for (const item of unreadFramesWithKeys) next[item.key] = true;
                        setSelectedFrameKeys(next);
                      } else {
                        setSelectedFrameKeys({});
                      }
                    }}
                  />
                  <span className="tabular-nums">
                    {tSafety('frameInbox.selectedFramesCount', {
                      count: selectedUnreadFrames.length,
                    })}
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => setSelectedFrameKeys({})}
                  className="text-xs font-medium text-slate-300 underline decoration-slate-500 underline-offset-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  {tSafety('frameInbox.clearFrameSelection')}
                </button>
              </div>
              <button
                type="button"
                data-testid="frame-inbox-mark-visible-read"
                disabled={read.isPending || batchTargetCases.length === 0}
                onClick={() => read.mutate(batchTargetCases)}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-white px-3.5 text-sm font-semibold whitespace-nowrap text-slate-950 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <IconCheck className="h-4 w-4 shrink-0 text-teal-700" />
                <span>
                  {read.isPending
                    ? t('frameInbox.markingRead')
                    : tSafety('frameInbox.markSelectedRead', {
                        count: selectedUnreadFrames.length,
                      })}
                </span>
              </button>
            </div>
          ) : (
            frames.length > 0 && (
              <div
                data-testid={hasMultiUnread ? 'frame-inbox-batch-bar' : undefined}
                className="hidden bg-slate-50/90 px-4 py-2.5 sm:px-5 lg:block"
              >
                <div className={`grid ${rowOuterGridClass} border-l-[3px] border-l-transparent`}>
                  {hasMultiUnread && (
                    <div className="flex items-center">
                      <input
                        type="checkbox"
                        checked={allPageUnreadSelected}
                        disabled={read.isPending}
                        aria-label={tSafety('frameInbox.selectAllUnreadPage', {
                          count: unreadFramesWithKeys.length,
                        })}
                        title={tSafety('frameInbox.selectAllUnreadPage', {
                          count: unreadFramesWithKeys.length,
                        })}
                        className="h-4 w-4 cursor-pointer rounded border-slate-400 accent-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800"
                        onChange={(event) => {
                          if (event.target.checked) {
                            const next: Record<string, boolean> = {};
                            for (const item of unreadFramesWithKeys) next[item.key] = true;
                            setSelectedFrameKeys(next);
                          } else {
                            setSelectedFrameKeys({});
                          }
                        }}
                      />
                    </div>
                  )}
                  <div
                    className={`${rowColumnsGridClass} text-xs font-semibold text-slate-600`}
                    aria-hidden="true"
                  >
                    <span>{tSafety('frameInbox.colTime')}</span>
                    <span>{tSafety('frameInbox.colLocation')}</span>
                    <span>{tSafety('frameInbox.colPeople')}</span>
                    <span>{tSafety('frameInbox.colObservations')}</span>
                    <span className="text-right">{tSafety('frameInbox.colActions')}</span>
                  </div>
                  <div className="flex items-center justify-end">
                    {hasMultiUnread && (
                      <button
                        type="button"
                        data-testid="frame-inbox-mark-visible-read"
                        disabled={read.isPending || batchTargetCases.length === 0}
                        title={tSafety('frameInbox.markVisiblePageRead', {
                          count: unreadFramesWithKeys.length,
                        })}
                        aria-label={tSafety('frameInbox.markVisiblePageRead', {
                          count: unreadFramesWithKeys.length,
                        })}
                        onClick={() => read.mutate(batchTargetCases)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/80 hover:text-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <IconCheck className="h-4 w-4 shrink-0" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          )}

          {displayItems.map((frame, frameIndex) => {
            if ('alertId' in frame) {
              const label = t(`ppeNotifications.${frame.candidateSubtype}`, {
                defaultValue: localizedLabel(frame.candidateSubtype),
              });
              const href =
                inbox?.findingHref(frame.siteId, frame.alertId) ??
                `/incidents?${new URLSearchParams({ siteId: frame.siteId, alertId: frame.alertId })}`;
              return (
                <article
                  key={frame.alertId}
                  data-testid="ungrouped-safety-alert"
                  className="flex flex-wrap items-center justify-between gap-3 border-l-[3px] border-l-transparent px-3 py-3 sm:px-5"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs text-slate-600">
                      {tSafety('unifiedInbox.ungroupedAlert')}
                    </p>
                    <h3 className="break-words text-sm font-semibold text-slate-950">{label}</h3>
                    <p className="break-words text-xs text-slate-600">
                      {frame.siteName} · {new Date(frame.lastDetectedAt).toLocaleString(uiLocale())}{' '}
                      · {localizedLabel(frame.status)}
                    </p>
                  </div>
                  <Link
                    to={href}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold"
                    aria-label={`${tSafety('trackedWorkspace.reviewFindingAction')}: ${label}`}
                  >
                    {tSafety('trackedWorkspace.reviewFindingAction')}
                  </Link>
                </article>
              );
            }
            const key = frameIdentity(frame);
            const panelId = `frame-breakdown-${frameIndex}`;
            const isRetained = frame === retainedFrame;
            const expanded = isRetained || frame === currentOpenFrame;
            const selectedRecipient =
              frame.cases.find((entry) => entry.recipientId === activeRecipientId) ??
              frame.cases[0];
            const allZones = frame.cases.flatMap((entry) => entry.zoneEntries);
            const denials = allZones.filter((zone) => zone.status === 'DENIED');
            const laterDenials = denials.filter((zone) => zone.laterFrame).length;
            const deniedCount = denials.length - laterDenials;
            const pendingZoneCount = allZones.filter((zone) => zone.status === 'PENDING').length;
            const unavailableZoneCount = allZones.filter(
              (zone) => zone.status === 'UNAVAILABLE',
            ).length;
            const updatedCaseCount = frame.cases.filter(
              (entry) => entry.unread && entry.contentRevision > 1,
            ).length;
            const hasSecondarySignals =
              updatedCaseCount > 0 ||
              laterDenials > 0 ||
              pendingZoneCount > 0 ||
              unavailableZoneCount > 0;
            const sharedEvidenceEntry =
              frame.cases.find((entry) => entry.source) ??
              frame.cases.find((entry) => entry.frameEvidence);
            const capturedDate = new Date(frame.capturedAt);
            const displayTime = capturedDate.toLocaleTimeString(uiLocale(), {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
              hour12: false,
            });
            const displayDate = capturedDate.toLocaleDateString(uiLocale());
            const displayTimestamp = capturedDate.toLocaleString(uiLocale());
            const matchedCount =
              frame.matchedAlertCount === undefined
                ? undefined
                : tSafety(
                    inbox?.status === 'PENDING_REVIEW'
                      ? 'unifiedInbox.pendingCount'
                      : 'unifiedInbox.matchingCount',
                    { count: frame.matchedAlertCount },
                  );
            const cachedFrameSuggestions = collectCachedFrameFaceSuggestions(
              frame.cases.filter(hasLinkedPpeSuggestion),
              frame.siteId,
            );
            const confirmed = collectConfirmedFrameWorkers(frame.cases, frame.siteId);
            const summaryAriaLabel = [
              frame.cameraName,
              frame.siteName,
              displayTimestamp,
              t(frame.unread ? 'episodes.unread' : 'episodes.read'),
              ...(updatedCaseCount > 0
                ? [tSafety('frameInbox.updatedCasesPill', { count: updatedCaseCount })]
                : []),
              t('frameInbox.people', { count: frame.cases.length }),
              matchedCount ??
                (frame.findingCount > 0
                  ? t('frameInbox.findings', { count: frame.findingCount })
                  : t('frameInbox.noPpeFindings')),
              ...(deniedCount > 0 ? [t('episodes.frameZoneDenials', { count: deniedCount })] : []),
              ...(laterDenials > 0
                ? [t('episodes.laterFrameZoneDenials', { count: laterDenials })]
                : []),
              ...(pendingZoneCount > 0
                ? [t('frameInbox.zonePendingCount', { count: pendingZoneCount })]
                : []),
              ...(unavailableZoneCount > 0
                ? [tSafety('frameInbox.zoneUnavailableCount', { count: unavailableZoneCount })]
                : []),
              ...(frame.cases.some((c) => c.ppeCandidateSubtypes?.length)
                ? [
                    ...visiblePpeLabels(frame.cases, frame.siteId, personLabel).map((label) =>
                      [label.title, label.subtitle].filter(Boolean).join(' · '),
                    ),
                    ...(frame.cases.length > MAX_COLLAPSED_WORKERS
                      ? [
                          tSafety('trackedFaceSuggestion.moreWorkers', {
                            count: frame.cases.length - MAX_COLLAPSED_WORKERS,
                          }),
                        ]
                      : []),
                  ]
                : [
                    ...(confirmed.size
                      ? [
                          tSafety('trackedFaceSuggestion.confirmed'),
                          ...[...confirmed.values()]
                            .slice(0, MAX_COLLAPSED_WORKERS)
                            .map(
                              ({ worker }) => worker.displayName + ' (' + worker.externalId + ')',
                            ),
                        ]
                      : []),
                    ...(confirmed.size > MAX_COLLAPSED_WORKERS
                      ? [
                          tSafety('trackedFaceSuggestion.moreWorkers', {
                            count: confirmed.size - MAX_COLLAPSED_WORKERS,
                          }),
                        ]
                      : []),
                    ...(cachedFrameSuggestions.length > 0
                      ? [
                          `${tSafety('trackedFaceSuggestion.label')}: ${cachedFrameSuggestions
                            .map((item) => `${item.worker.displayName} (${item.worker.externalId})`)
                            .join(', ')} (${tSafety('trackedFaceSuggestion.unverifiedShort')})`,
                        ]
                      : []),
                  ]),
              t(expanded ? 'frameInbox.hideBreakdown' : 'frameInbox.showBreakdown'),
            ].join(' · ');

            return (
              <article
                key={key}
                ref={expanded && frame.frameKey === frameKey ? evidenceRef : undefined}
                className={`scroll-mt-20 min-w-0 border-l-[3px] transition-colors ${
                  selectedFrameKeys[key] && frame.unread
                    ? 'border-l-teal-700 bg-teal-50/40'
                    : expanded
                      ? 'border-l-slate-900 bg-slate-50/40'
                      : frame.unread
                        ? 'border-l-teal-700 bg-white hover:bg-slate-50/70'
                        : 'border-l-transparent bg-white hover:bg-slate-50/70'
                }`}
              >
                {isRetained ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-5">
                    <span className="text-sm font-semibold">
                      {frame.cameraName} · {displayTimestamp}
                    </span>
                    <button
                      type="button"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"
                      onClick={() => toggleFrame(key, true)}
                    >
                      {tSafety('caseReview.close')}
                    </button>
                  </div>
                ) : (
                  <div className={`${rowOuterGridClass} px-3 py-2.5 sm:px-5 lg:py-3.5`}>
                    {hasMultiUnread && (
                      <div className="flex items-center pt-1 lg:pt-0">
                        {frame.unread ? (
                          <input
                            type="checkbox"
                            checked={Boolean(selectedFrameKeys[key])}
                            disabled={read.isPending}
                            aria-label={tSafety('frameInbox.selectFrameAria', {
                              camera: frame.cameraName,
                              time: displayTimestamp,
                            })}
                            className="h-4 w-4 shrink-0 cursor-pointer rounded border-slate-400 accent-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800"
                            onChange={(event) =>
                              setSelectedFrameKeys((prev) => ({
                                ...prev,
                                [key]: event.target.checked,
                              }))
                            }
                          />
                        ) : (
                          <span aria-hidden="true" className="block h-4 w-4 shrink-0" />
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      aria-label={summaryAriaLabel}
                      data-testid="frame-triage-columns"
                      data-tour-anchor={
                        frame === tourFrame ? 'frame-inbox-card-summary' : undefined
                      }
                      aria-expanded={expanded}
                      aria-controls={panelId}
                      onClick={() => toggleFrame(key, expanded)}
                      className={`group ${rowColumnsGridClass} rounded-lg py-0.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800`}
                    >
                      {/* Col 1: Time & Read State */}
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums lg:block lg:space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              frame.unread ? 'bg-teal-700' : 'bg-slate-300'
                            }`}
                          />
                          <time
                            dateTime={frame.capturedAt}
                            className={`text-sm ${
                              frame.unread
                                ? 'font-semibold text-slate-950'
                                : 'font-medium text-slate-700'
                            }`}
                          >
                            {displayTime}
                          </time>
                          <span className="sr-only">
                            {t(frame.unread ? 'episodes.unread' : 'episodes.read')}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 lg:pl-4">{displayDate}</div>
                      </div>

                      {/* Col 2: Location (Camera + Site) */}
                      <div className="min-w-0 space-y-0.5">
                        <div
                          title={frame.cameraName}
                          className={`text-sm leading-snug break-words ${
                            frame.unread
                              ? 'font-semibold text-slate-950'
                              : 'font-medium text-slate-800'
                          }`}
                        >
                          {frame.cameraName}
                        </div>
                        <div
                          title={frame.siteName}
                          className="text-xs leading-snug text-slate-600 break-words"
                        >
                          {frame.siteName}
                        </div>
                      </div>

                      {/* Col 3: Distinct Flagged People */}
                      <div className="min-w-0 tabular-nums">
                        <span
                          data-testid="frame-summary-subjects-pill"
                          className={`block text-sm leading-snug ${
                            frame.unread
                              ? 'font-semibold text-slate-950'
                              : 'font-medium text-slate-700'
                          }`}
                        >
                          {t('frameInbox.people', { count: frame.cases.length })}
                        </span>
                      </div>

                      {/* Col 4: Observations Needing Attention */}
                      <div className="min-w-0 space-y-1 tabular-nums">
                        <FrameCachedFaceSuggestionsSummary
                          cases={frame.cases}
                          siteId={frame.siteId}
                          hideUnverifiedNames
                          testId="frame-summary-face-suggestions"
                        />

                        <div className="flex flex-col gap-1">
                          {deniedCount > 0 && (
                            <span
                              data-testid="frame-summary-zone-denied-pill"
                              className="inline-flex items-start gap-1.5 text-sm font-semibold leading-snug text-rose-700"
                            >
                              <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                              <span>{t('episodes.frameZoneDenials', { count: deniedCount })}</span>
                            </span>
                          )}
                          <span
                            data-testid="frame-summary-ppe-pill"
                            className={`inline-flex items-start gap-1.5 text-sm leading-snug ${
                              frame.findingCount > 0
                                ? 'font-medium text-slate-950'
                                : 'text-slate-500'
                            }`}
                          >
                            {frame.findingCount > 0 && (
                              <IconHardHat className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                            )}
                            <span>
                              {matchedCount ??
                                (frame.findingCount > 0
                                  ? t('frameInbox.findings', { count: frame.findingCount })
                                  : t('frameInbox.noPpeFindings'))}
                            </span>
                          </span>
                        </div>

                        {hasSecondarySignals && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600">
                            {updatedCaseCount > 0 && (
                              <span
                                data-testid="frame-updated-cases-pill"
                                className="inline-flex items-center gap-1 font-medium text-teal-800"
                              >
                                <span
                                  aria-hidden="true"
                                  className="h-1.5 w-1.5 rounded-full bg-teal-700"
                                />
                                <span>
                                  {tSafety('frameInbox.updatedCasesPill', {
                                    count: updatedCaseCount,
                                  })}
                                </span>
                              </span>
                            )}
                            {laterDenials > 0 && (
                              <span className="font-medium text-rose-700">
                                {t('episodes.laterFrameZoneDenials', { count: laterDenials })}
                              </span>
                            )}
                            {pendingZoneCount > 0 && (
                              <span
                                data-testid="frame-pending-zone-summary"
                                className="inline-flex items-center gap-1 font-medium text-amber-800"
                              >
                                <IconClock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                                <span>
                                  {t('frameInbox.zonePendingCount', { count: pendingZoneCount })}
                                </span>
                              </span>
                            )}
                            {unavailableZoneCount > 0 && (
                              <span
                                data-testid="frame-unavailable-zone-summary"
                                className="inline-flex items-center gap-1 text-slate-500"
                              >
                                <IconAlertTriangle className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                <span>
                                  {tSafety('frameInbox.zoneUnavailableCount', {
                                    count: unavailableZoneCount,
                                  })}
                                </span>
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Col 5: Single Primary Investigation Action */}
                      <div className="flex lg:justify-end">
                        <span
                          className={`inline-flex h-9 w-fit shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium whitespace-nowrap transition-colors ${
                            expanded
                              ? 'border-slate-900 bg-[#0F172A] text-white'
                              : 'border-slate-200 bg-white text-slate-900 group-hover:border-slate-300 group-hover:bg-slate-50'
                          }`}
                        >
                          <span>
                            {tSafety(
                              expanded ? 'frameInbox.collapseAction' : 'frameInbox.inspectAction',
                            )}
                          </span>
                          <IconChevronDown
                            className={`h-4 w-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
                          />
                        </span>
                      </div>
                    </button>

                    {/* Trailing Quiet Per-Row Mark-Read Utility */}
                    <div className="flex items-center lg:justify-end">
                      {frame.unread ? (
                        <button
                          type="button"
                          disabled={read.isPending || hasSelection}
                          aria-label={
                            read.isPending ? t('frameInbox.markingRead') : t('frameInbox.markRead')
                          }
                          title={
                            read.isPending ? t('frameInbox.markingRead') : t('frameInbox.markRead')
                          }
                          onClick={() => read.mutate(frame.cases)}
                          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <IconCheck className="h-4 w-4 shrink-0" />
                        </button>
                      ) : (
                        <span aria-hidden="true" className="hidden lg:block h-9 w-9 shrink-0" />
                      )}
                    </div>
                  </div>
                )}
                {expanded && (
                  <div
                    id={panelId}
                    data-testid="frame-expanded-workspace"
                    className="min-w-0 border-t border-slate-200 bg-slate-50/70 px-3 py-3 sm:px-5 sm:py-5 space-y-4"
                  >
                    <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
                      <div className="min-w-0 space-y-3 lg:col-span-5 lg:sticky lg:top-4">
                        <div
                          data-tour-anchor={
                            frame === frames[firstExpandedIndex]
                              ? 'frame-inbox-media-evidence'
                              : undefined
                          }
                        >
                          {sharedEvidenceEntry ? (
                            <FramePhoto
                              key={`${key}:${sharedEvidenceEntry.episodeId}:${sharedEvidenceEntry.source?.sha256 ?? ''}`}
                              client={client}
                              token={token}
                              scope={scope}
                              siteId={frame.siteId}
                              frameCameraId={frame.cameraId}
                              frameKey={frame.frameKey}
                              entry={sharedEvidenceEntry}
                            />
                          ) : (
                            <FrameMissingEvidenceNotice />
                          )}
                        </div>

                        <details
                          data-testid="frame-technical-details"
                          className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-600"
                        >
                          <summary className="min-h-6 cursor-pointer font-medium text-slate-700 hover:text-slate-950 select-none">
                            {tSafety('frameInbox.technicalSummary')}
                          </summary>
                          <div className="mt-1.5 font-mono text-xs text-slate-600 break-all">
                            {tSafety('frameInbox.frameKeyLabel')} {frame.frameKey}
                          </div>
                        </details>
                      </div>

                      <div className="min-w-0 space-y-3 lg:col-span-7">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <h2 className="text-base font-semibold text-slate-950">
                              {inlineReview
                                ? tSafety('caseReview.title')
                                : t('frameInbox.personBreakdown')}
                            </h2>
                            <details className="text-xs text-slate-600">
                              <summary className="cursor-pointer select-none font-medium text-slate-600 underline decoration-slate-400 underline-offset-2 hover:text-slate-950">
                                {t('episodes.technical')}
                              </summary>
                              <p
                                data-testid="frame-check-scope-note"
                                className="mt-1.5 rounded-lg border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-600"
                              >
                                {tSafety(FRAME_INBOX_SCOPE_KEY)}
                              </p>
                            </details>
                          </div>
                          {!inlineReview && (
                            <p className="text-xs sm:text-[13px] leading-relaxed text-slate-600">
                              {tSafety('frameInbox.caseReviewHint')}
                            </p>
                          )}
                        </div>

                        {inlineReview && frame.cases.length > 1 && (
                          <div
                            className="flex flex-wrap gap-2"
                            role="group"
                            aria-label={tSafety('caseReview.selectPerson')}
                          >
                            {frame.cases.map((entry, index) => (
                              <button
                                key={entry.recipientId}
                                type="button"
                                aria-pressed={entry === selectedRecipient}
                                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold ${entry === selectedRecipient ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 bg-white text-slate-700'}`}
                                onClick={() => setActiveRecipientId(entry.recipientId)}
                              >
                                {t('frameInbox.person', { number: index + 1 })}
                              </button>
                            ))}
                          </div>
                        )}
                        <ul className="overflow-hidden rounded-xl border border-slate-200 bg-white divide-y divide-slate-200/80">
                          {frame.cases.map((entry, index) => {
                            if (inlineReview && entry !== selectedRecipient) return null;
                            const cropKey = buildSubjectCropKey(key, entry);
                            return (
                              <FrameInboxSubjectRow
                                key={entry.recipientId}
                                client={client}
                                token={token}
                                scope={scope}
                                siteId={frame.siteId}
                                frameCameraId={frame.cameraId}
                                cameraId={cameraId}
                                frameKey={frame.frameKey}
                                entry={entry}
                                inlineReview={inlineReview}
                                retained={isRetained}
                                onStartReview={() => setOpenFrame(frame)}
                                onRetainedAccessRevoked={() => setOpenFrame(undefined)}
                                personNumber={index + 1}
                                isTourTarget={frameIndex === firstExpandedIndex && index === 0}
                                personPhotoOpen={Boolean(openPersonCropIds[cropKey])}
                                isAckPending={read.isPending}
                                onMarkCaseRead={(contentRevision) =>
                                  read.mutateAsync([{ ...entry, contentRevision, unread: true }])
                                }
                                onTogglePersonPhoto={() =>
                                  setOpenPersonCropIds((prev) => ({
                                    ...prev,
                                    [cropKey]: !prev[cropKey],
                                  }))
                                }
                              />
                            );
                          })}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
