import { isEarlyShiftExit } from './attendance-review-policy.js';
import { createHash, randomUUID } from 'node:crypto';
import { attendanceZoneIssue } from './attendance-zone-policy.js';
import {
  attendanceGateAbsenceContext,
  canConfirmGateAbsence,
  rejectedEmptyReportSessionIds,
} from './attendance-gate-review.js';
import { attendanceZoneReviewContext, canConfirmZoneHours } from './attendance-zone-review.js';
import { Injectable, Logger, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common';
import { DataSource, In, IsNull, MoreThan, type EntityManager } from 'typeorm';
import type { AttendanceDayResponse, AttendanceNotificationEvent } from '@smartsite/contracts';
import {
  AttendanceDayEntity,
  AttendanceEventEntity,
  AttendanceSessionEntity,
  AttendanceCorrectionEntity,
  AttendanceAbsenceReviewEntity,
  OvertimeRequestEntity,
  AbsenceRequestEntity,
  GateEventEntity,
  AccessAttemptEntity,
  WorkerEntity,
  WorkerScheduleEntity,
  ShiftEntity,
} from '../../../database/entities/index.js';
import { auditAccess } from '../shared/access-audit.js';
import { SchedulingNotificationService } from '../notifications/scheduling-notification.service.js';
import {
  workDateAt,
  scheduledShiftWindow,
  calculateShiftAttendanceSubtraction,
  type ShiftSubtractionResult,
} from './attendance-calculation.js';

@Injectable()
export class AttendanceReconciliationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AttendanceReconciliationService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  constructor(
    private readonly source: DataSource,
    private readonly notifications: SchedulingNotificationService,
  ) {}
  onModuleInit() {
    this.timer = setInterval(() => void this.runDue(), 60_000);
    this.timer.unref();
    void this.runDue();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  async runDue(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      await this.ensureScheduledDays(now);
      // Repair Gate evidence before any empty scheduled day can emit a no-show notice.
      let unassignedCursor: string | undefined;
      while (true) {
        const pending = await this.source.getRepository(AttendanceDayEntity).find({
          where: {
            scheduleId: IsNull(),
            ...(unassignedCursor ? { id: MoreThan(unassignedCursor) } : {}),
          },
          order: { id: 'ASC' },
          take: 500,
        });
        if (!pending.length) break;
        for (const day of pending) {
          try {
            await this.source.transaction(async (manager) => {
              await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
                `mf03:${day.siteId}:${day.workerId}`,
              ]);
              const repaired = await this.reassignEarlySessions(manager, day.id, now);
              for (const targetId of repaired.targetIds) await this.refresh(manager, targetId, now);
            });
          } catch {
            this.logger.error({
              action: 'attendance.reconcile.assignment_failed',
              dayId: day.id,
              siteId: day.siteId,
            });
          }
        }
        unassignedCursor = pending[pending.length - 1]!.id;
        if (pending.length < 500) break;
      }
      let cursor: string | undefined;
      while (true) {
        // Finalized days are refreshed by their owning write workflows, not by
        // a minute-by-minute replay of all historical sessions and notifications.
        const due = this.source
          .getRepository(AttendanceDayEntity)
          .createQueryBuilder('day')
          .where(
            `(day.status IN (:...statuses)
            OR EXISTS (SELECT 1 FROM absence_request r WHERE r.worker_schedule_id = day.schedule_id
              AND (r.created_at > day.updated_at OR r.reviewed_at > day.updated_at OR r.status = 'PENDING_MANAGER'))
            OR EXISTS (SELECT 1 FROM overtime_request r WHERE r.schedule_id = day.schedule_id
              AND (r.created_at > day.updated_at OR r.reviewed_at > day.updated_at OR r.status = 'PENDING')))`,
            { statuses: ['IN_PROGRESS', 'NEEDS_REVIEW'] },
          )
          .orderBy('day.id', 'ASC')
          .take(500);
        if (cursor) due.andWhere('day.id > :cursor', { cursor });
        const days = await due.getMany();
        if (!days.length) break;
        for (const day of days) {
          try {
            await this.source.transaction(async (manager) => {
              await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
                `mf03:${day.siteId}:${day.workerId}`,
              ]);
              const repaired = day.scheduleId
                ? { targetIds: [] as string[], retired: false }
                : await this.reassignEarlySessions(manager, day.id, now);
              for (const targetId of repaired.targetIds) await this.refresh(manager, targetId, now);
              if (!repaired.retired) await this.refresh(manager, day.id, now);
            });
          } catch (error) {
            this.logger.error({
              action: 'attendance.reconcile.day_failed',
              dayId: day.id,
              siteId: day.siteId,
              error: error instanceof Error ? error.message : String(error),
              stack: error instanceof Error ? error.stack : undefined,
            });
          }
        }
        cursor = days[days.length - 1]!.id;
        if (days.length < 500) break;
      }
    } catch (error) {
      this.logger.error({
        action: 'attendance.reconcile.failed',
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    } finally {
      this.running = false;
    }
  }
  private async ensureScheduledDays(now: Date) {
    let cursor: string | undefined;
    // Include UTC's next date for sites east of UTC; the actual shift window
    // decides whether a shift has ended, including overnight shifts and DST.
    const latestDate = new Date(+now + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    while (true) {
      const missing = this.source
        .getRepository(WorkerScheduleEntity)
        .createQueryBuilder('schedule')
        .where('schedule.is_active = true AND schedule.work_date <= :latestDate', { latestDate })
        .andWhere(
          `NOT EXISTS (SELECT 1 FROM attendance_day day
          WHERE day.schedule_id = schedule.id AND day.site_id = schedule.site_id
            AND day.worker_id = schedule.worker_id)`,
        )
        .orderBy('schedule.id', 'ASC')
        .take(500);
      if (cursor) missing.andWhere('schedule.id > :cursor', { cursor });
      const schedules = await missing.getMany();
      if (!schedules.length) break;
      for (const candidate of schedules) {
        try {
          await this.source.transaction(async (manager) => {
            await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
              `mf03:${candidate.siteId}:${candidate.workerId}`,
            ]);
            const schedule = await manager.getRepository(WorkerScheduleEntity).findOne({
              where: { id: candidate.id, siteId: candidate.siteId, isActive: true },
              lock: { mode: 'pessimistic_read' },
            });
            if (!schedule) return;
            const worker = await manager
              .getRepository(WorkerEntity)
              .findOneBy({ id: schedule.workerId, siteId: schedule.siteId, isActive: true });
            const shift = await manager
              .getRepository(ShiftEntity)
              .findOneBy({ id: schedule.shiftId, siteId: schedule.siteId });
            if (!worker || !shift || scheduledShiftWindow(shift, schedule.workDate).endsAt > now)
              return;
            await this.ensureDay(manager, worker, now, schedule, shift);
          });
        } catch (error) {
          this.logger.error({
            action: 'attendance.reconcile.schedule_failed',
            scheduleId: candidate.id,
            siteId: candidate.siteId,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined,
          });
        }
      }
      cursor = schedules[schedules.length - 1]!.id;
      if (schedules.length < 500) break;
    }
  }
  async notify(
    manager: EntityManager,
    worker: WorkerEntity,
    id: string,
    event: AttendanceNotificationEvent,
    message: string,
    representatives: boolean,
    workDate: string,
    dayId?: string,
  ) {
    await this.notifications.recordAttendance(manager, {
      worker,
      id,
      event,
      message,
      representatives,
      workDate,
      ...(dayId ? { dayId } : {}),
    });
  }
  async notificationsForRequest(
    manager: EntityManager,
    worker: WorkerEntity,
    id: string,
    event: AttendanceNotificationEvent,
    message: string,
    day: AttendanceDayEntity,
  ) {
    await this.notifications.recordAttendance(manager, {
      worker,
      id,
      event,
      message,
      representatives: event === 'TIME_REQUESTED',
      workDate: day.workDate,
      dayId: day.id,
    });
  }
  async ensureDay(
    manager: EntityManager,
    worker: WorkerEntity,
    at: Date,
    schedule?: WorkerScheduleEntity,
    shift?: ShiftEntity,
  ): Promise<AttendanceDayEntity> {
    if (schedule && shift) shift = { ...shift, ...scheduledShiftWindow(shift, schedule.workDate) };
    const timezone = shift?.timezone ?? 'Asia/Ho_Chi_Minh';
    const workDate = schedule?.workDate ?? workDateAt(at, timezone);
    let day = await manager.getRepository(AttendanceDayEntity).findOneBy({
      siteId: worker.siteId,
      workerId: worker.id,
      workDate,
      scheduleId: schedule?.id ?? IsNull(),
    });
    if (!day)
      day = await manager.getRepository(AttendanceDayEntity).save({
        id: randomUUID(),
        siteId: worker.siteId,
        workerId: worker.id,
        workDate,
        timezone,
        scheduleId: schedule?.id ?? null,
        shiftName: shift?.name ?? null,
        startsAt: shift?.startsAt ?? null,
        endsAt: shift?.endsAt ?? null,
        breakStartsAt: shift?.breakStartsAt ?? null,
        breakEndsAt: shift?.breakEndsAt ?? null,
        allowedExitMinutes: shift?.allowedExitMinutes ?? 15,
        maxExitCount: shift?.maxExitCount ?? 2,
        exitCount: 0,
        deductedMinutes: 0,
        status: 'IN_PROGRESS',
        regularMinutes: 0,
        overtimeMinutes: 0,
        provisionalMinutes: 0,
        confirmedMinutes: null,
        anomalies: [],
        version: 1,
        reviewNote: null,
        reviewedBy: null,
        reviewedAt: null,
      });
    return day;
  }
  async recordPassage(
    manager: EntityManager,
    passage: GateEventEntity,
    attempt: AccessAttemptEntity,
    worker: WorkerEntity,
  ) {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `mf03:${worker.siteId}:${worker.id}`,
    ]);
    if (passage.passagePurpose === 'OTHER') return;
    const existing = await manager
      .getRepository(AttendanceEventEntity)
      .findOneBy({ gateEventId: passage.id });
    if (existing) return;
    const schedules = await manager
      .getRepository(WorkerScheduleEntity)
      .findBy({ workerId: worker.id, siteId: worker.siteId, isActive: true });
    const shifts = schedules.length
      ? await manager
          .getRepository(ShiftEntity)
          .findBy({ id: In(schedules.map((s) => s.shiftId)), siteId: worker.siteId })
      : [];
    const approvedOvertime = schedules.length
      ? await manager
          .getRepository(OvertimeRequestEntity)
          .findBy({ scheduleId: In(schedules.map((s) => s.id)), status: 'APPROVED' })
      : [];
    const choices = schedules
      .flatMap((schedule) => {
        const template = shifts.find((s) => s.id === schedule.shiftId);
        if (!template) return [];
        try {
          return [
            {
              schedule,
              shift: { ...template, ...scheduledShiftWindow(template, schedule.workDate) },
            },
          ];
        } catch {
          this.logger.warn({ action: 'attendance.shift.invalid', scheduleId: schedule.id });
          return [];
        }
      })
      .filter(
        (v) =>
          v.shift &&
          (v.schedule.workDate === workDateAt(passage.occurredAt, v.shift.timezone) ||
            (v.shift.startsAt <= passage.occurredAt && passage.occurredAt <= v.shift.endsAt) ||
            approvedOvertime.some(
              (r) =>
                r.scheduleId === v.schedule.id &&
                r.startsAt <= passage.occurredAt &&
                r.endsAt >= passage.occurredAt,
            )),
      );
    let open = await manager
      .getRepository(AttendanceSessionEntity)
      .createQueryBuilder('session')
      .where(
        'session.site_id=:siteId AND session.worker_id=:workerId AND session.effective_out_at IS NULL AND session.check_out_event_id IS NULL',
        { siteId: worker.siteId, workerId: worker.id },
      )
      .andWhere('(session.effective_in_at IS NULL OR session.effective_in_at<=:occurredAt)', {
        occurredAt: passage.occurredAt,
      })
      .setLock('pessimistic_write')
      .orderBy('session.effectiveInAt', 'DESC', 'NULLS LAST')
      .addOrderBy('session.id', 'DESC')
      .getOne();
    const active = choices.filter(
      (v) =>
        (v.shift.startsAt <= passage.occurredAt && v.shift.endsAt > passage.occurredAt) ||
        approvedOvertime.some(
          (r) =>
            r.scheduleId === v.schedule.id &&
            r.startsAt <= passage.occurredAt &&
            r.endsAt > passage.occurredAt,
        ),
    );
    const upcoming = choices
      .filter((v) => v.shift.startsAt > passage.occurredAt)
      .sort((a, b) => +a.shift.startsAt - +b.shift.startsAt);
    // Retain deferred reconciliation when several wholly future shifts are ambiguous.
    // A completed predecessor must never absorb entry while waiting for the next shift.
    const next =
      (choices.length === 1 || choices.some((v) => v.shift.endsAt <= passage.occurredAt)) &&
      upcoming.length &&
      (upcoming.length === 1 || +upcoming[0]!.shift.startsAt < +upcoming[1]!.shift.startsAt)
        ? upcoming[0]
        : undefined;
    const selected =
      active.length === 1
        ? active[0]
        : passage.direction === 'IN'
          ? active.length === 0
            ? next
            : undefined
          : choices.length === 1
            ? choices[0]
            : undefined;
    if (open && !open.dayId) {
      const timezone = selected?.shift.timezone ?? 'Asia/Ho_Chi_Minh';
      const newDate = selected?.schedule.workDate ?? workDateAt(passage.occurredAt, timezone);
      if (!open.effectiveInAt || workDateAt(open.effectiveInAt, timezone) !== newDate) open = null;
    }
    if (open?.dayId) {
      const previousDay = await manager
        .getRepository(AttendanceDayEntity)
        .findOneByOrFail({ id: open.dayId });
      const previousEnd = Math.max(
        previousDay.endsAt ? +previousDay.endsAt : 0,
        ...approvedOvertime
          .filter((r) => r.scheduleId === previousDay.scheduleId)
          .map((r) => +r.endsAt),
      );
      const newDate =
        selected?.schedule.workDate ?? workDateAt(passage.occurredAt, previousDay.timezone);
      const unassignedOvernight =
        passage.direction === 'OUT' &&
        !previousDay.scheduleId &&
        !!open.effectiveInAt &&
        schedules.filter((schedule) => {
          const template = shifts.find((shift) => shift.id === schedule.shiftId);
          if (!template || schedule.createdAt > open!.effectiveInAt!) return false;
          try {
            const window = scheduledShiftWindow(template, schedule.workDate);
            return (
              schedule.workDate === previousDay.workDate &&
              workDateAt(window.endsAt, template.timezone) === newDate &&
              workDateAt(window.startsAt, template.timezone) !== newDate &&
              window.startsAt < passage.occurredAt &&
              window.endsAt > open!.effectiveInAt!
            );
          } catch {
            return false;
          }
        }).length === 1;
      const assignedOvernight =
        passage.direction === 'OUT' &&
        !!previousDay.scheduleId &&
        !!previousDay.startsAt &&
        !!previousDay.endsAt &&
        !!open.effectiveInAt &&
        open.effectiveInAt < previousDay.endsAt &&
        workDateAt(previousDay.startsAt, previousDay.timezone) !== newDate &&
        workDateAt(previousDay.endsAt, previousDay.timezone) === newDate;
      if (
        ((newDate !== previousDay.workDate && !unassignedOvernight && !assignedOvernight) ||
          (passage.direction === 'IN' &&
            (!selected || selected.schedule.id !== previousDay.scheduleId))) &&
        +passage.occurredAt >= previousEnd
      ) {
        // Neither IN nor OUT on a new workday repairs yesterday's missing checkout.
        // A still-running overnight shift or approved overtime retains its workday.
        open = null;
      }
    }
    let day = open?.dayId
      ? await manager.getRepository(AttendanceDayEntity).findOneByOrFail({ id: open.dayId })
      : await this.ensureDay(
          manager,
          worker,
          passage.occurredAt,
          selected?.schedule,
          selected?.shift,
        );
    const event = await manager.getRepository(AttendanceEventEntity).save({
      id: randomUUID(),
      siteId: worker.siteId,
      workerId: worker.id,
      workerAssignmentId: attempt.workerAssignmentId,
      shiftAssignmentId: day.scheduleId,
      kind: passage.direction === 'IN' ? 'CHECK_IN' : 'CHECK_OUT',
      method: attempt.method,
      gateEventId: passage.id,
      occurredAt: passage.occurredAt,
      recordedBy: passage.recordedBy,
      reasonCode: passage.direction === 'IN' ? 'NORMAL_CHECK_IN' : 'NORMAL_CHECK_OUT',
    });
    if (
      (passage.direction === 'IN' && open) ||
      (passage.direction === 'OUT' && open?.effectiveInAt && open.effectiveInAt > event.occurredAt)
    ) {
      await manager.getRepository(AttendanceSessionEntity).save({
        id: randomUUID(),
        siteId: worker.siteId,
        workerId: worker.id,
        dayId: day.id,
        shiftAssignmentId: day.scheduleId,
        checkInEventId: passage.direction === 'IN' ? event.id : null,
        checkOutEventId: passage.direction === 'OUT' ? event.id : null,
        effectiveInAt: null,
        effectiveOutAt: event.occurredAt,
        status: passage.direction === 'IN' ? 'NEEDS_REVIEW' : 'MISSING_IN',
        version: 1,
        appliedCorrectionId: null,
      });
    } else {
      if (!open)
        open = manager.getRepository(AttendanceSessionEntity).create({
          id: randomUUID(),
          siteId: worker.siteId,
          workerId: worker.id,
          dayId: day.id,
          shiftAssignmentId: day.scheduleId,
          checkInEventId: null,
          checkOutEventId: null,
          effectiveInAt: null,
          effectiveOutAt: null,
          version: 0,
          appliedCorrectionId: null,
        });
      open.dayId = day.id;
      open.version += 1;
      if (passage.direction === 'IN') {
        open.checkInEventId = event.id;
        open.effectiveInAt = event.occurredAt;
        open.status = 'MISSING_OUT';
      } else {
        open.checkOutEventId = event.id;
        open.effectiveOutAt = event.occurredAt;
        open.status = open.effectiveInAt ? 'MATCHED' : 'MISSING_IN';
      }
      await manager.getRepository(AttendanceSessionEntity).save(open);
    }
    if (passage.direction === 'OUT' && !day.scheduleId && open?.id) {
      const repaired = await this.reassignEarlySessions(manager, day.id, passage.occurredAt);
      if (repaired.targetIds.length) {
        const reassigned = await manager
          .getRepository(AttendanceSessionEntity)
          .findOneByOrFail({ id: open.id });
        if (reassigned.dayId)
          day = await manager
            .getRepository(AttendanceDayEntity)
            .findOneByOrFail({ id: reassigned.dayId });
      }
    }
    day.reviewedBy = null;
    day.reviewNote = null;
    day.reviewedAt = null;
    await manager.getRepository(AttendanceDayEntity).save(day);
    if (isEarlyShiftExit(passage.direction, passage.occurredAt, day.startsAt, day.endsAt))
      await this.notify(
        manager,
        worker,
        event.id,
        'EARLY_EXIT',
        `You left the site before the shift ended. Temporary exits allow ${day.allowedExitMinutes ?? 15} minutes without deduction for up to ${day.maxExitCount ?? 2} exits. Excess time is deducted; exits beyond the limit and final early departure are deducted in full.`,
        false,
        day.workDate,
        day.id,
      );
    if (!day.scheduleId)
      await this.notify(
        manager,
        worker,
        day.id,
        'UNSCHEDULED_ENTRY',
        'No assigned shift was found. Attendance is recorded but work hours await schedule reconciliation.',
        true,
        day.workDate,
      );
    await this.refresh(manager, day.id, passage.occurredAt);
    await auditAccess(
      manager,
      passage.recordedBy,
      worker.siteId,
      'ATTENDANCE_RECORDED',
      'attendance_session',
      open?.id ?? day.id,
      null,
      { eventId: event.id, gateEventId: passage.id, dayId: day.id },
    );
  }
  /** Caller holds the Site/Worker advisory lock; only derived assignment metadata changes. */
  private async reassignEarlySessions(manager: EntityManager, sourceId: string, now: Date) {
    const unchanged = { targetIds: [] as string[], retired: false };
    const source = await manager
      .getRepository(AttendanceDayEntity)
      .findOne({ where: { id: sourceId }, lock: { mode: 'pessimistic_write' } });
    if (
      !source ||
      source.scheduleId ||
      source.reviewedBy ||
      source.zoneAttendanceReviewAuditId ||
      source.status === 'CONFIRMED'
    )
      return unchanged;
    if (await manager.getRepository(AttendanceAbsenceReviewEntity).existsBy({ dayId: source.id }))
      return unchanged;
    const sessions = await manager.getRepository(AttendanceSessionEntity).find({
      where: { dayId: source.id },
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
    if (
      !sessions.length ||
      sessions.some(
        (s) =>
          s.siteId !== source.siteId ||
          s.workerId !== source.workerId ||
          s.shiftAssignmentId ||
          (s.effectiveOutAt ? s.status !== 'MATCHED' : s.status !== 'MISSING_OUT') ||
          s.appliedCorrectionId ||
          !s.effectiveInAt ||
          s.effectiveInAt > now ||
          (s.effectiveOutAt !== null &&
            (+s.effectiveOutAt <= +s.effectiveInAt || s.effectiveOutAt > now)),
      )
    )
      return unchanged;
    if (
      await manager
        .getRepository(AttendanceCorrectionEntity)
        .existsBy({ attendanceSessionId: In(sessions.map((s) => s.id)) })
    )
      return unchanged;
    const schedules = await manager.getRepository(WorkerScheduleEntity).find({
      where: { siteId: source.siteId, workerId: source.workerId, isActive: true },
      lock: { mode: 'pessimistic_read' },
    });
    const shifts = schedules.length
      ? await manager.getRepository(ShiftEntity).find({
          where: { siteId: source.siteId, id: In(schedules.map((s) => s.shiftId)) },
          lock: { mode: 'pessimistic_read' },
        })
      : [];
    const windows: Array<{ schedule: WorkerScheduleEntity; shift: ShiftEntity }> = [];
    for (const schedule of schedules) {
      const template = shifts.find((s) => s.id === schedule.shiftId);
      if (!template) return unchanged;
      try {
        windows.push({
          schedule,
          shift: { ...template, ...scheduledShiftWindow(template, schedule.workDate) },
        });
      } catch {
        return unchanged;
      }
    }
    const matches = sessions.flatMap((session) => {
      const overlaps = windows.filter(
        (w) =>
          (session.effectiveOutAt
            ? +w.shift.startsAt < +session.effectiveOutAt
            : +w.shift.startsAt <= +now) && +w.shift.endsAt > +session.effectiveInAt!,
      );
      if (overlaps.length !== 1 || overlaps[0]!.schedule.createdAt > session.effectiveInAt!)
        return [];
      return [{ session, ...overlaps[0]! }];
    });
    // Never guess between shifts or move a whole day across several different targets.
    if (!matches.length || new Set(matches.map((m) => m.schedule.id)).size !== 1) return unchanged;
    const choice = matches[0]!;
    const target = await this.ensureDay(
      manager,
      await manager
        .getRepository(WorkerEntity)
        .findOneByOrFail({ id: source.workerId, siteId: source.siteId }),
      now,
      choice.schedule,
      choice.shift,
    );
    const lockedTarget = await manager
      .getRepository(AttendanceDayEntity)
      .findOne({ where: { id: target.id }, lock: { mode: 'pessimistic_write' } });
    if (
      !lockedTarget ||
      +lockedTarget.startsAt! !== +choice.shift.startsAt ||
      +lockedTarget.endsAt! !== +choice.shift.endsAt ||
      lockedTarget.reviewedBy ||
      lockedTarget.zoneAttendanceReviewAuditId ||
      lockedTarget.status === 'CONFIRMED' ||
      (await manager.getRepository(AttendanceAbsenceReviewEntity).existsBy({ dayId: target.id }))
    )
      return unchanged;
    if (await manager.getRepository(AttendanceSessionEntity).existsBy({ dayId: target.id }))
      return unchanged;
    for (const { session } of matches) {
      const events = await manager.getRepository(AttendanceEventEntity).findBy({
        id: In(
          [session.checkInEventId, session.checkOutEventId].filter((id): id is string => !!id),
        ),
        siteId: source.siteId,
        workerId: source.workerId,
      });
      const entry = events.find((e) => e.id === session.checkInEventId && e.kind === 'CHECK_IN');
      const exit = events.find((e) => e.id === session.checkOutEventId && e.kind === 'CHECK_OUT');
      if (
        events.length !== (session.effectiveOutAt ? 2 : 1) ||
        !entry?.gateEventId ||
        (session.effectiveOutAt && !exit?.gateEventId) ||
        events.some((e) => e.shiftAssignmentId !== null) ||
        +entry.occurredAt !== +session.effectiveInAt! ||
        (session.effectiveOutAt && +exit!.occurredAt !== +session.effectiveOutAt)
      )
        return unchanged;
      const gates = await manager.getRepository(GateEventEntity).findBy({
        id: In([entry.gateEventId, exit?.gateEventId].filter((id): id is string => !!id)),
        siteId: source.siteId,
        workerId: source.workerId,
      });
      if (
        !gates.some(
          (g) =>
            g.id === entry.gateEventId &&
            g.direction === 'IN' &&
            +g.occurredAt === +entry.occurredAt,
        ) ||
        (session.effectiveOutAt &&
          !gates.some(
            (g) =>
              g.id === exit!.gateEventId &&
              g.direction === 'OUT' &&
              +g.occurredAt === +exit!.occurredAt,
          ))
      )
        return unchanged;
    }
    for (const { session } of matches) {
      const before = {
        dayId: session.dayId,
        scheduleId: session.shiftAssignmentId,
        version: session.version,
      };
      await manager.getRepository(AttendanceEventEntity).update(
        {
          id: In(
            [session.checkInEventId, session.checkOutEventId].filter((id): id is string => !!id),
          ),
          siteId: source.siteId,
          workerId: source.workerId,
        },
        { shiftAssignmentId: choice.schedule.id },
      );
      session.dayId = target.id;
      session.shiftAssignmentId = choice.schedule.id;
      session.version += 1;
      await manager.getRepository(AttendanceSessionEntity).save(session);
      await auditAccess(
        manager,
        null,
        source.siteId,
        'ATTENDANCE_EARLY_SESSION_ASSIGNED',
        'attendance_session',
        session.id,
        'Gate presence interval overlaps exactly one existing assigned shift',
        {
          workerId: source.workerId,
          before,
          dayId: target.id,
          scheduleId: choice.schedule.id,
          checkInEventId: session.checkInEventId,
          checkOutEventId: session.checkOutEventId,
          targetBefore: {
            status: lockedTarget.status,
            version: lockedTarget.version,
            anomalies: lockedTarget.anomalies,
          },
        },
      );
    }
    const retired = matches.length === sessions.length;
    if (retired) {
      await this.notifications.retargetAttendanceDay(
        manager,
        source.siteId,
        source.workerId,
        source.id,
        target.id,
      );
      await auditAccess(
        manager,
        null,
        source.siteId,
        'ATTENDANCE_UNSCHEDULED_DAY_MERGED',
        'attendance_day',
        source.id,
        'All original sessions were assigned without changing Gate evidence',
        { sourceDayId: source.id, dayId: target.id, workerId: source.workerId, source },
      );
      await manager
        .getRepository(AttendanceDayEntity)
        .delete({ id: source.id, siteId: source.siteId, workerId: source.workerId });
    }
    return { targetIds: [target.id], retired };
  }
  async refresh(
    manager: EntityManager,
    id: string,
    now = new Date(),
  ): Promise<AttendanceDayEntity> {
    const day = await manager
      .getRepository(AttendanceDayEntity)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
    if (!day) throw new Error('Attendance day unavailable');
    const before = JSON.stringify([
      day.status,
      day.regularMinutes,
      day.overtimeMinutes,
      day.provisionalMinutes,
      day.confirmedMinutes,
      day.anomalies,
      day.scheduleId,
      day.exitCount,
      day.deductedMinutes,
    ]);
    const worker = await manager
      .getRepository(WorkerEntity)
      .findOneByOrFail({ id: day.workerId, siteId: day.siteId });
    const schedules = await manager.getRepository(WorkerScheduleEntity).findBy({
      workerId: day.workerId,
      siteId: day.siteId,
      workDate: day.workDate,
      isActive: true,
    });
    if (!day.scheduleId && schedules.length === 1 && schedules[0]) {
      try {
        const template = await manager
          .getRepository(ShiftEntity)
          .findOneByOrFail({ id: schedules[0].shiftId, siteId: day.siteId });
        const shift = { ...template, ...scheduledShiftWindow(template, schedules[0].workDate) };
        day.scheduleId = schedules[0].id;
        day.startsAt = shift.startsAt;
        day.endsAt = shift.endsAt;
        day.breakStartsAt = shift.breakStartsAt;
        day.breakEndsAt = shift.breakEndsAt;
        day.allowedExitMinutes = shift.allowedExitMinutes ?? 15;
        day.maxExitCount = shift.maxExitCount ?? 2;
        day.timezone = shift.timezone;
        day.shiftName = shift.name;
        await manager
          .getRepository(AttendanceSessionEntity)
          .update({ dayId: day.id }, { shiftAssignmentId: day.scheduleId });
      } catch {
        this.logger.warn({ action: 'attendance.shift.invalid', dayId: day.id });
      }
    }
    const sessions = await manager
      .getRepository(AttendanceSessionEntity)
      .find({ where: { dayId: id }, order: { effectiveInAt: 'ASC' } });
    const rejectedEmptyReports = sessions.some(
      (s) =>
        s.status === 'MISSING_IN' &&
        !s.effectiveInAt &&
        !s.effectiveOutAt &&
        !s.checkInEventId &&
        !s.checkOutEventId &&
        !s.appliedCorrectionId,
    )
      ? await rejectedEmptyReportSessionIds(manager, day.id)
      : new Set<string>();
    const evidenceSessions = sessions.filter((s) => !rejectedEmptyReports.has(s.id));
    const overtime = day.scheduleId
      ? await manager.getRepository(OvertimeRequestEntity).findBy({ scheduleId: day.scheduleId })
      : [];
    const leaves = day.scheduleId
      ? await manager
          .getRepository(AbsenceRequestEntity)
          .findBy({ workerScheduleId: day.scheduleId })
      : [];
    const approvedOvertime = overtime.filter((r) => r.status === 'APPROVED');
    const overtimeWindows = approvedOvertime.map((r) => ({ start: +r.startsAt, end: +r.endsAt }));
    const leave = leaves
      .filter((r) => r.status === 'APPROVED')
      .flatMap((r) =>
        day.startsAt && day.endsAt
          ? [{ start: +(r.startsAt ?? day.startsAt), end: +(r.endsAt ?? day.endsAt) }]
          : [],
      );
    const fullLeave = leave.some(
      (l) => day.startsAt && day.endsAt && l.start <= +day.startsAt && l.end >= +day.endsAt,
    );
    const end = Math.max(day.endsAt ? +day.endsAt : 0, ...overtimeWindows.map((w) => w.end));
    let violations: Array<'EXIT_DURATION_EXCEEDED' | 'MAX_EXITS_EXCEEDED'> = [];
    let violationDetails: ShiftSubtractionResult['violationDetails'] = [];
    if (day.startsAt && day.endsAt) {
      const calcResult = calculateShiftAttendanceSubtraction({
        shiftWindow: {
          startsAt: day.startsAt,
          endsAt: day.endsAt,
          breakStartsAt: day.breakStartsAt,
          breakEndsAt: day.breakEndsAt,
        },
        policy: {
          allowedExitMinutes: day.allowedExitMinutes ?? 15,
          maxExitCount: day.maxExitCount ?? 2,
        },
        sessions,
        leaveWindows: leave,
        overtimeWindows,
        now,
      });
      day.regularMinutes = +now >= end ? calcResult.regularMinutes : 0;
      day.overtimeMinutes = +now >= end ? calcResult.overtimeMinutes : 0;
      day.provisionalMinutes = 0;
      day.exitCount = calcResult.exitCount;
      day.deductedMinutes = calcResult.deductedMinutes;
      violations = calcResult.violations;
      violationDetails = calcResult.violationDetails;
    } else {
      day.regularMinutes = 0;
      day.overtimeMinutes = 0;
      day.provisionalMinutes = 0;
      day.exitCount = 0;
      day.deductedMinutes = 0;
    }
    const anomalies: string[] = [];
    // A legacy duplicate pending leave cannot reopen an already approved full-shift leave.
    // Preserve its request history; unrelated overtime/corrections still require review.
    const pendingLeave = !fullLeave && leaves.some((r) => r.status === 'PENDING_MANAGER');
    if (pendingLeave) anomalies.push('PENDING_LEAVE');
    if (!day.scheduleId) anomalies.push('NO_SCHEDULE');
    const currentSchedule = day.scheduleId
      ? await manager.getRepository(WorkerScheduleEntity).findOneBy({ id: day.scheduleId })
      : null;
    if (currentSchedule && !fullLeave) {
      const template = await manager
        .getRepository(ShiftEntity)
        .findOneBy({ id: currentSchedule.shiftId });
      let shift: ShiftEntity | null = null;
      try {
        shift = template
          ? { ...template, ...scheduledShiftWindow(template, currentSchedule.workDate) }
          : null;
      } catch {
        this.logger.warn({ action: 'attendance.shift.invalid', dayId: day.id });
      }
      if (
        !currentSchedule.isActive ||
        !shift ||
        +shift.startsAt !== +(day.startsAt ?? 0) ||
        +shift.endsAt !== +(day.endsAt ?? 0) ||
        +(shift.breakStartsAt ?? 0) !== +(day.breakStartsAt ?? 0) ||
        +(shift.breakEndsAt ?? 0) !== +(day.breakEndsAt ?? 0)
      )
        anomalies.push('SCHEDULE_CHANGED');
    }
    if (evidenceSessions.some((s) => s.status === 'MISSING_IN')) anomalies.push('MISSING_IN');
    if (sessions.some((s) => s.status === 'NEEDS_REVIEW')) anomalies.push('DUPLICATE_IN');
    const open = sessions.some((s) => s.effectiveInAt && !s.effectiveOutAt);
    if (+now >= end && open) anomalies.push('MISSING_OUT');
    const finalOut = Math.max(
      0,
      ...sessions.filter((s) => s.effectiveOutAt && s.effectiveInAt).map((s) => +s.effectiveOutAt!),
    );
    const requiredEnd = [...leave]
      .sort((a, b) => b.end - a.end)
      .reduce((last, l) => (l.end >= last && l.start < last ? l.start : last), end);
    const absent =
      !!currentSchedule?.isActive &&
      !!day.endsAt &&
      +now >= +day.endsAt &&
      !fullLeave &&
      evidenceSessions.every((s) => s.status === 'IGNORED');
    if (
      day.scheduleId &&
      day.startsAt &&
      +now >= end &&
      !open &&
      !fullLeave &&
      !absent &&
      finalOut > +day.startsAt &&
      finalOut < requiredEnd
    )
      anomalies.push('EARLY_CHECKOUT');
    const correctionPending = sessions.length
      ? await manager
          .getRepository(AttendanceCorrectionEntity)
          .existsBy({ attendanceSessionId: In(sessions.map((s) => s.id)), status: 'PENDING' })
      : false;
    if (correctionPending || overtime.some((r) => r.status === 'PENDING') || pendingLeave)
      anomalies.push('PENDING_REQUEST');
    if (violations.includes('EXIT_DURATION_EXCEEDED')) anomalies.push('EXIT_DURATION_EXCEEDED');
    if (violations.includes('MAX_EXITS_EXCEEDED')) anomalies.push('MAX_EXITS_EXCEEDED');
    const zoneIssue = await attendanceZoneIssue(manager, day, now);
    const zoneReview =
      zoneIssue === 'ZONE_ATTENDANCE_PENDING' ||
      zoneIssue === 'ZONE_ATTENDANCE_ABSENT' ||
      day.zoneAttendanceReviewAuditId
        ? await attendanceZoneReviewContext(manager, day, now)
        : null;
    const gateReview =
      zoneIssue === 'ZONE_GATE_MISSING' ||
      zoneIssue === 'ZONE_ATTENDANCE_PENDING' ||
      (day.zoneAttendanceRequirement?.required &&
        (await manager.getRepository(AttendanceAbsenceReviewEntity).existsBy({ dayId: day.id })))
        ? await attendanceGateAbsenceContext(manager, day)
        : null;
    // Approved full-shift leave is not a worked shift; consistent absence earns no confirmed hours.
    if (
      !fullLeave &&
      zoneIssue &&
      !(absent && zoneIssue === 'ZONE_ATTENDANCE_ABSENT') &&
      !(
        zoneReview?.resolved &&
        (zoneIssue === 'ZONE_ATTENDANCE_PENDING' || zoneIssue === 'ZONE_ATTENDANCE_ABSENT')
      ) &&
      !(
        absent &&
        gateReview?.resolved &&
        ['ZONE_GATE_MISSING', 'ZONE_ATTENDANCE_PENDING'].includes(zoneIssue)
      )
    )
      anomalies.push(zoneIssue);
    if (gateReview?.conflicted) anomalies.push('ABSENCE_REVIEW_CONFLICT');
    if (zoneReview?.conflicted) anomalies.push('ZONE_ATTENDANCE_REVIEW_CONFLICT');
    if (!fullLeave && zoneIssue === 'ZONE_GATE_MISSING' && gateReview?.noEvidence) {
      day.regularMinutes = 0;
      day.overtimeMinutes = 0;
      day.provisionalMinutes = 0;
    }
    day.anomalies = anomalies;
    // Exit violations already have a deterministic deduction and notification.
    // Preserve review requirements for missing evidence; early departure is deducted automatically.
    const nonBlocking = (a: string) =>
      a === 'EXIT_DURATION_EXCEEDED' || a === 'MAX_EXITS_EXCEEDED' || a === 'EARLY_CHECKOUT';
    const blocking = anomalies.filter((a) => !nonBlocking(a));
    day.status = blocking.length
      ? 'NEEDS_REVIEW'
      : absent
        ? 'ABSENT'
        : +now < end
          ? 'IN_PROGRESS'
          : 'CONFIRMED';
    day.confirmedMinutes =
      day.status === 'CONFIRMED' ? day.regularMinutes + day.overtimeMinutes : null;
    const after = JSON.stringify([
      day.status,
      day.regularMinutes,
      day.overtimeMinutes,
      day.provisionalMinutes,
      day.confirmedMinutes,
      day.anomalies,
      day.scheduleId,
      day.exitCount,
      day.deductedMinutes,
    ]);
    if (before !== after) day.version += 1;
    await manager.getRepository(AttendanceDayEntity).save(day);
    if (+now >= end && day.status === 'NEEDS_REVIEW') {
      if (anomalies.some((a) => ['ZONE_GATE_MISSING', 'MISSING_IN', 'MISSING_OUT'].includes(a))) {
        await this.notify(
          manager,
          worker,
          day.id,
          'MISSING_ATTENDANCE',
          `Worker ${worker.displayName} (${worker.externalId}) has missing confirmed IN/OUT on ${day.workDate}. The Worker must submit a missing-attendance correction for this shift; the Contractor Representative must check and approve or reject the proposed times.`,
          true,
          day.workDate,
          day.id,
        );
      }
      if (
        anomalies.some((a) =>
          [
            'ZONE_ASSIGNMENT_UNRESOLVED',
            'ZONE_ATTENDANCE_MISMATCH',
            'NO_SCHEDULE',
            'SCHEDULE_CHANGED',
          ].includes(a),
        )
      ) {
        await this.notify(
          manager,
          worker,
          day.id,
          'ASSIGNMENT_REVIEW',
          `Worker ${worker.displayName} (${worker.externalId}) has an assignment conflict on ${day.workDate}. The Contractor Representative must review the assigned shift, team and work Zone.`,
          true,
          day.workDate,
          day.id,
        );
      }
    }
    if (!fullLeave && canConfirmZoneHours(day, zoneReview, now)) {
      const hash = createHash('sha256')
        .update(`${day.id}:zone-hours:${zoneReview!.evidenceHash}`)
        .digest('hex');
      const notificationId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      await this.notify(
        manager,
        worker,
        notificationId,
        'ZONE_REVIEW_REQUIRED',
        `Worker ${worker.displayName} (${worker.externalId}) ${zoneReview!.gateInCount > 0 && zoneReview!.gateOutCount > 0 ? 'has complete Gate IN/OUT' : 'has approved attendance intervals'} on ${day.workDate}, but team leader roll call requires reconciliation. The Contractor Representative must review the evidence and confirm working hours.`,
        true,
        day.workDate,
        day.id,
      );
    }
    if (
      !fullLeave &&
      (zoneIssue === 'ZONE_GATE_MISSING' || zoneIssue === 'ZONE_ATTENDANCE_PENDING') &&
      gateReview?.matches &&
      gateReview.noEvidence &&
      !gateReview.resolved &&
      canConfirmGateAbsence(day, gateReview, now)
    ) {
      const hash = createHash('sha256')
        .update(`${day.id}:gate-absence:${gateReview.teamAttendanceVersion}`)
        .digest('hex');
      const notificationId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      await this.notify(
        manager,
        worker,
        notificationId,
        'ABSENCE_REVIEW_REQUIRED',
        gateReview.record
          ? `Worker ${worker.displayName} (${worker.externalId}) was marked present on ${day.workDate}, but no Gate IN/OUT was recorded. Review attendance before confirming absence.`
          : `Worker ${worker.displayName} (${worker.externalId}) has no leader roll call on ${day.workDate}, and no Gate IN/OUT was recorded. Review attendance before confirming absence.`,
        true,
        day.workDate,
        day.id,
      );
    }
    if (day.status === 'ABSENT')
      await this.notify(
        manager,
        worker,
        day.id,
        'ABSENT',
        `No check-in was recorded for ${worker.displayName} on ${day.workDate}. The assigned shift has ended.`,
        true,
        day.workDate,
        day.id,
      );
    if (open && day.endsAt && +now >= end + 5 * 60000)
      await this.notify(
        manager,
        worker,
        day.id,
        'MISSING_CHECKOUT',
        `Worker ${worker.displayName} (${worker.externalId}) is missing checkout for the shift on ${day.workDate}. The shift ended more than five minutes ago. Hours await checkout correction and review.`,
        true,
        day.workDate,
      );
    for (const violation of violationDetails) {
      const v = violation.event;
      // request_id is a UUID. Derive it from the exit so retries, growing
      // durations and later exits cannot send the same warning twice.
      const hash = createHash('sha256')
        .update(`${day.id}:${v}:${violation.exitedAt}`)
        .digest('hex');
      const notificationId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      const isDuration = v === 'EXIT_DURATION_EXCEEDED';
      const msg = isDuration
        ? `Công nhân ${worker.displayName} ra ngoài quá thời gian cho phép (${day.allowedExitMinutes ?? 15} phút) trong ca làm việc ngày ${day.workDate}. Phần vượt quá đã bị trừ vào giờ làm.`
        : `Công nhân ${worker.displayName} đã vượt quá số lần ra ngoài cho phép (${day.maxExitCount ?? 2} lần) trong ca làm việc ngày ${day.workDate}. Toàn bộ thời gian ra ngoài này đã bị trừ vào giờ làm.`;
      await this.notify(manager, worker, notificationId, v, msg, true, day.workDate, day.id);
    }
    return day;
  }
  response(
    day: AttendanceDayEntity,
    worker: WorkerEntity,
    inside: boolean,
    canRequest: boolean,
  ): AttendanceDayResponse {
    return {
      id: day.id,
      workerId: worker.id,
      workerName: worker.displayName,
      workDate: day.workDate,
      timezone: day.timezone,
      scheduleId: day.scheduleId,
      shiftName: day.shiftName,
      startsAt: day.startsAt?.toISOString() ?? null,
      endsAt: day.endsAt?.toISOString() ?? null,
      breakStartsAt: day.breakStartsAt?.toISOString() ?? null,
      breakEndsAt: day.breakEndsAt?.toISOString() ?? null,
      allowedExitMinutes: day.allowedExitMinutes ?? 15,
      maxExitCount: day.maxExitCount ?? 2,
      exitCount: day.exitCount ?? 0,
      deductedMinutes: day.deductedMinutes ?? 0,
      status: day.status,
      regularMinutes: day.regularMinutes,
      overtimeMinutes: day.overtimeMinutes,
      provisionalMinutes: 0,
      confirmedMinutes: day.confirmedMinutes,
      presence: inside ? 'INSIDE' : 'OUTSIDE',
      anomalies: day.anomalies,
      version: day.version,
      canRequest,
    };
  }
}
