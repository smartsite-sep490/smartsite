import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useManagementClient } from '../../../features/auth/auth-session';
import { translate as tr, uiLocale } from '../../../i18n';
import {
  IconClock,
  IconShield,
  IconChevronLeft,
  IconChevronRight,
  IconAlertCircle,
} from '../../icons';

export function NonWorkPassages({
  apiUrl,
  token,
  siteId,
  workerId,
  fromDate,
  toDate,
  timezone,
  sessionScope,
}: {
  apiUrl: string;
  token: string;
  siteId: string;
  workerId: string;
  fromDate: string;
  toDate: string;
  timezone: string;
  sessionScope: string;
}) {
  useTranslation();
  const client = useManagementClient(apiUrl);
  const [offset, setOffset] = useState(0);
  const history = useQuery({
    queryKey: [
      'non-work-passages',
      apiUrl,
      sessionScope,
      siteId,
      workerId,
      fromDate,
      toDate,
      timezone,
      offset,
    ],
    queryFn: () =>
      client.nonWorkPassages(token, siteId, {
        workerId,
        fromDate,
        toDate,
        timezone,
        offset,
        limit: 10,
      }),
    refetchInterval: 30000,
  });
  const time = (value: string) =>
    new Intl.DateTimeFormat(uiLocale(), {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(value));
  const date = (value: string) =>
    new Intl.DateTimeFormat(uiLocale(), {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date(value));
  const paginated = history.isSuccess && (history.data.total > 10 || offset > 0);
  const pagerClass =
    'inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:border-orange-200 hover:bg-orange-50 focus-visible:outline-2 focus-visible:outline-orange-500 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-slate-200 disabled:hover:bg-white';
  return (
    <section className="bg-white" aria-label={tr('nonWork.title')} aria-busy={history.isPending}>
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-5 sm:px-6">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-700">
            <IconClock className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-[#071A2B]">{tr('nonWork.title')}</h3>
            <p className="mt-1 max-w-xl text-xs leading-relaxed text-slate-500">
              {tr('nonWork.description')}
            </p>
          </div>
        </div>
        {history.isSuccess && (
          <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold tabular-nums text-slate-600">
            {tr('nonWork.total', { count: history.data.total })}
          </span>
        )}
      </div>
      {history.isPending && (
        <div className="space-y-4 border-t border-slate-100 px-6 py-6" role="status">
          <span className="sr-only">{tr('nonWork.loading')}</span>
          {[0, 1].map((row) => (
            <div
              key={row}
              aria-hidden="true"
              className="grid gap-4 motion-safe:animate-pulse sm:grid-cols-3"
            >
              <div className="h-16 rounded-lg bg-slate-100" />
              <div className="h-16 rounded-lg bg-slate-100/70" />
              <div className="h-16 rounded-lg bg-slate-100/50" />
            </div>
          ))}
        </div>
      )}
      {history.isError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-4 border-t border-amber-100 bg-amber-50/50 px-6 py-6"
        >
          <p className="flex items-center gap-2 text-sm text-amber-900">
            <IconAlertCircle className="h-4 w-4 shrink-0" />
            {tr('nonWork.error')}
          </p>
          <button type="button" className={pagerClass} onClick={() => void history.refetch()}>
            {tr('nonWork.retry')}
          </button>
        </div>
      )}
      {history.isSuccess && (
        <>
          {!history.data.items.length && (
            <div className="flex min-h-48 flex-col items-center justify-center gap-3 border-t border-slate-100 px-6 py-10 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-50 text-slate-400">
                <IconClock className="h-5 w-5" />
              </span>
              <p className="max-w-md text-sm leading-relaxed text-slate-500">
                {tr('nonWork.empty')}
              </p>
            </div>
          )}
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {history.data.items.map((visit) => (
              <li
                key={visit.entryId}
                className="grid gap-5 px-5 py-5 transition-colors hover:bg-slate-50/50 sm:px-6 lg:grid-cols-[minmax(220px,1fr)_minmax(220px,1.3fr)_minmax(160px,0.8fr)] lg:gap-8"
              >
                <div>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${visit.exitedAt ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${visit.exitedAt ? 'bg-emerald-500' : 'bg-amber-500'}`}
                    />
                    {visit.exitedAt ? tr('nonWork.exited') : tr('nonWork.inside')}
                  </span>
                  <dl className="mt-4 grid grid-cols-2 gap-5">
                    <div>
                      <dt className="text-[11px] font-medium text-slate-500">
                        {tr('nonWork.entry')}
                      </dt>
                      <dd className="mt-1">
                        <time
                          dateTime={visit.enteredAt}
                          className="block text-base font-semibold tabular-nums tracking-tight text-[#071A2B]"
                        >
                          {time(visit.enteredAt)}
                        </time>
                        <span className="mt-0.5 block text-[11px] tabular-nums text-slate-500">
                          {date(visit.enteredAt)}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium text-slate-500">
                        {tr('nonWork.exit')}
                      </dt>
                      <dd className="mt-1">
                        {visit.exitedAt ? (
                          <>
                            <time
                              dateTime={visit.exitedAt}
                              className="block text-base font-semibold tabular-nums tracking-tight text-[#071A2B]"
                            >
                              {time(visit.exitedAt)}
                            </time>
                            <span className="mt-0.5 block text-[11px] tabular-nums text-slate-500">
                              {date(visit.exitedAt)}
                            </span>
                          </>
                        ) : (
                          <span className="block pt-0.5 text-xs font-medium text-slate-400">
                            {tr('nonWork.waitingExit')}
                          </span>
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>
                <div className="lg:border-l lg:border-slate-100 lg:pl-6">
                  <p className="text-[11px] font-medium text-slate-500">{tr('nonWork.reason')}</p>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm font-medium leading-relaxed text-slate-800">
                    {visit.reason}
                  </p>
                  <span className="mt-3 inline-flex rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-500">
                    {tr('nonWork.noPay')}
                  </span>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-slate-500">{tr('nonWork.operator')}</p>
                  <p className="mt-2 flex items-center gap-2 text-xs font-semibold text-slate-700">
                    <IconShield className="h-4 w-4 shrink-0 text-slate-400" />
                    {visit.confirmedByName}
                  </p>
                  <p className="mt-2 text-xs text-slate-500">
                    {tr('nonWork.gate')}: {visit.gateName}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          {paginated && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/50 px-5 py-4 sm:px-6">
              <p className="text-xs tabular-nums text-slate-500">
                {tr('nonWork.range', {
                  from: history.data.items.length ? offset + 1 : 0,
                  to: offset + history.data.items.length,
                  total: history.data.total,
                })}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={pagerClass}
                  disabled={offset === 0 || history.isFetching}
                  onClick={() => setOffset(Math.max(0, offset - 10))}
                >
                  <IconChevronLeft className="h-3.5 w-3.5" />
                  {tr('nonWork.previous')}
                </button>
                <button
                  type="button"
                  className={pagerClass}
                  disabled={
                    offset + history.data.items.length >= history.data.total || history.isFetching
                  }
                  onClick={() => setOffset(offset + 10)}
                >
                  {tr('nonWork.next')}
                  <IconChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
