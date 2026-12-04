// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type LoginResponse,
  type SafetyAlertResponse,
  type SafetyEpisode,
  type SafetyFrameInboxPage,
  type SmartSiteManagementClient,
} from '@smartsite/api-client';
import type { TrackedEpisodeDetail } from '@smartsite/contracts/tracked-episode-frames';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { AppLayout } from '../layout/AppLayout';
import { SafetyAlertsView } from '../alerts/SafetyAlertsView';
import { IncidentView } from '../safety/IncidentView';
import {
  resolveSafetyIncidentsMode,
  safetyViewFromSearch,
  safetyViewHref,
} from '../safety/safety-operations-navigation';
import { useWorkflowCommand } from '../safety/safety-workflow';
import { SafetyEpisodeWorkspace } from './SafetyEpisodeWorkspace';
import {
  TrackedEpisodeEvidenceWorkspace,
  type TrackedEpisodeEvidenceClient,
} from './TrackedEpisodeEvidenceWorkspace';
import { EpisodeLocalDetailSection } from './EpisodeLocalDetailSection';
import {
  parseInitialAlertIdsParam,
  classifyEpisodeFindingForIncident,
  resolveSelectedEligibleAlertIds,
} from './tracked-episode-finding-link';

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const SITE_RIVERSIDE = '11111111-1111-4111-8111-111111111111';
const SITE_OTHER = '22222222-2222-4222-8222-222222222222';
const CAM_A = '33333333-3333-4333-8333-333333333301';
const CAM_B = '33333333-3333-4333-8333-333333333302';
const EPISODE_P1 = '44444444-4444-4444-8444-444444444401';
const EPISODE_P2 = '44444444-4444-4444-8444-444444444402';
const RECIPIENT_P1 = '55555555-5555-4555-8555-555555555501';
const RECIPIENT_P2 = '55555555-5555-4555-8555-555555555502';
const SEGMENT_P1 = '66666666-6666-4666-8666-666666666601';
const ALERT_HAT = 'aaaa1111-1111-4111-8111-111111111111';
const ALERT_VEST = 'bbbb2222-2222-4222-8222-222222222222';
const ALERT_PENDING = 'cccc3333-3333-4333-8333-333333333333';
const ALERT_DISMISSED = 'dddd4444-4444-4444-8444-444444444444';
const ALERT_LINKED = 'eeee5555-5555-4555-8555-555555555555';
const ALERT_UNAVAILABLE = 'ffff6666-6666-4666-8666-666666666666';
const INCIDENT_EXISTING = '99999999-9999-4999-8999-999999999901';
const CONTRACTOR_1 = '88888888-8888-4888-8888-888888888801';
const REP_1 = '77777777-7777-4777-8777-777777777701';
const FRAME_KEY = `tracked:${'a'.repeat(64)}:frame-10`;

const mockClient = vi.hoisted(() => ({
  listSites: vi.fn(),
  listPreviewCameras: vi.fn(),
  listSafetyFrameInbox: vi.fn(),
  listSafetyEpisodeInbox: vi.fn(),
  getSafetyEpisode: vi.fn(),
  getTrackedEpisode: vi.fn(),
  listTrackedEpisodeObservations: vi.fn(),
  readTrackedEpisodeMedia: vi.fn(),
  getTrackedObservationIdentity: vi.fn(),
  readSafetyEpisodeInbox: vi.fn(),
  listSafetyAlerts: vi.fn(),
  getSafetyAlert: vi.fn(),
  reviewSafetyAlert: vi.fn(),
  listIncidents: vi.fn(),
  getIncident: vi.fn(),
  createIncident: vi.fn(),
  listSafetyContractors: vi.fn(),
  listSafetyAssignees: vi.fn(),
  listIncidentWorkers: vi.fn(),
  listZones: vi.fn(),
  safetyServerTime: vi.fn(),
  listSafetyChecklists: vi.fn(),
  listSafetyIdentificationRequests: vi.fn(),
  getSafetyOverview: vi.fn(),
  listSafetyOverviewTeams: vi.fn(),
  listSafetyOverviewContractors: vi.fn(),
  getSafetyTeamOptions: vi.fn(),
  listNotifications: vi.fn(),
  getUnreadNotificationCount: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  user: null as LoginResponse['user'] | null,
  accessToken: 'synthetic-unified-token',
}));

vi.mock('../../features/auth/auth-session', () => ({
  useManagementClient: () => mockClient,
  useCurrentUser: () => ({ data: authState.user }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('../../features/notifications/NotificationBell', () => ({
  NotificationBell: () => <button type="button">Notifications</button>,
}));

function makeOfficerSession(
  siteIds: string[] = [SITE_RIVERSIDE],
): Pick<LoginResponse, 'accessToken' | 'user'> {
  return {
    accessToken: authState.accessToken,
    user: {
      id: '00000000-0000-4000-8000-000000000010',
      username: 'antoan.riverside',
      displayName: 'Cán bộ an toàn Riverside',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: siteIds.map((siteId) => ({ role: 'SAFETY_OFFICER', siteId })),
    },
  };
}

function makeManagerSession(): Pick<LoginResponse, 'accessToken' | 'user'> {
  return {
    accessToken: authState.accessToken,
    user: {
      id: '00000000-0000-4000-8000-000000000020',
      username: 'quanly.riverside',
      displayName: 'Quản lý Riverside',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: SITE_RIVERSIDE }],
    },
  };
}

function makeAlert(
  id: string,
  subtype: string,
  status: SafetyAlertResponse['status'] = 'CONFIRMED',
  incidentId: string | null = null,
): SafetyAlertResponse {
  return {
    id,
    siteId: SITE_RIVERSIDE,
    zoneId: null,
    candidateWorkerId: null,
    alertType: 'PPE_VIOLATION',
    candidateSubtype: subtype,
    status,
    revision: 2,
    detectionCount: 1,
    firstDetectedAt: '2026-12-04T08:00:00.000Z',
    lastDetectedAt: '2026-12-04T08:05:00.000Z',
    createdAt: '2026-12-04T08:00:00.000Z',
    updatedAt: '2026-12-04T08:05:00.000Z',
    incidentId,
  };
}

function makeTwoPersonFrame(): SafetyFrameInboxPage['items'][number] {
  return {
    siteId: SITE_RIVERSIDE,
    cameraId: CAM_A,
    frameKey: FRAME_KEY,
    siteName: 'Khu căn hộ Riverside Bình An',
    cameraName: 'Camera ổ chuột',
    capturedAt: '2026-12-04T08:10:00.000Z',
    unread: true,
    findingCount: 3,
    cases: [
      {
        recipientId: RECIPIENT_P1,
        episodeId: EPISODE_P1,
        findingCount: 2,
        unread: true,
        contentRevision: 2,
        source: null,
        zoneEntries: [],
      },
      {
        recipientId: RECIPIENT_P2,
        episodeId: EPISODE_P2,
        findingCount: 1,
        unread: true,
        contentRevision: 1,
        source: null,
        zoneEntries: [],
      },
    ],
  };
}

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location-probe">{location.pathname + location.search}</output>
      <button type="button" data-testid="browser-back-button" onClick={() => navigate(-1)}>
        Browser Back
      </button>
    </>
  );
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  window.localStorage.clear();
  window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'vi');
  await i18n.changeLanguage('vi');
  authState.user = makeOfficerSession().user;

  mockClient.listSites.mockResolvedValue({
    items: [
      { id: SITE_RIVERSIDE, code: 'RIVERSIDE', name: 'Khu căn hộ Riverside Bình An' },
      { id: SITE_OTHER, code: 'NORTH', name: 'Công trường Bắc' },
    ],
    total: 2,
  });
  mockClient.listPreviewCameras.mockResolvedValue({
    items: [
      { id: CAM_A, name: 'Camera ổ chuột' },
      { id: CAM_B, name: 'Camera cổng B' },
    ],
    total: 2,
  });
  mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
  mockClient.listSafetyEpisodeInbox.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
  mockClient.listSafetyAlerts.mockResolvedValue({ items: [], total: 0 });
  mockClient.getSafetyAlert.mockResolvedValue({
    ...makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null),
    detections: [],
    detectionsTotal: 0,
    reviews: [],
    reviewsTotal: 0,
  });
  mockClient.listIncidents.mockResolvedValue({ items: [], total: 0 });
  mockClient.getIncident.mockResolvedValue({
    id: 'new-incident-1',
    siteId: SITE_RIVERSIDE,
    title: 'Thiếu mũ và áo phản quang',
    description: 'Ghi nhận cùng một người thiếu cả mũ và áo',
    severity: 'HIGH',
    status: 'ASSIGNED',
    version: 1,
    occurredAt: '2026-12-04T08:10:00.000Z',
    closedAt: null,
    reportedByName: 'Cán bộ an toàn',
    zoneId: null,
    zoneName: null,
    contractorId: CONTRACTOR_1,
    workerIds: [],
    alerts: [],
    actions: [],
    audit: [],
    initialEvidence: null,
  });
  mockClient.listSafetyChecklists.mockResolvedValue({ items: [], total: 0 });
  mockClient.listSafetyContractors.mockResolvedValue({
    items: [{ id: CONTRACTOR_1, name: 'Nhà thầu An Bình' }],
    total: 1,
  });
  mockClient.listSafetyAssignees.mockResolvedValue({
    items: [{ id: REP_1, displayName: 'Đại diện nhà thầu A' }],
    total: 1,
  });
  mockClient.listIncidentWorkers.mockResolvedValue({ items: [], total: 0 });
  mockClient.listZones.mockResolvedValue({ items: [], total: 0 });
  mockClient.safetyServerTime.mockResolvedValue({ now: '2026-12-04T09:00:00.000Z' });
  mockClient.listSafetyIdentificationRequests.mockResolvedValue({ items: [], total: 0 });
  mockClient.getSafetyOverview.mockResolvedValue({
    site: { id: SITE_RIVERSIDE, code: 'RIVERSIDE', name: 'Khu căn hộ Riverside Bình An' },
    date: '2026-12-04',
    timezone: 'Asia/Saigon',
    teams: { items: [], total: 0 },
    unassignedWorkers: { items: [], total: 0 },
  });
  mockClient.listSafetyOverviewTeams.mockResolvedValue({ items: [], total: 0 });
  mockClient.listSafetyOverviewContractors.mockResolvedValue({ items: [], total: 0 });
  mockClient.getSafetyTeamOptions.mockResolvedValue({ items: [], total: 0 });
  mockClient.readSafetyEpisodeInbox.mockResolvedValue({
    id: RECIPIENT_P1,
    contentRevision: 2,
    seenRevision: 2,
    unread: false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Unified Safety Inbox route resolution & pure eligibility rules', () => {
  it('resolves default Safety Officer entry and sidebar alerts to grouped frames while keeping legacy deep links, episodes, incidents, checklists, and manager boundaries coherent', () => {
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(''), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=alerts'), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(`siteId=${SITE_RIVERSIDE}`), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(
        new URLSearchParams(`siteId=${SITE_RIVERSIDE}&alertId=${ALERT_HAT}&tab=alerts`),
        { hasOfficerInboxAccess: true, identificationEnabled: true },
      ),
    ).toBe('legacy');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=alerts&inboxView=legacy'), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('legacy');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=episodes'), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('episodes');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(`tab=incidents&alertIds=${ALERT_HAT}`), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('operations');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=checklists'), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('operations');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(''), {
        hasOfficerInboxAccess: false,
        identificationEnabled: true,
      }),
    ).toBe('operations');
  });

  it('classifies confirmed unlinked, linked, pending, dismissed, closed, and unavailable findings strictly fail-closed', () => {
    const findings = [
      { alertId: ALERT_HAT, status: 'CONFIRMED', incidentId: null },
      { alertId: ALERT_VEST, status: 'CONFIRMED', incidentId: null },
      { alertId: ALERT_LINKED, status: 'CONFIRMED', incidentId: INCIDENT_EXISTING },
      { alertId: ALERT_PENDING, status: 'PENDING_REVIEW', incidentId: null },
      { alertId: ALERT_DISMISSED, status: 'DISMISSED', incidentId: null },
      { alertId: ALERT_UNAVAILABLE, status: 'CONFIRMED' },
    ];
    expect(classifyEpisodeFindingForIncident(findings[0]!)).toEqual({
      eligible: true,
      alertId: ALERT_HAT,
    });
    expect(classifyEpisodeFindingForIncident(findings[2]!)).toEqual({
      eligible: false,
      reason: 'ALREADY_LINKED',
    });
    expect(classifyEpisodeFindingForIncident(findings[3]!)).toEqual({
      eligible: false,
      reason: 'PENDING_REVIEW',
    });
    expect(classifyEpisodeFindingForIncident(findings[4]!)).toEqual({
      eligible: false,
      reason: 'DISMISSED',
    });
    expect(classifyEpisodeFindingForIncident(findings[5]!)).toEqual({
      eligible: false,
      reason: 'LINK_STATUS_UNAVAILABLE',
    });
    expect(resolveSelectedEligibleAlertIds(findings, new Set())).toEqual([ALERT_HAT, ALERT_VEST]);
    expect(resolveSelectedEligibleAlertIds(findings, new Set([ALERT_VEST.toLowerCase()]))).toEqual([
      ALERT_HAT,
    ]);
  });
});

function renderUnifiedShell(
  initialEntry: string,
    session = makeOfficerSession(),
    options?: {
      onSignOut?: () => void;
    },
  ) {
    authState.user = session.user;
    const queryClient = createQueryClient();

    function UnifiedShellHost() {
      const loc = useLocation();
      const nav = useNavigate();
      const [alertsContext, setAlertsContext] = React.useState<{
        alertType?: 'PPE_VIOLATION' | 'RESTRICTED_ZONE_INTRUSION';
        siteId?: string;
        alertId?: string;
      }>();
      const previousPathnameRef = React.useRef(loc.pathname);

      React.useEffect(() => {
        const previousPathname = previousPathnameRef.current;
        previousPathnameRef.current = loc.pathname;
        if (
          previousPathname === '/incidents' &&
          loc.pathname !== '/incidents' &&
          alertsContext !== undefined
        ) {
          setAlertsContext(undefined);
        }
      }, [loc.pathname, alertsContext]);

      const params = new URLSearchParams(loc.search);
      const alertIds = parseInitialAlertIdsParam(params.get('alertIds'));
      const hasOfficerAtSite = (targetSiteId?: string | null) => {
        const key = targetSiteId?.trim().toLowerCase();
        if (!key) {
          return session.user.roleAssignments.some(
            (r) => r.role === 'SAFETY_OFFICER' && Boolean(r.siteId),
          );
        }
        return session.user.roleAssignments.some(
          (r) => r.role === 'SAFETY_OFFICER' && r.siteId?.toLowerCase() === key,
        );
      };

      const renderWorkspace = (pathname: '/incidents' | '/dashboard') => (
        <SafetyEpisodeWorkspace
          apiUrl="http://api.test"
          session={session}
          onSignOut={options?.onSignOut}
        >
          <SafetyAlertsView
            key={session.user.id}
            apiUrl="http://api.test"
            authenticatedSession={session}
            view={
              pathname === '/dashboard'
                ? 'Overview'
                : safetyViewFromSearch(
                    params,
                    hasOfficerAtSite(params.get('siteId')) ? 'Alerts' : 'Checklists',
                  )
            }
            onViewChange={(next, siteId, viewOpts) => {
              const href = safetyViewHref(next, new URLSearchParams({ siteId }));
              nav(viewOpts?.legacyInbox ? `${href}&inboxView=legacy` : href);
            }}
            onRecordSelect={(kind, id, siteId) => {
              const next = new URLSearchParams({
                siteId,
                tab: kind === 'incidentId' ? 'incidents' : 'alerts',
                [kind]: id,
              });
              if (kind === 'alertId') next.set('inboxView', 'legacy');
              nav('/incidents?' + next);
            }}
            onSiteChange={(siteId) => {
              setAlertsContext(undefined);
              const current = new URLSearchParams(loc.search);
              const currentTab = current.get('tab');
              const wasLegacyAlertView =
                current.get('inboxView') === 'legacy' ||
                Boolean(current.get('alertId')?.trim()) ||
                currentTab === 'alerts';
              const next = new URLSearchParams(current);
              next.set('siteId', siteId);
              for (const k of [
                'incidentId',
                'actionId',
                'alertId',
                'alertIds',
                'checklistId',
                'taskId',
                'workerId',
              ]) {
                next.delete(k);
              }
              if (wasLegacyAlertView && (!currentTab || currentTab === 'alerts')) {
                if (hasOfficerAtSite(siteId)) {
                  next.set('tab', 'alerts');
                  next.set('inboxView', 'legacy');
                } else {
                  next.delete('tab');
                  next.delete('inboxView');
                }
              }
              nav(loc.pathname + '?' + next);
            }}
            onAlertIdsConsumed={(createdIncidentId) => {
              const next = new URLSearchParams(loc.search);
              const hadAlertIds = next.has('alertIds');
              next.delete('alertIds');
              if (createdIncidentId) {
                next.delete('inboxView');
                next.delete('alertId');
                next.set('tab', 'incidents');
                next.set('incidentId', createdIncidentId);
              } else if (!hadAlertIds) {
                return;
              }
              nav(`${loc.pathname}${next.size > 0 ? `?${next}` : ''}`, { replace: true });
            }}
            initialSiteId={params.get('siteId') ?? alertsContext?.siteId ?? undefined}
            initialAlertId={params.get('alertId') ?? alertsContext?.alertId ?? undefined}
            initialAlertIds={alertIds.length > 0 ? alertIds : undefined}
            initialIncidentId={params.get('incidentId') ?? undefined}
            initialChecklistId={params.get('checklistId') ?? undefined}
            initialType={params.get('alertId')?.trim() ? undefined : alertsContext?.alertType}
          />
        </SafetyEpisodeWorkspace>
      );

      return (
        <AppLayout>
          <LocationProbe />
          <Routes>
            <Route path="/dashboard" element={renderWorkspace('/dashboard')} />
            <Route path="/incidents" element={renderWorkspace('/incidents')} />
            <Route
              path="/zones"
              element={
                <button
                  type="button"
                  data-testid="zone-nav-trigger"
                  onClick={() => {
                    const ctx = {
                      alertType: 'RESTRICTED_ZONE_INTRUSION' as const,
                      siteId: SITE_RIVERSIDE,
                    };
                    setAlertsContext(ctx);
                    const next = new URLSearchParams({
                      siteId: ctx.siteId,
                      tab: 'alerts',
                      inboxView: 'legacy',
                    });
                    nav('/incidents?' + next);
                  }}
                >
                  Open zone alerts
                </button>
              }
            />
          </Routes>
        </AppLayout>
      );
    }

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <UnifiedShellHost />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Unified Safety Inbox shell, legacy Riverside visibility, and legacy deep links (AC1, AC6, AC7, AC8)', () => {
  it('defaults /incidents to unified grouped Inbox, removes competing top-level feed tabs, and surfaces 5 Riverside legacy alerts when grouped frames are empty', async () => {
    const legacyAlerts = [1, 2, 3, 4, 5].map((n) =>
      makeAlert(
        `00000000-0000-4000-8000-00000000000${n}`,
        n % 2 === 0 ? 'NO_VEST' : 'NO_HARDHAT',
        n === 5 ? 'DISMISSED' : 'CONFIRMED',
        n === 5 ? null : INCIDENT_EXISTING,
      ),
    );
    mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    mockClient.listSafetyAlerts.mockResolvedValue({ items: legacyAlerts, total: 5 });

    renderUnifiedShell('/incidents');

    // Default entry renders the unified grouped Frame Inbox without the old competing top mode bar
    expect(await screen.findByRole('region', { name: 'Cảnh báo theo khung hình' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Hồ sơ theo người' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Thông báo theo khung hình' })).toBeNull();

    // Left sidebar keeps Cảnh báo active while Sự cố and Phiếu kiểm tra remain distinct operational items
    const sidebarNav = within(screen.getByRole('navigation', { name: 'Điều hướng chính' }));
    expect(sidebarNav.getByRole('link', { name: 'Cảnh báo' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(sidebarNav.getByRole('link', { name: 'Sự cố' }).getAttribute('aria-current')).toBeNull();
    expect(
      sidebarNav.getByRole('link', { name: 'Phiếu kiểm tra' }).getAttribute('aria-current'),
    ).toBeNull();

    // Riverside's 5 legacy alerts are immediately discoverable inside the same Inbox (never hidden!)
    const legacyCallout = await screen.findByTestId('frame-inbox-legacy-callout');
    expect(legacyCallout.textContent).toContain('5');
    const openLegacyCta = screen.getByTestId('frame-inbox-open-legacy-cta');
    fireEvent.click(openLegacyCta);

    // Switches cleanly into the in-inbox Legacy Alerts view while keeping sidebar Cảnh báo active
    expect(await screen.findByRole('region', { name: 'Danh sách cảnh báo' })).toBeTruthy();
    expect(sidebarNav.getByRole('link', { name: 'Cảnh báo' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(screen.getByTestId('location-probe').textContent).toContain('inboxView=legacy');
  });

  it('opens an older legacy alert deep link (/incidents?siteId=...&alertId=...&tab=alerts) directly to that exact record without redirecting away', async () => {
    const targetAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'PENDING_REVIEW', null);
    mockClient.listSafetyAlerts.mockResolvedValue({ items: [targetAlert], total: 1 });
    mockClient.getSafetyAlert.mockResolvedValue({
      ...targetAlert,
      detections: [],
      detectionsTotal: 0,
      reviews: [],
      reviewsTotal: 0,
    });

    renderUnifiedShell(`/incidents?siteId=${SITE_RIVERSIDE}&alertId=${ALERT_HAT}&tab=alerts`);

    await waitFor(() => {
      expect(mockClient.getSafetyAlert).toHaveBeenCalledWith(
        authState.accessToken,
        SITE_RIVERSIDE,
        ALERT_HAT,
        expect.any(Object),
      );
    });
    expect(screen.getByTestId('location-probe').textContent).toContain(`alertId=${ALERT_HAT}`);
    expect(screen.queryByRole('region', { name: 'Cảnh báo theo khung hình' })).toBeNull();
  });

  it('preserves /dashboard Overview for Safety Officer and never hijacks it into Frame Inbox', async () => {
    renderUnifiedShell('/dashboard');

    await waitFor(() => {
      expect(mockClient.getSafetyOverview).toHaveBeenCalled();
    });
    expect(screen.queryByRole('region', { name: 'Cảnh báo theo khung hình' })).toBeNull();
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
  });

  it('keeps Site Manager scoped out of officer inbox while retaining Checklists and C02 identification access', async () => {
    const manager = makeManagerSession();
    renderUnifiedShell(`/incidents?siteId=${SITE_RIVERSIDE}`, manager);

    await waitFor(() => {
      expect(mockClient.listSafetyChecklists).toHaveBeenCalled();
    });
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
    expect(screen.getByRole('link', { name: 'Yêu cầu xác minh' })).toBeTruthy();
  });

  it('denies a foreign siteId cleanly without leaking frames or legacy alert counts across sites', async () => {
    const foreignSite = '99999999-9999-4999-8999-999999999999';
    renderUnifiedShell(`/incidents?siteId=${foreignSite}`);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();
    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
    expect(screen.queryByTestId('frame-inbox-legacy-callout')).toBeNull();
    expect(screen.queryByTestId('safety-inbox-legacy-count')).toBeNull();
  });
});

describe('Multi-person frame expansion, mark-read != confirm, site/camera filter reset, and browser back (AC1, AC2, AC3)', () => {
  it('expands multi-person frames independently, mark-read never confirms alerts, site/camera filter clears stale selection, and back returns to the exact frame', async () => {
    mockClient.listSafetyFrameInbox.mockResolvedValue({
      items: [makeTwoPersonFrame()],
      total: 1,
      unreadCount: 1,
    });
    mockClient.getTrackedEpisode.mockImplementation(
      async (_token: string, _siteId: string, episodeId: string) =>
        episodeId === EPISODE_P1
          ? ({
              episodeId: EPISODE_P1,
              siteId: SITE_RIVERSIDE,
              cameraId: CAM_A,
              subject: { kind: 'TRACKED', segmentId: SEGMENT_P1, scopeSha256: 'a'.repeat(64) },
              firstObservedAt: '2026-12-04T08:10:00.000Z',
              lastObservedAt: '2026-12-04T08:10:05.000Z',
              contentRevision: 2,
              collectionState: 'SEALED',
              findings: [
                {
                  alertId: ALERT_HAT,
                  alertType: 'PPE_VIOLATION',
                  candidateSubtype: 'NO_HARDHAT',
                  status: 'CONFIRMED',
                  alertRevision: 2,
                  zoneId: null,
                  incidentId: null,
                  observationCount: 2,
                },
                {
                  alertId: ALERT_VEST,
                  alertType: 'PPE_VIOLATION',
                  candidateSubtype: 'NO_VEST',
                  status: 'CONFIRMED',
                  alertRevision: 2,
                  zoneId: null,
                  incidentId: null,
                  observationCount: 2,
                },
              ],
            } satisfies TrackedEpisodeDetail)
          : ({
              episodeId: EPISODE_P2,
              siteId: SITE_RIVERSIDE,
              cameraId: CAM_A,
              subject: { kind: 'TRACKED', segmentId: SEGMENT_P1, scopeSha256: 'b'.repeat(64) },
              firstObservedAt: '2026-12-04T08:10:00.000Z',
              lastObservedAt: '2026-12-04T08:10:05.000Z',
              contentRevision: 1,
              collectionState: 'SEALED',
              findings: [
                {
                  alertId: ALERT_PENDING,
                  alertType: 'PPE_VIOLATION',
                  candidateSubtype: 'NO_GLOVES',
                  status: 'PENDING_REVIEW',
                  alertRevision: 1,
                  zoneId: null,
                  incidentId: null,
                  observationCount: 1,
                },
              ],
            } satisfies TrackedEpisodeDetail),
    );
    mockClient.listSafetyEpisodeInbox.mockResolvedValue({
      items: [
        {
          id: RECIPIENT_P1,
          episode: {
            id: EPISODE_P1,
            siteId: SITE_RIVERSIDE,
            cameraId: CAM_A,
            subject: { kind: 'TRACKED', segmentId: SEGMENT_P1, scopeSha256: 'a'.repeat(64) },
            configurationBundleId: null,
            firstObservedAt: '2026-12-04T08:10:00.000Z',
            lastObservedAt: '2026-12-04T08:10:05.000Z',
            contentRevision: 2,
            collectionState: 'SEALED',
            findingCount: 2,
            identityDecision: null,
            findings: [],
            workflowLinks: [],
          },
          seenRevision: 0,
          unread: true,
          firstDeliveredAt: '2026-12-04T08:10:00.000Z',
          updatedAt: '2026-12-04T08:10:05.000Z',
        },
      ],
      total: 1,
      unreadCount: 1,
    });
    mockClient.listTrackedEpisodeObservations.mockResolvedValue({
      episodeId: EPISODE_P1,
      contentRevision: 2,
      throughSequence: '1',
      offset: 0,
      limit: 20,
      total: 0,
      hasMore: false,
      items: [],
    });

    const queryClient = createQueryClient();
    const session = makeOfficerSession([SITE_RIVERSIDE, SITE_OTHER]);
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[`/incidents?siteId=${SITE_RIVERSIDE}&cameraId=${CAM_A}`]}
        >
          <LocationProbe />
          <SafetyEpisodeWorkspace apiUrl="http://api.test" session={session}>
            <div>Legacy view</div>
          </SafetyEpisodeWorkspace>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Expand multi-person frame -> both Person 1 and Person 2 render independently
    const expandBtn = await screen.findByTestId('frame-triage-columns');
    fireEvent.click(expandBtn);
    const p1Row = await screen.findByTestId('frame-subject-row-1');
    const p2Row = await screen.findByTestId('frame-subject-row-2');
    expect(within(p1Row).getByTestId('frame-subject-ppe-count-1').textContent).toContain('2');
    expect(within(p2Row).getByTestId('frame-subject-ppe-count-2').textContent).toContain('1');

    // Mark Person 1 read -> calls readSafetyEpisodeInbox only and NEVER confirms alerts
    fireEvent.click(within(p1Row).getByTestId('frame-subject-mark-read-1'));
    await waitFor(() => {
      expect(mockClient.readSafetyEpisodeInbox).toHaveBeenCalledWith(
        authState.accessToken,
        RECIPIENT_P1,
        { seenRevision: 2 },
      );
    });
    expect(mockClient.reviewSafetyAlert).not.toHaveBeenCalled();

    // Open Person 1 case -> person drill-down exposes back-to-frame link preserving cameraId & frameKey
    fireEvent.click(within(p1Row).getByRole('link', { name: 'Mở hồ sơ người 1' }));
    const backLink = await screen.findByRole('link', { name: 'Quay lại khung đang xem' });
    expect(
      Object.fromEntries(new URL(backLink.getAttribute('href')!, 'http://example.test').searchParams),
    ).toEqual({
      tab: 'ppe-frames',
      siteId: SITE_RIVERSIDE,
      cameraId: CAM_A,
      frameKey: FRAME_KEY,
    });

    // Browser history back from person episode detail preserves siteId & cameraId frame context
    fireEvent.click(screen.getByTestId('browser-back-button'));
    expect(await screen.findByTestId('frame-triage-columns')).toBeTruthy();
    expect(screen.getByTestId('location-probe').textContent).toBe(
      `/incidents?siteId=${SITE_RIVERSIDE}&cameraId=${CAM_A}`,
    );

    // Re-open frame -> Person 1 case -> Return to frame via contextual link -> frame stays expanded with exact frameKey
    fireEvent.click(screen.getByTestId('frame-triage-columns'));
    fireEvent.click(await screen.findByRole('link', { name: 'Mở hồ sơ người 1' }));
    const backLinkAgain = await screen.findByRole('link', { name: 'Quay lại khung đang xem' });
    fireEvent.click(backLinkAgain);
    expect(await screen.findByTestId('frame-subject-row-1')).toBeTruthy();

    // Switch site filter -> clears cameraId and frameKey so stale selections are never carried across sites
    const siteSelect = screen.getByRole('combobox', { name: 'Công trường' });
    fireEvent.change(siteSelect, { target: { value: SITE_OTHER } });
    await waitFor(() => {
      const loc = screen.getByTestId('location-probe').textContent ?? '';
      expect(loc).toContain(`siteId=${SITE_OTHER}`);
      expect(loc).not.toContain('cameraId=');
      expect(loc).not.toContain('frameKey=');
    });
  });
});

describe('Grouped person detail multi-finding preselection, deselection, exclusion reasons, and Incident submission (AC4, AC5)', () => {
  it('preselects helmet+vest together, allows deselection, and disables linked/pending/dismissed/unavailable findings with concise reasons', async () => {
    const detail: TrackedEpisodeDetail = {
      episodeId: EPISODE_P1,
      siteId: SITE_RIVERSIDE,
      cameraId: CAM_A,
      subject: { kind: 'TRACKED', segmentId: SEGMENT_P1, scopeSha256: 'a'.repeat(64) },
      firstObservedAt: '2026-12-04T08:10:00.000Z',
      lastObservedAt: '2026-12-04T08:10:05.000Z',
      contentRevision: 3,
      collectionState: 'SEALED',
      findings: [
        {
          alertId: ALERT_HAT,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_HARDHAT',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          observationCount: 2,
        },
        {
          alertId: ALERT_VEST,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_VEST',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          observationCount: 2,
        },
        {
          alertId: ALERT_LINKED,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_GLOVES',
          status: 'CONFIRMED',
          alertRevision: 3,
          zoneId: null,
          incidentId: INCIDENT_EXISTING,
          observationCount: 1,
        },
        {
          alertId: ALERT_PENDING,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_BOOTS',
          status: 'PENDING_REVIEW',
          alertRevision: 1,
          zoneId: null,
          incidentId: null,
          observationCount: 1,
        },
        {
          alertId: ALERT_DISMISSED,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_SAFETY_GLASSES',
          status: 'DISMISSED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          observationCount: 1,
        },
        {
          alertId: ALERT_UNAVAILABLE,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_MASK',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          observationCount: 1,
        },
      ],
    };

    const trackedClient: TrackedEpisodeEvidenceClient = {
      getTrackedEpisode: vi.fn().mockResolvedValue(detail),
      listTrackedEpisodeObservations: vi.fn().mockResolvedValue({
        episodeId: EPISODE_P1,
        contentRevision: 3,
        throughSequence: '1',
        offset: 0,
        limit: 20,
        total: 0,
        hasMore: false,
        items: [],
      }),
      readTrackedEpisodeMedia: vi.fn(),
      getTrackedObservationIdentity: vi.fn(),
    };

    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <TrackedEpisodeEvidenceWorkspace
            apiUrl="http://api.test"
            client={trackedClient}
            token={authState.accessToken}
            sessionScope="scope-1"
            siteId={SITE_RIVERSIDE}
            episodeId={EPISODE_P1}
            canReviewFindings
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const hatCheck = (await screen.findByTestId(
      `episode-finding-checkbox-${ALERT_HAT}`,
    )) as HTMLInputElement;
    const vestCheck = screen.getByTestId(
      `episode-finding-checkbox-${ALERT_VEST}`,
    ) as HTMLInputElement;
    expect(hatCheck.checked).toBe(true);
    expect(vestCheck.checked).toBe(true);

    // Ineligible findings are disabled with concise reasons
    for (const id of [ALERT_LINKED, ALERT_PENDING, ALERT_DISMISSED, ALERT_UNAVAILABLE]) {
      const box = screen.getByTestId(`episode-finding-checkbox-${id}`) as HTMLInputElement;
      expect(box.disabled).toBe(true);
      expect(box.checked).toBe(false);
      expect(screen.getByTestId(`episode-finding-ineligible-reason-${id}`).textContent?.trim()).not.toBe('');
    }

    // Both helmet + vest arrive preselected together in the primary Create Incident CTA
    const cta = screen.getByTestId('tracked-workspace-create-incident-cta');
    expect(cta.getAttribute('href')).toBe(
      `/incidents?tab=incidents&siteId=${SITE_RIVERSIDE}&alertIds=${encodeURIComponent(`${ALERT_HAT},${ALERT_VEST}`)}`,
    );

    // User deselects vest -> CTA updates to carry only helmet
    fireEvent.click(vestCheck);
    expect(vestCheck.checked).toBe(false);
    expect(screen.getByTestId('tracked-workspace-create-incident-cta').getAttribute('href')).toBe(
      `/incidents?tab=incidents&siteId=${SITE_RIVERSIDE}&alertIds=${ALERT_HAT}`,
    );

    // User deselects helmet too -> CTA disables cleanly instead of linking an empty incident
    fireEvent.click(hatCheck);
    const disabledCta = screen.getByTestId(
      'tracked-workspace-create-incident-cta',
    ) as HTMLButtonElement;
    expect(disabledCta.disabled).toBe(true);
  });

  it('supports the same multi-finding preselection, deselection, and linked incident link in EVENT_LOCAL episode detail', () => {
    const localEpisode: SafetyEpisode = {
      id: EPISODE_P1,
      siteId: SITE_RIVERSIDE,
      cameraId: CAM_A,
      subject: {
        kind: 'EVENT_LOCAL',
        eventId: '44444444-4444-4444-8444-444444444499',
        personObservationIndex: 0,
      },
      configurationBundleId: null,
      firstObservedAt: '2026-12-04T08:10:00.000Z',
      lastObservedAt: '2026-12-04T08:10:05.000Z',
      contentRevision: 2,
      collectionState: 'SEALED',
      findingCount: 3,
      identityDecision: null,
      workflowLinks: [],
      findings: [
        {
          alertId: ALERT_HAT,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_HARDHAT',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          evidenceRefs: [],
        },
        {
          alertId: ALERT_VEST,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_VEST',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          evidenceRefs: [],
        },
        {
          alertId: ALERT_LINKED,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_GLOVES',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: INCIDENT_EXISTING,
          evidenceRefs: [],
        },
      ],
    };

    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <EpisodeLocalDetailSection
            apiUrl="http://api.test"
            client={mockClient as unknown as SmartSiteManagementClient}
            token={authState.accessToken}
            scope="scope-local"
            episode={localEpisode}
            originRecipientId=""
            renderRevisionAction={() => null}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('episode-local-create-incident-cta').getAttribute('href')).toBe(
      `/incidents?tab=incidents&siteId=${SITE_RIVERSIDE}&alertIds=${encodeURIComponent(`${ALERT_HAT},${ALERT_VEST}`)}`,
    );
    expect(
      screen.getByTestId(`episode-local-linked-incident-${ALERT_LINKED}`).getAttribute('href'),
    ).toBe(`/incidents?siteId=${SITE_RIVERSIDE}&incidentId=${INCIDENT_EXISTING}`);

    fireEvent.click(screen.getByTestId(`episode-finding-checkbox-${ALERT_VEST}`));
    expect(screen.getByTestId('episode-local-create-incident-cta').getAttribute('href')).toBe(
      `/incidents?tab=incidents&siteId=${SITE_RIVERSIDE}&alertIds=${ALERT_HAT}`,
    );
  });

  it('submits ONE createIncident request with both helmet+vest alertIds, blocks duplicate submit, and handles 409 conflict by refreshing stale alerts', async () => {
    const hatAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null);
    const vestAlert = makeAlert(ALERT_VEST, 'NO_VEST', 'CONFIRMED', null);
    let vestLinkedNow = false;
    mockClient.listSafetyAlerts.mockImplementation(async () => ({
      items: [
        hatAlert,
        vestLinkedNow ? { ...vestAlert, incidentId: INCIDENT_EXISTING } : vestAlert,
      ],
      total: 2,
    }));

    let resolveFirstSubmit!: (value: unknown) => void;
    let attempt = 0;
    mockClient.createIncident.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          attempt += 1;
          if (attempt === 1) {
            resolveFirstSubmit = (err) => reject(err);
          } else {
            resolve({
              resource: {
                id: 'new-incident-1',
                siteId: SITE_RIVERSIDE,
                title: 'Thiếu mũ và áo phản quang',
                description: 'Ghi nhận cùng một người thiếu cả mũ và áo',
                severity: 'HIGH',
                status: 'ASSIGNED',
                version: 1,
                occurredAt: '2026-12-04T08:10:00.000Z',
                closedAt: null,
                reportedByName: 'Cán bộ an toàn',
                zoneId: null,
                zoneName: null,
                contractorId: CONTRACTOR_1,
                workerIds: [],
                alerts: [],
                actions: [],
                audit: [],
                initialEvidence: null,
              },
            });
          }
        }),
    );

    const session = makeOfficerSession();
    const { container } = render(
      <QueryClientProvider client={createQueryClient()}>
        <IncidentView
          apiUrl="http://api.test"
          client={mockClient as unknown as SmartSiteManagementClient}
          scope="scope-incident"
          siteId={SITE_RIVERSIDE}
          token={session.accessToken}
          user={session.user}
          initialAlertIds={[ALERT_HAT, ALERT_VEST]}
        />
      </QueryClientProvider>,
    );

    // Wait for dialog & both preselected alerts to load
    await waitFor(() => {
      const hidden = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="alertIds"]'),
      ).map((el) => el.value);
      expect(hidden).toEqual([ALERT_HAT, ALERT_VEST]);
    });

    // Wait for contractor, assignee, and server-time occurrence validation to be ready
    const form = container.querySelector('form')!;
    await within(form).findByRole('option', { name: 'Nhà thầu An Bình' });
    await waitFor(() => expect(mockClient.safetyServerTime).toHaveBeenCalled());
    fireEvent.change(form.querySelector('input[name="title"]')!, {
      target: { value: 'Thiếu mũ và áo phản quang' },
    });
    fireEvent.change(form.querySelector('textarea[name="description"]')!, {
      target: { value: 'Ghi nhận cùng một người thiếu cả mũ và áo' },
    });
    fireEvent.change(form.querySelector('select[name="contractorId"]')!, {
      target: { value: CONTRACTOR_1 },
    });
    const assignedSelect = form.querySelector('select[name="assignedTo"]')!;
    await within(assignedSelect as HTMLElement).findByRole('option', {
      name: 'Đại diện nhà thầu A',
    });
    fireEvent.change(assignedSelect, {
      target: { value: REP_1 },
    });
    fireEvent.change(form.querySelector('textarea[name="reason"]')!, {
      target: { value: 'Đối chiếu hiện trường cùng khu vực' },
    });
    fireEvent.change(form.querySelector('textarea[name="actionDescription"]')!, {
      target: { value: 'Yêu cầu bổ sung đầy đủ PPE trước khi tiếp tục' },
    });

    const submitBtn = within(form).getByRole('button', { name: 'Tạo sự cố' }) as HTMLButtonElement;
    await waitFor(() => expect(submitBtn.disabled).toBe(false));
    // Rapid double-submit -> must invoke createIncident ONLY ONCE while pending
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(mockClient.createIncident).toHaveBeenCalledTimes(1));
    expect(mockClient.createIncident.mock.calls[0]?.[2]).toMatchObject({
      alertIds: [ALERT_HAT, ALERT_VEST],
    });

    // Simulate server 409 conflict because ALERT_VEST was linked concurrently -> refreshes confirmed alerts and drops ALERT_VEST!
    vestLinkedNow = true;
    await act(async () => {
      resolveFirstSubmit(new ApiError('http', 'Alert already linked to another incident', 409));
    });

    await waitFor(() => {
      const hidden = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="alertIds"]'),
      ).map((el) => el.value);
      expect(hidden).toEqual([ALERT_HAT]);
    });
    expect(await screen.findByTestId('confirmed-alerts-dropped-linked-notice')).toBeTruthy();

    // Retry submit now succeeds with the remaining eligible alertId only
    fireEvent.submit(form);
    await waitFor(() => expect(mockClient.createIncident).toHaveBeenCalledTimes(2));
    expect(mockClient.createIncident.mock.calls[1]?.[2]).toMatchObject({
      alertIds: [ALERT_HAT],
    });
  });

  it('keeps SafetyAlertsView mounted from legacy Alerts to Create Incident without losing incidentSourceAlert (P0-1)', async () => {
    const confirmedAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null);
    mockClient.listSafetyAlerts.mockResolvedValue({ items: [confirmedAlert], total: 1 });
    mockClient.getSafetyAlert.mockResolvedValue({
      ...confirmedAlert,
      detections: [],
      detectionsTotal: 0,
      reviews: [],
      reviewsTotal: 0,
    });

    renderUnifiedShell(`/incidents?siteId=${SITE_RIVERSIDE}&alertId=${ALERT_HAT}&tab=alerts&inboxView=legacy`);

    const createBtn = await screen.findByRole('button', { name: 'Tạo sự cố từ cảnh báo' });
    fireEvent.click(createBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Sự cố mới' });
    const hiddenAlerts = Array.from(
      dialog.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="alertIds"]'),
    ).map((el) => el.value);
    expect(hiddenAlerts).toEqual([ALERT_HAT]);
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toContain('tab=incidents');
    });
  });

  it('lets a dual-role Officer(Site A) + Manager(Site B) open Site B operations without fake siteDenied while failing closed on explicit frames tab (P0-2)', async () => {
    const dualRole: Pick<LoginResponse, 'accessToken' | 'user'> = {
      accessToken: authState.accessToken,
      user: {
        id: '00000000-0000-4000-8000-000000000030',
        username: 'dual.role',
        displayName: 'Dual Role Operator',
        isActive: true,
        mustChangePassword: false,
        roleAssignments: [
          { role: 'SAFETY_OFFICER', siteId: SITE_RIVERSIDE },
          { role: 'SITE_MANAGER', siteId: SITE_OTHER },
        ],
      },
    };

    renderUnifiedShell(`/incidents?siteId=${SITE_OTHER}`, dualRole);

    await waitFor(() => {
      expect(mockClient.listSafetyChecklists).toHaveBeenCalled();
    });
    expect(screen.queryByText('Không có quyền xem công trường này.')).toBeNull();
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();

    cleanup();
    renderUnifiedShell(`/incidents?tab=ppe-frames&siteId=${SITE_OTHER}`, dualRole);
    const deniedAlert = await screen.findByRole('alert');
    expect(deniedAlert.textContent).toContain('Hộp thư này dành cho cán bộ an toàn được phân công.');
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();
  });

  it('preserves inboxView=legacy when selecting an alert row and switching sites in Legacy Alerts, and lands filtered context on Legacy Alerts (P1-1, P1-3)', async () => {
    const hatAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null);
    const session = makeOfficerSession([SITE_RIVERSIDE, SITE_OTHER]);
    mockClient.listSafetyAlerts.mockResolvedValue({ items: [hatAlert], total: 1 });
    mockClient.getSafetyAlert.mockResolvedValue({
      ...hatAlert,
      detections: [],
      detectionsTotal: 0,
      reviews: [],
      reviewsTotal: 0,
    });

    renderUnifiedShell('/zones', session);
    fireEvent.click(screen.getByTestId('zone-nav-trigger'));

    await waitFor(() => {
      expect(mockClient.listSafetyAlerts).toHaveBeenCalledWith(
        authState.accessToken,
        SITE_RIVERSIDE,
        expect.objectContaining({ type: 'RESTRICTED_ZONE_INTRUSION' }),
        expect.any(Object),
      );
    });

    const row = await screen.findByRole('button', { name: /Chưa xác định khu vực/i });
    fireEvent.click(row);
    expect(screen.getByTestId('location-probe').textContent).toContain('inboxView=legacy');
    expect(screen.getByTestId('location-probe').textContent).toContain(`alertId=${ALERT_HAT}`);

    const siteSelect = screen.getByRole('combobox', { name: 'Công trường' });
    fireEvent.change(siteSelect, { target: { value: SITE_OTHER } });
    await waitFor(() => {
      const loc = screen.getByTestId('location-probe').textContent ?? '';
      expect(loc).toContain(`siteId=${SITE_OTHER}`);
      expect(loc).toContain('inboxView=legacy');
      expect(loc).not.toContain('alertId=');
    });
  });

  it('strips alertIds from URL when seeded dialog closes, and drops off-page dismissed/linked seed on 409 blocking silent manual fallback (P1-4, P2-3)', async () => {
    const hatAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null);
    const vestAlert = makeAlert(ALERT_VEST, 'NO_VEST', 'CONFIRMED', null);
    mockClient.listSafetyAlerts.mockResolvedValue({ items: [], total: 0 });
    let hatStatus: SafetyAlertResponse['status'] = 'CONFIRMED';
    let vestIncident: string | null = null;
    mockClient.getSafetyAlert.mockImplementation(async (_t: string, _s: string, id: string) => ({
      ...(id.toLowerCase() === ALERT_HAT.toLowerCase()
        ? { ...hatAlert, status: hatStatus }
        : { ...vestAlert, incidentId: vestIncident }),
      detections: [],
      detectionsTotal: 0,
      reviews: [],
      reviewsTotal: 0,
    }));
    let rejectFirst!: (err: unknown) => void;
    mockClient.createIncident.mockImplementation(
      () =>
        new Promise((_res, rej) => {
          rejectFirst = rej;
        }),
    );

    renderUnifiedShell(
      `/incidents?tab=incidents&siteId=${SITE_RIVERSIDE}&alertIds=${encodeURIComponent(`${ALERT_HAT.toUpperCase()},${ALERT_VEST}`)}`,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Sự cố mới' });
    await within(dialog).findByRole('option', { name: 'Nhà thầu An Bình' });
    fireEvent.change(dialog.querySelector('input[name="title"]')!, { target: { value: 'Kiểm tra 409' } });
    fireEvent.change(dialog.querySelector('textarea[name="description"]')!, { target: { value: 'Mô tả' } });
    fireEvent.change(dialog.querySelector('select[name="contractorId"]')!, { target: { value: CONTRACTOR_1 } });
    const assignedSelect = dialog.querySelector('select[name="assignedTo"]')!;
    await within(assignedSelect as HTMLElement).findByRole('option', { name: 'Đại diện nhà thầu A' });
    fireEvent.change(assignedSelect, { target: { value: REP_1 } });
    fireEvent.change(dialog.querySelector('textarea[name="reason"]')!, { target: { value: 'Lý do' } });
    fireEvent.change(dialog.querySelector('textarea[name="actionDescription"]')!, { target: { value: 'Khắc phục' } });

    const form = dialog.querySelector('form')!;
    fireEvent.submit(form);
    await waitFor(() => expect(mockClient.createIncident).toHaveBeenCalledTimes(1));

    hatStatus = 'DISMISSED';
    vestIncident = INCIDENT_EXISTING;
    await act(async () => {
      rejectFirst(new ApiError('http', 'Conflict', 409));
    });

    expect(await screen.findByTestId('incident-all-seeded-alerts-dropped')).toBeTruthy();
    const submitBtn = within(form).getByRole('button', { name: 'Tạo sự cố' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.submit(form);
    expect(mockClient.createIncident).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).not.toContain('alertIds=');
    });
  });

  it('unlocks useWorkflowCommand when reset() is called mid-flight (P1-2)', async () => {
    let calls = 0;
    let firstSignal: AbortSignal | undefined;
    let resolveFirst!: (value: { resource: { id: string } }) => void;
    let resolveSecond!: (value: { resource: { id: string } }) => void;

    function Probe() {
      const cmd = useWorkflowCommand<{ id: string }>({
        apiUrl: 'http://api.test',
        client: mockClient as unknown as SmartSiteManagementClient,
        scope: 'reset-probe',
        siteId: SITE_RIVERSIDE,
        token: 'tok',
        user: makeOfficerSession().user,
      });
      return (
        <div>
          <span data-testid="probe-pending">{String(cmd.isPending)}</span>
          <button
            type="button"
            onClick={() =>
              cmd.mutate({
                fingerprint: `fp-${calls}`,
                run: (_commandId, signal) =>
                  new Promise<{ resource: { id: string } }>((resolve) => {
                    calls += 1;
                    if (calls === 1) {
                      firstSignal = signal;
                      resolveFirst = resolve;
                    } else if (calls === 2) {
                      resolveSecond = resolve;
                    } else {
                      resolve({ resource: { id: `ok-${calls}` } });
                    }
                  }),
              })
            }
          >
            Run
          </button>
          <button type="button" onClick={() => cmd.reset()}>
            Reset
          </button>
        </div>
      );
    }

    render(
      <QueryClientProvider client={createQueryClient()}>
        <Probe />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(calls).toBe(1));
    expect(firstSignal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(firstSignal?.aborted).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(calls).toBe(2));

    // Late settlement of call 1 must not unlock inFlight while call 2 is active
    await act(async () => {
      resolveFirst({ resource: { id: 'stale-1' } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(calls).toBe(2);

    // Once call 2 completes cleanly, subsequent runs proceed
    await act(async () => {
      resolveSecond({ resource: { id: 'ok-2' } });
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe-pending').textContent).toBe('false');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(calls).toBe(3));
  });

  it('fails closed on 401/403 in legacy alert count and points empty-frame CTA to site with legacy alerts + ignores empty ?alertId= (P1-5, P2-3)', async () => {
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('alertId='), {
        hasOfficerInboxAccess: true,
        identificationEnabled: true,
      }),
    ).toBe('frames');

    const session = makeOfficerSession([SITE_RIVERSIDE, SITE_OTHER]);
    mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    mockClient.listSafetyAlerts.mockImplementation(async (_t: string, site: string) => ({
      items: site === SITE_OTHER ? [makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null)] : [],
      total: site === SITE_OTHER ? 3 : 0,
    }));

    renderUnifiedShell('/incidents', session);
    const cta = await screen.findByTestId('frame-inbox-open-legacy-cta');
    expect(cta.getAttribute('href')).toContain(`siteId=${SITE_OTHER}`);

    cleanup();
    const onSignOut = vi.fn();
    mockClient.listSafetyAlerts.mockRejectedValue(new ApiError('http', 'Unauthorized', 401));
    renderUnifiedShell('/incidents', session, { onSignOut });
    await waitFor(() => expect(onSignOut).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('safety-inbox-legacy-count')).toBeNull();
  });

  it('hides Officer unified inbox switcher when SITE_MANAGER or dual-role non-officer site opens inboxView=legacy (NEW-P1)', async () => {
    const managerSession = makeManagerSession();
    renderUnifiedShell('/incidents?tab=alerts&inboxView=legacy', managerSession);
    await screen.findByTestId('safety-operations-fullwidth-root');
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
    expect(screen.queryByTestId('safety-inbox-view-switch')).toBeNull();
    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();

    cleanup();
    const dualRole: Pick<LoginResponse, 'accessToken' | 'user'> = {
      accessToken: authState.accessToken,
      user: {
        id: '00000000-0000-4000-8000-000000000031',
        username: 'dual.role.legacy',
        displayName: 'Dual Role Legacy',
        isActive: true,
        mustChangePassword: false,
        roleAssignments: [
          { role: 'SAFETY_OFFICER', siteId: SITE_RIVERSIDE },
          { role: 'SITE_MANAGER', siteId: SITE_OTHER },
        ],
      },
    };
    renderUnifiedShell(`/incidents?siteId=${SITE_OTHER}&tab=alerts&inboxView=legacy`, dualRole);
    await screen.findByTestId('safety-operations-fullwidth-root');
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
    expect(screen.queryByTestId('safety-inbox-view-switch')).toBeNull();
    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();
  });

  it('propagates created incidentId to URL and replaces alertIds after seeded createIncident commits (NEW-P2-1)', async () => {
    const hatAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null);
    mockClient.listSafetyAlerts.mockResolvedValue({ items: [hatAlert], total: 1 });
    mockClient.createIncident.mockResolvedValue({
      resource: {
        id: 'new-incident-1',
        siteId: SITE_RIVERSIDE,
        title: 'Sự cố tạo từ seed',
        description: 'Kiểm tra cập nhật URL',
        severity: 'HIGH',
        status: 'ASSIGNED',
        version: 1,
        occurredAt: '2026-12-04T08:10:00.000Z',
        closedAt: null,
        reportedByName: 'Cán bộ an toàn',
        zoneId: null,
        zoneName: null,
        contractorId: CONTRACTOR_1,
        workerIds: [],
        alerts: [],
        actions: [],
        audit: [],
        initialEvidence: null,
      },
    });

    renderUnifiedShell(
      `/incidents?tab=incidents&inboxView=legacy&alertId=${ALERT_HAT}&siteId=${SITE_RIVERSIDE}&alertIds=${ALERT_HAT}`,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Sự cố mới' });
    await within(dialog).findByRole('option', { name: 'Nhà thầu An Bình' });
    fireEvent.change(dialog.querySelector('input[name="title"]')!, {
      target: { value: 'Sự cố tạo từ seed' },
    });
    fireEvent.change(dialog.querySelector('textarea[name="description"]')!, {
      target: { value: 'Kiểm tra cập nhật URL' },
    });
    fireEvent.change(dialog.querySelector('select[name="contractorId"]')!, {
      target: { value: CONTRACTOR_1 },
    });
    const assignedSelect = dialog.querySelector('select[name="assignedTo"]')!;
    await within(assignedSelect as HTMLElement).findByRole('option', { name: 'Đại diện nhà thầu A' });
    fireEvent.change(assignedSelect, { target: { value: REP_1 } });
    fireEvent.change(dialog.querySelector('textarea[name="reason"]')!, {
      target: { value: 'Đối chiếu hiện trường' },
    });
    fireEvent.change(dialog.querySelector('textarea[name="actionDescription"]')!, {
      target: { value: 'Khắc phục ngay' },
    });

    fireEvent.submit(dialog.querySelector('form')!);
    await waitFor(() => expect(mockClient.createIncident).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const loc = screen.getByTestId('location-probe').textContent ?? '';
      expect(loc).toContain('tab=incidents');
      expect(loc).toContain('incidentId=new-incident-1');
      expect(loc).not.toContain('alertIds=');
      expect(loc).not.toContain('inboxView=');
      expect(loc).not.toContain('alertId=');
    });
  });

  it('invokes onSignOut at most once per 401 error even when parent re-renders with new inline callback (NEW-P2-2)', async () => {
    const session = makeOfficerSession([SITE_RIVERSIDE]);
    mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    mockClient.listSafetyAlerts.mockRejectedValue(new ApiError('http', 'Unauthorized', 401));
    let signOutCount = 0;
    const queryClient = createQueryClient();

    function Host({ tick }: { tick: number }) {
      return (
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={['/incidents']}>
            <SafetyEpisodeWorkspace
              apiUrl="http://api.test"
              session={session}
              onSignOut={() => {
                signOutCount += 1;
              }}
            >
              <div>Tick {tick}</div>
            </SafetyEpisodeWorkspace>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }

    const { rerender } = render(<Host tick={1} />);
    await waitFor(() => expect(signOutCount).toBe(1));
    rerender(<Host tick={2} />);
    rerender(<Host tick={3} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(signOutCount).toBe(1);
  });

  it('keeps sidebar Alerts active on scopeless /incidents in both role orders, points zero-legacy fallback to Officer site, and scopes explicit Manager site strictly (P8-P1, P8-P2-1)', async () => {
    const managerFirstSession: Pick<LoginResponse, 'accessToken' | 'user'> = {
      accessToken: authState.accessToken,
      user: {
        id: '00000000-0000-4000-8000-000000000032',
        username: 'manager.before.officer',
        displayName: 'Manager Before Officer',
        isActive: true,
        mustChangePassword: false,
        roleAssignments: [
          { role: 'SITE_MANAGER', siteId: SITE_OTHER },
          { role: 'SAFETY_OFFICER', siteId: SITE_RIVERSIDE },
        ],
      },
    };
    const officerFirstSession: Pick<LoginResponse, 'accessToken' | 'user'> = {
      accessToken: authState.accessToken,
      user: {
        ...managerFirstSession.user,
        id: '00000000-0000-4000-8000-000000000033',
        username: 'officer.before.manager',
        roleAssignments: [
          { role: 'SAFETY_OFFICER', siteId: SITE_RIVERSIDE },
          { role: 'SITE_MANAGER', siteId: SITE_OTHER },
        ],
      },
    };
    mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    mockClient.listSafetyAlerts.mockResolvedValue({ items: [], total: 0 });

    renderUnifiedShell('/incidents', managerFirstSession);
    expect(await screen.findByRole('region', { name: 'Cảnh báo theo khung hình' })).toBeTruthy();
    const sidebarNav1 = within(screen.getByRole('navigation', { name: 'Điều hướng chính' }));
    expect(sidebarNav1.getByRole('link', { name: 'Cảnh báo' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(
      sidebarNav1.getByRole('link', { name: 'Phiếu kiểm tra' }).getAttribute('aria-current'),
    ).toBeNull();
    const legacyTab1 = screen.getByTestId('safety-inbox-tab-legacy');
    expect(legacyTab1.getAttribute('href')).toContain(`siteId=${SITE_RIVERSIDE}`);
    fireEvent.click(legacyTab1);
    expect(await screen.findByRole('region', { name: 'Danh sách cảnh báo' })).toBeTruthy();

    cleanup();
    renderUnifiedShell('/incidents', officerFirstSession);
    expect(await screen.findByRole('region', { name: 'Cảnh báo theo khung hình' })).toBeTruthy();
    const sidebarNav2 = within(screen.getByRole('navigation', { name: 'Điều hướng chính' }));
    expect(sidebarNav2.getByRole('link', { name: 'Cảnh báo' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(
      sidebarNav2.getByRole('link', { name: 'Phiếu kiểm tra' }).getAttribute('aria-current'),
    ).toBeNull();

    cleanup();
    mockClient.listSafetyFrameInbox.mockClear();
    mockClient.listSafetyAlerts.mockClear();
    renderUnifiedShell(`/incidents?siteId=${SITE_OTHER}`, managerFirstSession);
    await waitFor(() => {
      expect(mockClient.listSafetyChecklists).toHaveBeenCalled();
    });
    const sidebarNav3 = within(screen.getByRole('navigation', { name: 'Điều hướng chính' }));
    expect(sidebarNav3.queryByRole('link', { name: 'Cảnh báo' })).toBeNull();
    expect(
      sidebarNav3.getByRole('link', { name: 'Phiếu kiểm tra' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();
    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
  });
});
