// @vitest-environment jsdom
import { beforeEach } from 'vitest';
import { mockGateCatalog } from '../test-gate-catalog';
beforeEach(mockGateCatalog);
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient } from '@smartsite/api-client';
import type { VisitResponse } from '@smartsite/contracts';
import { VisitorRegistrationView } from './VisitorRegistrationView';
import i18n from '../../../i18n';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

it('routes a representative group registration to the selected site and shows QR only after approval', async () => {
  await i18n.changeLanguage('en');
  // Fixture typing does not need a timer tick between every character on Windows.
  const user = userEvent.setup({ delay: null });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const visit: VisitResponse = {
    id: 'b81a5d44-4ea7-4932-b87d-27e3a42e7f75',
    siteId: 'site-beta',
    visitorName: 'Synthetic representative',
    company: '',
    contact: 'synthetic@example.test',
    hostName: 'Synthetic host',
    purpose: 'Tour',
    targetArea: 'Office',
    groupSize: 20,
    gateId: 'a1000000-0000-4000-8000-000000000001',
    validFrom: new Date().toISOString(),
    validUntil: new Date(Date.now() + 3600_000).toISOString(),
    status: 'PENDING',
    enteredCount: 0,
    exitedCount: 0,
    createdAt: new Date().toISOString(),
    decidedByUserId: null,
  };
  vi.spyOn(SmartSiteManagementClient.prototype, 'listVisitorSites').mockResolvedValue({
    items: [
      { id: 'site-alpha', code: 'A', name: 'Alpha' },
      { id: 'site-beta', code: 'B', name: 'Beta' },
    ],
  });
  const register = vi
    .spyOn(SmartSiteManagementClient.prototype, 'registerVisit')
    .mockResolvedValue(visit);
  vi.spyOn(SmartSiteManagementClient.prototype, 'listVisitorZones').mockResolvedValue({
    items: [{ id: 'zone-beta', name: 'Beta office' }],
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listVisitorManagers').mockResolvedValue({
    items: [{ id: 'manager-beta', displayName: 'Synthetic host' }],
  });
  const lookup = vi
    .spyOn(SmartSiteManagementClient.prototype, 'getVisitorPass')
    .mockResolvedValue({ visit, pass: null });
  render(
    <QueryClientProvider client={queryClient}>
      <VisitorRegistrationView apiUrl="https://api.example.test" onBack={vi.fn()} />
    </QueryClientProvider>,
  );
  await screen.findByRole('option', { name: 'Beta' });
  await user.selectOptions(screen.getByLabelText('Registration Site'), 'site-beta');
  await user.type(screen.getByLabelText('Representative Full Name'), visit.visitorName);
  await user.type(screen.getByLabelText('Contact Phone / Email'), visit.contact);
  await user.type(screen.getByLabelText('Email for QR delivery'), 'synthetic@example.test');
  await screen.findByRole('option', { name: 'Synthetic host' });
  await user.selectOptions(screen.getByLabelText('Host Contact at Site'), 'manager-beta');
  await user.type(screen.getByLabelText('Visit Purpose'), visit.purpose);
  expect(screen.queryByLabelText('Target Visit Area')).toBeNull();
  await user.click(await screen.findByLabelText('Beta office'));
  await user.clear(screen.getByLabelText('Total Visitors (Headcount)'));
  await user.type(screen.getByLabelText('Total Visitors (Headcount)'), '2');
  for (let i = 1; i <= 2; i++) {
    await user.type(screen.getByLabelText(`Full name — visitor ${i}`), `Synthetic visitor ${i}`);
    await user.type(
      screen.getByLabelText(`Citizen ID — visitor ${i}`),
      String(i).padStart(12, '0'),
    );
  }
  await user.click(screen.getByRole('button', { name: 'Submit for Site Manager Approval' }));
  await screen.findByText('Status: Pending Site Manager Approval');
  expect(register).toHaveBeenCalledWith(
    'site-beta',
    expect.objectContaining({
      groupSize: 2,
      email: 'synthetic@example.test',
      members: [
        { fullName: 'Synthetic visitor 1', identityNumber: '000000000001' },
        { fullName: 'Synthetic visitor 2', identityNumber: '000000000002' },
      ],
      visitorName: visit.visitorName,
      siteManagerId: 'manager-beta',
      targetArea: 'Beta office',
      zoneIds: ['zone-beta'],
    }),
  );
  expect(screen.queryByTitle('SmartSite access QR')).toBeNull();
  const reference = screen.getByLabelText('Visitor Pass Tracking Link') as HTMLInputElement;
  expect(reference.value).toContain(`#visitor-pass=${visit.id}.`);
  lookup.mockResolvedValue({
    visit: { ...visit, status: 'APPROVED' },
    pass: {
      token: 'SSQ-' + 'a'.repeat(64),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
  });
  await user.click(screen.getByRole('button', { name: 'Check Status / Refresh QR' }));
  await waitFor(() => expect(screen.getByTitle('SmartSite access QR')).toBeTruthy());
  const svg = screen.getByRole('img', { name: 'SmartSite access QR' });
  const exportedSvg = new DOMParser().parseFromString(svg.outerHTML, 'image/svg+xml');
  expect(exportedSvg.documentElement.namespaceURI).toBe('http://www.w3.org/2000/svg');
  queryClient.clear();
});
