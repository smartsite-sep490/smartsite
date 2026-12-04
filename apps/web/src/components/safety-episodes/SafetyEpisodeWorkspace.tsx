import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import { ApiError, type LoginResponse } from '@smartsite/api-client';
import { useTranslation } from 'react-i18next';
import { useManagementClient } from '../../features/auth/auth-session';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import './tracked-episode-workspace-catalog';
import { resolveSafetyIncidentsMode } from '../safety/safety-operations-navigation';
import { Card } from '../ui';
import { SafetyEpisodeInbox as Inbox } from './SafetyEpisodeInbox';
import { FramePpeInbox } from '../../FramePpeInbox';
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

interface UnifiedInboxHeaderProps {
  apiUrl: string;
  session: Session;
  credentialNonce: string;
  sites: string[];
  matchedOfficerSiteId?: string;
  siteDenied: boolean;
  mode: 'frames' | 'legacy';
  frameTabHref: string;
  legacyTabHref: string;
  identificationAllowed: boolean;
  identificationHref: string;
  onUnauthorized?: () => void;
}

interface LegacyAlertCountResult {
  total: number | null;
  firstNonZeroSiteId?: string;
}

function useOptionalLegacyAlertCount({
  apiUrl,
  token,
  scope,
  siteIds,
  selectedSiteId,
  enabled,
  onUnauthorized,
}: {
  apiUrl: string;
  token: string;
  scope: string;
  siteIds: readonly string[];
  selectedSiteId?: string;
  enabled: boolean;
  onUnauthorized?: () => void;
}): LegacyAlertCountResult {
  const client = useManagementClient(apiUrl);
  const targetSites = selectedSiteId ? [selectedSiteId] : [...siteIds];
  const canQuery =
    enabled &&
    Boolean(token) &&
    targetSites.length > 0 &&
    typeof client?.listSafetyAlerts === 'function';

  const query = useQuery({
    queryKey: ['unified-inbox-legacy-count', apiUrl, scope, selectedSiteId ?? 'ALL', targetSites],
    queryFn: async ({ signal }): Promise<LegacyAlertCountResult> => {
      const results = await Promise.all(
        targetSites.map(async (siteId) => ({
          siteId,
          page: await client.listSafetyAlerts(token, siteId, { offset: 0, limit: 1 }, { signal }),
        })),
      );
      if (results.some((item) => typeof item.page?.total !== 'number')) {
        return { total: null };
      }
      let total = 0;
      let firstNonZeroSiteId: string | undefined;
      for (const item of results) {
        const siteTotal = item.page.total;
        total += siteTotal;
        if (siteTotal > 0 && !firstNonZeroSiteId) {
          firstNonZeroSiteId = item.siteId;
        }
      }
      return { total, firstNonZeroSiteId };
    },
    enabled: canQuery,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  const handledUnauthorizedErrorRef = useRef<unknown>(null);

  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) {
      if (handledUnauthorizedErrorRef.current === query.error) return;
      handledUnauthorizedErrorRef.current = query.error;
      onUnauthorized?.();
      return;
    }
    handledUnauthorizedErrorRef.current = null;
  }, [query.error, onUnauthorized]);

  if (!canQuery || query.isError || !query.isSuccess) return { total: null };
  return query.data ?? { total: null };
}

function UnifiedInboxBar({
  mode,
  frameTabHref,
  legacyTabHref,
  legacyAlertCount,
  identificationAllowed,
  identificationHref,
}: {
  mode: 'frames' | 'legacy';
  frameTabHref: string;
  legacyTabHref: string;
  legacyAlertCount: number | null;
  identificationAllowed: boolean;
  identificationHref: string;
}) {
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const segmentClass = (active: boolean) =>
    active
      ? 'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#0F172A] px-3 text-xs font-semibold whitespace-nowrap text-white shadow-2xs transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:text-sm'
      : 'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap text-slate-700 transition-colors hover:bg-white hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:text-sm';

  return (
    <div
      data-testid="safety-inbox-switcher-bar"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5 sm:gap-3"
    >
      <nav
        aria-label={tSafety('unifiedInbox.viewsAria')}
        data-testid="safety-inbox-view-switch"
        className="flex w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/90 bg-slate-100/80 p-1 sm:w-auto sm:flex-wrap sm:overflow-visible"
      >
        <Link
          data-testid="safety-inbox-tab-frames"
          aria-current={mode === 'frames' ? 'page' : undefined}
          className={segmentClass(mode === 'frames')}
          to={frameTabHref}
        >
          {tSafety('unifiedInbox.framesTab')}
        </Link>
        <Link
          data-testid="safety-inbox-tab-legacy"
          aria-current={mode === 'legacy' ? 'page' : undefined}
          className={segmentClass(mode === 'legacy')}
          to={legacyTabHref}
        >
          <span>{tSafety('unifiedInbox.legacyTab')}</span>
          {typeof legacyAlertCount === 'number' && legacyAlertCount > 0 && (
            <span
              data-testid="safety-inbox-legacy-count"
              aria-label={tSafety('unifiedInbox.legacyCountAria', { count: legacyAlertCount })}
              className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums leading-none ${
                mode === 'legacy'
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-100 text-amber-900 border border-amber-300/80'
              }`}
            >
              {legacyAlertCount}
            </span>
          )}
        </Link>
      </nav>
      {identificationAllowed && (
        <Link
          className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium whitespace-nowrap text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:text-sm"
          to={identificationHref}
        >
          {tSafety('episodes.identificationWorkspaceNav')}
        </Link>
      )}
    </div>
  );
}

function UnifiedInboxHeader({
  apiUrl,
  session,
  credentialNonce,
  sites,
  matchedOfficerSiteId,
  siteDenied,
  mode,
  frameTabHref,
  legacyTabHref,
  identificationAllowed,
  identificationHref,
  onUnauthorized,
}: UnifiedInboxHeaderProps) {
  const legacyAlertCount = useOptionalLegacyAlertCount({
    apiUrl,
    token: session.accessToken,
    scope: credentialNonce,
    siteIds: sites,
    selectedSiteId: matchedOfficerSiteId,
    enabled: !siteDenied,
    onUnauthorized,
  });

  const fallbackLegacySiteId =
    !matchedOfficerSiteId && !siteDenied
      ? (legacyAlertCount.firstNonZeroSiteId ?? sites[0])
      : undefined;
  const effectiveLegacyTabHref = fallbackLegacySiteId
    ? `/incidents?${new URLSearchParams({
        tab: 'alerts',
        inboxView: 'legacy',
        siteId: fallbackLegacySiteId,
      })}`
    : legacyTabHref;

  return (
    <>
      <UnifiedInboxBar
        mode={mode}
        frameTabHref={frameTabHref}
        legacyTabHref={effectiveLegacyTabHref}
        legacyAlertCount={legacyAlertCount.total}
        identificationAllowed={identificationAllowed}
        identificationHref={identificationHref}
      />
      {mode === 'frames' && (
        <FramePpeInbox
          apiUrl={apiUrl}
          session={session}
          legacyAlertCount={legacyAlertCount.total}
          legacyAlertsHref={effectiveLegacyTabHref}
        />
      )}
    </>
  );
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
  const hasQueryClient = Boolean(useContext(QueryClientContext));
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
      r.siteId &&
      ['SAFETY_OFFICER', 'SITE_MANAGER', 'CONTRACTOR_REPRESENTATIVE'].includes(r.role)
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
  const officerSiteDenied = rawSiteParam !== null && !matchedOfficerSiteId;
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
  const frameTabHref = `/incidents?${frameTabSearch}`;

  const legacyTabSearch = new URLSearchParams({ tab: 'alerts', inboxView: 'legacy' });
  const defaultLegacySiteId = !officerSiteDenied ? (matchedOfficerSiteId ?? sites[0]) : undefined;
  if (defaultLegacySiteId) legacyTabSearch.set('siteId', defaultLegacySiteId);
  const legacyTabHref = `/incidents?${legacyTabSearch}`;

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

  const showIdentificationDenied = !isDashboard && mode === 'identification' && !identificationAllowed;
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
    (mode === 'frames' || mode === 'legacy') &&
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
  const renderChildren =
    isDashboard || (!isDenied && (mode === 'legacy' || mode === 'operations'));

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
    topSlot = hasQueryClient ? (
      <UnifiedInboxHeader
        apiUrl={props.apiUrl}
        session={session}
        credentialNonce={credential.nonce}
        sites={sites}
        matchedOfficerSiteId={matchedOfficerSiteId}
        siteDenied={officerSiteDenied}
        mode={mode}
        frameTabHref={frameTabHref}
        legacyTabHref={legacyTabHref}
        identificationAllowed={identificationAllowed}
        identificationHref={identificationHref}
        onUnauthorized={props.onSignOut}
      />
    ) : (
      <>
        <UnifiedInboxBar
          mode={mode}
          frameTabHref={frameTabHref}
          legacyTabHref={legacyTabHref}
          legacyAlertCount={null}
          identificationAllowed={identificationAllowed}
          identificationHref={identificationHref}
        />
        {mode === 'frames' && (
          <FramePpeInbox
            apiUrl={props.apiUrl}
            session={session}
            legacyAlertCount={null}
            legacyAlertsHref={legacyTabHref}
          />
        )}
      </>
    );
  } else if (showEpisodes && session) {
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
          {identificationAllowed && (
            <Link className={secondaryLinkClass} to={identificationHref}>
              {tSafety('episodes.identificationWorkspaceNav')}
            </Link>
          )}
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
          fallback={
            <Card role="status">{tSafety('episodes.identificationWorkspaceLoading')}</Card>
          }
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

  return (
    <div className={isDashboard ? 'w-full min-w-0' : 'w-full min-w-0 space-y-2.5 sm:space-y-4'}>
      {topSlot}
      {renderChildren ? children : null}
    </div>
  );
}
