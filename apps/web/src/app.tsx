import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  getBackendHealth,
  type SafetyAlertStatus,
  type SafetyAlertType,
} from '@smartsite/api-client';
import { RefreshCooldown } from './features/auth/web-session';
import { AppLayout, type ActiveTab } from './components/layout/AppLayout';
const loadRestrictedZoneView = () =>
  import('./components/zones/RestrictedZoneView').then((module) => ({
    default: module.RestrictedZoneView,
  }));
const RestrictedZoneView = lazy(loadRestrictedZoneView);
const loadPpeMonitorWorkspace = () =>
  import('./components/ppe/PpeMonitorWorkspace').then((module) => ({
    default: module.PpeMonitorWorkspace,
  }));
const PpeMonitorWorkspace = lazy(loadPpeMonitorWorkspace);
import { SafetyRouteBoundary } from './components/layout/SafetyRouteBoundary';
import { CameraSetupBoundary } from './components/cameras/CameraSetupBoundary';
import { useMonitorCameraHandoffObserver } from './components/cameras/monitor-camera-handoff';
import { BrowserCameraCaptureProvider } from './components/cameras/BrowserCameraCaptureProvider';
import { buildCameraTabTarget } from './components/cameras/camera-navigation';
import { DashboardView } from './components/dashboard/DashboardView';
import { LandingPage } from './components/landing/LandingPage';
import {
  legacySafetyHref,
  safetyViewFromSearch,
  safetyViewHref,
} from './components/safety/safety-operations-navigation';
import { SafetyAlertsView } from './components/alerts/SafetyAlertsView';
import type { RelatedAlertFilter } from './components/safety/safety-context';
import { SafetyEpisodeWorkspace } from './components/safety-episodes/SafetyEpisodeWorkspace';
import { parseInitialAlertIdsParam } from './components/safety-episodes/tracked-episode-finding-link';
import { AccessControlView } from './components/access/AccessControlView';
import { VisitorRegistrationView } from './components/access/visitor/VisitorRegistrationView';
import {
  useAuth,
  useRestoreSession,
  useCurrentUser,
  useLogout,
  SessionExpiredModal,
} from './features/auth/auth-session';
import { LoginScreen } from './features/auth/LoginScreen';
import { RegisterScreen } from './features/auth/RegisterScreen';
import { ChangePasswordScreen } from './features/auth/ChangePasswordScreen';
import { WorkforceView } from './components/workforce/components/WorkforceView';
import { SiteSetupView } from './components/workforce/components/SiteSetupView';
import { ScheduleSetupView } from './components/workforce/components/ScheduleSetupView';
import { useTranslation } from 'react-i18next';
import { AccountsView } from './features/accounts/AccountsView';
import { AssignedWorkView } from './components/contractor/AssignedWorkView';
import { ContractorDashboardView } from './components/contractor/ContractorDashboardView';
import { WorkerOnboardingView } from './components/workforce/components/WorkerOnboardingView';
import { WorkerDocumentsView } from './components/workforce/components/WorkerDocumentsView';
import { workspaceTabs, defaultWorkspace } from './features/auth/workspace-access';

const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';

interface AlertsNavigationContext {
  alertType?: SafetyAlertType;
  siteId?: string;
  alertId?: string;
  status?: SafetyAlertStatus;
}

function AccountWelcomeScreen() {
  const { t } = useTranslation();

  return (
    <main
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="relative isolate flex min-h-screen items-center justify-center overflow-hidden bg-[#041D2E] px-6 text-center text-white"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-80 w-80 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#F66B17]/15 blur-[100px]"
      />
      <div className="flex w-full max-w-sm flex-col items-center">
        <div className="mb-7 flex h-20 w-20 items-center justify-center rounded-[1.65rem] border border-white/15 bg-white p-2 shadow-[0_16px_55px_rgba(246,107,23,0.22)]">
          <img
            src="/smartsite-app-icon-white.png"
            alt=""
            className="h-full w-full object-contain"
          />
        </div>
        <p className="text-3xl font-black tracking-tight">
          Smart<span className="text-[#F66B17]">Site</span>
        </p>
        <h1 className="mt-8 text-xl font-bold">{t('auth.welcomeBack')}</h1>
        <p className="mt-2 text-sm leading-6 text-slate-300">{t('auth.preparingWorkspace')}</p>
        <div aria-hidden="true" className="mt-8 h-1 w-40 overflow-hidden rounded-full bg-white/10">
          <div className="welcome-progress-fill h-full w-2/5 rounded-full bg-[#F66B17]" />
        </div>
      </div>
    </main>
  );
}

const loadCameraSetupRoute = () =>
  import('./components/cameras/CameraSetupRoute').then(({ CameraSetupRoute }) => ({
    default: CameraSetupRoute,
  }));
const CameraSetupRoute = lazy(loadCameraSetupRoute);

interface ProtectedRoutesProps {
  defaultAuthTab: string;
  alertsContext?: AlertsNavigationContext;
  onClearAlertsContext: () => void;
  onNavigate: (tab: ActiveTab, context?: AlertsNavigationContext) => void;
}

function ProtectedRoutes({
  defaultAuthTab,
  alertsContext,
  onClearAlertsContext,
  onNavigate,
}: ProtectedRoutesProps) {
  const { t } = useTranslation();
  const { manager, accessToken, epoch, triggerSessionExpired } = useAuth();
  const currentUser = useCurrentUser(apiUrl);
  useMonitorCameraHandoffObserver({
    apiUrl,
    manager,
    epoch,
    accessToken,
    user: currentUser.data,
  });
  const profile = currentUser;
  const logout = useLogout(apiUrl);
  const location = useLocation();
  const navigate = useNavigate();
  const warmableTabs = accessToken ? workspaceTabs(currentUser.data?.roleAssignments ?? []) : [];
  const canWarmPpe = warmableTabs.includes('ppe');
  const canWarmZones = warmableTabs.includes('zones');
  useEffect(() => {
    if (location.pathname === '/camera-setup') {
      if (canWarmPpe) void loadPpeMonitorWorkspace().catch(() => undefined);
      if (canWarmZones) void loadRestrictedZoneView().catch(() => undefined);
    } else if (location.pathname === '/ppe' && canWarmZones) {
      void loadRestrictedZoneView().catch(() => undefined);
    } else if (location.pathname === '/zones' && canWarmPpe) {
      void loadPpeMonitorWorkspace().catch(() => undefined);
    }
  }, [location.pathname, canWarmPpe, canWarmZones]);
  const incidentLink = new URLSearchParams(location.search);

  if (!accessToken) {
    const monitor =
      location.pathname === '/ppe' || location.pathname === '/zones'
        ? location.pathname
        : undefined;
    const state = monitor
      ? { monitor, siteId: incidentLink.get('siteId'), cameraId: incidentLink.get('cameraId') }
      : undefined;
    return <Navigate to="/login" replace state={state} />;
  }

  if (currentUser.isPending) {
    return <AccountWelcomeScreen />;
  }
  if (currentUser.isError) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-4">
        <p role="alert">{t('auth.loadAccountError')}</p>
        <button type="button" onClick={() => currentUser.refetch()}>
          {t('accounts.retry')}
        </button>
      </main>
    );
  }
  const allowedTabs = workspaceTabs(currentUser.data?.roleAssignments ?? []);
  const fallback = defaultWorkspace(currentUser.data?.roleAssignments ?? []);
  if (allowedTabs.length === 0) {
    return (
      <main className="p-8" role="status">
        {t('auth.noAssignedRoles')}
        <button type="button" className="ml-4 underline" onClick={() => logout.mutate()}>
          {t('shell.signOut')}
        </button>
      </main>
    );
  }
  if (
    location.pathname === '/access' &&
    incidentLink.get('tab') === 'zone-permissions' &&
    allowedTabs.includes('zone-permissions')
  ) {
    const next = new URLSearchParams(incidentLink);
    next.delete('tab');
    return <Navigate to={`/zone-permissions${next.size > 0 ? `?${next}` : ''}`} replace />;
  }
  if (
    location.pathname !== '/account/password' &&
    !allowedTabs.includes(location.pathname.slice(1))
  ) {
    return <Navigate to={`/${fallback}`} replace />;
  }

  const legacy = location.pathname === '/incidents' ? legacySafetyHref(incidentLink) : null;
  if (legacy) return <Navigate to={legacy} replace />;
  const hasRelatedAlertsContext =
    location.pathname === '/incidents' && incidentLink.get('inboxView') === 'context';
  const relatedAlertFilter = hasRelatedAlertsContext
    ? (location.state as { relatedAlertFilter?: RelatedAlertFilter } | null)?.relatedAlertFilter
    : undefined;
  if (hasRelatedAlertsContext && !relatedAlertFilter) {
    const next = new URLSearchParams(incidentLink);
    next.delete('inboxView');
    next.delete('alertStatus');
    return <Navigate to={`/incidents?${next}`} replace />;
  }
  const hasOfficerRoleAtSite = (targetSiteId?: string | null): boolean => {
    const normalized = targetSiteId?.trim().toLowerCase();
    const assignments = currentUser.data?.roleAssignments ?? [];
    if (!normalized) {
      return assignments.some((r) => r.role === 'SAFETY_OFFICER' && Boolean(r.siteId));
    }
    return assignments.some(
      (r) => r.role === 'SAFETY_OFFICER' && r.siteId?.toLowerCase() === normalized,
    );
  };
  const safetyDashboard =
    currentUser.data!.roleAssignments.length > 0 &&
    currentUser.data!.roleAssignments.every((r) => r.role === 'SAFETY_OFFICER');
  const safetyWorkspace = (
    <SafetyEpisodeWorkspace
      apiUrl={apiUrl}
      session={{ accessToken, user: profile.data! }}
      onSignOut={() => logout.mutate()}
    >
      <SafetyAlertsView
        view={
          location.pathname === '/dashboard'
            ? 'Overview'
            : safetyViewFromSearch(
                incidentLink,
                hasOfficerRoleAtSite(incidentLink.get('siteId')) ? 'Alerts' : 'Checklists',
              )
        }
        onViewChange={(next, siteId, options) => {
          const href = safetyViewHref(next, new URLSearchParams({ siteId }));
          if (options?.relatedAlertFilter) {
            navigate(`${href}&inboxView=context&alertStatus=ALL`, {
              state: { relatedAlertFilter: options.relatedAlertFilter },
            });
          } else {
            navigate(href);
          }
        }}
        onRecordSelect={(kind, id, siteId) => {
          const next = new URLSearchParams({
            siteId,
            tab: kind === 'incidentId' ? 'incidents' : 'alerts',
            [kind]: id,
          });
          if (kind === 'alertId') {
            if (incidentLink.get('inboxView') === 'context') next.set('inboxView', 'context');
            const alertStatus = incidentLink.get('alertStatus');
            if (alertStatus) next.set('alertStatus', alertStatus);
          }
          navigate('/incidents?' + next, {
            state: kind === 'alertId' && relatedAlertFilter ? { relatedAlertFilter } : null,
          });
        }}
        onSiteChange={(siteId) => {
          onClearAlertsContext();
          const current = new URLSearchParams(location.search);
          const currentTab = current.get('tab');
          const wasLegacyAlertView =
            current.get('inboxView') === 'legacy' ||
            Boolean(current.get('alertId')?.trim()) ||
            currentTab === 'alerts';
          const next = new URLSearchParams(current);
          next.set('siteId', siteId);
          for (const key of [
            'incidentId',
            'actionId',
            'alertId',
            'alertIds',
            'checklistId',
            'taskId',
            'workerId',
          ])
            next.delete(key);
          if (wasLegacyAlertView && (!currentTab || currentTab === 'alerts')) {
            next.delete('inboxView');
            if (hasOfficerRoleAtSite(siteId)) {
              next.set('tab', 'alerts');
            } else {
              next.delete('tab');
              next.delete('inboxView');
            }
          } else if (
            currentTab &&
            ['ppe-frames', 'episodes'].includes(currentTab) &&
            !hasOfficerRoleAtSite(siteId)
          ) {
            next.delete('tab');
            next.delete('inboxView');
          }
          navigate(location.pathname + '?' + next);
        }}
        onAlertIdsConsumed={(createdIncidentId) => {
          const next = new URLSearchParams(location.search);
          const hadAlertIds = next.has('alertIds');
          next.delete('alertIds');
          if (createdIncidentId) {
            next.delete('inboxView');
            next.delete('alertId');
            next.set('tab', 'incidents');
            next.set('incidentId', createdIncidentId);
            if (!next.get('siteId') && alertsContext?.siteId) {
              next.set('siteId', alertsContext.siteId);
            }
          } else if (!hadAlertIds) {
            return;
          }
          navigate(`${location.pathname}${next.size > 0 ? `?${next}` : ''}`, { replace: true });
        }}
        key={profile.data!.id}
        authenticatedSession={{ accessToken, user: profile.data! }}
        onSignOut={() => logout.mutate()}
        apiUrl={apiUrl}
        initialSiteId={incidentLink.get('siteId') ?? alertsContext?.siteId}
        initialIncidentId={incidentLink.get('incidentId') ?? undefined}
        initialChecklistId={incidentLink.get('checklistId') ?? undefined}
        initialActionId={incidentLink.get('actionId') ?? undefined}
        initialDocumentWorkerId={
          incidentLink.get('tab') === 'documents'
            ? (incidentLink.get('workerId') ?? undefined)
            : undefined
        }
        initialAlertId={incidentLink.get('alertId') ?? alertsContext?.alertId}
        initialRelatedAlertFilter={relatedAlertFilter}
        suggestedWorkerId={
          location.state?.incidentHref === location.pathname + location.search &&
          typeof location.state.suggestedWorkerId === 'string'
            ? location.state.suggestedWorkerId
            : undefined
        }
        initialAlertIds={(() => {
          const parsed = parseInitialAlertIdsParam(incidentLink.get('alertIds'));
          return parsed.length > 0 ? parsed : undefined;
        })()}
        initialStatus={incidentLink.get('alertId')?.trim() ? undefined : alertsContext?.status}
        initialType={incidentLink.get('alertId')?.trim() ? undefined : alertsContext?.alertType}
      />
    </SafetyEpisodeWorkspace>
  );

  return (
    <AppLayout onSelectTab={onNavigate}>
      <BrowserCameraCaptureProvider
        key={`${currentUser.data!.id}:${epoch ?? 0}`}
        apiUrl={apiUrl}
        token={accessToken}
        authorizedSiteIds={
          currentUser.data!.isActive !== false
            ? currentUser
                .data!.roleAssignments.filter((role) => role.role === 'SITE_MANAGER' && role.siteId)
                .map((role) => role.siteId!)
            : []
        }
        onRevoked={triggerSessionExpired}
      >
        <Routes>
          <Route
            path="/account/password"
            element={
              <ChangePasswordScreen
                apiUrl={apiUrl}
                onCancel={() => navigate(`/${fallback}`)}
                onComplete={() =>
                  navigate('/login', { state: { passwordChanged: true }, replace: true })
                }
              />
            }
          />
          <Route path="/" element={<Navigate to={`/${defaultAuthTab}`} replace />} />
          <Route
            path="/dashboard"
            element={
              safetyDashboard ? (
                safetyWorkspace
              ) : defaultAuthTab === 'workforce' ? (
                <Navigate to="/workforce" replace />
              ) : (
                <DashboardView
                  onNavigate={(tab, context) =>
                    context?.siteId && tab === 'site-setup'
                      ? navigate(`/site-setup?siteId=${encodeURIComponent(context.siteId)}`)
                      : onNavigate(tab)
                  }
                />
              )
            }
          />
          <Route path="/workforce" element={<WorkforceView apiUrl={apiUrl} />} />
          <Route path="/site-setup" element={<SiteSetupView apiUrl={apiUrl} />} />
          <Route path="/accounts" element={<AccountsView apiUrl={apiUrl} />} />
          <Route
            path="/assigned-work"
            element={
              <AssignedWorkView apiUrl={apiUrl} token={accessToken} user={currentUser.data!} />
            }
          />
          <Route
            path="/contractor-teams"
            element={<ContractorDashboardView apiUrl={apiUrl} onNavigate={onNavigate} />}
          />
          <Route path="/worker-onboarding" element={<WorkerOnboardingView apiUrl={apiUrl} />} />
          <Route path="/worker-documents" element={<WorkerDocumentsView apiUrl={apiUrl} />} />
          <Route path="/schedule-setup" element={<ScheduleSetupView apiUrl={apiUrl} />} />
          <Route
            path="/access"
            element={<AccessControlView key={location.search} apiUrl={apiUrl} />}
          />
          <Route
            path="/zone-permissions"
            element={
              <AccessControlView key={location.search} apiUrl={apiUrl} section="zone-permissions" />
            }
          />
          <Route
            path="/visitor-passes"
            element={
              <AccessControlView key={location.search} apiUrl={apiUrl} section="visitor-passes" />
            }
          />
          <Route
            path="/ppe"
            element={
              <SafetyRouteBoundary>
                <PpeMonitorWorkspace
                  apiUrl={apiUrl}
                  session={{ accessToken, user: currentUser.data! }}
                  enableFrameInboxLink
                />
              </SafetyRouteBoundary>
            }
          />
          <Route
            path="/camera-setup"
            element={
              <CameraSetupBoundary>
                <Suspense fallback={<p role="status">{t('auth.loadingAccount')}</p>}>
                  <CameraSetupRoute apiUrl={apiUrl} />
                </Suspense>
              </CameraSetupBoundary>
            }
          />

          <Route
            path="/zones"
            element={
              <SafetyRouteBoundary>
                <RestrictedZoneView
                  linkedSiteId={incidentLink.get('siteId') ?? undefined}
                  linkedCameraId={incidentLink.get('cameraId') ?? undefined}
                  authenticatedSession={{ accessToken, user: currentUser.data! }}
                  onSignOut={() => logout.mutate()}
                  apiUrl={apiUrl}
                  onNavigate={(tab, context) => onNavigate(tab, context)}
                />
              </SafetyRouteBoundary>
            }
          />
          <Route
            path="/incidents"
            element={
              profile.data ? (
                safetyWorkspace
              ) : profile.isError ? (
                <div role="alert">
                  {t('auth.loadAccountError')}{' '}
                  <button onClick={() => void profile.refetch()}>{t('accounts.retry')}</button>
                </div>
              ) : (
                <p role="status">{t('auth.loadingAccount')}</p>
              )
            }
          />
          <Route path="*" element={<Navigate to={`/${defaultAuthTab}`} replace />} />
        </Routes>
      </BrowserCameraCaptureProvider>
    </AppLayout>
  );
}

function PublicOnlyRoute({
  children,
  defaultAuthTab,
}: {
  children: React.ReactNode;
  defaultAuthTab: string;
}) {
  const { accessToken } = useAuth();
  if (accessToken) {
    return <Navigate to={`/${defaultAuthTab}`} replace />;
  }
  return <>{children}</>;
}

function RefreshWait({ until, retry }: { until: number; retry?: () => void }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) window.clearInterval(timer);
    }, 500);
    return () => window.clearInterval(timer);
  }, [until]);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 p-6">
      <div className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 text-center">
        <h1 className="text-lg font-bold text-slate-900">{t('auth.refreshWait')}</h1>
        <p role="timer" className="text-sm text-slate-600 tabular-nums">
          {t(retry ? 'auth.refreshLater' : 'auth.refreshAuto', { seconds })}
        </p>
        {retry && (
          <button
            type="button"
            disabled={seconds > 0}
            onClick={retry}
            className="rounded-lg bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
          >
            {t('accounts.retry')}
          </button>
        )}
      </div>
    </main>
  );
}

export function App() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { accessToken, isSessionExpired, dismissSessionExpired } = useAuth();
  const sessionRestore = useRestoreSession(apiUrl);
  const { isLoading: isRestoringSession } = sessionRestore;
  const currentUserQuery = useCurrentUser(apiUrl);
  const currentUser = currentUserQuery.data;

  // Fetch code only during session restoration. The protected route remains
  // responsible for Site validation, catalog reads and opening the socket.
  useEffect(() => {
    if (!isRestoringSession) return;
    const load =
      location.pathname === '/ppe'
        ? loadPpeMonitorWorkspace
        : location.pathname === '/zones'
          ? loadRestrictedZoneView
          : location.pathname === '/camera-setup'
            ? loadCameraSetupRoute
            : undefined;
    // A speculative chunk failure must not prevent login or route recovery.
    if (load) void load().catch(() => undefined);
  }, [isRestoringSession, location.pathname]);

  const defaultAuthTab = defaultWorkspace(currentUser?.roleAssignments ?? []);
  // Only resume read-only monitoring for this account's assigned site.
  // History state is untrusted. Never follow a user-provided redirect URL.
  const { monitor, siteId, cameraId } = location.state ?? {};
  const loginTarget =
    (monitor === '/ppe' || monitor === '/zones') &&
    typeof siteId === 'string' &&
    siteId &&
    typeof cameraId === 'string' &&
    cameraId &&
    currentUser?.roleAssignments.some(
      (a) => a.siteId === siteId && workspaceTabs([a]).includes(monitor.slice(1)),
    )
      ? monitor.slice(1) + '?' + new URLSearchParams({ siteId, cameraId })
      : defaultAuthTab;
  const [alertsContext, setAlertsContext] = useState<AlertsNavigationContext | undefined>();
  const previousPathnameRef = useRef(location.pathname);

  useEffect(() => {
    const previousPathname = previousPathnameRef.current;
    previousPathnameRef.current = location.pathname;
    if (
      previousPathname === '/incidents' &&
      location.pathname !== '/incidents' &&
      alertsContext !== undefined
    ) {
      setAlertsContext(undefined);
    }
  }, [location.pathname, alertsContext]);

  // Backend live health check
  useQuery({
    queryKey: ['backend', apiUrl, 'health'],
    queryFn: ({ signal }) => getBackendHealth(apiUrl, { signal }),
  });

  const handleNavigate = (tab: ActiveTab, context?: AlertsNavigationContext) => {
    if (tab !== 'incidents' || !context) {
      setAlertsContext(undefined);
    }
    if (!context) {
      navigate(buildCameraTabTarget(location.pathname, location.search, tab));
      return;
    }
    if (tab === 'incidents') {
      setAlertsContext(context);
      const next = new URLSearchParams();
      if (context.siteId) next.set('siteId', context.siteId);
      if (context.alertId) {
        next.set('tab', 'alerts');
        next.set('alertId', context.alertId);
      } else if (context.alertType || context.status) {
        next.set('tab', 'alerts');
        if (context.alertType) next.set('alertType', context.alertType);
        if (context.status) next.set('alertStatus', context.status);
      }
      navigate(next.size > 0 ? `/incidents?${next}` : '/incidents');
      return;
    }
    navigate(`/${tab}`);
  };

  if (!accessToken && sessionRestore.failureReason instanceof RefreshCooldown) {
    return (
      <RefreshWait
        until={sessionRestore.failureReason.retryAt}
        retry={sessionRestore.isError ? () => void sessionRestore.refetch() : undefined}
      />
    );
  }

  if (isRestoringSession || (accessToken && !currentUser && !currentUserQuery.isError)) {
    return <AccountWelcomeScreen />;
  }

  if (!accessToken && sessionRestore.isError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div
          role="alert"
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 text-center"
        >
          <h1 className="text-lg font-bold text-slate-900">{t('auth.restoreError')}</h1>
          <p className="text-sm text-slate-600">{t('auth.restoreErrorDesc')}</p>
          <button
            type="button"
            onClick={() => void sessionRestore.refetch()}
            className="rounded-lg bg-[#071A2B] px-4 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            {t('accounts.retry')}
          </button>
        </div>
      </div>
    );
  }

  if (accessToken && currentUserQuery.isError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div
          role="alert"
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 text-center"
        >
          <h1 className="text-lg font-bold text-slate-900">{t('auth.loadAccountError')}</h1>
          <p className="text-sm text-slate-600">{t('auth.loadAccountErrorDesc')}</p>
          <button
            type="button"
            disabled={currentUserQuery.isFetching}
            onClick={() => void currentUserQuery.refetch()}
            className="rounded-lg bg-[#071A2B] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            {t('accounts.retry')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <Routes>
        <Route
          path="/"
          element={
            <LandingPage
              onEnterApp={(tab) => {
                if (accessToken) {
                  navigate(tab ? `/${tab}` : `/${defaultAuthTab}`);
                } else {
                  navigate('/login');
                }
              }}
            />
          }
        />

        <Route
          path="/login"
          element={
            <PublicOnlyRoute defaultAuthTab={loginTarget}>
              <LoginScreen
                onBack={() => navigate('/')}
                onNavigateToRegister={() => navigate('/register')}
              />
            </PublicOnlyRoute>
          }
        />
        <Route
          path="/visits/register"
          element={<VisitorRegistrationView apiUrl={apiUrl} onBack={() => navigate('/login')} />}
        />

        <Route
          path="/register"
          element={
            <PublicOnlyRoute defaultAuthTab={defaultAuthTab}>
              <RegisterScreen
                onBackToLogin={() => navigate('/login')}
                onBackToSite={() => navigate('/')}
              />
            </PublicOnlyRoute>
          }
        />
        <Route
          path="/*"
          element={
            <ProtectedRoutes
              defaultAuthTab={defaultAuthTab}
              alertsContext={alertsContext}
              onClearAlertsContext={() => setAlertsContext(undefined)}
              onNavigate={handleNavigate}
            />
          }
        />
      </Routes>

      <SessionExpiredModal
        open={isSessionExpired}
        onReLogin={() => {
          dismissSessionExpired();
          navigate('/login');
        }}
      />
    </>
  );
}

export default App;
