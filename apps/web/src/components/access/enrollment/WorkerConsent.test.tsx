// @vitest-environment jsdom
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { SmartSiteManagementClient, type WorkerResponse } from '@smartsite/api-client';
import i18n from '../../../i18n';
import { WorkerEnrollmentView } from './WorkerEnrollmentView';

vi.mock('./gateCameraSession', () => ({
  GateCameraSession: class {
    async start() {}
    stop() {}
  },
}));

function makeWorker(id: string, displayName: string, externalId: string): WorkerResponse {
  return {
    id,
    siteId: 'site-1',
    contractorId: 'contractor-1',
    userId: null,
    externalId,
    displayName,
    isActive: true,
    createdAt: '2026-12-09T00:00:00.000Z',
  };
}

function createTestCache() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

it.each([false, true])(
  'requires personal consent with a directly supplied Worker=%s and defaults safety consent choices to unchecked []',
  async (directWorker) => {
    const user = userEvent.setup();
    const cache = createTestCache();
    const worker1 = makeWorker('worker-1', 'Synthetic Worker', 'W-1');
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkers').mockResolvedValue({
      items: [worker1],
      total: 1,
    });
    const accounts = vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers');
    vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
      null as never,
    );
    const start = vi
      .spyOn(SmartSiteManagementClient.prototype, 'startFaceEnrollment')
      .mockResolvedValue({
        id: 'session-1',
        workerId: 'worker-1',
        consentToken: 'c'.repeat(64),
        consentVersion: 'v2.0-2026',
        status: 'PENDING',
        acceptedSampleCount: 0,
        startedAt: '2026-12-09T00:00:00.000Z',
        createdAt: '2026-12-09T00:00:00.000Z',
        completedAt: null,
      });
    const confirm = vi
      .spyOn(SmartSiteManagementClient.prototype, 'confirmWorkerFaceConsent')
      .mockResolvedValue({} as never);
    const quality = vi.spyOn(SmartSiteManagementClient.prototype, 'checkFaceEnrollmentQuality');
    render(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-1"
          canManageAccounts={false}
          worker={directWorker ? worker1 : undefined}
        />
      </QueryClientProvider>,
    );
    if (!directWorker) {
      await screen.findByRole('option', { name: /Synthetic Worker/ });
      await user.selectOptions(
        screen.getByLabelText('Existing Worker profile (account optional)'),
        'worker-1',
      );
    }
    const ppeCheckbox = screen.getByLabelText(
      /PPE monitoring identity suggestion/i,
    ) as HTMLInputElement;
    const zoneCheckbox = screen.getByLabelText(
      /Restricted Zone permission verification & identity suggestion/i,
    ) as HTMLInputElement;
    expect(ppeCheckbox.checked).toBe(false);
    expect(zoneCheckbox.checked).toBe(false);
    expect(screen.getByText(/exclusively at designated gate control checkpoints/i)).toBeTruthy();
    expect(
      screen.getByText(
        /compare my face-identified Worker profile against configured Zone permissions/i,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/never makes an automatic access or violation decision/i)).toBeNull();

    const begin = screen.getByRole('button', { name: /Begin Guided Face Captures/ });
    expect((begin as HTMLButtonElement).disabled).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(quality).not.toHaveBeenCalled();
    expect(accounts).not.toHaveBeenCalled();
    await user.click(await screen.findByLabelText(/Worker confirmation: I am Synthetic Worker/));
    await waitFor(() => expect((begin as HTMLButtonElement).disabled).toBe(false));
    await user.click(begin);
    await waitFor(() => expect(confirm).toHaveBeenCalledWith('session-1', 'c'.repeat(64), []));
    expect(start).toHaveBeenCalledWith('synthetic-token', 'worker-1', 'v2.0-2026');
    expect(quality).not.toHaveBeenCalled();
    cache.clear();
  },
);

describe('optional safety monitoring face consent scopes (EN/VI)', () => {
  it.each([
    {
      label: 'PPE only (SAFETY_MF05)',
      clicks: ['ppe'] as const,
      expectedPurposes: ['SAFETY_MF05'],
      enScopePattern: /designated gate checkpoints plus optional PPE monitoring/i,
      viScopePattern: /điểm kiểm soát cổng chỉ định và tùy chọn gợi ý danh tính khi giám sát PPE/i,
      mustExcludeGateOnlyEn: /exclusively at designated gate control checkpoints/i,
      mustExcludeGateOnlyVi: /chỉ được thực hiện tại các điểm kiểm soát cổng chỉ định/i,
    },
    {
      label: 'PPE plus live names (SAFETY_MF05)',
      clicks: ['ppe', 'live'] as const,
      expectedPurposes: ['SAFETY_MF05'],
      enScopePattern: /designated gate checkpoints plus optional PPE monitoring/i,
      viScopePattern: /điểm kiểm soát cổng chỉ định và tùy chọn gợi ý danh tính khi giám sát PPE/i,
      mustExcludeGateOnlyEn: /exclusively at designated gate control checkpoints/i,
      mustExcludeGateOnlyVi: /chỉ được thực hiện tại các điểm kiểm soát cổng chỉ định/i,
    },
    {
      label: 'Restricted Zone only (SAFETY_MF06)',
      clicks: ['zone'] as const,
      expectedPurposes: ['SAFETY_MF06'],
      enScopePattern:
        /designated gate checkpoints plus optional restricted-zone monitoring, where SmartSite compares your face-identified Worker profile against configured Zone permissions/i,
      viScopePattern:
        /điểm kiểm soát cổng chỉ định và tùy chọn giám sát khu vực hạn chế, trong đó SmartSite đối chiếu hồ sơ công nhân nhận diện từ khuôn mặt với quyền vào khu vực đã cấu hình/i,
      mustExcludeGateOnlyEn: /exclusively at designated gate control checkpoints/i,
      mustExcludeGateOnlyVi: /chỉ được thực hiện tại các điểm kiểm soát cổng chỉ định/i,
    },
    {
      label: 'both Zone then PPE submitted in canonical order [SAFETY_MF05, SAFETY_MF06]',
      clicks: ['zone', 'ppe'] as const,
      expectedPurposes: ['SAFETY_MF05', 'SAFETY_MF06'],
      enScopePattern:
        /designated gate checkpoints, optional PPE monitoring name suggestions for human review, and optional restricted-zone monitoring where SmartSite compares your face-identified Worker profile against configured Zone permissions/i,
      viScopePattern:
        /điểm kiểm soát cổng chỉ định, tùy chọn gợi ý danh tính khi giám sát PPE để nhân sự kiểm tra lại, và tùy chọn giám sát khu vực hạn chế nơi SmartSite đối chiếu hồ sơ công nhân nhận diện từ khuôn mặt với quyền vào khu vực đã cấu hình/i,
      mustExcludeGateOnlyEn: /exclusively at designated gate control checkpoints/i,
      mustExcludeGateOnlyVi: /chỉ được thực hiện tại các điểm kiểm soát cổng chỉ định/i,
    },
  ])(
    'submits $label and updates scope copy accurately in EN and VI',
    async ({
      clicks,
      expectedPurposes,
      enScopePattern,
      viScopePattern,
      mustExcludeGateOnlyEn,
      mustExcludeGateOnlyVi,
    }) => {
      for (const language of ['en', 'vi'] as const) {
        await i18n.changeLanguage(language);
        const user = userEvent.setup();
        const cache = createTestCache();
        const worker1 = makeWorker('worker-1', 'Synthetic Worker', 'W-1');
        vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
          null as never,
        );
        vi.spyOn(SmartSiteManagementClient.prototype, 'startFaceEnrollment').mockResolvedValue({
          id: `session-${language}`,
          workerId: 'worker-1',
          consentToken: 'd'.repeat(64),
          consentVersion: 'v2.0-2026',
          status: 'PENDING',
          acceptedSampleCount: 0,
          startedAt: '2026-12-09T00:00:00.000Z',
          createdAt: '2026-12-09T00:00:00.000Z',
          completedAt: null,
        });
        const confirm = vi
          .spyOn(SmartSiteManagementClient.prototype, 'confirmWorkerFaceConsent')
          .mockResolvedValue({} as never);

        render(
          <QueryClientProvider client={cache}>
            <WorkerEnrollmentView
              apiUrl="https://api.example.test"
              token="synthetic-token"
              siteId="site-1"
              sessionScope="rep-1"
              canManageAccounts={false}
              worker={worker1}
            />
          </QueryClientProvider>,
        );

        const ppeCheckbox = screen.getByLabelText(
          language === 'vi'
            ? /gợi ý danh tính khi giám sát đồ bảo hộ PPE/i
            : /PPE monitoring identity suggestion/i,
        ) as HTMLInputElement;
        const zoneCheckbox = screen.getByLabelText(
          language === 'vi'
            ? /đối chiếu quyền khu vực hạn chế & gợi ý danh tính/i
            : /Restricted Zone permission verification & identity suggestion/i,
        ) as HTMLInputElement;

        expect(ppeCheckbox.checked).toBe(false);
        expect(zoneCheckbox.checked).toBe(false);

        for (const target of clicks) {
          if (target === 'live') {
            const live = () =>
              screen.getByLabelText(
                language === 'vi'
                  ? /Gợi ý tên tôi trên video trực tiếp/i
                  : /Suggest my name on live video/i,
              ) as HTMLInputElement;
            expect(live().checked).toBe(false);
            await user.click(live());
            await user.click(ppeCheckbox);
            await user.click(ppeCheckbox);
            expect(live().checked).toBe(false);
            await user.click(live());
          } else {
            await user.click(target === 'ppe' ? ppeCheckbox : zoneCheckbox);
          }
        }

        expect(screen.getByText(language === 'vi' ? viScopePattern : enScopePattern)).toBeTruthy();
        expect(
          screen.queryByText(language === 'vi' ? mustExcludeGateOnlyVi : mustExcludeGateOnlyEn),
        ).toBeNull();

        await user.click(
          screen.getByLabelText(
            language === 'vi'
              ? /Xác nhận của công nhân: Tôi là Synthetic Worker/
              : /Worker confirmation: I am Synthetic Worker/,
          ),
        );
        const begin = screen.getByRole('button', {
          name:
            language === 'vi'
              ? /Bắt đầu chụp khuôn mặt theo hướng dẫn/
              : /Begin Guided Face Captures/,
        });
        await user.click(begin);

        await waitFor(() =>
          expect(confirm).toHaveBeenCalledWith(
            `session-${language}`,
            'd'.repeat(64),
            expectedPurposes,
            ...(clicks.some((item) => item === 'live') ? ['mf05-live-v1'] : []),
          ),
        );

        cache.clear();
        cleanup();
        vi.restoreAllMocks();
      }
    },
  );
});

describe('safety consent selection resets when worker or session changes', () => {
  it('resets consent and optional safety checkboxes when direct worker prop or sessionScope changes', async () => {
    const user = userEvent.setup();
    const cache = createTestCache();
    const worker1 = makeWorker('worker-1', 'Worker One', 'W-1');
    const worker2 = makeWorker('worker-2', 'Worker Two', 'W-2');
    vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
      null as never,
    );

    const { rerender } = render(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-1"
          canManageAccounts={false}
          worker={worker1}
        />
      </QueryClientProvider>,
    );

    const ppeCheckbox = screen.getByLabelText(
      /PPE monitoring identity suggestion/i,
    ) as HTMLInputElement;
    const zoneCheckbox = screen.getByLabelText(
      /Restricted Zone permission verification & identity suggestion/i,
    ) as HTMLInputElement;
    const personalCheckbox = screen.getByLabelText(
      /Worker confirmation: I am Worker One/,
    ) as HTMLInputElement;

    await user.click(ppeCheckbox);
    await user.click(zoneCheckbox);
    await user.click(personalCheckbox);
    expect(ppeCheckbox.checked).toBe(true);
    expect(zoneCheckbox.checked).toBe(true);
    expect(personalCheckbox.checked).toBe(true);

    // Switch worker prop
    rerender(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-1"
          canManageAccounts={false}
          worker={worker2}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
      ).toBe(false);
      expect(
        (
          screen.getByLabelText(
            /Restricted Zone permission verification & identity suggestion/i,
          ) as HTMLInputElement
        ).checked,
      ).toBe(false);
      expect(
        (screen.getByLabelText(/Worker confirmation: I am Worker Two/) as HTMLInputElement).checked,
      ).toBe(false);
    });
    expect(screen.getByText(/exclusively at designated gate control checkpoints/i)).toBeTruthy();

    // Tick again and change sessionScope
    await user.click(screen.getByLabelText(/PPE monitoring identity suggestion/i));
    await user.click(screen.getByLabelText(/Worker confirmation: I am Worker Two/));
    expect(
      (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
    ).toBe(true);

    rerender(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-2"
          canManageAccounts={false}
          worker={worker2}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
      ).toBe(false);
      expect(
        (screen.getByLabelText(/Worker confirmation: I am Worker Two/) as HTMLInputElement).checked,
      ).toBe(false);
    });
    cache.clear();
  });

  it('resets optional safety checkboxes when switching selected worker dropdown or clicking New Enrollment Session', async () => {
    const user = userEvent.setup();
    const cache = createTestCache();
    const worker1 = makeWorker('worker-1', 'Worker One', 'W-1');
    const worker2 = makeWorker('worker-2', 'Worker Two', 'W-2');
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkers').mockResolvedValue({
      items: [worker1, worker2],
      total: 2,
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
      null as never,
    );

    render(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-1"
          canManageAccounts={false}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('option', { name: /Worker One/ });
    const workerSelect = screen.getByLabelText('Existing Worker profile (account optional)');
    await user.selectOptions(workerSelect, 'worker-1');
    await screen.findByLabelText(/Worker confirmation: I am Worker One/);

    await user.click(screen.getByLabelText(/PPE monitoring identity suggestion/i));
    await user.click(
      screen.getByLabelText(/Restricted Zone permission verification & identity suggestion/i),
    );
    expect(
      (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (
        screen.getByLabelText(
          /Restricted Zone permission verification & identity suggestion/i,
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);

    // Switch selected worker in dropdown
    await user.selectOptions(workerSelect, 'worker-2');
    await screen.findByLabelText(/Worker confirmation: I am Worker Two/);
    expect(
      (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
    ).toBe(false);
    expect(
      (
        screen.getByLabelText(
          /Restricted Zone permission verification & identity suggestion/i,
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);

    // Tick again and click New Enrollment Session
    await user.click(
      screen.getByLabelText(/Restricted Zone permission verification & identity suggestion/i),
    );
    expect(
      (
        screen.getByLabelText(
          /Restricted Zone permission verification & identity suggestion/i,
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: /New Enrollment Session/i }));
    expect(
      (
        screen.getByLabelText(
          /Restricted Zone permission verification & identity suggestion/i,
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
    cache.clear();
  });

  it('starts a fresh enrollment session instead of replaying a stale session if safety consent changes after a failed confirm', async () => {
    const user = userEvent.setup();
    const cache = createTestCache();
    const worker1 = makeWorker('worker-1', 'Worker One', 'W-1');
    vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
      null as never,
    );
    const start = vi
      .spyOn(SmartSiteManagementClient.prototype, 'startFaceEnrollment')
      .mockResolvedValueOnce({
        id: 'session-1',
        workerId: 'worker-1',
        consentToken: 'a'.repeat(64),
        consentVersion: 'v2.0-2026',
        status: 'PENDING',
        acceptedSampleCount: 0,
        startedAt: '2026-12-09T00:00:00.000Z',
        createdAt: '2026-12-09T00:00:00.000Z',
        completedAt: null,
      })
      .mockResolvedValueOnce({
        id: 'session-2',
        workerId: 'worker-1',
        consentToken: 'b'.repeat(64),
        consentVersion: 'v2.0-2026',
        status: 'PENDING',
        acceptedSampleCount: 0,
        startedAt: '2026-12-09T00:00:01.000Z',
        createdAt: '2026-12-09T00:00:01.000Z',
        completedAt: null,
      });
    const cancel = vi
      .spyOn(SmartSiteManagementClient.prototype, 'cancelFaceEnrollment')
      .mockResolvedValue(undefined as never);
    const confirm = vi
      .spyOn(SmartSiteManagementClient.prototype, 'confirmWorkerFaceConsent')
      .mockRejectedValueOnce(new Error('Temporary network issue'))
      .mockResolvedValueOnce({} as never);

    render(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-1"
          canManageAccounts={false}
          worker={worker1}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByLabelText(/Worker confirmation: I am Worker One/));
    const begin = screen.getByRole('button', { name: /Begin Guided Face Captures/ });
    await user.click(begin);
    await waitFor(() => expect(confirm).toHaveBeenCalledWith('session-1', 'a'.repeat(64), []));
    await screen.findByRole('alert');

    // Change optional safety consent before retrying -> must NOT replay session-1 with mismatched purposes
    await user.click(screen.getByLabelText(/PPE monitoring identity suggestion/i));
    await user.click(begin);

    await waitFor(() =>
      expect(confirm).toHaveBeenLastCalledWith('session-2', 'b'.repeat(64), ['SAFETY_MF05']),
    );
    expect(start).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledWith('synthetic-token', 'session-1');
    cache.clear();
  });

  it('replays the same session when retrying a failed confirm with unchanged safety purposes', async () => {
    const user = userEvent.setup();
    const cache = createTestCache();
    const worker1 = makeWorker('worker-1', 'Worker One', 'W-1');
    vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
      null as never,
    );
    const start = vi
      .spyOn(SmartSiteManagementClient.prototype, 'startFaceEnrollment')
      .mockResolvedValue({
        id: 'session-1',
        workerId: 'worker-1',
        consentToken: 'a'.repeat(64),
        consentVersion: 'v2.0-2026',
        status: 'PENDING',
        acceptedSampleCount: 0,
        startedAt: '2026-12-09T00:00:00.000Z',
        createdAt: '2026-12-09T00:00:00.000Z',
        completedAt: null,
      });
    const cancel = vi
      .spyOn(SmartSiteManagementClient.prototype, 'cancelFaceEnrollment')
      .mockResolvedValue(undefined as never);
    const confirm = vi
      .spyOn(SmartSiteManagementClient.prototype, 'confirmWorkerFaceConsent')
      .mockRejectedValueOnce(new Error('Temporary network issue'))
      .mockResolvedValueOnce({} as never);

    render(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-1"
          canManageAccounts={false}
          worker={worker1}
        />
      </QueryClientProvider>,
    );

    await user.click(
      screen.getByLabelText(/Restricted Zone permission verification & identity suggestion/i),
    );
    await user.click(screen.getByLabelText(/Worker confirmation: I am Worker One/));
    const begin = screen.getByRole('button', { name: /Begin Guided Face Captures/ });
    await user.click(begin);
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith('session-1', 'a'.repeat(64), ['SAFETY_MF06']),
    );
    await screen.findByRole('alert');

    // Retry with identical selection -> reuses session-1
    await user.click(begin);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenLastCalledWith('session-1', 'a'.repeat(64), ['SAFETY_MF06']);
    expect(start).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    cache.clear();
  });

  it('resets optional safety checkboxes when switching target account or siteId', async () => {
    const user = userEvent.setup();
    const cache = createTestCache();
    vi.spyOn(SmartSiteManagementClient.prototype, 'listUsers').mockResolvedValue({
      items: [
        {
          id: 'user-1',
          username: 'worker.one',
          displayName: 'Worker One',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: 'WORKER', siteId: 'site-1' }],
        },
        {
          id: 'user-2',
          username: 'worker.two',
          displayName: 'Worker Two',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: 'WORKER', siteId: 'site-1' }],
        },
      ],
      total: 2,
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkers').mockResolvedValue({
      items: [
        { ...makeWorker('worker-1', 'Worker One', 'W-1'), userId: 'user-1' },
        { ...makeWorker('worker-2', 'Worker Two', 'W-2'), userId: 'user-2' },
      ],
      total: 2,
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue(
      null as never,
    );

    const { rerender } = render(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-1"
          sessionScope="rep-1"
          canManageAccounts
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('option', { name: /worker\.one/ });
    const accountSelect = screen.getByLabelText(/Target Account/i);
    await user.selectOptions(accountSelect, 'user-1');
    await screen.findByLabelText(/Worker confirmation: I am Worker One/);

    await user.click(screen.getByLabelText(/PPE monitoring identity suggestion/i));
    await user.click(
      screen.getByLabelText(/Restricted Zone permission verification & identity suggestion/i),
    );
    expect(
      (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
    ).toBe(true);

    // Switch target account
    await user.selectOptions(accountSelect, 'user-2');
    await screen.findByLabelText(/Worker confirmation: I am Worker Two/);
    expect(
      (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
    ).toBe(false);
    expect(
      (
        screen.getByLabelText(
          /Restricted Zone permission verification & identity suggestion/i,
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);

    // Tick again and change siteId
    await user.click(screen.getByLabelText(/PPE monitoring identity suggestion/i));
    expect(
      (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
    ).toBe(true);

    rerender(
      <QueryClientProvider client={cache}>
        <WorkerEnrollmentView
          apiUrl="https://api.example.test"
          token="synthetic-token"
          siteId="site-2"
          sessionScope="rep-1"
          canManageAccounts
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        (screen.getByLabelText(/PPE monitoring identity suggestion/i) as HTMLInputElement).checked,
      ).toBe(false);
    });
    cache.clear();
  });
});
