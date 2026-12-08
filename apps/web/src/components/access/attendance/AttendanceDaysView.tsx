import { AttendanceRequestSection } from './AttendanceRequestSection';
import { SmartNativeSelect } from '../../ui/SmartNativeSelect';
import { GateAbsenceReviewCard } from './GateAbsenceReviewCard';
import { ZoneAttendanceReviewCard } from './ZoneAttendanceReviewCard';
import { useManagementClient } from '../../../features/auth/auth-session';
import { localizedError, userErrorMessage } from '../../../i18n/messages';
import { uiLocale } from '../../../i18n';
import { localizedLabel } from '../../../i18n/labels';
import { translate as tr } from '../../../i18n';
import { useTranslation } from 'react-i18next';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { loadAllPages } from '../../workforce/load-all-pages';
import {
  attendanceLabel,
  attendanceHours,
  attendanceDate,
  formatWorkDate,
} from './attendance-display';
import { SmartDatePicker, SmartSelect, type SmartSelectOption } from '../../ui';
import { notifyWorkflowFailure, notifyWorkflowSuccess } from '../../ui/form-feedback';
import { requestTimeInstant, requestWallTime } from './attendance-request-time';
import { useAttendanceRequestEligibility } from './useAttendanceRequestEligibility';
import {
  TIME_REQUEST_TIMING_MESSAGES,
  timeRequestTimingIssue,
} from '@smartsite/contracts/leave-notice';
import type {
  AttendanceDayResponse,
  AttendanceDayStatus,
  AttendanceTimeRequestResponse,
  AttendanceSessionResponse,
  LeaveNoticeType,
} from '@smartsite/contracts';
import {
  IconChevronRight,
  IconChevronLeft,
  IconRefresh,
  IconClock,
  IconCalendar,
  IconCheck,
  IconX,
  IconEye,
  IconAlertTriangle,
  IconFilter,
  IconUsers,
} from '../../icons';

const hours = (minutes: number) => attendanceHours(minutes);
const shiftTime = (value: string | null, timezone: string) =>
  value
    ? new Date(value).toLocaleString(uiLocale(), { timeZone: timezone })
    : tr('common.unavailable');

function StatusBadge({ status }: { status: string }) {
  useTranslation();

  const map: Record<string, { label: string; cls: string }> = {
    ABSENT: {
      get label() {
        return localizedLabel('ABSENT');
      },
      cls: 'bg-rose-50 text-rose-700 border-rose-200',
    },
    IN_PROGRESS: {
      get label() {
        return tr('common.in_progress');
      },
      cls: 'bg-blue-50 text-blue-700 border-blue-200',
    },
    NEEDS_REVIEW: {
      get label() {
        return tr('common.needs_review');
      },
      cls: 'bg-amber-50 text-amber-700 border-amber-200',
    },
    CONFIRMED: {
      get label() {
        return tr('common.confirmed');
      },
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    },
    MISSING_IN: {
      get label() {
        return tr('common.missing_in');
      },
      cls: 'bg-red-50 text-red-700 border-red-200',
    },
    IGNORED: {
      get label() {
        return tr('common.ignored');
      },
      cls: 'bg-slate-100 text-slate-500 border-slate-200',
    },
    PENDING: {
      get label() {
        return tr('common.pending_approval');
      },
      cls: 'bg-amber-50 text-amber-700 border-amber-200',
    },
    PENDING_MANAGER: {
      get label() {
        return tr('common.pending_approval');
      },
      cls: 'bg-amber-50 text-amber-700 border-amber-200',
    },
    APPROVED: {
      get label() {
        return tr('common.approved');
      },
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    },
    REJECTED: {
      get label() {
        return tr('common.rejected');
      },
      cls: 'bg-red-50 text-red-700 border-red-200',
    },
  };
  const cfg = map[status] ?? { label: status, cls: 'bg-slate-100 text-slate-600 border-slate-200' };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${cfg.cls}`}
    >
      {attendanceLabel(status)}
    </span>
  );
}

export function AttendanceDaysView({
  apiUrl,
  token,
  siteId,
  sessionScope,
  selectedDayId,
  onSelectDay,
  isWorker,
  children,
  activeSubTab,
  workerId,
}: {
  apiUrl: string;
  token: string;
  siteId: string;
  sessionScope: string;
  selectedDayId?: string;
  onSelectDay?: (id: string) => void;
  isWorker?: boolean;
  children?: React.ReactNode;
  activeSubTab?: 'timesheet' | 'requests';
  workerId?: string;
}) {
  useTranslation();

  const client = useManagementClient(apiUrl);
  const cache = useQueryClient();
  const [today] = useState(() => attendanceDate(new Date(), 'Asia/Ho_Chi_Minh'));
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [workerSelection, setWorkerFilter] = useState('');
  const workerFilter = workerId ?? workerSelection;
  const [statusFilter, setStatusFilter] = useState<AttendanceDayStatus | ''>('');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<AttendanceDayResponse | null>(null);
  const [kind, setKind] = useState<'OVERTIME' | 'LEAVE'>('OVERTIME');
  const [noticeType, setNoticeType] = useState<LeaveNoticeType>('PLANNED');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [reason, setReason] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [rejectingRequest, setRejectingRequest] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [requestKind, setRequestKind] = useState<'OVERTIME' | 'LEAVE'>('LEAVE');
  const [requestStatus, setRequestStatus] = useState<'' | 'PENDING' | 'APPROVED' | 'REJECTED'>('');
  const [requestOffset, setRequestOffset] = useState(0);
  const requestId = useRef<{ fingerprint: string; id: string } | null>(null);
  const [submittedRequest, setSubmittedRequest] = useState<{
    id: string;
    kind: 'OVERTIME' | 'LEAVE';
  } | null>(null);

  const query = useQuery({
    queryKey: [
      'attendance-days',
      apiUrl,
      sessionScope,
      siteId,
      fromDate,
      toDate,
      workerFilter,
      statusFilter,
      offset,
    ],
    queryFn: () =>
      client.attendanceDays(token, siteId, {
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {}),
        ...(workerFilter ? { workerId: workerFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        offset,
        limit: 20,
      }),
    refetchInterval: 30000,
  });

  const schedules = useQuery({
    queryKey: ['attendance-schedules', apiUrl, sessionScope, siteId],
    queryFn: ({ signal }) =>
      loadAllPages(
        (page) => client.listWorkerSchedules(token, siteId, { ...page, status: 'ACTIVE' }),
        signal,
      ),
    enabled: query.data?.canRequest === true,
    refetchInterval: 30000,
  });

  const requestShifts = useQuery({
    queryKey: ['attendance-request-shifts', apiUrl, sessionScope, siteId],
    queryFn: ({ signal }) => loadAllPages((page) => client.listShifts(token, siteId, page), signal),
    enabled: query.data?.canRequest === true,
    refetchInterval: 30000,
  });
  const eligibility = useAttendanceRequestEligibility({
    client,
    apiUrl,
    token,
    siteId,
    sessionScope,
    enabled: query.data?.canRequest === true && !submittedRequest,
    schedules: schedules.data?.items ?? [],
    shifts: requestShifts.data?.items ?? [],
    kind,
    noticeType,
  });
  const { availableSchedules } = eligibility;

  const workers = useQuery({
    queryKey: ['attendance-workers', apiUrl, sessionScope, siteId],
    queryFn: ({ signal }) =>
      loadAllPages((page) => client.listWorkers(token, siteId, page), signal),
    enabled: query.data?.canReview === true,
  });

  const detailId =
    selected?.id ?? selectedDayId ?? new URLSearchParams(window.location.search).get('dayId') ?? '';
  const detail = useQuery({
    queryKey: ['attendance-day-detail', apiUrl, sessionScope, siteId, detailId],
    enabled: !!detailId,
    queryFn: () => client.attendanceDayDetail(token, siteId, detailId),
    refetchInterval: 30000,
  });

  const timesheets = useQuery({
    queryKey: [
      'attendance-timesheets',
      apiUrl,
      sessionScope,
      siteId,
      fromDate,
      toDate,
      workerFilter,
    ],
    queryFn: () =>
      client.attendanceTimesheets(token, siteId, {
        ...(workerFilter ? { workerId: workerFilter } : {}),
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {}),
      }),
    refetchInterval: 30000,
  });

  const [scheduleId, setScheduleId] = useState('');
  const selectedRequestSchedule = availableSchedules.find((s) => s.schedule.id === scheduleId);
  const suggestTimes = (id: string, requestKind: 'OVERTIME' | 'LEAVE', selectedAt: Date) => {
    setScheduleId(id);
    const entry = availableSchedules.find((s) => s.schedule.id === id);
    if (!entry) {
      setStartsAt('');
      setEndsAt('');
      return;
    }
    if (requestKind === 'LEAVE') {
      const remainingStart =
        noticeType === 'EMERGENCY' && selectedAt > entry.window.startsAt
          ? new Date(Math.ceil(+selectedAt / 60000) * 60000)
          : entry.window.startsAt;
      setStartsAt(requestWallTime(remainingStart, entry.shift.timezone));
      setEndsAt(entry.endsAt);
    } else {
      const end = requestTimeInstant(entry.endsAt, entry.shift.timezone);
      const start = new Date(Math.max(+end, Math.ceil((+selectedAt + 60000) / 60000) * 60000));
      setStartsAt(requestWallTime(start, entry.shift.timezone));
      setEndsAt(requestWallTime(new Date(+start + 3600000), entry.shift.timezone));
    }
    request.reset();
  };
  const resetRequestSchedule = () => {
    setScheduleId('');
    setStartsAt('');
    setEndsAt('');
    requestId.current = null;
    request.reset();
  };
  const timeRequests = useQuery({
    queryKey: [
      'attendance-time-requests',
      apiUrl,
      sessionScope,
      siteId,
      workerFilter,
      requestKind,
      requestStatus,
      requestOffset,
    ],
    queryFn: () =>
      client.attendanceTimeRequests(token, siteId, {
        kind: requestKind,
        ...(workerFilter ? { workerId: workerFilter } : {}),
        ...(requestStatus ? { status: requestStatus } : {}),
        offset: requestOffset,
        limit: 20,
      }),
    enabled: query.isSuccess,
    refetchInterval: 30000,
  });

  const submittedStatus = useQuery({
    queryKey: [
      'attendance-submitted-request',
      apiUrl,
      sessionScope,
      siteId,
      submittedRequest?.kind,
      submittedRequest?.id,
    ],
    enabled: !!submittedRequest && query.data?.canRequest === true,
    queryFn: async ({ signal }) => {
      const result = await loadAllPages(
        (page) =>
          client.attendanceTimeRequests(token, siteId, { ...page, kind: submittedRequest!.kind }),
        signal,
      );
      return result.items.find((r) => r.id === submittedRequest!.id) ?? null;
    },
    refetchInterval: 15000,
  });

  const invalidate = async () => {
    await cache.invalidateQueries({
      queryKey: ['attendance-leave-availability', apiUrl, sessionScope, siteId],
    });
    await cache.invalidateQueries({
      queryKey: ['attendance-submitted-request', apiUrl, sessionScope, siteId],
    });
    await Promise.all([
      cache.invalidateQueries({
        queryKey: ['attendance-time-requests', apiUrl, sessionScope, siteId],
      }),
      cache.invalidateQueries({ queryKey: ['attendance-days', apiUrl, sessionScope, siteId] }),
      cache.invalidateQueries({ queryKey: ['attendance', apiUrl, sessionScope, siteId] }),
      cache.invalidateQueries({ queryKey: ['notifications'] }),
      cache.invalidateQueries({
        queryKey: ['attendance-day-detail', apiUrl, sessionScope, siteId],
      }),
      cache.invalidateQueries({
        queryKey: ['attendance-timesheets', apiUrl, sessionScope, siteId],
      }),
      ...[
        'attendance-worker-context',
        'attendance-worker-today',
        'attendance-worker-month',
        'attendance-worker-attention',
      ].map((name) => cache.invalidateQueries({ queryKey: [name, apiUrl, sessionScope, siteId] })),
    ]);
  };

  const request = useMutation({
    mutationFn: async () => {
      if (!scheduleId || !startsAt || !endsAt || !reason.trim())
        throw new Error(tr('attendance_days_view.select_a_schedule_start_end_and_reason'));
      const submittedAt = eligibility.getNow();
      if (kind === 'LEAVE' && !eligibility.ready)
        throw new Error(tr('attendance_leave.availability_unavailable'));
      if (
        kind === 'LEAVE' &&
        eligibility.availableAt &&
        Date.parse(eligibility.availableAt) > +submittedAt
      )
        throw new Error(tr('attendance_leave.cooldown_error'));
      if (!selectedRequestSchedule || schedules.isError || requestShifts.isError)
        throw new Error(tr('attendance_days_view.select_a_current_assigned_shift'));
      const timingIssue = timeRequestTimingIssue(
        { ...selectedRequestSchedule.window, timezone: selectedRequestSchedule.shift.timezone },
        kind,
        noticeType,
        submittedAt,
      );
      if (timingIssue) throw new Error(TIME_REQUEST_TIMING_MESSAGES[timingIssue]);
      const start = requestTimeInstant(startsAt, selectedRequestSchedule.shift.timezone);
      const end = requestTimeInstant(endsAt, selectedRequestSchedule.shift.timezone);
      const shiftStart = requestTimeInstant(
        selectedRequestSchedule.startsAt,
        selectedRequestSchedule.shift.timezone,
      );
      const shiftEnd = requestTimeInstant(
        selectedRequestSchedule.endsAt,
        selectedRequestSchedule.shift.timezone,
      );
      if (end <= start) throw new Error(tr('attendance_days_view.end_time_must_follow_start_time'));
      if (kind === 'OVERTIME' && (start <= submittedAt || (start < shiftEnd && end > shiftStart)))
        throw new Error(
          tr('attendance_days_view.overtime_must_start_in_the_future_outside_regular_shift_hours'),
        );
      if (
        kind === 'OVERTIME' &&
        startsAt.slice(0, 10) !==
          attendanceDate(
            start >= shiftEnd ? shiftEnd : shiftStart,
            selectedRequestSchedule.shift.timezone,
          )
      )
        throw new Error(tr('attendance_days_view.overtime_must_start_on_the_assigned_shift_day'));
      if (kind === 'LEAVE' && (start < shiftStart || end > shiftEnd))
        throw new Error(tr('attendance_days_view.leave_must_be_within_the_assigned_shift'));
      const input = {
        workerScheduleId: scheduleId,
        kind,
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
        reason: reason.trim(),
        ...(kind === 'LEAVE' ? { noticeType } : {}),
      };
      const fingerprint = JSON.stringify([siteId, sessionScope, input]);
      if (requestId.current?.fingerprint !== fingerprint)
        requestId.current = { fingerprint, id: crypto.randomUUID() };
      const result = await client.requestAttendanceTime(token, siteId, {
        ...input,
        requestId: requestId.current.id,
      });
      return { ...result, kind: input.kind };
    },
    onSuccess: async (result) => {
      notifyWorkflowSuccess(
        tr(
          result.kind === 'OVERTIME'
            ? 'attendance_days_view.overtime_request_sent'
            : 'attendance_days_view.leave_request_sent',
        ),
      );
      setSubmittedRequest({ id: result.id, kind: result.kind });
      setRequestKind(result.kind);
      setRequestStatus('');
      setRequestOffset(0);
      requestId.current = null;
      setReason('');
      await invalidate();
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const review = useMutation({
    mutationFn: ({
      r,
      approve,
      reason,
    }: {
      r: AttendanceTimeRequestResponse;
      approve: boolean;
      reason?: string;
    }) =>
      client.reviewAttendanceTime(token, siteId, r.id, r.kind, {
        approve,
        ...(!approve ? { reviewNote: reason?.trim() ?? '' } : {}),
      }),
    onSuccess: async (_data, variables) => {
      setRejectingRequest('');
      setRejectionReason('');
      notifyWorkflowSuccess(
        tr(
          variables.approve
            ? 'attendance_review.time_request_approved'
            : 'attendance_review.time_request_rejected',
        ),
      );
      await invalidate();
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const confirm = useMutation({
    mutationFn: (day: AttendanceDayResponse) =>
      client.confirmAttendanceDay(token, siteId, day.id, {
        expectedVersion: detail.data?.day?.version ?? day.version,
        reviewNote: reviewNote.trim(),
      }),
    onSuccess: async () => {
      notifyWorkflowSuccess(tr('attendance_review.hours_confirmed'));
      await invalidate();
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const ignoreDuplicate = useMutation({
    mutationFn: (session: AttendanceSessionResponse) =>
      client.ignoreDuplicateAttendance(token, siteId, session.id, {
        expectedSessionVersion: session.version,
        reason: reviewNote.trim(),
      }),
    onSuccess: async () => {
      notifyWorkflowSuccess(tr('attendance_review.duplicate_ignored'));
      await invalidate();
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const handleRefresh = () =>
    void Promise.all([
      query.refetch(),
      timesheets.refetch(),
      timeRequests.refetch(),
      ...(kind === 'LEAVE' && query.data?.canRequest ? [eligibility.availability.refetch()] : []),
      ...(query.data?.canRequest ? [schedules.refetch(), requestShifts.refetch()] : []),
      ...(query.data?.canReview ? [workers.refetch()] : []),
      ...(detailId ? [detail.refetch()] : []),
      ...(submittedRequest ? [submittedStatus.refetch()] : []),
      cache.invalidateQueries({ queryKey: ['attendance', apiUrl, sessionScope, siteId] }),
      ...[
        'attendance-worker-context',
        'attendance-worker-today',
        'attendance-worker-month',
        'attendance-worker-attention',
      ].map((name) => cache.invalidateQueries({ queryKey: [name, apiUrl, sessionScope, siteId] })),
    ]);

  if (query.isPending)
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white p-6 text-xs text-slate-500">
        <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#F66B17] border-t-transparent" />
        <span>{tr('common.loading_daily_attendance')}</span>
      </div>
    );

  if (query.error)
    return (
      <div
        role="alert"
        className="flex items-center justify-between rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-700"
      >
        <span>{userErrorMessage(query.error)}</span>
        <button
          onClick={() => void query.refetch()}
          className="flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 transition-colors"
        >
          <IconRefresh className="w-3.5 h-3.5" /> {tr('common.retry')}
        </button>
      </div>
    );

  const data = query.data;
  if (!data) return null;

  const activeDay = detail.data?.day ?? selected;

  return (
    <section className="space-y-5">
      <div className={activeSubTab === 'requests' ? 'hidden' : 'space-y-5'}>
        {/* ── KPI METRICS CARDS ───────────────────────────────────── */}
        {!isWorker && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-orange-50 text-[#F66B17] flex items-center justify-center shrink-0">
                <IconClock className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {tr('common.total_days')}
                </p>
                <p className="text-lg font-extrabold text-[#071A2B]">{data.total}</p>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <IconCheck className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {tr('attendance_days_view.confirmed_this_page')}
                </p>
                <p className="text-lg font-extrabold text-[#071A2B]">
                  {data.items.filter((d) => d.status === 'CONFIRMED').length}
                </p>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                <IconAlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {tr('attendance_days_view.needs_review_this_page')}
                </p>
                <p className="text-lg font-extrabold text-[#071A2B]">
                  {data.items.filter((d) => d.status === 'NEEDS_REVIEW').length}
                </p>
              </div>
            </div>
            {!isWorker && (
              <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                  <IconUsers className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {tr('attendance_days_view.workers_this_page')}
                  </p>
                  <p className="text-lg font-extrabold text-[#071A2B]">
                    {new Set(data.items.map((d) => d.workerId)).size}
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {children}

        {/* ── MAIN ATTENDANCE TABLE ──────────────────────────────── */}
        <div className="rounded-2xl border border-slate-200/80 bg-white shadow-xs overflow-hidden">
          {/* Card Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-orange-50 text-[#F66B17] flex items-center justify-center border border-orange-100/60 shadow-2xs">
                <IconClock className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#071A2B]">
                  {tr('common.daily_work_hours')}
                </h2>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleRefresh}
                title={tr('common.refresh')}
                aria-label={tr('common.refresh')}
                className="flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-300 hover:bg-slate-50 transition-all shadow-2xs active:scale-[0.98]"
              >
                <IconRefresh className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{tr('common.refresh')}</span>
              </button>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-100/80">
            <div className="flex flex-wrap items-end gap-3.5">
              <div className="space-y-1">
                <SmartDatePicker
                  id="filter-from-date"
                  label={tr('common.from')}
                  value={fromDate}
                  onChange={(val) => {
                    setFromDate(val);
                    setOffset(0);
                  }}
                  placeholder={tr('common.day_month_year')}
                  disablePast={false}
                  clearable
                  compact
                />
              </div>
              <div className="space-y-1">
                <SmartDatePicker
                  id="filter-to-date"
                  label={tr('common.to')}
                  value={toDate}
                  onChange={(val) => {
                    setToDate(val);
                    setOffset(0);
                  }}
                  placeholder={tr('common.day_month_year')}
                  disablePast={false}
                  clearable
                  compact
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="filter-status"
                  className="block text-[10px] font-bold uppercase tracking-wider text-slate-500"
                >
                  {tr('common.status')}
                </label>
                <div className="relative">
                  <IconFilter className="absolute left-2.5 top-1/2 -translate-y-1/2 z-10 pointer-events-none w-3.5 h-3.5 text-slate-400" />
                  <SmartNativeSelect
                    id="filter-status"
                    className="pl-8 pr-8 py-2 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-[#071A2B] shadow-2xs focus:border-[#F66B17] focus:ring-2 focus:ring-orange-100 focus:outline-none appearance-none cursor-pointer transition-all"
                    value={statusFilter}
                    onChange={(e) => {
                      setStatusFilter(e.target.value as AttendanceDayStatus | '');
                      setOffset(0);
                    }}
                  >
                    <option value="">{tr('common.all_statuses')}</option>
                    <option value="IN_PROGRESS">{tr('common.in_progress')}</option>
                    <option value="NEEDS_REVIEW">{tr('common.needs_review')}</option>
                    <option value="CONFIRMED">{tr('common.confirmed')}</option>
                    <option value="ABSENT">{localizedLabel('ABSENT')}</option>
                  </SmartNativeSelect>
                </div>
              </div>
              {data.canReview && (
                <div className="space-y-1">
                  <label
                    htmlFor="filter-worker"
                    className="block text-[10px] font-bold uppercase tracking-wider text-slate-500"
                  >
                    {tr('common.worker')}
                  </label>
                  <div className="relative">
                    <IconUsers className="absolute left-2.5 top-1/2 -translate-y-1/2 z-10 pointer-events-none w-3.5 h-3.5 text-slate-400" />
                    <SmartNativeSelect
                      id="filter-worker"
                      className="pl-8 pr-8 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-[#071A2B] focus:border-[#F66B17] focus:ring-2 focus:ring-orange-100 focus:outline-none appearance-none cursor-pointer"
                      value={workerFilter}
                      disabled={Boolean(workerId)}
                      onChange={(e) => {
                        setWorkerFilter(e.target.value);
                        setOffset(0);
                        setRequestOffset(0);
                      }}
                    >
                      <option value="">{tr('common.all_workers')}</option>
                      {workers.data?.items.map((worker) => (
                        <option key={worker.id} value={worker.id}>
                          {worker.displayName}
                        </option>
                      ))}
                    </SmartNativeSelect>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Table */}
          {!data.items.length ? (
            <div className="px-6 py-12 text-center">
              <div className="mx-auto w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                <IconCalendar className="w-5 h-5" />
              </div>
              <p className="text-sm font-semibold text-slate-500">
                {tr('attendance_days_view.no_attendance_days_in_this_range')}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-slate-100">
                    {(isWorker
                      ? [tr('common.date_99c40a'), tr('common.shift'), tr('common.confirmed_hours')]
                      : [
                          tr('common.worker_date'),
                          tr('common.shift'),
                          tr('attendance_report.working_hours'),
                          tr('common.overtime'),
                          tr('common.confirmed'),
                          tr('common.status'),
                          '',
                        ]
                    ).map((h) => (
                      <th
                        key={h}
                        className="px-4 py-3 text-[10px] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {data.items.map((day) => {
                    const isSelected = selected?.id === day.id;
                    return (
                      <tr
                        key={day.id}
                        className={`transition-colors ${isSelected ? 'bg-orange-50/60' : 'hover:bg-slate-50/70'}`}
                      >
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2.5">
                            {!isWorker && (
                              <div className="w-7 h-7 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center text-[10px] font-bold shrink-0">
                                {day.workerName.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                            <div>
                              {!isWorker && (
                                <p className="text-xs font-bold text-[#071A2B]">{day.workerName}</p>
                              )}
                              <p className="text-xs font-semibold text-slate-700">
                                {formatWorkDate(day.workDate)}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-600 whitespace-nowrap">
                          <span className="font-semibold text-slate-900">
                            {day.shiftName || tr('common.unassigned')}
                          </span>
                          {day.breakStartsAt && day.breakEndsAt && (
                            <p className="text-[11px] text-slate-500 mt-1">
                              {tr('common.unpaid_break_value_value', {
                                value1: shiftTime(day.breakStartsAt, day.timezone),
                                value2: shiftTime(day.breakEndsAt, day.timezone),
                              })}
                            </p>
                          )}
                        </td>
                        {!isWorker && (
                          <>
                            <td className="px-4 py-3.5 text-xs tabular-nums text-slate-700 whitespace-nowrap">
                              {hours(day.regularMinutes)}
                            </td>
                            <td className="px-4 py-3.5 text-xs tabular-nums text-slate-700 whitespace-nowrap">
                              {hours(day.overtimeMinutes)}
                            </td>
                          </>
                        )}
                        <td className="px-4 py-3.5 text-xs tabular-nums whitespace-nowrap">
                          <span className="font-semibold text-slate-900">
                            {day.status === 'ABSENT'
                              ? hours(0)
                              : day.confirmedMinutes === null
                                ? tr(
                                    day.status === 'IN_PROGRESS'
                                      ? 'attendance_report.not_ended'
                                      : 'attendance_report.pending_hours',
                                  )
                                : hours(day.confirmedMinutes)}
                          </span>
                        </td>
                        {!isWorker && (
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="space-y-1">
                              <StatusBadge status={day.status} />
                              {day.anomalies.length > 0 && (
                                <p className="text-[10px] text-amber-600 font-medium">
                                  {day.anomalies.map(attendanceLabel).join(', ')}
                                </p>
                              )}
                            </div>
                          </td>
                        )}
                        {!isWorker && (
                          <td className="px-4 py-3.5">
                            <button
                              aria-label={tr('common.view')}
                              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all shadow-2xs active:scale-[0.98] ${
                                isSelected
                                  ? 'bg-[#F66B17] text-white'
                                  : 'border border-slate-200/90 text-slate-600 hover:border-[#F66B17] hover:text-[#F66B17] bg-white'
                              }`}
                              onClick={() => {
                                if (isSelected) {
                                  setSelected(null);
                                  onSelectDay?.('');
                                } else {
                                  setSelected(day);
                                  onSelectDay?.(day.id);
                                  setScheduleId(day.scheduleId ?? '');
                                }
                              }}
                            >
                              <IconEye className="w-3 h-3" />
                              {isSelected ? tr('common.hide') : tr('common.view')}
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          <div className="flex items-center justify-between px-6 py-3.5 border-t border-slate-100 bg-slate-50/50">
            <button
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 20))}
              className="flex items-center gap-1 px-3.5 py-1.5 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 disabled:opacity-40 transition-all active:scale-[0.98]"
            >
              <IconChevronLeft className="w-3.5 h-3.5" /> {tr('common.previous')}
            </button>
            <span className="text-xs text-slate-500 font-medium">
              {tr('common.value_days_total', { value1: data.total })}
            </span>
            <button
              disabled={offset + 20 >= data.total}
              onClick={() => setOffset(offset + 20)}
              className="flex items-center gap-1 px-3.5 py-1.5 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 disabled:opacity-40 transition-all active:scale-[0.98]"
            >
              {tr('common.next')} <IconChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* ── DETAIL PANEL (shown only when a row is selected) ───── */}
        {activeDay && (
          <div className="rounded-2xl border border-[#F66B17]/30 bg-white shadow-xs overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-orange-50/40">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-orange-100 text-[#F66B17] flex items-center justify-center">
                  <IconEye className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#071A2B]">
                    {activeDay.workerName}
                    <span className="ml-2 text-slate-400 font-normal">·</span>
                    <span className="ml-2 text-slate-500 font-semibold">
                      {formatWorkDate(activeDay.workDate)}
                    </span>
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {activeDay.startsAt
                      ? new Date(activeDay.startsAt).toLocaleString(uiLocale())
                      : '—'}
                    {' → '}
                    {activeDay.endsAt ? new Date(activeDay.endsAt).toLocaleString(uiLocale()) : '—'}
                  </p>
                  {activeDay.breakStartsAt && activeDay.breakEndsAt && (
                    <p className="text-xs text-slate-500">
                      {tr(
                        'attendance_days_view.unpaid_break_value_value_only_time_overlapping_presence_is_deducted',
                        {
                          value1: shiftTime(activeDay.breakStartsAt, activeDay.timezone),
                          value2: shiftTime(activeDay.breakEndsAt, activeDay.timezone),
                        },
                      )}
                    </p>
                  )}
                </div>
              </div>
              <button
                onClick={() => {
                  setSelected(null);
                  onSelectDay?.('');
                }}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-500 hover:border-slate-300 transition-colors"
              >
                <IconX className="w-3.5 h-3.5" /> {tr('common.close')}
              </button>
            </div>

            <div className="p-6 space-y-5">
              <AttendanceResolutionNotice
                issues={activeDay.anomalies}
                siteId={siteId}
                canReview={data.canReview}
              />
              {detail.data && (
                <>
                  <GateAbsenceReviewCard
                    key={`${sessionScope}-${activeDay.id}`}
                    detail={detail.data}
                    apiUrl={apiUrl}
                    token={token}
                    siteId={siteId}
                    sessionScope={sessionScope}
                    unavailable={detail.isError || detail.isFetching}
                  />
                  <ZoneAttendanceReviewCard
                    key={`zone-${sessionScope}-${activeDay.id}`}
                    detail={detail.data}
                    apiUrl={apiUrl}
                    token={token}
                    siteId={siteId}
                    sessionScope={sessionScope}
                    unavailable={detail.isError || detail.isFetching}
                  />
                </>
              )}
              {/* Schedule Changed Warning */}
              {activeDay.anomalies.includes('SCHEDULE_CHANGED') && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <IconAlertTriangle className="w-4 h-4 text-amber-600" />
                    <h4 className="text-sm font-bold text-amber-800">
                      {tr('common.resolve_changed_schedule')}
                    </h4>
                  </div>
                  <p className="text-xs text-amber-800">
                    {tr('attendance_days_view.original_shift_used_for_attendance')}
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="rounded-lg border border-amber-200 bg-white p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-amber-600 mb-1">
                        {tr('common.original_shift')}
                      </p>
                      <p className="text-xs font-semibold text-slate-700">{activeDay.shiftName}</p>
                      <p className="text-[11px] text-slate-500">
                        {shiftTime(activeDay.startsAt, activeDay.timezone)} →{' '}
                        {shiftTime(activeDay.endsAt, activeDay.timezone)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        {tr('common.current_assigned_shift')}
                      </p>
                      {detail.data?.currentSchedule ? (
                        <>
                          <p className="text-xs font-semibold text-slate-700">
                            {detail.data.currentSchedule.shiftName}
                          </p>
                          {detail.data.currentSchedule.isActive === false && (
                            <p className="text-[11px] text-red-600 font-bold">
                              {tr('common.inactive_schedule')}
                            </p>
                          )}
                          <p className="text-[11px] text-slate-500">
                            {shiftTime(
                              detail.data.currentSchedule.startsAt,
                              detail.data.currentSchedule.timezone,
                            )}
                            {' → '}
                            {shiftTime(
                              detail.data.currentSchedule.endsAt,
                              detail.data.currentSchedule.timezone,
                            )}
                          </p>
                        </>
                      ) : detail.isPending ? (
                        <p className="text-[11px] text-slate-400">{tr('common.loading')}</p>
                      ) : (
                        <p className="text-[11px] text-slate-400">{tr('common.unavailable')}</p>
                      )}
                    </div>
                  </div>
                  {data.canReview && (
                    <a
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#F66B17] hover:underline"
                      href={`/workforce?siteId=${encodeURIComponent(siteId)}&tab=schedule`}
                    >
                      {tr('common.open_workforce_schedule')}{' '}
                      <IconChevronRight className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}

              {/* Work Intervals */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    {tr('common.work_intervals')}
                  </h4>
                  {detail.isSuccess && (
                    <span className="text-[11px] font-medium text-slate-400">
                      {detail.data?.sessions.length ?? 0}{' '}
                      {tr('attendance_days_view.intervals_unit')}
                    </span>
                  )}
                </div>
                {detail.isPending && (
                  <div className="flex items-center gap-2 text-xs text-slate-400 py-3">
                    <div className="h-3 w-3 animate-spin rounded-full border-2 border-[#F66B17] border-t-transparent" />
                    {tr('common.loading_intervals')}
                  </div>
                )}
                {detail.data?.sessions.some((s) => s.status === 'MISSING_IN') && (
                  <div className="flex items-start justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 p-3 shadow-2xs">
                    <div className="flex items-start gap-2">
                      <IconAlertTriangle className="w-3.5 h-3.5 text-amber-600 mt-0.5 shrink-0" />
                      <p className="text-xs text-amber-800">
                        {tr(
                          'attendance_days_view.missing_in_request_a_correction_with_the_actual_entry_time',
                        )}
                      </p>
                    </div>
                    {isWorker && (
                      <a
                        href="#attendance-correction-form"
                        className="text-xs font-bold text-amber-800 underline hover:text-amber-900 shrink-0"
                      >
                        {tr('common.request_correction')}
                      </a>
                    )}
                  </div>
                )}
                {detail.data?.sessions.some((s) => s.effectiveInAt && !s.effectiveOutAt) && (
                  <div className="flex items-start gap-2 rounded-xl border border-blue-200/80 bg-blue-50/70 p-3 shadow-2xs">
                    <IconClock className="w-3.5 h-3.5 text-blue-600 mt-0.5 shrink-0" />
                    <p className="text-xs text-blue-800">
                      {tr('attendance_days_view.open_session_checkout_not_recorded')}
                    </p>
                  </div>
                )}
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200/90 bg-white overflow-hidden shadow-2xs">
                  {detail.data?.sessions.map((s) => (
                    <div
                      key={s.id}
                      className={`px-4 py-3 transition-colors ${
                        s.status === 'IGNORED' ? 'bg-slate-50/60' : 'hover:bg-slate-50/40'
                      }`}
                    >
                      {s.status === 'IGNORED' ||
                      (s.status === 'NEEDS_REVIEW' && !s.effectiveInAt) ? (
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-0.5">
                            <p className="text-xs tabular-nums font-semibold text-slate-600">
                              {tr('common.duplicate_in_value', {
                                value1: s.rawInAt
                                  ? new Date(s.rawInAt).toLocaleString(uiLocale())
                                  : tr('common.recorded_entry'),
                              })}
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {s.status === 'IGNORED'
                                ? tr('attendance_days_view.ignored_no_work_hours_added')
                                : tr('common.needs_representative_review')}
                            </p>
                            {s.ignoreReason && (
                              <p className="text-[11px] text-slate-500 bg-slate-100/80 inline-block px-2 py-0.5 rounded-md mt-1 border border-slate-200/60">
                                {tr('common.reason_value', { value1: s.ignoreReason })}
                              </p>
                            )}
                          </div>
                          <StatusBadge status={s.status} />
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <p className="text-xs tabular-nums font-semibold text-slate-800 tracking-tight">
                              {s.effectiveInAt
                                ? new Date(s.effectiveInAt).toLocaleString(uiLocale())
                                : tr('common.missing_entry')}
                              <span className="text-slate-400 font-sans mx-1.5 font-normal">→</span>
                              {s.effectiveOutAt
                                ? new Date(s.effectiveOutAt).toLocaleString(uiLocale())
                                : tr('common.awaiting_checkout')}
                            </p>
                            {s.effectiveInAt && !s.effectiveOutAt && (
                              <p className="text-[11px] text-blue-600 font-medium">
                                {tr('attendance_days_view.open_session_checkout_not_recorded')}
                              </p>
                            )}
                            {!s.effectiveInAt && s.status !== 'IGNORED' && (
                              <p className="text-[11px] text-amber-600 font-medium">
                                {tr('attendance_days_view.incomplete_evidence_hours_not_counted')}
                              </p>
                            )}
                          </div>
                          <StatusBadge status={s.status} />
                        </div>
                      )}
                      {s.canIgnoreDuplicate && (
                        <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between">
                          <span className="text-[11px] text-slate-400">
                            {reviewNote.trim().length < 5
                              ? tr('attendance_days_view.duplicate_note_required')
                              : tr('attendance_days_view.ready_to_ignore')}
                          </span>
                          <button
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 shadow-2xs hover:border-[#F66B17] hover:text-[#F66B17] transition-all disabled:opacity-40 disabled:pointer-events-none active:scale-[0.98]"
                            disabled={ignoreDuplicate.isPending || reviewNote.trim().length < 5}
                            onClick={() => ignoreDuplicate.mutate(s)}
                          >
                            {tr('common.ignore_duplicate_in')}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                  {detail.isSuccess && !detail.data?.sessions.length && (
                    <div className="px-4 py-6 text-center text-xs text-slate-400">
                      {tr('attendance_days_view.no_work_intervals_recorded')}
                    </div>
                  )}
                </div>
              </div>

              {/* Review note & Confirm early departure */}
              {(() => {
                const canConfirmEarly =
                  data.canReview &&
                  activeDay.status === 'NEEDS_REVIEW' &&
                  activeDay.anomalies.includes('EARLY_CHECKOUT') &&
                  activeDay.anomalies.every((a) =>
                    ['EARLY_CHECKOUT', 'EXIT_DURATION_EXCEEDED', 'MAX_EXITS_EXCEEDED'].includes(a),
                  );
                const hasDuplicateToIgnore =
                  data.canReview &&
                  (detail.data?.sessions.some((s) => s.canIgnoreDuplicate) ?? false);
                const hasActionableReview = canConfirmEarly || hasDuplicateToIgnore;

                if (!data.canReview || !hasActionableReview) return null;

                const isNoteValid = reviewNote.trim().length > 0;

                return (
                  <div className="rounded-2xl border border-slate-200/90 bg-gradient-to-b from-slate-50/80 via-white to-slate-50/40 p-5 shadow-xs space-y-4">
                    {/* Header with context badge */}
                    <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-orange-100 text-[#F66B17] border border-orange-200/60">
                            {canConfirmEarly
                              ? tr('common.early_departure')
                              : tr('common.needs_review')}
                          </span>
                          {canConfirmEarly && (
                            <h4 className="text-xs font-bold text-[#071A2B]">
                              {tr('attendance_days_view.confirm_actual_hours_for_early_departure')}
                            </h4>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          {canConfirmEarly
                            ? tr('attendance_days_view.early_departure_review_help')
                            : tr('attendance_days_view.duplicate_review_help')}
                        </p>
                      </div>
                    </div>

                    {/* Integrated Review Note Field */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <label
                            htmlFor="review-note-input"
                            className="text-xs font-bold text-slate-700"
                          >
                            {tr('common.review_note')}
                          </label>
                          <span className="text-[10px] font-semibold text-rose-500 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200/60">
                            {tr('common.required')}
                          </span>
                        </div>
                        <span className="text-[11px] tabular-nums text-slate-400">
                          {reviewNote.length}/1000
                        </span>
                      </div>

                      <div className="relative">
                        <input
                          id="review-note-input"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200/90 bg-white text-xs text-[#071A2B] placeholder:text-slate-400 shadow-2xs focus:border-[#F66B17] focus:ring-2 focus:ring-orange-100 focus:outline-none transition-all"
                          maxLength={1000}
                          placeholder={tr(
                            'attendance_days_view.add_a_note_for_your_review_decision',
                          )}
                          value={reviewNote}
                          onChange={(e) => setReviewNote(e.target.value)}
                        />
                      </div>

                      {/* Live feedback hint */}
                      <div className="flex items-center justify-between pt-0.5 text-[11px]">
                        {!isNoteValid ? (
                          <span className="text-amber-600 flex items-center gap-1.5 font-medium">
                            <IconAlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                            {tr('attendance_days_view.confirmation_note_required')}
                          </span>
                        ) : (
                          <span className="text-emerald-600 flex items-center gap-1.5 font-semibold">
                            <IconCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            {tr('attendance_days_view.confirmation_note_ready')}
                          </span>
                        )}
                        {hasDuplicateToIgnore && reviewNote.trim().length < 5 && (
                          <span className="text-slate-400">
                            {tr('attendance_days_view.duplicate_note_minimum')}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Integrated Confirmation Action Bar */}
                    {canConfirmEarly && (
                      <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                        <div className="text-[11px] text-slate-500 hidden sm:block">
                          {isNoteValid
                            ? tr('attendance_days_view.actual_hours_ready')
                            : tr('attendance_days_view.confirmation_locked')}
                        </div>
                        <button
                          disabled={confirm.isPending || !isNoteValid}
                          onClick={() => confirm.mutate(activeDay)}
                          aria-label={tr(
                            'attendance_days_view.confirm_actual_hours_for_early_departure_5fc05a',
                          )}
                          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all shadow-2xs active:scale-[0.98] ${
                            isNoteValid && !confirm.isPending
                              ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-emerald-600/10 cursor-pointer'
                              : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-70'
                          }`}
                        >
                          <div
                            className={`w-4 h-4 rounded-full flex items-center justify-center transition-colors ${
                              isNoteValid && !confirm.isPending
                                ? 'bg-white/20 text-white'
                                : 'bg-slate-200 text-slate-400'
                            }`}
                          >
                            <IconCheck className="w-3 h-3" />
                          </div>
                          <span>
                            {tr(
                              'attendance_days_view.confirm_actual_hours_for_early_departure_5fc05a',
                            )}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        )}
      </div>

      {/* ── REQUEST OVERTIME / LEAVE ─────────────────────────── */}
      <div className={activeSubTab === 'timesheet' ? 'hidden' : 'space-y-6'}>
        {data.canRequest && submittedRequest && (
          <section
            className="rounded-2xl border border-emerald-200/70 bg-emerald-50/30 p-6 space-y-4"
            aria-label={tr('common.submitted_request')}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700 block">
                  {tr('common.request_submitted')}
                </span>
                <h3 className="text-sm font-extrabold text-[#071A2B] tracking-tight">
                  {tr('common.submitted_request')}
                </h3>
                <p className="text-xs text-slate-500">
                  {tr(
                    submittedRequest.kind === 'OVERTIME'
                      ? 'attendance_days_view.overtime_request_sent'
                      : 'attendance_days_view.leave_request_sent',
                  )}
                </p>
              </div>
              <button
                className="shrink-0 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 shadow-2xs hover:bg-slate-50 transition-all cursor-pointer"
                onClick={() => {
                  setSubmittedRequest(null);
                  resetRequestSchedule();
                }}
              >
                {tr('common.new_request')}
              </button>
            </div>
            <div aria-live="polite" className="space-y-2">
              {submittedStatus.isPending ? (
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <div className="h-3 w-3 animate-spin rounded-full border-2 border-[#F66B17] border-t-transparent" />
                  {tr('common.loading_request_status')}
                </div>
              ) : submittedStatus.isError || !submittedStatus.data ? (
                <div role="alert" className="text-xs text-red-600">
                  {tr('common.status_unavailable')}{' '}
                  <button
                    className="underline font-semibold"
                    onClick={() => void submittedStatus.refetch()}
                  >
                    {tr('common.retry_request_status')}
                  </button>
                </div>
              ) : (
                <>
                  <StatusBadge status={submittedStatus.data.status} />
                  <p className="text-xs tabular-nums text-slate-600">
                    {new Date(submittedStatus.data.startsAt).toLocaleString(uiLocale(), {
                      hour12: false,
                    })}{' '}
                    →{' '}
                    {new Date(submittedStatus.data.endsAt).toLocaleString(uiLocale(), {
                      hour12: false,
                    })}
                  </p>
                  {submittedStatus.data.kind === 'LEAVE' && submittedStatus.data.noticeType && (
                    <p className="text-xs text-slate-500">
                      {tr(
                        submittedStatus.data.noticeType === 'EMERGENCY'
                          ? 'attendance_leave.emergency'
                          : 'attendance_leave.planned',
                      )}
                    </p>
                  )}
                  <p className="text-xs text-slate-600">{submittedStatus.data.reason}</p>
                  {submittedStatus.data.reviewNote && (
                    <p className="text-xs text-emerald-700 font-semibold">
                      {tr('common.review_value', { value1: submittedStatus.data.reviewNote })}
                    </p>
                  )}
                  {['PENDING', 'PENDING_MANAGER'].includes(submittedStatus.data.status) && (
                    <p className="text-xs text-amber-700 bg-amber-50/80 border border-amber-200/60 rounded-xl px-3 py-2">
                      {tr(
                        'attendance_days_view.waiting_for_your_contractor_representative_to_review_this_request',
                      )}
                    </p>
                  )}
                </>
              )}
            </div>
          </section>
        )}
        {data.canRequest && !submittedRequest ? (
          <AttendanceRequestSection title={tr('attendance_days_view.request_overtime_or_leave')}>
            {(schedules.isPending || requestShifts.isPending) && (
              <p role="status" className="p-6 text-xs text-slate-500 font-medium">
                {tr('common.loading_assigned_shifts')}
              </p>
            )}
            {(schedules.isError || requestShifts.isError) && (
              <div
                role="alert"
                className="p-6 text-xs text-red-600 font-semibold flex items-center justify-between"
              >
                <span>{tr('common.assigned_shifts_unavailable')}</span>
                <button
                  onClick={() => {
                    void schedules.refetch();
                    void requestShifts.refetch();
                  }}
                  className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-bold text-red-700 hover:bg-red-50 cursor-pointer"
                >
                  {tr('common.retry_assigned_shifts')}
                </button>
              </div>
            )}
            {schedules.isSuccess && requestShifts.isSuccess && !availableSchedules.length && (
              <p role="status" className="p-6 text-xs text-slate-500">
                {tr(
                  kind === 'OVERTIME'
                    ? 'attendance_leave.no_overtime_shifts'
                    : noticeType === 'PLANNED'
                      ? 'attendance_leave.no_planned_shifts'
                      : 'attendance_leave.no_emergency_shifts',
                )}
              </p>
            )}
            {schedules.isSuccess &&
              requestShifts.isSuccess &&
              (() => {
                const requestKindOptions: SmartSelectOption[] = [
                  {
                    value: 'OVERTIME',
                    label: tr('common.overtime'),
                    icon: (
                      <span className="w-6 h-6 rounded-lg bg-orange-50 text-[#F66B17] flex items-center justify-center shrink-0 border border-orange-200/60 shadow-2xs">
                        <IconClock className="w-3.5 h-3.5" />
                      </span>
                    ),
                    badge: '+OT',
                    description: tr('attendance_days_view.overtime_desc'),
                  },
                  {
                    value: 'LEAVE',
                    label: tr('attendance_days_view.leave_whole_or_partial_shift'),
                    icon: (
                      <span className="w-6 h-6 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 border border-blue-200/60 shadow-2xs">
                        <IconCalendar className="w-3.5 h-3.5" />
                      </span>
                    ),
                    badge: 'LEAVE',
                    description: tr('attendance_days_view.leave_desc'),
                  },
                ];

                const scheduleOptions: SmartSelectOption[] = availableSchedules.map(
                  ({ schedule, shift, startsAt, endsAt }) => ({
                    value: schedule.id,
                    label: `${schedule.workDate} · ${shift.name}`,
                    description: `${startsAt.slice(11)}–${endsAt.slice(11)}`,
                    icon: (
                      <span className="w-6 h-6 rounded-lg bg-orange-50 text-[#F66B17] flex items-center justify-center shrink-0 border border-orange-200/60 shadow-2xs">
                        <IconCalendar className="w-3.5 h-3.5" />
                      </span>
                    ),
                  }),
                );

                return (
                  <form
                    className="p-6 sm:p-7 space-y-6"
                    onSubmit={(e) => {
                      e.preventDefault();
                      request.mutate();
                    }}
                  >
                    {kind === 'LEAVE' && (
                      <div
                        className="rounded-xl border border-amber-200/70 bg-amber-50/60 px-4 py-3 space-y-1.5"
                        aria-live="polite"
                      >
                        <p className="text-xs text-amber-800">
                          {tr(
                            noticeType === 'PLANNED'
                              ? 'attendance_leave.planned_hint'
                              : 'attendance_leave.emergency_hint',
                          )}
                        </p>
                        {(eligibility.availability.isPending ||
                          eligibility.availability.isFetching) && (
                          <p role="status" className="text-xs text-amber-700">
                            {tr('attendance_leave.checking_availability')}
                          </p>
                        )}
                        {!eligibility.availability.isPending &&
                          !eligibility.availability.isFetching &&
                          !eligibility.ready && (
                            <p role="alert" className="text-xs text-red-700">
                              {tr('attendance_leave.availability_unavailable')}{' '}
                              <button
                                type="button"
                                className="underline font-semibold"
                                onClick={() => void eligibility.availability.refetch()}
                              >
                                {tr('attendance_leave.retry_availability')}
                              </button>
                            </p>
                          )}
                        {eligibility.locked && eligibility.availableAt && (
                          <p role="status" className="text-xs font-semibold text-amber-900">
                            {tr('attendance_leave.available_at', {
                              time: new Date(eligibility.availableAt).toLocaleString(uiLocale(), {
                                timeZone: selectedRequestSchedule?.shift.timezone,
                                timeZoneName: 'short',
                              }),
                            })}
                          </p>
                        )}
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="request-kind"
                          className="block text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500"
                        >
                          {tr('common.request_type')}
                        </label>
                        <SmartSelect
                          id="request-kind-select"
                          disabled={request.isPending}
                          options={requestKindOptions}
                          value={kind}
                          onChange={(val) => {
                            const next = val as 'OVERTIME' | 'LEAVE';
                            setKind(next);
                            resetRequestSchedule();
                          }}
                          className="w-full"
                        />
                        <select
                          id="request-kind"
                          disabled={request.isPending}
                          aria-label={tr('common.request_type')}
                          className="sr-only"
                          tabIndex={-1}
                          value={kind}
                          onChange={(e) => {
                            const next = e.target.value as 'OVERTIME' | 'LEAVE';
                            setKind(next);
                            resetRequestSchedule();
                          }}
                        >
                          <option value="OVERTIME">{tr('common.overtime')}</option>
                          <option value="LEAVE">
                            {tr('attendance_days_view.leave_whole_or_partial_shift')}
                          </option>
                        </select>
                      </div>

                      {kind === 'LEAVE' && (
                        <label className="space-y-1.5">
                          <span className="block text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">
                            {tr('attendance_leave.notice_type')}
                          </span>
                          <SmartNativeSelect
                            value={noticeType}
                            disabled={request.isPending}
                            onChange={(event) => {
                              setNoticeType(event.target.value as LeaveNoticeType);
                              resetRequestSchedule();
                            }}
                            className="w-full"
                          >
                            <option value="PLANNED">{tr('attendance_leave.planned')}</option>
                            <option value="EMERGENCY">{tr('attendance_leave.emergency')}</option>
                          </SmartNativeSelect>
                        </label>
                      )}

                      <div
                        className={kind === 'LEAVE' ? 'space-y-1.5 sm:col-span-2' : 'space-y-1.5'}
                      >
                        <label
                          htmlFor="assigned-shift"
                          className="block text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500"
                        >
                          {tr('common.assigned_shift')}
                        </label>
                        <SmartSelect
                          id="assigned-shift-select"
                          disabled={request.isPending}
                          placeholder={tr('common.select_shift')}
                          options={scheduleOptions}
                          value={selectedRequestSchedule ? scheduleId : ''}
                          onChange={(val) => suggestTimes(val, kind, eligibility.getNow())}
                          className="w-full"
                        />
                        <select
                          id="assigned-shift"
                          disabled={request.isPending}
                          required
                          aria-label={tr('common.assigned_shift')}
                          className="sr-only"
                          tabIndex={-1}
                          value={selectedRequestSchedule ? scheduleId : ''}
                          onChange={(e) => suggestTimes(e.target.value, kind, eligibility.getNow())}
                        >
                          <option value="">{tr('common.select_shift')}</option>
                          {availableSchedules.map(({ schedule, shift, startsAt, endsAt }) => (
                            <option key={schedule.id} value={schedule.id}>
                              {schedule.workDate} · {shift.name} · {startsAt.slice(11)}–
                              {endsAt.slice(11)}
                            </option>
                          ))}
                        </select>
                      </div>

                      {(availableSchedules.length > 0 || scheduleId) && (
                        <>
                          <div className="space-y-1.5">
                            <label
                              htmlFor="request-start"
                              className="block text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500"
                            >
                              {tr('attendance_days_view.start_date_time')}
                            </label>
                            <div className="flex items-center gap-2.5">
                              <div className="relative flex-1">
                                <SmartDatePicker
                                  value={startsAt.slice(0, 10)}
                                  onChange={(val) =>
                                    setStartsAt(`${val}T${startsAt.split('T')[1] ?? ''}`)
                                  }
                                  disablePast={false}
                                  compact
                                  placeholder={tr('common.start_date')}
                                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-[#071A2B] shadow-2xs hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/15 transition-all"
                                />
                                <input
                                  id="request-start-date"
                                  aria-label={tr('common.start_date')}
                                  type="date"
                                  className="sr-only"
                                  tabIndex={-1}
                                  value={startsAt.slice(0, 10)}
                                  onChange={(e) =>
                                    setStartsAt(`${e.target.value}T${startsAt.split('T')[1] ?? ''}`)
                                  }
                                />
                              </div>
                              <div className="relative flex-1 group">
                                <IconClock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 group-focus-within:text-[#F66B17] transition-colors pointer-events-none" />
                                <input
                                  id="request-start"
                                  aria-label={tr('common.start_time')}
                                  type="time"
                                  required
                                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-[#071A2B] shadow-2xs hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/15 focus:outline-none transition-all"
                                  value={startsAt.split('T')[1] ?? ''}
                                  onChange={(e) =>
                                    setStartsAt(`${startsAt.slice(0, 10)}T${e.target.value}`)
                                  }
                                />
                              </div>
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <label
                              htmlFor="request-end"
                              className="block text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500"
                            >
                              {tr('attendance_days_view.end_date_time')}
                            </label>
                            <div className="flex items-center gap-2.5">
                              <div className="relative flex-1">
                                <SmartDatePicker
                                  value={endsAt.slice(0, 10)}
                                  onChange={(val) =>
                                    setEndsAt(`${val}T${endsAt.split('T')[1] ?? ''}`)
                                  }
                                  disablePast={false}
                                  compact
                                  placeholder={tr('common.end_date')}
                                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-[#071A2B] shadow-2xs hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/15 transition-all"
                                />
                                <input
                                  id="request-end-date"
                                  aria-label={tr('common.end_date')}
                                  type="date"
                                  className="sr-only"
                                  tabIndex={-1}
                                  value={endsAt.slice(0, 10)}
                                  onChange={(e) =>
                                    setEndsAt(`${e.target.value}T${endsAt.split('T')[1] ?? ''}`)
                                  }
                                />
                              </div>
                              <div className="relative flex-1 group">
                                <IconClock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 group-focus-within:text-[#F66B17] transition-colors pointer-events-none" />
                                <input
                                  id="request-end"
                                  aria-label={tr('common.end_time')}
                                  type="time"
                                  required
                                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-[#071A2B] shadow-2xs hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/15 focus:outline-none transition-all"
                                  value={endsAt.split('T')[1] ?? ''}
                                  onChange={(e) =>
                                    setEndsAt(`${endsAt.slice(0, 10)}T${e.target.value}`)
                                  }
                                />
                              </div>
                            </div>
                          </div>

                          <div className="space-y-1.5 sm:col-span-2">
                            <label
                              htmlFor="request-reason"
                              className="block text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500"
                            >
                              {tr('common.reason')}
                            </label>
                            <input
                              id="request-reason"
                              required
                              minLength={5}
                              maxLength={1000}
                              className="w-full px-4 py-2.5 rounded-xl border border-slate-200/90 text-xs font-semibold text-[#071A2B] shadow-2xs hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/15 focus:outline-none transition-all duration-200"
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-3 pt-2">
                      <button
                        type="submit"
                        aria-label={tr('common.submit_request')}
                        className="group flex items-center gap-2.5 px-6 py-2.5 rounded-xl bg-[#071A2B] text-white text-xs font-bold disabled:opacity-40 hover:bg-[#04121D] transition-all shadow-sm hover:shadow active:scale-[0.98] cursor-pointer"
                        disabled={
                          request.isPending ||
                          !selectedRequestSchedule ||
                          (kind === 'LEAVE' && (!eligibility.ready || eligibility.locked))
                        }
                      >
                        <span>{tr('common.submit_request')}</span>
                        <div className="w-5 h-5 rounded-lg bg-white/10 group-hover:bg-[#F66B17] flex items-center justify-center transition-colors">
                          <IconChevronRight className="w-3 h-3 text-white group-hover:translate-x-0.5 transition-transform" />
                        </div>
                      </button>
                    </div>
                    {request.error && (
                      <p role="alert" className="text-xs text-red-600 font-semibold">
                        {userErrorMessage(request.error)}
                      </p>
                    )}
                  </form>
                );
              })()}
          </AttendanceRequestSection>
        ) : null}

        {/* ── TIME REQUESTS QUEUE ─────────────────────────────── */}
        <AttendanceRequestSection title={tr('common.time_requests')} initiallyOpen>
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-slate-100 bg-gradient-to-r from-slate-50/50 to-white">
            <div className="flex items-center gap-2.5">
              <label htmlFor="queue-kind" className="sr-only">
                {tr('common.queue_type')}
              </label>
              <div className="relative group">
                <SmartNativeSelect
                  id="queue-kind"
                  aria-label={tr('common.queue_type')}
                  className="pl-3.5 pr-8 py-1.5 rounded-xl border border-slate-200/90 bg-slate-50/70 hover:bg-white text-xs font-bold text-[#071A2B] shadow-2xs hover:border-slate-300 hover:shadow-xs focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/15 focus:outline-none transition-all duration-150 cursor-pointer appearance-none"
                  value={requestKind}
                  onChange={(e) => {
                    setRequestKind(e.target.value as 'OVERTIME' | 'LEAVE');
                    setRequestOffset(0);
                  }}
                >
                  <option value="OVERTIME">{tr('common.overtime')}</option>
                  <option value="LEAVE">{tr('common.leave')}</option>
                </SmartNativeSelect>
              </div>

              <label htmlFor="queue-status" className="sr-only">
                {tr('common.request_status')}
              </label>
              <div className="relative group">
                <SmartNativeSelect
                  id="queue-status"
                  aria-label={tr('common.request_status')}
                  className="pl-3.5 pr-8 py-1.5 rounded-xl border border-slate-200/90 bg-slate-50/70 hover:bg-white text-xs font-bold text-[#071A2B] shadow-2xs hover:border-slate-300 hover:shadow-xs focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/15 focus:outline-none transition-all duration-150 cursor-pointer appearance-none"
                  value={requestStatus}
                  onChange={(e) => {
                    setRequestStatus(e.target.value as typeof requestStatus);
                    setRequestOffset(0);
                  }}
                >
                  <option value="">{tr('common.all_statuses')}</option>
                  <option value="PENDING">{tr('common.pending')}</option>
                  <option value="APPROVED">{tr('common.approved')}</option>
                  <option value="REJECTED">{tr('common.rejected')}</option>
                </SmartNativeSelect>
              </div>
            </div>
          </div>

          <div className="divide-y divide-slate-50">
            {timeRequests.isPending && (
              <div className="flex items-center gap-2 p-5 text-xs text-slate-400">
                <div className="h-3 w-3 animate-spin rounded-full border-2 border-[#F66B17] border-t-transparent" />
                {tr('common.loading_time_requests')}
              </div>
            )}
            {timeRequests.error && (
              <div
                role="alert"
                className="flex items-center justify-between p-5 text-xs text-red-600"
              >
                <span>{userErrorMessage(timeRequests.error)}</span>
                <button
                  aria-label={tr('common.retry_time_requests')}
                  onClick={() => void timeRequests.refetch()}
                  className="font-bold underline"
                >
                  {tr('common.retry_time_requests')}
                </button>
              </div>
            )}
            {timeRequests.data?.items.length === 0 && (
              <div className="px-6 py-8 text-center text-xs text-slate-400">
                {tr('common.no_time_requests')}
              </div>
            )}
            {!timeRequests.isError &&
              timeRequests.data?.items.map((r) => (
                <div key={`${localizedLabel(r.kind)}:${r.id}`} className="px-6 py-4">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs font-bold text-[#071A2B]">{r.workerName}</span>
                        <StatusBadge status={r.status} />
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          {localizedLabel(r.kind)}
                        </span>
                      </div>
                      {
                        <div className="mt-3 grid gap-3 md:grid-cols-2">
                          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                            <p className="text-xs font-semibold text-slate-500">
                              {tr('attendance_ot.assigned_shift')}
                            </p>
                            {r.assignedShift ? (
                              <>
                                <p className="mt-1 text-sm font-bold text-[#071A2B]">
                                  {r.assignedShift.name}
                                </p>
                                <p className="mt-1 text-sm font-semibold text-slate-700">
                                  {new Date(r.assignedShift.startsAt).toLocaleString(uiLocale(), {
                                    timeZone: r.assignedShift.timezone,
                                  })}{' '}
                                  →{' '}
                                  {new Date(r.assignedShift.endsAt).toLocaleString(uiLocale(), {
                                    timeZone: r.assignedShift.timezone,
                                  })}
                                </p>
                              </>
                            ) : (
                              <p className="mt-1 text-sm text-slate-500">
                                {tr('attendance_ot.shift_unavailable')}
                              </p>
                            )}
                          </div>
                          <div className="rounded-xl border border-orange-200 bg-orange-50 p-3">
                            <p className="text-xs font-semibold text-orange-700">
                              {tr(
                                r.kind === 'OVERTIME'
                                  ? 'attendance_ot.requested_period'
                                  : 'attendance_request.leave_period',
                              )}
                            </p>
                            <p className="mt-1 text-sm font-bold text-orange-900">
                              {new Date(r.startsAt).toLocaleString(uiLocale(), {
                                timeZone: r.assignedShift?.timezone,
                              })}{' '}
                              →{' '}
                              {new Date(r.endsAt).toLocaleString(uiLocale(), {
                                timeZone: r.assignedShift?.timezone,
                              })}
                            </p>
                          </div>
                        </div>
                      }
                      {r.kind === 'LEAVE' && (
                        <p className="text-xs text-slate-600 mt-1">
                          {tr(
                            r.noticeType === 'EMERGENCY'
                              ? 'attendance_leave.emergency'
                              : r.noticeType === 'PLANNED'
                                ? 'attendance_leave.planned'
                                : 'attendance_leave.unclassified',
                          )}
                          {r.shortNotice === true && <> · {tr('attendance_leave.short_notice')}</>}
                          {r.submittedOnBehalf === true && (
                            <> · {tr('attendance_leave.on_behalf')}</>
                          )}
                        </p>
                      )}
                      {r.createdAt && (
                        <p className="text-xs text-slate-500">
                          {tr('attendance_leave.submitted_at', {
                            time: new Date(r.createdAt).toLocaleString(uiLocale()),
                          })}
                        </p>
                      )}
                      {
                        <div className="mt-3 rounded-xl border border-slate-200 p-3">
                          <p className="text-xs font-semibold text-slate-500">
                            {tr('attendance_ot.worker_message')}
                          </p>
                          <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-[#071A2B]">
                            {r.reason}
                          </p>
                        </div>
                      }
                      {r.reviewNote && (
                        <p className="text-[11px] text-emerald-700 mt-0.5">
                          {tr('common.review_value', { value1: r.reviewNote })}
                        </p>
                      )}
                    </div>
                    {data.canReview && ['PENDING', 'PENDING_MANAGER'].includes(r.status) && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          disabled={review.isPending}
                          onClick={() => review.mutate({ r, approve: true })}
                          title={tr('common.approve_this_request')}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold disabled:opacity-50 hover:bg-emerald-700 transition-colors"
                        >
                          <IconCheck className="w-3 h-3" /> {tr('common.approve')}
                        </button>
                        <button
                          disabled={review.isPending}
                          onClick={() => {
                            setRejectingRequest(`${r.kind}:${r.id}`);
                            setRejectionReason('');
                          }}
                          title={tr('attendance_days_view.enter_a_reason_to_reject_this_request')}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 text-red-600 text-xs font-bold disabled:opacity-50 hover:bg-red-50 transition-colors"
                        >
                          <IconX className="w-3 h-3" /> {tr('common.reject')}
                        </button>
                      </div>
                    )}
                  </div>
                  {data.canReview &&
                    ['PENDING', 'PENDING_MANAGER'].includes(r.status) &&
                    rejectingRequest === `${r.kind}:${r.id}` && (
                      <form
                        className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 space-y-3"
                        aria-label={tr('common.reject_request')}
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (rejectionReason.trim())
                            review.mutate({ r, approve: false, reason: rejectionReason });
                        }}
                      >
                        <label
                          htmlFor={`rejection-${r.id}`}
                          className="block text-sm font-semibold text-red-800"
                        >
                          {tr('common.reason_for_rejection')}
                        </label>
                        <textarea
                          id={`rejection-${r.id}`}
                          required
                          maxLength={1000}
                          value={rejectionReason}
                          onChange={(event) => setRejectionReason(event.target.value)}
                          className="w-full rounded-lg border border-red-200 bg-white p-3 text-sm"
                        />
                        <div className="flex gap-2">
                          <button
                            type="submit"
                            disabled={review.isPending || !rejectionReason.trim()}
                            className="rounded-lg bg-red-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                          >
                            {tr('common.confirm_rejection')}
                          </button>
                          <button
                            type="button"
                            disabled={review.isPending}
                            onClick={() => {
                              setRejectingRequest('');
                              setRejectionReason('');
                            }}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                          >
                            {tr('common.cancel_rejection')}
                          </button>
                        </div>
                      </form>
                    )}
                </div>
              ))}
          </div>

          {(timeRequests.data?.total ?? 0) > 0 && (
            <div className="flex items-center justify-between px-6 py-3 border-t border-slate-100 bg-slate-50/40">
              <button
                aria-label={tr('common.previous_requests')}
                disabled={timeRequests.isFetching || requestOffset === 0}
                onClick={() => setRequestOffset(Math.max(0, requestOffset - 20))}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 disabled:opacity-40 hover:bg-white transition-colors"
              >
                <IconChevronLeft className="w-3.5 h-3.5" /> {tr('common.previous')}
              </button>
              <span className="text-xs text-slate-500">
                {tr('common.value_requests', { value1: timeRequests.data?.total ?? 0 })}
              </span>
              <button
                aria-label={tr('common.next_requests')}
                disabled={
                  timeRequests.isFetching ||
                  !timeRequests.data ||
                  requestOffset + 20 >= timeRequests.data.total
                }
                onClick={() => setRequestOffset(requestOffset + 20)}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 disabled:opacity-40 hover:bg-white transition-colors"
              >
                {tr('common.next')} <IconChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </AttendanceRequestSection>
      </div>

      {/* ── CONFIRMED TIMESHEET ──────────────────────────────── */}
      <div className={activeSubTab === 'requests' ? 'hidden' : 'space-y-5'}>
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100">
            <h3 className="text-sm font-bold text-[#071A2B]">
              {tr('attendance_days_view.confirmed_timesheet_selected_date_range')}
            </h3>
          </div>
          <div className="divide-y divide-slate-50">
            {timesheets.isPending && (
              <div className="p-5 text-xs text-slate-400">{tr('common.loading_timesheet')}</div>
            )}
            {timesheets.isError && (
              <div role="alert" className="p-5 text-sm text-red-700">
                {tr('common.timesheet_unavailable')}{' '}
                <button onClick={() => void timesheets.refetch()}>
                  {tr('common.retry_timesheet')}
                </button>
              </div>
            )}
            {timesheets.isSuccess && timesheets.data.items.length === 0 && (
              <div className="p-5 text-xs text-slate-400">
                {tr('attendance_days_view.no_confirmed_hours_in_this_range')}
              </div>
            )}
            {timesheets.data?.items?.map((row) => (
              <div key={row.workerId} className="flex items-center justify-between px-6 py-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center text-[10px] font-bold">
                    {row.workerName.slice(0, 2).toUpperCase()}
                  </div>
                  <span className="text-xs font-bold text-[#071A2B]">{row.workerName}</span>
                  <span className="text-[11px] text-slate-400">
                    {tr('common.value_confirmed_days', { value1: row.confirmedDays })}
                  </span>
                </div>
                <div className="flex items-center gap-4 text-xs tabular-nums">
                  <div className="text-center">
                    <p className="text-[10px] text-slate-400 uppercase tracking-wider">
                      {tr('common.regular')}
                    </p>
                    <p className="font-semibold text-slate-700">{hours(row.regularMinutes)}</p>
                  </div>
                  <div className="text-center">
                    <p className="text-[10px] text-slate-400 uppercase tracking-wider">
                      {tr('common.overtime')}
                    </p>
                    <p className="font-semibold text-slate-700">{hours(row.overtimeMinutes)}</p>
                  </div>
                  <div className="text-center">
                    <p className="text-[10px] text-slate-400 uppercase tracking-wider">
                      {tr('common.total')}
                    </p>
                    <p className="font-bold text-[#071A2B]">{hours(row.totalMinutes)}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Error messages */}
      {[
        review.error,
        confirm.error,
        ignoreDuplicate.error,
        schedules.error,
        workers.error,
        detail.error,
        timesheets.error,
      ]
        .filter(Boolean)
        .map((error, i) => (
          <p role="alert" key={i} className="text-xs text-red-600 font-semibold px-1">
            {localizedError(error!.message ?? undefined)}
          </p>
        ))}
    </section>
  );
}
import { AttendanceResolutionNotice } from './AttendanceResolutionNotice';
