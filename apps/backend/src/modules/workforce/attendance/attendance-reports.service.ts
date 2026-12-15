import { Injectable } from '@nestjs/common';
import { DataSource, In, type EntityManager } from 'typeorm';
import type {
  NonWorkPassagesResponse,
  AttendanceSummaryResponse,
  AttendanceWorkersResponse,
  AttendanceWorkerReport,
  AttendanceExportResponse,
} from '@smartsite/contracts';
import { command, invalid, missing, page, uuid } from '../../../common/configuration/commands.js';
import { PublicHttpException } from '../../../common/http/public-http-exception.js';
import {
  AttendanceDayEntity,
  AttendanceSessionEntity,
  AbsenceRequestEntity,
  AbsenceRequestStatus,
  WorkerEntity,
  WorkerScheduleEntity,
  ShiftEntity,
  UserEntity,
  UserRole,
  UserRoleAssignmentEntity,
  ContractorRepresentativeAssignmentEntity,
  SiteEntity,
  TeamAttendanceEntity,
} from '../../../database/entities/index.js';
import type { WorkforceActor } from '../directory/contractor-operations.service.js';
import { hasActiveContractorParticipation } from '../shared/contractor-participation.js';
import { workDateAt } from './attendance-calculation.js';
import {
  attendancePercentage,
  emptyReportMetrics,
  reportDates,
  workerAttendanceReport,
  hasApprovedFullShiftLeave,
} from './attendance-report-calculation.js';
import { AttendanceReportDto, AttendanceWorkersDto } from './dto/attendance-report.dto.js';

const forbidden = (): never => {
  throw new PublicHttpException(403, {
    code: 'FORBIDDEN',
    message: 'Attendance reports are outside your scope',
  });
};

@Injectable()
export class AttendanceReportsService {
  constructor(private readonly source: DataSource) {}

  private range(value: AttendanceReportDto, now: Date) {
    for (const key of ['workerId', 'contractorId', 'shiftId'] as const)
      if (value[key]) value[key] = value[key].toLowerCase();
    const length =
      (Date.parse(`${value.toDate}T00:00:00Z`) - Date.parse(`${value.fromDate}T00:00:00Z`)) /
        86400000 +
      1;
    if (!Number.isInteger(length) || length < 1 || length > 366)
      invalid('Select an inclusive date range of at most 366 days');
    const timezone = value.timezone ?? 'Asia/Ho_Chi_Minh';
    let today: string;
    try {
      today = workDateAt(now, timezone);
    } catch {
      invalid('Invalid report timezone');
    }
    const previousFrom = new Date(Date.parse(`${value.fromDate}T00:00:00Z`) - length * 86400000)
      .toISOString()
      .slice(0, 10);
    const previousTo = new Date(Date.parse(`${value.fromDate}T00:00:00Z`) - 86400000)
      .toISOString()
      .slice(0, 10);
    return {
      fromDate: value.fromDate,
      toDate: value.toDate,
      timezone,
      today,
      asOf: now.toISOString(),
      previousFrom,
      previousTo,
    };
  }

  private async workers(
    manager: EntityManager,
    actor: WorkforceActor,
    siteId: string,
    value: AttendanceReportDto,
    exportOnly = false,
  ): Promise<WorkerEntity[]> {
    const user = await manager
      .getRepository(UserEntity)
      .findOneBy({ id: actor.id, isActive: true, mustChangePassword: false });
    if (!user) forbidden();
    const roles = await manager
      .getRepository(UserRoleAssignmentEntity)
      .findBy({ userId: actor.id });
    const staff = roles.some(
      (r) =>
        r.siteId === siteId &&
        (r.role === UserRole.SITE_MANAGER || (!exportOnly && r.role === UserRole.SECURITY_OFFICER)),
    );
    const contractors: string[] = [];
    if (roles.some((r) => r.siteId === siteId && r.role === UserRole.CONTRACTOR_REPRESENTATIVE)) {
      const assignments = await manager
        .getRepository(ContractorRepresentativeAssignmentEntity)
        .findBy({ userId: actor.id, siteId });
      for (const a of assignments)
        if (await hasActiveContractorParticipation(manager, a.contractorId, siteId))
          contractors.push(a.contractorId);
    }
    const self =
      !exportOnly && roles.some((r) => r.siteId === siteId && r.role === UserRole.WORKER)
        ? await manager
            .getRepository(WorkerEntity)
            .findOneBy({ userId: actor.id, siteId, isActive: true })
        : null;
    const selfAllowed =
      self?.contractorId &&
      (await hasActiveContractorParticipation(manager, self.contractorId, siteId));
    if (!staff && !contractors.length && !selfAllowed) forbidden();
    if (!(await manager.getRepository(SiteEntity).existsBy({ id: siteId }))) missing();
    if (
      value.shiftId &&
      !(await manager.getRepository(ShiftEntity).existsBy({ id: value.shiftId, siteId }))
    )
      forbidden();
    const query = manager
      .getRepository(WorkerEntity)
      .createQueryBuilder('worker')
      .where('worker.site_id=:siteId AND worker.is_active=true', { siteId });
    if (!staff) {
      const clauses: string[] = [];
      if (contractors.length) clauses.push('worker.contractor_id IN (:...contractors)');
      if (selfAllowed) clauses.push('worker.id=:selfId');
      query.andWhere(`(${clauses.join(' OR ')})`, { contractors, selfId: self?.id });
    }
    if (value.contractorId) {
      if (
        !staff &&
        !contractors.includes(value.contractorId) &&
        self?.contractorId !== value.contractorId
      )
        forbidden();
      query.andWhere('worker.contractor_id=:contractorId', { contractorId: value.contractorId });
    }
    const visible = await query
      .orderBy('worker.displayName', 'ASC')
      .addOrderBy('worker.id', 'ASC')
      .getMany();
    if (value.workerId && !visible.some((w) => w.id === value.workerId)) forbidden();
    const search = value.search?.trim().toLocaleLowerCase('vi');
    return visible.filter(
      (w) =>
        (!value.workerId || w.id === value.workerId) &&
        (!search ||
          w.displayName.toLocaleLowerCase('vi').includes(search) ||
          w.externalId.toLocaleLowerCase('vi').includes(search)),
    );
  }

  private async read(
    manager: EntityManager,
    actor: WorkforceActor,
    siteId: string,
    value: AttendanceReportDto,
    now: Date,
    includeDaily: boolean,
    compare: boolean,
    exportOnly = false,
  ) {
    const range = this.range(value, now);
    const workers = await this.workers(manager, actor, siteId, value, exportOnly);
    const metadata = {
      siteId,
      fromDate: range.fromDate,
      toDate: range.toDate,
      timezone: range.timezone,
      today: range.today,
      asOf: range.asOf,
    };
    if (!workers.length)
      return {
        metadata,
        rows: [] as AttendanceWorkerReport[],
        previous: { fromDate: range.previousFrom, toDate: range.previousTo, totalMinutes: 0 },
      };
    const ids = workers.map((w) => w.id);
    const parameters = {
      siteId,
      ids,
      from: value.fromDate,
      to: value.toDate,
      today: range.today,
      previousFrom: range.previousFrom,
      previousTo: range.previousTo,
    };
    const schedules = await manager
      .getRepository(WorkerScheduleEntity)
      .createQueryBuilder('s')
      .where('s.site_id=:siteId AND s.worker_id IN (:...ids)', parameters)
      .andWhere(
        `(s.is_active=true OR EXISTS (SELECT 1 FROM absence_request approved
        WHERE approved.worker_schedule_id=s.id AND approved.site_id=s.site_id
        AND approved.worker_id=s.worker_id AND approved.shift_id=s.shift_id
        AND approved.expected_schedule_version_id=s.schedule_version_id AND approved.status='APPROVED'))`,
      )
      .andWhere(
        `(s.work_date BETWEEN :from AND :to OR s.work_date=:today${compare && value.shiftId ? ' OR s.work_date BETWEEN :previousFrom AND :previousTo' : ''})`,
      )
      .getMany();
    const shifts = schedules.length
      ? await manager
          .getRepository(ShiftEntity)
          .findBy({ siteId, id: In([...new Set(schedules.map((s) => s.shiftId))]) })
      : [];
    const daysQuery = manager
      .getRepository(AttendanceDayEntity)
      .createQueryBuilder('d')
      .where('d.site_id=:siteId AND d.worker_id IN (:...ids)', parameters)
      .andWhere(
        `(d.work_date BETWEEN :from AND :to OR d.work_date=:today${compare ? ' OR d.work_date BETWEEN :previousFrom AND :previousTo' : ''})`,
      );
    const days = await daysQuery.getMany();
    const sessions = days.length
      ? await manager
          .getRepository(AttendanceSessionEntity)
          .findBy({ siteId, dayId: In(days.map((d) => d.id)) })
      : [];
    const leaves = schedules.length
      ? await manager.getRepository(AbsenceRequestEntity).findBy({
          siteId,
          workerScheduleId: In(schedules.map((s) => s.id)),
          status: AbsenceRequestStatus.APPROVED,
        })
      : [];
    const teamAttendance = schedules.length
      ? await manager
          .getRepository(TeamAttendanceEntity)
          .findBy({ scheduleId: In(schedules.map((schedule) => schedule.id)) })
      : [];
    const dates = reportDates(value.fromDate, value.toDate);
    const pendingOtherRequests: Array<{ id: string }> = days.length
      ? await manager.query(
          `SELECT d.id FROM attendance_day d
       WHERE d.site_id=$1 AND d.worker_id=ANY($2::uuid[]) AND d.id=ANY($3::uuid[]) AND (
         EXISTS (SELECT 1 FROM overtime_request o WHERE o.site_id=d.site_id AND o.worker_id=d.worker_id AND o.schedule_id=d.schedule_id AND o.status='PENDING')
         OR EXISTS (SELECT 1 FROM attendance_correction c JOIN attendance_session s ON s.id=c.attendance_session_id
           WHERE s.day_id=d.id AND s.site_id=d.site_id AND s.worker_id=d.worker_id AND c.status='PENDING'))`,
          [siteId, ids, days.map((d) => d.id)],
        )
      : [];
    const selectedSchedules = schedules.filter(
      (s) =>
        (!value.shiftId || s.shiftId === value.shiftId) &&
        (s.isActive ||
          hasApprovedFullShiftLeave(
            s,
            shifts.find((shift) => shift.id === s.shiftId),
            leaves,
          )),
    );
    const selectedIds = new Set(selectedSchedules.map((s) => s.id));
    const selectedWorkers = value.shiftId
      ? workers.filter((w) =>
          selectedSchedules.some(
            (s) =>
              s.workerId === w.id &&
              ((s.workDate >= value.fromDate && s.workDate <= value.toDate) ||
                (value.statusScope !== 'range' && s.workDate === range.today)),
          ),
        )
      : workers;
    const rows = selectedWorkers
      .map((worker) =>
        workerAttendanceReport({
          worker,
          schedules: selectedSchedules.filter((s) => s.workerId === worker.id),
          shifts,
          days: days.filter(
            (d) =>
              d.workerId === worker.id &&
              (!value.shiftId || (d.scheduleId && selectedIds.has(d.scheduleId))),
          ),
          sessions: sessions.filter((s) => s.workerId === worker.id),
          leaves,
          teamAttendance,
          dates,
          today: range.today,
          now,
          includeDaily: includeDaily || value.statusScope === 'range',
          pendingOtherRequestDayIds: pendingOtherRequests.map((r) => r.id),
        }),
      )
      .filter(
        (w) =>
          !value.todayStatus ||
          (value.statusScope === 'range'
            ? w.daily?.some((day) => day.status === value.todayStatus)
            : w.todayStatus === value.todayStatus),
      );
    const resultIds = new Set(rows.map((r) => r.workerId));
    // Previous-period hours use the same current roster, search and status scope.
    const previousMinutes = days
      .filter(
        (d) =>
          resultIds.has(d.workerId) &&
          d.workDate >= range.previousFrom &&
          d.workDate <= range.previousTo &&
          d.status === 'CONFIRMED' &&
          (!value.shiftId || (d.scheduleId && selectedIds.has(d.scheduleId))),
      )
      .reduce((total, d) => total + (d.confirmedMinutes ?? 0), 0);
    return {
      metadata,
      rows,
      previous: {
        fromDate: range.previousFrom,
        toDate: range.previousTo,
        totalMinutes: previousMinutes,
      },
    };
  }

  async nonWorkPassages(
    actor: WorkforceActor,
    siteValue: string,
    input: AttendanceWorkersDto,
  ): Promise<NonWorkPassagesResponse> {
    const siteId = uuid(siteValue).toLowerCase();
    const value = command(AttendanceWorkersDto, input);
    const range = this.range(value, new Date());
    const offset = value.offset ?? 0,
      limit = value.limit ?? 20;
    return this.source.transaction('REPEATABLE READ', async (manager) => {
      const visible = await this.workers(manager, actor, siteId, value);
      if (!visible.length) return { items: [], total: 0, offset, limit };
      const parameters = [
        siteId,
        visible.map((w) => w.id),
        range.fromDate,
        range.toDate,
        range.timezone,
      ];
      const filter = `e.site_id=$1 AND e.worker_id=ANY($2::uuid[]) AND e.direction='IN'
        AND e.passage_purpose='OTHER' AND (e.occurred_at AT TIME ZONE $5)::date BETWEEN $3::date AND $4::date`;
      const [count] = await manager.query<{ total: number }[]>(
        `SELECT count(*)::int AS total FROM gate_event e WHERE ${filter}`,
        parameters,
      );
      const items = await manager.query<NonWorkPassagesResponse['items']>(
        `
        SELECT e.id AS "entryId",e.worker_id AS "workerId",e.occurred_at AS "enteredAt",
          o.occurred_at AS "exitedAt",a.review_note AS reason,
          COALESCE(u.display_name,'') AS "confirmedByName",e.gate_name AS "gateName"
        FROM gate_event e JOIN access_attempt a ON a.id=e.access_attempt_id AND a.site_id=e.site_id
        LEFT JOIN gate_event o ON o.entry_event_id=e.id AND o.site_id=e.site_id AND o.worker_id=e.worker_id
        LEFT JOIN app_user u ON u.id=e.recorded_by
        WHERE ${filter} ORDER BY e.occurred_at DESC,e.id DESC OFFSET $6 LIMIT $7`,
        [...parameters, offset, limit],
      );
      return {
        items: items.map((row) => ({
          ...row,
          enteredAt: new Date(row.enteredAt).toISOString(),
          exitedAt: row.exitedAt ? new Date(row.exitedAt).toISOString() : null,
        })),
        total: count?.total ?? 0,
        offset,
        limit,
      };
    });
  }
  async summary(
    actor: WorkforceActor,
    siteValue: string,
    input: AttendanceReportDto,
    now = new Date(),
  ): Promise<AttendanceSummaryResponse> {
    const siteId = uuid(siteValue).toLowerCase(),
      value = command(AttendanceReportDto, input);
    return this.source.transaction('REPEATABLE READ', async (manager) => {
      const { metadata, rows, previous } = await this.read(
        manager,
        actor,
        siteId,
        value,
        now,
        false,
        true,
      );
      const metrics = emptyReportMetrics();
      for (const row of rows) {
        metrics.requiredShifts = (metrics.requiredShifts ?? 0) + (row.requiredShifts ?? 0);
        metrics.presentShifts = (metrics.presentShifts ?? 0) + (row.presentShifts ?? 0);
        for (const key of [
          'regularMinutes',
          'overtimeMinutes',
          'totalMinutes',
          'confirmedDays',
          'requiredDays',
          'presentDays',
          'absentDays',
          'reviewDays',
        ] as const)
          metrics[key] += row[key];
      }
      metrics.attendanceRate = attendancePercentage(
        metrics.presentShifts ?? 0,
        metrics.requiredShifts ?? 0,
      );
      metrics.isProvisional = metrics.reviewDays > 0;
      return {
        ...metadata,
        ...metrics,
        totalWorkers: rows.length,
        absentTodayCount: rows.filter((w) => w.todayStatus === 'ABSENT').length,
        overtimeWorkerCount: rows.filter((w) => w.overtimeMinutes > 0).length,
        previousPeriod: previous,
        workingMinutesChangePercent: previous.totalMinutes
          ? Math.round(
              ((metrics.totalMinutes - previous.totalMinutes) / previous.totalMinutes) * 10000,
            ) / 100
          : null,
      };
    });
  }
  async list(
    actor: WorkforceActor,
    siteValue: string,
    input: AttendanceWorkersDto,
    now = new Date(),
  ): Promise<AttendanceWorkersResponse> {
    const siteId = uuid(siteValue).toLowerCase(),
      value = command(AttendanceWorkersDto, input),
      pagination = page(value.offset, value.limit);
    return this.source.transaction('REPEATABLE READ', async (manager) => {
      const { metadata, rows } = await this.read(
        manager,
        actor,
        siteId,
        value,
        now,
        value.includeDaily === true,
        false,
      );
      return {
        ...metadata,
        items: rows.slice(pagination.offset, pagination.offset + pagination.limit),
        total: rows.length,
        ...pagination,
      };
    });
  }

  async export(
    actor: WorkforceActor,
    siteValue: string,
    input: AttendanceReportDto,
    now = new Date(),
  ): Promise<AttendanceExportResponse> {
    const siteId = uuid(siteValue).toLowerCase(),
      value = command(AttendanceReportDto, input);
    return this.source.transaction('REPEATABLE READ', async (manager) => {
      const { metadata, rows } = await this.read(
        manager,
        actor,
        siteId,
        value,
        now,
        false,
        false,
        true,
      );
      const site = await manager.getRepository(SiteEntity).findOneBy({ id: siteId });
      if (!site) missing();
      return { ...metadata, siteName: site.name, items: rows, total: rows.length };
    });
  }
}
