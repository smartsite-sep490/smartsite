import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Pressable, ScrollView } from 'react-native';
import type { WorkerOnboardingDraft } from '@smartsite/api-client';
import { WorkerOnboarding } from './worker-onboarding';
import { Button } from '../shared/ui';
import { translate as t, setLanguage } from '../../i18n';

vi.mock('../workspace/workspace-context', () => ({ useWorkspace: () => workspace }));
vi.mock('../../components/modals/CreateWorkerModal', () => ({ CreateWorkerModal: () => null }));

const ready: WorkerOnboardingDraft = {
  id: 'ready',
  version: 5,
  displayName: 'Worker Ready',
  username: 'ready',
  email: 'ready@example.test',
  safetyCardRequired: null,
  documents: {},
  workerId: null,
  workerCode: null,
  workerVersion: null,
  canProvision: true,
  canSubmit: false,
  missingKinds: [],
  submissionStatus: 'NOT_SUBMITTED',
};
const partial = { ...ready, id: 'partial', version: 2, displayName: 'Worker Changed' };
const client = {
  listWorkerOnboardingDrafts: vi.fn(async () => ({ items: [ready, partial] })),
  provisionWorkerOnboardingBatch: vi.fn(async () => ({
    items: [
      { id: 'ready', status: 'SUCCEEDED', workerId: 'account-worker' },
      {
        id: 'partial',
        status: 'FAILED',
        error: { code: 'CONFLICT', message: 'Changed on server' },
      },
    ],
  })),
};
const sendWorkerDocumentsBatch = vi.fn(async () => ({
  items: [{ id: 'worker-created', status: 'SUCCEEDED' }],
}));
const workspace = {
  client: { ...client, sendWorkerDocumentsBatch },
  token: 'token',
  queryKey: ['mobile', 'test'],
  scope: {
    siteId: 'site',
    contractorId: 'contractor',
    siteName: 'Site',
    contractorName: 'Company',
  },
};
let root: ReactTestRenderer;
let cache: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  client.listWorkerOnboardingDrafts.mockResolvedValue({ items: [ready, partial] });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  cache?.clear();
  await setLanguage('vi');
});

it('reports a missing file rather than a missing date when only the date is saved', async () => {
  client.listWorkerOnboardingDrafts.mockResolvedValueOnce({
    items: [
      {
        ...partial,
        canProvision: false,
        documents: { HEALTH_CERTIFICATE: { submittedIssuedOn: '2026-11-26' } },
        missingKinds: ['HEALTH_CERTIFICATE'],
      },
    ],
  });
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root = create(
      <QueryClientProvider client={cache}>
        <WorkerOnboarding onOpenWorker={() => undefined} />
      </QueryClientProvider>,
    );
  });
  const certificate = t('documents.HEALTH_CERTIFICATE');
  await vi.waitFor(() => {
    const screen = JSON.stringify(root.toJSON());
    expect(screen).toContain(certificate);
    expect(screen).not.toContain(t('onboarding.missingDate', { document: certificate }));
  });
});

async function mount() {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root = create(
      <QueryClientProvider client={cache}>
        <WorkerOnboarding onOpenWorker={() => undefined} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() =>
    expect(
      root.root
        .findAllByType(Pressable)
        .some((node) => node.props.accessibilityRole === 'checkbox'),
    ).toBe(true),
  );
}

async function select(name: string) {
  const row = root.root
    .findAllByType(Pressable)
    .find(
      (node) =>
        node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === name,
    )!;
  await act(async () => row.props.onPress());
}

function findAction(label: string) {
  return root.root.findAllByType(Button).find((node) => node.props.label === label)!;
}

it('shows batch actions outside the scrolling list only while Workers are selected', async () => {
  await mount();
  expect(findAction(t('onboarding.provisionCount', { count: 0 }))).toBeUndefined();
  expect(findAction(t('onboarding.sendCount', { count: 0 }))).toBeUndefined();
  await select(ready.displayName);
  const action = findAction(t('onboarding.provisionCount', { count: 1 }));
  expect(action.props.disabled).toBe(false);
  let parent = action.parent;
  while (parent) {
    expect(parent.type).not.toBe(ScrollView);
    expect(parent.type).not.toBe('ScrollView');
    parent = parent.parent;
  }
  await select(ready.displayName);
  expect(root.root.findAllByType(Button).map((node) => node.props.label)).toEqual([
    t('onboarding.addWorker'),
  ]);
});

it.each(['vi', 'en'] as const)(
  'creates one account and sends its documents only after the separate send action in %s',
  async (language) => {
    await setLanguage(language);
    const created: WorkerOnboardingDraft = {
      ...ready,
      workerId: 'worker-created',
      workerVersion: 8,
      canProvision: false,
      canSubmit: true,
    };
    let provisioned = false;
    client.listWorkerOnboardingDrafts.mockImplementation(async () => ({
      items: [provisioned ? created : ready],
    }));
    client.provisionWorkerOnboardingBatch.mockImplementationOnce(async () => {
      provisioned = true;
      return { items: [{ id: ready.id, status: 'SUCCEEDED', workerId: 'worker-created' }] };
    });
    await mount();
    await select(ready.displayName);
    await act(async () => findAction(t('onboarding.provisionCount', { count: 1 })).props.onPress());
    await vi.waitFor(() =>
      expect(JSON.stringify(root.toJSON())).toContain(t('onboarding.provisioned')),
    );
    expect(client.provisionWorkerOnboardingBatch).toHaveBeenCalledWith(
      'token',
      'site',
      'contractor',
      [{ id: ready.id, version: ready.version }],
    );
    expect(sendWorkerDocumentsBatch).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(JSON.stringify(root.toJSON())).toContain(t('onboarding.readyToSubmit')),
    );
    await select(ready.displayName);
    await vi.waitFor(() =>
      expect(findAction(t('onboarding.sendCount', { count: 1 })).props.disabled).toBe(false),
    );
    await act(async () => findAction(t('onboarding.sendCount', { count: 1 })).props.onPress());
    await vi.waitFor(() =>
      expect(JSON.stringify(root.toJSON())).toContain(t('onboarding.submitted')),
    );
    expect(sendWorkerDocumentsBatch).toHaveBeenCalledWith('token', 'site', 'contractor', [
      { id: 'worker-created', version: 8 },
    ]);
    expect(client.provisionWorkerOnboardingBatch).toHaveBeenCalledTimes(1);
  },
);

it('counts only eligible selections and prevents sending a row without its Worker version', async () => {
  client.listWorkerOnboardingDrafts.mockResolvedValue({
    items: [
      ready,
      {
        ...partial,
        canProvision: false,
        canSubmit: true,
        workerId: 'worker-created',
        workerVersion: null,
      },
    ],
  });
  await mount();
  await select(ready.displayName);
  await select(partial.displayName);
  expect(findAction(t('onboarding.provisionCount', { count: 1 })).props.disabled).toBe(false);
  expect(findAction(t('onboarding.sendCount', { count: 0 })).props.disabled).toBe(true);
  expect(sendWorkerDocumentsBatch).not.toHaveBeenCalled();
});

it('sends the selected draft versions in one provision request and renders a failure on its row', async () => {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root = create(
      <QueryClientProvider client={cache}>
        <WorkerOnboarding onOpenWorker={() => undefined} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() =>
    expect(
      root.root.findAllByType(Pressable).filter((p) => p.props.accessibilityRole === 'checkbox'),
    ).toHaveLength(2),
  );
  const checkboxes = root.root
    .findAllByType(Pressable)
    .filter((p) => p.props.accessibilityRole === 'checkbox');
  await act(async () => checkboxes.forEach((p) => p.props.onPress()));
  const action = root.root
    .findAllByType(Button)
    .find((p) => p.props.label === t('onboarding.provisionCount', { count: 2 }))!;
  await act(async () => action.props.onPress());
  await vi.waitFor(() => expect(JSON.stringify(root.toJSON())).toContain('Changed on server'));
  expect(client.provisionWorkerOnboardingBatch).toHaveBeenCalledWith(
    'token',
    'site',
    'contractor',
    [
      { id: 'ready', version: 5 },
      { id: 'partial', version: 2 },
    ],
  );
});
