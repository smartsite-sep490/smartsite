import { SiteAccessSetupView } from './permissions/SiteAccessSetupView';
import { ZoneDecisionHistory } from './permissions/ZoneDecisionHistory';
// @vitest-environment jsdom
import React from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { SmartSiteManagementClient } from '@smartsite/api-client';
import type {
  LoginResponse,
  SiteResponse,
  WorkerResponse,
  ZoneEntryDecisionResponse,
  Page,
} from '@smartsite/api-client';
import { AccessControlView } from './AccessControlView';
import i18n from '../../i18n';

const authSessionMock = vi.hoisted(() => ({
  accessToken: 'mock-admin-token',
  user: null as unknown,
  logout: vi.fn(),
}));

vi.mock('../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/auth/auth-session')>()),
  useAuth: () => ({
    accessToken: authSessionMock.accessToken,
    setAccessToken: vi.fn(),
    isSessionExpired: false,
    triggerSessionExpired: vi.fn(),
    dismissSessionExpired: vi.fn(),
  }),
  useCurrentUser: () => ({
    data: authSessionMock.user,
    isPending: false,
    isError: false,
    error: null,
  }),
  useLogout: () => ({
    mutate: authSessionMock.logout,
    isPending: false,
  }),
}));

const mockAdminLoginResponse: LoginResponse = {
  accessToken: 'mock-admin-token',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2026-10-01T23:59:59Z',
  refreshTokenExpiresAt: '2026-10-02T23:59:59Z',
  user: {
    id: 'user-admin-1',
    username: 'admin',
    displayName: 'Quản trị viên Hệ thống',
    roleAssignments: [{ role: 'ADMIN', siteId: null }],
    isActive: true,
    mustChangePassword: false,
  },
};

const mockSitesList: Page<SiteResponse> = {
  items: [
    {
      id: 'site-alpha',
      code: 'SITE-A',
      name: 'Công trường Alpha',
      createdAt: '2026-09-30T00:00:00Z',
    },
    {
      id: 'site-beta',
      code: 'SITE-B',
      name: 'Công trường Beta',
      createdAt: '2026-09-30T00:00:00Z',
    },
  ],
  total: 2,
};

const mockWorkersList: Page<WorkerResponse> = {
  items: [
    {
      id: 'worker-1',
      siteId: 'site-alpha',
      contractorId: null,
      userId: null,
      externalId: 'WKR-001',
      displayName: 'Nguyen Van A',
      isActive: true,
      createdAt: '2026-09-30T00:00:00Z',
    },
  ],
  total: 1,
};

const mockDecisionsList: Page<ZoneEntryDecisionResponse> = {
  items: [
    {
      id: 'decision-201',
      eventId: 'evt-ai-101',
      siteId: 'site-alpha',
      zoneId: 'zone-1',
      workerId: null,
      candidateWorkerId: 'CANDIDATE-WKR-99',
      trackId: 104,
      status: 'UNAVAILABLE',
      reasonCode: 'ZONE_ENTRY_IDENTITY_UNAVAILABLE',
      evaluatedAt: '2026-09-30T10:15:00.000Z',
      createdAt: '2026-09-30T10:15:00.000Z',
    },
  ],
  total: 1,
};

const setupData = {
  canReviewAssignments: true,
  canGrantContractorZones: true,
  canGrantWorkerZones: true,
  participations: [
    {
      id: 'participation-1',
      contractorId: 'contractor-1',
      name: 'Contractor One',
      validFrom: '2026-10-01T00:00:00Z',
      validUntil: '2026-10-31T00:00:00Z',
    },
  ],
  workers: [
    { id: 'worker-1', name: 'Nguyen Van A', contractorId: 'contractor-1', faceRegistered: true },
  ],
  zones: [{ id: 'zone-1', name: 'Restricted area' }],
  assignments: [
    {
      id: 'assignment-1',
      workerId: 'worker-1',
      workerName: 'Nguyen Van A',
      siteContractorId: 'participation-1',
      status: 'PENDING',
      validFrom: '2026-10-05T00:00:00Z',
      validUntil: '2026-10-06T00:00:00Z',
      version: 1,
      reviewNote: null,
    },
  ],
  contractorPermissions: [
    {
      id: 'cp-1',
      siteContractorId: 'participation-1',
      zoneId: 'zone-1',
      validFrom: '2026-10-05T00:00:00Z',
      validUntil: '2026-10-06T00:00:00Z',
      revokedAt: null,
    },
  ],
  workerPermissions: [],
};
describe('Site Access ERD integration', () => {
  let queryClient: QueryClient;
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    authSessionMock.user = mockAdminLoginResponse.user;
    authSessionMock.logout.mockReset();
    vi.spyOn(SmartSiteManagementClient.prototype, 'listSites').mockResolvedValue(mockSitesList);
    vi.spyOn(SmartSiteManagementClient.prototype, 'accessSetup').mockResolvedValue(setupData);
    vi.spyOn(SmartSiteManagementClient.prototype, 'attendanceOverview').mockResolvedValue({
      canRequestCorrection: false,
      canReviewCorrection: false,
      sessions: [],
      corrections: [],
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkers').mockResolvedValue(mockWorkersList);
    vi.spyOn(SmartSiteManagementClient.prototype, 'listZoneEntryDecisions').mockResolvedValue(
      mockDecisionsList,
    );
    vi.spyOn(SmartSiteManagementClient.prototype, 'listVisits').mockResolvedValue({ items: [] });
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, '', '/');
    queryClient.clear();
    vi.restoreAllMocks();
  });
  function mount(
    view: 'access' | 'visitor-passes' | 'zone-permissions' | 'setup' | 'history' = 'access',
  ) {
    render(
      <QueryClientProvider client={queryClient}>
        {view === 'setup' ? (
          <SiteAccessSetupView
            apiUrl="https://api.example.test"
            token="mock-admin-token"
            siteId="site-alpha"
            sessionScope="manager"
          />
        ) : view === 'history' ? (
          <ZoneDecisionHistory
            apiUrl="https://api.example.test"
            token="mock-admin-token"
            siteId="site-alpha"
            sessionScope="manager"
          />
        ) : (
          <AccessControlView
            apiUrl="https://api.example.test"
            section={
              view === 'visitor-passes'
                ? 'visitor-passes'
                : view === 'zone-permissions'
                  ? 'zone-permissions'
                  : 'access'
            }
          />
        )}
      </QueryClientProvider>,
    );
  }
  it('denies pure Admin operational access before requesting access setup', async () => {
    mount();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.accessSetup).not.toHaveBeenCalled();
  });
  it('opens the scoped Site from an attendance notification instead of the first Site', async () => {
    window.history.replaceState({}, '', '/access?tab=attendance&siteId=site-beta');
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [
        { role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' },
        { role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-beta' },
      ],
    };
    mount();
    await waitFor(() =>
      expect((screen.getByLabelText(/^Site$/) as HTMLSelectElement).value).toBe('site-beta'),
    );
  });
  it('keeps the current access tab and keyboard focus while clearing linked IDs on Site switch', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [
        { role: 'SITE_MANAGER', siteId: 'site-alpha' },
        { role: 'SITE_MANAGER', siteId: 'site-beta' },
      ],
    };
    const user = userEvent.setup();
    const router = createMemoryRouter(
      [
        {
          path: '/access',
          element: <AccessControlView apiUrl="https://api.example.test" section="access" />,
        },
      ],
      {
        initialEntries: [
          '/access?siteId=site-alpha&tab=attendance&workerId=worker-1&cameraId=camera-1&zoneId=zone-1',
        ],
      },
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await user.click(await screen.findByTestId('access-tab-zone-permissions'));
    const select = document.getElementById('access-site-select') as HTMLSelectElement;
    await user.selectOptions(select, 'site-beta');
    await waitFor(() =>
      expect(screen.getByTestId('access-tab-zone-permissions').getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get('siteId')).toBe('site-beta');
    for (const key of ['cameraId', 'zoneId', 'workerId']) expect(params.has(key)).toBe(false);
    expect(document.activeElement?.id).toBe('access-site-select');
  });
  it('selects only the explicit site for a mixed Admin and Site Manager', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [
        { role: 'ADMIN', siteId: null },
        { role: 'SITE_MANAGER', siteId: 'site-beta' },
      ],
    };
    mount();
    await screen.findByRole('button', { name: /Attendance|Chấm công/i });
    expect(screen.queryByRole('option', { name: /Alpha/i })).toBeNull();
    expect(screen.getByRole('option', { name: /Beta/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Zone Permissions/i })).toBeTruthy();
  });
  it('Site Manager reviews the pending assignment directly with its version', async () => {
    const user = userEvent.setup();
    const decide = vi
      .spyOn(SmartSiteManagementClient.prototype, 'decideWorkerSiteZoneAssignment')
      .mockResolvedValue({} as never);
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }],
    };
    mount('setup');
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(
        'mock-admin-token',
        'assignment-1',
        true,
        expect.objectContaining({ expectedVersion: 1 }),
      ),
    );
  });
  it('revokes the Contractor Zone parent permission through the new scoped endpoint', async () => {
    const user = userEvent.setup();
    const revoke = vi
      .spyOn(SmartSiteManagementClient.prototype, 'revokeZonePermission')
      .mockResolvedValue({ id: 'cp-1' });
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }],
    };
    mount('setup');
    await user.click(await screen.findByRole('button', { name: 'Revoke Contractor Zone' }));
    await waitFor(() =>
      expect(revoke).toHaveBeenCalledWith('mock-admin-token', 'site-alpha', 'cp-1', 'contractor'),
    );
    expect(screen.queryByRole('button', { name: 'Create permission' })).toBeNull();
  });
  it('keeps AI candidate history as authorization unavailable', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }],
    };
    mount('history');
    const candidate = await screen.findByText('Candidate: CANDIDATE-WKR-99');
    const row = within(candidate.closest('tr')!);
    expect(row.getByText('Authorization unavailable')).toBeTruthy();
    expect(row.getByText('#104')).toBeTruthy();
    expect(row.queryByText('Allowed')).toBeNull();
  });
  it('clears dependent grants when worker or Zone changes and only offers matching selections', async () => {
    const user = userEvent.setup();
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue({
      ...setupData,
      participations: [{ ...setupData.participations[0]!, validUntil: '2099-01-01T00:00:00Z' }],
      workers: [
        ...setupData.workers,
        { id: 'worker-2', name: 'Worker Two', contractorId: 'contractor-1', faceRegistered: true },
      ],
      zones: [...setupData.zones, { id: 'zone-2', name: 'Second Zone' }],
      assignments: [
        { ...setupData.assignments[0]!, status: 'APPROVED', validUntil: '2099-01-01T00:00:00Z' },
      ],
      contractorPermissions: [
        { ...setupData.contractorPermissions[0]!, validUntil: '2099-01-01T00:00:00Z' },
      ],
    });
    mount('setup');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Zone' }), 'zone-1');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Worker' }), 'worker-1');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Approved Worker assignment' }),
      'assignment-1',
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Contractor Zone permission' }),
      'cp-1',
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Worker' }), 'worker-2');
    expect(
      (screen.getByRole('combobox', { name: 'Approved Worker assignment' }) as HTMLSelectElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByRole('combobox', { name: 'Contractor Zone permission' }) as HTMLSelectElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByRole('button', { name: 'Grant Worker Zone' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole('option', { name: /Nguyen Van A ·/ })).toBeNull();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Worker' }), 'worker-1');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Approved Worker assignment' }),
      'assignment-1',
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Contractor Zone permission' }),
      'cp-1',
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'zone-2');
    expect(
      (screen.getByRole('combobox', { name: 'Approved Worker assignment' }) as HTMLSelectElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByRole('combobox', { name: 'Contractor Zone permission' }) as HTMLSelectElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByRole('button', { name: 'Grant Worker Zone' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
  it('opens dedicated Visitor passes section while keeping the shared session', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }],
    };
    mount('visitor-passes');
    await screen.findByText('No visitor pass requests at this site.');
    expect(screen.queryByRole('button', { name: /Attendance|Chấm công/i })).toBeNull();
    expect(authSessionMock.logout).not.toHaveBeenCalled();
  });
  it('filters Face grants to enrolled workers and keeps the requested Zone selected', async () => {
    const user = userEvent.setup();
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue({
      ...setupData,
      workers: [
        ...setupData.workers,
        {
          id: 'not-enrolled',
          name: 'No Face enrollment',
          contractorId: 'contractor-1',
          faceRegistered: false,
        },
      ],
    });
    window.history.replaceState(
      {},
      '',
      '/zone-permissions?siteId=site-alpha&zoneId=zone-1&workerId=worker-1',
    );
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' }],
    };
    mount('zone-permissions');
    expect(
      ((await screen.findByRole('combobox', { name: 'Worker' })) as HTMLSelectElement).value,
    ).toBe('worker-1');
    expect((screen.getByRole('combobox', { name: 'Zone' }) as HTMLSelectElement).value).toBe(
      'zone-1',
    );
    expect(screen.queryByRole('option', { name: 'No Face enrollment' })).toBeNull();
    await user.click(
      screen.getByRole('checkbox', { name: 'Only workers with active Face enrollment' }),
    );
    expect(screen.getByRole('option', { name: 'No Face enrollment' })).toBeTruthy();
  });
  it('does not duplicate app-level sign out in the Worker access header', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'WORKER', siteId: 'site-alpha' }],
    };
    mount();
    await screen.findByRole('button', { name: /Attendance|Chấm công/i });
    expect(screen.queryByRole('button', { name: /sign out/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Visitor Passes/i })).toBeNull();
    expect(authSessionMock.logout).not.toHaveBeenCalled();
  });
  it('keeps sign-out in the shared shell for a manager attendance workspace', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }],
    };
    mount();
    await screen.findByRole('button', { name: /Attendance|Chấm công/i });
    expect(screen.queryByRole('button', { name: /Visitor Passes|Khách viếng thăm/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /sign out/i })).toBeNull();
    expect(authSessionMock.logout).not.toHaveBeenCalled();
  });
  it('Representative opens Attendance by default with scoped Zone Permissions tab and no Site Manager controls', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-alpha' }],
    };
    vi.mocked(SmartSiteManagementClient.prototype.accessSetup).mockResolvedValue({
      ...setupData,
      canReviewAssignments: false,
      canGrantContractorZones: false,
    });
    mount();
    await screen.findByText('Recent attendance');
    expect(screen.getByTestId('access-tab-attendance').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('access-tab-zone-permissions')).toBeTruthy();
    expect(screen.queryByRole('banner')).toBeNull();
    expect(screen.queryByRole('button', { name: /sign out/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Security Gate Desk/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revoke Contractor Zone' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Worker Biometrics/i })).toBeNull();
  });
  it('Site Manager can open its approval queue and configure Site permissions', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }],
    };
    mount('visitor-passes');
    await screen.findByText('No visitor pass requests at this site.');
    expect(screen.queryByRole('button', { name: /Zone Permissions/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Gate Permissions/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Worker Biometrics/i })).toBeNull();
  });
  it('Worker sees personal QR and attendance without gate operations or self-enrollment', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'WORKER', siteId: 'site-alpha' }],
    };
    mount();
    await screen.findByRole('button', { name: 'Get My QR' });
    expect(screen.queryByRole('button', { name: /Security Gate Desk/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Visitor Passes/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Worker Biometrics/i })).toBeNull();
    await screen.findByText(/Attendance/i);
  });

  it('Security has worker and visitor gate operations without approval or permission controls', async () => {
    authSessionMock.user = {
      ...mockAdminLoginResponse.user,
      roleAssignments: [{ role: 'SECURITY_OFFICER', siteId: 'site-alpha' }],
    };
    vi.spyOn(SmartSiteManagementClient.prototype, 'listGateAccessLogs').mockResolvedValue({
      items: [],
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listVisitorEvents').mockResolvedValue({
      items: [],
    });
    vi.mocked(SmartSiteManagementClient.prototype.listVisits).mockResolvedValue({
      items: [
        {
          id: 'pending-visit',
          siteId: 'site-alpha',
          visitorName: 'Synthetic visitor',
          company: '',
          contact: '',
          hostName: 'Synthetic host',
          purpose: 'Visit',
          targetArea: 'Office',
          groupSize: 1,
          gateId: 'a1000000-0000-4000-8000-000000000001',
          validFrom: new Date().toISOString(),
          validUntil: new Date(Date.now() + 3600000).toISOString(),
          status: 'PENDING',
          decidedByUserId: null,
          enteredCount: 0,
          exitedCount: 0,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    const user = userEvent.setup();
    mount();
    await screen.findByRole('button', { name: /Worker entry \/ exit/i });
    const tabs = within(screen.getByRole('navigation', { name: 'Access control tabs' }));
    expect(tabs.getAllByRole('button')).toHaveLength(2);
    expect(
      tabs.getByRole('button', { name: /Worker entry \/ exit/i }).getAttribute('aria-current'),
    ).toBe('page');
    expect(SmartSiteManagementClient.prototype.listWorkers).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Worker profile')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verify Worker manually' })).toBeNull();
    expect(SmartSiteManagementClient.prototype.accessSetup).not.toHaveBeenCalled();
    await user.click(tabs.getByRole('button', { name: /Visitor entry \/ exit/i }));
    await screen.findByText('Synthetic visitor');
    expect(screen.getByRole('button', { name: i18n.t('visitor.preview') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: i18n.t('visitor.approve') })).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('visitor.reject') })).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('visitor.cancel') })).toBeNull();
  });

  it('shows only the empty state instead of a scrollable header without decisions', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listZoneEntryDecisions).mockResolvedValueOnce({
      ...mockDecisionsList,
      items: [],
      total: 0,
    });
    mount('history');
    await screen.findByText(i18n.t('zone_decision_history.no_entry_decisions_at_this_site'));
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('keeps ZoneDecisionHistory columns horizontally scrollable and spaced on narrow mobile viewports', async () => {
    mount('history');
    const table = await screen.findByRole('table');
    expect(table.className).toMatch(/min-w-/);
    const headers = within(table).getAllByRole('columnheader');
    expect(headers).toHaveLength(5);
    for (const header of headers) {
      expect(header.className).toContain('px-3');
      expect(header.className).toContain('whitespace-nowrap');
    }
  });
});
