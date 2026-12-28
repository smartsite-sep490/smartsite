import { useState, type ContextType, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { LoginResponse } from '@smartsite/api-client';
import { safetyInboxAlertStatuses } from '@smartsite/contracts/safety-episodes';
import { useTranslation } from 'react-i18next';
import { localizedLabel } from '../../i18n/labels';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import './tracked-episode-workspace-catalog';
import { resolveSafetyIncidentsMode } from '../safety/safety-operations-navigation';
import { Card } from '../ui';
import { SafetyEpisodeInbox as Inbox } from './SafetyEpisodeInbox';
import { FramePpeInbox } from '../../FramePpeInbox';
import { SafetyInboxContext, SafetyInboxScopeContext, type InboxAlertStatus } from './safety-inbox-context';
import { MAX_MULTI_ALERT_IDS } from './tracked-episode-finding-link';
import {
  matchCanonicalId,
  sanitizeSafetyFrameKey,
  sanitizeSafetyQueryId,
  sanitizeSafetyUuid,
  uniqueCanonicalIds,
} from './safetyUrlParams';

type Session = Pick<LoginResponse, 'accessToken' | 'user'>;

interface Props {
  apiUrl: string;
  session: Session | null;
  children: ReactNode;
  onSignOut?: () => void;
}

/** Coordinates the Safety Inbox, person detail, and operational views. */
export function SafetyEpisodeWorkspace({ session, children, ...props }: Props) {
  const { t } = useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const roles = JSON.stringify(session?.user.roleAssignments ?? []);
  const [credential, setCredential] = useState(() => ({
    token: session?.accessToken,
    user: session?.user.id,
    roles,
    nonce: crypto.randomUUID(),
  }));
  if (
    credential.token !== session?.accessToken ||
    credential.user !== session?.user.id ||
    credential.roles !== roles
  ) {
    setCredential({
      token: session?.accessToken,
      user: session?.user.id,
      roles,
      nonce: crypto.randomUUID(),
    });
  }

  const isDashboard = location.pathname === '/dashboard';

  const sites = uniqueCanonicalIds(
    session?.user.roleAssignments.flatMap((r) =>
      r.role === 'SAFETY_OFFICER' && r.siteId ? [r.siteId] : [],
    ) ?? [],
  );
  const operationalSites = uniqueCanonicalIds(
    session?.user.roleAssignments.flatMap((r) =>
      r.siteId && ['SAFETY_OFFICER', 'SITE_MANAGER', 'CONTRACTOR_REPRESENTATIVE'].includes(r.role)
        ? [r.siteId]
        : [],
    ) ?? [],
  );

  const allowed =
    Boolean(session?.accessToken) &&
    Boolean(session?.user.isActive) &&
    !session?.user.mustChangePassword &&
    sites.length > 0;
  const rawSiteParam = params.get('siteId');
  const matchedOfficerSiteId = matchCanonicalId(sites, rawSiteParam);
  const matchedOperationalSiteId = matchCanonicalId(operationalSites, rawSiteParam);
  const isNonOfficerOperationalSite =
    rawSiteParam !== null && !matchedOfficerSiteId && Boolean(matchedOperationalSiteId);
  const scopedSite = Boolean(matchedOfficerSiteId);

  const mode = resolveSafetyIncidentsMode(params, {
    hasOfficerInboxAccess: allowed && !isNonOfficerOperationalSite,
  });

  const originCameraId = sanitizeSafetyUuid(params.get('cameraId'))?.toLowerCase();
  const frameTarget = new URLSearchParams({ tab: 'ppe-frames' });
  if (matchedOfficerSiteId) frameTarget.set('siteId', matchedOfficerSiteId);
  if (matchedOfficerSiteId && originCameraId) frameTarget.set('cameraId', originCameraId);

  const originFrameKey = sanitizeSafetyFrameKey(params.get('frameKey'));
  const validRecipientId = sanitizeSafetyQueryId(params.get('recipientId'));
  const rawStatus = params.get('alertStatus');
  const rawAlertType = params.get('alertType');
  const alertType =
    rawAlertType === 'PPE_VIOLATION' || rawAlertType === 'RESTRICTED_ZONE_INTRUSION'
      ? rawAlertType
      : undefined;
  const alertStatus: InboxAlertStatus =
    rawStatus === 'ALL' || safetyInboxAlertStatuses.some((status) => status === rawStatus)
      ? (rawStatus as InboxAlertStatus)
      : mode === 'frames' && originFrameKey
        ? 'ALL'
        : 'PENDING_REVIEW';
  const alertId = sanitizeSafetyQueryId(params.get('alertId'));
  const alertSiteId = matchedOfficerSiteId ?? (rawSiteParam === null ? sites[0] : undefined);
  const inboxMode = mode === 'frames' || mode === 'legacy' || mode === 'episodes';
  const selectionScope = JSON.stringify([
    credential.nonce,
    matchedOfficerSiteId,
    rawSiteParam,
    inboxMode,
  ]);
  const [selection, setSelection] = useState({ scope: selectionScope, ids: [] as string[] });
  if (selection.scope !== selectionScope) setSelection({ scope: selectionScope, ids: [] });
  function toggleAlert(id: string) {
    setSelection(({ ids }) => ({
      scope: selectionScope,
      ids: ids.includes(id)
        ? ids.filter((selected) => selected !== id)
        : ids.length < MAX_MULTI_ALERT_IDS
          ? [...ids, id]
          : ids,
    }));
  }

  const returnToFrame =
    mode === 'episodes' && scopedSite && Boolean(validRecipientId) && Boolean(originFrameKey);
  if (returnToFrame && originFrameKey) {
    frameTarget.set('frameKey', originFrameKey);
  }
  if (rawStatus) frameTarget.set('alertStatus', alertStatus);
  if (alertType) frameTarget.set('alertType', alertType);
  const returnToFrameHref = returnToFrame ? `/incidents?${frameTarget}` : undefined;

  const baseSafetySearch = new URLSearchParams();
  if (matchedOfficerSiteId) {
    baseSafetySearch.set('siteId', matchedOfficerSiteId);
  }
  const baseSafetyHref =
    baseSafetySearch.size > 0 ? `/incidents?${baseSafetySearch}` : '/incidents';

  const frameTabSearch = new URLSearchParams({ tab: 'ppe-frames' });
  if (matchedOfficerSiteId) frameTabSearch.set('siteId', matchedOfficerSiteId);
  if (rawStatus || alertStatus === 'ALL') frameTabSearch.set('alertStatus', alertStatus);
  if (alertType) frameTabSearch.set('alertType', alertType);
  const frameTabHref = `/incidents?${frameTabSearch}`;

  const secondaryLinkClass =
    'inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium whitespace-nowrap text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:text-sm';

  const showOfficerDenied =
    !isDashboard &&
    (mode === 'frames' || mode === 'episodes') &&
    (!allowed || isNonOfficerOperationalSite);
  const isDenied = showOfficerDenied;
  const showUnifiedInbox =
    !isDashboard &&
    !isDenied &&
    allowed &&
    !isNonOfficerOperationalSite &&
    inboxMode &&
    Boolean(session);
  const showEpisodes = !isDashboard && !isDenied && mode === 'episodes' && Boolean(session);
  const renderChildren = isDashboard || (!isDenied && (mode === 'legacy' || mode === 'operations'));

  let topSlot: ReactNode = null;
  if (showOfficerDenied) {
    topSlot = (
      <Card role="alert">
        <p>{t('episodes.denied')}</p>
        <Link className="underline" to={baseSafetyHref}>
          {t('episodes.back')}
        </Link>
      </Card>
    );
  } else if (showUnifiedInbox && session) {
    if (mode === 'frames') {
      topSlot = <FramePpeInbox apiUrl={props.apiUrl} session={session} />;
    }
  }
  if (showEpisodes && session) {
    topSlot = (
      <>
        <nav
          aria-label={t('episodes.views')}
          data-testid="safety-episode-drilldown-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5 sm:gap-3"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <Link className={secondaryLinkClass} to={returnToFrameHref ?? frameTabHref}>
              {returnToFrameHref
                ? t('frameInbox.backToFrame')
                : tSafety('unifiedInbox.backToInbox')}
            </Link>
            <p className="hidden text-sm text-slate-600 sm:block">{t('episodes.intro')}</p>
          </div>
        </nav>
        <Inbox
          key={credential.nonce}
          {...props}
          session={session}
          scope={credential.nonce}
          sites={sites}
          returnToFrameHref={returnToFrameHref}
        />
      </>
    );
  }

  const inbox: ContextType<typeof SafetyInboxContext> =
    showUnifiedInbox && inboxMode
      ? {
          scope: credential.nonce,
          mode,
          status: alertStatus,
          alertType,
          detailOnly: mode !== 'legacy',
          activeSiteId: alertSiteId,
          activeAlertId: alertSiteId ? alertId : undefined,
          selectedAlertIds: selection.scope === selectionScope ? selection.ids : [],
          toggleAlert,
          findingHref: (targetSiteId, targetAlertId) => {
            const next = new URLSearchParams(params);
            next.set('tab', mode === 'frames' ? 'ppe-frames' : 'episodes');
            next.set('siteId', targetSiteId);
            next.set('alertId', targetAlertId);
            next.set('alertStatus', alertStatus);
            next.delete('inboxView');
            return `/incidents?${next}`;
          },
          closeDetail: () => {
            const next = new URLSearchParams(params);
            next.delete('alertId');
            setParams(next);
          },
        }
      : null;
  const groupedDetail = Boolean(inbox?.detailOnly && alertId && alertSiteId);
  return (
    <SafetyInboxContext.Provider value={inbox}>
      <div className={isDashboard ? 'w-full min-w-0' : 'w-full min-w-0 space-y-2.5 sm:space-y-4'}>
        {inbox && mode !== 'legacy' && (
          <div className="flex flex-wrap items-end justify-between gap-2 px-1">
            <h1 className="text-xl font-bold">{tSafety('unifiedInbox.title')}</h1>
            <label className="flex items-center gap-2 text-sm">
              {tSafety('unifiedInbox.statusFilter')}
              <select
                value={alertStatus}
                className="rounded-md border px-2 py-1.5"
                onChange={(event) => {
                  const next = new URLSearchParams(params);
                  next.set('alertStatus', event.target.value);
                  setParams(next);
                }}
              >
                <option value="ALL">{t('common.all_statuses_8ee573')}</option>
                {safetyInboxAlertStatuses.map((status) => (
                  <option key={status} value={status}>
                    {status === 'PENDING_REVIEW'
                      ? tSafety('unifiedInbox.pendingReview')
                      : localizedLabel(status)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <div
          className={
            groupedDetail
              ? 'grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]'
              : 'contents'
          }
        >
          <div className={groupedDetail ? 'min-w-0 space-y-2.5' : 'contents'}>{topSlot}</div>
          <div className={groupedDetail ? 'min-w-0 max-xl:order-first' : 'contents'}>
            <SafetyInboxScopeContext.Provider value={credential.nonce}>
              {inbox || renderChildren ? children : null}
            </SafetyInboxScopeContext.Provider>
          </div>
        </div>
      </div>
    </SafetyInboxContext.Provider>
  );
}
