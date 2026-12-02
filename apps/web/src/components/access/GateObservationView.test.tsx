// @vitest-environment jsdom
import { beforeEach } from 'vitest';
import { mockGateCatalog } from './test-gate-catalog';
beforeEach(mockGateCatalog);
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmartSiteManagementClient } from '@smartsite/api-client';
import i18n from '../../i18n';
import { GateObservationView } from './GateObservationView';

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

it('requests bounded server pages and can return to the first page', async () => {
  await i18n.changeLanguage('en');
  const list = vi
    .spyOn(SmartSiteManagementClient.prototype, 'listGateAccessLogs')
    .mockImplementation(async (_token, _site, _gate, query) => ({
      items: [],
      hasMore: query?.offset === 0,
    }));
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={cache}>
      <GateObservationView
        apiUrl="https://example.test"
        token="synthetic"
        siteId="site"
        sessionScope="security"
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(list).toHaveBeenCalledWith('synthetic', 'site', expect.any(String), {
      offset: 0,
      limit: 20,
    }),
  );
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith('synthetic', 'site', expect.any(String), {
      offset: 20,
      limit: 20,
    }),
  );
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith('synthetic', 'site', expect.any(String), {
      offset: 0,
      limit: 20,
    }),
  );
  view.unmount();
  cache.clear();
});

it('switches populated gate logs both ways without refetching or translating authored names', async () => {
  const list = vi
    .spyOn(SmartSiteManagementClient.prototype, 'listGateAccessLogs')
    .mockResolvedValue({
      items: [
        {
          id: 'qa-log',
          createdAt: '2026-10-16T08:00:00Z',
          gateId: 'a1000000-0000-4000-8000-000000000001',
          direction: 'IN',
          workerId: 'worker',
          userId: 'user',
          workerName: 'Safety overview',
          workerExternalId: 'W000001',
          contractorName: 'QA Contractor',
          username: 'qa.worker',
          method: 'FACE',
          decision: { authorization: 'ALLOWED', reasonCode: 'VALID_ASSIGNMENT' },
        },
      ],
    });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(
    <QueryClientProvider client={cache}>
      <GateObservationView
        apiUrl="https://api.example.test"
        token="synthetic-token"
        siteId="site"
        sessionScope="qa"
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Allowed · Valid assignment')).toBeTruthy();
  const gate = screen.getByRole('combobox') as HTMLSelectElement;
  await act(async () => {
    await i18n.changeLanguage('vi');
  });
  expect(screen.getByRole('option', { name: /Gate 1 —/ })).toBeTruthy();
  expect(screen.queryByText('ALLOWED')).toBeNull();
  expect(screen.queryByText('VALID_ASSIGNMENT')).toBeNull();
  expect(screen.getByText('Safety overview')).toBeTruthy();
  expect(screen.getByRole('combobox')).toBe(gate);
  expect(gate.value).toBe('a1000000-0000-4000-8000-000000000001');
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => {
    await i18n.changeLanguage('en');
  });
  expect(screen.getByText('Allowed · Valid assignment')).toBeTruthy();
  expect(screen.getByRole('option', { name: /Gate 1 —/ })).toBeTruthy();
  view.unmount();
  cache.clear();
});
