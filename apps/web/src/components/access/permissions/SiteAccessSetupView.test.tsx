// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient } from '@smartsite/api-client';
import type { AccessSetupResponse } from '@smartsite/contracts';
import i18n from '../../../i18n';
import { SiteAccessSetupView } from './SiteAccessSetupView';

const client = new SmartSiteManagementClient('https://example.test');
vi.mock('../../../features/auth/auth-session', () => ({ useManagementClient: () => client }));
const windowBounds = { validFrom: '2040-01-01T00:00:00Z', validUntil: '2040-01-03T00:00:00Z' };
const data: AccessSetupResponse = {
  canReviewAssignments: false,
  canGrantWorkerZones: true,
  canGrantContractorZones: false,
  zones: [{ id: 'zone-a', name: 'Assembly' }],
  workers: [{ id: 'worker-a', name: 'Lan', contractorId: 'builder', faceRegistered: true }],
  participations: [
    {
      id: 'participation',
      name: 'Build',
      contractorId: 'builder',
      ...windowBounds,
      validUntil: '2040-01-01T10:00:49Z',
    },
  ],
  assignments: [
    {
      id: 'assignment',
      workerId: 'worker-a',
      workerName: 'Lan',
      status: 'APPROVED',
      siteContractorId: 'participation',
      ...windowBounds,
      version: 1,
      reviewNote: null,
    },
  ],
  contractorPermissions: [
    {
      id: 'grant',
      siteContractorId: 'participation',
      zoneId: 'zone-a',
      revokedAt: null,
      ...windowBounds,
      validFrom: '2040-01-01T08:00:30Z',
    },
  ],
  workerPermissions: [],
};
beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.spyOn(client, 'accessSetup').mockResolvedValue(data);
  vi.spyOn(client, 'grantWorkerZone').mockResolvedValue({ id: 'permission' });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={queryClient}>
      <SiteAccessSetupView
        apiUrl="https://example.test"
        sessionScope="session"
        siteId="site"
        token="token"
        siteRoles={['SITE_MANAGER']}
        initialWorkerId="worker-a"
        initialZoneId="zone-a"
      />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const selectAssignment = () =>
  screen.findByRole('combobox', { name: 'Approved Worker assignment' });
const grantButton = () =>
  screen.getByRole('button', { name: 'Grant Worker Zone' }) as HTMLButtonElement;

it('discards a stale worker grant when the selected zone changes', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    zones: [...data.zones, { id: 'zone-b', name: 'Workshop' }],
  });
  const user = mount();
  await user.selectOptions(await selectAssignment(), 'assignment');
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Contractor Zone permission' }),
    'grant',
  );
  await user.click(screen.getByRole('button', { name: 'Use allowed time range' }));
  expect(grantButton().disabled).toBe(false);
  const zone = screen.getByRole('combobox', { name: 'Zone' });
  for (const next of ['zone-b', 'zone-a']) {
    await user.selectOptions(zone, next);
    await user.keyboard('{Enter}');
    expect((screen.getByRole('combobox', { name: 'Worker' }) as HTMLSelectElement).value).toBe('');
    expect(grantButton().disabled).toBe(true);
    expect(client.grantWorkerZone).not.toHaveBeenCalled();
  }
});

it('distinguishes enrolled workers with the same name and contractor before granting', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    workers: [data.workers[0]!, { ...data.workers[0]!, id: 'worker-b' }],
  });
  const user = mount();
  const picker = await screen.findByRole('combobox', { name: 'Worker' });
  expect(await screen.findByRole('option', { name: 'Lan · Build · worker-a' })).toBeTruthy();
  await user.selectOptions(picker, 'worker-b');
  expect((picker as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
    'Lan · Build · worker-b',
  );
  expect(grantButton().disabled).toBe(true);
  expect(client.grantWorkerZone).not.toHaveBeenCalled();
});

it('bounds worker grants by all three intervals and offers an explicit minute-safe time range', async () => {
  const user = mount();
  await user.selectOptions(await selectAssignment(), 'assignment');
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Contractor Zone permission' }),
    'grant',
  );
  expect(grantButton().disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Use allowed time range' }));
  expect(grantButton().disabled).toBe(false);
  expect(client.grantWorkerZone).not.toHaveBeenCalled();
  await user.click(grantButton());
  await waitFor(() =>
    expect(client.grantWorkerZone).toHaveBeenCalledWith(
      'token',
      'site',
      expect.objectContaining({
        workerAssignmentId: 'assignment',
        contractorZonePermissionId: 'grant',
        validFrom: '2040-01-01T08:01:00.000Z',
        validUntil: '2040-01-01T10:00:00.000Z',
      }),
    ),
  );
});

it('guides managers to the same Site for an expired term without offering a stale grant', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    participations: [
      {
        ...data.participations[0]!,
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
    ],
  });
  mount();
  const link = await screen.findByRole('link', { name: 'Open Site setup' });
  expect(link.getAttribute('href')).toBe('/site-setup?siteId=site');
  expect(screen.getByText(/Build.*has expired/)).toBeTruthy();
  expect(screen.queryByRole('option', { name: 'Build' })).toBeNull();
});

it('guides managers to the matching contractor without granting or showing representative controls', async () => {
  const grant = vi.spyOn(client, 'grantContractorZone');
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    canGrantWorkerZones: false,
    canGrantContractorZones: true,
    contractorPermissions: [],
    participations: [
      {
        ...data.participations[0]!,
        id: 'prior-term',
        name: 'Expired Build',
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
      ...data.participations,
    ],
    workers: [
      ...data.workers,
      { id: 'other', name: 'An', contractorId: null, faceRegistered: true },
    ],
  });
  const user = mount();
  const choose = await screen.findByRole('button', { name: 'Select contractor · Build' });
  expect(screen.queryByRole('button', { name: 'Grant Worker Zone' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Approved Worker assignment' })).toBeNull();
  const contractor = screen.getByRole('combobox', {
    name: /Contractor at this Site/i,
  }) as HTMLSelectElement;
  expect(contractor.value).toBe('');
  expect(screen.queryByRole('option', { name: 'Expired Build' })).toBeNull();
  await user.click(choose);
  expect(contractor.value).toBe('participation');
  const issue = screen.getByRole('button', { name: /Grant Contractor Zone/i }) as HTMLButtonElement;
  expect(issue.disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Use contractor participation dates' }));
  expect(issue.disabled).toBe(false);
  expect(grant).not.toHaveBeenCalled();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Worker' }), 'other');
  expect(issue.disabled).toBe(true);
  expect(contractor.value).toBe('');
  expect(screen.queryByRole('button', { name: 'Select contractor · Build' })).toBeNull();
  expect(contractor.options.length).toBe(1);
  await user.click(screen.getByRole('button', { name: 'Clear worker selection' }));
  expect(contractor.options.length).toBe(2);
  expect(contractor.value).toBe('');
  expect(grant).not.toHaveBeenCalled();
});

it('excludes assignments for a previous contractor after reassignment', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    workers: [{ ...data.workers[0]!, contractorId: 'other' }],
  });
  mount();
  const assignments = (await selectAssignment()) as HTMLSelectElement;
  expect(assignments.options.length).toBe(1);
  expect(grantButton().disabled).toBe(true);
});

it('blocks a grant when a required time bound is invalid', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    participations: [{ ...data.participations[0]!, validUntil: 'invalid' }],
  });
  const user = mount();
  await user.selectOptions(await selectAssignment(), 'assignment');
  const options = screen.getByRole('combobox', {
    name: 'Contractor Zone permission',
  }) as HTMLSelectElement;
  expect(Array.from(options.options, (item) => item.value)).toEqual(['']);
  expect(grantButton().disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Use allowed time range' })).toBeNull();
});

it('keeps grantable contractors available and offers recovery when a deep-linked worker is filtered out by Face enrollment', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    workers: [{ ...data.workers[0]!, faceRegistered: false }],
  });
  const user = mount();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('active Face enrollment');
  const contractor = screen.getByRole('combobox', {
    name: /Contractor at this Site/i,
  }) as HTMLSelectElement;
  expect(within(contractor).getByRole('option', { name: 'Build' })).toBeTruthy();

  await user.click(within(alert).getByRole('button', { name: 'Show all workers' }));
  expect((screen.getByRole('combobox', { name: 'Worker' }) as HTMLSelectElement).value).toBe(
    'worker-a',
  );
  expect(screen.queryByRole('alert')).toBeNull();
});

it('announces a privacy-safe reset notice when switching zones clears the selected worker', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    zones: [...data.zones, { id: 'zone-b', name: 'Workshop' }],
  });
  const user = mount();
  await screen.findByRole('combobox', { name: 'Zone' });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'zone-b');

  const notice = screen.getByTestId('zone-change-reset-notice');
  expect(notice.getAttribute('role')).toBe('status');
  expect(notice.textContent).toContain('Workshop');
  expect(notice.textContent).not.toContain('Lan');
  expect((screen.getByRole('combobox', { name: 'Worker' }) as HTMLSelectElement).value).toBe('');
  expect(client.grantWorkerZone).not.toHaveBeenCalled();
});

it('shows a scoped discovery list of Face-registered workers for the active zone and labels card scope in EN and VI', async () => {
  const from = new Date(Date.now() - 3600_000).toISOString();
  const until = new Date(Date.now() + 24 * 3600_000).toISOString();
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    zones: [
      { id: 'zone-a', name: 'Assembly' },
      { id: 'zone-b', name: 'Workshop' },
    ],
    participations: [
      {
        id: 'participation',
        name: 'Build',
        contractorId: 'builder',
        validFrom: from,
        validUntil: until,
      },
    ],
    workers: [
      { id: 'worker-a', name: 'Lan', contractorId: 'builder', faceRegistered: true },
      { id: 'worker-b', name: 'Minh', contractorId: 'builder', faceRegistered: true },
      { id: 'worker-c', name: 'NoFace', contractorId: 'builder', faceRegistered: false },
    ],
    assignments: [
      {
        id: 'assignment',
        workerId: 'worker-a',
        workerName: 'Lan',
        status: 'APPROVED',
        siteContractorId: 'participation',
        validFrom: from,
        validUntil: until,
        version: 1,
        reviewNote: null,
      },
      {
        id: 'assignment-b',
        workerId: 'worker-b',
        workerName: 'Minh',
        status: 'APPROVED',
        siteContractorId: 'participation',
        validFrom: from,
        validUntil: until,
        version: 1,
        reviewNote: null,
      },
    ],
    contractorPermissions: [
      {
        id: 'grant',
        siteContractorId: 'participation',
        zoneId: 'zone-a',
        revokedAt: null,
        validFrom: from,
        validUntil: until,
      },
    ],
    workerPermissions: [
      {
        id: 'wp-1',
        workerAssignmentId: 'assignment',
        contractorZonePermissionId: 'grant',
        validFrom: from,
        validUntil: until,
        revokedAt: null,
      },
    ],
  });

  const user = mount();
  const discovery = await screen.findByTestId('registered-workers-zone-discovery');
  expect(discovery.textContent).toContain('Face-registered workers for Assembly');
  expect(discovery.textContent).toContain('2 face-registered');
  expect(discovery.textContent).toContain('1 configured');
  expect(discovery.textContent).toContain('1 need setup');
  expect(within(discovery).queryByText('NoFace')).toBeNull();

  const card = screen.getByTestId('worker-face-zone-status-card');
  expect(card.textContent).toContain('Selected zone: Assembly');

  const minhButton = within(discovery).getByRole('button', { name: /Minh/ });
  expect(minhButton.textContent).toContain('Ready to grant');
  await user.click(minhButton);
  expect((screen.getByRole('combobox', { name: 'Worker' }) as HTMLSelectElement).value).toBe(
    'worker-b',
  );
  expect(client.grantWorkerZone).not.toHaveBeenCalled();

  await i18n.changeLanguage('vi');
  expect(screen.getByTestId('registered-workers-zone-discovery').textContent).toContain(
    'Công nhân đã đăng ký khuôn mặt cho khu vực Assembly',
  );
  expect(screen.getByTestId('worker-face-zone-status-card').textContent).toContain(
    'Khu vực đang chọn: Assembly',
  );
});

it('fails closed on the status card when the requested zone is missing and disambiguates duplicate worker names in assignment rows', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    zones: [{ id: 'zone-other', name: 'Other Zone' }],
    workers: [data.workers[0]!, { ...data.workers[0]!, id: 'worker-b' }],
  });
  mount();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('requested Zone is unavailable');
  expect(screen.queryByTestId('worker-face-zone-status-card')).toBeNull();
  expect(screen.queryByTestId('registered-workers-zone-discovery')).toBeNull();
  expect(screen.getByText(/Lan · Build · worker-a · Approved/)).toBeTruthy();
});

it('guides first-time representatives with a 1-click assignment/permission selection without auto-granting and prevents duplicate rapid submits', async () => {
  const deferred: { resolve: ((value: { id: string }) => void) | null } = { resolve: null };
  vi.mocked(client.grantWorkerZone).mockImplementation(
    () =>
      new Promise<{ id: string }>((resolve) => {
        deferred.resolve = resolve;
      }),
  );
  const user = mount();

  const hint = await screen.findByTestId('worker-approved-assignment-hint');
  expect(hint.textContent).toContain('no new assignment request is needed');
  expect(client.grantWorkerZone).not.toHaveBeenCalled();

  await i18n.changeLanguage('vi');
  expect(screen.getByTestId('worker-approved-assignment-hint').textContent).toContain(
    'không cần gửi thêm đề nghị phân công',
  );
  await i18n.changeLanguage('en');

  await user.click(
    within(hint).getByRole('button', {
      name: 'Select approved assignment & contractor permission',
    }),
  );
  expect(((await selectAssignment()) as HTMLSelectElement).value).toBe('assignment');
  expect(
    (screen.getByRole('combobox', { name: 'Contractor Zone permission' }) as HTMLSelectElement)
      .value,
  ).toBe('grant');
  expect(client.grantWorkerZone).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Use allowed time range' }));
  const btn = grantButton();
  expect(btn.disabled).toBe(false);

  // Synchronous double-click before React flushes pending state must only send one grant request
  btn.click();
  btn.click();
  await waitFor(() => expect(client.grantWorkerZone).toHaveBeenCalledTimes(1));
  deferred.resolve?.({ id: 'permission' });
});

it('blocks duplicate Site assignment requests while one is already pending review (EN/VI)', async () => {
  const createAssignment = vi
    .spyOn(client, 'createWorkerSiteZoneAssignment')
    .mockResolvedValue({} as never);
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    assignments: [{ ...data.assignments[0]!, status: 'PENDING' }],
  });
  mount();

  const pendingHint = await screen.findByTestId('worker-pending-assignment-hint');
  expect(pendingHint.textContent).toContain('already awaiting review');
  const requestBtn = screen.getByRole('button', {
    name: /Request Site assignment/i,
  }) as HTMLButtonElement;
  expect(requestBtn.disabled).toBe(true);
  requestBtn.click();
  expect(createAssignment).not.toHaveBeenCalled();

  await i18n.changeLanguage('vi');
  expect(screen.getByTestId('worker-pending-assignment-hint').textContent).toContain(
    'đang chờ xem xét',
  );
});

it('does not suggest an expired APPROVED assignment or hide a fresh assignment request, and blocks expired grant windows', async () => {
  const createAssignment = vi
    .spyOn(client, 'createWorkerSiteZoneAssignment')
    .mockResolvedValue({} as never);
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    assignments: [
      {
        ...data.assignments[0]!,
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
    ],
    contractorPermissions: [
      {
        ...data.contractorPermissions[0]!,
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
    ],
    participations: [
      {
        ...data.participations[0]!,
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2040-01-03T00:00:00Z',
      },
    ],
  });
  const user = mount();
  await selectAssignment();

  expect(screen.queryByTestId('worker-approved-assignment-hint')).toBeNull();
  const requestBtn = screen.getByRole('button', {
    name: /Request Site assignment/i,
  }) as HTMLButtonElement;
  expect(requestBtn.disabled).toBe(false);

  // Even if manually selected, an expired intersection must not offer Use allowed time range or enable Grant Worker Zone
  await user.selectOptions(await selectAssignment(), 'assignment');
  const options = screen.getByRole('combobox', {
    name: 'Contractor Zone permission',
  }) as HTMLSelectElement;
  expect(Array.from(options.options, (item) => item.value)).toEqual(['']);
  expect(screen.queryByRole('button', { name: 'Use allowed time range' })).toBeNull();
  expect(grantButton().disabled).toBe(true);

  await user.click(requestBtn);
  await waitFor(() => expect(createAssignment).toHaveBeenCalledTimes(1));
});

it('does not suggest an expired contractor permission for one-click selection alongside a valid APPROVED assignment', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    contractorPermissions: [
      {
        ...data.contractorPermissions[0]!,
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
    ],
  });
  const user = mount();

  const hint = await screen.findByTestId('worker-approved-assignment-hint');
  expect(
    within(hint).queryByRole('button', {
      name: 'Select approved assignment & contractor permission',
    }),
  ).toBeNull();
  await user.click(within(hint).getByRole('button', { name: 'Select approved assignment' }));
  expect(((await selectAssignment()) as HTMLSelectElement).value).toBe('assignment');
  expect(
    (screen.getByRole('combobox', { name: 'Contractor Zone permission' }) as HTMLSelectElement)
      .value,
  ).toBe('');
  expect(grantButton().disabled).toBe(true);
});

it('only lists contractor grants that intersect the selected worker assignment', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    contractorPermissions: [
      ...data.contractorPermissions,
      {
        ...data.contractorPermissions[0]!,
        id: 'after-term',
        validFrom: data.participations[0]!.validUntil!,
      },
      {
        ...data.contractorPermissions[0]!,
        id: 'later',
        validFrom: windowBounds.validUntil,
        validUntil: '2040-01-04T00:00:00Z',
      },
      { ...data.contractorPermissions[0]!, id: 'short', validUntil: '2040-01-01T09:00:00Z' },
    ],
  });
  const user = mount();
  await user.selectOptions(await selectAssignment(), 'assignment');
  const select = screen.getByRole('combobox', {
    name: 'Contractor Zone permission',
  }) as HTMLSelectElement;
  expect(Array.from(select.options, (item) => item.value)).toEqual(['', 'grant', 'short']);
  expect(select.options[1]!.text).not.toEqual(select.options[2]!.text);
});

it('clears worker grant inputs when switching contractor terms', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    canGrantContractorZones: true,
    participations: [...data.participations, { ...data.participations[0]!, id: 'next-term' }],
  });
  const user = mount();
  const term = await screen.findByRole('combobox', { name: /Contractor at this Site/i });
  await user.selectOptions(term, 'participation');
  await user.selectOptions(await selectAssignment(), 'assignment');
  const permission = screen.getByRole('combobox', { name: 'Contractor Zone permission' });
  await user.selectOptions(permission, 'grant');
  await user.click(screen.getByRole('button', { name: 'Use allowed time range' }));
  expect(grantButton().disabled).toBe(false);
  await user.selectOptions(term, 'next-term');
  expect(((await selectAssignment()) as HTMLSelectElement).value).toBe('');
  expect((permission as HTMLSelectElement).value).toBe('');
  expect(grantButton().disabled).toBe(true);
  expect(client.grantWorkerZone).not.toHaveBeenCalled();
});

it('stacks registered worker rows on narrow mobile viewports so names are not crushed beside status pills', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    ...data,
    canGrantContractorZones: true,
    workers: [
      { id: 'worker-1', name: 'Tran Minh', contractorId: 'contractor', faceRegistered: true },
      { id: 'worker-2', name: 'Le Hoang', contractorId: 'contractor', faceRegistered: true },
    ],
  });
  mount();
  const discovery = await screen.findByTestId('registered-workers-zone-discovery');
  const tranButton = within(discovery).getByRole('button', { name: /Tran Minh/i });
  const nameSpan = within(tranButton).getByText('Tran Minh');
  expect(tranButton.className).toContain('flex-col');
  expect(tranButton.className).toContain('sm:flex-row');
  expect(nameSpan.className).toContain('w-full');
  expect(nameSpan.className).toContain('sm:w-auto');
});

it('keeps a newly created Zone in the link until the stale access catalog refreshes', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(
    ['access-control', 'https://example.test', 'session', 'site', 'access-setup'],
    { ...data, zones: [] },
  );
  const resolved = vi.fn();
  let resolve!: (value: AccessSetupResponse) => void;
  const response = new Promise<AccessSetupResponse>((done) => {
    resolve = done;
  });
  vi.mocked(client.accessSetup).mockReturnValue(response);
  render(
    <QueryClientProvider client={cache}>
      <SiteAccessSetupView
        apiUrl="https://example.test"
        sessionScope="session"
        siteId="site"
        token="token"
        siteRoles={['SITE_MANAGER']}
        initialZoneId="zone-a"
        onResolvedZoneChange={resolved}
      />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.accessSetup).toHaveBeenCalled());
  expect(resolved).not.toHaveBeenCalled();
  resolve(data);
  await waitFor(() => expect(resolved).toHaveBeenCalledWith('zone-a'));
  expect(resolved).not.toHaveBeenCalledWith('');
});
