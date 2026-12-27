// @vitest-environment jsdom
import { incidentDraft } from './incident-draft';
import i18n from '../../i18n';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmartSiteManagementClient, type SafetyAlertDetailResponse } from '@smartsite/api-client';
import { IncidentOccurrenceFields } from './IncidentCreationFields';
import { useIncidentOccurrence } from './use-incident-occurrence';
import { CommandForm } from './SafetyWorkflowUi';
import type { WorkflowProps } from './safety-workflow';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const alert = (id: string, lastDetectedAt: string, zoneId: string): SafetyAlertDetailResponse => ({
  id,
  siteId: 'site',
  zoneId,
  incidentId: null,
  candidateWorkerId: null,
  alertType: 'PPE_VIOLATION',
  candidateSubtype: 'PPE_HARD_HAT_MISSING',
  status: 'CONFIRMED',
  firstDetectedAt: '2026-01-01T00:00:00Z',
  lastDetectedAt,
  detectionCount: 1,
  revision: 1,
  createdAt: '',
  updatedAt: '',
  detections: [],
  detectionsTotal: 0,
  reviews: [],
  reviewsTotal: 0,
});
it('drafts only distinct selected findings in the current language', async () => {
  const helmet = alert('a', '2026-01-02T01:00:00Z', 'zone-a');
  const vest = { ...helmet, id: 'b', candidateSubtype: 'PPE_SAFETY_VEST_MISSING' };
  expect(incidentDraft([])).toEqual({ title: '', description: '' });
  expect(incidentDraft([{ ...helmet, candidateSubtype: 'UNRECOGNIZED' }]).title).toBe(
    'Ppe violation',
  );
  await i18n.changeLanguage('vi');
  expect(incidentDraft([helmet, vest, { ...helmet, id: 'c' }])).toEqual({
    title: 'Thiếu mũ bảo hộ, Thiếu áo phản quang',
    description: 'Camera ghi nhận thiếu mũ bảo hộ, thiếu áo phản quang.',
  });
});
function mount(
  ids: string[] = [],
  invalidSource = false,
  transform: (source: SafetyAlertDetailResponse) => SafetyAlertDetailResponse = (source) => source,
) {
  const client = new SmartSiteManagementClient('http://local');
  const serverNow = new Date(Date.now() - 86400000).toISOString();
  vi.spyOn(client, 'safetyServerTime').mockResolvedValue({ now: serverNow });
  vi.spyOn(client, 'listZones').mockResolvedValue({
    items: [
      {
        id: 'zone-a',
        siteId: 'site',
        name: 'Storage',
        code: 'Z',
        type: 'STANDARD',
        restrictionPolicy: 'NONE',
        requiredPpe: [],
        configurationLocked: false,
        createdAt: '',
      },
    ],
    total: 1,
  });
  const sources = vi
    .spyOn(client, 'getSafetyAlert')
    .mockImplementation(async (_token, _site, id) =>
      transform(
        alert(
          id,
          invalidSource
            ? 'invalid'
            : id === 'a'
              ? '2026-01-02T03:04:05.678Z'
              : '2026-01-02T04:05:06.789Z',
          id === 'a' ? 'zone-a' : 'zone-b',
        ),
      ),
    );
  const submit = vi.fn();
  const p: WorkflowProps = {
    client,
    apiUrl: 'http://local',
    siteId: 'site',
    scope: 'safety',
    token: 'token',
    user: {
      id: 'safety',
      username: 'safety',
      displayName: 'Safety',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: 'site' }],
    },
  };
  function Form() {
    const source = useIncidentOccurrence(p, ids, true);
    return (
      <CommandForm
        pending={false}
        disabled={source.loading || !!source.error}
        validate={source.validate}
        label="Create"
        onSubmit={submit}
      >
        <IncidentOccurrenceFields p={p} source={source} />
      </CommandForm>
    );
  }
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Form />
    </QueryClientProvider>,
  );
  return { submit, sources, serverNow, client };
}
it('compares full manual instants against server time even when browser clock is ahead', async () => {
  const { submit, serverNow } = mount();
  const input = await screen.findByLabelText('Occurred at');
  await screen.findByRole('option', { name: 'Storage' });
  expect(input).toHaveProperty('type', 'datetime-local');
  expect(screen.getByLabelText('Zone')).toHaveProperty('tagName', 'SELECT');
  const local = (value: string) =>
    new Date(Date.parse(value) - new Date(value).getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, -1);
  fireEvent.change(input, {
    target: { value: local(new Date(Date.parse(serverNow) + 3600000).toISOString()) },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByText('The occurrence time cannot be in the future.')).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(input, {
    target: { value: local(new Date(Date.parse(serverNow) - 1000).toISOString()) },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  expect(submit).toHaveBeenCalledOnce();
});
it('resolves every selected source independently of alert pagination and shows multiple zones', async () => {
  const { sources, submit } = mount(['a', 'b']);
  await screen.findByText('Multiple zones');
  expect(screen.queryByRole('textbox', { name: 'Occurred at' })).toBeNull();
  expect(document.querySelector('input[name="occurredAt"]')).toBeNull();
  expect(screen.getByText(/latest detection/)).toBeTruthy();
  expect(sources).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
});
it('fails closed without crashing when source metadata has an invalid timestamp', async () => {
  const { submit } = mount(['a'], true);
  await screen.findByText(/latest detection/);
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByText('Source time is unavailable. Please retry.')).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
});

it.each([
  ['already linked', { incidentId: 'other-incident' }],
  ['dismissed', { status: 'DISMISSED' as const }],
  ['different site', { siteId: 'other-site' }],
  ['different alert', { id: 'unexpected-alert' }],
])(
  'blocks a changed source (%s) while preserving the original selected IDs',
  async (_label, patch) => {
    const { submit } = mount(['a'], false, (source) => ({ ...source, ...patch }));
    await screen.findByTestId('incident-sources-changed');
    expect(document.querySelector<HTMLInputElement>('input[name="alertIds"]')?.value).toBe('a');
    fireEvent.submit(screen.getByRole('button', { name: 'Create' }).closest('form')!);
    expect(submit).not.toHaveBeenCalled();
  },
);
it('keeps selected source IDs without rendering or requesting their evidence again', async () => {
  const { client } = mount(['a', 'b'], false, (source) => ({
    ...source,
    detections: [
      {
        eventId: 'shared-event',
        cameraExternalId: 'camera-a',
        capturedAt: source.lastDetectedAt,
        processingStatus: 'PROCESSED',
        evidence: [{ index: 0, kind: 'FRAME', available: true }],
      },
    ],
  }));
  const evidence = vi.spyOn(client, 'getSafetyAlertEvidence');
  await screen.findByText(/latest detection/);
  expect(evidence).not.toHaveBeenCalled();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByRole('list')).toBeNull();
  expect(
    Array.from(document.querySelectorAll<HTMLInputElement>('input[name="alertIds"]')).map(
      (input) => input.value,
    ),
  ).toEqual(['a', 'b']);
});
