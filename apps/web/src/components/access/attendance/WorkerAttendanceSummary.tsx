import { useManagementClient } from '../../../features/auth/auth-session';
import { translate as tr, uiLocale } from '../../../i18n';
import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { teamText } from '../../team-attendance/team-attendance-copy';
import { AttendanceResolutionNotice } from './AttendanceResolutionNotice';
import { useQuery } from '@tanstack/react-query';
import {
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconCalendar,
  IconCheck,
  IconTrendingUp,
  IconAlertTriangle,
} from '../../icons';
import {
  attendanceDate,
  attendanceHours,
  attendanceLabel,
  attendanceTime,
  formatWorkDate,
} from './attendance-display';

function clockTime(value: string | null | undefined, timezone: string, seconds = false) {
  return value
    ? new Intl.DateTimeFormat(uiLocale(), {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        ...(seconds ? { second: '2-digit' as const } : {}),
        hourCycle: 'h23',
      }).format(new Date(value))
    : '—';
}

export function WorkerAttendanceSummary({
  apiUrl,
  token,
  siteId,
  sessionScope,
  selectedDayId,
}: {
  apiUrl: string;
  token: string;
  siteId: string;
  sessionScope: string;
  selectedDayId: string;
}) {
  useTranslation();

  const [isExpanded, setIsExpanded] = useState(false);
  const [pickedShift, setPickedShift] = useState({ scope: '', id: '' });
  const [now, setNow] = useState(0);
  useEffect(() => {
    const updateNow = () => setNow(Date.now());
    updateNow();
    const interval = window.setInterval(updateNow, 30_000);
    return () => window.clearInterval(interval);
  }, []);
  const client = useManagementClient(apiUrl);
  const scope = [apiUrl, sessionScope, siteId];
  const context = useQuery({
    queryKey: ['attendance-worker-context', ...scope],
    queryFn: () => client.attendanceDays(token, siteId, { limit: 1 }),
    refetchInterval: 30000,
  });
  // Use the latest workday's configured timezone; before any attendance exists,
  // explicitly use the device timezone rather than invent a Site timezone.
  const timezone =
    context.data?.items[0]?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = attendanceDate(new Date(), timezone);
  const fromDate = `${today.slice(0, 7)}-01`;
  const toDate = `${today.slice(0, 7)}-${new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate()}`;
  const enabled = context.isSuccess;
  const current = useQuery({
    queryKey: ['attendance-worker-today', ...scope, today],
    enabled,
    queryFn: () =>
      client.attendanceDays(token, siteId, { fromDate: today, toDate: today, limit: 100 }),
    refetchInterval: 30000,
  });
  const monthly = useQuery({
    queryKey: ['attendance-worker-month', ...scope, fromDate, toDate],
    enabled,
    queryFn: () => client.attendanceTimesheets(token, siteId, { fromDate, toDate }),
    refetchInterval: 30000,
  });
  const daysPresent = useQuery({
    queryKey: ['attendance-worker-days-present', ...scope, fromDate, toDate, timezone],
    enabled,
    queryFn: async () => {
      let workerId = '';
      for (let offset = 0; ; offset += 100) {
        const page = await client.listWorkers(token, siteId, { offset, limit: 100 });
        const self = page.items.find((worker) => worker.userId === sessionScope);
        if (self) {
          workerId = self.id;
          break;
        }
        if (offset + page.items.length >= page.total || page.items.length === 0)
          throw new Error('WORKER_ATTENDANCE_REPORT_UNAVAILABLE');
      }
      const report = await client.attendanceWorkers(token, siteId, {
        fromDate,
        toDate,
        timezone,
        workerId,
        limit: 1,
      });
      const worker = report.items.find((item) => item.workerId === workerId);
      if (!worker) throw new Error('WORKER_ATTENDANCE_REPORT_UNAVAILABLE');
      return worker;
    },
    refetchInterval: 30000,
  });
  const selectionScope = JSON.stringify([...scope, today]);
  const todayShifts = [...(current.data?.items ?? [])].sort(
    (a, b) =>
      Date.parse(b.startsAt ?? `${b.workDate}T00:00:00Z`) -
      Date.parse(a.startsAt ?? `${a.workDate}T00:00:00Z`),
  );
  const preferredShift =
    todayShifts.find(
      (d) => d.startsAt && d.endsAt && Date.parse(d.startsAt) <= now && now < Date.parse(d.endsAt),
    ) ??
    todayShifts
      .filter((d) => d.startsAt && Date.parse(d.startsAt) > now)
      .sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!))[0] ??
    todayShifts[0];
  const selectedShift =
    pickedShift.scope === selectionScope && todayShifts.some((d) => d.id === pickedShift.id)
      ? pickedShift.id
      : '';
  const dayId = selectedDayId || selectedShift || preferredShift?.id || '';
  const detail = useQuery({
    queryKey: ['attendance-day-detail', ...scope, dayId],
    enabled: enabled && !!dayId,
    queryFn: () => client.attendanceDayDetail(token, siteId, dayId),
    refetchInterval: 30000,
  });

  const cards = [
    {
      get label() {
        return tr('common.today_s_recorded_hours');
      },
      icon: IconClock,
      iconBg: 'bg-orange-50 text-[#F66B17] border border-orange-100/60',
      query: current,
      value: attendanceHours(
        current.data?.items.reduce((n, d) => n + (d.confirmedMinutes ?? 0), 0) ?? 0,
      ),
    },
    {
      get label() {
        return tr('worker_attendance_summary.confirmed_hours_this_month');
      },
      icon: IconCheck,
      iconBg: 'bg-emerald-50 text-emerald-600 border border-emerald-100/60',
      query: monthly,
      value: attendanceHours(monthly.data?.items.reduce((n, r) => n + r.totalMinutes, 0) ?? 0),
    },
    {
      get label() {
        return tr('worker_attendance_summary.confirmed_overtime_this_month');
      },
      icon: IconTrendingUp,
      iconBg: 'bg-blue-50 text-blue-600 border border-blue-100/60',
      query: monthly,
      value: attendanceHours(monthly.data?.items.reduce((n, r) => n + r.overtimeMinutes, 0) ?? 0),
    },
    {
      get label() {
        return tr('worker_attendance_summary.days_present_this_month');
      },
      icon: IconCalendar,
      iconBg: 'bg-emerald-50 text-emerald-600 border border-emerald-100/60',
      query: daysPresent,
      value: daysPresent.data
        ? `${daysPresent.data.presentDays} / ${daysPresent.data.requiredDays}`
        : tr('common.unavailable'),
    },
    {
      get label() {
        return tr('worker_attendance_summary.days_needing_attention_this_month');
      },
      icon: IconAlertTriangle,
      iconBg: 'bg-amber-50 text-amber-600 border border-amber-100/60',
      query: daysPresent,
      value: String(daysPresent.data?.reviewDays ?? 0),
    },
  ];

  if (context.isError)
    return (
      <div
        role="alert"
        className="rounded-2xl border border-red-200 bg-red-50 p-4 text-xs font-semibold text-red-700 flex items-center justify-between"
      >
        <span>{tr('common.work_hours_unavailable')}</span>
        <button
          onClick={() => void context.refetch()}
          className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 transition-colors"
        >
          {tr('common.retry_summary')}
        </button>
      </div>
    );

  const sessions = detail.data?.sessions ?? [];
  const day = detail.data?.day;

  return (
    <div className="space-y-4">
      {/* ── WORKER METRIC CARDS ──── */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-3 xl:grid-cols-5">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="group relative rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-xs transition-all hover:border-slate-300 hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <div
                  className={`flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-xl ${card.iconBg} shadow-2xs transition-transform group-hover:scale-105`}
                >
                  <Icon className="h-5 w-5" />
                </div>
              </div>

              <div className="mt-3 sm:mt-4">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {card.label}
                </p>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-xl sm:text-2xl font-black tracking-tight text-[#071A2B]">
                    {card.query.isError
                      ? tr('common.unavailable')
                      : card.query.isPending
                        ? tr('common.loading')
                        : card.value}
                  </span>
                </div>
              </div>

              {card.query.isError && (
                <div className="mt-3">
                  <button
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-bold text-red-700 hover:bg-red-100 transition-colors"
                    onClick={() => void card.query.refetch()}
                    aria-label={tr('common.retry_value', { value1: card.label })}
                  >
                    {tr('common.retry_value', { value1: card.label })}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── ATTENDANCE INTERVALS EXPANDABLE DRAWER ─────────────── */}
      <section className="rounded-2xl border border-slate-200/80 bg-white shadow-xs overflow-hidden transition-all">
        <button
          type="button"
          aria-expanded={isExpanded}
          className="w-full flex items-center justify-between p-4 sm:p-5 text-left group hover:bg-slate-50/50 transition-colors cursor-pointer"
          onClick={() => setIsExpanded(!isExpanded)}
        >
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-orange-50 text-[#F66B17] flex items-center justify-center border border-orange-100/60 shadow-2xs">
              <IconClock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-[#071A2B] group-hover:text-[#F66B17] transition-colors text-sm">
                {selectedDayId
                  ? tr('worker_attendance_summary.attendance_intervals_value', {
                      value1: detail.data?.day.workDate
                        ? formatWorkDate(detail.data.day.workDate)
                        : tr('common.selected_day'),
                    })
                  : tr('common.today_s_attendance_intervals')}
              </h3>
              <p className="text-xs text-slate-400 font-medium mt-0.5">
                {selectedDayId ? tr('common.selected_workday') : formatWorkDate(today)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200/80 bg-white text-xs font-semibold text-slate-600 group-hover:border-slate-300 group-hover:text-[#071A2B] shadow-2xs transition-all">
            <span>{isExpanded ? tr('common.hide_details') : tr('common.view_details')}</span>
            {isExpanded ? (
              <IconChevronDown className="w-3.5 h-3.5" />
            ) : (
              <IconChevronRight className="w-3.5 h-3.5" />
            )}
          </div>
        </button>

        {isExpanded && (
          <div className="p-5 pt-0 border-t border-slate-100 animate-in fade-in slide-in-from-top-2 duration-200">
            {current.isError && !selectedDayId ? (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700 flex items-center justify-between"
              >
                <span>{tr('common.today_s_attendance_unavailable')}</span>
                <button
                  onClick={() => void current.refetch()}
                  className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-bold text-red-700 hover:bg-red-50"
                >
                  {tr('common.retry_today')}
                </button>
              </div>
            ) : context.isPending || current.isPending || (!!dayId && detail.isPending) ? (
              <p role="status" className="mt-4 text-xs text-slate-500 font-medium">
                {tr('common.loading_intervals')}
              </p>
            ) : detail.isError ? (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700 flex items-center justify-between"
              >
                <span>{tr('common.intervals_unavailable')}</span>
                <button
                  onClick={() => void detail.refetch()}
                  className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-bold text-red-700 hover:bg-red-50"
                >
                  {tr('common.retry_intervals')}
                </button>
              </div>
            ) : !dayId ? (
              <p className="mt-4 text-xs text-slate-500 font-medium">
                {tr('worker_attendance_summary.no_attendance_recorded_today')}
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                {!selectedDayId && todayShifts.length > 1 && (
                  <label className="block text-xs font-semibold text-slate-600">
                    {teamText('teamWeb.selectAttendanceShift')}
                    <select
                      aria-label={teamText('teamWeb.selectAttendanceShift')}
                      value={dayId}
                      onChange={(event) =>
                        setPickedShift({ scope: selectionScope, id: event.target.value })
                      }
                      className="mt-2 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-orange-500"
                    >
                      {todayShifts.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.shiftName ?? tr('common.shift')} · {clockTime(d.startsAt, d.timezone)}{' '}
                          – {clockTime(d.endsAt, d.timezone)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <AttendanceResolutionNotice
                  issues={detail.data?.day.anomalies ?? []}
                  siteId={siteId}
                />
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium text-slate-500">
                        {tr('attendance_today.assigned_shift')}
                      </p>
                      <h4 className="mt-1 text-base font-bold text-[#071A2B]">
                        {day?.shiftName ??
                          tr('worker_attendance_summary.no_shift_linked_to_this_attendance_day')}
                      </h4>
                    </div>
                    {day?.status && (
                      <span
                        className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${day.status === 'CONFIRMED' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : day.status === 'IN_PROGRESS' ? 'border-blue-200 bg-blue-50 text-blue-700' : 'border-amber-200 bg-amber-50 text-amber-800'}`}
                      >
                        {attendanceLabel(day.status)}
                      </span>
                    )}
                  </div>
                  <div className="mt-4 grid gap-4 border-t border-slate-200/80 pt-4 sm:grid-cols-2">
                    <div>
                      <p className="text-xs text-slate-500">
                        {tr('attendance_today.scheduled_hours')}
                      </p>
                      <p className="mt-1 text-xl font-bold tabular-nums text-[#071A2B]">
                        {clockTime(day?.startsAt, day?.timezone ?? timezone)}{' '}
                        <span className="text-slate-400">–</span>{' '}
                        {clockTime(day?.endsAt, day?.timezone ?? timezone)}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {day?.startsAt &&
                        day.endsAt &&
                        attendanceDate(new Date(day.startsAt), day.timezone) !==
                          attendanceDate(new Date(day.endsAt), day.timezone)
                          ? `${formatWorkDate(attendanceDate(new Date(day.startsAt), day.timezone))} → ${formatWorkDate(attendanceDate(new Date(day.endsAt), day.timezone))}`
                          : formatWorkDate(day?.workDate)}
                      </p>
                    </div>
                    <div className="sm:border-l sm:border-slate-200/80 sm:pl-5">
                      <p className="text-xs text-slate-500">
                        {tr('attendance_report.working_hours')}
                      </p>
                      <p className="mt-1 text-xl font-bold text-[#071A2B]">
                        {day?.confirmedMinutes != null
                          ? attendanceHours(day.confirmedMinutes)
                          : tr(
                              day?.status === 'IN_PROGRESS'
                                ? 'attendance_report.not_ended'
                                : 'attendance_report.pending_hours',
                            )}
                      </p>
                      {day?.confirmedMinutes == null && (
                        <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                          {tr(
                            day?.status === 'IN_PROGRESS'
                              ? 'attendance_today.hours_hint'
                              : 'attendance_today.review_hint',
                          )}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {!sessions.length && (
                  <p className="text-xs text-slate-400 py-2">
                    {tr('worker_attendance_summary.no_attendance_intervals_recorded')}
                  </p>
                )}

                <div className="space-y-3">
                  {!!sessions.length && (
                    <h4 className="text-xs font-semibold text-slate-600">
                      {tr('attendance_today.actual_passages')}
                    </h4>
                  )}
                  {sessions.map((s, index) => {
                    const duplicate =
                      s.status === 'IGNORED' || (s.status === 'NEEDS_REVIEW' && !s.effectiveInAt);
                    const tz = detail.data!.day.timezone;
                    return (
                      <div
                        key={s.id}
                        className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-500">
                            {tr('attendance_today.interval', { number: index + 1 })}
                          </span>
                          <span
                            className={`font-semibold ${duplicate ? 'text-slate-500' : s.effectiveInAt && s.effectiveOutAt ? 'text-emerald-700' : 'text-amber-700'}`}
                          >
                            {attendanceLabel(s.status)}
                          </span>
                        </div>
                        {duplicate ? (
                          <p className="text-slate-600">
                            {tr(
                              'worker_attendance_summary.duplicate_check_in_value_no_work_hours_added',
                              { value1: attendanceTime(s.rawInAt, tz, true) },
                            )}
                          </p>
                        ) : (
                          <dl className="grid grid-cols-2 gap-4 border-t border-slate-100 pt-3">
                            <div>
                              <dt className="text-slate-500">{tr('attendance_report.check_in')}</dt>
                              <dd className="mt-1 text-lg font-bold tabular-nums text-[#071A2B]">
                                {s.effectiveInAt ? clockTime(s.effectiveInAt, tz, true) : '—'}
                              </dd>
                              <dd className="mt-1 text-slate-500">
                                {s.effectiveInAt
                                  ? formatWorkDate(attendanceDate(new Date(s.effectiveInAt), tz))
                                  : tr('common.missing_check_in')}
                              </dd>
                            </div>
                            <div className="border-l border-slate-100 pl-4">
                              <dt className="text-slate-500">
                                {tr('attendance_report.check_out')}
                              </dt>
                              <dd className="mt-1 text-lg font-bold tabular-nums text-[#071A2B]">
                                {s.effectiveOutAt ? clockTime(s.effectiveOutAt, tz, true) : '—'}
                              </dd>
                              <dd className="mt-1 text-slate-500">
                                {s.effectiveOutAt
                                  ? formatWorkDate(attendanceDate(new Date(s.effectiveOutAt), tz))
                                  : tr(
                                      s.status === 'MISSING_OUT'
                                        ? 'common.missing_check_out'
                                        : 'attendance_today.no_checkout',
                                    )}
                              </dd>
                            </div>
                          </dl>
                        )}
                        {s.status === 'MISSING_IN' && (
                          <p className="text-amber-700 font-medium">
                            {tr(
                              'worker_attendance_summary.the_value_check_out_has_no_matching_check_in',
                              { value1: attendanceTime(s.rawOutAt ?? s.effectiveOutAt, tz, true) },
                            )}
                          </p>
                        )}
                        {!duplicate && s.status === 'CORRECTED' && (
                          <p className="text-[11px] text-slate-400">
                            {tr('worker_attendance_summary.original_events_value_value', {
                              value1: attendanceTime(s.rawInAt, tz, true),
                              value2: attendanceTime(s.rawOutAt, tz, true),
                            })}
                          </p>
                        )}
                        {s.ignoreReason && (
                          <p className="text-[11px] text-slate-500">
                            {tr('common.reason_value', { value1: s.ignoreReason })}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
