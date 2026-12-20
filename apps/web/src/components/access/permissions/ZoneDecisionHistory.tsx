import { ApiError } from '@smartsite/api-client';
import { useManagementClient } from '../../../features/auth/auth-session';
import { userErrorMessage } from '../../../i18n/messages';
import { localizedLabel } from '../../../i18n/labels';
import { uiLocale } from '../../../i18n';
import { translate as tr } from '../../../i18n';
import { SAFETY_NAMESPACE } from '../../../i18n/runtime';
import { registerFeatureCatalog } from '../../../i18n/feature-catalog-registry';
import { useTranslation } from 'react-i18next';
import { type FocusEvent, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { zoneDecisionLabel } from './accessControlUtils';

registerFeatureCatalog({
  en: {
    'zoneDecisionHistory.pageEmpty':
      'No entry decisions on this page. Use Previous to return to earlier decisions.',
    'zoneDecisionHistory.tableRegion': 'Zone entry decision history table',
    'zoneDecisionHistory.paginationLabel': 'Zone entry decision history pagination',
    'zoneDecisionHistory.scrollHint': 'Scroll horizontally to view all columns',
  },
  vi: {
    'zoneDecisionHistory.pageEmpty':
      'Trang này không có quyết định vào khu vực. Chọn Trước để quay lại các trang trước.',
    'zoneDecisionHistory.tableRegion': 'Bảng lịch sử quyết định vào khu vực',
    'zoneDecisionHistory.paginationLabel': 'Phân trang lịch sử quyết định vào khu vực',
    'zoneDecisionHistory.scrollHint': 'Cuộn ngang để xem đủ các cột',
  },
});

const PAGE_SIZE = 20;
const ZONE_HISTORY_SCOPE = 'zone-history' as const;

type ZoneHistoryQueryKey = readonly [
  scope: 'access-control',
  apiUrl: string,
  sessionScope: string,
  siteId: string,
  feature: typeof ZONE_HISTORY_SCOPE,
  offset: number,
];

function zoneHistorySessionPrefix(apiUrl: string, sessionScope: string) {
  return ['access-control', apiUrl, sessionScope] as const;
}

function zoneHistorySitePrefix(apiUrl: string, sessionScope: string, siteId: string) {
  return ['access-control', apiUrl, sessionScope, siteId, ZONE_HISTORY_SCOPE] as const;
}

function zoneHistoryQueryKey(
  apiUrl: string,
  sessionScope: string,
  siteId: string,
  offset: number,
): ZoneHistoryQueryKey {
  return ['access-control', apiUrl, sessionScope, siteId, ZONE_HISTORY_SCOPE, offset] as const;
}

function parseZoneHistoryQueryKey(
  key: readonly unknown[],
): { siteId: string; offset: number } | null {
  if (
    key.length !== 6 ||
    key[0] !== 'access-control' ||
    typeof key[1] !== 'string' ||
    typeof key[2] !== 'string' ||
    typeof key[3] !== 'string' ||
    key[4] !== ZONE_HISTORY_SCOPE ||
    typeof key[5] !== 'number'
  ) {
    return null;
  }
  return { siteId: key[3], offset: key[5] };
}

function readErrorStatus(error: unknown): number | undefined {
  if (error instanceof ApiError && typeof error.status === 'number') return error.status;
  if (
    error &&
    typeof error === 'object' &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
  ) {
    return (error as { status: number }).status;
  }
  return undefined;
}

const PAGINATION_BUTTON_CLASS =
  'inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-wait aria-disabled:opacity-60 cursor-pointer';

type PendingFocusTarget = 'previous' | 'next' | 'recovered';

interface ZoneHistoryFocusRefs {
  sectionRef: RefObject<HTMLElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  loadingStatusRef: RefObject<HTMLParagraphElement | null>;
  scrollRegionRef: RefObject<HTMLDivElement | null>;
  retryButtonRef: RefObject<HTMLButtonElement | null>;
  prevButtonRef: RefObject<HTMLButtonElement | null>;
  nextButtonRef: RefObject<HTMLButtonElement | null>;
}

function useZoneHistoryFocus(
  {
    sectionRef,
    headingRef,
    loadingStatusRef,
    scrollRegionRef,
    retryButtonRef,
    prevButtonRef,
    nextButtonRef,
  }: ZoneHistoryFocusRefs,
  state: {
    scopeKey: string;
    offset: number;
    hasError: boolean;
    expired: boolean;
    isFetching: boolean;
    isPending: boolean;
    isRetryPending: boolean;
    isFirstPage: boolean;
    isNextDisabled: boolean;
    showPagination: boolean;
    showTable: boolean;
  },
) {
  const {
    scopeKey,
    offset,
    hasError,
    expired,
    isFetching,
    isPending,
    isRetryPending,
    isFirstPage,
    isNextDisabled,
    showPagination,
    showTable,
  } = state;

  const focusInsideSectionRef = useRef(false);
  const wasErrorRef = useRef<{ scopeKey: string; hasError: boolean; expired: boolean }>({
    scopeKey,
    hasError: false,
    expired: false,
  });
  const pendingFocusRef = useRef<{ scopeKey: string; target: PendingFocusTarget } | null>(null);

  useEffect(() => {
    const prevError = wasErrorRef.current;
    const enteredError =
      prevError.scopeKey === scopeKey ? !prevError.hasError && hasError : hasError;
    const lostRetry =
      prevError.scopeKey === scopeKey && prevError.hasError && !prevError.expired && expired;
    wasErrorRef.current = { scopeKey, hasError, expired };

    const active = document.activeElement;
    const focusInBody = !active || active === document.body || active === document.documentElement;
    const focusStillOwned = focusInBody || Boolean(sectionRef.current?.contains(active));
    const focusSettledTarget = () => {
      if (hasError) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      } else {
        (showTable ? scrollRegionRef.current : headingRef.current)?.focus();
      }
    };

    const pending = pendingFocusRef.current;
    if (!pending) {
      if (
        (enteredError || (lostRetry && focusInBody)) &&
        focusInsideSectionRef.current &&
        focusStillOwned
      ) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      }
      return;
    }
    if (pending.scopeKey !== scopeKey || !focusStillOwned) {
      pendingFocusRef.current = null;
      return;
    }

    if (pending.target !== 'recovered' && isRetryPending) {
      pendingFocusRef.current = { scopeKey, target: 'recovered' };
      if (!sectionRef.current?.contains(active)) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      }
      return;
    }

    if (pending.target === 'recovered') {
      if (isPending) {
        if (active !== loadingStatusRef.current) loadingStatusRef.current?.focus();
        return;
      }
      if (isFetching) return;
      pendingFocusRef.current = null;
      focusSettledTarget();
      return;
    }

    const hitDisabledBoundary =
      (pending.target === 'next' && isNextDisabled) ||
      (pending.target === 'previous' && isFirstPage);
    if (hitDisabledBoundary) {
      const oppositeButton =
        pending.target === 'next'
          ? !isFirstPage && showPagination
            ? prevButtonRef.current
            : null
          : !isNextDisabled && showPagination
            ? nextButtonRef.current
            : null;
      if (oppositeButton) {
        pendingFocusRef.current = null;
        oppositeButton.focus();
        return;
      }
      if (isPending) return;
      pendingFocusRef.current = null;
      focusSettledTarget();
      return;
    }

    if (isPending) return;
    pendingFocusRef.current = null;
  }, [
    hasError,
    expired,
    headingRef,
    isFetching,
    isFirstPage,
    isNextDisabled,
    isPending,
    isRetryPending,
    loadingStatusRef,
    nextButtonRef,
    offset,
    prevButtonRef,
    retryButtonRef,
    scopeKey,
    scrollRegionRef,
    sectionRef,
    showPagination,
    showTable,
  ]);

  return {
    markPendingFocus: (target: PendingFocusTarget) => {
      pendingFocusRef.current = { scopeKey, target };
    },
    sectionFocusHandlers: {
      onFocusCapture: () => {
        focusInsideSectionRef.current = true;
      },
      onBlurCapture: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusInsideSectionRef.current = false;
        }
      },
    },
  };
}

export function ZoneDecisionHistory({
  apiUrl,
  token,
  siteId,
  sessionScope,
}: {
  apiUrl: string;
  token: string;
  siteId: string;
  sessionScope: string;
}) {
  useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);

  const headingId = useId();
  const client = useManagementClient(apiUrl);
  const queryClient = useQueryClient();
  const scopeKey = JSON.stringify([apiUrl, sessionScope, siteId]);
  const [pageState, setPageState] = useState<{
    scopeKey: string;
    offset: number;
    knownTotal: number;
  }>({ scopeKey, offset: 0, knownTotal: 0 });
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const loadingStatusRef = useRef<HTMLParagraphElement>(null);
  const scrollRegionRef = useRef<HTMLDivElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const prevButtonRef = useRef<HTMLButtonElement>(null);
  const nextButtonRef = useRef<HTMLButtonElement>(null);

  const offset = pageState.scopeKey === scopeKey ? pageState.offset : 0;
  const decisions = useQuery({
    queryKey: zoneHistoryQueryKey(apiUrl, sessionScope, siteId, offset),
    queryFn: () => client.listZoneEntryDecisions(token, siteId, { offset, limit: PAGE_SIZE }),
    refetchInterval: (query) => (query.state.status === 'error' ? false : 15_000),
  });

  const hasError = Boolean(decisions.error);
  const errorStatus = readErrorStatus(decisions.error);
  const isDenialError = errorStatus === 401 || errorStatus === 403 || errorStatus === 404;
  // Fail closed whenever the latest request failed so stale cached rows never leak across retries or remounts.
  const safeData = hasError ? undefined : decisions.data;
  const knownTotal =
    safeData?.total ?? (pageState.scopeKey === scopeKey ? pageState.knownTotal : 0);
  const isPageTransitionLoading = decisions.isPending;
  const isRetryPending = hasError && decisions.isFetching;
  const hasItems = Boolean(safeData?.items.length);
  const showTable = hasItems;
  const isFirstPage = offset === 0;
  const isNextDisabled = hasError || knownTotal <= 0 || offset + PAGE_SIZE >= knownTotal;
  const showPagination = !isDenialError && (offset > 0 || (!hasError && knownTotal > PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = knownTotal > 0 ? Math.ceil(knownTotal / PAGE_SIZE) : 0;
  const rangeText =
    hasItems && safeData && safeData.total >= offset + 1
      ? tr('common.value_value_of_value', {
          value1: offset + 1,
          value2: Math.min(offset + safeData.items.length, safeData.total),
          value3: safeData.total,
        })
      : null;
  const pageText =
    !hasError && totalPages >= currentPage
      ? `${tr('common.page')} ${currentPage} ${tr('common.of')} ${totalPages}`
      : `${tr('common.page')} ${currentPage}`;

  useEffect(() => {
    if (!isDenialError || decisions.isFetching) return;
    queryClient.removeQueries({
      queryKey:
        errorStatus === 401
          ? zoneHistorySessionPrefix(apiUrl, sessionScope)
          : zoneHistorySitePrefix(apiUrl, sessionScope, siteId),
      predicate: (query) => {
        const parsed = parseZoneHistoryQueryKey(query.queryKey);
        return Boolean(parsed && !(parsed.siteId === siteId && parsed.offset === offset));
      },
    });
  }, [
    apiUrl,
    decisions.isFetching,
    errorStatus,
    isDenialError,
    offset,
    queryClient,
    sessionScope,
    siteId,
  ]);

  const { markPendingFocus, sectionFocusHandlers } = useZoneHistoryFocus(
    {
      sectionRef,
      headingRef,
      loadingStatusRef,
      scrollRegionRef,
      retryButtonRef,
      prevButtonRef,
      nextButtonRef,
    },
    {
      scopeKey,
      offset,
      hasError,
      expired: errorStatus === 401,
      isFetching: decisions.isFetching,
      isPending: isPageTransitionLoading,
      isRetryPending,
      isFirstPage,
      isNextDisabled,
      showPagination,
      showTable,
    },
  );

  const handlePrevious = () => {
    if (isFirstPage || isPageTransitionLoading) return;
    const lastValidOffset =
      knownTotal > 0 ? Math.floor((knownTotal - 1) / PAGE_SIZE) * PAGE_SIZE : 0;
    const nextOffset = Math.max(0, Math.min(offset - PAGE_SIZE, lastValidOffset));
    markPendingFocus('previous');
    setPageState({ scopeKey, offset: nextOffset, knownTotal });
  };

  const handleNext = () => {
    if (isNextDisabled || isPageTransitionLoading) return;
    markPendingFocus('next');
    setPageState({ scopeKey, offset: offset + PAGE_SIZE, knownTotal });
  };

  const handleRetry = () => {
    markPendingFocus('recovered');
    if (decisions.isFetching) return;
    void decisions.refetch();
  };

  const historyTitle = tr('zone_decision_history.zone_entry_decision_history');

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      aria-busy={isPageTransitionLoading || isRetryPending || undefined}
      {...sectionFocusHandlers}
      className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6"
    >
      <h2
        ref={headingRef}
        id={headingId}
        tabIndex={-1}
        className="scroll-mt-20 text-base font-bold text-slate-900 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
      >
        {historyTitle}
      </h2>
      {decisions.isPending && (
        <p
          ref={loadingStatusRef}
          role="status"
          tabIndex={-1}
          className="scroll-mt-20 text-sm text-slate-600 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
        >
          {tr('common.loading_entry_decisions')}
        </p>
      )}
      {decisions.error && (
        <div
          role="alert"
          className="scroll-mt-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-900"
        >
          <p className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
            {userErrorMessage(decisions.error)}
          </p>
          {errorStatus !== 401 && (
            <button
              ref={retryButtonRef}
              type="button"
              aria-disabled={decisions.isFetching || undefined}
              aria-busy={decisions.isFetching || undefined}
              onClick={handleRetry}
              className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center justify-center rounded-lg border border-rose-300 bg-white px-3.5 py-2 text-xs font-semibold text-rose-900 transition-colors hover:bg-rose-100/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 aria-disabled:cursor-wait aria-disabled:opacity-60 cursor-pointer"
            >
              {tr('common.retry')}
            </button>
          )}
        </div>
      )}
      {!decisions.isPending && !decisions.error && !hasItems && (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-6 text-center text-sm text-slate-600">
          <p>
            {offset > 0
              ? tSafety('zoneDecisionHistory.pageEmpty')
              : tr('zone_decision_history.no_entry_decisions_at_this_site')}
          </p>
        </div>
      )}
      {showTable && (
        <div className="space-y-1.5">
          <p className="text-xs text-slate-500 sm:hidden">
            {tSafety('zoneDecisionHistory.scrollHint')}
          </p>
          <div
            ref={scrollRegionRef}
            role="group"
            aria-label={tSafety('zoneDecisionHistory.tableRegion')}
            tabIndex={0}
            className="scroll-mt-20 w-full max-w-full overflow-x-auto rounded-xl border border-slate-200/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          >
            <table className="min-w-[36rem] w-full border-collapse text-left text-sm">
              <thead className="bg-slate-50/80">
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-700">
                  <th scope="col" className="px-3 py-2 whitespace-nowrap">
                    {tr('common.identity')}
                  </th>
                  <th scope="col" className="px-3 py-2 whitespace-nowrap">
                    {tr('common.decision')}
                  </th>
                  <th scope="col" className="px-3 py-2 whitespace-nowrap">
                    {tr('common.track')}
                  </th>
                  <th scope="col" className="px-3 py-2 whitespace-nowrap">
                    {tr('common.reason')}
                  </th>
                  <th scope="col" className="px-3 py-2 whitespace-nowrap">
                    {tr('common.observed_at')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {safeData?.items.map((d) => (
                  <tr key={d.id}>
                    <td className="px-3 py-2 align-top whitespace-nowrap text-slate-900">
                      {d.workerId ??
                        (d.candidateWorkerId
                          ? tr('common.candidate_value', { value1: d.candidateWorkerId })
                          : tr('common.unknown'))}
                    </td>
                    <td className="px-3 py-2 align-top whitespace-nowrap text-slate-900">
                      {zoneDecisionLabel(d.status)}
                    </td>
                    <td className="px-3 py-2 align-top whitespace-nowrap font-mono text-xs text-slate-600">
                      #{d.trackId}
                    </td>
                    <td className="min-w-[10rem] px-3 py-2 align-top break-words text-slate-700">
                      {localizedLabel(d.reasonCode.replaceAll('_', ' '))}
                    </td>
                    <td className="px-3 py-2 align-top whitespace-nowrap tabular-nums text-slate-600">
                      {new Date(d.evaluatedAt).toLocaleString(uiLocale())}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {showPagination && (
        <nav
          aria-label={tSafety('zoneDecisionHistory.paginationLabel')}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3"
        >
          <p aria-live="polite" className="text-xs font-medium text-slate-600 tabular-nums">
            {rangeText ? `${rangeText} · ${pageText}` : pageText}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              ref={prevButtonRef}
              type="button"
              disabled={isFirstPage}
              aria-disabled={(!isFirstPage && isPageTransitionLoading) || undefined}
              aria-busy={(!isFirstPage && isPageTransitionLoading) || undefined}
              onClick={handlePrevious}
              className={PAGINATION_BUTTON_CLASS}
            >
              {tr('common.previous')}
            </button>
            <button
              ref={nextButtonRef}
              type="button"
              disabled={isNextDisabled}
              aria-disabled={(!isNextDisabled && isPageTransitionLoading) || undefined}
              aria-busy={(!isNextDisabled && isPageTransitionLoading) || undefined}
              onClick={handleNext}
              className={PAGINATION_BUTTON_CLASS}
            >
              {tr('common.next')}
            </button>
          </div>
        </nav>
      )}
    </section>
  );
}
