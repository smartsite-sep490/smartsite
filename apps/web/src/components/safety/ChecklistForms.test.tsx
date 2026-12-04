// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmartSiteManagementClient } from '@smartsite/api-client';
import { CreateChecklistForm, ReportChecklistForm } from './ChecklistForms';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mountCreate(
  zones = ['zone'],
  assignees = ['rep'],
  windows = 1,
  grantUntil = '2027-01-01T00:00:00Z',
) {
  const client = new SmartSiteManagementClient('http://local');
  const team = {
    id: 'team',
    name: 'Crew',
    contractorId: 'contractor',
    contractorName: 'Contractor',
    description: '',
    isActive: true,
  };
  const workWindows = Array.from({ length: windows }, (_, i) => ({
    shiftName: 'Shift ' + i,
    startsAt: `2026-10-20T0${i + 1}:00:00Z`,
    endsAt: `2026-10-20T0${i + 2}:00:00Z`,
  }));
  vi.spyOn(client, 'listSafetyContractors').mockResolvedValue({
    items: [{ id: 'contractor', name: 'Contractor' }],
    total: 1,
  });
  vi.spyOn(client, 'getSafetyTeamOptions').mockResolvedValue({ items: [team], total: 1 });
  vi.spyOn(client, 'listSafetyAssignees').mockResolvedValue({
    items: assignees.map((id) => ({ id, displayName: id })),
    total: assignees.length,
  });
  vi.spyOn(client, 'getSafetyTeam').mockResolvedValue({
    ...team,
    workerCount: 0,
    scheduledWorkerCount: 0,
    date: '2026-10-20',
    timezone: 'UTC',
    workers: { items: [], total: 0 },
    zones: zones.map((id) => ({
      id,
      name: id,
      code: id,
      validFrom: '2026-01-01T00:00:00Z',
      validUntil: grantUntil,
    })),
    cameras: [],
    workWindows,
  });
  const submit = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CreateChecklistForm
        client={client}
        apiUrl="http://local"
        token="token"
        scope="scope"
        siteId="site"
        user={{
          id: 'safety',
          username: 'safety',
          displayName: 'Safety',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: 'site' }],
        }}
        draft={{ teamId: 'team', day: '2026-10-20' }}
        pending={false}
        onSubmit={submit}
      />
    </QueryClientProvider>,
  );
  return { submit, client, workWindows };
}

it('prefills only the single eligible zone and assignee, leaving the reference shift optional', async () => {
  const { submit, workWindows } = mountCreate();
  await screen.findByRole('option', { name: 'rep' });
  await waitFor(() =>
    expect((screen.getByLabelText('Zone') as HTMLSelectElement).value).toBe('zone'),
  );
  expect((screen.getByLabelText('Assignee') as HTMLSelectElement).value).toBe('rep');
  expect(screen.getByLabelText('Related shift')).toHaveProperty('value', '');
  fireEvent.change(screen.getByLabelText('Related shift'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Report due'), { target: { value: '2026-10-20T17:00' } });
  fireEvent.change(screen.getByLabelText('Work description'), { target: { value: 'Paint wall' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Assign checklist' }).closest('form')!);
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      teamId: 'team',
      zoneId: 'zone',
      assignedTo: 'rep',
      inspectionDate: '2026-10-20',
      reportDueAt: new Date('2026-10-20T17:00').toISOString(),
      startsAt: workWindows[0]!.startsAt,
    }),
  );
});

it.each([0, 2])('does not guess from %i zones or assignees', async (count) => {
  mountCreate(
    Array.from({ length: count }, (_, i) => 'zone' + i),
    Array.from({ length: count }, (_, i) => 'rep' + i),
    2,
  );
  await waitFor(() =>
    expect((screen.getByLabelText('Team') as HTMLSelectElement).value).toBe('team'),
  );
  expect((screen.getByLabelText('Zone') as HTMLSelectElement).value).toBe('');
  expect((screen.getByLabelText('Assignee') as HTMLSelectElement).value).toBe('');
  expect((screen.getByLabelText('Related shift') as HTMLSelectElement).value).toBe('');
});

it('switching a template does not overwrite edited criteria until replacement is confirmed', async () => {
  mountCreate();
  fireEvent.change(screen.getByLabelText('Criterion 1'), {
    target: { value: 'Inspect paint tools' },
  });
  fireEvent.change(screen.getByLabelText('Suggested checklist'), {
    target: { value: 'ELECTRICAL' },
  });
  expect((screen.getByLabelText('Criterion 1') as HTMLTextAreaElement).value).toBe(
    'Inspect paint tools',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Apply template' }));
  expect((screen.getByLabelText('Criterion 1') as HTMLTextAreaElement).value).toBe(
    'Inspect paint tools',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Replace criteria' }));
  expect((screen.getByLabelText('Criterion 1') as HTMLTextAreaElement).value).not.toBe(
    'Inspect paint tools',
  );
});

it('shows a missing reporting deadline at its field and focuses it without losing other values', async () => {
  const { submit } = mountCreate();
  await screen.findByRole('option', { name: 'rep' });
  fireEvent.change(screen.getByLabelText('Work description'), { target: { value: 'Prepare PPE' } });
  fireEvent.submit(screen.getByLabelText('Report due').closest('form')!);
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Report due').getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(screen.getByLabelText('Report due'));
  fireEvent.change(screen.getByLabelText('Report due'), { target: { value: '2026-10-20T17:00' } });
  expect(screen.getByLabelText('Report due').getAttribute('aria-invalid')).toBeNull();
  expect(screen.getByLabelText('Work description')).toHaveProperty('value', 'Prepare PPE');
});

it('marks the Zone when its grant does not cover the selected reference shift', async () => {
  const { submit } = mountCreate(['zone'], ['rep'], 1, '2026-10-20T01:30:00Z');
  await screen.findByRole('option', { name: 'rep' });
  fireEvent.change(screen.getByLabelText('Work description'), { target: { value: 'Prepare PPE' } });
  fireEvent.change(screen.getByLabelText('Related shift'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Report due'), { target: { value: '2026-10-20T17:00' } });
  fireEvent.submit(screen.getByLabelText('Report due').closest('form')!);
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Zone').getAttribute('aria-invalid')).toBe('true');
});

it('assigns an inspection date and deadline even when the team has no scheduled workers', async () => {
  const { submit } = mountCreate(['zone'], ['rep'], 0);
  await screen.findByRole('option', { name: 'rep' });
  fireEvent.change(screen.getByLabelText('Work description'), { target: { value: 'Prepare PPE' } });
  fireEvent.change(screen.getByLabelText('Report due'), { target: { value: '2026-10-20T17:00' } });
  fireEvent.submit(screen.getByLabelText('Report due').closest('form')!);
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ inspectionDate: '2026-10-20', startsAt: null, endsAt: null }),
  );
});

it('shows missing Pass evidence at its criterion and clears it after a valid attachment', () => {
  const submit = vi.fn();
  render(
    <ReportChecklistForm
      items={[{ id: 'item', position: 0, text: 'Tools', evidenceRequired: true }]}
      pending={false}
      onSubmit={submit}
    />,
  );
  fireEvent.change(screen.getByLabelText('Result: Tools'), { target: { value: 'PASS' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Submit checklist' }).closest('form')!);
  expect(submit).not.toHaveBeenCalled();
  const evidence = screen.getByLabelText('Evidence: Tools');
  expect(evidence.getAttribute('aria-invalid')).toBe('true');
  fireEvent.change(evidence, {
    target: { files: [new File(['proof'], 'proof.pdf', { type: 'application/pdf' })] },
  });
  expect(evidence.getAttribute('aria-invalid')).toBeNull();
});

it('reporting shows progress and only requires explanations and evidence where applicable', () => {
  const submit = vi.fn();
  render(
    <ReportChecklistForm
      items={[{ id: 'item', position: 0, text: 'Tools', evidenceRequired: false }]}
      pending={false}
      onSubmit={submit}
    />,
  );
  expect(screen.getByText('0 / 1 answered')).not.toBeNull();
  expect(screen.queryByLabelText('Notes: Tools')).toBeNull();
  fireEvent.change(screen.getByLabelText('Result: Tools'), { target: { value: 'PASS' } });
  expect(screen.getByText('1 / 1 answered')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  fireEvent.change(screen.getByLabelText('Notes: Tools'), { target: { value: 'Checked' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Submit checklist' }).closest('form')!);
  expect(submit).toHaveBeenCalledWith(
    [{ itemId: 'item', answer: 'PASS', note: 'Checked', fileIndexes: [] }],
    [],
  );
  fireEvent.change(screen.getByLabelText('Result: Tools'), { target: { value: 'FAIL' } });
  expect((screen.getByLabelText('Notes: Tools') as HTMLTextAreaElement).required).toBe(true);
});

it('Manager assigns the shared criteria to Safety without contractor or team', async () => {
  const client = new SmartSiteManagementClient('http://local');
  const zone = {
    id: 'zone',
    siteId: 'site',
    code: 'Z',
    name: 'Storage',
    type: 'STANDARD' as const,
    restrictionPolicy: 'NONE' as const,
    requiredPpe: [],
    configurationLocked: false,
    createdAt: '',
  };
  vi.spyOn(client, 'listZones').mockResolvedValue({ items: [zone], total: 1 });
  const teams = vi.spyOn(client, 'getSafetyTeamOptions');
  const assignees = vi
    .spyOn(client, 'listSafetyAssignees')
    .mockResolvedValue({ items: [{ id: 'safety', displayName: 'Safety A' }], total: 1 });
  const submit = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CreateChecklistForm
        client={client}
        apiUrl="http://local"
        token="token"
        scope="manager"
        siteId="site"
        user={{
          id: 'manager',
          username: 'manager',
          displayName: 'Manager',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site' }],
        }}
        pending={false}
        onSubmit={submit}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole('option', { name: 'Safety A' });
  await waitFor(() => expect(screen.getByLabelText('Zone')).toHaveProperty('value', 'zone'));
  expect(screen.queryByLabelText('Team')).toBeNull();
  expect(screen.queryByLabelText('Related shift')).toBeNull();
  expect(teams).not.toHaveBeenCalled();
  expect(assignees).toHaveBeenCalledWith(
    'token',
    'site',
    'SAFETY_OFFICER',
    expect.anything(),
    expect.anything(),
  );
  fireEvent.change(screen.getByLabelText('Assignee'), { target: { value: 'safety' } });
  fireEvent.change(screen.getByLabelText('Work description'), {
    target: { value: 'Inspect storage' },
  });
  fireEvent.change(screen.getByLabelText('Report due'), { target: { value: '2027-01-01T10:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Assign checklist' }));
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'INTERNAL', assignedTo: 'safety', zoneId: 'zone' }),
  );
  expect(submit.mock.calls[0]![0].teamId).toBeUndefined();
});
