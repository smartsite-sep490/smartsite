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
  SafetyEpisodeReviewPanel,
  type SubjectFindingItem,
} from './SafetyEpisodeReviewPanel';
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
  getAlertWorkContext: vi.fn(),
  reviewSafetyAlert: vi.fn(),
  reviewSafetyEpisode: vi.fn(),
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
  mockClient.getAlertWorkContext.mockResolvedValue({
    identity: 'UNKNOWN',
    workers: [],
    relatedTeams: [],
    zoneName: null,
    cameraName: null,
    capturedAt: '2026-01-01T00:00:00Z',
    warning: '',
  });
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Unified Safety Inbox route resolution & pure eligibility rules', () => {
  it('resolves default Safety Officer entry and sidebar alerts to grouped frames while keeping legacy deep links, episodes, incidents, checklists, and manager boundaries coherent', () => {
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(''), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=alerts'), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(`siteId=${SITE_RIVERSIDE}`), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(
        new URLSearchParams(`siteId=${SITE_RIVERSIDE}&alertId=${ALERT_HAT}&tab=alerts`),
        { hasOfficerInboxAccess: true },
      ),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=alerts&inboxView=legacy'), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('frames');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=episodes'), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('episodes');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(`tab=incidents&alertIds=${ALERT_HAT}`), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('operations');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('tab=checklists'), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('operations');
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams(''), {
        hasOfficerInboxAccess: false,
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
            nav(viewOpts?.relatedAlertFilter ? `${href}&inboxView=context&alertStatus=ALL` : href);
          }}
          onRecordSelect={(kind, id, siteId) => {
            const next = new URLSearchParams({
              siteId,
              tab: kind === 'incidentId' ? 'incidents' : 'alerts',
              [kind]: id,
            });
            if (kind === 'alertId') {
              if (params.get('inboxView') === 'context') next.set('inboxView', 'context');
              const alertStatus = params.get('alertStatus');
              if (alertStatus) next.set('alertStatus', alertStatus);
            }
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
              next.delete('inboxView');
              if (hasOfficerAtSite(siteId)) {
                next.set('tab', 'alerts');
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
          suggestedWorkerId={
            loc.state?.incidentHref === loc.pathname + loc.search
              ? loc.state.suggestedWorkerId
              : undefined
          }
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
                    alertType: ctx.alertType,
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
  it('opens one pending queue with grouped and ungrouped alerts requested together', async () => {
    renderUnifiedShell('/incidents');
    await screen.findByRole('heading', { name: 'Cảnh báo an toàn' });
    await waitFor(() =>
      expect(mockClient.listSafetyFrameInbox).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ alertStatus: 'PENDING_REVIEW', includeUngrouped: true }),
        expect.anything(),
      ),
    );
    expect(screen.queryByTestId('safety-inbox-view-switch')).toBeNull();
    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
  });

  it('hands over two pending findings without a separate review', async () => {
    const alerts = new Map([
      [ALERT_HAT, makeAlert(ALERT_HAT, 'NO_HARDHAT', 'PENDING_REVIEW')],
      [ALERT_VEST, makeAlert(ALERT_VEST, 'NO_VEST', 'PENDING_REVIEW')],
    ]);
    const frame = makeTwoPersonFrame();
    frame.cases = frame.cases.slice(0, 1);
    frame.findingCount = 2;
    const worker = {
      id: '77777777-7777-4777-8777-777777777771',
      siteId: SITE_RIVERSIDE,
      externalId: 'W000001',
      displayName: 'Worker A',
      isActive: true,
    };
    const source = {
      eventId: '66666666-6666-4666-8666-666666666661',
      personObservationIndex: 0,
      sha256: 'a'.repeat(64),
    };
    frame.cases[0] = {
      ...frame.cases[0]!,
      source: { ...source, alertId: ALERT_HAT, evidenceIndex: 0 },
      ppeFaceSource: source,
      faceSuggestions: [
        {
          state: 'SUGGESTED',
          purpose: 'SAFETY_MF05',
          worker,
          scoreBand: 'HIGH',
          identityEstablished: false,
          authorityEstablished: false,
        },
      ],
    };
    mockClient.listIncidentWorkers.mockResolvedValue({ items: [worker], total: 1 });
    const episodeRevision = frame.cases[0]!.contentRevision;
    mockClient.listSafetyFrameInbox.mockImplementation(async (_token, options) => {
      const matchedAlertCount = [...alerts.values()].filter(
        ({ status }) => !options.alertStatus || status === options.alertStatus,
      ).length;
      const visible = matchedAlertCount > 0;
      return {
        items: visible ? [{ ...frame, matchedAlertCount }] : [],
        total: Number(visible),
        unreadCount: Number(visible),
      };
    });
    mockClient.getTrackedEpisode.mockImplementation(async () => ({
      contentRevision: episodeRevision,
      findings: [...alerts.values()].map((alert) => ({
        ...alert,
        alertId: alert.id,
        alertRevision: alert.revision,
      })),
    }));
    mockClient.listSafetyAlerts.mockImplementation(async (_token, _site, options) => {
      const items = [...alerts.values()].filter(
        ({ status }) => !options?.status || status === options.status,
      );
      return { items, total: items.length };
    });
    mockClient.getSafetyAlert.mockImplementation(async (_token, _site, id) => ({
      ...alerts.get(id),
      detections: [],
      detectionsTotal: 0,
      reviews: [],
      reviewsTotal: 0,
    }));
    renderUnifiedShell(`/incidents?siteId=${SITE_RIVERSIDE}`);
    fireEvent.click(await screen.findByTestId('frame-triage-columns'));
    fireEvent.click(await screen.findByRole('link', { name: 'Tạo sự cố từ 2 cảnh báo' }));
    const form = await screen.findByRole('dialog', { name: 'Sự cố mới' });
    await waitFor(() =>
      expect(
        Array.from(
          form.querySelectorAll<HTMLInputElement>('input[name="alertIds"]'),
          ({ value }) => value,
        ),
      ).toEqual([ALERT_HAT, ALERT_VEST]),
    );
    const incident = await mockClient.getIncident();
    mockClient.createIncident.mockResolvedValue({ resource: incident });
    fireEvent.change(form.querySelector('input[name="title"]')!, {
      target: { value: 'Thiếu mũ và áo phản quang' },
    });
    expect(mockClient.reviewSafetyEpisode).not.toHaveBeenCalled();
    expect(within(form).getByText(/Khi tạo sự cố/)).toBeTruthy();
    const contractor = form.querySelector<HTMLSelectElement>('select[name="contractorId"]')!;
    await within(contractor).findByRole('option', { name: 'Nhà thầu An Bình' });
    fireEvent.change(contractor, { target: { value: CONTRACTOR_1 } });
    const assignee = form.querySelector<HTMLSelectElement>('select[name="assignedTo"]')!;
    await within(assignee).findByRole('option', { name: 'Đại diện nhà thầu A' });
    fireEvent.change(assignee, { target: { value: REP_1 } });
    fireEvent.change(form.querySelector('textarea[name="reason"]')!, {
      target: { value: 'Đối chiếu hiện trường' },
    });
    fireEvent.change(form.querySelector('textarea[name="actionDescription"]')!, {
      target: { value: 'Bổ sung mũ và áo bảo hộ' },
    });
    fireEvent.submit(form.querySelector('form')!);
    await waitFor(() => {
      expect(mockClient.createIncident).toHaveBeenCalledTimes(1);
      expect(mockClient.createIncident.mock.calls[0]?.[2]).toMatchObject({
        alertIds: [ALERT_HAT, ALERT_VEST],
        description: '• Thiếu mũ bảo hộ\n• Thiếu áo phản quang',
        workerIds: [worker.id],
        pendingReviews: [ALERT_HAT, ALERT_VEST].map((alertId) => ({
          alertId,
          expectedRevision: 2,
        })),
      });
      expect(screen.getByTestId('location-probe').textContent).toContain(
        `incidentId=${incident.id}`,
      );
    });
    expect(mockClient.reviewSafetyEpisode).not.toHaveBeenCalled();
    expect(mockClient.reviewSafetyAlert).not.toHaveBeenCalled();
  });

  it('resolves a confirmed finding on site and leaves the unchecked pending one alone', async () => {
    const frame = makeTwoPersonFrame();
    frame.cases = frame.cases.slice(0, 1);
    mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [frame], total: 1, unreadCount: 1 });
    const findings = [
      {
        alertId: ALERT_HAT,
        candidateSubtype: 'NO_HARDHAT',
        status: 'CONFIRMED',
        alertRevision: 2,
        incidentId: null,
      },
      {
        alertId: ALERT_VEST,
        candidateSubtype: 'NO_VEST',
        status: 'PENDING_REVIEW',
        alertRevision: 1,
        incidentId: null,
      },
    ];
    mockClient.getTrackedEpisode.mockResolvedValue({ findings });
    mockClient.reviewSafetyEpisode.mockResolvedValue({ findings: [] });
    renderUnifiedShell(`/incidents?siteId=${SITE_RIVERSIDE}`);
    fireEvent.click(await screen.findByTestId('frame-triage-columns'));
    const vest = await screen.findByRole('checkbox', { name: /^Chọn .*áo phản quang/i });
    expect(vest).toHaveProperty('checked', true);
    expect(screen.getByRole('button', { name: 'Bác bỏ' })).toHaveProperty('disabled', true);
    fireEvent.click(vest);
    fireEvent.click(screen.getByRole('button', { name: 'Đã xử lý tại chỗ' }));
    const outcome = screen.getByRole('combobox', { name: /Kết quả xử lý/ });
    const save = screen.getByRole('button', { name: 'Lưu xác minh' });
    fireEvent.change(outcome, { target: { value: 'other' } });
    expect(save).toHaveProperty('disabled', true);
    fireEvent.change(outcome, { target: { value: 'ppe' } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(mockClient.reviewSafetyEpisode.mock.calls[0]?.[3]).toMatchObject({
        reason: 'Đã kiểm tra đủ trang bị bảo hộ',
        decisions: [{ alertId: ALERT_HAT, expectedRevision: 2, targetStatus: 'CLOSED' }],
      }),
    );
    expect(mockClient.createIncident).not.toHaveBeenCalled();
  });

  it('keeps open on-site review outcome and checkboxes frozen to draft when polled findings change (F1)', async () => {
    const queryClient = createQueryClient();
    const ppeFinding: SubjectFindingItem = {
      alertId: ALERT_HAT,
      alertType: 'PPE_VIOLATION',
      candidateSubtype: 'PPE_HARD_HAT_MISSING',
      status: 'PENDING_REVIEW',
      alertRevision: 2,
      incidentId: null,
    };
    const zoneFinding: SubjectFindingItem = {
      alertId: ALERT_VEST,
      alertType: 'RESTRICTED_ZONE_INTRUSION',
      candidateSubtype: 'ZONE_ENTRY_PROHIBITED',
      status: 'PENDING_REVIEW',
      alertRevision: 1,
      incidentId: null,
    };
    mockClient.reviewSafetyEpisode.mockResolvedValue({ findings: [] });

    const renderPanel = (findings: SubjectFindingItem[]) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SafetyEpisodeReviewPanel
            client={mockClient}
            token="synthetic-unified-token"
            scope="scope-f1"
            siteId={SITE_RIVERSIDE}
            episodeId={EPISODE_P1}
            findings={findings}
            findingsKey={['frame-subject-findings', 'scope-f1', SITE_RIVERSIDE, EPISODE_P1]}
            refreshing={false}
            personNumber={1}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const { rerender } = render(renderPanel([ppeFinding]));
    fireEvent.click(screen.getByRole('button', { name: 'Đã xử lý tại chỗ' }));
    const outcome = screen.getByRole<HTMLSelectElement>('combobox', { name: /Kết quả xử lý/ });
    fireEvent.change(outcome, { target: { value: 'ppe' } });
    expect(outcome.value).toBe('ppe');

    // Poll appends a new Zone finding while the PPE draft is open.
    rerender(renderPanel([ppeFinding, zoneFinding]));
    expect(screen.getByRole('option', { name: 'Đã kiểm tra đủ trang bị bảo hộ' })).toBeTruthy();
    expect(outcome.value).toBe('ppe');
    expect(screen.queryByRole('option', { name: 'Người đã rời khu vực hạn chế' })).toBeNull();
    const checkboxes = screen.getAllByRole<HTMLInputElement>('checkbox');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]!.checked).toBe(true);
    expect(checkboxes[1]!.checked).toBe(false);

    // Poll closes all live findings; vacuous [].every(...) must not expose Zone outcome.
    rerender(renderPanel([{ ...ppeFinding, status: 'CLOSED' }]));
    expect(screen.getByRole('option', { name: 'Đã kiểm tra đủ trang bị bảo hộ' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Người đã rời khu vực hạn chế' })).toBeNull();
    expect(outcome.value).toBe('ppe');

    fireEvent.click(screen.getByRole('button', { name: 'Lưu xác minh' }));
    await waitFor(() =>
      expect(mockClient.reviewSafetyEpisode).toHaveBeenCalledWith(
        'synthetic-unified-token',
        SITE_RIVERSIDE,
        EPISODE_P1,
        expect.objectContaining({
          reason: 'Đã kiểm tra đủ trang bị bảo hộ',
          decisions: [
            expect.objectContaining({
              alertId: ALERT_HAT,
              expectedRevision: 2,
              targetStatus: 'CLOSED',
            }),
          ],
        }),
      ),
    );
  });

  it('infers zone outcome and PPE suggestedWorkerId consistently when alertType is omitted (F1)', async () => {
    const queryClient = createQueryClient();
    const suggestedWorkerId = '77777777-7777-4777-8777-777777777771';
    function StateProbe() {
      const state = useLocation().state;
      return <div data-testid="state-probe">{JSON.stringify(state ?? null)}</div>;
    }

    const zoneWithoutType: SubjectFindingItem = {
      alertId: ALERT_HAT,
      candidateSubtype: 'ZONE_ENTRY_PROHIBITED',
      status: 'PENDING_REVIEW',
      alertRevision: 1,
      incidentId: null,
    };
    const ppeWithoutType: SubjectFindingItem = {
      alertId: ALERT_VEST,
      candidateSubtype: 'NO_HARDHAT',
      status: 'PENDING_REVIEW',
      alertRevision: 2,
      incidentId: null,
    };

    const renderWithProbe = (findings: SubjectFindingItem[]) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/start']}>
          <Routes>
            <Route
              path="/start"
              element={
                <SafetyEpisodeReviewPanel
                  client={mockClient}
                  token="synthetic-unified-token"
                  scope="scope-f1-fallback"
                  siteId={SITE_RIVERSIDE}
                  episodeId={EPISODE_P1}
                  findings={findings}
                  findingsKey={['frame-subject-findings', 'scope-f1-fallback', EPISODE_P1]}
                  suggestedWorkerId={suggestedWorkerId}
                  refreshing={false}
                  personNumber={1}
                />
              }
            />
            <Route path="/incidents" element={<StateProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const { unmount } = render(renderWithProbe([zoneWithoutType]));
    expect(screen.getByRole('region', { name: 'Quyền vào khu vực' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Bảo hộ PPE' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Đã xử lý tại chỗ' }));
    expect(screen.getByRole('option', { name: 'Người đã rời khu vực hạn chế' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Đã kiểm tra đủ trang bị bảo hộ' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    fireEvent.click(screen.getByRole('link', { name: 'Tạo sự cố từ 1 cảnh báo' }));
    await waitFor(() => expect(screen.getByTestId('state-probe').textContent).toBe('null'));
    unmount();

    render(renderWithProbe([ppeWithoutType]));
    fireEvent.click(screen.getByRole('link', { name: 'Tạo sự cố từ 1 cảnh báo' }));
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId('state-probe').textContent ?? 'null')).toEqual({
        incidentHref: `/incidents?tab=incidents&siteId=${SITE_RIVERSIDE}&alertIds=${ALERT_VEST}`,
        suggestedWorkerId,
      }),
    );
  });

  it('fails closed with an explicit notice when incidentId is omitted during rollout skew (F3)', () => {
    const queryClient = createQueryClient();
    const omittedLinkFinding: SubjectFindingItem = {
      alertId: ALERT_HAT,
      alertType: 'PPE_VIOLATION',
      candidateSubtype: 'PPE_HARD_HAT_MISSING',
      status: 'PENDING_REVIEW',
      alertRevision: 1,
    };

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SafetyEpisodeReviewPanel
            client={mockClient}
            token="synthetic-unified-token"
            scope="scope-f3-skew"
            siteId={SITE_RIVERSIDE}
            episodeId={EPISODE_P1}
            findings={[omittedLinkFinding]}
            findingsKey={['frame-subject-findings', 'scope-f3-skew', EPISODE_P1]}
            refreshing={false}
            personNumber={1}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bác bỏ' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đã xử lý tại chỗ' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Tạo sự cố/ })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Chưa rõ trạng thái liên kết sự cố');

    // Mixed case: one valid finding remains selectable while unavailable notice still renders.
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SafetyEpisodeReviewPanel
            client={mockClient}
            token="synthetic-unified-token"
            scope="scope-f3-skew"
            siteId={SITE_RIVERSIDE}
            episodeId={EPISODE_P1}
            findings={[
              omittedLinkFinding,
              {
                alertId: ALERT_VEST,
                alertType: 'PPE_VIOLATION',
                candidateSubtype: 'PPE_SAFETY_VEST_MISSING',
                status: 'PENDING_REVIEW',
                alertRevision: 2,
                incidentId: null,
              },
            ]}
            findingsKey={['frame-subject-findings', 'scope-f3-skew', EPISODE_P1]}
            refreshing={false}
            personNumber={1}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toContain('Chưa rõ trạng thái liên kết sự cố');
  });

  it('trims and deduplicates identical alertIds and fails closed on conflicting duplicates or blank alertIds (F3)', async () => {
    const queryClient = createQueryClient();
    mockClient.reviewSafetyEpisode.mockResolvedValue({ findings: [] });
    const renderPanel = (findings: SubjectFindingItem[]) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SafetyEpisodeReviewPanel
            client={mockClient}
            token="synthetic-unified-token"
            scope="scope-f3-dedupe"
            siteId={SITE_RIVERSIDE}
            episodeId={EPISODE_P1}
            findings={findings}
            findingsKey={['frame-subject-findings', 'scope-f3-dedupe', EPISODE_P1]}
            refreshing={false}
            personNumber={1}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const { rerender } = render(
      renderPanel([
        {
          alertId: ` ${ALERT_HAT} `,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'PPE_HARD_HAT_MISSING',
          status: 'PENDING_REVIEW',
          alertRevision: 2,
          incidentId: null,
        },
        {
          alertId: ALERT_HAT.toUpperCase(),
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'PPE_HARD_HAT_MISSING',
          status: 'PENDING_REVIEW',
          alertRevision: 2,
          incidentId: null,
        },
      ]),
    );

    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    const link = screen.getByRole<HTMLAnchorElement>('link', { name: 'Tạo sự cố từ 1 cảnh báo' });
    expect(link.getAttribute('href')).toBe(
      `/incidents?tab=incidents&siteId=${SITE_RIVERSIDE}&alertIds=${ALERT_HAT}`,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Đã xử lý tại chỗ' }));
    fireEvent.change(screen.getByRole('combobox', { name: /Kết quả xử lý/ }), {
      target: { value: 'ppe' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu xác minh' }));
    await waitFor(() =>
      expect(mockClient.reviewSafetyEpisode).toHaveBeenCalledWith(
        'synthetic-unified-token',
        SITE_RIVERSIDE,
        EPISODE_P1,
        expect.objectContaining({
          decisions: [
            expect.objectContaining({
              alertId: ALERT_HAT,
              expectedRevision: 2,
              targetStatus: 'CLOSED',
            }),
          ],
        }),
      ),
    );

    // Conflicting duplicate alertId must fail closed with incomplete-review notice.
    rerender(
      renderPanel([
        {
          alertId: ALERT_HAT,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'PPE_HARD_HAT_MISSING',
          status: 'PENDING_REVIEW',
          alertRevision: 2,
          incidentId: null,
        },
        {
          alertId: ALERT_HAT.toUpperCase(),
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'PPE_HARD_HAT_MISSING',
          status: 'CONFIRMED',
          alertRevision: 3,
          incidentId: INCIDENT_EXISTING,
        },
      ]),
    );
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đã xử lý tại chỗ' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Tạo sự cố/ })).toBeNull();
    expect(screen.getByText(/Dữ liệu xác minh chưa đầy đủ/)).toBeTruthy();

    // Blank/whitespace alertId must also fail closed with incomplete-review notice.
    rerender(
      renderPanel([
        {
          alertId: '   ',
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'PPE_HARD_HAT_MISSING',
          status: 'PENDING_REVIEW',
          alertRevision: 1,
          incidentId: null,
        },
      ]),
    );
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đã xử lý tại chỗ' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Tạo sự cố/ })).toBeNull();
    expect(screen.getByText(/Dữ liệu xác minh chưa đầy đủ/)).toBeTruthy();
  });

  it('reuses commands after a lost response and refreshes a conflicting case before another review', async () => {
    const frame = makeTwoPersonFrame();
    frame.cases = frame.cases.slice(0, 1);
    mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [frame], total: 1, unreadCount: 1 });
    let findings = [
      {
        alertId: ALERT_HAT,
        candidateSubtype: 'NO_HARDHAT',
        status: 'PENDING_REVIEW',
        alertRevision: 1,
        incidentId: null,
      },
      {
        alertId: ALERT_VEST,
        candidateSubtype: 'NO_VEST',
        status: 'PENDING_REVIEW',
        alertRevision: 1,
        incidentId: null,
      },
    ];
    mockClient.getTrackedEpisode.mockImplementation(async () => ({ findings }));
    let rejectReview!: (error: Error) => void;
    mockClient.reviewSafetyEpisode
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectReview = reject;
          }),
      )
      .mockResolvedValue({ findings: [] });

    renderUnifiedShell(`/incidents?siteId=${SITE_RIVERSIDE}`);
    fireEvent.click(await screen.findByTestId('frame-triage-columns'));
    fireEvent.click(await screen.findByRole('button', { name: 'Bác bỏ' }));
    fireEvent.change(screen.getByLabelText('Lý do quyết định'), {
      target: { value: 'Đã kiểm tra hiện trường' },
    });
    const save = screen.getByRole('button', { name: 'Lưu xác minh' });
    fireEvent.click(save);
    await screen.findByText(/Chưa lưu được xác minh/);
    await waitFor(() => expect(save.hasAttribute('disabled')).toBe(false));
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(mockClient.reviewSafetyEpisode).toHaveBeenCalledTimes(2));
    expect(mockClient.reviewSafetyEpisode.mock.calls[1]?.[3]).toEqual(
      mockClient.reviewSafetyEpisode.mock.calls[0]?.[3],
    );

    findings = [
      { ...findings[0]!, status: 'CONFIRMED', alertRevision: 2 },
      { ...findings[1]!, alertRevision: 2 },
    ];
    await act(async () => rejectReview(new ApiError('http', 'Revision conflict', 409)));
    await screen.findByText(/Phát hiện đã thay đổi/);
    expect(screen.queryByLabelText('Lý do quyết định')).toBeNull();
    const confirmRemaining = await screen.findByRole('button', { name: 'Bác bỏ' });
    fireEvent.click(screen.getAllByRole('checkbox', { name: /^Chọn .*mũ/i })[0]!);
    await waitFor(() => expect(confirmRemaining.hasAttribute('disabled')).toBe(false));
    fireEvent.click(confirmRemaining);
    fireEvent.change(screen.getByLabelText('Lý do quyết định'), {
      target: { value: 'Đã kiểm tra trạng thái mới' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu xác minh' }));
    await waitFor(() =>
      expect(mockClient.reviewSafetyEpisode.mock.calls[2]?.[3]).toMatchObject({
        reason: 'Đã kiểm tra trạng thái mới',
        decisions: [{ alertId: ALERT_VEST, expectedRevision: 2, targetStatus: 'DISMISSED' }],
      }),
    );
  });

  it('blocks a duplicate decision and reloads a revised alert before accepting a new reason', async () => {
    let alert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'PENDING_REVIEW');
    mockClient.getSafetyAlert.mockImplementation(async () => ({
      ...alert,
      detections: [],
      detectionsTotal: 0,
      reviews: [],
      reviewsTotal: 0,
    }));
    let rejectReview!: (error: Error) => void;
    mockClient.reviewSafetyAlert.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectReview = reject;
        }),
    );
    mockClient.reviewSafetyAlert.mockImplementation(async (_token, _site, _id, command) => {
      alert = { ...alert, revision: alert.revision + 1, status: command.targetStatus };
      return { alert };
    });

    renderUnifiedShell(`/incidents?tab=ppe-frames&siteId=${SITE_RIVERSIDE}&alertId=${ALERT_HAT}`);
    const reason = await screen.findByLabelText<HTMLTextAreaElement>(/Lý do quyết định/);
    fireEvent.change(reason, { target: { value: 'Đã kiểm tra hiện trường' } });
    const confirm = screen.getByRole('button', { name: 'Xác nhận vi phạm' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(mockClient.reviewSafetyAlert).toHaveBeenCalledTimes(1));
    alert = { ...alert, revision: alert.revision + 1 };
    const refreshedRevision = alert.revision;
    await act(async () => rejectReview(new ApiError('http', 'Revision conflict', 409)));
    expect(await screen.findByText(/Cảnh báo đã thay đổi/)).toBeTruthy();
    expect(reason.value).toBe('');
    fireEvent.change(reason, { target: { value: 'Đã kiểm tra bằng chứng mới' } });
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ cảnh báo' }));
    await waitFor(() => {
      expect(mockClient.reviewSafetyAlert.mock.calls[1]?.[3]).toMatchObject({
        expectedRevision: refreshedRevision,
        targetStatus: 'DISMISSED',
      });
    });
  });

  it('lists frame groups and ungrouped alerts together under the active sidebar item', async () => {
    const legacyAlerts = [1, 2, 3, 4, 5].map((n) =>
      makeAlert(
        `00000000-0000-4000-8000-00000000000${n}`,
        n % 2 === 0 ? 'NO_VEST' : 'NO_HARDHAT',
        'PENDING_REVIEW',
        n === 5 ? null : INCIDENT_EXISTING,
      ),
    );
    mockClient.listSafetyFrameInbox.mockResolvedValue({
      items: [
        makeTwoPersonFrame(),
        ...legacyAlerts.map((alert) => ({
          ...alert,
          alertId: alert.id,
          siteName: 'Riverside',
        })),
      ],
      total: 6,
      unreadCount: 1,
    });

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

    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
    expect(await screen.findAllByTestId('ungrouped-safety-alert')).toHaveLength(5);
    expect(screen.getAllByTestId('frame-triage-columns')).toHaveLength(1);
  });

  it.each([`siteId=${SITE_RIVERSIDE}&`, ''])(
    'opens an older alert deep link with site scope %s',
    async (siteParam) => {
      const targetAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'PENDING_REVIEW', null);
      mockClient.listSafetyAlerts.mockResolvedValue({ items: [targetAlert], total: 1 });
      mockClient.getSafetyAlert.mockResolvedValue({
        ...targetAlert,
        detections: [],
        detectionsTotal: 0,
        reviews: [],
        reviewsTotal: 0,
      });

      renderUnifiedShell(
        `/incidents?${siteParam}alertId=${ALERT_HAT}&tab=alerts`,
        makeOfficerSession([SITE_RIVERSIDE, SITE_OTHER]),
      );

      await waitFor(() => {
        expect(mockClient.getSafetyAlert).toHaveBeenCalledWith(
          authState.accessToken,
          SITE_RIVERSIDE,
          ALERT_HAT,
          expect.any(Object),
        );
      });
      expect(screen.getByTestId('location-probe').textContent).toContain(`alertId=${ALERT_HAT}`);
      expect(screen.getByRole('region', { name: 'Cảnh báo theo khung hình' })).toBeTruthy();
      expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
    },
  );

  it('preserves /dashboard Overview for Safety Officer and never hijacks it into Frame Inbox', async () => {
    renderUnifiedShell('/dashboard');

    await waitFor(() => {
      expect(mockClient.getSafetyOverview).toHaveBeenCalled();
    });
    expect(screen.queryByRole('region', { name: 'Cảnh báo theo khung hình' })).toBeNull();
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
  });

  it('keeps Site Manager scoped out of officer inbox while retaining Checklists and removing identification requests', async () => {
    const manager = makeManagerSession();
    renderUnifiedShell(`/incidents?siteId=${SITE_RIVERSIDE}`, manager);

    await waitFor(() => {
      expect(mockClient.listSafetyChecklists).toHaveBeenCalled();
    });
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Yêu cầu xác minh' })).toBeNull();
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
        <MemoryRouter initialEntries={[`/incidents?siteId=${SITE_RIVERSIDE}&cameraId=${CAM_A}`]}>
          <LocationProbe />
          <SafetyEpisodeWorkspace apiUrl="http://api.test" session={session}>
            <div>Legacy view</div>
          </SafetyEpisodeWorkspace>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Show one person at a time and fetch the second person's findings on selection.
    const expandBtn = await screen.findByTestId('frame-triage-columns');
    fireEvent.click(expandBtn);
    const firstPerson = await screen.findByTestId('frame-subject-row-1');
    expect(within(firstPerson).getByTestId('frame-subject-ppe-count-1').textContent).toContain('2');
    expect(screen.queryByTestId('frame-subject-row-2')).toBeNull();
    expect(mockClient.getTrackedEpisode).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      EPISODE_P2,
      expect.anything(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Người 2' }));
    const p2Row = await screen.findByTestId('frame-subject-row-2');
    expect(within(p2Row).getByTestId('frame-subject-ppe-count-2').textContent).toContain('1');
    expect(screen.queryByTestId('frame-subject-row-1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Người 1' }));
    const p1Row = await screen.findByTestId('frame-subject-row-1');

    // Mark Person 1 read -> calls readSafetyEpisodeInbox only and NEVER confirms alerts
    const markPersonRead = within(p1Row).getByTestId<HTMLButtonElement>(
      'frame-subject-mark-read-1',
    );
    await waitFor(() => expect(markPersonRead.disabled).toBe(false));
    fireEvent.click(markPersonRead);
    await waitFor(() => {
      expect(mockClient.readSafetyEpisodeInbox).toHaveBeenCalledWith(
        authState.accessToken,
        RECIPIENT_P1,
        { seenRevision: 2 },
      );
    });
    expect(mockClient.reviewSafetyAlert).not.toHaveBeenCalled();
    expect(mockClient.reviewSafetyEpisode).not.toHaveBeenCalled();

    // Open Person 1 case -> person drill-down exposes back-to-frame link preserving cameraId & frameKey
    fireEvent.click(within(p1Row).getByRole('link', { name: 'Mở hồ sơ người 1' }));
    const backLink = await screen.findByRole('link', { name: 'Quay lại khung đang xem' });
    expect(
      Object.fromEntries(
        new URL(backLink.getAttribute('href')!, 'http://example.test').searchParams,
      ),
    ).toEqual({
      tab: 'ppe-frames',
      siteId: SITE_RIVERSIDE,
      cameraId: CAM_A,
      frameKey: FRAME_KEY,
      alertStatus: 'PENDING_REVIEW',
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
      expect(
        screen.getByTestId(`episode-finding-ineligible-reason-${id}`).textContent?.trim(),
      ).not.toBe('');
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
    mockClient.getSafetyAlert.mockImplementation(
      async (_token: string, _site: string, id: string) => ({
        ...(id === ALERT_HAT ? hatAlert : vestAlert),
        detections: [],
        detectionsTotal: 0,
        reviews: [],
        reviewsTotal: 0,
      }),
    );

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

    mockClient.getSafetyAlert.mockImplementation(
      async (_token: string, _site: string, id: string) => ({
        ...(id === ALERT_HAT ? hatAlert : { ...vestAlert, incidentId: INCIDENT_EXISTING }),
        detections: [],
        detectionsTotal: 0,
        reviews: [],
        reviewsTotal: 0,
      }),
    );
    await act(async () => {
      resolveFirstSubmit(new ApiError('http', 'Alert already linked to another incident', 409));
    });
    expect(await screen.findByTestId('incident-sources-changed')).toBeTruthy();
    expect(
      Array.from(form.querySelectorAll<HTMLInputElement>('input[name="alertIds"]')).map(
        (el) => el.value,
      ),
    ).toEqual([ALERT_HAT, ALERT_VEST]);
    fireEvent.submit(form);
    expect(mockClient.createIncident).toHaveBeenCalledTimes(1);
  });

  it('creates an incident from a confirmed alert opened through an old deep link', async () => {
    const confirmedAlert = makeAlert(ALERT_HAT, 'NO_HARDHAT', 'CONFIRMED', null);
    mockClient.listSafetyAlerts.mockResolvedValue({ items: [confirmedAlert], total: 1 });
    mockClient.getSafetyAlert.mockResolvedValue({
      ...confirmedAlert,
      detections: [],
      detectionsTotal: 0,
      reviews: [],
      reviewsTotal: 0,
    });

    renderUnifiedShell(
      `/incidents?siteId=${SITE_RIVERSIDE}&alertId=${ALERT_HAT}&tab=alerts&inboxView=legacy`,
    );

    const createBtn = await screen.findByRole('link', { name: 'Tạo sự cố từ cảnh báo' });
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
    expect(deniedAlert.textContent).toContain(
      'Hộp thư này dành cho cán bộ an toàn được phân công.',
    );
    expect(screen.queryByTestId('safety-inbox-switcher-bar')).toBeNull();
    expect(mockClient.listSafetyFrameInbox).not.toHaveBeenCalled();
  });

  it('carries dashboard alert type into the same queue and clears the open alert on site change', async () => {
    const hatAlert = {
      ...makeAlert(ALERT_HAT, 'ZONE_ENTRY_PROHIBITED', 'PENDING_REVIEW', null),
      alertType: 'RESTRICTED_ZONE_INTRUSION' as const,
    };
    const session = makeOfficerSession([SITE_RIVERSIDE, SITE_OTHER]);
    mockClient.listSafetyFrameInbox.mockImplementation(async (_token, options) => ({
      items:
        options.siteId === SITE_RIVERSIDE
          ? [{ ...hatAlert, alertId: ALERT_HAT, siteName: 'Riverside' }]
          : [],
      total: Number(options.siteId === SITE_RIVERSIDE),
      unreadCount: 0,
    }));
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
      expect(mockClient.listSafetyFrameInbox).toHaveBeenCalledWith(
        authState.accessToken,
        expect.objectContaining({ siteId: SITE_RIVERSIDE, alertType: 'RESTRICTED_ZONE_INTRUSION' }),
        expect.any(Object),
      );
    });

    const row = within(await screen.findByTestId('ungrouped-safety-alert')).getByRole('link');
    fireEvent.click(row);
    expect(screen.getByTestId('location-probe').textContent).toContain(
      'alertType=RESTRICTED_ZONE_INTRUSION',
    );
    expect(screen.getByTestId('location-probe').textContent).toContain(`alertId=${ALERT_HAT}`);

    const siteSelect = screen.getByRole('combobox', { name: /Công trường/i });
    fireEvent.change(siteSelect, { target: { value: SITE_OTHER } });
    await waitFor(() => {
      const loc = screen.getByTestId('location-probe').textContent ?? '';
      expect(loc).toContain(`siteId=${SITE_OTHER}`);
      expect(loc).not.toContain('inboxView=legacy');
      expect(loc).not.toContain('alertId=');
    });
  });

  it('strips alertIds from URL when seeded dialog closes, and blocks changed sources on 409 without altering the selected group (P1-4, P2-3)', async () => {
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
    fireEvent.change(dialog.querySelector('input[name="title"]')!, {
      target: { value: 'Kiểm tra 409' },
    });
    fireEvent.change(dialog.querySelector('textarea[name="description"]')!, {
      target: { value: 'Mô tả' },
    });
    fireEvent.change(dialog.querySelector('select[name="contractorId"]')!, {
      target: { value: CONTRACTOR_1 },
    });
    const assignedSelect = dialog.querySelector('select[name="assignedTo"]')!;
    await within(assignedSelect as HTMLElement).findByRole('option', {
      name: 'Đại diện nhà thầu A',
    });
    fireEvent.change(assignedSelect, { target: { value: REP_1 } });
    fireEvent.change(dialog.querySelector('textarea[name="reason"]')!, {
      target: { value: 'Lý do' },
    });
    fireEvent.change(dialog.querySelector('textarea[name="actionDescription"]')!, {
      target: { value: 'Khắc phục' },
    });

    const form = dialog.querySelector('form')!;
    fireEvent.submit(form);
    await waitFor(() => expect(mockClient.createIncident).toHaveBeenCalledTimes(1));

    hatStatus = 'DISMISSED';
    vestIncident = INCIDENT_EXISTING;
    await act(async () => {
      rejectFirst(new ApiError('http', 'Conflict', 409));
    });

    expect(await screen.findByTestId('incident-sources-changed')).toBeTruthy();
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

  it('preserves the scoped site in an empty queue and ignores an empty alertId', async () => {
    expect(
      resolveSafetyIncidentsMode(new URLSearchParams('alertId='), {
        hasOfficerInboxAccess: true,
      }),
    ).toBe('frames');

    const session = makeOfficerSession([SITE_RIVERSIDE, SITE_OTHER]);
    mockClient.listSafetyFrameInbox.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    renderUnifiedShell(`/incidents?siteId=${SITE_OTHER}`, session);
    await screen.findByText('Không có thông báo phù hợp.');
    expect(mockClient.listSafetyFrameInbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ siteId: SITE_OTHER }),
      expect.anything(),
    );
    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();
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
    await within(assignedSelect as HTMLElement).findByRole('option', {
      name: 'Đại diện nhà thầu A',
    });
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
    mockClient.listSafetyEpisodeInbox.mockRejectedValue(new ApiError('http', 'Unauthorized', 401));
    let signOutCount = 0;
    const queryClient = createQueryClient();

    function Host({ tick }: { tick: number }) {
      return (
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={['/incidents?tab=episodes']}>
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
    expect(screen.queryByTestId('safety-inbox-tab-legacy')).toBeNull();
    expect(mockClient.listSafetyAlerts).not.toHaveBeenCalled();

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
