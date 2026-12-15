// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkerAttendanceDetailPanel } from './WorkerAttendanceDetailPanel';
import i18n from '../../../i18n';

const api = vi.hoisted(() => ({
  attendanceWorkers: vi.fn(),
  attendanceDayDetail: vi.fn(),
  nonWorkPassages: vi.fn(),
}));
vi.mock('@smartsite/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@smartsite/api-client')>()),
  SmartSiteManagementClient: class {
    constructor() {
      return api;
    }
  },
}));
let cache: QueryClient;
afterEach(async () => {
  cleanup();
  cache?.clear();
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
});

it.each([null, 0, 420])(
  'shows provisional hours until confirmed and respects confirmed=%s and zero exit allowance',
  async (confirmedMinutes) => {
    api.nonWorkPassages.mockResolvedValue({ items: [], total: 0, offset: 0, limit: 10 });
    api.attendanceWorkers.mockResolvedValue({
      items: [
        {
          workerId: 'worker',
          workerName: 'Synthetic Worker',
          workerCode: 'W1',
          todayStatus: 'PRESENT',
          totalMinutes: 0,
          regularMinutes: 0,
          overtimeMinutes: 0,
          provisionalMinutes: 60,
          confirmedDays: 0,
          requiredDays: 1,
          presentDays: 1,
          absentDays: 0,
          reviewDays: 0,
          attendanceRate: 100,
          shifts: [],
          daily: [
            {
              workDate: '2026-10-15',
              attendanceDayId: 'day',
              shifts: [],
              status: 'PRESENT',
              hoursStatus: 'PROVISIONAL',
              regularMinutes: 480,
              overtimeMinutes: 0,
              totalMinutes: 0,
              provisionalMinutes: confirmedMinutes === 0 ? 0 : 60,
              anomalies: [],
            },
          ],
        },
      ],
    });
    api.attendanceDayDetail.mockResolvedValue({
      day: {
        startsAt: '2026-10-15T08:00:00Z',
        endsAt: '2026-10-15T17:00:00Z',
        regularMinutes: 480,
        overtimeMinutes: 0,
        provisionalMinutes: 60,
        confirmedMinutes,
        exitCount: 1,
        maxExitCount: 0,
        deductedMinutes: confirmedMinutes === 0 ? 0 : 1,
      },
      sessions: [
        {
          id: 'session',
          effectiveInAt: '2026-10-15T08:00:28.983Z',
          effectiveOutAt: '2026-10-15T08:04:11.686Z',
          rawInAt: '2026-10-15T08:00:28.983Z',
          rawOutAt: '2026-10-15T08:04:11.686Z',
          workedMinutes: 3,
          status: 'MATCHED',
          ignoreReason: 'Worker-authored note',
        },
      ],
    });
    cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cache}>
        <WorkerAttendanceDetailPanel
          apiUrl="https://example.test"
          token="synthetic"
          siteId="site"
          sessionScope="worker"
          workerId="worker"
          fromDate="2026-10-15"
          toDate="2026-10-15"
          timezone="UTC"
          onBack={() => {}}
          onPreviousWeek={() => {}}
          onNextWeek={() => {}}
        />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'View details' }));
    const labels = await screen.findAllByText('Working Hours');
    const label = labels.find((element) =>
      element.parentElement?.querySelector('.text-emerald-700'),
    )!;
    const expected =
      confirmedMinutes === null ? 'Pending review' : confirmedMinutes === 0 ? '0h 0m' : '7h 0m';
    expect(within(label.parentElement!).getByText(expected)).toBeTruthy();
    expect(screen.getAllByRole('columnheader', { name: 'Working Hours' })).toHaveLength(1);
    expect(screen.getAllByRole('columnheader', { name: 'Regular' })[0]).toBeTruthy();
    expect(screen.getAllByRole('columnheader', { name: 'Overtime' })[0]).toBeTruthy();
    expect(screen.queryByText('0h 3m 42s')).toBeNull();
    expect(screen.getByText('Effective: 08:00:28 – 08:04:11')).toBeTruthy();
    expect(screen.getByText(`${confirmedMinutes === 0 ? 0 : 1} mins`)).toBeTruthy();
    expect(screen.queryByText(/^-\d+ mins$/)).toBeNull();
    expect(screen.queryByText('8h 0m', { selector: '.text-emerald-700' })).toBeNull();
    expect(screen.getByText(/max.*0/i)).toBeTruthy();
    expect(screen.getByText('Check-in/out matched')).toBeTruthy();
    expect(screen.queryByText('MATCHED')).toBeNull();
    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(screen.getByRole('button', { name: 'Ẩn chi tiết' })).toBeTruthy();
    expect(screen.getByText(`${confirmedMinutes === 0 ? 0 : 1} phút`)).toBeTruthy();
    expect(screen.queryByText(/^-\d+ phút$/)).toBeNull();
    expect(screen.getByText('Đã ghép lượt vào / ra')).toBeTruthy();
    expect(screen.getAllByText('Giờ làm việc').length).toBeGreaterThan(0);
    expect(screen.getByText('Hiệu lực: 08:00:28 – 08:04:11')).toBeTruthy();
    expect(screen.getByText('Thực tế: 08:00:28 – 08:04:11')).toBeTruthy();
    expect(screen.queryByText('0 giờ 3 phút 42 giây')).toBeNull();
    expect(screen.getByText('Worker-authored note')).toBeTruthy();
    expect(screen.queryByText('0h 0m')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hide details' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Ẩn chi tiết' }));
    expect(screen.getByRole('button', { name: 'Xem chi tiết' })).toBeTruthy();
    expect(api.nonWorkPassages).not.toHaveBeenCalled();
    const views = screen.getByRole('group', { name: 'Các chế độ xem chấm công' });
    expect(
      within(views)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Bản ghi chấm công', 'Chi tiết bảng công', 'Ra/vào ngoài công việc']);
    await userEvent.click(within(views).getByRole('button', { name: 'Ra/vào ngoài công việc' }));
    expect(
      await screen.findByText('Không có phiên ngoài công việc trong khoảng ngày này.'),
    ).toBeTruthy();
    expect(api.nonWorkPassages).toHaveBeenCalledWith(
      'synthetic',
      'site',
      expect.objectContaining({ workerId: 'worker' }),
    );
    expect(
      within(views)
        .getByRole('button', { name: 'Ra/vào ngoài công việc' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    await userEvent.click(within(views).getByRole('button', { name: 'Bản ghi chấm công' }));
    expect(screen.queryByRole('region', { name: 'Lịch sử ra/vào ngoài công việc' })).toBeNull();
  },
);
