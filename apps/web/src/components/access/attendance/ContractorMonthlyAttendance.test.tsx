// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmartSiteManagementClient } from '@smartsite/api-client';
import i18n from '../../../i18n';
import { ContractorMonthlyAttendance } from './ContractorMonthlyAttendance';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('loads only when opened, uses the selected full month and caches reopening', async () => {
  await i18n.changeLanguage('en');
  const list = vi
    .spyOn(SmartSiteManagementClient.prototype, 'attendanceWorkers')
    .mockResolvedValue({
      items: [
        {
          workerId: 'worker',
          workerName: 'Synthetic Worker',
          workerCode: 'W1',
          regularMinutes: 10560,
          overtimeMinutes: 720,
          totalMinutes: 11280,
          provisionalMinutes: 999,
        },
      ],
      total: 21,
    } as Awaited<ReturnType<SmartSiteManagementClient['attendanceWorkers']>>);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={cache}>
      <ContractorMonthlyAttendance
        apiUrl="https://example.test"
        token="synthetic"
        siteId="site"
        sessionScope="rep"
      />
    </QueryClientProvider>,
  );
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Monthly attendance' }));
  expect(await screen.findByText('188h 0m')).toBeTruthy();
  expect(screen.queryByText(/Provisional/)).toBeNull();
  fireEvent.click(screen.getByLabelText('Choose year'));
  fireEvent.click(await screen.findByRole('option', { name: '2028' }));
  fireEvent.click(screen.getByLabelText('Month'));
  fireEvent.click(await screen.findByRole('option', { name: 'February' }));
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(
      'synthetic',
      'site',
      expect.objectContaining({
        fromDate: '2028-02-01',
        toDate: '2028-02-29',
        offset: 0,
        limit: 20,
      }),
    ),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(
      'synthetic',
      'site',
      expect.objectContaining({ offset: 20 }),
    ),
  );
  const calls = list.mock.calls.length;
  await screen.findByText('188h 0m');
  fireEvent.click(screen.getByRole('button', { name: 'Monthly attendance' }));
  fireEvent.click(screen.getByRole('button', { name: 'Monthly attendance' }));
  expect(list).toHaveBeenCalledTimes(calls);
  view.unmount();
  cache.clear();
});
