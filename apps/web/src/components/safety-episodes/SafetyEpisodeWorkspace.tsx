import { lazy, Suspense, useState, type ContextType, type ReactNode } from 'react';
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
import { SafetyInboxContext, type InboxAlertStatus } from './safety-inbox-context';
import { MAX_MULTI_ALERT_IDS } from './tracked-episode-finding-link';
import {
  isSafetyIdentificationRouteEnabled,
  matchCanonicalId,
  sanitizeSafetyFrameKey,
  sanitizeSafetyQueryId,
  sanitizeSafetyUuid,
  uniqueCanonicalIds,
} from './safetyUrlParams';

const IdentificationWorkspace = lazy(() =>
  import('../safety-identification/SafetyIdentificationWorkspace').then((module) => ({
    default: module.SafetyIdentificationWorkspace,
  })),
);

type Session = Pick<LoginResponse, 'accessToken' | 'user'>;

interface Props {
  apiUrl: string;
  session: Session | null;
  children: ReactNode;
  enableIdentification?: boolean;
  onSignOut?: () => void;
}

/** Coordinates unified Safety Inbox, person episode drill-down, C02 identification, and operational views. */
export function SafetyEpisodeWorkspace({
  session,
  children,
  enableIdentification,
  ...props
}: Props) {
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
  const identificationSites = uniqueCanonicalIds(
    session?.user.roleAssignments.flatMap((r) =>
      r.siteId && ['SAFETY_OFFICER', 'SITE_MANAGER'].includes(r.role) ? [r.siteId] : [],
    ) ?? [],
  );
  const operationalSites = uniqueCanonicalIds(
    session?.user.roleAssignments.flatMap((r) =>
      r.siteId && ['SAFETY_OFFICER', 'SITE_MANAGER', 'CONTRACTOR_REPRESENTATIVE'].includes(r.role)
        ? [r.siteId]
        : [],
    ) ?? [],
  );

  const c02Enabled = isSafetyIdentificationRouteEnabled(enableIdentification);
  const allowed =
    Boolean(session?.accessToken) &&
    Boolean(session?.user.isActive) &&
    !session?.user.mustChangePassword &&
    sites.length > 0;
  const identificationAllowed =
    c02Enabled &&
    Boolean(session?.accessToken) &&
    Boolean(session?.user.isActive) &&
    !session?.user.mustChangePassword &&
    identificationSites.length > 0;

  const rawSiteParam = params.get('siteId');
  const matchedOfficerSiteId = matchCanonicalId(sites, rawSiteParam);
  const matchedIdentificationSiteId = matchCanonicalId(identificationSites, rawSiteParam);
  const matchedOperationalSiteId = matchCanonicalId(operationalSites, rawSiteParam);
  const isNonOfficerOperationalSite =
    rawSiteParam !== null && !matchedOfficerSiteId && Boolean(matchedOperationalSiteId);
  const scopedSite = Boolean(matchedOfficerSiteId);
  const identificationScopedSite = Boolean(matchedIdentificationSiteId);
  const siteId = matchedOfficerSiteId ?? matchedIdentificationSiteId;

  const mode = resolveSafetyIncidentsMode(params, {
    hasOfficerInboxAccess: allowed && !isNonOfficerOperationalSite,
    identificationEnabled: c02Enabled,
  });

  const originCameraId = sanitizeSafetyUuid(params.get('cameraId'))?.toLowerCase();
  const frameTarget = new URLSearchParams({ tab: 'ppe-frames' });
  if (matchedOfficerSiteId) frameTarget.set('siteId', matchedOfficerSiteId);
  if (matchedOfficerSiteId && originCameraId) frameTarget.set('cameraId', originCameraId);

  const originFrameKey = sanitizeSafetyFrameKey(params.get('frameKey'));
  const validRecipientId = sanitizeSafetyQueryId(params.get('recipientId'));
  const validOriginRecipientId = sanitizeSafetyUuid(params.get('originRecipientId'));
  const validInitialEpisodeId = sanitizeSafetyQueryId(params.get('episodeId'));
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
  const identificationReturnsToFrame =
    mode === 'identification' &&
    Boolean(matchedOfficerSiteId) &&
    !validOriginRecipientId &&
    Boolean(originFrameKey);
  if ((returnToFrame || identificationReturnsToFrame) && originFrameKey) {
    frameTarget.set('frameKey', originFrameKey);
  }
  if (rawStatus) frameTarget.set('alertStatus', alertStatus);
  if (alertType) frameTarget.set('alertType', alertType);
  const returnToFrameHref = returnToFrame ? `/incidents?${frameTarget}` : undefined;

  const baseSafetySearch = new URLSearchParams();
  if (matchedOfficerSiteId) {
    baseSafetySearch.set('siteId', matchedOfficerSiteId);
  } else if (matchedIdentificationSiteId) {
    baseSafetySearch.set('siteId', matchedIdentificationSiteId);
  }
  const baseSafetyHref =
    baseSafetySearch.size > 0 ? `/incidents?${baseSafetySearch}` : '/incidents';

  const frameTabSearch = new URLSearchParams({ tab: 'ppe-frames' });
  if (matchedOfficerSiteId) frameTabSearch.set('siteId', matchedOfficerSiteId);
  if (rawStatus || alertStatus === 'ALL') frameTabSearch.set('alertStatus', alertStatus);
  if (alertType) frameTabSearch.set('alertType', alertType);
  const frameTabHref = `/incidents?${frameTabSearch}`;

  const identificationTarget = new URLSearchParams({ tab: 'identification' });
  if (matchedIdentificationSiteId) identificationTarget.set('siteId', matchedIdentificationSiteId);
  const identificationHref = `/incidents?${identificationTarget}`;

  let identificationBackHref = baseSafetyHref;
  let identificationBackLabel = t('episodes.back');
  if (mode === 'identification' && allowed && matchedOfficerSiteId && validOriginRecipientId) {
    const backSearch = new URLSearchParams({
      tab: 'episodes',
      siteId: matchedOfficerSiteId,
      recipientId: validOriginRecipientId,
    });
    if (originFrameKey) backSearch.set('frameKey', originFrameKey);
    if (originCameraId) backSearch.set('cameraId', originCameraId);
    identificationBackHref = `/incidents?${backSearch}`;
    identificationBackLabel = tSafety('episodes.identificationBackToEpisode');
  } else if (identificationReturnsToFrame) {
    identificationBackHref = `/incidents?${frameTarget}`;
    identificationBackLabel = t('frameInbox.backToFrame');
  }

  const secondaryLinkClass =
    'inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium whitespace-nowrap text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:text-sm';

  const showIdentificationDenied =
    !isDashboard && mode === 'identification' && !identificationAllowed;
  const showOfficerDenied =
    !isDashboard &&
    (mode === 'frames' || mode === 'episodes') &&
    (!allowed || isNonOfficerOperationalSite);
  const isDenied = showIdentificationDenied || showOfficerDenied;
  const showUnifiedInbox =
    !isDashboard &&
    !isDenied &&
    allowed &&
    !isNonOfficerOperationalSite &&
    inboxMode &&
    Boolean(session);
  const showEpisodes = !isDashboard && !isDenied && mode === 'episodes' && Boolean(session);
  const showIdentification =
    !isDashboard && !isDenied && mode === 'identification' && Boolean(session);
  const showManagerIdentificationShortcut =
    !isDashboard &&
    !isDenied &&
    mode === 'operations' &&
    (!allowed || isNonOfficerOperationalSite) &&
    identificationAllowed &&
    (!rawSiteParam || Boolean(matchedIdentificationSiteId));
  const renderChildren = isDashboard || (!isDenied && (mode === 'legacy' || mode === 'operations'));

  let topSlot: ReactNode = null;
  if (showIdentificationDenied) {
    topSlot = <Card role="alert">{t('episodes.denied')}</Card>;
  } else if (showOfficerDenied) {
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
  } else if (showIdentification && session) {
    topSlot = (
      <>
        <nav
          aria-label={t('episodes.views')}
          data-testid="safety-identification-context-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5 sm:gap-3"
        >
          <Link className={secondaryLinkClass} to={identificationBackHref}>
            {identificationBackLabel}
          </Link>
          <p className="hidden min-w-[min(100%,18rem)] flex-1 text-right text-sm text-slate-600 sm:block">
            {tSafety('episodes.identificationWorkspaceIntro')}
          </p>
        </nav>
        <Suspense
          fallback={<Card role="status">{tSafety('episodes.identificationWorkspaceLoading')}</Card>}
        >
          <IdentificationWorkspace
            key={credential.nonce}
            {...props}
            session={session}
            initialSiteId={identificationScopedSite ? siteId : undefined}
            initialEpisodeId={validInitialEpisodeId}
            originRecipientId={scopedSite ? validOriginRecipientId : undefined}
            originFrameKey={scopedSite ? originFrameKey : undefined}
            originCameraId={scopedSite ? originCameraId : undefined}
            onClearOrigin={() => {
              if (
                !params.has('episodeId') &&
                !params.has('originRecipientId') &&
                !params.has('frameKey') &&
                !params.has('cameraId')
              ) {
                return;
              }
              const next = new URLSearchParams(params);
              next.delete('episodeId');
              next.delete('originRecipientId');
              next.delete('frameKey');
              next.delete('cameraId');
              setParams(next, { replace: true });
            }}
            onActiveSiteChange={(nextSiteId) => {
              const matchedNextSite = matchCanonicalId(identificationSites, nextSiteId);
              if (!matchedNextSite) return;
              const next = new URLSearchParams(params);
              next.set('siteId', matchedNextSite);
              next.delete('episodeId');
              next.delete('originRecipientId');
              next.delete('frameKey');
              next.delete('cameraId');
              setParams(next, { replace: true });
            }}
          />
        </Suspense>
      </>
    );
  } else if (showManagerIdentificationShortcut) {
    topSlot = (
      <div className="flex shrink-0 justify-end border-b border-slate-200 pb-2.5">
        <Link className={secondaryLinkClass} to={identificationHref}>
          {tSafety('episodes.identificationWorkspaceNav')}
        </Link>
      </div>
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
            {inbox || renderChildren ? children : null}
          </div>
        </div>
      </div>
    </SafetyInboxContext.Provider>
  );
}
