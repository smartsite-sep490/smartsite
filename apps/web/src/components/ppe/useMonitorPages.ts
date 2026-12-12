import { useInfiniteQuery } from '@tanstack/react-query';
import { ApiError } from '@smartsite/api-client';

export const MONITOR_PAGES_MAX_TRANSIENT_RETRIES = 1;
export const MONITOR_PAGES_RETRY_DELAY_MS = 300;

/**
 * Retry only a single bounded transient attempt on timeout or network failure;
 * never retry HTTP status failures (401/403/404/429/503), invalid payloads, or aborted callers.
 */
export function shouldRetryMonitorPageError(failureCount: number, error: unknown): boolean {
  if (failureCount >= MONITOR_PAGES_MAX_TRANSIENT_RETRIES) return false;
  return error instanceof ApiError && (error.code === 'timeout' || error.code === 'network');
}

export function monitorPagesKey(scope: string, kind: string) {
  return ['ppe-monitor-pages', scope, kind] as const;
}

/** Raw page lengths advance offsets; appending never changes selected IDs. */
export function useMonitorPages<T extends { id: string }>(
  scope: string,
  kind: string,
  enabled: boolean,
  read: (offset: number, signal: AbortSignal) => Promise<{ items: T[]; total: number }>,
) {
  const query = useInfiniteQuery({
    queryKey: monitorPagesKey(scope, kind),
    enabled,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      let page: { items: T[]; total: number };
      try {
        page = await read(pageParam, signal);
      } catch (error) {
        if (signal.aborted) {
          throw new ApiError('cancelled', 'Request cancelled.');
        }
        throw error;
      }
      if (signal.aborted) {
        throw new ApiError('cancelled', 'Request cancelled.');
      }
      if (
        !Array.isArray(page.items) ||
        page.items.length > 20 ||
        !Number.isSafeInteger(page.total) ||
        page.total < 0 ||
        (page.items.length === 0 && page.total > pageParam) ||
        page.items.some((item) => !item || typeof item.id !== 'string' || !item.id)
      ) {
        throw new Error('Invalid or nonprogressing metadata page');
      }
      return { ...page, offset: pageParam };
    },
    getNextPageParam: (page) =>
      page.items.length && page.offset + page.items.length < page.total
        ? page.offset + page.items.length
        : undefined,
    retry: shouldRetryMonitorPageError,
    retryDelay: MONITOR_PAGES_RETRY_DELAY_MS,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
    gcTime: 0,
  });
  const revoked =
    query.error instanceof ApiError && [401, 403, 404].includes(query.error.status ?? 0);
  const rows =
    revoked || (query.isError && !query.isFetchNextPageError)
      ? []
      : [
          ...new Map(
            query.data?.pages.flatMap((page) =>
              page.items.map((item) => [item.id, item] as const),
            ) ?? [],
          ).values(),
        ];
  return { ...query, rows, total: query.data?.pages.at(-1)?.total ?? null };
}
