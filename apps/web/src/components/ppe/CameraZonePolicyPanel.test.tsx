// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, SmartSiteManagementClient, type ZoneResponse } from '@smartsite/api-client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { CameraZonePolicyPanel } from './CameraZonePolicyPanel';

const zone: ZoneResponse = {
  id: 'zone-a',
  siteId: 'site-a',
  code: 'ZA',
  name: 'Assembly',
  type: 'STANDARD',
  restrictionPolicy: 'NONE',
  requiredPpe: ['HARD_HAT'],
  configurationLocked: false,
  createdAt: '2026-01-01T00:00:00Z',
};
const client = new SmartSiteManagementClient('https://api.example.test');
beforeEach(async () => {
  vi.spyOn(client, 'accessSetup').mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    participations: [],
    workerPermissions: [],
    assignments: [],
    contractorPermissions: [],
    workers: [
      { id: 'registered', name: 'An', contractorId: null, faceRegistered: true },
      { id: 'revoked', name: 'Binh', contractorId: null, faceRegistered: false },
    ],
  });
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function mount(
  selected = zone,
  disabled = false,
  siteId = selected?.siteId ?? 'site-a',
  token = 'token',
) {
  const onSaved = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <CameraZonePolicyPanel
        client={client}
        token={token}
        credentialNonce={1}
        siteId={siteId}
        zone={selected}
        disabled={disabled}
        onSaved={onSaved}
      />
    </QueryClientProvider>,
  );
  return onSaved;
}
it('shows the effective policy and opens Worker permissions in the exact Site and Zone', async () => {
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  expect(
    (await screen.findByRole('link', { name: 'Manage access permissions' })).getAttribute('href'),
  ).toBe('/zone-permissions?siteId=site-a&zoneId=zone-a');
  expect(screen.getByText(/Requires permission/)).toBeTruthy();
});
it('prevents permission navigation while a polygon draft is unsaved or saving', () => {
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' }, true);
  expect(screen.queryByRole('link', { name: 'Manage access permissions' })).toBeNull();
  expect(
    (screen.getByRole('button', { name: 'Manage access permissions' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});
it('edits policy without discarding existing PPE requirements', async () => {
  const user = userEvent.setup();
  const update = vi
    .spyOn(client, 'updateZonePolicy')
    .mockResolvedValue({ ...zone, restrictionPolicy: 'PROHIBITED_FOR_ALL' });
  const onSaved = mount();
  await user.click(screen.getByRole('button', { name: 'Edit access policy' }));
  const save = screen.getByRole('button', { name: 'Save access policy' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await user.click(save);
  expect(update).not.toHaveBeenCalled();
  await user.click(screen.getByRole('radio', { name: 'Prohibited for everyone' }));
  expect(save.disabled).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Save access policy' }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith('token', 'site-a', 'zone-a', {
      type: 'STANDARD',
      restrictionPolicy: 'PROHIBITED_FOR_ALL',
      requiredPpe: ['HARD_HAT'],
    }),
  );
  await waitFor(() =>
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 'zone-a' })),
  );
});
it('keeps linked policy locked while allowing a separately named Zone to be created', async () => {
  const user = userEvent.setup();
  const create = vi
    .spyOn(client, 'createZone')
    .mockResolvedValue({ ...zone, id: 'zone-new', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  mount({ ...zone, configurationLocked: true });
  expect(
    (screen.getByRole('button', { name: 'Edit access policy' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Create Zone' }));
  await user.type(screen.getByRole('textbox', { name: 'Zone name' }), 'Controlled assembly');
  await user.click(screen.getByRole('radio', { name: 'Requires permission' }));
  await user.click(screen.getByRole('button', { name: 'Create Zone' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith('token', 'site-a', {
      name: 'Controlled assembly',
      type: 'RESTRICTED',
      restrictionPolicy: 'AUTHORIZATION_REQUIRED',
      requiredPpe: [],
    }),
  );
});

it('prepares a scoped enrolled Worker link without automatically granting access', async () => {
  const user = userEvent.setup();
  const grant = vi.spyOn(client, 'grantWorkerZone');
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const picker = await screen.findByRole('combobox', {
    name: 'Worker with active Face enrollment',
  });
  expect(client.accessSetup).toHaveBeenCalledWith('token', zone.siteId);
  expect(screen.queryByRole('option', { name: 'Binh' })).toBeNull();
  await user.selectOptions(picker, 'registered');
  expect(screen.getByRole('status').textContent).toContain('An · Assembly');
  expect(screen.getByRole('status').textContent).toContain('No contractor assigned');
  expect(screen.getAllByText('Next step')).toHaveLength(1);
  expect(screen.getByRole('status').querySelector('[aria-current="step"]')).toBeNull();
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=registered',
  );
  expect(grant).not.toHaveBeenCalled();
});
it('hides stale access options until the selected Zone appears in the Site response', async () => {
  const setup = await client.accessSetup('token', zone.siteId);
  vi.mocked(client.accessSetup).mockResolvedValueOnce({ ...setup, zones: [] });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  expect((await screen.findByRole('alert')).textContent).toContain('Zone unavailable');
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
  expect((await screen.findByRole('link')).getAttribute('href')).toContain('zoneId=zone-a');
});
it('keeps creation separate from worker permissions', async () => {
  const user = userEvent.setup();
  const saved = { ...zone, id: 'zone-new', restrictionPolicy: 'AUTHORIZATION_REQUIRED' as const };
  vi.spyOn(client, 'createZone').mockResolvedValue(saved);
  const onSaved = mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.click(screen.getByRole('button', { name: 'Create Zone' }));
  await user.type(screen.getByRole('textbox', { name: 'Zone name' }), 'West');
  await user.click(screen.getByRole('radio', { name: 'Requires permission' }));
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByText(zone.name, { exact: false })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Create Zone' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
});
it('does not request Worker data for unrestricted or prohibited Zones', async () => {
  const user = userEvent.setup();
  mount();
  await user.click(screen.getByRole('button', { name: 'Edit access policy' }));
  await user.click(screen.getByRole('radio', { name: 'Prohibited for everyone' }));
  expect(client.accessSetup).not.toHaveBeenCalled();
});

it('keeps stale worker choices unavailable on a failed lookup and allows retry', async () => {
  const user = userEvent.setup();
  vi.mocked(client.accessSetup).mockRejectedValueOnce(new Error('unavailable'));
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByRole('combobox', { name: 'Worker with active Face enrollment' });
});

it('returns to the selected worker on cancel without creating a duplicate Zone', async () => {
  const user = userEvent.setup();
  const create = vi.spyOn(client, 'createZone');
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'registered');
  const opener = screen.getByRole('button', { name: 'Create Zone' });
  await user.click(opener);
  expect(screen.getByRole('dialog')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement === opener).toBe(true);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect((await screen.findByRole('link')).getAttribute('href')).toContain(
    'zoneId=zone-a&workerId=registered',
  );
  expect(create).not.toHaveBeenCalled();
});
function mockPermission(
  zoneId: string,
  revokedAt: string | null,
  scheduled?: { workerStart: string; contractorRevoked: string },
  workerEnd?: string,
) {
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: false,
    canGrantContractorZones: false,
    canGrantWorkerZones: true,
    zones: [
      { id: 'zone-a', name: zone.name },
      { id: 'zone-b', name: zone.name },
    ],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [
      {
        id: 'cp',
        zoneId,
        siteContractorId: 'p',
        revokedAt: scheduled?.contractorRevoked ?? null,
        ...dates,
      },
    ],
    assignments: [
      {
        id: 'a',
        workerId: 'w',
        workerName: 'An',
        siteContractorId: 'p',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [
      {
        id: 'wp',
        workerAssignmentId: 'a',
        contractorZonePermissionId: 'cp',
        revokedAt,
        ...dates,
        validFrom: scheduled?.workerStart ?? dates.validFrom,
        validUntil: workerEnd ?? dates.validUntil,
      },
    ],
  });
}

it('does not promise future access when the parent permission ends before the worker starts', async () => {
  mockPermission('zone-a', null, {
    workerStart: '2090-01-01T00:00:00Z',
    contractorRevoked: '2089-12-31T00:00:00Z',
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('status').textContent).toContain('No active permission');
  expect(screen.getByRole('status').textContent).not.toContain('Scheduled (not active yet)');
});

it('expires a scheduled revocation while the panel stays open without polling', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
    mockPermission('zone-a', '2026-12-14T12:00:05Z');
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText('Workers with active permissions (1)')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4900);
    });
    expect(screen.getByText('Workers with active permissions (0)')).toBeTruthy();
    expect(client.accessSetup).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it.each([
  ['zone-a', null, true],
  ['zone-b', null, false],
  ['zone-a', '2021-01-01T00:00:00Z', false],
] as const)('checks exact Zone %s and revocation %s', async (zoneId, revokedAt, active) => {
  mockPermission(zoneId, revokedAt);
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(Boolean(screen.queryByText('Active permission for this Zone'))).toBe(active);
  expect(screen.getByRole('status').textContent).toContain('An · Assembly');
  expect(screen.getByRole('status').textContent).toContain('Builder');
  if (!active) expect(screen.getByRole('status').textContent).toContain('No active permission');
  expect(screen.getByText('Workers with active permissions (' + Number(active) + ')')).toBeTruthy();
});

it('shows contractor and assignment blockers and routes the manager to the specific worker and Zone', async () => {
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup).mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('list', { name: 'Access requirements' }).textContent).toContain(
    'No assignment',
  );
  expect(screen.getByRole('link', { name: 'Set up contractor access' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
  );
});

it('explains that deny-all applies to everyone and shows the separate Zone PPE settings', () => {
  mount({ ...zone, restrictionPolicy: 'PROHIBITED_FOR_ALL' });
  expect(screen.getByText('Hard Hat / Helmet')).toBeTruthy();
  expect(screen.getByText(/Anyone entering this area triggers an alert/)).toBeTruthy();
  expect(client.accessSetup).not.toHaveBeenCalled();
});

it.each([
  [
    'en',
    'Contractor participation for Expired Builder at this Site has expired. Renew participation before granting access.',
    'Open Site setup',
    'Manage access permissions',
    'Set up contractor access',
  ],
  [
    'vi',
    'Thời hạn tham gia của nhà thầu Expired Builder tại công trường này đã hết. Hãy gia hạn trước khi cấp quyền.',
    'Mở thiết lập công trường',
    'Quản lý quyền ra vào',
    'Thiết lập quyền nhà thầu',
  ],
] as const)(
  'flags expired contractor participation in %s and links managers to the exact Site setup while keeping access link',
  async (locale, expectedMessage, siteSetupAction, fallbackAction, blockedAction) => {
    await i18n.changeLanguage(locale);
    vi.mocked(client.accessSetup).mockResolvedValue({
      canReviewAssignments: true,
      canGrantContractorZones: true,
      canGrantWorkerZones: false,
      zones: [{ id: zone.id, name: zone.name }],
      workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
      participations: [
        {
          id: 'p-expired',
          contractorId: 'c',
          name: 'Expired Builder',
          validFrom: '2020-01-01T00:00:00Z',
          validUntil: '2021-01-01T00:00:00Z',
        },
      ],
      contractorPermissions: [],
      assignments: [],
      workerPermissions: [],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    const status = screen.getByRole('status');
    expect(status.textContent).toContain(expectedMessage);
    expect(status.textContent).not.toContain('An · Assembly · Expired Builder');
    expect(screen.queryByRole('link', { name: blockedAction })).toBeNull();
    expect(screen.getByRole('link', { name: siteSetupAction }).getAttribute('href')).toBe(
      '/site-setup?siteId=site-a',
    );
    expect(screen.getByRole('link', { name: fallbackAction }).getAttribute('href')).toBe(
      '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
    );
  },
);

it('hides the Site setup link for expired contractor participation without manager authority', async () => {
  vi.mocked(client.accessSetup).mockResolvedValue({
    canReviewAssignments: false,
    canGrantContractorZones: false,
    canGrantWorkerZones: true,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [
      {
        id: 'p-expired',
        contractorId: 'c',
        name: 'Expired Builder',
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
    ],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('status').textContent).toContain(
    'Contractor participation for Expired Builder at this Site has expired.',
  );
  expect(screen.queryByRole('link', { name: 'Open Site setup' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
  );
});

it('encodes the active Site in the Site setup link and blocks navigation for a mismatched Zone site', async () => {
  const siteBZone: ZoneResponse = {
    ...zone,
    siteId: 'site-b/2',
    restrictionPolicy: 'AUTHORIZATION_REQUIRED',
  };
  vi.mocked(client.accessSetup).mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: siteBZone.id, name: siteBZone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [
      {
        id: 'p-expired',
        contractorId: 'c',
        name: 'Expired Builder',
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
    ],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount(siteBZone, false, 'site-b/2');
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('link', { name: 'Open Site setup' }).getAttribute('href')).toBe(
    '/site-setup?siteId=site-b%2F2',
  );
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-b%2F2&zoneId=zone-a&workerId=w',
  );

  // Cross-site mismatch: zone belongs to site-a while active site is site-b -> no links or lookup
  cleanup();
  vi.mocked(client.accessSetup).mockClear();
  mount(
    { ...zone, siteId: 'site-a', restrictionPolicy: 'AUTHORIZATION_REQUIRED' },
    false,
    'site-b',
  );
  expect(client.accessSetup).not.toHaveBeenCalled();
  expect(screen.queryByRole('link', { name: 'Open Site setup' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Manage access permissions' })).toBeNull();
});

it('selects an active renewed participation over an expired one while preserving role-scoped actions', async () => {
  const activeDates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  const expiredDates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2021-01-01T00:00:00Z' };
  const baseSetup = {
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [
      { id: 'p-old', contractorId: 'c', name: 'Old Builder', ...expiredDates },
      { id: 'p-new', contractorId: 'c', name: 'Renewed Builder', ...activeDates },
    ],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  };

  // Site Manager can set up contractor access against the active renewed participation
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    ...baseSetup,
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('status').textContent).toContain('An · Assembly · Renewed Builder');
  expect(screen.getByRole('status').textContent).not.toContain('Old Builder');
  expect(screen.queryByRole('link', { name: 'Open Site setup' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Set up contractor access' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
  );

  // Contractor Representative (without Site Manager role) still falls back to generic action
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    ...baseSetup,
    canReviewAssignments: false,
    canGrantContractorZones: false,
    canGrantWorkerZones: true,
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('status').textContent).toContain('An · Assembly · Renewed Builder');
  expect(screen.queryByRole('link', { name: 'Set up contractor access' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
  );
});

it.each([
  [
    'en',
    'Workers with active permissions (3)',
    'No registered face',
    'does not confirm identity or recognition',
  ],
  [
    'vi',
    'Công nhân đang có quyền (3)',
    'Chưa đăng ký khuôn mặt',
    'không đồng nghĩa đã nhận diện hay xác lập danh tính',
  ],
] as const)(
  'distinguishes granted workers without a registered face in %s without hiding them or implying recognition',
  async (locale, listName, noFaceBadge, nonRecognitionHint) => {
    await i18n.changeLanguage(locale);
    const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
    vi.mocked(client.accessSetup).mockResolvedValue({
      canReviewAssignments: true,
      canGrantContractorZones: true,
      canGrantWorkerZones: false,
      zones: [{ id: zone.id, name: zone.name }],
      participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
      contractorPermissions: [
        { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
      ],
      workers: [
        { id: 'w-enrolled', name: 'An', contractorId: 'c', faceRegistered: true },
        { id: 'w-no-face', name: 'Binh', contractorId: 'c', faceRegistered: false },
        { id: 'w-unknown-face', name: 'Chi', contractorId: 'c' },
        { id: 'w-revoked', name: 'Dung', contractorId: 'c', faceRegistered: false },
      ],
      assignments: [
        {
          id: 'a-enrolled',
          workerId: 'w-enrolled',
          workerName: 'An',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...dates,
        },
        {
          id: 'a-no-face',
          workerId: 'w-no-face',
          workerName: 'Binh',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...dates,
        },
        {
          id: 'a-unknown-face',
          workerId: 'w-unknown-face',
          workerName: 'Chi',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...dates,
        },
        {
          id: 'a-revoked',
          workerId: 'w-revoked',
          workerName: 'Dung',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...dates,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-enrolled',
          workerAssignmentId: 'a-enrolled',
          contractorZonePermissionId: 'cp',
          revokedAt: null,
          ...dates,
        },
        {
          id: 'wp-no-face',
          workerAssignmentId: 'a-no-face',
          contractorZonePermissionId: 'cp',
          revokedAt: null,
          ...dates,
        },
        {
          id: 'wp-unknown-face',
          workerAssignmentId: 'a-unknown-face',
          contractorZonePermissionId: 'cp',
          revokedAt: null,
          ...dates,
        },
        {
          id: 'wp-revoked',
          workerAssignmentId: 'a-revoked',
          contractorZonePermissionId: 'cp',
          revokedAt: '2021-01-01T00:00:00Z',
          ...dates,
        },
      ],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    const grantedList = await screen.findByRole('list', { name: listName });
    const items = within(grantedList).getAllByRole('listitem');
    expect(items).toHaveLength(3);

    const enrolledItem = items.find((item) => item.textContent?.includes('An'));
    const noFaceItem = items.find((item) => item.textContent?.includes('Binh'));
    const unknownFaceItem = items.find((item) => item.textContent?.includes('Chi'));
    expect(enrolledItem?.textContent).toBe('An');
    expect(enrolledItem?.textContent).not.toContain(noFaceBadge);
    expect(noFaceItem?.textContent).toContain(noFaceBadge);
    expect(unknownFaceItem?.textContent).toContain(noFaceBadge);
    expect(within(grantedList).queryByText(/Dung/)).toBeNull();
    expect(screen.getByText(new RegExp(nonRecognitionHint))).toBeTruthy();
  },
);

it('omits the unregistered-face note when every granted worker has an active face enrollment', async () => {
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup).mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [
      { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
    ],
    workers: [{ id: 'w-enrolled', name: 'An', contractorId: 'c', faceRegistered: true }],
    assignments: [
      {
        id: 'a-enrolled',
        workerId: 'w-enrolled',
        workerName: 'An',
        siteContractorId: 'p',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [
      {
        id: 'wp-enrolled',
        workerAssignmentId: 'a-enrolled',
        contractorZonePermissionId: 'cp',
        revokedAt: null,
        ...dates,
      },
    ],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const grantedList = await screen.findByRole('list', {
    name: 'Workers with active permissions (1)',
  });
  expect(within(grantedList).getByRole('listitem').textContent).toBe('An');
  expect(screen.queryByText('No registered face')).toBeNull();
  expect(screen.queryByText(/does not confirm identity or recognition/)).toBeNull();
});

it.each([
  [
    'en',
    'Access requirements',
    'Contractor access',
    'Site assignment',
    'Individual permission',
    'Next step',
    'Your action',
    'Site Manager action',
    'Contractor Representative action',
    'Request site assignment',
    'Grant worker access',
  ],
  [
    'vi',
    'Điều kiện cấp quyền',
    'Quyền nhà thầu',
    'Phân công tại công trường',
    'Quyền cá nhân',
    'Bước tiếp theo',
    'Bạn có thể thực hiện',
    'Cần Quản lý công trường',
    'Cần Đại diện nhà thầu',
    'Đề nghị phân công',
    'Cấp quyền cho công nhân',
  ],
] as const)(
  'highlights the blocking prerequisite step and role owner in %s across missing-prerequisite stages',
  async (
    locale,
    reqListName,
    contractorStep,
    assignmentStep,
    individualStep,
    nextStepLabel,
    yourActionLabel,
    managerActionLabel,
    repActionLabel,
    requestAssignmentLabel,
    grantWorkerLabel,
  ) => {
    await i18n.changeLanguage(locale);
    const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
    const base = {
      zones: [{ id: zone.id, name: zone.name }],
      workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
      participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
      workerPermissions: [],
    };

    // 1) Missing Site assignment (Contractor access already on file) — Manager sees Rep owns next step
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: true,
      canGrantContractorZones: true,
      canGrantWorkerZones: false,
      contractorPermissions: [
        { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
      ],
      assignments: [],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    let reqItems = within(screen.getByRole('list', { name: reqListName })).getAllByRole('listitem');
    expect(reqItems[0]?.getAttribute('aria-current')).toBeNull();
    expect(reqItems[1]?.getAttribute('aria-current')).toBe('step');
    expect(reqItems[1]?.textContent).toContain(assignmentStep);
    expect(reqItems[1]?.textContent).toContain(nextStepLabel);
    expect(reqItems[2]?.getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain(repActionLabel);

    // 2) Same stage for Contractor Representative -> Your action + Request site assignment
    cleanup();
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: false,
      canGrantContractorZones: false,
      canGrantWorkerZones: true,
      contractorPermissions: [
        { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
      ],
      assignments: [],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    expect(screen.getByRole('status').textContent).toContain(yourActionLabel);
    expect(screen.getByRole('link', { name: requestAssignmentLabel }).getAttribute('href')).toBe(
      '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
    );

    // 3) Missing individual permission (Contractor + Approved Assignment ready) — Representative acts
    cleanup();
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: false,
      canGrantContractorZones: false,
      canGrantWorkerZones: true,
      contractorPermissions: [
        { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
      ],
      assignments: [
        {
          id: 'a',
          workerId: 'w',
          workerName: 'An',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...dates,
        },
      ],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    reqItems = within(screen.getByRole('list', { name: reqListName })).getAllByRole('listitem');
    expect(reqItems[0]?.getAttribute('aria-current')).toBeNull();
    expect(reqItems[1]?.getAttribute('aria-current')).toBeNull();
    expect(reqItems[2]?.getAttribute('aria-current')).toBe('step');
    expect(reqItems[2]?.textContent).toContain(individualStep);
    expect(reqItems[2]?.textContent).toContain(nextStepLabel);
    expect(screen.getByRole('status').textContent).toContain(yourActionLabel);
    expect(screen.getByRole('link', { name: grantWorkerLabel }).getAttribute('href')).toBe(
      '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
    );

    // 4) Missing Contractor access for Representative -> Contractor step highlighted + Site Manager owns it
    cleanup();
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: false,
      canGrantContractorZones: false,
      canGrantWorkerZones: true,
      contractorPermissions: [],
      assignments: [],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    reqItems = within(screen.getByRole('list', { name: reqListName })).getAllByRole('listitem');
    expect(reqItems[0]?.getAttribute('aria-current')).toBe('step');
    expect(reqItems[0]?.textContent).toContain(contractorStep);
    expect(reqItems[0]?.textContent).toContain(nextStepLabel);
    expect(screen.getByRole('status').textContent).toContain(managerActionLabel);
  },
);

it('links managers to Site setup when a worker contractor has no participation at this Site and hides it for non-managers', async () => {
  const base = {
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  };

  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    ...base,
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('status').textContent).toContain('Your action');
  expect(screen.getByRole('link', { name: 'Open Site setup' }).getAttribute('href')).toBe(
    '/site-setup?siteId=site-a',
  );
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
  );

  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    ...base,
    canReviewAssignments: false,
    canGrantContractorZones: false,
    canGrantWorkerZones: true,
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByRole('status').textContent).toContain('Site Manager action');
  expect(screen.queryByRole('link', { name: 'Open Site setup' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
  );
});

it('clears next-step markers once the selected worker already has an active Zone permission', async () => {
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [
      { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a',
        workerId: 'w',
        workerName: 'An',
        siteContractorId: 'p',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [
      {
        id: 'wp',
        workerAssignmentId: 'a',
        contractorZonePermissionId: 'cp',
        revokedAt: null,
        ...dates,
      },
    ],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
  const reqItems = within(screen.getByRole('list', { name: 'Access requirements' })).getAllByRole(
    'listitem',
  );
  for (const item of reqItems) {
    expect(item.getAttribute('aria-current')).toBeNull();
  }
  expect(screen.queryByText('Next step')).toBeNull();
  expect(screen.queryByText('Your action')).toBeNull();
});

it.each([
  [
    'en',
    'Access requirements',
    'Scheduled (not active yet)',
    'Your action',
    'Site Manager action',
    'Contractor Representative action',
    'Open Site setup',
    'Set up contractor access',
    'Request site assignment',
    'Grant worker access',
  ],
  [
    'vi',
    'Điều kiện cấp quyền',
    'Đã lên lịch (chưa hiệu lực)',
    'Bạn có thể thực hiện',
    'Cần Quản lý công trường',
    'Cần Đại diện nhà thầu',
    'Mở thiết lập công trường',
    'Thiết lập quyền nhà thầu',
    'Đề nghị phân công',
    'Cấp quyền cho công nhân',
  ],
] as const)(
  'distinguishes future-scheduled prerequisites from actual current access and identifies the responsible role in %s',
  async (
    locale,
    reqListName,
    scheduledLabel,
    yourActionLabel,
    managerActionLabel,
    repActionLabel,
    openSiteLabel,
    setupContractorLabel,
    requestAssignmentLabel,
    grantWorkerLabel,
  ) => {
    await i18n.changeLanguage(locale);
    const activeDates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
    const futureDates = { validFrom: '2090-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
    const base = {
      zones: [{ id: zone.id, name: zone.name }],
      workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    };

    // 1) Future contractor participation -> not active now; Site Manager owns Site setup
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: true,
      canGrantContractorZones: true,
      canGrantWorkerZones: false,
      participations: [
        { id: 'p-future', contractorId: 'c', name: 'Future Builder', ...futureDates },
      ],
      contractorPermissions: [
        {
          id: 'cp-f',
          zoneId: zone.id,
          siteContractorId: 'p-future',
          revokedAt: null,
          ...futureDates,
        },
      ],
      assignments: [
        {
          id: 'a-f',
          workerId: 'w',
          workerName: 'An',
          siteContractorId: 'p-future',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...futureDates,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-f',
          workerAssignmentId: 'a-f',
          contractorZonePermissionId: 'cp-f',
          revokedAt: null,
          ...futureDates,
        },
      ],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    let reqItems = within(screen.getByRole('list', { name: reqListName })).getAllByRole('listitem');
    expect(reqItems[0]?.getAttribute('aria-current')).toBe('step');
    expect(reqItems[0]?.textContent).toContain(scheduledLabel);
    expect(screen.getByRole('status').textContent).toContain(yourActionLabel);
    expect(screen.getByRole('status').textContent).toContain('Future Builder');
    expect(screen.getByRole('link', { name: openSiteLabel }).getAttribute('href')).toBe(
      '/site-setup?siteId=site-a',
    );
    expect(screen.queryByRole('link', { name: grantWorkerLabel })).toBeNull();

    // 2) Active participation, future contractor Zone permission -> Contractor step highlighted, Site Manager acts
    cleanup();
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: true,
      canGrantContractorZones: true,
      canGrantWorkerZones: false,
      participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...activeDates }],
      contractorPermissions: [
        {
          id: 'cp-future',
          zoneId: zone.id,
          siteContractorId: 'p',
          revokedAt: null,
          ...futureDates,
        },
      ],
      assignments: [
        {
          id: 'a',
          workerId: 'w',
          workerName: 'An',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...activeDates,
        },
      ],
      workerPermissions: [],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    reqItems = within(screen.getByRole('list', { name: reqListName })).getAllByRole('listitem');
    expect(reqItems[0]?.getAttribute('aria-current')).toBe('step');
    expect(reqItems[0]?.textContent).toContain(scheduledLabel);
    expect(screen.getByRole('status').textContent).toContain(yourActionLabel);
    expect(screen.getByRole('link', { name: setupContractorLabel }).getAttribute('href')).toBe(
      '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
    );

    // 3) Active participation & contractor permission, future approved assignment -> Assignment step highlighted, Contractor Rep acts
    cleanup();
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: false,
      canGrantContractorZones: false,
      canGrantWorkerZones: true,
      participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...activeDates }],
      contractorPermissions: [
        { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...activeDates },
      ],
      assignments: [
        {
          id: 'a-future',
          workerId: 'w',
          workerName: 'An',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...futureDates,
        },
      ],
      workerPermissions: [],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    reqItems = within(screen.getByRole('list', { name: reqListName })).getAllByRole('listitem');
    expect(reqItems[1]?.getAttribute('aria-current')).toBe('step');
    expect(reqItems[1]?.textContent).toContain(scheduledLabel);
    expect(screen.getByRole('status').textContent).toContain(yourActionLabel);
    expect(screen.getByRole('link', { name: requestAssignmentLabel }).getAttribute('href')).toBe(
      '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w',
    );

    // 4) Active participation, contractor permission & assignment, future individual permission -> Individual step highlighted, Rep owns next step
    cleanup();
    vi.mocked(client.accessSetup).mockResolvedValueOnce({
      ...base,
      canReviewAssignments: true,
      canGrantContractorZones: true,
      canGrantWorkerZones: false,
      participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...activeDates }],
      contractorPermissions: [
        { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...activeDates },
      ],
      assignments: [
        {
          id: 'a',
          workerId: 'w',
          workerName: 'An',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...activeDates,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-future',
          workerAssignmentId: 'a',
          contractorZonePermissionId: 'cp',
          revokedAt: null,
          ...futureDates,
        },
      ],
    });
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    reqItems = within(screen.getByRole('list', { name: reqListName })).getAllByRole('listitem');
    expect(reqItems[2]?.getAttribute('aria-current')).toBe('step');
    expect(reqItems[2]?.textContent).toContain(scheduledLabel);
    expect(screen.getByRole('status').textContent).toContain(repActionLabel);
    expect(screen.getByRole('status').textContent).not.toContain(managerActionLabel);
  },
);

it('requires a new selection after a worker loses face enrollment and later returns', async () => {
  const user = userEvent.setup();
  const worker = { id: 'w', name: 'An', contractorId: 'c', faceRegistered: true };
  const base = {
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [worker, { ...worker, id: 'b' }],
    participations: [],
    assignments: [],
    contractorPermissions: [],
    workerPermissions: [],
  };
  vi.mocked(client.accessSetup)
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce({
      ...base,
      workers: base.workers.map((w) => ({ ...w, faceRegistered: w.id !== 'w' })),
    })
    .mockResolvedValueOnce(base);
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const picker = (await screen.findByRole('combobox')) as HTMLSelectElement;
  await user.selectOptions(picker, 'w');
  expect(picker.value).toBe('w');
  expect(screen.getByRole('status').textContent).toContain(`An · w · ${zone.name}`);
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  await waitFor(() => expect(picker.querySelector('option[value="w"]')).toBeNull());
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  await waitFor(() => expect(picker.querySelector('option[value="w"]')).toBeTruthy());
  expect(picker.value).toBe('');
  expect(document.querySelector('a[href*="workerId=w"]')).toBeNull();
});

it('refreshes external permission changes and retries transient errors without losing the selected worker (EN/VI)', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  const base = {
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [
      { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a',
        workerId: 'w',
        workerName: 'An',
        siteContractorId: 'p',
        status: 'APPROVED' as const,
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
  };

  vi.mocked(client.accessSetup)
    .mockResolvedValueOnce({ ...base, workerPermissions: [] })
    .mockResolvedValueOnce({
      ...base,
      workerPermissions: [
        {
          id: 'wp',
          workerAssignmentId: 'a',
          contractorZonePermissionId: 'cp',
          revokedAt: null,
          ...dates,
        },
      ],
    })
    .mockRejectedValueOnce(new ApiError('http', 'Service unavailable', 503))
    .mockResolvedValueOnce({
      ...base,
      workerPermissions: [
        {
          id: 'wp',
          workerAssignmentId: 'a',
          contractorZonePermissionId: 'cp',
          revokedAt: null,
          ...dates,
        },
      ],
    });

  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const picker = (await screen.findByRole('combobox')) as HTMLSelectElement;
  await user.selectOptions(picker, 'w');
  expect(screen.getByRole('status').textContent).toContain('No active permission');
  expect(screen.getByText('Workers with active permissions (0)')).toBeTruthy();

  // Refresh after external permission grant keeps selected worker and updates active access
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  await waitFor(() => {
    expect(screen.getByRole('status').textContent).toContain('Active permission for this Zone');
  });
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('w');
  expect(screen.getByText('Workers with active permissions (1)')).toBeTruthy();

  // Vietnamese refresh label parity
  await i18n.changeLanguage('vi');
  expect(screen.getByRole('button', { name: 'Làm mới quyền' })).toBeTruthy();
  await i18n.changeLanguage('en');

  // Transient 503 on refresh fails closed (hides stale permissions/links), and Retry restores selected worker
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText('Workers with active permissions (1)')).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => {
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('w');
    expect(screen.getByRole('status').textContent).toContain('Active permission for this Zone');
  });
});

it('fails closed on missing scope, cross-site zone mismatch, and 401/403 denied responses without leaking stale permissions or offering blocked retries', async () => {
  const user = userEvent.setup();

  // 1) Missing token -> does not hang on loading, makes no API call, disables policy edit/create, shows alert with no links or retry
  vi.mocked(client.accessSetup).mockClear();
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' }, false, 'site-a', '');
  expect(client.accessSetup).not.toHaveBeenCalled();
  expect(screen.queryByText(/Loading/i)).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/Site or session context is missing/i);
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Refresh access' })).toBeNull();
  expect(
    (screen.getByRole('button', { name: 'Edit access policy' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect((screen.getByRole('button', { name: 'Create Zone' }) as HTMLButtonElement).disabled).toBe(
    true,
  );

  // 2) Cross-site mismatch -> no API call, Edit access policy disabled, no wrong-site links
  cleanup();
  vi.mocked(client.accessSetup).mockClear();
  mount(
    { ...zone, siteId: 'site-a', restrictionPolicy: 'AUTHORIZATION_REQUIRED' },
    false,
    'site-b',
  );
  expect(client.accessSetup).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(
    (screen.getByRole('button', { name: 'Edit access policy' }) as HTMLButtonElement).disabled,
  ).toBe(true);

  // 3) 403 Forbidden on accessSetup -> shows denied alert, hides worker picker/links, no Retry button
  cleanup();
  vi.mocked(client.accessSetup).mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403));
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const deniedAlert = await screen.findByRole('alert');
  expect(deniedAlert.textContent).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

  // 4) 401 Session expired after initial load -> refreshing clears stale worker/permissions/links immediately without Retry
  cleanup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup)
    .mockResolvedValueOnce({
      canReviewAssignments: true,
      canGrantContractorZones: true,
      canGrantWorkerZones: false,
      zones: [{ id: zone.id, name: zone.name }],
      workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
      participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
      contractorPermissions: [
        { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
      ],
      assignments: [
        {
          id: 'a',
          workerId: 'w',
          workerName: 'An',
          siteContractorId: 'p',
          status: 'APPROVED',
          version: 1,
          reviewNote: null,
          ...dates,
        },
      ],
      workerPermissions: [
        {
          id: 'wp',
          workerAssignmentId: 'a',
          contractorZonePermissionId: 'cp',
          revokedAt: null,
          ...dates,
        },
      ],
    })
    .mockRejectedValueOnce(new ApiError('http', 'Unauthorized', 401));
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.getByText('Workers with active permissions (1)')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText('Workers with active permissions (1)')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('leads with first-time guidance before selection, places next action ahead of prerequisites, and sets accessible action priority by role (EN/VI)', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  const expiredDates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2021-01-01T00:00:00Z' };

  // 1) First-time empty Zone -> shows first-step guidance + primary Manage access permissions
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });

  const firstStep = await screen.findByTestId('camera-zone-first-step');
  expect(firstStep.textContent).toMatch(/Select a worker|Start by selecting a worker/i);
  const initialAction = screen.getByRole('link', { name: 'Manage access permissions' });
  expect(initialAction.getAttribute('data-action-priority')).toBe('primary');

  await i18n.changeLanguage('vi');
  expect(screen.getByTestId('camera-zone-first-step').textContent).toMatch(/Chọn một công nhân/i);
  await i18n.changeLanguage('en');

  // 2) Selecting worker -> hides first-step, leads with next action + primary CTA BEFORE Access requirements
  await user.selectOptions(screen.getByRole('combobox'), 'w');
  expect(screen.queryByTestId('camera-zone-first-step')).toBeNull();
  const nextActionBlock = screen.getByTestId('camera-zone-next-action');
  const reqList = screen.getByRole('list', { name: 'Access requirements' });
  expect(
    Boolean(nextActionBlock.compareDocumentPosition(reqList) & Node.DOCUMENT_POSITION_FOLLOWING),
  ).toBe(true);
  const managerPrimary = within(nextActionBlock).getByRole('link', {
    name: 'Set up contractor access',
  });
  expect(managerPrimary.getAttribute('data-action-priority')).toBe('primary');
  expect(
    Boolean(managerPrimary.compareDocumentPosition(reqList) & Node.DOCUMENT_POSITION_FOLLOWING),
  ).toBe(true);

  // 3) Expired participation for Site Manager -> Open Site setup is PRIMARY ahead of secondary Manage access permissions
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p-exp', contractorId: 'c', name: 'Old Builder', ...expiredDates }],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w');
  const expiredNextBlock = screen.getByTestId('camera-zone-next-action');
  const expiredReqs = screen.getByRole('list', { name: 'Access requirements' });
  const siteSetupPrimary = within(expiredNextBlock).getByRole('link', { name: 'Open Site setup' });
  const fallbackSecondary = within(expiredNextBlock).getByRole('link', {
    name: 'Manage access permissions',
  });
  expect(siteSetupPrimary.getAttribute('data-action-priority')).toBe('primary');
  expect(fallbackSecondary.getAttribute('data-action-priority')).toBe('secondary');
  expect(
    Boolean(
      siteSetupPrimary.compareDocumentPosition(fallbackSecondary) &
      Node.DOCUMENT_POSITION_FOLLOWING,
    ),
  ).toBe(true);
  expect(
    Boolean(
      fallbackSecondary.compareDocumentPosition(expiredReqs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
  ).toBe(true);

  // 4) Waiting on another role (Site Manager waiting on Contractor Rep for individual grant) -> link is secondary, not primary
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [
      { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a',
        workerId: 'w',
        workerName: 'An',
        siteContractorId: 'p',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w');
  const waitingLink = within(screen.getByTestId('camera-zone-next-action')).getByRole('link', {
    name: 'Manage access permissions',
  });
  expect(waitingLink.getAttribute('data-action-priority')).toBe('secondary');

  // 5) Worker already has active permission -> no next-action block and Manage link is secondary
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...dates }],
    contractorPermissions: [
      { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a',
        workerId: 'w',
        workerName: 'An',
        siteContractorId: 'p',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [
      {
        id: 'wp',
        workerAssignmentId: 'a',
        contractorZonePermissionId: 'cp',
        revokedAt: null,
        ...dates,
      },
    ],
  });
  mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w');
  expect(screen.queryByTestId('camera-zone-next-action')).toBeNull();
  expect(
    screen
      .getByRole('link', { name: 'Manage access permissions' })
      .getAttribute('data-action-priority'),
  ).toBe('secondary');
});

it('shows Zone code and exact action target, cautions on duplicate worker names, and supports 1-click clear selection (EN/VI)', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup).mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [
      { id: 'zone-a', name: 'Assembly' },
      { id: 'zone-b', name: 'Assembly' },
    ],
    workers: [
      { id: 'worker-11111111', name: 'An', contractorId: 'c1', faceRegistered: true },
      { id: 'worker-22222222', name: 'An', contractorId: 'c2', faceRegistered: true },
    ],
    participations: [
      { id: 'p1', contractorId: 'c1', name: 'Alpha Builder', ...dates },
      { id: 'p2', contractorId: 'c2', name: 'Beta Builder', ...dates },
    ],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });

  mount({ ...zone, code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });

  // Header shows Zone code so duplicate Zone names stay distinguishable
  expect(screen.getByTestId('camera-zone-scope-code').textContent).toBe('ZA-01');

  // Before selecting a worker, target summary names exact Zone + code and describes the action link
  const initialTarget = await screen.findByTestId('camera-zone-action-target');
  expect(initialTarget.textContent).toBe('Target: Assembly (ZA-01)');
  const initialLink = screen.getByRole('link', { name: 'Manage access permissions' });
  expect(initialLink.getAttribute('aria-describedby')).toBe(initialTarget.id);
  expect(screen.queryByTestId('camera-zone-clear-worker')).toBeNull();
  expect(screen.queryByTestId('camera-zone-duplicate-worker-notice')).toBeNull();

  // Selecting a duplicate-name worker shows caution + exact Zone (code) & disambiguated Worker target + Clear button
  const picker = screen.getByRole('combobox') as HTMLSelectElement;
  await user.selectOptions(picker, 'worker-11111111');

  const duplicateCaution = screen.getByTestId('camera-zone-duplicate-worker-notice');
  expect(duplicateCaution.textContent).toMatch(/Multiple workers share this name/i);
  const selectedTarget = screen.getByTestId('camera-zone-action-target');
  expect(selectedTarget.textContent).toBe(
    'Target: Assembly (ZA-01) · An · Alpha Builder · 11111111',
  );
  const setupLink = screen.getByRole('link', { name: 'Set up contractor access' });
  expect(setupLink.getAttribute('aria-describedby')).toBe(selectedTarget.id);

  // Vietnamese parity with zero forbidden internal jargon
  await i18n.changeLanguage('vi');
  expect(screen.getByTestId('camera-zone-duplicate-worker-notice').textContent).toMatch(
    /nhiều công nhân trùng tên/i,
  );
  expect(screen.getByTestId('camera-zone-action-target').textContent).toBe(
    'Đang chọn An · Alpha Builder · 11111111 · Assembly (ZA-01)',
  );
  const viClearBtn = screen.getByTestId('camera-zone-clear-worker');
  expect(viClearBtn.textContent).toBe('Bỏ chọn');
  expect(viClearBtn.className).toContain('min-h-11');

  // Clicking Clear selection resets workerId so Zone-wide navigation cannot carry a stale worker
  await user.click(viClearBtn);
  expect(picker.value).toBe('');
  expect(screen.queryByTestId('camera-zone-clear-worker')).toBeNull();
  expect(screen.queryByTestId('camera-zone-duplicate-worker-notice')).toBeNull();
  expect(screen.getByTestId('camera-zone-action-target').textContent).toBe(
    'Đang chọn Assembly (ZA-01)',
  );
  expect(screen.getByRole('link', { name: 'Quản lý quyền ra vào' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a',
  );
});

it('does not falsely label Contractor access as Scheduled when a future contractor participation has no Zone permission, and clarifies ready state (EN/VI)', async () => {
  const user = userEvent.setup();
  const activeDates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  const futureDates = { validFrom: '2090-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };

  // 1) Future participation with ZERO contractorPermissions for this Zone -> Step 1 must say Missing, not Scheduled
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p-fut', contractorId: 'c', name: 'Future Builder', ...futureDates }],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, code: 'ZA', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w');

  const reqItems = within(screen.getByRole('list', { name: 'Access requirements' })).getAllByRole(
    'listitem',
  );
  expect(reqItems[0]?.getAttribute('aria-current')).toBe('step');
  expect(reqItems[0]?.textContent).toContain('Missing');
  expect(reqItems[0]?.textContent).not.toContain('Scheduled (not active yet)');
  expect(screen.getByTestId('camera-zone-action-target').textContent).toContain(
    'Site setup (Future Builder)',
  );
  expect(screen.getByTestId('camera-zone-action-target').textContent).toContain('Assembly (ZA)');

  // 2) Active permission ready state clarifies review/revoke action without showing Next step
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [{ id: 'w', name: 'An', contractorId: 'c', faceRegistered: true }],
    participations: [{ id: 'p', contractorId: 'c', name: 'Builder', ...activeDates }],
    contractorPermissions: [
      { id: 'cp', zoneId: zone.id, siteContractorId: 'p', revokedAt: null, ...activeDates },
    ],
    assignments: [
      {
        id: 'a',
        workerId: 'w',
        workerName: 'An',
        siteContractorId: 'p',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...activeDates,
      },
    ],
    workerPermissions: [
      {
        id: 'wp',
        workerAssignmentId: 'a',
        contractorZonePermissionId: 'cp',
        revokedAt: null,
        ...activeDates,
      },
    ],
  });
  mount({ ...zone, code: 'ZA', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w');

  expect(screen.queryByTestId('camera-zone-next-action')).toBeNull();
  expect(screen.queryByText('Next step')).toBeNull();
  expect(screen.getByTestId('camera-zone-ready-summary').textContent).toMatch(
    /All access requirements are active for this Zone/i,
  );
  expect(screen.getByTestId('camera-zone-action-target').textContent).toBe(
    'Target: Assembly (ZA) · An',
  );

  await i18n.changeLanguage('vi');
  expect(screen.getByTestId('camera-zone-ready-summary').textContent).toMatch(
    /điều kiện quyền tại khu vực này đang có hiệu lực/i,
  );
  expect(screen.getByTestId('camera-zone-ready-summary').textContent).not.toMatch(
    /\bworker\b|\bBackend\b|\bv2\b/i,
  );
});

it('renders flat compact action rows without nested card soup, yellow status walls, or 11px micro-fonts while keeping duplicate warning and single primary CTA', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [
      { id: 'worker-11111111', name: 'An', contractorId: 'c1', faceRegistered: true },
      { id: 'worker-22222222', name: 'An', contractorId: 'c2', faceRegistered: true },
    ],
    participations: [
      { id: 'p1', contractorId: 'c1', name: 'Alpha Builder', ...dates },
      { id: 'p2', contractorId: 'c2', name: 'Beta Builder', ...dates },
    ],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'worker-11111111');

  const section = screen.getByRole('region', { name: 'Zone access policy' });
  const statusRegion = screen.getByRole('status');
  const reqList = screen.getByRole('list', { name: 'Access requirements' });
  const nextAction = screen.getByTestId('camera-zone-next-action');

  // Flat list rows (divided horizontally), no 3-column nested card grid or yellow outer status wrapper
  expect(reqList.className).toContain('divide-y');
  expect(reqList.className).not.toContain('sm:grid-cols-3');
  expect(statusRegion.className).not.toContain('bg-amber-50');
  expect(nextAction.className).not.toContain('border-amber-300');

  // Readable typography scale (zero 11px micro-fonts anywhere in panel)
  expect(section.innerHTML).not.toContain('text-[11px]');

  // Single primary CTA and preserved duplicate-name caution
  expect(section.querySelectorAll('[data-action-priority="primary"]')).toHaveLength(1);
  expect(screen.getByTestId('camera-zone-duplicate-worker-notice')).toBeTruthy();
});

it('clears a stale worker selection with one brief privacy-safe notice (EN/VI) and allows dismiss or reselection', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  const base = {
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: zone.id, name: zone.name }],
    workers: [
      { id: 'worker-11111111', name: 'Nguyen Van An', contractorId: 'c1', faceRegistered: true },
      { id: 'worker-22222222', name: 'Tran Thi Binh', contractorId: 'c2', faceRegistered: true },
    ],
    participations: [
      { id: 'p1', contractorId: 'c1', name: 'Alpha Builder', ...dates },
      { id: 'p2', contractorId: 'c2', name: 'Beta Builder', ...dates },
    ],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  };

  vi.mocked(client.accessSetup)
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce({
      ...base,
      workers: base.workers.map((w) =>
        w.id === 'worker-11111111' ? { ...w, faceRegistered: false } : w,
      ),
    })
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce({
      ...base,
      workers: base.workers.map((w) =>
        w.id === 'worker-11111111' ? { ...w, faceRegistered: false } : w,
      ),
    });

  mount({ ...zone, code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const picker = (await screen.findByRole('combobox')) as HTMLSelectElement;
  await user.selectOptions(picker, 'worker-11111111');
  expect(picker.value).toBe('worker-11111111');

  // Refresh #1: enrollment revoked -> selection clears fail-closed, notice gives next action without leaking personal name/contractor/ID
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  const clearedNotice = await screen.findByTestId('camera-zone-selection-cleared');
  expect(clearedNotice.getAttribute('role')).toBe('status');
  expect(picker.value).toBe('');
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a',
  );
  expect(clearedNotice.textContent).toMatch(/Previous worker selection was cleared/i);
  expect(clearedNotice.textContent).toMatch(
    /Select an available worker|Manage access permissions/i,
  );
  expect(clearedNotice.textContent).not.toMatch(/Nguyen Van An|Alpha Builder|11111111/);

  // Vietnamese parity with zero forbidden internal jargon and no personal name
  await i18n.changeLanguage('vi');
  const viNotice = screen.getByTestId('camera-zone-selection-cleared');
  expect(viNotice.textContent).toMatch(/Đã bỏ lựa chọn công nhân trước đó/i);
  expect(viNotice.textContent).toMatch(/chọn công nhân khả dụng|Quản lý quyền ra vào/i);
  expect(viNotice.textContent).not.toMatch(/Nguyen Van An|Alpha Builder|11111111/);
  expect(viNotice.textContent).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b|\bUUID\b/i);
  expect(screen.getByRole('button', { name: 'Đóng thông báo' })).toBeTruthy();
  await i18n.changeLanguage('en');

  // Refresh #2: worker returns -> remains invalidated (never auto-reselected) without caching personal name
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  await waitFor(() => expect(picker.querySelector('option[value="worker-11111111"]')).toBeTruthy());
  expect(picker.value).toBe('');
  expect(document.querySelector('a[href*="workerId=worker-11111111"]')).toBeNull();
  expect(screen.getByTestId('camera-zone-selection-cleared').textContent).not.toContain(
    'Nguyen Van An',
  );

  // Dismissing clears the notice and restores initial guidance
  await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();
  expect(screen.getByTestId('camera-zone-first-step')).toBeTruthy();

  // Directly selecting another worker after invalidation clears the notice automatically
  await user.selectOptions(picker, 'worker-11111111');
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  await screen.findByTestId('camera-zone-selection-cleared');
  await user.selectOptions(picker, 'worker-22222222');
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();
  expect(picker.value).toBe('worker-22222222');
  expect(screen.getByRole('status').textContent).toContain('Tran Thi Binh');
});

it('omits personal name after sole worker removal, keeps manual clear silent, and resets notice on zone/policy change or 401', async () => {
  const user = userEvent.setup();
  const soleBase = {
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [
      { id: 'zone-a', name: 'Assembly' },
      { id: 'zone-b', name: 'Welding' },
    ],
    workers: [{ id: 'w-only', name: 'Le Minh Chau', contractorId: null, faceRegistered: true }],
    participations: [],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  };

  vi.mocked(client.accessSetup)
    .mockResolvedValueOnce(soleBase)
    .mockResolvedValueOnce({ ...soleBase, workers: [] })
    .mockResolvedValueOnce(soleBase)
    .mockResolvedValueOnce({ ...soleBase, workers: [] })
    .mockResolvedValueOnce({ ...soleBase, workers: [] })
    .mockRejectedValueOnce(new ApiError('http', 'Unauthorized', 401));

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onSaved = vi.fn();
  const renderPanel = (currentZone: ZoneResponse) => (
    <QueryClientProvider client={queryClient}>
      <CameraZonePolicyPanel
        client={client}
        token="token"
        credentialNonce={1}
        siteId="site-a"
        zone={currentZone}
        disabled={false}
        onSaved={onSaved}
      />
    </QueryClientProvider>
  );
  const zoneA: ZoneResponse = {
    ...zone,
    id: 'zone-a',
    name: 'Assembly',
    restrictionPolicy: 'AUTHORIZATION_REQUIRED',
  };
  const zoneB: ZoneResponse = {
    ...zone,
    id: 'zone-b',
    name: 'Welding',
    restrictionPolicy: 'AUTHORIZATION_REQUIRED',
  };

  const { rerender } = render(renderPanel(zoneA));

  // 1) Manual Clear selection never triggers the cleared-selection notice
  await user.selectOptions(await screen.findByRole('combobox'), 'w-only');
  await user.click(screen.getByTestId('camera-zone-clear-worker'));
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();

  // 2) Sole worker removed completely -> notice renders with zero personal name anywhere in panel and single status role
  await user.selectOptions(screen.getByRole('combobox'), 'w-only');
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  const removedNotice = await screen.findByTestId('camera-zone-selection-cleared');
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(removedNotice.textContent).toMatch(/Previous worker selection was cleared/i);
  expect(screen.queryByText(/Le Minh Chau/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a',
  );

  // 3) Switching Zone resets the notice and returning to zone-a does not restore it
  rerender(renderPanel(zoneB));
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();
  rerender(renderPanel(zoneA));
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();

  // 4) Policy change (AUTHORIZATION_REQUIRED -> NONE -> AUTHORIZATION_REQUIRED) also resets the notice
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  await user.selectOptions(await screen.findByRole('combobox'), 'w-only');
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  await screen.findByTestId('camera-zone-selection-cleared');
  rerender(renderPanel({ ...zoneA, restrictionPolicy: 'NONE' }));
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();
  rerender(renderPanel(zoneA));
  await screen.findByRole('button', { name: 'Refresh access' });
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();

  // 5) 401 refresh scrubs state without showing cleared notice or personal name
  await user.click(screen.getByRole('button', { name: 'Refresh access' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByTestId('camera-zone-selection-cleared')).toBeNull();
  expect(screen.queryByText(/Le Minh Chau/)).toBeNull();
});

it('guides a first-time manager with direct next actions, visible target scope, and single non-duplicate links across contractor setup and pending assignment review (EN/VI)', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  const base = {
    zones: [
      { id: 'zone-a', name: 'Assembly' },
      { id: 'zone-b', name: 'Welding' },
    ],
    workers: [{ id: 'w-1', name: 'An', contractorId: 'c-1', faceRegistered: true }],
    participations: [{ id: 'p-1', contractorId: 'c-1', name: 'Alpha Builder', ...dates }],
    workerPermissions: [],
  };

  // 1) Missing contractor Zone permission -> direct manager guidance naming contractor, visible target scope, single link (no duplicate nav)
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    ...base,
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    contractorPermissions: [],
    assignments: [],
  });
  mount({ ...zone, id: 'zone-a', code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w-1');

  const contractorNext = screen.getByTestId('camera-zone-next-action');
  expect(contractorNext.textContent).toContain('Alpha Builder');
  expect(contractorNext.textContent).not.toMatch(/The Site Manager must/i);
  const contractorTarget = screen.getByTestId('camera-zone-action-target');
  expect(contractorTarget.className).not.toContain('sr-only');
  expect(contractorTarget.textContent).toBe('Target: Assembly (ZA-01) · An');
  const contractorLinks = screen.getAllByRole('link');
  expect(contractorLinks).toHaveLength(1);
  expect(contractorLinks[0]?.textContent).toContain('Set up contractor access');
  expect(contractorLinks[0]?.getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w-1',
  );

  // Vietnamese parity for contractor setup
  await i18n.changeLanguage('vi');
  expect(contractorNext.textContent).toContain('Alpha Builder');
  expect(contractorNext.textContent).not.toMatch(/Quản lý công trường cần/i);
  expect(contractorNext.textContent).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b|\bUUID\b/i);
  expect(screen.getByTestId('camera-zone-action-target').className).not.toContain('sr-only');
  await i18n.changeLanguage('en');

  // 2) PENDING assignment -> Site Manager sees actionable approval copy (not "Waiting for Site Manager"), step 2 highlighted, visible target, single Review assignments link
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    ...base,
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    contractorPermissions: [
      { id: 'cp-1', zoneId: 'zone-a', siteContractorId: 'p-1', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a-pending',
        workerId: 'w-1',
        workerName: 'An',
        siteContractorId: 'p-1',
        status: 'PENDING',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
  });
  mount({ ...zone, id: 'zone-a', code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w-1');

  const reviewNext = screen.getByTestId('camera-zone-next-action');
  expect(reviewNext.textContent).toContain('Your action');
  expect(reviewNext.textContent).not.toMatch(/Waiting for the Site Manager/i);
  expect(reviewNext.textContent).toMatch(/Approve or reject this site assignment/i);
  const reviewTarget = screen.getByTestId('camera-zone-action-target');
  expect(reviewTarget.className).not.toContain('sr-only');
  expect(reviewTarget.textContent).toBe('Target: Assembly (ZA-01) · An');
  const reviewLinks = screen.getAllByRole('link');
  expect(reviewLinks).toHaveLength(1);
  expect(reviewLinks[0]?.textContent).toContain('Review assignments');
  expect(reviewLinks[0]?.getAttribute('data-action-priority')).toBe('primary');
  expect(reviewLinks[0]?.getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w-1',
  );
  const reqItems = within(screen.getByRole('list', { name: 'Access requirements' })).getAllByRole(
    'listitem',
  );
  expect(reqItems[1]?.getAttribute('aria-current')).toBe('step');
  expect(reqItems[1]?.textContent).toContain('Awaiting review');

  await i18n.changeLanguage('vi');
  expect(reviewNext.textContent).toContain('Bạn có thể thực hiện');
  expect(reviewNext.textContent).not.toMatch(/Đang chờ quản lý công trường/i);
  expect(reviewNext.textContent).toMatch(/Xem xét và duyệt phân công/i);
  expect(reviewNext.textContent).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b|\bUUID\b/i);
  await i18n.changeLanguage('en');

  // 3) SAFETY_REVIEWED assignment for Contractor Representative (non-manager) -> keeps Site Manager owner + waiting copy + single secondary Manage link
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    ...base,
    canReviewAssignments: false,
    canGrantContractorZones: false,
    canGrantWorkerZones: true,
    contractorPermissions: [
      { id: 'cp-1', zoneId: 'zone-a', siteContractorId: 'p-1', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a-reviewed',
        workerId: 'w-1',
        workerName: 'An',
        siteContractorId: 'p-1',
        status: 'SAFETY_REVIEWED',
        version: 2,
        reviewNote: null,
        ...dates,
      },
    ],
  });
  mount({ ...zone, id: 'zone-a', code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w-1');

  const repReviewNext = screen.getByTestId('camera-zone-next-action');
  expect(repReviewNext.textContent).toContain('Site Manager action');
  expect(repReviewNext.textContent).toMatch(/Waiting for the Site Manager/i);
  const repLinks = screen.getAllByRole('link');
  expect(repLinks).toHaveLength(1);
  expect(repLinks[0]?.textContent).toContain('Manage access permissions');
  expect(repLinks[0]?.getAttribute('data-action-priority')).toBe('secondary');
  expect(screen.getByTestId('camera-zone-action-target').className).not.toContain('sr-only');
});

it('keeps ready target scope visible, resets selected worker on Zone switch without leaking scope, and fails closed on blank Zone ID', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };
  vi.mocked(client.accessSetup).mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [
      { id: 'zone-a', name: 'Assembly' },
      { id: 'zone-b', name: 'Welding' },
    ],
    workers: [{ id: 'w-1', name: 'An', contractorId: 'c-1', faceRegistered: true }],
    participations: [{ id: 'p-1', contractorId: 'c-1', name: 'Alpha Builder', ...dates }],
    contractorPermissions: [
      { id: 'cp-a', zoneId: 'zone-a', siteContractorId: 'p-1', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a-1',
        workerId: 'w-1',
        workerName: 'An',
        siteContractorId: 'p-1',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [
      {
        id: 'wp-a',
        workerAssignmentId: 'a-1',
        contractorZonePermissionId: 'cp-a',
        revokedAt: null,
        ...dates,
      },
    ],
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onSaved = vi.fn();
  function RouteProbe() {
    const location = useLocation();
    return <output data-testid="permission-route">{location.pathname + location.search}</output>;
  }
  const renderPanel = (currentZone: ZoneResponse) => (
    <MemoryRouter>
      <RouteProbe />
      <QueryClientProvider client={queryClient}>
        <CameraZonePolicyPanel
          client={client}
          token="token"
          credentialNonce={1}
          siteId="site-a"
          zone={currentZone}
          disabled={false}
          onSaved={onSaved}
        />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const zoneA: ZoneResponse = {
    ...zone,
    id: 'zone-a',
    code: 'ZA-01',
    name: 'Assembly',
    restrictionPolicy: 'AUTHORIZATION_REQUIRED',
  };
  const zoneB: ZoneResponse = {
    ...zone,
    id: 'zone-b',
    code: 'ZB-02',
    name: 'Welding',
    restrictionPolicy: 'AUTHORIZATION_REQUIRED',
  };

  const { rerender } = render(renderPanel(zoneA));
  await user.selectOptions(await screen.findByRole('combobox'), 'w-1');

  // Ready state keeps target scope visible with a single Manage link
  const readyTarget = screen.getByTestId('camera-zone-action-target');
  expect(readyTarget.className).not.toContain('sr-only');
  expect(readyTarget.textContent).toBe('Target: Assembly (ZA-01) · An');
  expect(screen.getAllByRole('link')).toHaveLength(1);

  await user.click(screen.getByRole('link'));
  expect(screen.getByTestId('permission-route').textContent).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w-1',
  );

  // Switching to Zone B resets selected worker and scopes the single link strictly to Zone B without stale workerId
  rerender(renderPanel(zoneB));
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('');
  expect(screen.getByTestId('camera-zone-action-target').textContent).toBe(
    'Target: Welding (ZB-02)',
  );
  const zoneBLinks = screen.getAllByRole('link');
  expect(zoneBLinks).toHaveLength(1);
  expect(zoneBLinks[0]?.getAttribute('href')).toBe('/zone-permissions?siteId=site-a&zoneId=zone-b');

  // Blank Zone ID fails closed: no API call, no links, Edit disabled
  cleanup();
  vi.mocked(client.accessSetup).mockClear();
  mount({ ...zone, id: '   ', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  expect(client.accessSetup).not.toHaveBeenCalled();
  expect(screen.queryByRole('link')).toBeNull();
  expect(
    (screen.getByRole('button', { name: 'Edit access policy' }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

it('separates Face enrollment from server-backed Zone permission on the selected worker, blocks Grant worker access on mismatched participation IDs, and allows selecting Face-enrolled granted workers directly (EN/VI)', async () => {
  const user = userEvent.setup();
  const dates = { validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z' };

  // 1) Mismatched siteContractorId: p-1 has contractor Zone permission, p-2 has APPROVED assignment for An
  //    Server cannot link them -> must NOT suggest "Grant worker access" (must keep step 1 / contractor access)
  //    AND must explicitly distinguish Face enrollment from server-backed Zone permission in EN and VI.
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: 'zone-a', name: 'Assembly' }],
    workers: [{ id: 'w-an', name: 'An', contractorId: 'c-1', faceRegistered: true }],
    participations: [
      { id: 'p-1', contractorId: 'c-1', name: 'Alpha Builder', ...dates },
      { id: 'p-2', contractorId: 'c-1', name: 'Alpha Builder', ...dates },
    ],
    contractorPermissions: [
      { id: 'cp-p1', zoneId: 'zone-a', siteContractorId: 'p-1', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a-p2',
        workerId: 'w-an',
        workerName: 'An',
        siteContractorId: 'p-2',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [],
  });

  mount({ ...zone, id: 'zone-a', code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  await user.selectOptions(await screen.findByRole('combobox'), 'w-an');

  const factsNoAccess = screen.getByTestId('camera-zone-worker-status-facts');
  expect(factsNoAccess.textContent).toMatch(/does not grant Zone access/i);
  expect(screen.getByText('No active permission')).toBeTruthy();

  const mismatchNext = screen.getByTestId('camera-zone-next-action');
  expect(mismatchNext.textContent).not.toMatch(/can grant individual access/i);
  expect(mismatchNext.textContent).toMatch(/same contractor participation/i);
  const mismatchLinks = screen.getAllByRole('link');
  expect(mismatchLinks).toHaveLength(1);
  expect(mismatchLinks[0]?.textContent).toContain('Set up contractor access');
  expect(mismatchLinks[0]?.getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w-an',
  );
  const mismatchReqItems = within(
    screen.getByRole('list', { name: 'Access requirements' }),
  ).getAllByRole('listitem');
  expect(mismatchReqItems[0]?.getAttribute('aria-current')).toBe('step');

  await i18n.changeLanguage('vi');
  expect(screen.getByTestId('camera-zone-worker-status-facts').textContent).toMatch(
    /không tự cấp quyền vào khu vực/i,
  );
  expect(screen.getByText('Chưa có quyền còn hiệu lực')).toBeTruthy();
  expect(screen.getByTestId('camera-zone-next-action').textContent).toMatch(
    /cùng hồ sơ tham gia của nhà thầu/i,
  );
  expect(screen.getByTestId('camera-zone-worker-status-facts').textContent).not.toMatch(
    /\bworker\b|\bBackend\b|\bv2\b|\bUUID\b/i,
  );
  await i18n.changeLanguage('en');

  // 2) Granted list discoverability: clicking a Face-enrolled granted worker selects them into the
  //    server-backed detail card (preserving Site/Zone/Worker scope), while non-Face granted workers stay non-selectable
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: 'zone-a', name: 'Assembly' }],
    workers: [
      { id: 'w-an', name: 'An', contractorId: 'c-1', faceRegistered: true },
      { id: 'w-binh', name: 'Binh', contractorId: 'c-1', faceRegistered: false },
    ],
    participations: [{ id: 'p-1', contractorId: 'c-1', name: 'Alpha Builder', ...dates }],
    contractorPermissions: [
      { id: 'cp-1', zoneId: 'zone-a', siteContractorId: 'p-1', revokedAt: null, ...dates },
    ],
    assignments: [
      {
        id: 'a-an',
        workerId: 'w-an',
        workerName: 'An',
        siteContractorId: 'p-1',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
      {
        id: 'a-binh',
        workerId: 'w-binh',
        workerName: 'Binh',
        siteContractorId: 'p-1',
        status: 'APPROVED',
        version: 1,
        reviewNote: null,
        ...dates,
      },
    ],
    workerPermissions: [
      {
        id: 'wp-an',
        workerAssignmentId: 'a-an',
        contractorZonePermissionId: 'cp-1',
        revokedAt: null,
        ...dates,
      },
      {
        id: 'wp-binh',
        workerAssignmentId: 'a-binh',
        contractorZonePermissionId: 'cp-1',
        revokedAt: null,
        ...dates,
      },
    ],
  });

  mount({ ...zone, id: 'zone-a', code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const grantedList = await screen.findByRole('list', {
    name: 'Workers with active permissions (2)',
  });
  const anBtn = within(grantedList).getByRole('button', { name: 'An' });
  expect(within(grantedList).queryByRole('button', { name: /Binh/ })).toBeNull();
  await user.click(anBtn);

  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('w-an');
  const factsActive = screen.getByTestId('camera-zone-worker-status-facts');
  expect(factsActive.textContent).toMatch(/does not grant Zone access/i);
  expect(factsActive.textContent).toMatch(/verified by the server/i);
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a&workerId=w-an',
  );

  // 3) No Face enrollments yet: copy explicitly notes Face enrollment is separate and permissions remain manageable
  cleanup();
  vi.mocked(client.accessSetup).mockResolvedValueOnce({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: 'zone-a', name: 'Assembly' }],
    workers: [{ id: 'w-binh', name: 'Binh', contractorId: 'c-1', faceRegistered: false }],
    participations: [],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, id: 'zone-a', code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  expect(
    await screen.findByText(/Face enrollment is separate — you can still manage Zone permissions/i),
  ).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a',
  );
});

it('keeps the selected worker picker full-width below sm breakpoint so names do not truncate beside Clear selection on mobile', async () => {
  const user = userEvent.setup();
  vi.mocked(client.accessSetup).mockResolvedValue({
    canReviewAssignments: true,
    canGrantContractorZones: true,
    canGrantWorkerZones: false,
    zones: [{ id: 'zone-a', name: 'Assembly' }],
    workers: [{ id: 'w-1', name: 'Tran Minh', contractorId: 'c-1', faceRegistered: true }],
    participations: [
      {
        id: 'p-1',
        contractorId: 'c-1',
        name: 'Apex Steel Contractors',
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2099-01-01T00:00:00Z',
      },
    ],
    contractorPermissions: [],
    assignments: [],
    workerPermissions: [],
  });
  mount({ ...zone, id: 'zone-a', code: 'ZA-01', restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
  const select = await screen.findByRole('combobox');
  await user.selectOptions(select, 'w-1');
  const clearBtn = screen.getByTestId('camera-zone-clear-worker');
  const pickerGrid = clearBtn.parentElement;
  expect(pickerGrid).not.toBeNull();
  const classes = (pickerGrid?.className ?? '').split(/\s+/);
  expect(classes).toContain('sm:grid-cols-[minmax(0,1fr)_auto]');
  expect(classes).not.toContain('grid-cols-[minmax(0,1fr)_auto]');
});

it.each([
  ['zone-a', null, true],
  ['zone-b', null, false],
  ['zone-a', '2020-12-01T00:00:00Z', false],
] as const)(
  'reports only expired individual access for this zone and worker (%s, %s)',
  async (zoneId, revokedAt, expired) => {
    mockPermission(zoneId, revokedAt, undefined, '2021-01-01T00:00:00Z');
    mount({ ...zone, restrictionPolicy: 'AUTHORIZATION_REQUIRED' });
    await userEvent.setup().selectOptions(await screen.findByRole('combobox'), 'w');
    const status = screen.getByRole('status').textContent;
    expect(status).toContain('No active permission');
    expect(status?.includes('Individual access expired')).toBe(expired);
  },
);

it('previews face-registered site workers right inside the Edit access policy dialog when Requires permission is selected (EN/VI)', async () => {
  const user = userEvent.setup();
  mount({ ...zone, restrictionPolicy: 'NONE' });

  await user.click(screen.getByRole('button', { name: 'Edit access policy' }));
  expect(screen.queryByTestId('camera-zone-dialog-enrolled-preview')).toBeNull();
  expect(client.accessSetup).not.toHaveBeenCalled();

  await user.click(screen.getByRole('radio', { name: 'Requires permission' }));
  const preview = await screen.findByTestId('camera-zone-dialog-enrolled-preview');
  expect(await within(preview).findByText('An')).toBeTruthy();
  expect(within(preview).queryByText('Binh')).toBeNull();
  expect(within(preview).getByText('Not granted')).toBeTruthy();
  expect(within(preview).queryByRole('combobox')).toBeNull();
  expect(within(preview).queryByRole('link')).toBeNull();

  await i18n.changeLanguage('vi');
  expect(preview.textContent).toContain('Công nhân đã đăng ký khuôn mặt tại công trường (1)');
  expect(preview.textContent).toContain('Chưa cấp quyền');
});
