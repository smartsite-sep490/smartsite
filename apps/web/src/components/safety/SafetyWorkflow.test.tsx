// @vitest-environment jsdom
import { BlobImage, ConfirmedAlerts, ResultFields, Assignee, Dialog } from './SafetyWorkflowUi';

import { SafetyAlertsView } from '../alerts/SafetyAlertsView';
import { SafetyInboxScopeContext } from '../safety-episodes/safety-inbox-context';

import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { IncidentView } from './IncidentView';
import { date } from './safety-workflow';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
beforeEach(() => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'safetyServerTime').mockResolvedValue({
    now: new Date().toISOString(),
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listZones').mockResolvedValue({
    items: [],
    total: 0,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const props = {
  client: new SmartSiteManagementClient('http://local'),
  apiUrl: 'http://local',
  token: 'test-token',
  scope: 'scope',
  siteId: 'site',
  user: {
    id: 'security',
    username: 'security',
    displayName: 'Contractor representative',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE' as const, siteId: 'site' }],
  },
};
function mount(child: React.ReactNode) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { ...render(<QueryClientProvider client={cache}>{child}</QueryClientProvider>), cache };
}
it('confirmed alert choices use business labels while preserving internal form IDs', async () => {
  const id = '12345678-1111-4111-8111-111111111111';
  vi.spyOn(props.client, 'listSafetyAlerts').mockResolvedValue({
    items: [
      {
        id,
        siteId: 'site',
        zoneId: null,
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'PPE_HARD_HAT_MISSING',
        status: 'CONFIRMED',
        firstDetectedAt: '2026-11-22T01:00:00Z',
        lastDetectedAt: '2026-11-22T01:00:00Z',
        detectionCount: 1,
        revision: 1,
        createdAt: '',
        updatedAt: '',
      },
    ],
    total: 1,
  });
  mount(
    <form aria-label="Confirmed choices">
      <ConfirmedAlerts p={props} />
    </form>,
  );
  fireEvent.click(await screen.findByRole('checkbox'));
  expect(document.body.textContent).not.toContain(id.slice(0, 8));
  expect(document.body.textContent).not.toContain('PPE_HARD_HAT_MISSING');
  expect(new FormData(screen.getByRole('form') as HTMLFormElement).get('alertIds')).toBe(id);
});
describe('MF08 role screens', () => {
  it('Contractor representative sees own incidents without create controls, and supports retry', async () => {
    vi.spyOn(props.client, 'listIncidents')
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValue({ items: [], total: 0 });
    mount(<IncidentView {...props} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No incidents found.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Create incident' })).toBeNull();
  });
});

const timestamp = '2026-10-02T10:00:00Z';
it.each([true, false])('Resubmits with history (alert source %s)', async (linked) => {
  const action = {
    id: 'action',
    incidentId: 'incident',
    assignedTo: 'security',
    assignedBy: 'safety',
    description: 'Fix barrier',
    dueAt: null,
    status: 'IN_PROGRESS' as const,
    version: 4,
    createdAt: timestamp,
    updatedAt: timestamp,
    submissions: [
      {
        id: 'old',
        correctiveActionId: 'action',
        submittedBy: 'security',
        resultDescription: 'Old result',
        submittedAt: timestamp,
        status: 'REJECTED' as const,
        evidence: null,
        reviewedBy: 'safety',
        reviewedAt: timestamp,
        reviewNote: 'Incomplete',
      },
    ],
  };
  const initial = {
    id: 'incident',
    contractorId: 'contractor',
    responsibilityReason: 'Reviewed',
    responsibilityConfirmedBy: 'safety',
    responsibilityConfirmedAt: timestamp,
    workerIds: [],
    siteId: 'site',
    zoneId: null,
    reportedByName: 'Safety A',
    contractorName: 'Contractor A',
    title: 'Synthetic incident',
    description: 'Hazard',
    severity: 'HIGH' as const,
    status: 'IN_PROGRESS' as const,
    occurredAt: timestamp,
    reportedBy: 'safety',
    closedBy: null,
    closedAt: null,
    version: 5,
    createdAt: timestamp,
    updatedAt: timestamp,
    alerts: linked
      ? [
          {
            id: 'hat',
            siteId: 'site',
            zoneId: null,
            incidentId: 'incident',
            candidateWorkerId: null,
            alertType: 'PPE_VIOLATION' as const,
            candidateSubtype: 'PPE_HARD_HAT_MISSING',
            status: 'CONFIRMED' as const,
            firstDetectedAt: timestamp,
            lastDetectedAt: timestamp,
            detectionCount: 1,
            revision: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ]
      : [],
    actions: [action],
    audit: [],
  };
  const updated = {
    ...initial,
    version: 6,
    actions: [
      {
        ...action,
        status: 'SUBMITTED' as const,
        version: 5,
        submissions: [
          ...action.submissions,
          {
            ...action.submissions[0]!,
            id: 'new',
            resultDescription: 'New result',
            status: 'PENDING' as const,
            reviewedBy: null,
            reviewedAt: null,
            reviewNote: null,
          },
        ],
      },
    ],
  };
  vi.spyOn(props.client, 'listIncidents').mockResolvedValue({ items: [initial], total: 1 });
  vi.spyOn(props.client, 'getIncident').mockResolvedValueOnce(initial).mockResolvedValue(updated);
  const command = vi
    .spyOn(props.client, 'incidentCommand')
    .mockResolvedValue({ resource: updated, replayed: false });
  mount(<IncidentView {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: /Synthetic incident/ }));
  expect(await screen.findByText('Reported by Safety A')).not.toBeNull();
  if (linked) {
    expect(screen.getByRole('tab', { name: 'Handling' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.queryByRole('tab', { name: 'Summary' })).toBeNull();
  } else {
    expect(screen.getByText('Contractor A')).not.toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Handling' }));
  }
  expect(await screen.findByText(/Review: Incomplete/)).not.toBeNull();
  expect(screen.getAllByText(/Fix barrier/)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Report handling outcome' }));
  fireEvent.change(screen.getByLabelText('Result description'), {
    target: { value: 'New result' },
  });
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:result';
      static revokeObjectURL = vi.fn();
    },
  );
  const validPhoto = new File(['photo'], 'result.jpg', { type: 'image/jpeg' });
  const photoInput = screen.getByLabelText('Photo');
  fireEvent.change(photoInput, { target: { files: [validPhoto] } });
  fireEvent.change(photoInput, {
    target: { files: [new File(['pdf'], 'wrong.pdf', { type: 'application/pdf' })] },
  });
  fireEvent.change(photoInput, {
    target: { files: [new File([], 'empty.jpg', { type: 'image/jpeg' })] },
  });
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Report handling outcome' }),
  );
  expect(await screen.findByText('New result')).not.toBeNull();
  expect(screen.getByText('Old result')).not.toBeNull();
  expect(command).toHaveBeenCalledWith(
    'test-token',
    'site',
    'incident',
    'submit',
    expect.objectContaining({
      expectedVersion: 4,
      resultDescription: 'New result',
      commandId: expect.any(String),
    }),
    'action',
    validPhoto,
    expect.anything(),
  );
});
it('Logout cancels MF08 queries and removes sensitive caches before switching account', async () => {
  const login = {
    accessToken: 'security-token',
    tokenType: 'Bearer' as const,
    accessTokenExpiresAt: timestamp,
    refreshTokenExpiresAt: timestamp,
    user: { ...props.user, roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }] },
  };
  vi.spyOn(SmartSiteManagementClient.prototype, 'login').mockResolvedValue(login);
  vi.spyOn(SmartSiteManagementClient.prototype, 'logout').mockResolvedValue(undefined);
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSites').mockResolvedValue({
    items: [{ id: 'site', code: 'A', name: 'A', createdAt: timestamp }],
    total: 1,
  });
  let signal: AbortSignal | undefined;
  let finish: ((value: { items: never[]; total: number }) => void) | undefined;
  vi.spyOn(SmartSiteManagementClient.prototype, 'listIncidents').mockImplementation(
    (_token, _site, _page, options) => {
      signal = options?.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  );
  const { cache } = mount(<SafetyAlertsView apiUrl="http://local" />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'security' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Password123!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Incidents$/ }));
  await waitFor(() => expect(signal).toBeDefined());
  expect(screen.queryByLabelText('Alert type')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Sign out Contractor representative/ }));
  await waitFor(() => expect(signal?.aborted).toBe(true));
  finish?.({ items: [], total: 0 });
  await waitFor(() =>
    expect(
      cache
        .getQueryCache()
        .getAll()
        .filter((q) => q.queryKey[0] === 'safety-workflow'),
    ).toHaveLength(0),
  );
  expect(screen.queryByText('My corrective work')).toBeNull();
});

it('Evidence switches the displayed object URL when the Blob changes', async () => {
  const first = new Blob(['first'], { type: 'image/jpeg' }),
    second = new Blob(['second'], { type: 'image/jpeg' });
  const create = vi.fn((blob: Blob) => (blob === first ? 'blob:first' : 'blob:second'));
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  const view = render(<BlobImage blob={first} alt="Evidence" />);
  expect(screen.getByRole('img').getAttribute('src')).toBe('blob:first');
  view.rerender(<BlobImage blob={second} alt="Evidence" />);
  expect(screen.getByRole('img').getAttribute('src')).toBe('blob:second');
  expect(revoke).toHaveBeenCalledWith('blob:first');
  view.unmount();
  expect(revoke).toHaveBeenCalledWith('blob:second');
  vi.unstubAllGlobals();
});
it('Existing-incident alert picker excludes already linked alerts', async () => {
  const p = {
    ...props,
    user: { ...props.user, roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }] },
  };
  vi.spyOn(props.client, 'listSafetyAlerts').mockResolvedValue({
    items: [
      {
        id: 'linked',
        siteId: 'site',
        zoneId: null,
        incidentId: 'existing',
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'PPE_HARD_HAT_MISSING',
        status: 'CONFIRMED',
        firstDetectedAt: timestamp,
        lastDetectedAt: timestamp,
        detectionCount: 1,
        revision: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ],
    total: 1,
  });
  let chosen: string[] | undefined;
  mount(
    <form
      onSubmit={(e) => {
        e.preventDefault();
        chosen = new FormData(e.currentTarget).getAll('alertIds').map(String);
      }}
    >
      <ConfirmedAlerts p={p} />
      <button>Submit selection</button>
    </form>,
  );
  await screen.findByText(/No unlinked confirmed alert/);
  fireEvent.click(screen.getByRole('button', { name: 'Submit selection' }));
  expect(chosen).toEqual([]);
});
it('Create-from-alert navigation does not carry a hidden Alert into another Site', async () => {
  const officer = {
    ...props.user,
    id: 'safety',
    roleAssignments: [
      { role: 'SAFETY_OFFICER' as const, siteId: 'site' },
      { role: 'SAFETY_OFFICER' as const, siteId: 'other' },
    ],
  };
  vi.spyOn(SmartSiteManagementClient.prototype, 'login').mockResolvedValue({
    accessToken: 'token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: timestamp,
    refreshTokenExpiresAt: timestamp,
    user: officer,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'logout').mockResolvedValue(undefined);
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSites').mockResolvedValue({
    items: [
      { id: 'site', code: 'A', name: 'A', createdAt: timestamp },
      { id: 'other', code: 'B', name: 'B', createdAt: timestamp },
    ],
    total: 2,
  });
  const alert = {
    id: 'alert-a',
    siteId: 'site',
    zoneId: null,
    incidentId: null,
    candidateWorkerId: null,
    alertType: 'PPE_VIOLATION' as const,
    candidateSubtype: 'PPE_HARD_HAT_MISSING',
    status: 'CONFIRMED' as const,
    firstDetectedAt: timestamp,
    lastDetectedAt: timestamp,
    detectionCount: 1,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSafetyAlerts').mockImplementation(
    async (_token, site) => ({
      items: site === 'site' ? [alert] : [],
      total: site === 'site' ? 1 : 0,
    }),
  );
  vi.spyOn(SmartSiteManagementClient.prototype, 'getSafetyAlert').mockResolvedValue({
    ...alert,
    detections: [],
    detectionsTotal: 0,
    reviews: [],
    reviewsTotal: 0,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listIncidents').mockResolvedValue({
    items: [],
    total: 0,
  });
  const create = vi
    .spyOn(SmartSiteManagementClient.prototype, 'createIncident')
    .mockRejectedValue(new ApiError('network', 'Simulated response loss'));
  mount(<SafetyAlertsView apiUrl="http://local" />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'safety' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Password123!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Alerts' }).hasAttribute('disabled')).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Alerts' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Create incident from alert' }));
  fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'other' } });
  await screen.findByText('No incidents found.');
  fireEvent.click(screen.getByRole('button', { name: 'New incident' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Manual B' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Manual description' },
  });
  await screen.findByLabelText('Occurred at');
  fireEvent.click(screen.getByRole('button', { name: 'Create incident' }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0]?.[1]).toBe('other');
  expect(create.mock.calls[0]?.[2].alertIds).toEqual([]);
});
it('Result photo preview rejects oversized files and Remove photo clears the submitted file', () => {
  const create = vi.fn(() => 'blob:preview'),
    revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  let submitted: FormData | undefined;
  render(
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submitted = new FormData(e.currentTarget);
      }}
    >
      <ResultFields />
      <button>Send</button>
    </form>,
  );
  const input = screen.getByLabelText('Photo');
  fireEvent.change(input, {
    target: { files: [new File(['abc'], 'result.jpg', { type: 'image/jpeg' })] },
  });
  expect(screen.getByRole('img', { name: 'Selected result photo' }).getAttribute('src')).toBe(
    'blob:preview',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
  expect(screen.queryByRole('img')).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:preview');
  fireEvent.change(screen.getByLabelText('Result description'), {
    target: { value: 'Synthetic result' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect((submitted?.get('file') as File).size).toBe(0);
  fireEvent.change(input, {
    target: { files: [new File([new Uint8Array(1048577)], 'large.jpg', { type: 'image/jpeg' })] },
  });
  expect(screen.getByRole('alert').textContent).toContain('1 MiB');
  expect(screen.queryByRole('img')).toBeNull();
});

it('Assignee selection survives paging through other active officers', async () => {
  const p = {
    ...props,
    user: { ...props.user, roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }] },
  };
  vi.spyOn(props.client, 'listSafetyAssignees').mockImplementation(
    async (_token, _site, _role, page) => ({
      items: page?.offset
        ? [{ id: 'second', displayName: 'Second officer' }]
        : [{ id: 'first', displayName: 'First officer' }],
      total: 21,
    }),
  );
  mount(<Assignee p={p} role="CONTRACTOR_REPRESENTATIVE" />);
  await screen.findByRole('option', { name: 'First officer' });
  fireEvent.change(screen.getByLabelText('Assignee'), { target: { value: 'first' } });
  fireEvent.click(screen.getByRole('button', { name: 'More assignees' }));
  await screen.findByRole('option', { name: 'Second officer' });
  expect((screen.getByLabelText('Assignee') as HTMLSelectElement).value).toBe('first');
});

it('Confirming a filtered alert keeps its detail available for creating an Incident', async () => {
  const officer = {
    ...props.user,
    id: 'safety',
    roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
  };
  vi.spyOn(SmartSiteManagementClient.prototype, 'login').mockResolvedValue({
    accessToken: 'token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: timestamp,
    refreshTokenExpiresAt: timestamp,
    user: officer,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSites').mockResolvedValue({
    items: [{ id: 'site', code: 'A', name: 'A', createdAt: timestamp }],
    total: 1,
  });
  const alert = {
    id: 'reviewed-alert',
    siteId: 'site',
    zoneId: null,
    incidentId: null,
    candidateWorkerId: null,
    alertType: 'PPE_VIOLATION' as const,
    candidateSubtype: 'NO_HARD_HAT',
    status: 'PENDING_REVIEW' as const,
    firstDetectedAt: timestamp,
    lastDetectedAt: timestamp,
    detectionCount: 1,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  let reviewed = false;
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSafetyAlerts').mockImplementation(
    async () => ({ items: reviewed ? [] : [alert], total: reviewed ? 0 : 1 }),
  );
  vi.spyOn(SmartSiteManagementClient.prototype, 'getSafetyAlert').mockImplementation(async () => ({
    ...alert,
    status: reviewed ? 'CONFIRMED' : 'PENDING_REVIEW',
    revision: reviewed ? 2 : 1,
    detections: [],
    detectionsTotal: 0,
    reviews: [],
    reviewsTotal: 0,
  }));
  vi.spyOn(SmartSiteManagementClient.prototype, 'reviewSafetyAlert').mockImplementation(
    async () => {
      reviewed = true;
      return {
        alert: { ...alert, status: 'CONFIRMED', revision: 2 },
        review: {
          id: 'review',
          alertId: alert.id,
          siteId: alert.siteId,
          actorUserId: 'safety',
          fromStatus: 'PENDING_REVIEW',
          toStatus: 'CONFIRMED',
          reason: 'Synthetic confirmed evidence',
          alertRevision: 2,
          createdAt: timestamp,
        },
        replayed: false,
      };
    },
  );
  mount(<SafetyAlertsView apiUrl="http://local" initialStatus="PENDING_REVIEW" />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'safety' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Fake123!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  fireEvent.change(await screen.findByLabelText('Decision reason'), {
    target: { value: 'Synthetic confirmed evidence' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm violation' }));
  expect(await screen.findByText('No alerts match the selected Site and filters.')).not.toBeNull();
  expect(await screen.findByRole('button', { name: 'Create incident from alert' })).not.toBeNull();
});

it.each([false, true])(
  'Incident reflects server closure %s without a separate close step',
  async (closed) => {
    const p = {
      ...props,
      user: {
        ...props.user,
        id: 'safety',
        roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
      },
    };
    const action = (id: string, status: 'CLOSED' | 'ASSIGNED') => ({
      id,
      incidentId: 'incident',
      assignedTo: 'security',
      assignedBy: 'safety',
      description: id === 'old' ? 'Previously closed work' : 'Verified follow-up',
      dueAt: null,
      status,
      version: 4,
      createdAt: timestamp,
      updatedAt: timestamp,
      submissions: [
        {
          id: 'result-' + id,
          correctiveActionId: id,
          submittedBy: 'security',
          resultDescription: 'Synthetic verified result',
          submittedAt: timestamp,
          status: 'APPROVED' as const,
          evidence: null,
          reviewedBy: 'safety',
          reviewedAt: timestamp,
          reviewNote: 'Verified',
        },
      ],
    });
    const incident = {
      id: 'incident',
      contractorId: 'contractor',
      responsibilityReason: 'Reviewed',
      responsibilityConfirmedBy: 'safety',
      responsibilityConfirmedAt: timestamp,
      workerIds: [],
      siteId: 'site',
      zoneId: null,
      title: 'Reopened verified case',
      description: 'Follow-up completed',
      severity: 'LOW' as const,
      status: closed ? ('CLOSED' as const) : ('IN_PROGRESS' as const),
      occurredAt: timestamp,
      reportedBy: 'safety',
      closedBy: null,
      closedAt: null,
      version: 12,
      createdAt: timestamp,
      updatedAt: timestamp,
      alerts: [],
      actions: [action('old', 'CLOSED'), action('new', closed ? 'CLOSED' : 'ASSIGNED')],
      audit: [],
    };
    vi.spyOn(props.client, 'listIncidents').mockResolvedValue({ items: [incident], total: 1 });
    vi.spyOn(props.client, 'getIncident').mockResolvedValue(incident);
    vi.spyOn(props.client, 'listSafetyAssignees').mockResolvedValue({ items: [], total: 0 });
    mount(<IncidentView {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: /Reopened verified case/ }));
    await screen.findByText('Follow-up completed');
    expect(screen.queryByRole('button', { name: 'Close incident' })).toBeNull();
    if (closed) expect(screen.getByRole('button', { name: 'Reopen incident' })).not.toBeNull();
    else expect(screen.getByText(/The Incident and linked Alerts remain open/)).not.toBeNull();
  },
);

it('Dialog keeps keyboard focus cycling between its first and last control', () => {
  mount(
    <Dialog title="Keyboard form" onClose={() => {}}>
      <input aria-label="Example" />
      <button type="button">Send</button>
    </Dialog>,
  );
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  const send = screen.getByRole('button', { name: 'Send' });
  cancel.focus();
  fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(send);
  fireEvent.keyDown(send, { key: 'Tab' });
  expect(document.activeElement).toBe(cancel);
});

it('Safety must confirm responsibility before assignment and unknown Worker remains allowed', async () => {
  const officer = {
    ...props,
    user: {
      ...props.user,
      id: 'safety',
      roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
    },
  };
  const incident = {
    id: 'incident',
    siteId: 'site',
    zoneId: null,
    title: 'Unresolved hazard',
    description: 'Observed hazard',
    severity: 'HIGH' as const,
    status: 'OPEN' as const,
    occurredAt: timestamp,
    reportedBy: 'safety',
    closedBy: null,
    closedAt: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    contractorId: null,
    responsibilityReason: null,
    responsibilityConfirmedBy: null,
    responsibilityConfirmedAt: null,
    workerIds: [],
    alerts: [],
    actions: [],
    audit: [],
  };
  vi.spyOn(props.client, 'listIncidents').mockResolvedValue({ items: [incident], total: 1 });
  vi.spyOn(props.client, 'getIncident').mockResolvedValue(incident);
  vi.spyOn(props.client, 'listSafetyAssignees').mockResolvedValue({
    items: [{ id: 'rep', displayName: 'Representative A' }],
    total: 1,
  });
  vi.spyOn(props.client, 'listSafetyContractors').mockResolvedValue({
    items: [{ id: 'contractor', name: 'Contractor A' }],
    total: 1,
  });
  vi.spyOn(props.client, 'listIncidentWorkers').mockResolvedValue({ items: [], total: 0 });
  const command = vi
    .spyOn(props.client, 'incidentCommand')
    .mockRejectedValue(new ApiError('http', 'Conflict', 409));
  mount(<IncidentView {...officer} />);
  fireEvent.click(await screen.findByRole('button', { name: /Unresolved hazard/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm and hand over' }));
  await screen.findByRole('option', { name: 'Contractor A' });
  fireEvent.change(await screen.findByLabelText('Responsible contractor'), {
    target: { value: 'contractor' },
  });
  fireEvent.change(screen.getByLabelText('Basis for confirming contractor responsibility'), {
    target: { value: 'Safety verified contractor; Worker unknown' },
  });
  const only = within(screen.getByRole('dialog')).getByRole('button', {
    name: 'Only confirm responsibility',
  });
  fireEvent(
    only.closest('form')!,
    new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: only }),
  );
  await waitFor(() => expect(command).toHaveBeenCalled());
  expect(command.mock.calls[0]?.[4]).toMatchObject({
    contractorId: 'contractor',
    workerIds: [],
    expectedVersion: 1,
    reason: 'Safety verified contractor; Worker unknown',
  });
  expect(await screen.findByRole('dialog', { name: 'Confirm and hand over' })).not.toBeNull();
  expect(await screen.findByRole('button', { name: 'Reload data' })).not.toBeNull();
});
it('Security has no start or submit controls for legacy Incident actions', async () => {
  const user = {
    ...props.user,
    roleAssignments: [{ role: 'SECURITY_OFFICER' as const, siteId: 'site' }],
  };
  vi.spyOn(props.client, 'listIncidents').mockRejectedValue(new ApiError('http', 'Forbidden', 403));
  mount(<IncidentView {...props} user={user} />);
  expect((await screen.findByRole('alert')).textContent).toContain(
    'This account does not have access.',
  );
  expect(screen.queryByRole('button', { name: 'Start handling' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Report handling outcome' })).toBeNull();
});

it('reuses the app session, clears workspace data on navigation and delegates sign out', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'listSites').mockResolvedValue({
    items: [{ id: 'site', code: 'A', name: 'Site A', createdAt: timestamp }],
    total: 1,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'listIncidents').mockResolvedValue({
    items: [],
    total: 0,
  });
  const logout = vi
    .spyOn(SmartSiteManagementClient.prototype, 'logout')
    .mockResolvedValue(undefined);
  const onSignOut = vi.fn();
  const sessionProps = {
    authenticatedSession: {
      accessToken: 'test-token',
      user: {
        ...props.user,
        roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
      },
    },
    onSignOut,
  };
  const view = mount(<SafetyAlertsView apiUrl="http://local" {...sessionProps} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Incidents$/ }));
  expect(await screen.findByText('No incidents found.')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out Contractor representative' }));
  expect(onSignOut).toHaveBeenCalledOnce();
  view.unmount();
  expect(logout).not.toHaveBeenCalled();
  expect(view.cache.getQueryCache().findAll({ queryKey: ['safety-workflow'] })).toHaveLength(0);
});

it.each(['APPROVED', 'REJECTED'] as const)(
  'Incident review sends %s with a mandatory note',
  async (decision) => {
    const user = {
      ...props.user,
      id: 'safety',
      roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
    };
    const incident = {
      id: 'incident',
      siteId: 'site',
      zoneId: null,
      contractorId: 'contractor',
      contractorName: 'Contractor A',
      workerIds: [],
      responsibilityReason: 'Confirmed',
      responsibilityConfirmedBy: 'safety',
      responsibilityConfirmedAt: timestamp,
      title: 'Outcome case',
      description: 'Synthetic',
      severity: 'LOW' as const,
      status: 'IN_PROGRESS' as const,
      occurredAt: timestamp,
      reportedBy: 'safety',
      reportedByName: 'Safety A',
      closedBy: null,
      closedAt: null,
      version: 4,
      createdAt: timestamp,
      updatedAt: timestamp,
      alerts: [],
      audit: [],
      actions: [
        {
          id: 'action',
          incidentId: 'incident',
          assignedTo: 'security',
          assignedToName: 'Representative A',
          assignedBy: 'safety',
          description: 'Handling request',
          dueAt: null,
          status: 'SUBMITTED' as const,
          version: 3,
          createdAt: timestamp,
          updatedAt: timestamp,
          submissions: [
            {
              id: 'submission',
              correctiveActionId: 'action',
              submittedBy: 'security',
              submittedByName: 'Representative A',
              resultDescription: 'Contractor outcome',
              submittedAt: timestamp,
              status: 'PENDING' as const,
              evidence: null,
              reviewedBy: null,
              reviewedAt: null,
              reviewNote: null,
            },
          ],
        },
      ],
    };
    vi.spyOn(props.client, 'listIncidents').mockResolvedValue({ items: [], total: 0 });
    vi.spyOn(props.client, 'getIncident').mockResolvedValue(incident);
    vi.spyOn(props.client, 'listSafetyAssignees').mockResolvedValue({ items: [], total: 0 });
    const command = vi
      .spyOn(props.client, 'incidentCommand')
      .mockResolvedValue({ resource: incident, replayed: false });
    mount(
      <IncidentView {...props} user={user} initialIncidentId="incident" initialActionId="action" />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Approve result' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Review decision'), {
      target: { value: decision },
    });
    expect((within(dialog).getByLabelText('Recording note') as HTMLTextAreaElement).required).toBe(
      true,
    );
    fireEvent.change(within(dialog).getByLabelText('Recording note'), {
      target: { value: 'Outcome recorded' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record handling outcome' }));
    await waitFor(() =>
      expect(command).toHaveBeenCalledWith(
        'test-token',
        'site',
        'incident',
        'review',
        expect.objectContaining({
          expectedVersion: 3,
          submissionId: 'submission',
          decision,
          reason: 'Outcome recorded',
        }),
        'action',
        undefined,
        expect.anything(),
      ),
    );
  },
);

function setupAlertIncident(candidateWorkerId: string | null = 'W000001') {
  vi.spyOn(props.client, 'getSafetyAlert').mockResolvedValue({
    id: 'alert-a',
    siteId: 'site',
    zoneId: null,
    incidentId: null,
    candidateWorkerId,
    alertType: 'PPE_VIOLATION',
    candidateSubtype: 'PPE_HARD_HAT_MISSING',
    status: 'CONFIRMED',
    firstDetectedAt: '2026-10-02T01:02:03Z',
    lastDetectedAt: '2026-10-02T02:03:04.567Z',
    detectionCount: 1,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    detections: [],
    detectionsTotal: 0,
    reviews: [],
    reviewsTotal: 0,
  });
  const user = {
    ...props.user,
    id: 'safety',
    roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
  };
  vi.spyOn(props.client, 'listIncidents').mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(props.client, 'listSafetyAlerts').mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(props.client, 'listSafetyContractors').mockResolvedValue({
    items: [
      { id: 'contractor', name: 'Contractor A' },
      { id: 'contractor-b', name: 'Contractor B' },
    ],
    total: 2,
  });
  return user;
}
it('explains a failed worker lookup and lets the officer retry without losing edits', async () => {
  const user = setupAlertIncident(null);
  const create = vi
    .spyOn(props.client, 'createIncident')
    .mockRejectedValue(new ApiError('network', 'Offline'));
  vi.spyOn(props.client, 'getAlertWorkContext').mockResolvedValue({
    capturedAt: timestamp,
    identity: 'UNKNOWN',
    workers: [],
    relatedTeams: [],
    zoneName: null,
    cameraName: null,
    warning: '',
  });
  vi.spyOn(props.client, 'listSafetyAssignees').mockResolvedValue({
    items: [{ id: 'rep', displayName: 'Representative A' }],
    total: 1,
  });
  vi.spyOn(props.client, 'listIncidentWorkers')
    .mockRejectedValueOnce(new ApiError('network', 'Offline'))
    .mockResolvedValue({
      items: [{ id: 'worker', displayName: 'Worker A', externalId: 'W1' }],
      total: 1,
    });
  mount(<IncidentView {...props} user={user} initialAlertId="alert-a" />);
  const dialog = screen.getByRole('dialog');
  const form = within(dialog);
  await form.findByRole('option', { name: 'Contractor A' });
  fireEvent.change(await form.findByLabelText('Title'), { target: { value: 'Edited title' } });
  fireEvent.change(form.getByLabelText('Responsible contractor'), {
    target: { value: 'contractor' },
  });
  const retry = await form.findByRole('button', { name: 'Retry' });
  await form.findByRole('option', { name: 'Representative A' });
  fireEvent.change(form.getByLabelText('Assignee'), { target: { value: 'rep' } });
  fireEvent.change(form.getByLabelText('Basis for confirming contractor responsibility'), {
    target: { value: 'Contractor confirmed on site' },
  });
  fireEvent.change(form.getByLabelText('Handling request'), {
    target: { value: 'Provide proper PPE' },
  });
  const submit = form.getByRole('button', { name: 'Create incident' });
  fireEvent.click(submit);
  expect(create).not.toHaveBeenCalled();
  expect(form.queryByText(/Loading Workers/i)).toBeNull();
  fireEvent.click(retry);
  expect(await form.findByRole('checkbox', { name: /Worker A/ })).toHaveProperty('checked', false);
  expect(form.getByLabelText('Title')).toHaveProperty('value', 'Edited title');
  expect(form.queryByRole('button', { name: 'Retry' })).toBeNull();
  fireEvent.click(submit);
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]?.[2]).toMatchObject({ title: 'Edited title', workerIds: [] });
});
it('shows the verified worker once and ignores a conflicting camera candidate', async () => {
  const user = setupAlertIncident();
  vi.spyOn(props.client, 'getAlertWorkContext').mockResolvedValue({
    capturedAt: timestamp,
    identity: 'VERIFIED',
    workers: [
      {
        id: 'verified',
        displayName: 'Verified Worker',
        contractorId: 'contractor',
        contractorName: 'Contractor A',
        teamId: null,
        teamName: null,
      },
    ],
    zoneName: null,
    cameraName: null,
    warning: '',
    relatedTeams: [],
  });
  vi.spyOn(props.client, 'listIncidentWorkers').mockResolvedValue({
    items: [
      { id: 'verified', displayName: 'Verified Worker', externalId: 'W000002' },
      { id: 'other', displayName: 'Other Worker', externalId: 'W000001' },
    ],
    total: 2,
  });
  vi.spyOn(props.client, 'listSafetyAssignees').mockResolvedValue({ items: [], total: 0 });
  mount(<IncidentView {...props} user={user} initialAlertId="alert-a" />);
  const form = within(screen.getByRole('dialog'));
  await form.findByRole('option', { name: 'Contractor A' });
  fireEvent.change(form.getByLabelText('Responsible contractor'), {
    target: { value: 'contractor' },
  });
  expect(await form.findByRole('checkbox', { name: /Other Worker/ })).toHaveProperty(
    'checked',
    false,
  );
  const verified = form.getByRole('checkbox', { name: /Verified Worker/ });
  expect(verified).toHaveProperty('disabled', true);
  expect(verified).toHaveProperty('checked', true);
  expect(form.queryByText('AI suggestion')).toBeNull();
  fireEvent.change(form.getByLabelText('Responsible contractor'), {
    target: { value: 'contractor-b' },
  });
  expect(await form.findByText(/does not belong to this contractor/)).toBeTruthy();
});
it.each([
  ['alert code', 'W000001', undefined],
  ['frame suggestion', null, 'worker-a'],
] as const)(
  'creates an alert Incident and its first scoped handover in one request (%s)',
  async (_source, candidate, frameWorker) => {
    const user = setupAlertIncident(candidate);
    vi.spyOn(props.client, 'getAlertWorkContext').mockResolvedValue({
      capturedAt: timestamp,
      identity: 'UNKNOWN',
      workers: [],
      relatedTeams: [],
      zoneName: null,
      cameraName: null,
      warning: '',
    });
    vi.spyOn(props.client, 'listIncidentWorkers').mockImplementation(
      async (_token, _site, contractor, page) => {
        if (contractor !== 'contractor') return { items: [], total: 0 };
        const items = page?.offset
          ? [{ id: 'worker-a', displayName: 'Worker A', externalId: 'W000001' }]
          : Array.from({ length: 100 }, (_, i) => ({
              id: 'worker-' + i,
              displayName: 'Other ' + i,
              externalId: 'Other-' + i,
            }));
        return { items, total: 101 };
      },
    );
    const assignees = vi
      .spyOn(props.client, 'listSafetyAssignees')
      .mockResolvedValue({ items: [{ id: 'rep', displayName: 'Representative A' }], total: 1 });
    const create = vi
      .spyOn(props.client, 'createIncident')
      .mockRejectedValue(new ApiError('network', 'Response lost'));
    const { cache } = mount(
      <IncidentView
        {...props}
        user={user}
        initialAlertId="alert-a"
        suggestedWorkerId={frameWorker}
      />,
    );
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Contractor A' });
    expect(props.client.listSafetyAlerts).not.toHaveBeenCalled();
    // The list toolbar loads its assignee filter; the create form must not add a query.
    expect(assignees).toHaveBeenCalledTimes(1);
    expect(assignees.mock.calls[0]?.[3]).not.toHaveProperty('contractorId');
    expect(within(dialog).getByLabelText('Assignee')).toHaveProperty('disabled', true);
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Title')).toHaveProperty('value', 'PPE violation'),
    );
    expect(within(dialog).getByText('Missing hard hat')).toBeTruthy();
    expect(within(dialog).getByLabelText('Deadline')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'PPE violation' },
    });
    fireEvent.change(within(dialog).getByLabelText('Additional notes (optional)'), {
      target: { value: 'Inspect' },
    });
    await within(dialog).findByRole('option', { name: 'Contractor A' });
    fireEvent.change(within(dialog).getByLabelText('Responsible contractor'), {
      target: { value: 'contractor' },
    });
    const suggested = await within(dialog).findByRole('checkbox', {
      name: /Worker A.*AI suggestion/,
    });
    expect(suggested).toHaveProperty('checked', true);
    const selectedIds = () =>
      dialog.querySelector<HTMLInputElement>('input[name="workerIds"]')?.value;
    expect(selectedIds()).toBe('worker-a');
    fireEvent.click(suggested);
    await cache.invalidateQueries({
      queryKey: ['safety-workflow', props.apiUrl, props.scope, props.siteId, 'contractor-workers'],
    });
    expect(selectedIds()).toBe('');
    expect(suggested).toHaveProperty('checked', false);
    fireEvent.click(suggested);
    expect(selectedIds()).toBe('worker-a');
    await within(dialog).findByRole('option', { name: 'Representative A' });
    fireEvent.change(within(dialog).getByLabelText('Assignee'), { target: { value: 'rep' } });
    fireEvent.change(within(dialog).getByLabelText('Responsible contractor'), {
      target: { value: 'contractor-b' },
    });
    expect(within(dialog).queryByRole('checkbox', { name: /Worker A/ })).toBeNull();
    expect((within(dialog).getByLabelText('Assignee') as HTMLSelectElement).value).toBe('');
    await within(dialog).findByRole('option', { name: 'Representative A' });
    fireEvent.change(within(dialog).getByLabelText('Assignee'), { target: { value: 'rep' } });
    fireEvent.change(
      within(dialog).getByLabelText('Basis for confirming contractor responsibility'),
      {
        target: { value: 'Contractor confirmed on site' },
      },
    );
    fireEvent.change(within(dialog).getByLabelText('Handling request'), {
      target: { value: 'Provide proper PPE' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create incident' }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({
        title: 'PPE violation',
        description: '• Missing hard hat\n\nInspect',
        alertIds: ['alert-a'],
        contractorId: 'contractor-b',
        workerIds: [],
        responsibilityReason: 'Contractor confirmed on site',
        initialAction: { assignedTo: 'rep', description: 'Provide proper PPE', dueAt: null },
      }),
    );
    expect(assignees).toHaveBeenCalledWith(
      'test-token',
      'site',
      'CONTRACTOR_REPRESENTATIVE',
      expect.objectContaining({ contractorId: 'contractor-b' }),
      expect.anything(),
    );
  },
);

it('keeps typed title and notes mounted when a 409 marks pending handover sources unavailable', async () => {
  const user = setupAlertIncident(null);
  let conflicted = false;
  vi.spyOn(props.client, 'getSafetyAlert').mockImplementation(async () => ({
    id: 'alert-a',
    siteId: 'site',
    zoneId: null,
    incidentId: null,
    candidateWorkerId: null,
    alertType: 'PPE_VIOLATION',
    candidateSubtype: 'PPE_HARD_HAT_MISSING',
    status: conflicted ? 'CLOSED' : 'PENDING_REVIEW',
    firstDetectedAt: '2026-10-02T01:02:03Z',
    lastDetectedAt: '2026-10-02T02:03:04.567Z',
    detectionCount: 1,
    revision: conflicted ? 1 : 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    detections: [],
    detectionsTotal: 0,
    reviews: [],
    reviewsTotal: 0,
  }));
  vi.spyOn(props.client, 'getAlertWorkContext').mockResolvedValue({
    capturedAt: timestamp,
    identity: 'UNKNOWN',
    workers: [],
    relatedTeams: [],
    zoneName: null,
    cameraName: null,
    warning: '',
  });
  vi.spyOn(props.client, 'listIncidentWorkers').mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(props.client, 'listSafetyAssignees').mockResolvedValue({
    items: [{ id: 'rep', displayName: 'Representative A' }],
    total: 1,
  });
  vi.spyOn(props.client, 'createIncident').mockImplementation(async () => {
    conflicted = true;
    throw new ApiError('http', 'Conflict', 409);
  });
  mount(<IncidentView {...props} user={user} initialAlertId="alert-a" />);
  const form = within(screen.getByRole('dialog'));
  await form.findByRole('option', { name: 'Contractor A' });
  const titleInput = await form.findByLabelText('Title');
  const notesInput = form.getByLabelText('Additional notes (optional)');
  fireEvent.change(titleInput, { target: { value: 'Custom crane helmet title' } });
  fireEvent.change(notesInput, { target: { value: 'Spoke with foreman on deck 2' } });
  fireEvent.change(form.getByLabelText('Responsible contractor'), {
    target: { value: 'contractor' },
  });
  await form.findByRole('option', { name: 'Representative A' });
  fireEvent.change(form.getByLabelText('Assignee'), { target: { value: 'rep' } });
  fireEvent.change(form.getByLabelText('Basis for confirming contractor responsibility'), {
    target: { value: 'Confirmed on site' },
  });
  fireEvent.change(form.getByLabelText('Handling request'), {
    target: { value: 'Provide helmet' },
  });
  fireEvent.click(form.getByRole('button', { name: 'Create incident' }));
  expect(await form.findByTestId('incident-sources-changed')).toBeTruthy();
  expect(form.getByLabelText('Title')).toHaveProperty('value', 'Custom crane helmet title');
  expect(form.getByLabelText('Additional notes (optional)')).toHaveProperty(
    'value',
    'Spoke with foreman on deck 2',
  );
  expect(
    (form.getByRole('button', { name: 'Create incident' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(
    form.queryByText(
      /pending finding.*will be confirmed when you create the incident and assign corrective work/i,
    ),
  ).toBeNull();
});

it('invalidates the Safety bell and scoped inbox when closing or reopening an alert-backed incident', async () => {
  const user = {
    ...props.user,
    id: 'safety',
    roleAssignments: [{ role: 'SAFETY_OFFICER' as const, siteId: 'site' }],
  };
  const baseAlert = {
    id: 'alert-a',
    siteId: 'site',
    zoneId: null,
    incidentId: 'incident',
    candidateWorkerId: null,
    alertType: 'PPE_VIOLATION' as const,
    candidateSubtype: 'PPE_HARD_HAT_MISSING',
    status: 'CONFIRMED' as const,
    firstDetectedAt: timestamp,
    lastDetectedAt: timestamp,
    detectionCount: 1,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const submittedIncident = {
    id: 'incident',
    siteId: 'site',
    zoneId: null,
    contractorId: 'contractor',
    contractorName: 'Contractor A',
    responsibilityReason: 'Confirmed',
    responsibilityConfirmedBy: 'safety',
    responsibilityConfirmedAt: timestamp,
    workerIds: [],
    reportedBy: 'safety',
    reportedByName: 'Safety A',
    closedBy: null,
    closedAt: null,
    title: 'Alert incident',
    description: 'Missing helmet',
    severity: 'HIGH' as const,
    status: 'IN_PROGRESS' as const,
    occurredAt: timestamp,
    version: 3,
    createdAt: timestamp,
    updatedAt: timestamp,
    alerts: [baseAlert],
    actions: [
      {
        id: 'action',
        incidentId: 'incident',
        assignedTo: 'security',
        assignedBy: 'safety',
        description: 'Provide helmet',
        dueAt: null,
        status: 'SUBMITTED' as const,
        version: 3,
        createdAt: timestamp,
        updatedAt: timestamp,
        submissions: [
          {
            id: 'submission',
            correctiveActionId: 'action',
            submittedBy: 'security',
            resultDescription: 'Helmet provided',
            submittedAt: timestamp,
            status: 'PENDING' as const,
            evidence: null,
            reviewedBy: null,
            reviewedAt: null,
            reviewNote: null,
          },
        ],
      },
    ],
    audit: [],
  };
  const closedIncident = {
    ...submittedIncident,
    status: 'CLOSED' as const,
    closedBy: 'safety',
    closedAt: timestamp,
    version: 4,
    alerts: [{ ...baseAlert, status: 'CLOSED' as const, revision: 2 }],
    actions: [
      {
        ...submittedIncident.actions[0]!,
        status: 'CLOSED' as const,
        version: 4,
      },
    ],
  };
  const reopenedIncident = {
    ...closedIncident,
    status: 'REOPENED' as const,
    closedBy: null,
    closedAt: null,
    version: 5,
    alerts: [{ ...baseAlert, status: 'CONFIRMED' as const, revision: 3 }],
  };
  let serverIncident: typeof submittedIncident | typeof closedIncident | typeof reopenedIncident =
    submittedIncident;
  vi.spyOn(props.client, 'listIncidents').mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(props.client, 'getIncident').mockImplementation(async () => serverIncident);
  vi.spyOn(props.client, 'listSafetyAssignees').mockResolvedValue({
    items: [{ id: 'security', displayName: 'Representative A' }],
    total: 1,
  });
  vi.spyOn(props.client, 'incidentCommand').mockImplementation(
    async (_token, _site, _id, op) => {
      serverIncident = op === 'review' ? closedIncident : reopenedIncident;
      return { resource: serverIncident, replayed: false };
    },
  );
  // The incident route has no active inbox panel.
  const { cache } = mount(
    <SafetyInboxScopeContext.Provider value="ws-inbox-scope">
      <IncidentView
        {...props}
        scope="ops-scope"
        user={user}
        initialIncidentId="incident"
        initialActionId="action"
      />
    </SafetyInboxScopeContext.Provider>,
  );
  const seed = () => {
    cache.setQueryData(['notification-bell-ppe-inbox', 'current'], { items: [] });
    cache.setQueryData(['frame-ppe-inbox', 'ws-inbox-scope'], { items: [] });
    cache.setQueryData(['frame-ppe-inbox', 'other-scope'], { items: [] });
  };
  seed();
  fireEvent.click(await screen.findByRole('button', { name: 'Approve result' }));
  let dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Review decision'), {
    target: { value: 'APPROVED' },
  });
  fireEvent.change(dialog.getByLabelText('Recording note'), {
    target: { value: 'Verified helmet on site' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Record handling outcome' }));
  await waitFor(() =>
    expect(cache.getQueryState(['notification-bell-ppe-inbox', 'current'])?.isInvalidated).toBe(
      true,
    ),
  );
  expect(cache.getQueryState(['frame-ppe-inbox', 'ws-inbox-scope'])?.isInvalidated).toBe(true);
  expect(cache.getQueryState(['frame-ppe-inbox', 'other-scope'])?.isInvalidated).toBe(false);

  seed();
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Reopen incident' }));
  dialog = within(screen.getByRole('dialog'));
  await dialog.findByRole('option', { name: 'Representative A' });
  fireEvent.change(dialog.getByLabelText('Assignee'), { target: { value: 'security' } });
  fireEvent.change(dialog.getByLabelText('Handling request'), {
    target: { value: 'Recheck PPE compliance' },
  });
  fireEvent.change(dialog.getByLabelText('Reopening reason'), {
    target: { value: 'Recurrence reported' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Reopen incident' }));
  await waitFor(() =>
    expect(cache.getQueryState(['notification-bell-ppe-inbox', 'current'])?.isInvalidated).toBe(
      true,
    ),
  );
  expect(cache.getQueryState(['frame-ppe-inbox', 'ws-inbox-scope'])?.isInvalidated).toBe(true);
  expect(cache.getQueryState(['frame-ppe-inbox', 'other-scope'])?.isInvalidated).toBe(false);
});

it.each([
  ['unavailable worker references', ['w-1'], [], null, 'Worker references unavailable'],
  ['unknown worker identity', [], [], 'Line 1\nLine 2', /Worker identity unknown/],
] as const)(
  'shows worker warnings, confirmed timestamp, and formatted reason on contractor alert incidents without exposing Safety controls (%s)',
  async (_label, workerIds, workers, responsibilityReason, expectedWarning) => {
    const incident = {
      id: 'incident',
      siteId: 'site',
      zoneId: null,
      contractorId: 'contractor',
      contractorName: 'Contractor A',
      responsibilityReason,
      responsibilityConfirmedBy: 'safety',
      responsibilityConfirmedAt: timestamp,
      workerIds: [...workerIds],
      workers: [...workers],
      reportedBy: 'safety',
      reportedByName: 'Safety A',
      closedBy: null,
      closedAt: null,
      title: 'Alert incident',
      description: 'Missing helmet',
      severity: 'HIGH' as const,
      status: 'IN_PROGRESS' as const,
      occurredAt: timestamp,
      version: 2,
      createdAt: timestamp,
      updatedAt: timestamp,
      alerts: [
        {
          id: 'alert-a',
          siteId: 'site',
          zoneId: null,
          incidentId: 'incident',
          candidateWorkerId: null,
          alertType: 'PPE_VIOLATION' as const,
          candidateSubtype: 'PPE_HARD_HAT_MISSING',
          status: 'CONFIRMED' as const,
          firstDetectedAt: timestamp,
          lastDetectedAt: timestamp,
          detectionCount: 1,
          revision: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      actions: [
        {
          id: 'action',
          incidentId: 'incident',
          assignedTo: 'security',
          assignedBy: 'safety',
          description: 'Provide helmet',
          dueAt: null,
          status: 'ASSIGNED' as const,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
          submissions: [],
        },
      ],
      audit: [],
    };
    vi.spyOn(props.client, 'listIncidents').mockResolvedValue({ items: [incident], total: 1 });
    vi.spyOn(props.client, 'getIncident').mockResolvedValue(incident);
    mount(<IncidentView {...props} initialIncidentId="incident" />);
    expect(await screen.findByText(expectedWarning)).toBeTruthy();
    const details = document.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.textContent).toContain(`Confirmed ${date(timestamp)}`);
    const paragraphs = Array.from(details?.querySelectorAll('p') ?? []);
    if (responsibilityReason) {
      const reasonEl = paragraphs.find((p) => p.textContent === responsibilityReason);
      expect(reasonEl?.className).toContain('whitespace-pre-wrap');
    } else {
      expect(paragraphs.some((p) => (p.textContent ?? '').trim() === '')).toBe(false);
    }
    expect(screen.queryByRole('tab', { name: 'Summary' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm responsibility' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correct responsibility' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create incident' })).toBeNull();
  },
);
