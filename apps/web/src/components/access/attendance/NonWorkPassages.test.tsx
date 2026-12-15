// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient } from '@smartsite/api-client';
import { NonWorkPassages } from './NonWorkPassages';
import i18n from '../../../i18n';
let cache: QueryClient;
afterEach(() => {
  cleanup();
  cache?.clear();
  vi.restoreAllMocks();
});
const props = {
  apiUrl: 'https://synthetic.test',
  token: 'synthetic-token',
  siteId: 'site',
  workerId: 'worker',
  fromDate: '2026-12-13',
  toDate: '2026-12-13',
  timezone: 'UTC',
  sessionScope: 'test',
};
it('shows the reason, operator, open visit and no-pay status separately from payroll', async () => {
  await i18n.changeLanguage('en');
  const history = vi
    .spyOn(SmartSiteManagementClient.prototype, 'nonWorkPassages')
    .mockResolvedValue({
      items: [
        {
          entryId: 'entry',
          workerId: 'worker',
          enteredAt: '2026-12-13T08:00:00Z',
          exitedAt: null,
          reason: 'Collect belongings',
          confirmedByName: 'Synthetic Security',
          gateName: 'Main',
        },
      ],
      total: 1,
      offset: 0,
      limit: 10,
    });
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cache}>
      <NonWorkPassages {...props} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/Collect belongings/)).toBeTruthy();
  expect(screen.getByText(/Inside site, OUT not recorded/)).toBeTruthy();
  expect(screen.getByText(/Not counted as work/)).toBeTruthy();
  expect(screen.getByText(/Synthetic Security/)).toBeTruthy();
  expect(history).toHaveBeenCalledWith(
    'synthetic-token',
    'site',
    expect.objectContaining({ workerId: 'worker', fromDate: props.fromDate, toDate: props.toDate }),
  );
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
});
it('shows a retry action on errors instead of an empty successful history', async () => {
  await i18n.changeLanguage('en');
  const history = vi
    .spyOn(SmartSiteManagementClient.prototype, 'nonWorkPassages')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ items: [], total: 0, offset: 0, limit: 10 });
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cache}>
      <NonWorkPassages {...props} />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('No non-work visits in this date range.')).toBeTruthy();
});

it('paginates scoped history and disables next on the final page', async () => {
  await i18n.changeLanguage('en');
  const visit = {
    entryId: 'entry',
    workerId: 'worker',
    enteredAt: '2026-12-13T08:00:00Z',
    exitedAt: '2026-12-13T08:10:00Z',
    reason: 'Collect belongings',
    confirmedByName: 'Synthetic Security',
    gateName: 'Main',
  };
  const history = vi
    .spyOn(SmartSiteManagementClient.prototype, 'nonWorkPassages')
    .mockResolvedValueOnce({
      items: Array.from({ length: 10 }, (_, index) => ({ ...visit, entryId: String(index) })),
      total: 11,
      offset: 0,
      limit: 10,
    })
    .mockResolvedValue({ items: [visit], total: 11, offset: 10, limit: 10 });
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cache}>
      <NonWorkPassages {...props} />
    </QueryClientProvider>,
  );
  const next = await screen.findByRole('button', { name: 'Next page' });
  expect(
    (screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(next);
  await waitFor(() =>
    expect(history).toHaveBeenLastCalledWith(
      'synthetic-token',
      'site',
      expect.objectContaining({ workerId: 'worker', offset: 10, limit: 10 }),
    ),
  );
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(
      true,
    ),
  );
  expect(
    (screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled,
  ).toBe(false);
});
