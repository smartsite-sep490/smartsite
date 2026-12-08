import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { notifyWorkflowFailure, notifyWorkflowSuccess } from '../ui/form-feedback';
import type {
  ShiftResponse,
  SubmitTeamAttendanceCommand,
  TeamAttendanceMemberResponse,
  WorkerScheduleResponse,
} from '@smartsite/api-client';
import { useManagementClient } from '../../features/auth/auth-session';
import { translate as tr } from '../../i18n';
import { userErrorMessage } from '../../i18n/messages';
import { Button, Dialog } from '../ui';
import { IconCheck, IconClock, IconSearch, IconUsers, IconX } from '../icons';
import { formatWorkDate, formatShiftRange } from '../workforce/utils/workforce-format';
import { teamText } from './team-attendance-copy';

type Entry = SubmitTeamAttendanceCommand['entries'][number];

export function TeamAttendanceDialog({
  apiUrl,
  token,
  sessionScope,
  siteId,
  schedule,
  shift,
  onClose,
}: {
  apiUrl: string;
  token: string;
  sessionScope: string;
  siteId: string;
  schedule: WorkerScheduleResponse;
  shift?: ShiftResponse;
  onClose: () => void;
}) {
  useTranslation();
  const client = useManagementClient(apiUrl),
    cache = useQueryClient(),
    reasonId = useId(),
    searchId = useId(),
    formId = useId();
  const key = ['team-zone-attendance', apiUrl, sessionScope, siteId, schedule.id];
  const attendance = useQuery({
    queryKey: key,
    queryFn: () => client.scheduleTeamAttendance(token, siteId, schedule.id),
    refetchInterval: 15000,
    retry: false,
  });
  const [drafts, setDrafts] = useState<Record<string, Entry>>({});
  const [context, setContext] = useState<{ teamId: string; zoneId: string } | null>(null);
  const [reason, setReason] = useState(''),
    [search, setSearch] = useState('');
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const data = attendance.data;
  const entries = Object.values(drafts);
  const correcting = entries.some((entry) => entry.expectedVersion > 0);
  const changed =
    !!context &&
    (context.teamId !== data?.teamId ||
      context.zoneId !== data?.zoneId ||
      entries.some((entry) => {
        const member = data?.members.find((m) => m.scheduleId === entry.scheduleId);
        return (
          !member ||
          member.locked ||
          member.membershipId !== entry.expectedMembershipId ||
          member.version !== entry.expectedVersion
        );
      }));
  const save = useMutation({
    mutationFn: (input: SubmitTeamAttendanceCommand) =>
      client.submitTeamAttendance(token, siteId, schedule.id, input),
    onSuccess: async () => {
      notifyWorkflowSuccess(teamText('teamWeb.saved'));
      setDrafts({});
      setReason('');
      setContext(null);
      request.current = null;
      await Promise.all([
        cache.invalidateQueries({ queryKey: key }),
        ...[
          'attendance',
          'attendance-summary',
          'attendance-workers',
          'attendance-worker-report',
          'attendance-days',
          'attendance-day-detail',
          'attendance-timesheets',
        ].map((name) =>
          cache.invalidateQueries({ queryKey: [name, apiUrl, sessionScope, siteId] }),
        ),
        cache.invalidateQueries({
          queryKey: ['schedule-attendance', apiUrl, sessionScope, siteId],
        }),
      ]);
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });
  const ready =
    !!data?.canManage &&
    !!data.canSubmit &&
    !!data.teamId &&
    !!data.zoneId &&
    !attendance.isError &&
    !attendance.isFetching;
  const valid =
    ready &&
    entries.length > 0 &&
    entries.length <= 500 &&
    !changed &&
    (!correcting || reason.trim().length >= 5);
  function select(member: TeamAttendanceMemberResponse, status: Entry['status']) {
    if (
      !ready ||
      member.locked ||
      !member.membershipId ||
      !data?.teamId ||
      !data.zoneId ||
      save.isPending ||
      changed
    )
      return;
    save.reset();
    setContext((previous) => previous ?? { teamId: data.teamId!, zoneId: data.zoneId! });
    setDrafts((previous) => {
      const next = { ...previous };
      if (status === member.status) {
        delete next[member.scheduleId];
        return next;
      }
      next[member.scheduleId] = {
        scheduleId: member.scheduleId,
        expectedMembershipId:
          previous[member.scheduleId]?.expectedMembershipId ?? member.membershipId!,
        expectedVersion: previous[member.scheduleId]?.expectedVersion ?? member.version,
        status,
      };
      return next;
    });
  }
  function submit() {
    if (!valid || !context || save.isPending) return;
    const input = { ...context, entries, ...(correcting ? { reason: reason.trim() } : {}) };
    const fingerprint = JSON.stringify(input);
    if (request.current?.fingerprint !== fingerprint)
      request.current = { fingerprint, id: crypto.randomUUID() };
    save.mutate({ ...input, requestId: request.current.id });
  }
  const visible =
    data?.members.filter((m) =>
      m.displayName.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
    ) ?? [];
  return (
    <Dialog
      open
      title={teamText('teamWeb.attendance')}
      icon={<IconUsers className="h-4 w-4" />}
      maxWidth="xl"
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm">
        <p className="text-base font-bold text-slate-900">
          {formatWorkDate(schedule.workDate)} · {shift?.name ?? tr('common.shift')}
        </p>
        {shift && (
          <p className="flex items-center gap-2 text-sm tabular-nums text-slate-600">
            <IconClock className="h-4 w-4" />
            {formatShiftRange(shift.startsAt, shift.endsAt, shift.timezone)}
          </p>
        )}
      </div>
      {attendance.isPending ? (
        <p role="status">{tr('common.loading')}</p>
      ) : attendance.isError ? (
        <p role="alert" className="text-sm text-rose-700">
          {userErrorMessage(attendance.error)}
        </p>
      ) : (
        data && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-200 px-1 pb-5 text-sm">
              <div>
                <p className="text-xs text-slate-500">{teamText('teamWeb.assignment')}</p>
                <p className="text-base font-bold text-slate-900">
                  {data.teamName ?? '…'} / {data.zoneName ?? '…'}
                </p>
              </div>
              <span className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700">
                {teamText(`teamWeb.status.${data.own.status}`)}
              </span>
              <p className="w-full text-xs text-slate-600">
                {teamText(`teamWeb.gate.${data.own.gateCheck}`)}
              </p>
            </div>
            {data.canManage && !data.zoneId && (
              <p role="status" className="text-sm text-amber-800">
                {teamText('teamWeb.noZone')}
              </p>
            )}
            {data.canManage && data.zoneId && !data.canSubmit && (
              <div
                role="status"
                className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold leading-relaxed text-amber-900"
              >
                {teamText(
                  schedule.isActive && data.members.some((member) => !member.locked)
                    ? 'teamWeb.beforeStart'
                    : data.members.length > 0 && data.members.every((member) => member.locked)
                      ? 'teamWeb.recordsLocked'
                      : 'teamWeb.attendanceUnavailable',
                )}
              </div>
            )}
            {data.canManage && (
              <form
                id={formId}
                className="space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                <div className="space-y-1.5">
                  <h4 className="text-base font-bold text-slate-900">
                    {teamText('teamWeb.roster')}
                  </h4>
                  <p className="text-xs leading-relaxed text-slate-600">
                    {teamText('teamWeb.selectHint')}
                  </p>
                </div>
                <label htmlFor={searchId} className="sr-only">
                  {teamText('teamWeb.search')}
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-400">
                    <IconSearch className="h-4 w-4" />
                  </span>
                  <input
                    id={searchId}
                    type="search"
                    placeholder={teamText('teamWeb.search')}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="min-h-11 w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-10 pr-3 text-sm placeholder:text-slate-500 focus-visible:bg-white focus-visible:outline-2 focus-visible:outline-orange-600"
                  />
                </div>
                <div className="max-h-[min(40dvh,24rem)] space-y-2 overflow-y-auto overscroll-contain p-1 -mx-1">
                  {!data.members.length ? (
                    <p>{teamText('teamWeb.emptyRoster')}</p>
                  ) : !visible.length ? (
                    <p>{teamText('teamWeb.noMatches')}</p>
                  ) : (
                    visible.map((member) => (
                      <fieldset
                        key={member.scheduleId}
                        disabled={
                          !ready ||
                          member.locked ||
                          !member.membershipId ||
                          changed ||
                          save.isPending
                        }
                        className={`relative min-w-0 rounded-xl border p-4 disabled:opacity-60 ${drafts[member.scheduleId] ? 'border-orange-200 bg-orange-50/40' : 'border-slate-200 bg-white'}`}
                      >
                        <legend className="sr-only">{member.displayName}</legend>
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex min-w-0 items-center gap-3">
                            <span
                              aria-hidden="true"
                              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-600"
                            >
                              {member.displayName
                                .trim()
                                .split(/\s+/)
                                .slice(-2)
                                .map((part) => part[0])
                                .join('')}
                            </span>
                            <span className="min-w-0 break-words text-sm font-semibold text-slate-900">
                              {member.displayName}
                            </span>
                          </div>
                          <div className="grid shrink-0 grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                            {(['PRESENT', 'ABSENT'] as const).map((status) => (
                              <Button
                                key={status}
                                size="sm"
                                className="min-h-10 min-w-20 !rounded-lg !text-xs"
                                leftIcon={
                                  status === 'PRESENT' ? (
                                    <IconCheck className="h-3.5 w-3.5" />
                                  ) : (
                                    <IconX className="h-3.5 w-3.5" />
                                  )
                                }
                                variant={
                                  (drafts[member.scheduleId]?.status ?? member.status) === status
                                    ? 'primary'
                                    : 'ghost'
                                }
                                aria-pressed={
                                  (drafts[member.scheduleId]?.status ?? member.status) === status
                                }
                                onClick={() => select(member, status)}
                              >
                                {teamText(`teamWeb.status.${status}`)}
                              </Button>
                            ))}
                          </div>
                        </div>
                        <p className="mt-3 text-xs leading-relaxed text-slate-600 sm:pl-[3.25rem]">
                          {teamText(`teamWeb.gate.${member.gateCheck}`)}
                        </p>
                        {member.locked && (
                          <p className="mt-1 text-xs text-slate-500">
                            {teamText('teamWeb.locked')}
                          </p>
                        )}
                      </fieldset>
                    ))
                  )}
                </div>
                {correcting && (
                  <div className="space-y-2">
                    <label htmlFor={reasonId} className="block text-sm font-semibold">
                      {teamText('teamWeb.reason')}
                    </label>
                    <textarea
                      id={reasonId}
                      value={reason}
                      onChange={(event) => {
                        setReason(event.target.value);
                        save.reset();
                      }}
                      disabled={save.isPending}
                      minLength={5}
                      maxLength={1000}
                      required
                      className="w-full rounded-xl border border-slate-300 p-3 text-sm focus-visible:outline-2 focus-visible:outline-orange-600"
                    />
                    <p className="text-xs text-slate-500">{teamText('teamWeb.reasonHint')}</p>
                  </div>
                )}
                {changed && (
                  <p role="alert" className="text-sm text-amber-800">
                    {teamText('teamWeb.changed')}
                  </p>
                )}
                {entries.length > 500 && <p role="alert">{teamText('teamWeb.maxEntries')}</p>}
                {save.isError && (
                  <p role="alert" className="text-sm text-rose-700">
                    {userErrorMessage(save.error)}
                  </p>
                )}
              </form>
            )}
          </div>
        )
      )}
      <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-6 py-4">
        {data?.canManage && (
          <p className="text-xs font-semibold text-slate-600" role="status">
            {teamText('teamWeb.selected', { count: entries.length })}
          </p>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            disabled={save.isPending || attendance.isFetching}
            onClick={() => {
              setDrafts({});
              setContext(null);
              setReason('');
              request.current = null;
              save.reset();
              void attendance.refetch();
            }}
          >
            {teamText('teamWeb.refresh')}
          </Button>
          {data?.canManage && (
            <Button
              type="submit"
              form={formId}
              variant="primary"
              className="min-h-11"
              disabled={!valid}
              isLoading={save.isPending}
              leftIcon={<IconCheck className="h-4 w-4" />}
            >
              {teamText('teamWeb.saveAttendance')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
