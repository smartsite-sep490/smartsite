// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@smartsite/api-client';
import { useMonitorPages } from './useMonitorPages';

interface Item {
  id: string;
  name: string;
}

const camA: Item = { id: 'cam-a', name: 'Camera A' };
const camB: Item = { id: 'cam-b', name: 'Camera B' };

let queryClient: QueryClient;

function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

it('recovers automatically once from transient timeout and network errors', async () => {
  const timeoutRead = vi
    .fn<() => Promise<{ items: Item[]; total: number }>>()
    .mockRejectedValueOnce(new ApiError('timeout', 'Backend request timed out.'))
    .mockResolvedValueOnce({ items: [camA], total: 1 });

  const timeoutHook = renderHook(
    () => useMonitorPages<Item>('scope-timeout', 'cameras:site-1', true, timeoutRead),
    { wrapper },
  );

  await waitFor(() => expect(timeoutHook.result.current.rows).toEqual([camA]), {
    timeout: 2000,
  });
  expect(timeoutRead).toHaveBeenCalledTimes(2);
  timeoutHook.unmount();

  const networkRead = vi
    .fn<() => Promise<{ items: Item[]; total: number }>>()
    .mockRejectedValueOnce(new ApiError('network', 'Could not connect to the backend.'))
    .mockResolvedValueOnce({ items: [camA], total: 1 });

  const networkHook = renderHook(
    () => useMonitorPages<Item>('scope-network', 'cameras:site-1', true, networkRead),
    { wrapper },
  );

  await waitFor(() => expect(networkHook.result.current.rows).toEqual([camA]), {
    timeout: 2000,
  });
  expect(networkRead).toHaveBeenCalledTimes(2);
});

it('bounds transient retries to one attempt on persistent timeout and recovers on manual refetch', async () => {
  const read = vi
    .fn<() => Promise<{ items: Item[]; total: number }>>()
    .mockRejectedValueOnce(new ApiError('timeout', 'Backend request timed out.'))
    .mockRejectedValueOnce(new ApiError('timeout', 'Backend request timed out.'))
    .mockResolvedValueOnce({ items: [camA], total: 1 });

  const { result } = renderHook(
    () => useMonitorPages<Item>('scope-persist', 'cameras:site-1', true, read),
    { wrapper },
  );

  await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 2000 });
  expect(result.current.rows).toEqual([]);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 400));
  });
  expect(read).toHaveBeenCalledTimes(2);

  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.rows).toEqual([camA]));
  expect(read).toHaveBeenCalledTimes(3);
});

it('never retries 401, 403, 404, 503, or cancelled errors', async () => {
  const nonRetriableErrors = [
    new ApiError('http', 'Unauthorized', 401),
    new ApiError('http', 'Forbidden', 403),
    new ApiError('http', 'Not Found', 404),
    new ApiError('http', 'Service Unavailable', 503),
    new ApiError('cancelled', 'Request cancelled.'),
  ];

  for (const [index, error] of nonRetriableErrors.entries()) {
    const read = vi.fn().mockRejectedValue(error);
    const { result, unmount } = renderHook(
      () => useMonitorPages<Item>(`scope-no-retry-${index}`, 'cameras:site-1', true, read),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current.rows).toEqual([]);
    unmount();
  }
});

it('aborts superseded scope fetches and prevents stale site data from populating the new scope', async () => {
  let rejectScopeA!: (error: unknown) => void;
  let signalScopeA: AbortSignal | undefined;
  let resolveScopeALate: ((value: { items: Item[]; total: number }) => void) | undefined;

  const readScopeA = vi.fn((_offset: number, signal: AbortSignal) => {
    signalScopeA = signal;
    return new Promise<{ items: Item[]; total: number }>((resolve, reject) => {
      rejectScopeA = reject;
      resolveScopeALate = resolve;
    });
  });
  const readScopeB = vi.fn(async () => ({ items: [camB], total: 1 }));

  const { result, rerender } = renderHook(
    ({ kind, reader }: { kind: string; reader: typeof readScopeA }) =>
      useMonitorPages<Item>('scope-switch', kind, true, reader),
    {
      wrapper,
      initialProps: { kind: 'cameras:site-a', reader: readScopeA },
    },
  );

  await waitFor(() => expect(readScopeA).toHaveBeenCalledTimes(1));

  rerender({ kind: 'cameras:site-b', reader: readScopeB });

  expect(signalScopeA?.aborted).toBe(true);
  await waitFor(() => expect(result.current.rows).toEqual([camB]));

  // Even if the superseded request throws a network error after abort or resolves late, it cannot retry or overwrite site B.
  await act(async () => {
    rejectScopeA?.(new ApiError('network', 'aborted late'));
    resolveScopeALate?.({ items: [camA], total: 1 });
    await new Promise((r) => setTimeout(r, 350));
  });

  expect(readScopeA).toHaveBeenCalledTimes(1);
  expect(result.current.rows).toEqual([camB]);
});
