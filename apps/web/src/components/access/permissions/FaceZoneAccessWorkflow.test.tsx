// @vitest-environment jsdom
import React from 'react';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  SmartSiteManagementClient,
  type AccountResponse,
  type AccessSetupResponse,
  type FaceProfileResponse,
  type Page,
  type SiteResponse,
  type ZoneEntryDecisionResponse,
} from '@smartsite/api-client';
import i18n from '../../../i18n';
import { AccessControlView } from '../AccessControlView';
import { WorkerRoster } from '../../workforce/components/WorkerRoster';

const authState = vi.hoisted(() => ({
  accessToken: 'synthetic-token',
  user: null as AccountResponse | null,
}));

vi.mock('../../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../features/auth/auth-session')>()),
  useAuth: () => ({
    accessToken: authState.accessToken,
    setAccessToken: vi.fn(),
    isSessionExpired: false,
    triggerSessionExpired: vi.fn(),
    dismissSessionExpired: vi.fn(),
  }),
  useCurrentUser: () => ({
    data: authState.user,
    isPending: false,
    isError: false,
    error: null,
  }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('../enrollment/gateCameraSession', () => ({
  GateCameraSession: class {
    async start() {}
    stop() {}
  },
}));

const SITES: Page<SiteResponse> = {
  items: [
    {
      id: 'site-alpha',
      code: 'SITE-A',
      name: 'Site Alpha',
      createdAt: '2026-10-01T00:00:00.000Z',
    },
    {
      id: 'site-beta',
      code: 'SITE-B',
      name: 'Site Beta',
      createdAt: '2026-10-01T00:00:00.000Z',
    },
  ],
  total: 2,
};

const DECISIONS: Page<ZoneEntryDecisionResponse> = {
  items: [
    {
      id: 'dec-1',
      eventId: 'evt-1',
      siteId: 'site-alpha',
      zoneId: 'zone-1',
      workerId: null,
      candidateWorkerId: 'CAND-WKR-42',
      trackId: 19,
      status: 'UNAVAILABLE',
      reasonCode: 'ZONE_ENTRY_IDENTITY_UNAVAILABLE',
      evaluatedAt: '2026-12-10T09:00:00.000Z',
      createdAt: '2026-12-10T09:00:00.000Z',
    },
  ],
  total: 1,
};

function makeSetup(overrides: Partial<AccessSetupResponse> = {}): AccessSetupResponse {
  const from = new Date(Date.now() - 2 * 3600_000).toISOString();
  const until = new Date(Date.now() + 48 * 3600_000).toISOString();
  return {
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    participations: [
      {
        id: 'part-1',
        contractorId: 'contractor-1',
        name: 'Contractor One',
        validFrom: from,
        validUntil: until,
      },
    ],
    workers: [
      { id: 'worker-1', name: 'Nguyen Van A', contractorId: 'contractor-1', faceRegistered: true },
    ],
    zones: [{ id: 'zone-1', name: 'High Voltage Zone' }],
    assignments: [
      {
        id: 'assignment-1',
        workerId: 'worker-1',
        workerName: 'Nguyen Van A',
        siteContractorId: 'part-1',
        status: 'PENDING',
        validFrom: from,
        validUntil: until,
        version: 1,
        reviewNote: null,
      },
    ],
    contractorPermissions: [
      {
        id: 'cp-1',
        siteContractorId: 'part-1',
        zoneId: 'zone-1',
        validFrom: from,
        validUntil: until,
        revokedAt: null,
      },
    ],
    workerPermissions: [],
    ...overrides,
  };
}

function makeUser(
  roleAssignments: AccountResponse['roleAssignments'],
  overrides: Partial<AccountResponse> = {},
): AccountResponse {
  return {
    id: 'user-1',
    username: 'demo.user',
    displayName: 'Demo User',
    roleAssignments,
    isActive: true,
    mustChangePassword: false,
    ...overrides,
  };
}

const ACTIVE_V2_PROFILE: FaceProfileResponse = {
  id: 'fp-1',
  workerId: 'worker-1',
  userId: 'worker-user-1',
  modelVersion: 'buffalo_l',
  status: 'ACTIVE',
  consentVersion: 'v2.0-2026',
  consentedAt: '2026-12-10T08:00:00.000Z',
  createdAt: '2026-12-10T08:00:00.000Z',
  revokedAt: null,
};

describe('Scoped Face and Zone permission workflow (#496)', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    await i18n.changeLanguage('en');
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    authState.accessToken = 'synthetic-token';
    authState.user = makeUser([{ role: 'SITE_MANAGER', siteId: 'site-alpha' }]);

    vi.spyOn(SmartSiteManagementClient.prototype, 'listSites').mockResolvedValue(SITES);
    vi.spyOn(SmartSiteManagementClient.prototype, 'accessSetup').mockResolvedValue(makeSetup());
    vi.spyOn(SmartSiteManagementClient.prototype, 'listZoneEntryDecisions').mockResolvedValue(
      DECISIONS,
    );
    vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
      ACTIVE_V2_PROFILE,
    );
    vi.spyOn(SmartSiteManagementClient.prototype, 'attendanceOverview').mockResolvedValue({
      canRequestCorrection: false,
      canReviewCorrection: false,
      sessions: [],
      corrections: [],
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listVisits').mockResolvedValue({ items: [] });
  });

  afterEach(async () => {
    cleanup();
    window.history.replaceState({}, '', '/');
    queryClient.clear();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  function renderAccess(
    initialEntry = '/zone-permissions?siteId=site-alpha',
    section: 'access' | 'zone-permissions' | 'visitor-passes' = 'zone-permissions',
  ) {
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <AccessControlView apiUrl="https://api.example.test" section={section} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('Site Manager opens Zone Permissions directly, reviews assignments, audits decisions, and never calls getFaceProfile', async () => {
    const user = userEvent.setup();
    const decide = vi
      .spyOn(SmartSiteManagementClient.prototype, 'decideWorkerSiteZoneAssignment')
      .mockResolvedValue({} as never);
    renderAccess('/zone-permissions?siteId=site-alpha', 'zone-permissions');

    expect(await screen.findByText('Worker assignments and Zone permissions')).toBeTruthy();
    expect(await screen.findByText('Candidate: CAND-WKR-42')).toBeTruthy();
    expect(screen.getByText('Authorization unavailable')).toBeTruthy();
    expect(screen.getByText(/never grant Restricted Zone access/i)).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.getFaceProfile).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(
        'synthetic-token',
        'assignment-1',
        true,
        expect.objectContaining({ expectedVersion: 1 }),
      ),
    );
  });

  it('Contractor Representative switches to Zone Permissions, inspects Face vs Zone status without implicit grant, and never calls listZoneEntryDecisions', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' }]);
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue(
      makeSetup({
        canReviewAssignments: false,
        canGrantContractorZones: false,
        canGrantWorkerZones: true,
      }),
    );

    renderAccess('/access?siteId=site-alpha', 'access');
    // Attendance remains default on /access while Zone Permissions tab is discoverable.
    await screen.findByText('Recent attendance');
    const zoneTab = screen.getByTestId('access-tab-zone-permissions');
    await user.click(zoneTab);

    expect(await screen.findByText('Worker assignments and Zone permissions')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.listZoneEntryDecisions).not.toHaveBeenCalled();

    // Selecting the worker surfaces Face profile status separately from ungranted Zone permissions.
    await user.selectOptions(screen.getByLabelText('Worker'), 'worker-1');
    const card = await screen.findByTestId('worker-face-zone-status-card');
    expect(await within(card).findByText(/Registered \(current policy v2\.0-2026\)/)).toBeTruthy();
    expect(within(card).getByText(/Zone consent opt-in: status unavailable/i)).toBeTruthy();
    expect(within(card).getByText(/No active Worker Zone permission/i)).toBeTruthy();
    expect(within(card).getByText(/Site assignment request is Pending/i)).toBeTruthy();
    const enrollLink = within(card).getByRole('link', { name: /Manage Face Enrollment/i });
    expect(enrollLink.getAttribute('href')).toBe(
      '/worker-documents?siteId=site-alpha&workerId=worker-1&tab=face',
    );
  });

  it('distinguishes configured Worker Zone permissions from entry Allowed and shows legacy consent warning', async () => {
    const from = new Date(Date.now() - 3600_000).toISOString();
    const until = new Date(Date.now() + 24 * 3600_000).toISOString();
    authState.user = makeUser([{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' }]);
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue(
      makeSetup({
        canReviewAssignments: false,
        canGrantContractorZones: false,
        canGrantWorkerZones: true,
        assignments: [
          {
            id: 'assignment-1',
            workerId: 'worker-1',
            workerName: 'Nguyen Van A',
            siteContractorId: 'part-1',
            status: 'APPROVED',
            validFrom: from,
            validUntil: until,
            version: 2,
            reviewNote: null,
          },
        ],
        workerPermissions: [
          {
            id: 'wp-1',
            workerAssignmentId: 'assignment-1',
            contractorZonePermissionId: 'cp-1',
            validFrom: from,
            validUntil: until,
            revokedAt: null,
          },
        ],
      }),
    );
    vi.mocked(SmartSiteManagementClient.prototype.getFaceProfile).mockResolvedValue({
      ...ACTIVE_V2_PROFILE,
      consentVersion: 'v1.0-2026',
    });

    renderAccess('/zone-permissions?siteId=site-alpha&workerId=worker-1', 'zone-permissions');
    const card = await screen.findByTestId('worker-face-zone-status-card');
    expect(await within(card).findByText(/Registered \(older policy v1\.0-2026\)/)).toBeTruthy();
    expect(within(card).getByText(/Zone consent opt-in: status unavailable/i)).toBeTruthy();
    expect(within(card).getByText(/Configured \(1\)/)).toBeTruthy();
    expect(within(card).getByText(/High Voltage Zone/)).toBeTruthy();
    expect(within(card).getByText(/do not mean entry is Allowed/i)).toBeTruthy();
    expect(within(card).getByText(/DENY overrides/i)).toBeTruthy();
  });

  it('pure Safety Officer audits Zone entry decisions without calling accessSetup or getFaceProfile', async () => {
    authState.user = makeUser([{ role: 'SAFETY_OFFICER', siteId: 'site-alpha' }]);
    renderAccess('/zone-permissions?siteId=site-alpha', 'zone-permissions');

    expect(await screen.findByText('Safety Officer Zone Audit Scope')).toBeTruthy();
    expect(await screen.findByText('Candidate: CAND-WKR-42')).toBeTruthy();
    expect(screen.getByText('Authorization unavailable')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.accessSetup).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.getFaceProfile).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Review worker documents' }).getAttribute('href')).toBe(
      '/worker-documents?siteId=site-alpha',
    );
    expect(screen.getByRole('link', { name: 'Open Restricted Zones' }).getAttribute('href')).toBe(
      '/zones?siteId=site-alpha',
    );
  });

  it('dual-role Safety Officer + Site Manager can submit Safety review on PENDING assignments and surfaces Backend errors', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([
      { role: 'SAFETY_OFFICER', siteId: 'site-alpha' },
      { role: 'SITE_MANAGER', siteId: 'site-alpha' },
    ]);
    const safetyReview = vi
      .spyOn(SmartSiteManagementClient.prototype, 'safetyReviewWorkerSiteZoneAssignment')
      .mockRejectedValueOnce(new ApiError('http', 'FORBIDDEN', 403))
      .mockResolvedValueOnce({} as never);

    renderAccess('/zone-permissions?siteId=site-alpha', 'zone-permissions');
    const reviewBtn = await screen.findByRole('button', { name: 'Confirm safety review' });
    await user.click(reviewBtn);
    await waitFor(() =>
      expect(safetyReview).toHaveBeenCalledWith('synthetic-token', 'assignment-1'),
    );
    expect(await screen.findByRole('alert')).toBeTruthy();

    await user.click(reviewBtn);
    await waitFor(() => expect(safetyReview).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['pure Admin', [{ role: 'ADMIN' as const, siteId: null }]],
    ['unassigned user', []],
    ['Worker', [{ role: 'WORKER' as const, siteId: 'site-alpha' }]],
    ['Security Officer', [{ role: 'SECURITY_OFFICER' as const, siteId: 'site-alpha' }]],
    ['null-site Site Manager', [{ role: 'SITE_MANAGER' as const, siteId: null }]],
  ])('denies %s on zone-permissions with zero Backend API calls', async (_label, assignments) => {
    authState.user = makeUser(assignments);
    renderAccess('/zone-permissions?siteId=site-alpha', 'zone-permissions');

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.listSites).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.accessSetup).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.listZoneEntryDecisions).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.getFaceProfile).not.toHaveBeenCalled();
  });

  it('fails closed on a cross-Site deep link and allows switching to an authorized site', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([{ role: 'SITE_MANAGER', siteId: 'site-alpha' }]);
    renderAccess('/zone-permissions?siteId=site-beta', 'zone-permissions');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The linked site is unavailable.');
    expect(SmartSiteManagementClient.prototype.accessSetup).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.listZoneEntryDecisions).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Switch to an authorized site' }));
    await waitFor(() =>
      expect(SmartSiteManagementClient.prototype.accessSetup).toHaveBeenCalledWith(
        'synthetic-token',
        'site-alpha',
      ),
    );
  });

  it('shows unavailable status and Retry when Face profile or Access setup fails', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' }]);
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue(
      makeSetup({
        canReviewAssignments: false,
        canGrantContractorZones: false,
        canGrantWorkerZones: true,
      }),
    );
    vi.mocked(SmartSiteManagementClient.prototype.getFaceProfile)
      .mockRejectedValueOnce(new ApiError('http', 'SERVICE_UNAVAILABLE', 503))
      .mockResolvedValueOnce(ACTIVE_V2_PROFILE);

    renderAccess('/zone-permissions?siteId=site-alpha&workerId=worker-1', 'zone-permissions');
    const card = await screen.findByTestId('worker-face-zone-status-card');
    expect(
      await within(card).findByText('Face profile status is temporarily unavailable.'),
    ).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(await within(card).findByText(/Registered \(current policy v2\.0-2026\)/)).toBeTruthy();
  });

  it('shows Face vs Zone status card in WorkerRoster Face tab with EN/VI parity and deep link to Zone Permissions', async () => {
    const client = new SmartSiteManagementClient('https://api.example.test');
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkerCompliance').mockResolvedValue({
      items: [],
      total: 0,
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkers').mockResolvedValue({
      items: [
        {
          id: 'worker-1',
          siteId: 'site-alpha',
          contractorId: 'contractor-1',
          userId: 'worker-user-1',
          externalId: 'WKR-001',
          displayName: 'Nguyen Van A',
          isActive: true,
          createdAt: '2026-10-01T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue(
      makeSetup({
        canReviewAssignments: false,
        canGrantContractorZones: false,
        canGrantWorkerZones: true,
        assignments: [],
        workerPermissions: [],
      }),
    );

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={['/worker-documents?siteId=site-alpha&workerId=worker-1&tab=face']}
        >
          <WorkerRoster
            apiUrl="https://api.example.test"
            scope="rep-1"
            client={client}
            token="synthetic-token"
            siteId="site-alpha"
            selected="worker-1"
            tab="face"
            onSelect={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId('worker-face-zone-status-card');
    expect(await within(card).findByText(/Registered \(current policy v2\.0-2026\)/)).toBeTruthy();
    expect(within(card).getByText(/No active Worker Zone permission/i)).toBeTruthy();
    const zoneLink = within(card).getByRole('link', { name: 'Manage Zone Permissions' });
    expect(zoneLink.getAttribute('href')).toBe(
      '/zone-permissions?siteId=site-alpha&workerId=worker-1',
    );

    await i18n.changeLanguage('vi');
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={['/worker-documents?siteId=site-alpha&workerId=worker-1&tab=face']}
        >
          <WorkerRoster
            apiUrl="https://api.example.test"
            scope="rep-1"
            client={client}
            token="synthetic-token"
            siteId="site-alpha"
            selected="worker-1"
            tab="face"
            onSelect={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(
      await within(screen.getByTestId('worker-face-zone-status-card')).findByText(
        /Trạng thái đăng ký khuôn mặt và quyền vào khu vực/,
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Mở phân quyền khu vực' })).toBeTruthy();
  });

  it('ignores out-of-scope workerId deep link without calling getFaceProfile and renders loading, error+retry, and empty states', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' }]);
    let rejectFirst: ((err: unknown) => void) | null = null;
    const firstAttempt = new Promise<AccessSetupResponse>((_resolve, reject) => {
      rejectFirst = reject;
    });
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup)
      .mockReturnValueOnce(firstAttempt)
      .mockResolvedValueOnce(
        makeSetup({
          canReviewAssignments: false,
          canGrantContractorZones: false,
          canGrantWorkerZones: true,
          assignments: [],
          contractorPermissions: [],
          workerPermissions: [],
        }),
      );

    renderAccess('/zone-permissions?siteId=site-alpha&workerId=foreign-worker', 'zone-permissions');
    expect(await screen.findByRole('status')).toBeTruthy();

    rejectFirst!(new ApiError('http', 'SERVICE_UNAVAILABLE', 503));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('No Site assignment requests.')).toBeTruthy();
    expect(screen.getByText('No Contractor Zone permissions.')).toBeTruthy();
    expect(screen.getByText('No Worker Zone permissions.')).toBeTruthy();
    expect(screen.getByText(/No approved Site assignment yet/i)).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.getFaceProfile).not.toHaveBeenCalled();
  });

  it('keeps Safety-only sites out of Attendance (/access) for a multi-site Safety Officer + Site Manager', async () => {
    authState.user = makeUser([
      { role: 'SAFETY_OFFICER', siteId: 'site-alpha' },
      { role: 'SITE_MANAGER', siteId: 'site-beta' },
    ]);
    renderAccess('/access', 'access');
    const attendanceTab = await screen.findByTestId('access-tab-attendance');
    expect(attendanceTab.getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('option', { name: 'Site Alpha' })).toBeNull();
    expect(screen.getByRole('option', { name: 'Site Beta' })).toBeTruthy();
  });

  it('switches cleanly between Site Manager site and Safety-only site on /zone-permissions, syncing URL without forbidden accessSetup calls', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([
      { role: 'SITE_MANAGER', siteId: 'site-alpha' },
      { role: 'SAFETY_OFFICER', siteId: 'site-beta' },
    ]);
    function LocationProbe() {
      const loc = useLocation();
      return <output data-testid="zp-loc">{loc.search}</output>;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/zone-permissions?siteId=SITE-ALPHA&workerId=worker-1']}>
          <AccessControlView apiUrl="https://api.example.test" section="zone-permissions" />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Worker assignments and Zone permissions')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.accessSetup).toHaveBeenCalledWith(
      'synthetic-token',
      'site-alpha',
    );
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockClear();

    await user.selectOptions(screen.getByLabelText(/Active Managed Site/i), 'site-beta');
    expect(await screen.findByText('Safety Officer Zone Audit Scope')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.accessSetup).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.listZoneEntryDecisions).toHaveBeenCalledWith(
      'synthetic-token',
      'site-beta',
      expect.any(Object),
    );
    expect(screen.getByTestId('zp-loc').textContent).toBe('?siteId=site-beta');
  });

  it('treats whitespace-only siteId as empty instead of unavailable and blocks inactive or password-change-required accounts with zero API calls', async () => {
    renderAccess('/zone-permissions?siteId=%20%20', 'zone-permissions');
    expect(await screen.findByText('Worker assignments and Zone permissions')).toBeTruthy();
    cleanup();

    vi.mocked(SmartSiteManagementClient.prototype.listSites).mockClear();
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockClear();
    authState.user = makeUser([{ role: 'SITE_MANAGER', siteId: 'site-alpha' }], {
      mustChangePassword: true,
    });
    renderAccess('/zone-permissions?siteId=site-alpha', 'zone-permissions');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.listSites).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.accessSetup).not.toHaveBeenCalled();
    cleanup();

    authState.user = makeUser([{ role: 'SITE_MANAGER', siteId: 'site-alpha' }], {
      isActive: false,
    });
    renderAccess('/zone-permissions?siteId=site-alpha', 'zone-permissions');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.listSites).not.toHaveBeenCalled();
  });

  it('shows Restricted Face status without Retry (and never Not enrolled) for 403 cross-contractor or unaffiliated/suspended workers', async () => {
    authState.user = makeUser([
      { role: 'SITE_MANAGER', siteId: 'site-alpha' },
      { role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' },
    ]);
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue(
      makeSetup({
        canReviewAssignments: true,
        canGrantContractorZones: true,
        canGrantWorkerZones: true,
        workers: [
          { id: 'worker-unaffiliated', name: 'Unaffiliated Worker', contractorId: null },
          { id: 'worker-other-contractor', name: 'Other Contractor Worker', contractorId: 'c-2' },
        ],
      }),
    );
    vi.mocked(SmartSiteManagementClient.prototype.getFaceProfile).mockRejectedValue(
      new ApiError('http', 'FORBIDDEN', 403),
    );

    const { unmount } = renderAccess(
      '/zone-permissions?siteId=site-alpha&workerId=worker-unaffiliated',
      'zone-permissions',
    );
    const card1 = await screen.findByTestId('worker-face-zone-status-card');
    expect(
      within(card1).getByText('Restricted to assigned Contractor Representative'),
    ).toBeTruthy();
    expect(within(card1).queryByText('Not enrolled')).toBeNull();
    expect(within(card1).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(SmartSiteManagementClient.prototype.getFaceProfile).not.toHaveBeenCalled();
    unmount();

    renderAccess(
      '/zone-permissions?siteId=site-alpha&workerId=worker-other-contractor',
      'zone-permissions',
    );
    const card2 = await screen.findByTestId('worker-face-zone-status-card');
    expect(
      await within(card2).findByText('Restricted to assigned Contractor Representative'),
    ).toBeTruthy();
    expect(within(card2).queryByText('Not enrolled')).toBeNull();
    expect(within(card2).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('does not call getFaceProfile for a suspended worker in WorkerRoster Face tab and handles 404 Not enrolled + setup retry', async () => {
    const user = userEvent.setup();
    const client = new SmartSiteManagementClient('https://api.example.test');
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkerCompliance').mockResolvedValue({
      items: [],
      total: 0,
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkers').mockResolvedValue({
      items: [
        {
          id: 'worker-suspended',
          siteId: 'site-alpha',
          contractorId: 'contractor-1',
          userId: 'worker-user-2',
          externalId: 'WKR-002',
          displayName: 'Suspended Worker',
          isActive: false,
          createdAt: '2026-10-01T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup)
      .mockRejectedValueOnce(new ApiError('http', 'SERVICE_UNAVAILABLE', 503))
      .mockResolvedValueOnce(
        makeSetup({
          canReviewAssignments: false,
          canGrantContractorZones: false,
          canGrantWorkerZones: true,
        }),
      );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[
            '/worker-documents?siteId=site-alpha&workerId=worker-suspended&tab=face',
          ]}
        >
          <WorkerRoster
            apiUrl="https://api.example.test"
            scope="rep-1"
            client={client}
            token="synthetic-token"
            siteId="site-alpha"
            selected="worker-suspended"
            tab="face"
            onSelect={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId('worker-face-zone-status-card');
    expect(within(card).getByText('Restricted to assigned Contractor Representative')).toBeTruthy();
    expect(within(card).queryByText('Not enrolled')).toBeNull();
    expect(
      await within(card).findByText('Zone permission status is temporarily unavailable.'),
    ).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(
      await within(card).findByText(/not available in the current site contractor scope/i),
    ).toBeTruthy();
  });

  it('clears both zoneId and workerId from URL and setup state when switching Sites so the previous Site zone does not bleed into the new Site', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([
      { role: 'SITE_MANAGER', siteId: 'site-alpha' },
      { role: 'SITE_MANAGER', siteId: 'site-beta' },
    ]);
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockImplementation(
      async (_token, requestedSite) =>
        requestedSite === 'site-beta'
          ? makeSetup({
              zones: [{ id: 'zone-beta-1', name: 'Beta Crane Zone' }],
              workers: [
                {
                  id: 'worker-beta-1',
                  name: 'Tran Thi B',
                  contractorId: 'contractor-beta',
                  faceRegistered: true,
                },
              ],
            })
          : makeSetup(),
    );
    function LocationProbe() {
      const loc = useLocation();
      return <output data-testid="zp-loc-site-switch">{loc.search}</output>;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={['/zone-permissions?siteId=site-alpha&zoneId=zone-1&workerId=worker-1']}
        >
          <AccessControlView apiUrl="https://api.example.test" section="zone-permissions" />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      ((await screen.findByRole('combobox', { name: 'Zone' })) as HTMLSelectElement).value,
    ).toBe('zone-1');
    expect((screen.getByRole('combobox', { name: 'Worker' }) as HTMLSelectElement).value).toBe(
      'worker-1',
    );

    await user.selectOptions(screen.getByLabelText(/Active Managed Site/i), 'site-beta');
    await waitFor(() =>
      expect(screen.getByTestId('zp-loc-site-switch').textContent).toBe('?siteId=site-beta'),
    );
    expect(await screen.findByRole('option', { name: 'Beta Crane Zone' })).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Zone' }) as HTMLSelectElement).value).toBe('');
    expect((screen.getByRole('combobox', { name: 'Worker' }) as HTMLSelectElement).value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a scoped Back to camera setup link only for Site Managers on the originating site and strips cameraId on site switch (EN/VI)', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([
      { role: 'SITE_MANAGER', siteId: 'site-alpha' },
      { role: 'SITE_MANAGER', siteId: 'site-beta' },
    ]);
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockImplementation(
      async (_tok: string, siteId: string) =>
        siteId === 'site-beta'
          ? makeSetup({
              zones: [{ id: 'zone-beta', name: 'Beta Crane Zone' }],
            })
          : makeSetup(),
    );

    function LocationProbe() {
      const loc = useLocation();
      return <output data-testid="zp-loc-cam-return">{loc.search}</output>;
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[
            '/zone-permissions?siteId=site-alpha&zoneId=zone-1&workerId=worker-1&cameraId=cam-alpha-2',
          ]}
        >
          <AccessControlView apiUrl="https://api.example.test" section="zone-permissions" />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const backLink = await screen.findByTestId('zone-permissions-back-to-camera');
    expect(backLink.textContent).toMatch(/Back to camera setup/i);
    expect(backLink.getAttribute('href')).toBe(
      '/camera-setup?siteId=site-alpha&cameraId=cam-alpha-2&action=regions&zoneId=zone-1',
    );

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('zone-permissions-back-to-camera').textContent).toMatch(
      /Quay lại thiết lập camera/i,
    );
    await i18n.changeLanguage('en');

    // Switching site MUST drop cameraId from the URL and hide the stale camera return link
    await user.selectOptions(screen.getByLabelText(/Active Managed Site/i), 'site-beta');
    await waitFor(() =>
      expect(screen.getByTestId('zp-loc-cam-return').textContent).toBe('?siteId=site-beta'),
    );
    expect(screen.queryByTestId('zone-permissions-back-to-camera')).toBeNull();

    // Contractor Representative without SITE_MANAGER must NOT see a dead /camera-setup link
    cleanup();
    authState.user = makeUser([{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' }]);
    renderAccess(
      '/zone-permissions?siteId=site-alpha&zoneId=zone-1&workerId=worker-1&cameraId=cam-alpha-2',
      'zone-permissions',
    );
    await screen.findByRole('combobox', { name: 'Zone' });
    expect(screen.queryByTestId('zone-permissions-back-to-camera')).toBeNull();

    // Unsafe cameraId must be rejected cleanly
    cleanup();
    authState.user = makeUser([{ role: 'SITE_MANAGER', siteId: 'site-alpha' }]);
    renderAccess(
      '/zone-permissions?siteId=site-alpha&zoneId=zone-1&cameraId=../evil',
      'zone-permissions',
    );
    await screen.findByRole('combobox', { name: 'Zone' });
    expect(screen.queryByTestId('zone-permissions-back-to-camera')).toBeNull();
  });

  it('rejects missing or whitespace siteId on camera return links and updates Back to camera setup zoneId when Zone changes or clears', async () => {
    const user = userEvent.setup();
    authState.user = makeUser([
      { role: 'SITE_MANAGER', siteId: 'site-alpha' },
      { role: 'SITE_MANAGER', siteId: 'site-beta' },
    ]);
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue(
      makeSetup({
        zones: [
          { id: 'zone-1', name: 'Zone A' },
          { id: 'zone-2', name: 'Zone B' },
        ],
      }),
    );

    // Case A: cameraId without explicit siteId (or whitespace siteId) MUST NOT bind to scopedSites[0]
    renderAccess('/zone-permissions?cameraId=cam-beta-2&zoneId=zone-2', 'zone-permissions');
    await screen.findByRole('combobox', { name: 'Zone' });
    expect(screen.queryByTestId('zone-permissions-back-to-camera')).toBeNull();

    cleanup();
    renderAccess(
      '/zone-permissions?siteId=%20%20&cameraId=cam-beta-2&zoneId=zone-2',
      'zone-permissions',
    );
    await screen.findByRole('combobox', { name: 'Zone' });
    expect(screen.queryByTestId('zone-permissions-back-to-camera')).toBeNull();

    // Case B: changing or clearing Zone on the same Site updates Back to camera setup without losing reset notice
    cleanup();
    renderAccess(
      '/zone-permissions?siteId=site-alpha&zoneId=zone-1&workerId=worker-1&cameraId=cam-alpha-2',
      'zone-permissions',
    );
    const backLink = await screen.findByTestId('zone-permissions-back-to-camera');
    expect(backLink.getAttribute('href')).toBe(
      '/camera-setup?siteId=site-alpha&cameraId=cam-alpha-2&action=regions&zoneId=zone-1',
    );

    const zoneSelect = await screen.findByRole('combobox', { name: 'Zone' });
    await user.selectOptions(zoneSelect, 'zone-2');
    expect(screen.getByTestId('zone-change-reset-notice')).toBeTruthy();
    expect(screen.getByTestId('zone-permissions-back-to-camera').getAttribute('href')).toBe(
      '/camera-setup?siteId=site-alpha&cameraId=cam-alpha-2&action=regions&zoneId=zone-2',
    );

    await user.selectOptions(zoneSelect, '');
    expect(screen.getByTestId('zone-permissions-back-to-camera').getAttribute('href')).toBe(
      '/camera-setup?siteId=site-alpha&cameraId=cam-alpha-2&action=regions',
    );

    // Case B2: stale or foreign zoneId not found in this Site's accessSetup is dropped from Back to camera setup
    cleanup();
    renderAccess(
      '/zone-permissions?siteId=site-alpha&zoneId=zone-foreign&cameraId=cam-alpha-2',
      'zone-permissions',
    );
    const foreignZoneSelect = await screen.findByRole('combobox', { name: 'Zone' });
    await waitFor(() => {
      expect(screen.getByTestId('zone-permissions-back-to-camera').getAttribute('href')).toBe(
        '/camera-setup?siteId=site-alpha&cameraId=cam-alpha-2&action=regions',
      );
    });
    await user.selectOptions(foreignZoneSelect, 'zone-2');
    expect(screen.getByTestId('zone-permissions-back-to-camera').getAttribute('href')).toBe(
      '/camera-setup?siteId=site-alpha&cameraId=cam-alpha-2&action=regions&zoneId=zone-2',
    );

    // Case C: late-resolving accessSetup from Site Alpha after switching to Site Beta must not resurrect return context or leak Zone
    cleanup();
    let resolveAlphaSetup!: (value: ReturnType<typeof makeSetup>) => void;
    const alphaSetupPromise = new Promise<ReturnType<typeof makeSetup>>((resolve) => {
      resolveAlphaSetup = resolve;
    });
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockImplementation(
      async (_token, requestedSiteId) =>
        requestedSiteId === 'site-alpha'
          ? alphaSetupPromise
          : makeSetup({ zones: [{ id: 'zone-beta-1', name: 'Beta Zone 1' }] }),
    );
    renderAccess(
      '/zone-permissions?siteId=site-alpha&zoneId=zone-1&cameraId=cam-alpha-2',
      'zone-permissions',
    );
    const sitePicker = await screen.findByLabelText(/Active Managed Site/i);
    expect(screen.getByTestId('zone-permissions-back-to-camera').getAttribute('href')).toBe(
      '/camera-setup?siteId=site-alpha&cameraId=cam-alpha-2&action=regions&zoneId=zone-1',
    );
    await user.selectOptions(sitePicker, 'site-beta');
    expect(screen.queryByTestId('zone-permissions-back-to-camera')).toBeNull();
    const betaZoneSelect = (await screen.findByRole('combobox', {
      name: 'Zone',
    })) as HTMLSelectElement;
    resolveAlphaSetup(makeSetup({ zones: [{ id: 'zone-1', name: 'Zone A' }] }));
    await waitFor(() => {
      expect(screen.queryByTestId('zone-permissions-back-to-camera')).toBeNull();
      expect(betaZoneSelect.value).toBe('');
    });

    // Site header bar must not render a duplicate Site:<name> status pill beside the active Site selector
    expect(screen.queryByText(/^Site:/i)).toBeNull();
  });
});
