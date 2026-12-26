import type { EntityManager } from 'typeorm';
import type { GateAuthorizationDecision } from './gate-authorization-policy.js';
import {
  ContractorEntity,
  ContractorSiteParticipationEntity,
  WorkerSiteZoneAssignmentEntity,
  WorkerSiteZoneAssignmentStatus,
  WorkerEntity,
  WorkerScheduleEntity,
  ShiftEntity,
  OvertimeRequestEntity,
} from '../../../database/entities/index.js';
import { scheduledShiftWindow, workDateAt } from '../attendance/attendance-calculation.js';
import { workerDocumentsAllowEntry } from '../documents/worker-compliance.js';

/** QR, Face and manual checks share Site authorization, valid at every gate in that Site. */
/**
 * Audit-log view of a decision. A Worker without any schedule today is identity- and
 * eligibility-verified like SHIFTS_ENDED; only a Security-confirmed OTHER purpose may
 * complete the passage, and WORK is still rejected when confirming.
 */
export function auditGateDecision<T extends { authorization: string; reasonCode: string }>(
  decision: T,
): T {
  return decision.authorization === 'MANUAL_REVIEW' && decision.reasonCode === 'NO_SCHEDULE'
    ? { ...decision, authorization: 'ALLOWED' }
    : decision;
}

export async function evaluateWorkerAccess(
  manager: EntityManager,
  worker: WorkerEntity,
  siteId: string,
  _gateId: string,
  direction: 'IN' | 'OUT',
  at = new Date(),
  lock = false,
) {
  // Optional history reference; approval is not a Gate authorization prerequisite.
  const assignments = await manager.getRepository(WorkerSiteZoneAssignmentEntity).find({
    where: { workerId: worker.id, siteId },
    order: { validFrom: 'DESC', id: 'ASC' },
    ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
  });
  const assignment =
    assignments.find(
      (a) =>
        a.status === WorkerSiteZoneAssignmentStatus.APPROVED &&
        a.validFrom <= at &&
        a.validUntil &&
        a.validUntil > at,
    ) ?? null;
  const schedules = await manager.getRepository(WorkerScheduleEntity).find({
    where: { workerId: worker.id, siteId, isActive: true },
    ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
  });
  const shifts = await Promise.all(
    schedules.map((s) =>
      manager.getRepository(ShiftEntity).findOne({
        where: { id: s.shiftId, siteId },
        ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
      }),
    ),
  );
  let scheduleDataUnavailable = false;
  const assignedToday = shifts.some((shift, index) => {
    if (!shift || !schedules[index]) {
      scheduleDataUnavailable = true;
      return false;
    }
    try {
      scheduledShiftWindow(shift, schedules[index].workDate);
      return schedules[index].workDate === workDateAt(at, shift.timezone);
    } catch {
      scheduleDataUnavailable = true;
      return false;
    }
  });
  const scheduled =
    shifts.some((shift, index) => {
      if (!shift || !schedules[index]) return false;
      try {
        const window = scheduledShiftWindow(shift, schedules[index].workDate);
        return window.startsAt <= at && window.endsAt > at;
      } catch {
        return false;
      }
    }) ||
    (direction === 'IN' &&
      (await manager
        .getRepository(OvertimeRequestEntity)
        .createQueryBuilder('r')
        .innerJoin(
          WorkerScheduleEntity,
          's',
          's.id=r.schedule_id AND s.is_active=true AND s.shift_id=r.expected_shift_id',
        )
        .where(
          "r.site_id=:siteId AND r.worker_id=:workerId AND r.status='APPROVED' AND r.starts_at<=:at AND r.ends_at>:at",
          { siteId, workerId: worker.id, at },
        )
        .getExists()));
  const upcomingToday = shifts.some((shift, index) => {
    if (!shift || !schedules[index]) return false;
    try {
      return (
        schedules[index].workDate === workDateAt(at, shift.timezone) &&
        scheduledShiftWindow(shift, schedules[index].workDate).startsAt > at
      );
    } catch {
      return false;
    }
  });
  const scheduleStatus =
    direction === 'OUT'
      ? ('NOT_APPLICABLE' as const)
      : scheduled
        ? ('SCHEDULED' as const)
        : assignedToday
          ? upcomingToday
            ? ('OUTSIDE_SHIFT' as const)
            : ('SHIFTS_ENDED' as const)
          : ('NO_SCHEDULE' as const);
  // A trusted identity may always record departure, including after revocation or expiry.
  if (direction === 'OUT')
    return {
      assignment,
      scheduleStatus,
      decision: {
        authorization: 'ALLOWED',
        reasonCode: 'EXIT_RECORD_ONLY',
      } as GateAuthorizationDecision,
    };
  let reason: GateAuthorizationDecision['reasonCode'] | null = null;
  if (!worker.isActive) reason = 'WORKER_INACTIVE';
  else if (worker.siteId !== siteId) reason = 'SITE_MISMATCH';
  else if (!(await workerDocumentsAllowEntry(manager, worker.id, at)))
    reason = 'WORKER_DOCUMENTS_INVALID';
  else {
    const contractor = worker.contractorId
      ? await manager.getRepository(ContractorEntity).findOne({
          where: { id: worker.contractorId },
          ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
        })
      : null;
    if (!worker.contractorId || !contractor?.isActive) reason = 'CONTRACTOR_INACTIVE';
    else {
      // A Worker is already scoped to its Site/Contractor when the representative creates it.
      // Gate eligibility uses current participation, independently of legacy approval records.
      const participations = await manager.getRepository(ContractorSiteParticipationEntity).find({
        where: { siteId, contractorId: worker.contractorId, isActive: true },
        order: { validFrom: 'DESC', id: 'ASC' },
        ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
      });
      if (
        !participations.some(
          (p) =>
            p.isActive &&
            p.siteId === siteId &&
            p.contractorId === worker.contractorId &&
            p.validFrom <= at &&
            (!p.validUntil || p.validUntil > at),
        )
      )
        reason = 'CONTRACTOR_SITE_PARTICIPATION_INVALID';
    }
  }
  if (!reason && scheduleStatus === 'NO_SCHEDULE')
    reason = scheduleDataUnavailable ? 'AUTHORIZATION_DATA_UNAVAILABLE' : 'NO_SCHEDULE';
  return {
    assignment,
    scheduleStatus,
    decision: {
      authorization:
        reason === 'AUTHORIZATION_DATA_UNAVAILABLE' || reason === 'NO_SCHEDULE'
          ? 'MANUAL_REVIEW'
          : reason
            ? 'DENIED'
            : 'ALLOWED',
      reasonCode: reason ?? 'VALID_ASSIGNMENT',
    } as GateAuthorizationDecision,
  };
}
