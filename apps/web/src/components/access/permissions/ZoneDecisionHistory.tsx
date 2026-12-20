import { ApiError } from '@smartsite/api-client';
import { useManagementClient } from '../../../features/auth/auth-session';
import { userErrorMessage } from '../../../i18n/messages';
import { localizedLabel } from '../../../i18n/labels';
import { uiLocale } from '../../../i18n';
import { translate as tr } from '../../../i18n';
import { SAFETY_NAMESPACE } from '../../../i18n/runtime';
import { registerFeatureCatalog } from '../../../i18n/feature-catalog-registry';
import { useTranslation } from 'react-i18next';
import { useEffect, useId, useRef, useState } from 'react';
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
  const focusInsideSectionRef = useRef(false);
  const wasDenialRef = useRef<{ scopeKey: string; denied: boolean }>({
    scopeKey,
    denied: false,
  });
  const pendingFocusRef = useRef<{
    scopeKey: string;
    target: 'previous' | 'next' | 'recovered';
  } | null>(null);

  const offset = pageState.scopeKey === scopeKey ? pageState.offset : 0;
  const decisions = useQuery({
    queryKey: ['access-control', apiUrl, sessionScope, siteId, 'zone-history', offset],
    queryFn: () => client.listZoneEntryDecisions(token, siteId, { offset, limit: PAGE_SIZE }),
    refetchInterval: (query) => (query.state.status === 'error' ? false : 15_000),
  });

  const knownTotal =
    decisions.data?.total ?? (pageState.scopeKey === scopeKey ? pageState.knownTotal : 0);
  const errorStatus = readErrorStatus(decisions.error);
  const isDenialError = errorStatus === 401 || errorStatus === 403 || errorStatus === 404;
  const isPageTransitionLoading = decisions.isPending;
  const isRetryPending = Boolean(decisions.error) && decisions.isFetching;
  const hasItems = Boolean(decisions.data?.items.length);
  const showTable = hasItems && !isDenialError;
  const isFirstPage = offset === 0;
  const isNextDisabled =
    Boolean(decisions.error) || knownTotal <= 0 || offset + PAGE_SIZE >= knownTotal;
  const showPagination = !isDenialError && (knownTotal > PAGE_SIZE || offset > 0);
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = knownTotal > 0 ? Math.ceil(knownTotal / PAGE_SIZE) : 0;
  const rangeText =
    hasItems && decisions.data && decisions.data.total >= offset + 1
      ? tr('common.value_value_of_value', {
          value1: offset + 1,
          value2: Math.min(offset + decisions.data.items.length, decisions.data.total),
          value3: decisions.data.total,
        })
      : null;
  const pageText =
    totalPages >= currentPage
      ? `${tr('common.page')} ${currentPage} ${tr('common.of')} ${totalPages}`
      : `${tr('common.page')} ${currentPage}`;

  useEffect(() => {
    if (!isDenialError || decisions.isFetching) return;
    queryClient.removeQueries({
      queryKey: ['access-control', apiUrl, sessionScope, siteId, 'zone-history'],
      predicate: (query) => query.queryKey[5] !== offset,
    });
  }, [apiUrl, decisions.isFetching, isDenialError, offset, queryClient, sessionScope, siteId]);

  useEffect(() => {
    const prevDenial = wasDenialRef.current;
    const enteredDenial =
      prevDenial.scopeKey === scopeKey ? !prevDenial.denied && isDenialError : isDenialError;
    wasDenialRef.current = { scopeKey, denied: isDenialError };

    const pending = pendingFocusRef.current;
    const active = document.activeElement;
    const focusInBody = !active || active === document.body || active === document.documentElement;
    const focusStillOwned = focusInBody || Boolean(sectionRef.current?.contains(active));

    if (!pending) {
      if (enteredDenial && focusInsideSectionRef.current && focusStillOwned) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      }
      return;
    }
    if (pending.scopeKey !== scopeKey) {
      pendingFocusRef.current = null;
      return;
    }
    if (!focusStillOwned) {
      pendingFocusRef.current = null;
      return;
    }

    if ((pending.target === 'next' || pending.target === 'previous') && isRetryPending) {
      pendingFocusRef.current = { scopeKey, target: 'recovered' };
      if (!sectionRef.current?.contains(active)) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      }
      return;
    }

    if (pending.target === 'recovered') {
      if (decisions.isPending) {
        if (active !== loadingStatusRef.current) {
          loadingStatusRef.current?.focus();
        }
        return;
      }
      if (decisions.isFetching) return;
      pendingFocusRef.current = null;
      if (decisions.error) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      } else {
        (showTable ? scrollRegionRef.current : headingRef.current)?.focus();
      }
      return;
    }

    if (pending.target === 'next' && isNextDisabled) {
      if (!isFirstPage && showPagination && prevButtonRef.current) {
        pendingFocusRef.current = null;
        prevButtonRef.current.focus();
        return;
      }
      if (isPageTransitionLoading) return;
      pendingFocusRef.current = null;
      if (decisions.error) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      } else {
        (showTable ? scrollRegionRef.current : headingRef.current)?.focus();
      }
      return;
    }

    if (pending.target === 'previous' && isFirstPage) {
      if (!isNextDisabled && showPagination && nextButtonRef.current) {
        pendingFocusRef.current = null;
        nextButtonRef.current.focus();
        return;
      }
      if (isPageTransitionLoading) return;
      pendingFocusRef.current = null;
      if (decisions.error) {
        (retryButtonRef.current ?? headingRef.current)?.focus();
      } else {
        (showTable ? scrollRegionRef.current : headingRef.current)?.focus();
      }
      return;
    }

    if (isPageTransitionLoading) return;
    pendingFocusRef.current = null;
  }, [
    decisions.isFetching,
    decisions.isPending,
    decisions.error,
    isDenialError,
    isFirstPage,
    isNextDisabled,
    isPageTransitionLoading,
    isRetryPending,
    offset,
    scopeKey,
    showPagination,
    showTable,
  ]);

  const handlePrevious = () => {
    if (isFirstPage || isPageTransitionLoading) return;
    const lastValidOffset =
      knownTotal > 0 ? Math.floor((knownTotal - 1) / PAGE_SIZE) * PAGE_SIZE : 0;
    const nextOffset = Math.max(0, Math.min(offset - PAGE_SIZE, lastValidOffset));
    pendingFocusRef.current = { scopeKey, target: 'previous' };
    setPageState({ scopeKey, offset: nextOffset, knownTotal });
  };

  const handleNext = () => {
    if (isNextDisabled || isPageTransitionLoading) return;
    pendingFocusRef.current = { scopeKey, target: 'next' };
    setPageState({ scopeKey, offset: offset + PAGE_SIZE, knownTotal });
  };

  const handleRetry = () => {
    pendingFocusRef.current = { scopeKey, target: 'recovered' };
    if (decisions.isFetching) return;
    void decisions.refetch();
  };

  const historyTitle = tr('zone_decision_history.zone_entry_decision_history');

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      aria-busy={isPageTransitionLoading || isRetryPending || undefined}
      onFocusCapture={() => {
        focusInsideSectionRef.current = true;
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusInsideSectionRef.current = false;
        }
      }}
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
                {decisions.data?.items.map((d) => (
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
