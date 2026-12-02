// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractorDashboardView } from './ContractorDashboardView';
import { DashboardView } from '../dashboard/DashboardView';
vi.mock('../dashboard/AdminDashboardView', () => ({
  AdminDashboardView: () => <div>Administration overview</div>,
}));

const api = vi.hoisted(() => ({
  contractorDashboardScopes: vi.fn(),
  contractorDashboard: vi.fn(),
  listContractorTeams: vi.fn(),
  contractorTeamDetail: vi.fn(),
  createContractorTeam: vi.fn(),
  updateContractorTeam: vi.fn(),
  archiveContractorTeam: vi.fn(),
  listContractorTeamWorkers: vi.fn(),
  assignContractorTeam: vi.fn(),
  teamZoneSetup: vi.fn(),
  grantTeamZone: vi.fn(),
  revokeTeamZone: vi.fn(),
  setContractorTeamLeader: vi.fn(),
}));

vi.mock('@smartsite/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@smartsite/api-client')>()),
  SmartSiteManagementClient: class {
    constructor() {
      return api;
    }
  },
}));

interface MockUser {
  data: {
    id: string;
    username: string;
    roleAssignments: Array<{
      role: string;
      siteId: string | null;
      contractorId?: string | null;
    }>;
  };
}

const mockCurrentUser: MockUser = vi.hoisted(() => ({
  data: {
    id: 'user-contractor-1',
    username: 'contractor.demo',
    roleAssignments: [
      {
        role: 'CONTRACTOR_REPRESENTATIVE',
        siteId: 'site-alpha',
        contractorId: 'contractor-paint',
      },
    ],
  },
}));

vi.mock('../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/auth/auth-session')>()),
  useAuth: () => ({
    accessToken: 'synthetic-jwt-token',
  }),
  useCurrentUser: () => mockCurrentUser,
}));

const syntheticScopes = [
  {
    siteId: 'site-alpha',
    siteName: 'Skyline Tower A',
    siteCode: 'SKY-A',
    contractorId: 'contractor-paint',
    contractorName: 'Apex Painting Ltd',
  },
  {
    siteId: 'site-beta',
    siteName: 'Riverside Complex',
    siteCode: 'RIV-B',
    contractorId: 'contractor-paint',
    contractorName: 'Apex Painting Ltd',
  },
];

const syntheticDashboard = {
  scope: syntheticScopes[0]!,
  workerCount: 24,
  teamCount: 3,
  unassignedWorkerCount: 5,
};

const syntheticTeams = [
  {
    id: 'team-1',
    siteId: 'site-alpha',
    contractorId: 'contractor-paint',
    name: 'Interior Paint Team',
    description: 'Drywall & Interior finish',
    isActive: true,
    version: 2,
    memberCount: 12,
  },
  {
    id: 'team-2',
    siteId: 'site-alpha',
    contractorId: 'contractor-paint',
    name: 'Exterior Coating Team',
    description: 'Scaffolding & weather coating',
    isActive: true,
    version: 1,
    memberCount: 7,
  },
  {
    id: 'team-3',
    siteId: 'site-alpha',
    contractorId: 'contractor-paint',
    name: 'Old Prep Team',
    description: 'Decommissioned preparation squad',
    isActive: true,
    version: 4,
    memberCount: 0,
  },
];

const syntheticWorkers = [
  {
    workerId: 'worker-101',
    displayName: 'Nguyen Van A',
    membershipId: 'mem-101',
    teamId: 'team-1',
    teamName: 'Interior Paint Team',
  },
  {
    workerId: 'worker-102',
    displayName: 'Tran Van B',
    membershipId: null,
    teamId: null,
    teamName: null,
  },
];

let queryClient: QueryClient;

it('opens team leader management for the selected Site and Contractor', async () => {
  api.contractorTeamDetail.mockResolvedValue({ ...syntheticTeams[0], leaderWorkerId: null });
  renderView();
  const user = userEvent.setup();
  await user.click((await screen.findAllByRole('button', { name: 'Team leader' }))[0]!);
  await screen.findByLabelText('Select team leader');
  expect(api.contractorTeamDetail).toHaveBeenCalledWith(
    'synthetic-jwt-token',
    'site-alpha',
    'contractor-paint',
    'team-1',
  );
  expect(api.listContractorTeamWorkers).toHaveBeenCalledWith(
    'synthetic-jwt-token',
    'site-alpha',
    'contractor-paint',
    { offset: 0, limit: 100, teamId: 'team-1' },
  );
});

it('opens Assign Zone for the selected team and binds the dialog to the active Contractor scope', async () => {
  api.teamZoneSetup.mockResolvedValue({ availableZones: [], permissions: [] });
  renderView();
  const user = userEvent.setup();
  const buttons = await screen.findAllByRole('button', { name: 'Assign Zone' });
  await user.click(buttons[0]!);
  await screen.findByRole('dialog');
  expect(api.teamZoneSetup).toHaveBeenCalledWith(
    expect.any(String),
    'site-alpha',
    'contractor-paint',
    'team-1',
  );
  await screen.findByText(/Ask your Site Manager/);
});
it('shows the assigned Zone and Edit Zone instead of Assign Zone for that team', async () => {
  api.listContractorTeams.mockResolvedValue({
    items: [
      { ...syntheticTeams[0], zoneAssignments: [{ id: 'tp', name: 'Gạch', effective: true }] },
    ],
    total: 1,
  });
  renderView();
  expect(await screen.findByText('Gạch')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Edit Zone' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Assign Zone' })).toBeNull();
});

function renderView(props = {}) {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ContractorDashboardView apiUrl="https://api.example.test" {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCurrentUser.data.roleAssignments = [
    {
      role: 'CONTRACTOR_REPRESENTATIVE',
      siteId: 'site-alpha',
      contractorId: 'contractor-paint',
    },
  ];
  api.contractorDashboardScopes.mockResolvedValue({ items: [syntheticScopes[0]!] });
  api.contractorDashboard.mockResolvedValue(syntheticDashboard);
  api.listContractorTeams.mockResolvedValue({
    items: syntheticTeams,
    total: syntheticTeams.length,
    offset: 0,
    limit: 10,
  });
  api.listContractorTeamWorkers.mockResolvedValue({
    items: syntheticWorkers,
    total: syntheticWorkers.length,
    offset: 0,
    limit: 10,
  });
  api.createContractorTeam.mockResolvedValue({
    id: 'team-new',
    siteId: 'site-alpha',
    contractorId: 'contractor-paint',
    name: 'Specialist Spray Team',
    description: 'Spray painting',
    isActive: true,
    version: 1,
    memberCount: 0,
  });
  api.updateContractorTeam.mockResolvedValue({
    ...syntheticTeams[0],
    name: 'Interior Finish Master Team',
    version: 3,
  });
  api.archiveContractorTeam.mockResolvedValue({
    ...syntheticTeams[2],
    isActive: false,
    version: 5,
  });
  api.assignContractorTeam.mockResolvedValue({
    workerId: 'worker-102',
    displayName: 'Tran Van B',
    membershipId: 'mem-102-new',
    teamId: 'team-1',
    teamName: 'Interior Paint Team',
  });
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  vi.restoreAllMocks();
});

describe('ContractorDashboardView Integration & UI Rules', () => {
  it('keeps scope diagnostics private and allows retry', async () => {
    api.contractorDashboardScopes.mockRejectedValueOnce(new Error('PRIVATE_SCOPE_FAILURE'));
    renderView();
    await screen.findByText('Something went wrong. Please try again.');
    expect(document.body.textContent).not.toContain('PRIVATE_SCOPE_FAILURE');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('heading', { name: /Skyline Tower A/i });
  });
  it('shows scope names without Site codes and renders KPI metrics from backend', async () => {
    renderView();

    expect(screen.getByRole('status', { name: /loading contractor scopes/i })).not.toBeNull();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Skyline Tower A/i })).not.toBeNull();
      expect(document.body.textContent).not.toContain('SKY-A');
      expect(screen.getAllByText('Apex Painting Ltd')[0]).not.toBeNull();

      // Check KPI cards
      expect(screen.getByText('24')).not.toBeNull(); // Managed Workers
      expect(screen.getByText('3')).not.toBeNull(); // Active Teams
      expect(screen.getByText('5')).not.toBeNull(); // Unassigned Workers
      expect(
        screen.getByText(/Workers not in a team cannot participate in shift swaps/i),
      ).not.toBeNull();

      // Check teams table
      expect(screen.getByText('Interior Paint Team')).not.toBeNull();
      expect(screen.getByText('Exterior Coating Team')).not.toBeNull();
      expect(screen.getByText('Old Prep Team')).not.toBeNull();
    });
  });

  it('requires explicit scope selection when multiple scopes exist and triggers queries upon selection', async () => {
    api.contractorDashboardScopes.mockResolvedValueOnce({ items: syntheticScopes });
    renderView();

    await waitFor(() => {
      expect(screen.getByText(/Scope Selection Required/i)).not.toBeNull();
    });

    const select = screen.getByLabelText(/Active Site Scope/i);
    expect(select.textContent).not.toContain('SKY-A');
    expect(select.textContent).not.toContain('RIV-B');
    await userEvent.setup().click(select);
    await userEvent
      .setup()
      .click(screen.getByRole('option', { name: /Riverside Complex — Apex Painting Ltd/i }));

    await waitFor(() => {
      expect(api.contractorDashboard).toHaveBeenCalledWith(
        'synthetic-jwt-token',
        'site-beta',
        'contractor-paint',
      );
      expect(screen.getByRole('heading', { name: /Riverside Complex/i })).not.toBeNull();
    });
  });

  it('opens the styled searchable scope and team selectors while preserving scope and team actions', async () => {
    api.contractorDashboardScopes.mockResolvedValueOnce({ items: syntheticScopes });
    renderView();
    const user = userEvent.setup();
    const scope = await screen.findByLabelText(/Active Site Scope/i);
    expect(scope.tagName).toBe('BUTTON');
    await user.click(scope);
    await user.click(
      screen.getByRole('option', { name: /Riverside Complex — Apex Painting Ltd/i }),
    );
    await screen.findByRole('heading', { name: /Riverside Complex/i });

    await user.click(screen.getByRole('button', { name: /Worker Assignments/i }));
    const teamFilter = screen.getByLabelText(/Filter Workers by Team/i);
    expect(teamFilter.tagName).toBe('BUTTON');
    await user.click(teamFilter);
    await user.click(screen.getByRole('option', { name: 'Interior Paint Team' }));
    await waitFor(() =>
      expect(api.listContractorTeamWorkers).toHaveBeenCalledWith(
        'synthetic-jwt-token',
        'site-beta',
        'contractor-paint',
        expect.objectContaining({ teamId: 'team-1' }),
      ),
    );
  });

  it('handles empty scopes gracefully', async () => {
    api.contractorDashboardScopes.mockResolvedValueOnce({ items: [] });
    renderView();

    await waitFor(() => {
      expect(screen.getByText(/No Contractor Scopes Available/i)).not.toBeNull();
    });
  });

  it('handles 403 access denied on scopes discovery with clear error and retry', async () => {
    const error403 = Object.assign(new Error('Forbidden'), { status: 403 });
    api.contractorDashboardScopes.mockRejectedValueOnce(error403);

    renderView();

    await waitFor(() => {
      expect(screen.getByRole('alert')).not.toBeNull();
      expect(screen.getByText(/Access Denied/i)).not.toBeNull();
    });

    const retryBtn = screen.getByRole('button', { name: /retry/i });
    expect(retryBtn).not.toBeNull();
  });

  it('creates a new contractor team and sends requestId', async () => {
    const user = userEvent.setup();
    renderView();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /\+ Create Team/i })).not.toBeNull();
    });

    await user.click(screen.getByRole('button', { name: /\+ Create Team/i }));

    expect(screen.getByText(/Create New Contractor Team/i)).not.toBeNull();

    const nameInput = screen.getByLabelText(/Team Name/i);
    const descInput = screen.getByLabelText(/^Description$/i);
    expect(descInput).toHaveProperty('required', false);

    await user.type(nameInput, 'Specialist Spray Team');
    await user.type(descInput, 'Spray painting');

    const submitBtn = screen.getByRole('button', { name: /^Create Team$/i });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(api.createContractorTeam).toHaveBeenCalledWith(
        'synthetic-jwt-token',
        'site-alpha',
        'contractor-paint',
        expect.objectContaining({
          name: 'Specialist Spray Team',
          description: 'Spray painting',
          requestId: expect.any(String),
        }),
      );
    });
  });

  it('disables archiving for teams with active members and allows archiving for empty teams', async () => {
    const user = userEvent.setup();
    renderView();

    await waitFor(() => {
      expect(screen.getByText('Interior Paint Team')).not.toBeNull();
    });

    // Team 1 (memberCount = 12) has disabled archive
    const archiveButtons = screen.getAllByRole('button', { name: /Archive/i });
    expect((archiveButtons[0] as HTMLButtonElement).disabled).toBe(true);

    // Team 3 (memberCount = 0) has enabled archive
    expect((archiveButtons[2] as HTMLButtonElement).disabled).toBe(false);

    await user.click(archiveButtons[2]!);

    expect(screen.getByText(/Archive Contractor Team/i)).not.toBeNull();

    const confirmBtn = screen.getByRole('button', { name: /Confirm Archive/i });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(api.archiveContractorTeam).toHaveBeenCalledWith(
        'synthetic-jwt-token',
        'site-alpha',
        'contractor-paint',
        'team-3',
        {
          expectedVersion: 4,
          reason: 'Archived by contractor representative',
        },
      );
    });
  });

  it('assigns an unassigned worker without asking for or sending a reason', async () => {
    const user = userEvent.setup();
    renderView();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Worker Assignments/i })).not.toBeNull();
    });

    await user.click(screen.getByRole('button', { name: /Worker Assignments/i }));

    await waitFor(() => {
      expect(screen.getByText('Tran Van B')).not.toBeNull();
      expect(screen.getAllByText(/Unassigned/i).length).toBeGreaterThan(0);
    });

    // Click Assign Team for unassigned worker
    const assignBtn = screen.getByRole('button', { name: /Assign Team/i });
    await user.click(assignBtn);

    expect(screen.getByText(/Assign Worker to Team/i)).not.toBeNull();

    const targetSelect = screen.getByLabelText(/Target Team/i);
    await user.click(targetSelect);
    await user.click(screen.getByRole('option', { name: /Interior Paint Team.*12/ }));

    expect(screen.queryByLabelText(/^Reason/i)).toBeNull();

    const confirmBtn = screen.getByRole('button', { name: /Confirm Assignment/i });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(api.assignContractorTeam).toHaveBeenCalledWith(
        'synthetic-jwt-token',
        'site-alpha',
        'contractor-paint',
        'worker-102',
        expect.objectContaining({
          expectedMembershipId: null,
          teamId: 'team-1',
          requestId: expect.any(String),
        }),
      );
    });
    expect(api.assignContractorTeam.mock.calls[0]?.[4]).not.toHaveProperty('reason');
  });

  it('no longer requires a reason when transferring or removing an existing membership', async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', { name: /Worker Assignments/i }));
    await user.click(await screen.findByRole('button', { name: /Transfer \/ Remove/i }));

    const confirm = screen.getByRole('button', { name: /Confirm Assignment/i });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByLabelText(/^Reason/i)).toBeNull();

    await user.click(screen.getByLabelText(/Target Team/i));
    await user.click(screen.getByRole('option', { name: /Exterior Coating Team.*7/ }));
    await user.click(confirm);

    await waitFor(() => {
      expect(api.assignContractorTeam).toHaveBeenCalledWith(
        'synthetic-jwt-token',
        'site-alpha',
        'contractor-paint',
        'worker-101',
        expect.objectContaining({
          expectedMembershipId: 'mem-101',
          teamId: 'team-2',
          reason: 'Updated by contractor representative',
          requestId: expect.any(String),
        }),
      );
    });
  });

  it('DashboardView renders ContractorDashboardView for CONTRACTOR_REPRESENTATIVE role', async () => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const onNavigate = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <DashboardView onNavigate={onNavigate} apiUrl="https://api.example.test" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Contractor Dashboard/i)).not.toBeNull();
      expect(screen.getByRole('heading', { name: /Skyline Tower A/i })).not.toBeNull();
    });
  });

  it('DashboardView selects administrative overview for ADMIN role', async () => {
    mockCurrentUser.data.roleAssignments = [{ role: 'ADMIN', siteId: null }];

    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const onNavigate = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <DashboardView onNavigate={onNavigate} apiUrl="https://api.example.test" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Administration overview')).not.toBeNull();
    });
  });
});
