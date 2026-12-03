// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmartSiteManagementClient, type ChecklistDetailResponse } from '@smartsite/api-client';
import { SafetyChecklistsView } from './SafetyChecklistsView';
import { translate as tr } from '../../i18n';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function setup() {
  const client = new SmartSiteManagementClient('http://local');
  vi.spyOn(client, 'listSafetyAssignees').mockResolvedValue({ items: [], total: 0 });
  return {
    client,
    apiUrl: 'http://local',
    token: 'token',
    scope: 'scope',
    siteId: 'site',
    user: {
      id: 'safety',
      username: 'safety',
      displayName: 'Safety',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
    },
  };
}
function mount(children: React.ReactNode) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>,
  );
}
it.each(['SITE_MANAGER', 'SAFETY_OFFICER'] as const)(
  '%s assigns safety work through checklists without a legacy-task entry point',
  async (role) => {
    const p = setup();
    vi.spyOn(p.client, 'listSafetyChecklists').mockResolvedValue({ items: [], total: 0 });
    mount(
      <SafetyChecklistsView
        {...p}
        user={{ ...p.user, roleAssignments: [{ role, siteId: p.siteId }] }}
        active
        onDraftConsumed={() => {}}
        onIncident={() => {}}
      />,
    );
    await screen.findByRole('button', { name: tr('safety_workspace.new_checklist') });
    expect(screen.queryByRole('link', { name: /Legacy tasks|Nhiệm vụ cũ/i })).toBeNull();
    expect(document.querySelector('a[href*="tab=tasks"]')).toBeNull();
  },
);
it('shows the contractor failed finding in the recorded report and separates criteria and history', async () => {
  const p = setup();
  const row: ChecklistDetailResponse = {
    id: 'one',
    siteId: 'site',
    contractorId: 'contractor',
    contractorName: 'Contractor',
    teamId: 'team',
    teamName: 'Crew',
    zoneId: 'zone',
    zoneName: 'Zone',
    assignedTo: 'rep',
    assignedToName: 'Representative',
    assignedBy: 'safety',
    assignedByName: 'Safety',
    description: 'Check protection',
    status: 'ACCEPTED',
    version: 2,
    startsAt: '2026-11-28T01:00:00Z',
    endsAt: '2026-11-28T09:00:00Z',
    createdAt: '2026-11-28T00:00:00Z',
    updatedAt: '2026-11-28T02:00:00Z',
    items: [{ id: 'item', position: 0, text: 'Check helmet', evidenceRequired: true }],
    submissions: [
      {
        id: 'report',
        submittedBy: 'rep',
        submittedByName: 'Representative',
        submittedAt: '2026-11-28T01:00:00Z',
        status: 'ACCEPTED',
        reviewedBy: 'safety',
        reviewedByName: 'Safety',
        reviewedAt: '2026-11-28T02:00:00Z',
        reviewNote: 'Recorded issue',
        results: [
          {
            id: 'result',
            itemId: 'item',
            answer: 'FAIL',
            note: 'Helmet missing',
            evidence: [],
            incidentId: null,
          },
        ],
      },
    ],
    audit: [],
  };
  const second = { ...row, id: 'two', description: 'Second checklist' };
  vi.spyOn(p.client, 'listSafetyChecklists').mockResolvedValue({ items: [row, second], total: 2 });
  vi.spyOn(p.client, 'getSafetyChecklist').mockImplementation(async (_token, _site, id) =>
    id === 'two' ? second : row,
  );
  mount(
    <SafetyChecklistsView
      {...p}
      active
      initialChecklistId="one"
      onDraftConsumed={() => {}}
      onIncident={() => {}}
    />,
  );
  const reportTab = await screen.findByRole('tab', { name: tr('safetyUi.checklistReports') });
  expect(reportTab.getAttribute('aria-selected')).toBe('true');
  const panel = screen.getByRole('tabpanel');
  expect(within(panel).getByText('Helmet missing')).toBeTruthy();
  expect(within(panel).getByText(tr('safetyUi.contractorReported'))).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: tr('safetyUi.checklistInfo') }));
  expect(screen.queryByText('Helmet missing')).toBeNull();
  expect(within(screen.getByRole('tabpanel')).getByText('Check helmet')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: tr('safetyUi.history') }));
  expect(screen.queryByText('Check helmet')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Second checklist/ }));
  await screen.findByRole('heading', { name: 'Second checklist' });
  fireEvent.click(screen.getByRole('button', { name: /Check protection/ }));
  await screen.findByRole('heading', { name: 'Check protection' });
  expect(
    screen
      .getByRole('tab', { name: tr('safetyUi.checklistReports') })
      .getAttribute('aria-selected'),
  ).toBe('true');
});
