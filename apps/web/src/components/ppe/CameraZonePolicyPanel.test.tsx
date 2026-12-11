// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmartSiteManagementClient, type ZoneResponse } from '@smartsite/api-client';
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
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function mount(selected = zone, disabled = false) {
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
        token="token"
        siteId="site-a"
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
  expect(screen.getByRole('link', { name: 'Manage access permissions' }).getAttribute('href')).toBe(
    '/zone-permissions?siteId=site-a&zoneId=zone-a',
  );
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
  await user.click(screen.getByRole('radio', { name: 'Prohibited for everyone' }));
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
  await user.click(screen.getByRole('button', { name: 'Save access policy' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith('token', 'site-a', {
      name: 'Controlled assembly',
      type: 'RESTRICTED',
      restrictionPolicy: 'AUTHORIZATION_REQUIRED',
      requiredPpe: [],
    }),
  );
});
