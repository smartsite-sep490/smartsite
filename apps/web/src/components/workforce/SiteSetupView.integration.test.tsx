// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Toaster } from '../ui/Toaster';
import { SmartSiteManagementClient, type AccountResponse } from '@smartsite/api-client';
import { SiteSetupView } from './components/SiteSetupView';
import { gateFixture, mockGateCatalog } from '../access/test-gate-catalog';

const session = vi.hoisted(() => ({
  user: {
    id: 'admin',
    roleAssignments: [{ role: 'ADMIN', siteId: null }],
  } as Pick<AccountResponse, 'id' | 'roleAssignments'>,
}));

vi.mock('../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/auth/auth-session')>()),
  useAuth: () => ({ accessToken: `${session.user.id}-token` }),
  useCurrentUser: () => ({ data: session.user }),
}));

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  session.user = { id: 'admin', roleAssignments: [{ role: 'ADMIN', siteId: null }] };
  mockGateCatalog();
  vi.spyOn(SmartSiteManagementClient.prototype, 'listGlobalContractors').mockResolvedValue({
    items: [],
    total: 0,
  });
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
  cleanup();
  vi.restoreAllMocks();
});

function manager(id: string, isActive = true, mustChangePassword = false): AccountResponse {
  return {
    id,
    username: id,
    displayName: id,
    isActive,
    mustChangePassword,
    roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-a' }],
  };
}

function setup(
  sites = [{ id: 'site-a', code: 'A', name: 'Alpha', createdAt: new Date().toISOString() }],
) {
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSites').mockResolvedValue({
    items: sites,
    total: sites.length,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listContractors').mockResolvedValue({
    items: [],
    total: 0,
  });
  vi.spyOn(
    SmartSiteManagementClient.prototype,
    'listContractorRepresentativeAssignments',
  ).mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSiteRepresentatives').mockResolvedValue({
    items: [],
    total: 0,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listZones').mockResolvedValue({
    items: [],
    total: 0,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listCameras').mockResolvedValue({
    items: [],
    total: 0,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'accessSetup').mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    participations: [],
    zones: [],
    workers: [],
    assignments: [],
    contractorPermissions: [],
    workerPermissions: [],
  });
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={cache}>
      <Toaster />
      <SiteSetupView apiUrl="https://api.example.test" />
    </QueryClientProvider>,
  );
  return { cache, user: userEvent.setup() };
}

it('opens the requested site rather than the first result and reports an unknown site', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers').mockResolvedValue({
    items: [],
    total: 0,
  });
  window.history.replaceState({}, '', '/site-setup?siteId=site-b');
  const { cache } = setup([
    { id: 'site-a', code: 'A', name: 'Alpha', createdAt: '' },
    { id: 'site-b', code: 'B', name: 'Beta', createdAt: '' },
  ]);
  expect(await screen.findByRole('heading', { name: 'Beta', level: 2 })).toBeTruthy();
  cleanup();
  cache.clear();
  window.history.replaceState({}, '', '/site-setup?siteId=missing');
  const second = setup();
  expect((await screen.findByRole('alert')).textContent).toContain(
    'The requested site is unavailable',
  );
  second.cache.clear();
});

it('keeps the Admin site page free of gate and contractor queries and supports renaming', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers').mockResolvedValue({
    items: [],
    total: 0,
  });
  const rename = vi.spyOn(SmartSiteManagementClient.prototype, 'renameSite').mockResolvedValue({
    id: 'site-a',
    code: 'A',
    name: 'New Alpha',
    createdAt: '',
  });
  const { user, cache } = setup();
  await user.click(await screen.findByRole('button', { name: 'Rename site' }));
  expect(screen.queryByRole('heading', { name: 'Site gates' })).toBeNull();
  expect(SmartSiteManagementClient.prototype.listGlobalContractors).not.toHaveBeenCalled();
  expect(SmartSiteManagementClient.prototype.listAllSiteGates).not.toHaveBeenCalled();
  const field = screen.getByLabelText('Site name');
  await user.clear(field);
  await user.type(field, 'New Alpha');
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(rename).toHaveBeenCalledWith('admin-token', 'site-a', 'New Alpha'));
  expect(
    (await screen.findByText('Site renamed successfully.'))
      .closest('.app-toast')
      ?.getAttribute('data-type'),
  ).toBe('success');
  cache.clear();
});

it('shows a specific success toast after creating a site', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers').mockResolvedValue({
    items: [],
    total: 0,
  });
  const create = vi.spyOn(SmartSiteManagementClient.prototype, 'createSite').mockResolvedValue({
    id: 'site-new',
    code: 'NEW',
    name: 'New Site',
    createdAt: '',
  });
  const { user, cache } = setup();
  await user.click(await screen.findByRole('button', { name: 'New Site' }));
  await user.type(screen.getByLabelText(/Site Name/), 'New Site');
  await user.click(screen.getByRole('button', { name: 'Create Site' }));
  expect(
    (await screen.findByText('Site created successfully.'))
      .closest('.app-toast')
      ?.getAttribute('data-type'),
  ).toBe('success');
  expect(create).toHaveBeenCalled();
  cache.clear();
});

it('lets the assigned manager create a gate from the actual Site setup page', async () => {
  session.user = manager('manager');
  const gate = { ...gateFixture('site-a')[0]!, code: 'MAIN', name: 'Main entrance' };
  const catalog = vi
    .spyOn(SmartSiteManagementClient.prototype, 'listAllSiteGates')
    .mockResolvedValue({ items: [], total: 0 });
  const create = vi
    .spyOn(SmartSiteManagementClient.prototype, 'createSiteGate')
    .mockImplementation(async () => {
      catalog.mockResolvedValue({ items: [gate], total: 1 });
      return gate;
    });
  const { user, cache } = setup();
  await screen.findByRole('heading', { name: 'Site gates' });
  expect(screen.queryByLabelText('Gate code')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Create gate' }));
  await user.type(screen.getByLabelText('Gate name'), 'Main entrance');
  await user.click(screen.getByRole('button', { name: 'Create gate' }));
  await screen.findByText('Main entrance');
  expect(create).toHaveBeenCalledWith('manager-token', 'site-a', {
    name: 'Main entrance',
  });
  expect(screen.queryByRole('button', { name: 'Create camera' })).toBeNull();
  cache.clear();
});

it('does not load operational gates for a pure Admin', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers').mockResolvedValue({
    items: [],
    total: 0,
  });
  const { cache } = setup();
  await screen.findByRole('heading', { name: 'Alpha', level: 2 });
  expect(screen.queryByText(gateFixture('site-a')[0]!.name)).toBeNull();
  expect(SmartSiteManagementClient.prototype.listAllSiteGates).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Create gate' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull();
  cache.clear();
});

it('reloads the gate catalog and clears the draft when the selected site changes', async () => {
  session.user = {
    ...manager('manager'),
    roleAssignments: [
      { role: 'SITE_MANAGER', siteId: 'site-a' },
      { role: 'SITE_MANAGER', siteId: 'site-b' },
    ],
  };
  const catalog = vi.spyOn(SmartSiteManagementClient.prototype, 'listAllSiteGates');
  const { user, cache } = setup([
    { id: 'site-a', code: 'A', name: 'Alpha', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'site-b', code: 'B', name: 'Beta', createdAt: '2026-01-01T00:00:00Z' },
  ]);
  await user.click(await screen.findByRole('button', { name: 'Create gate' }));
  await user.type(screen.getByLabelText('Gate name'), 'UNSAVED');
  await user.click(screen.getByRole('button', { name: /Beta/ }));
  await waitFor(() =>
    expect(catalog).toHaveBeenLastCalledWith('manager-token', 'site-b', undefined),
  );
  expect(screen.queryByLabelText('Gate name')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Create gate' }));
  expect((screen.getByLabelText('Gate name') as HTMLInputElement).value).toBe('');
  cache.clear();
});

it('does not expose gate setup to a Worker', async () => {
  session.user = { id: 'worker', roleAssignments: [{ role: 'WORKER', siteId: 'site-a' }] };
  const catalog = vi.spyOn(SmartSiteManagementClient.prototype, 'listAllSiteGates');
  const { cache } = setup();
  expect(screen.queryByRole('button', { name: 'Create gate' })).toBeNull();
  expect(catalog).not.toHaveBeenCalled();
  cache.clear();
});

it('confirms and revokes the selected Site Manager, then allows a new assignment', async () => {
  const users = vi
    .spyOn(SmartSiteManagementClient.prototype, 'listUsers')
    .mockResolvedValue({ items: [manager('old-manager')], total: 1 });
  const revoke = vi
    .spyOn(SmartSiteManagementClient.prototype, 'revokeSiteManager')
    .mockImplementation(async () => {
      users.mockResolvedValue({ items: [], total: 0 });
    });
  const { user, cache } = setup();
  await screen.findByText('old-manager (Ready to approve)');
  await user.click(screen.getByRole('button', { name: 'Manage Site Managers' }));
  await user.click(screen.getByRole('button', { name: 'Revoke Site Manager' }));
  expect(revoke).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('admin-token', 'old-manager', 'site-a'));
  expect(
    (await screen.findByText('Site Manager access has been revoked.'))
      .closest('.app-toast')
      ?.getAttribute('data-type'),
  ).toBe('success');
  await screen.findByText('Not assigned yet');
  cache.clear();
});

it('renders a manager returned after the first account page', async () => {
  const records: AccountResponse[] = [
    ...Array.from({ length: 100 }, (_, index) => ({
      ...manager(`worker-${index}`),
      roleAssignments: [{ role: 'WORKER' as const, siteId: 'site-a' }],
    })),
    manager('later-manager'),
  ];
  const users = vi
    .spyOn(SmartSiteManagementClient.prototype, 'listUsers')
    .mockImplementation(async (_token, options) => ({
      items: records.slice(options!.offset!, options!.offset! + options!.limit!),
      total: records.length,
    }));
  const { cache } = setup();
  await screen.findByText('later-manager (Ready to approve)');
  expect(screen.queryByRole('button', { name: 'Add Contractor' })).toBeNull();
  expect(users).toHaveBeenCalledWith('admin-token', { offset: 100, limit: 100 });
  cache.clear();
});

it.each([
  [false, false, 'Disabled'],
  [true, true, 'Password change required'],
] as const)(
  'keeps manager setup available when an assigned account is unavailable (%s, %s)',
  async (active, temporary, status) => {
    vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers').mockResolvedValue({
      items: [manager('unavailable-manager', active, temporary)],
      total: 1,
    });
    const { cache, user } = setup();
    await screen.findByText(`unavailable-manager (${status})`);
    await user.click(screen.getByRole('button', { name: 'Manage Site Managers' }));
    expect(
      screen.getByRole('button', { name: '+ Create New Site Manager' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.queryByText('unavailable-manager (Ready to approve)')).toBeNull();
    cache.clear();
  },
);

it('reports unavailable account data instead of claiming no manager is assigned', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers').mockRejectedValue(
    new Error('offline'),
  );
  const { cache } = setup();
  await screen.findByText('Account data unavailable');
  expect(screen.getByRole('alert').textContent).toContain(
    'Could not load complete site setup data',
  );
  expect(screen.getByRole('button', { name: 'Assign Site Manager' }).hasAttribute('disabled')).toBe(
    true,
  );
  cache.clear();
});

it('creates a manager scoped to the selected site and confirms the account is ready to sign in', async () => {
  const users = vi
    .spyOn(SmartSiteManagementClient.prototype, 'listUsers')
    .mockResolvedValue({ items: [], total: 0 });
  const create = vi
    .spyOn(SmartSiteManagementClient.prototype, 'createUser')
    .mockImplementation(async () => {
      const account = manager('new-manager');
      users.mockResolvedValue({ items: [account], total: 1 });
      return account;
    });
  const { user, cache } = setup();
  await screen.findByText('Not assigned yet');
  await user.click(screen.getByRole('button', { name: 'Assign Site Manager' }));
  await user.click(screen.getByRole('button', { name: '+ Create New Site Manager' }));
  await user.type(screen.getByLabelText(/Username/), 'new-manager');
  await user.type(screen.getByLabelText(/Display Name/), 'New Manager');
  await user.type(screen.getByLabelText(/Temporary Password/), 'TempDemo2026!');
  await user.click(screen.getByRole('button', { name: 'Create Site Manager' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith('admin-token', {
      username: 'new-manager',
      displayName: 'New Manager',
      temporaryPassword: 'TempDemo2026!',
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-a' }],
    }),
  );
  await screen.findByText('new-manager (Ready to approve)');
  expect(screen.getByText(/The account is ready to sign in/)).not.toBeNull();
  cache.clear();
});
