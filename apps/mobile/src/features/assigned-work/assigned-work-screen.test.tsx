import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import {
  SmartSiteManagementClient,
  ApiError,
  type ChecklistDetailResponse,
  type IncidentDetailResponse,
} from '@smartsite/api-client';
import { Attachments } from '../shared/uploads';
import { AssignedWorkScreen } from './assigned-work-screen';
import { translate as t } from '../../i18n';
import { ScreenHeader } from '../../components/common/ScreenHeader';
import type { useWorkspace } from '../workspace/workspace-context';
vi.mock('expo-file-system', () => ({
  File: class {
    size = 100;
  },
}));
vi.mock('../shared/uploads', () => ({ Attachments: () => null, EvidenceButton: () => null }));
vi.mock('../workspace/workspace-context', () => ({ useWorkspace: () => workspace }));
let workspace: ReturnType<typeof useWorkspace>;
let root: ReactTestRenderer;
let cache: QueryClient;
let detail: ChecklistDetailResponse;
const buttons = (label: string) =>
  root.root.findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === label);
async function click(label: string) {
  for (let attempt = 0; !buttons(label).length && attempt < 80; attempt++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  expect(buttons(label).length).toBeGreaterThan(0);
  await act(async () => {
    buttons(label)[0]!.props.onPress();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}
beforeEach(() => {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const client = new SmartSiteManagementClient('https://api.example.test');
  workspace = {
    client,
    token: 'token',
    workerId: '',
    queryKey: ['mobile', 'rep', 'site-a', 'contractor-a'],
    user: {
      id: 'rep',
      username: 'synthetic-rep',
      displayName: 'Synthetic Representative',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-a' }],
    },
    scope: {
      role: 'contractor',
      siteId: 'site-a',
      siteName: 'Site',
      contractorId: 'contractor-a',
      contractorName: 'Synthetic Contractor',
    },
  };
  detail = {
    id: 'checklist-a',
    siteId: 'site-a',
    contractorId: 'contractor-a',
    contractorName: 'Synthetic Contractor',
    teamId: 'team',
    teamName: 'Team',
    zoneId: 'zone',
    zoneName: 'Zone',
    description: 'Synthetic assigned checklist',
    startsAt: '2026-10-17T01:00:00Z',
    endsAt: '2026-10-17T10:00:00Z',
    assignedTo: 'rep',
    assignedToName: 'Representative',
    assignedBy: 'safety',
    assignedByName: 'Safety',
    status: 'ASSIGNED',
    version: 1,
    createdAt: '',
    updatedAt: '',
    items: [{ id: 'item-a', position: 0, text: 'Inspect guardrail', evidenceRequired: false }],
    submissions: [],
    audit: [],
  };
  vi.spyOn(client, 'getSafetyChecklist').mockImplementation(async () => detail);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  cache.clear();
  vi.restoreAllMocks();
});
async function mount(
  initialKind = 'checklist',
  initialId = 'checklist-a',
  initialActionId?: string,
  onBack: () => void = () => {},
) {
  await act(async () => {
    root = create(
      createElement(
        QueryClientProvider,
        { client: cache },
        createElement(AssignedWorkScreen, {
          initialId,
          initialKind,
          initialActionId,
          onBack,
        }),
      ),
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}
it('does not expose internal checklists as contractor assignments', async () => {
  detail = { ...detail, kind: 'INTERNAL', teamId: null, contractorId: null };
  await mount();
  expect(buttons('Bắt đầu kiểm tra')).toHaveLength(0);
  expect(buttons('Nộp báo cáo kiểm tra')).toHaveLength(0);
});
it('starts an assigned checklist and submits its real criterion with the refreshed version', async () => {
  const start = vi.spyOn(workspace.client, 'checklistCommand').mockImplementation(async () => {
    detail = { ...detail, status: 'IN_PROGRESS', version: 2 };
    return { resource: detail, replayed: false };
  });
  const submit = vi
    .spyOn(workspace.client, 'submitSafetyChecklist')
    .mockImplementation(async () => {
      detail = { ...detail, status: 'SUBMITTED', version: 3 };
      return { resource: detail, replayed: false };
    });
  await mount();
  expect(buttons('Nộp báo cáo kiểm tra')).toHaveLength(0);
  await click('Bắt đầu kiểm tra');
  expect(start).toHaveBeenCalledWith(
    'token',
    'site-a',
    'checklist-a',
    'start',
    expect.objectContaining({ expectedVersion: 1, commandId: expect.any(String) }),
  );
  await click('Chọn… ▾');
  await act(async () => {
    root.root
      .findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'radio')[0]!
      .props.onPress();
  });
  await click('Nộp báo cáo kiểm tra');
  expect(submit).toHaveBeenCalledWith(
    'token',
    'site-a',
    'checklist-a',
    expect.objectContaining({
      expectedVersion: 2,
      commandId: expect.any(String),
      results: [{ itemId: 'item-a', answer: 'PASS', note: '', fileIndexes: [] }],
    }),
    [],
  );
  expect(buttons('Nộp báo cáo kiểm tra')).toHaveLength(0);
});
it('does not let a representative operate a checklist assigned to someone else or a different selected contractor', async () => {
  detail = { ...detail, assignedTo: 'someone-else' };
  await mount();
  expect(buttons('Bắt đầu kiểm tra')).toHaveLength(0);
  await act(async () => root.unmount());
  detail = { ...detail, assignedTo: 'rep', contractorId: 'contractor-b' };
  cache.clear();
  await mount();
  expect(buttons('Bắt đầu kiểm tra')).toHaveLength(0);
});
it('requires evidence for a passing criterion that requests it, without reporting a fake success', async () => {
  detail = {
    ...detail,
    status: 'IN_PROGRESS',
    items: [{ ...detail.items[0]!, evidenceRequired: true }],
  };
  const submit = vi.spyOn(workspace.client, 'submitSafetyChecklist');
  await mount();
  await click('Chọn… ▾');
  await act(async () => {
    root.root
      .findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'radio')[0]!
      .props.onPress();
  });
  await click('Nộp báo cáo kiểm tra');
  expect(submit).not.toHaveBeenCalled();
  expect(
    root.root.findAll((n) => String(n.type) === 'Text' && n.props.accessibilityRole === 'alert')
      .length,
  ).toBeGreaterThan(0);
});

it('refreshes assigned checklists from the list and keeps other Contractor work out of the cards', async () => {
  let description = detail.description;
  const list = vi.spyOn(workspace.client, 'listSafetyChecklists').mockImplementation(async () => ({
    items: [
      { ...detail, description },
      { ...detail, id: 'foreign', contractorId: 'other-contractor', description: 'Foreign work' },
    ],
    total: 2,
  }));
  await mount('checklist', '');
  expect(buttons(t('assignedWork.openChecklist'))).toHaveLength(1);
  expect(JSON.stringify(root.toJSON())).not.toContain('Foreign work');
  description = 'Updated inspection from Safety';
  await click(t('assignedWork.refresh'));
  expect(list).toHaveBeenCalledWith(
    'token',
    'site-a',
    expect.objectContaining({ assignedTo: 'rep' }),
  );
  expect(JSON.stringify(root.toJSON())).toContain(description);
  await click(t('assignedWork.openChecklist'));
  expect(buttons(t('assignedWork.startChecklist'))).toHaveLength(1);
});

it('keeps criterion answers and notes when sections are folded, then submits all criteria', async () => {
  detail = {
    ...detail,
    status: 'IN_PROGRESS',
    items: [
      ...detail.items,
      { id: 'item-b', position: 1, text: 'Inspect access route', evidenceRequired: false },
    ],
  };
  const submit = vi
    .spyOn(workspace.client, 'submitSafetyChecklist')
    .mockResolvedValue({ resource: detail, replayed: false });
  await mount();
  await click('Chọn… ▾');
  await act(async () =>
    root.root
      .findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'radio')[0]!
      .props.onPress(),
  );
  await act(async () =>
    root.root
      .findAll(
        (n) =>
          String(n.type) === 'TextInput' &&
          n.props.accessibilityLabel === t('assignedWork.criterionNote'),
      )[0]!
      .props.onChangeText('Guardrail checked'),
  );
  await click(`${t('assignedWork.criterion', { number: 1 })} · ${t('assignedWork.pass')}`);
  await click(t('assignedWork.criterion', { number: 2 }));
  await click('Chọn… ▾');
  await act(async () =>
    root.root
      .findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'radio')
      .at(-3)!
      .props.onPress(),
  );
  await click(t('assignedWork.submitChecklist'));
  expect(submit).toHaveBeenCalledWith(
    'token',
    'site-a',
    'checklist-a',
    expect.objectContaining({
      results: [
        { itemId: 'item-a', answer: 'PASS', note: 'Guardrail checked', fileIndexes: [] },
        { itemId: 'item-b', answer: 'PASS', note: '', fileIndexes: [] },
      ],
    }),
    [],
  );
});

function incidentFixture(): IncidentDetailResponse {
  return {
    id: 'incident-a',
    siteId: 'site-a',
    contractorId: 'contractor-a',
    responsibilityReason: 'Verified responsibility',
    responsibilityConfirmedBy: 'safety',
    responsibilityConfirmedAt: '2026-10-28T01:00:00Z',
    title: 'Synthetic corrective work',
    description: 'Restore guardrail',
    severity: 'HIGH',
    status: 'ASSIGNED',
    zoneId: null,
    occurredAt: '2026-10-28T01:00:00Z',
    reportedBy: 'safety',
    closedBy: null,
    closedAt: null,
    version: 1,
    createdAt: '',
    updatedAt: '',
    workerIds: [],
    alerts: [],
    audit: [],
    actions: [
      {
        id: 'action-a',
        incidentId: 'incident-a',
        assignedTo: 'rep',
        assignedBy: 'safety',
        description: 'Install guardrail',
        dueAt: null,
        status: 'ASSIGNED',
        version: 1,
        createdAt: '',
        updatedAt: '',
        submissions: [],
      },
    ],
  };
}
const field = () => root.root.findByProps({ accessibilityLabel: 'Kết quả khắc phục' });
async function enterResult(value: string) {
  await act(async () => field().props.onChangeText(value));
}
const renderedText = () => JSON.stringify(root.toJSON());
it('starts corrective work, submits a versioned result and refreshes the final closure from Web', async () => {
  let incident = incidentFixture();
  vi.spyOn(workspace.client, 'getIncident').mockImplementation(async () => incident);
  const command = vi
    .spyOn(workspace.client, 'incidentCommand')
    .mockImplementation(async (_token, _site, _id, op) => {
      incident = {
        ...incident,
        status: 'IN_PROGRESS',
        actions: [
          {
            ...incident.actions[0]!,
            status: op === 'start' ? 'IN_PROGRESS' : 'SUBMITTED',
            version: op === 'start' ? 2 : 3,
          },
        ],
      };
      return { resource: incident, replayed: false };
    });
  await mount('incident', 'incident-a');
  await click('Bắt đầu khắc phục');
  expect(command).toHaveBeenLastCalledWith(
    'token',
    'site-a',
    'incident-a',
    'start',
    expect.objectContaining({ expectedVersion: 1, commandId: expect.any(String) }),
    'action-a',
  );
  await enterResult('Guardrail restored');
  await click('Nộp kết quả cho cán bộ an toàn');
  expect(command).toHaveBeenLastCalledWith(
    'token',
    'site-a',
    'incident-a',
    'submit',
    expect.objectContaining({ expectedVersion: 2, resultDescription: 'Guardrail restored' }),
    'action-a',
    undefined,
  );
  expect(buttons('Nộp kết quả cho cán bộ an toàn')).toHaveLength(0);
  incident = {
    ...incident,
    status: 'CLOSED',
    actions: [{ ...incident.actions[0]!, status: 'CLOSED', version: 4 }],
  };
  await click(t('assignedWork.refresh'));
  expect(renderedText()).toContain('Đã đóng');
  expect(buttons('Bắt đầu khắc phục')).toHaveLength(0);
  expect(buttons('Nộp kết quả cho cán bộ an toàn')).toHaveLength(0);
});
it('shows rejected submission history and permits a new result with the current version', async () => {
  const incident = incidentFixture();
  incident.status = 'IN_PROGRESS';
  incident.actions[0] = {
    ...incident.actions[0]!,
    status: 'IN_PROGRESS',
    version: 5,
    submissions: [
      {
        id: 'submission-a',
        correctiveActionId: 'action-a',
        submittedBy: 'rep',
        resultDescription: 'First repair',
        submittedAt: '',
        status: 'REJECTED',
        evidence: null,
        reviewedBy: 'safety',
        reviewedAt: '',
        reviewNote: 'Guardrail still loose',
      },
    ],
  };
  vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
  const submit = vi
    .spyOn(workspace.client, 'incidentCommand')
    .mockResolvedValue({ resource: incident, replayed: false });
  await mount('incident', 'incident-a');
  expect(renderedText()).toContain('Guardrail still loose');
  await enterResult('Repaired again');
  await click('Nộp kết quả cho cán bộ an toàn');
  expect(submit).toHaveBeenCalledWith(
    'token',
    'site-a',
    'incident-a',
    'submit',
    expect.objectContaining({ expectedVersion: 5, resultDescription: 'Repaired again' }),
    'action-a',
    undefined,
  );
  expect(incident.actions[0]!.submissions[0]!.status).toBe('REJECTED');
});
it('preserves a draft and command ID after a transient submission failure', async () => {
  const incident = incidentFixture();
  incident.status = 'IN_PROGRESS';
  incident.actions[0]!.status = 'IN_PROGRESS';
  vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
  const submit = vi
    .spyOn(workspace.client, 'incidentCommand')
    .mockRejectedValueOnce(new ApiError('network', 'Unavailable'))
    .mockResolvedValue({ resource: incident, replayed: true });
  await mount('incident', 'incident-a');
  await enterResult('Keep this repair report');
  await click('Nộp kết quả cho cán bộ an toàn');
  expect(field().props.value).toBe('Keep this repair report');
  await click('Nộp kết quả cho cán bộ an toàn');
  expect(submit.mock.calls[0]![4]).toEqual(submit.mock.calls[1]![4]);
});
it.each(['CLOSED', 'superseded', 'other-assignee', 'other-contractor', 'other-site'])(
  'hides corrective work controls for %s',
  async (condition) => {
    const incident = incidentFixture();
    if (condition === 'CLOSED') incident.status = 'CLOSED';
    if (condition === 'superseded') incident.actions[0]!.supersededAt = '2026-10-28T01:00:00Z';
    if (condition === 'other-assignee') incident.actions[0]!.assignedTo = 'someone-else';
    if (condition === 'other-contractor') incident.contractorId = 'contractor-b';
    if (condition === 'other-site') incident.siteId = 'site-b';
    vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
    await mount('incident', 'incident-a');
    expect(buttons('Bắt đầu khắc phục')).toHaveLength(0);
    expect(buttons('Nộp kết quả cho cán bộ an toàn')).toHaveLength(0);
  },
);
it('refreshes assigned incidents explicitly and reloads a fresh cache on foreground', async () => {
  focusManager.setFocused(false);
  let incident = incidentFixture();
  const list = vi
    .spyOn(workspace.client, 'listIncidents')
    .mockImplementation(async () => ({ items: [incident], total: 1 }));
  cache.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } });
  await mount('incident', '');
  expect(list).toHaveBeenCalledWith(
    'token',
    'site-a',
    expect.objectContaining({ assignedTo: 'rep' }),
  );
  incident = { ...incident, title: 'Updated by Safety' };
  await click(t('assignedWork.refresh'));
  expect(renderedText()).toContain('Updated by Safety');
  const count = list.mock.calls.length;
  await act(async () => {
    focusManager.setFocused(true);
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(list.mock.calls.length).toBeGreaterThan(count);
  focusManager.setFocused(undefined);
});

it('shows the reported findings and assigned workers before opening alert details', async () => {
  const incident = incidentFixture();
  const timestamp = incident.occurredAt;
  incident.alerts = [
    {
      id: 'hat',
      siteId: incident.siteId,
      zoneId: null,
      incidentId: incident.id,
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
  ];
  incident.description = '• Thiếu mũ bảo hộ';
  incident.workerIds = ['worker-a'];
  incident.workers = [{ id: 'worker-a', displayName: 'Worker A', externalId: 'W001' }];
  vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
  await mount('incident', incident.id);
  expect(renderedText()).toContain(incident.description);
  expect(renderedText()).toContain('Worker A · W001');
  expect(renderedText()).not.toContain(t('assignedWork.linkedAlert'));
});
it('submits the selected JPEG evidence through the shared native upload client', async () => {
  const incident = incidentFixture();
  incident.status = 'IN_PROGRESS';
  incident.actions[0]!.status = 'IN_PROGRESS';
  vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
  const submit = vi
    .spyOn(workspace.client, 'incidentCommand')
    .mockResolvedValue({ resource: incident, replayed: false });
  await mount('incident', 'incident-a');
  const file = { uri: 'file:///synthetic.jpg', name: 'synthetic.jpg', type: 'image/jpeg' };
  await act(async () => root.root.findByType(Attachments).props.onChange([file]));
  await enterResult('Repair with evidence');
  await click('Nộp kết quả cho cán bộ an toàn');
  expect(submit).toHaveBeenCalledWith(
    'token',
    'site-a',
    'incident-a',
    'submit',
    expect.objectContaining({ resultDescription: 'Repair with evidence' }),
    'action-a',
    file,
  );
});
it('refreshes a stale Action version before retrying and does not send an obsolete version twice', async () => {
  let incident = incidentFixture();
  incident.status = 'IN_PROGRESS';
  incident.actions[0]!.status = 'IN_PROGRESS';
  vi.spyOn(workspace.client, 'getIncident').mockImplementation(async () => incident);
  const submit = vi
    .spyOn(workspace.client, 'incidentCommand')
    .mockImplementationOnce(async () => {
      incident = { ...incident, actions: [{ ...incident.actions[0]!, version: 2 }] };
      throw new ApiError('http', 'Action version is stale', 409);
    })
    .mockImplementation(async () => ({ resource: incident, replayed: false }));
  await mount('incident', 'incident-a');
  await enterResult('Old report');
  await click('Nộp kết quả cho cán bộ an toàn');
  await enterResult('Updated report');
  await click('Nộp kết quả cho cán bộ an toàn');
  expect(submit.mock.calls[0]![4]).toMatchObject({ expectedVersion: 1 });
  expect(submit.mock.calls[1]![4]).toMatchObject({ expectedVersion: 2 });
});

it('keeps closed work read-only while other Incident actions are still open', async () => {
  const incident = incidentFixture();
  incident.status = 'IN_PROGRESS';
  const own = { ...incident.actions[0]!, status: 'CLOSED' as const };
  incident.actions = [
    own,
    { ...own, id: 'action-b', assignedTo: 'someone-else', status: 'ASSIGNED' },
  ];
  vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
  await mount('incident', 'incident-a');
  expect(renderedText()).toContain(
    'Công việc này đã đóng. Vụ việc còn công việc khác cần hoàn thành.',
  );
  expect(buttons('Bắt đầu khắc phục')).toHaveLength(0);
  expect(buttons('Nộp kết quả cho cán bộ an toàn')).toHaveLength(0);
});

it('identifies the handover linked from a notification without changing its authorization', async () => {
  vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incidentFixture());
  await mount('incident', 'incident-a', 'action-a');
  expect(renderedText()).toContain('Lần bàn giao từ thông báo');
  expect(buttons('Bắt đầu khắc phục')).toHaveLength(1);
});
it.each(['missing', 'other-assignee'])(
  'does not fall back to another editable action for a %s notification target',
  async (kind) => {
    const incident = incidentFixture();
    if (kind === 'other-assignee')
      incident.actions.push({ ...incident.actions[0]!, id: 'other', assignedTo: 'someone-else' });
    vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
    await mount('incident', 'incident-a', kind === 'missing' ? 'missing-action' : 'other');
    expect(renderedText()).toContain('Lần bàn giao này không còn khả dụng.');
    expect(buttons('Bắt đầu khắc phục')).toHaveLength(0);
  },
);

it('releases the notification action when another assigned incident is opened', async () => {
  const first = incidentFixture();
  const other = {
    ...first,
    id: 'incident-b',
    title: 'Another incident',
    actions: [{ ...first.actions[0]!, id: 'action-b' }],
  };
  vi.spyOn(workspace.client, 'getIncident').mockImplementation(async (_token, _site, id) =>
    id === 'incident-b' ? other : first,
  );
  vi.spyOn(workspace.client, 'listIncidents').mockResolvedValue({ items: [other], total: 1 });
  await mount('incident', 'incident-a', 'action-a');
  await click('‹ Quay lại');
  await click('Mở công việc khắc phục');
  expect(renderedText()).toContain('Another incident');
  expect(buttons('Bắt đầu khắc phục')).toHaveLength(1);
  expect(renderedText()).not.toContain('Lần bàn giao này không còn khả dụng.');
});

it.each(['checklist', 'incident'])(
  'keeps one header Back button for %s and returns through the list before leaving assigned work',
  async (kind) => {
    const incident = incidentFixture();
    vi.spyOn(workspace.client, 'getIncident').mockResolvedValue(incident);
    vi.spyOn(workspace.client, 'listIncidents').mockResolvedValue({ items: [incident], total: 1 });
    vi.spyOn(workspace.client, 'listSafetyChecklists').mockResolvedValue({
      items: [detail],
      total: 1,
    });
    const leave = vi.fn();
    await mount(kind, kind === 'checklist' ? detail.id : incident.id, undefined, leave);
    expect(root.root.findAllByType(ScreenHeader)).toHaveLength(1);
    expect(renderedText()).not.toContain('Site · Synthetic Contractor');
    expect(buttons(t('common.back'))).toHaveLength(1);
    await click(t('common.back'));
    expect(leave).not.toHaveBeenCalled();
    expect(root.root.findByType(ScreenHeader).props.title).toBe(t('assignedWork.title'));
    expect(buttons(t('common.back'))).toHaveLength(1);
    await click(t('common.back'));
    expect(leave).toHaveBeenCalledTimes(1);
  },
);
