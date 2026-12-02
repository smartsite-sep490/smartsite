import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useManagementClient } from '../../../features/auth/auth-session';
import { userErrorMessage } from '../../../i18n/messages';
import { attendanceDate, attendanceHours } from './attendance-display';
import { SmartSelect } from '../../ui/SmartFormControls';
import { uiLocale } from '../../../i18n';

export function ContractorMonthlyAttendance({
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
  const { t } = useTranslation();
  const client = useManagementClient(apiUrl);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() =>
    attendanceDate(new Date(), 'Asia/Ho_Chi_Minh').slice(0, 7),
  );
  const [offset, setOffset] = useState(0);
  const currentYear = Number(attendanceDate(new Date(), 'Asia/Ho_Chi_Minh').slice(0, 4));
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && Number(month.slice(0, 4)) >= 1000;
  const fromDate = `${month}-01`;
  const toDate = valid
    ? `${month}-${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()}`
    : '';
  const report = useQuery({
    queryKey: ['attendance-workers', apiUrl, sessionScope, siteId, 'monthly', month, offset],
    enabled: open && valid,
    queryFn: () =>
      client.attendanceWorkers(token, siteId, {
        fromDate,
        toDate,
        timezone: 'Asia/Ho_Chi_Minh',
        offset,
        limit: 20,
      }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-bold focus-visible:outline-2"
      >
        {t('attendance_report.monthly_title')}
      </button>
      {open && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <SmartSelect
              label={t('attendance_report.month_label')}
              size="sm"
              className="w-40"
              value={month.slice(5)}
              options={Array.from({ length: 12 }, (_, index) => ({
                value: String(index + 1).padStart(2, '0'),
                label: new Intl.DateTimeFormat(uiLocale(), {
                  month: 'long',
                  timeZone: 'UTC',
                }).format(new Date(Date.UTC(2000, index, 1))),
              }))}
              onChange={(value) => {
                setMonth(`${month.slice(0, 4)}-${value}`);
                setOffset(0);
              }}
            />
            <SmartSelect
              label={t('calendar.year')}
              size="sm"
              searchable
              className="w-32"
              value={month.slice(0, 4)}
              options={Array.from({ length: 131 }, (_, index) => ({
                value: String(currentYear - 100 + index),
                label: String(currentYear - 100 + index),
              }))}
              onChange={(value) => {
                setMonth(`${value}-${month.slice(5)}`);
                setOffset(0);
              }}
            />
          </div>
          {valid && report.isPending && <p role="status">{t('common.loading')}</p>}
          {report.error && (
            <div role="alert">
              {userErrorMessage(report.error)}{' '}
              <button type="button" onClick={() => void report.refetch()}>
                {t('common.retry')}
              </button>
            </div>
          )}
          {valid && report.data && !report.error && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr>
                      {[
                        'common.worker',
                        'attendance_report.regular_hours',
                        'attendance_report.overtime_hours',
                        'attendance_report.confirmed_total',
                      ].map((key) => (
                        <th key={key} className="p-3">
                          {t(key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.data.items.map((worker) => (
                      <tr key={worker.workerId} className="border-t border-slate-100">
                        <td className="p-3 font-semibold">
                          {worker.workerName}
                          <span className="block text-xs text-slate-500">{worker.workerCode}</span>
                        </td>
                        <td className="p-3">{attendanceHours(worker.regularMinutes)}</td>
                        <td className="p-3">{attendanceHours(worker.overtimeMinutes)}</td>
                        <td className="p-3 font-bold">{attendanceHours(worker.totalMinutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!report.data.items.length && <p>{t('attendance_report.monthly_empty')}</p>}
              <nav
                aria-label={t('attendance_report.monthly_title')}
                className="flex items-center justify-between text-sm"
              >
                <button
                  type="button"
                  disabled={offset === 0 || report.isFetching}
                  onClick={() => setOffset(Math.max(0, offset - 20))}
                  className="rounded-lg border px-3 py-2 disabled:opacity-40"
                >
                  {t('common.previous')}
                </button>
                <span>
                  {Math.floor(offset / 20) + 1} / {Math.max(1, Math.ceil(report.data.total / 20))}
                </span>
                <button
                  type="button"
                  disabled={offset + 20 >= report.data.total || report.isFetching}
                  onClick={() => setOffset(offset + 20)}
                  className="rounded-lg border px-3 py-2 disabled:opacity-40"
                >
                  {t('common.next')}
                </button>
              </nav>
            </>
          )}
        </>
      )}
    </section>
  );
}
