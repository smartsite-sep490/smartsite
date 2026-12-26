import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  sanitizeSafetyFrameKey,
  sanitizeSafetyQueryId,
  sanitizeSafetyUuid,
} from '../../components/safety-episodes/safetyUrlParams';
import { uiLocale } from '../../i18n';
import { translate as tr } from '../../i18n';
import { IconAlertTriangle, IconClock, IconHardHat, IconRefreshCw } from '../../components/icons';
import { FrameCachedFaceSuggestionsSummary } from '../../components/safety-episodes/TrackedFaceSuggestionBadge';
import {
  isPpeFramePreviewAccessDenied,
  type usePpeFrameInboxPreview,
} from './usePpeFrameInboxPreview';

const inboxHref = '/incidents?tab=ppe-frames';

function formatRelativeTime(isoString: string): string {
  try {
    const date = new Date(isoString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    if (Number.isNaN(diffMs)) return date.toLocaleString(uiLocale());
    const diffMinutes = Math.floor(diffMs / 60000);
    if (diffMinutes < 1) return tr('common.just_now');
    if (diffMinutes < 60) return tr('common.valuem_ago', { value1: diffMinutes });
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return tr('common.valueh_ago', { value1: diffHours });
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return tr('common.valued_ago', { value1: diffDays });
    return date.toLocaleDateString(uiLocale(), { day: '2-digit', month: '2-digit' });
  } catch {
    return isoString;
  }
}

export function PpeInboxBellPreview({
  query,
  siteIds,
  onNavigate,
}: {
  query: ReturnType<typeof usePpeFrameInboxPreview>;
  siteIds: readonly string[];
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  const sites = siteIds.map((id) => id.toLowerCase());
  const allowed = new Set(sites);
  const rows = query.isSuccess
    ? query.data.items.filter(({ siteId }) => allowed.has(siteId.toLowerCase()))
    : [];
  const accessDenied = query.isError && isPpeFramePreviewAccessDenied(query.error);
  const [manualRetry, setManualRetry] = useState(false);
  const showFailure = query.isError || (manualRetry && query.isPending);
  const canRetry = showFailure && !accessDenied;
  const retrying = manualRetry || query.isFetching;

  return (
    <section aria-label={t('episodes.frameTitle')} className="border-b border-slate-200/80">
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
        <h3 className="font-semibold text-slate-800">{t('episodes.frameTitle')}</h3>
        <Link
          to={inboxHref}
          onClick={onNavigate}
          className="font-semibold text-teal-800 underline underline-offset-2 hover:text-teal-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 rounded"
        >
          {t('episodes.all')}
        </Link>
      </div>
      {query.isPending && !manualRetry && (
        <p role="status" className="px-4 pb-3 text-sm text-slate-600">
          {t(query.isPaused ? 'common.offline' : 'episodes.loading')}
        </p>
      )}
      {showFailure && (
        <div
          role="alert"
          data-testid="notification-bell-ppe-error"
          className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere] font-medium">
            {t(accessDenied ? 'frameInbox.unavailable' : 'frameInbox.loadError')}
          </span>
          {canRetry && (
            <button
              type="button"
              data-testid="notification-bell-ppe-retry"
              disabled={retrying}
              aria-busy={retrying || undefined}
              onClick={() => {
                if (accessDenied || retrying) return;
                setManualRetry(true);
                void query.refetch({ cancelRefetch: false }).finally(() => setManualRetry(false));
              }}
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/80 bg-white px-3 py-1.5 text-sm font-semibold text-amber-950 transition-colors hover:bg-amber-100/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              <IconRefreshCw
                className={`h-4 w-4 shrink-0 text-amber-900 ${retrying ? 'animate-spin' : ''}`}
              />
              <span>{t('common.retry')}</span>
            </button>
          )}
        </div>
      )}
      {query.isSuccess && rows.length === 0 && (
        <p role="status" className="px-4 pb-3 text-sm text-slate-600">
          {t('episodes.empty')}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {rows.map(
            ({
              frameKey,
              siteId,
              cameraId,
              siteName,
              cameraName,
              cases,
              findingCount,
              capturedAt,
              unread,
            }) => {
              const allZones = cases.flatMap((entry) => entry.zoneEntries);
              const denials = allZones.filter((zone) => zone.status === 'DENIED');
              const laterDenials = denials.filter((zone) => zone.laterFrame).length;
              const deniedCount = denials.length - laterDenials;
              const pendingZoneCount = allZones.filter((zone) => zone.status === 'PENDING').length;
              const unavailable = allZones.filter((zone) => zone.status === 'UNAVAILABLE');
              const unknownEntry = unavailable.some(
                (zone) => zone.reasonCode === 'IDENTITY_UNAVAILABLE',
              );
              const profileUnavailable = unavailable.some(
                (zone) => zone.reasonCode === 'PROFILE_REVOKED',
              );
              const accessUnavailable = unavailable.some(
                (zone) =>
                  zone.reasonCode !== 'IDENTITY_UNAVAILABLE' &&
                  zone.reasonCode !== 'PROFILE_REVOKED',
              );
              const safeSiteId = sanitizeSafetyQueryId(siteId);
              const safeCameraId = sanitizeSafetyUuid(cameraId)?.toLowerCase();
              const safeFrameKey = sanitizeSafetyFrameKey(frameKey);
              const itemParams = new URLSearchParams({ tab: 'ppe-frames' });
              if (safeSiteId) itemParams.set('siteId', safeSiteId);
              if (safeSiteId && safeCameraId) itemParams.set('cameraId', safeCameraId);
              if (safeSiteId && safeFrameKey) itemParams.set('frameKey', safeFrameKey);
              return (
                <li key={JSON.stringify([siteId, cameraId, frameKey])}>
                  <Link
                    to={`/incidents?${itemParams}`}
                    onClick={onNavigate}
                    state={{ fromSafetyBell: true }}
                    data-testid="notification-bell-ppe-frame"
                    className={`group flex min-h-11 items-start gap-2.5 border-l-[3px] px-4 py-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-teal-800 ${
                      unread
                        ? 'border-l-teal-700 bg-teal-50/20 hover:bg-teal-50/40'
                        : 'border-l-transparent bg-white hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`mt-2 h-2 w-2 shrink-0 rounded-full ${
                        unread ? 'bg-teal-700' : 'bg-transparent'
                      }`}
                      aria-label={unread ? t('episodes.unread') : undefined}
                      aria-hidden={!unread}
                    />

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`min-w-0 [overflow-wrap:anywhere] text-sm leading-snug ${
                            unread ? 'font-semibold text-slate-950' : 'font-medium text-slate-800'
                          }`}
                        >
                          {cameraName}
                        </span>
                        <time
                          dateTime={capturedAt}
                          className="shrink-0 text-xs font-medium text-slate-600 tabular-nums"
                        >
                          {formatRelativeTime(capturedAt)}
                        </time>
                      </div>

                      <span className="block [overflow-wrap:anywhere] text-xs text-slate-600">
                        {siteName}
                      </span>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-sm">
                        <span className="font-medium text-slate-900 tabular-nums">
                          {t('episodes.framePeople', { count: cases.length })}
                        </span>
                        {findingCount > 0 && (
                          <span className="inline-flex items-center gap-1 font-medium text-slate-950 tabular-nums">
                            <IconHardHat className="h-4 w-4 shrink-0 text-amber-700" />
                            <span>{t('episodes.findings', { count: findingCount })}</span>
                          </span>
                        )}
                        {deniedCount > 0 && (
                          <span className="inline-flex items-center gap-1 font-semibold text-rose-700 tabular-nums">
                            <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                            <span>{t('episodes.frameZoneDenials', { count: deniedCount })}</span>
                          </span>
                        )}
                        {laterDenials > 0 && (
                          <span className="inline-flex items-center gap-1 font-semibold text-rose-800 tabular-nums">
                            <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
                            <span>
                              {t('episodes.laterFrameZoneDenials', { count: laterDenials })}
                            </span>
                          </span>
                        )}
                        {unknownEntry && (
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-900">
                            <IconAlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                            {t('episodes.frameUnknownEntry')}
                          </span>
                        )}
                        {profileUnavailable && (
                          <span className="font-medium text-amber-900">
                            {t('episodes.frameProfileUnavailable')}
                          </span>
                        )}
                        {accessUnavailable && (
                          <span className="font-medium text-amber-900">
                            {t('episodes.frameAccessUnavailable')}
                          </span>
                        )}
                        {pendingZoneCount > 0 && (
                          <span
                            data-testid="bell-frame-zone-pending"
                            className="inline-flex items-center gap-1 font-medium text-amber-800 tabular-nums"
                          >
                            <IconClock className="h-4 w-4 shrink-0 text-amber-700" />
                            <span>
                              {t('episodes.frameZonePending', { count: pendingZoneCount })}
                            </span>
                          </span>
                        )}
                      </div>
                      <FrameCachedFaceSuggestionsSummary
                        cases={cases}
                        siteId={siteId}
                        hideUnverifiedNames
                        testId="bell-frame-face-suggestions"
                      />
                    </div>
                  </Link>
                </li>
              );
            },
          )}
        </ul>
      )}
    </section>
  );
}
