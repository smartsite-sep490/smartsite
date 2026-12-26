import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import dataSource from '../support/test-data-source.js';
import { WorkerPassagePurpose1797120000000 } from '../../src/database/migrations/1797120000000-WorkerPassagePurpose.js';
import { attendanceGateAbsenceContext } from '../../src/modules/workforce/attendance/attendance-gate-review.js';
import { seedGateFixture, cleanupGateFixture, testGateId } from '../support/gate-fixture.js';
import { cleanupSiteAccess } from '../support/cleanup-site-access.js';
import { approvedWorkerDocuments } from '../support/approved-worker-documents.js';
import { createTestConfig } from '../support/config.js';
import { QrAccessService } from '../../src/modules/workforce/access/qr-access.service.js';
import { AttendanceReportsService } from '../../src/modules/workforce/attendance/attendance-reports.service.js';
import { evaluateWorkerAccess } from '../../src/modules/workforce/access/worker-access-evaluation.js';
import {
  SiteEntity,
  UserEntity,
  UserRole,
  UserRoleAssignmentEntity,
  WorkerEntity,
  ContractorEntity,
  ContractorSiteParticipationEntity,
  ContractorRepresentativeAssignmentEntity,
  ShiftEntity,
  ScheduleVersionEntity,
  WorkerScheduleEntity,
  AccessAttemptEntity,
  GateEventEntity,
  AttendanceSessionEntity,
  AttendanceEventEntity,
  AttendanceDayEntity,
  WorkerDocumentEntity,
} from '../../src/database/entities/index.js';

test('non-work Face and QR confirmations retain scoped Gate history without creating attendance or reusing purpose', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2030-01-15T12:00:00Z') });
  await dataSource.initialize();
  await dataSource.runMigrations();
  const siteId = randomUUID(),
    contractorId = randomUUID(),
    workerId = randomUUID();
  const securityId = randomUUID(),
    repId = randomUUID(),
    workerUserId = randomUUID(),
    otherId = randomUUID();
  const userIds = [securityId, repId, workerUserId, otherId];
  const actor = (id: string, role: UserRole) => ({
    id,
    mustChangePassword: false,
    roleAssignments: [{ siteId, role }],
  });
  const security = actor(securityId, UserRole.SECURITY_OFFICER);
  const rep = actor(repId, UserRole.CONTRACTOR_REPRESENTATIVE);
  const service = new QrAccessService(dataSource, undefined, undefined, createTestConfig());
  const reports = new AttendanceReportsService(dataSource);
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const startHour = now.getUTCHours() >= 18 && now.getUTCHours() < 20 ? '00' : '18';
  const startsAt = new Date(`${date}T${startHour}:00:00Z`);
  const endsAt = new Date(+startsAt + 2 * 3600000);
  try {
    assert.deepEqual(
      (await dataSource.driver.createSchemaBuilder().log()).upQueries.map((q) => q.query),
      [],
    );
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await new WorkerPassagePurpose1797120000000().down(runner);
      await new WorkerPassagePurpose1797120000000().up(runner);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
    await dataSource
      .getRepository(SiteEntity)
      .save({ id: siteId, code: siteId, name: 'Synthetic purpose site' });
    await seedGateFixture(dataSource, siteId);
    for (const id of userIds)
      await dataSource.getRepository(UserEntity).save({
        id,
        username: id,
        displayName: 'Synthetic operator',
        passwordHash: 'synthetic',
        isActive: true,
        mustChangePassword: false,
      });
    for (const [userId, role] of [
      [securityId, UserRole.SECURITY_OFFICER],
      [repId, UserRole.CONTRACTOR_REPRESENTATIVE],
      [workerUserId, UserRole.WORKER],
      [otherId, UserRole.CONTRACTOR_REPRESENTATIVE],
    ] as const)
      await dataSource
        .getRepository(UserRoleAssignmentEntity)
        .save({ id: randomUUID(), userId, siteId, role });
    await dataSource
      .getRepository(ContractorEntity)
      .save({ id: contractorId, code: contractorId, name: 'Synthetic contractor', isActive: true });
    await dataSource.getRepository(ContractorSiteParticipationEntity).save({
      id: randomUUID(),
      contractorId,
      siteId,
      isActive: true,
      validFrom: new Date('2020-01-01Z'),
      validUntil: null,
    });
    await dataSource
      .getRepository(ContractorRepresentativeAssignmentEntity)
      .save({ id: randomUUID(), userId: repId, contractorId, siteId });
    await dataSource.getRepository(WorkerEntity).save({
      id: workerId,
      siteId,
      contractorId,
      userId: workerUserId,
      externalId: workerId,
      displayName: 'Synthetic worker',
      isActive: true,
    });
    await approvedWorkerDocuments(dataSource, [workerId], repId);
    const shiftId = randomUUID(),
      versionId = randomUUID();
    await dataSource
      .getRepository(ShiftEntity)
      .save({ id: shiftId, siteId, name: 'Evening', startsAt, endsAt, timezone: 'UTC' });
    await dataSource
      .getRepository(ScheduleVersionEntity)
      .save({ id: versionId, siteId, version: 1, effectiveFrom: new Date('2020-01-01Z') });
    await dataSource.getRepository(WorkerScheduleEntity).save({
      id: randomUUID(),
      siteId,
      workerId,
      shiftId,
      scheduleVersionId: versionId,
      workDate: date,
      isActive: true,
    });
    const attempt = (direction: 'IN' | 'OUT', method: 'FACE' | 'QR' = 'FACE') => {
      t.mock.timers.tick(1000);
      return dataSource.transaction((m) =>
        service.recordAttempt(m, {
          actor: security,
          siteId,
          gateId: testGateId,
          workerId,
          direction,
          method,
          identityStatus: 'MATCHED',
          authorization: 'ALLOWED',
          reasonCode: 'VALID_ASSIGNMENT',
          scheduleStatus: 'OUTSIDE_SHIFT',
        }),
      );
    };
    const first = await attempt('IN');
    await assert.rejects(
      service.confirmPassage(security, siteId, first.id, { idempotencyKey: randomUUID() }),
      /purpose/,
    );
    await assert.rejects(
      service.confirmPassage(security, siteId, first.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'OTHER',
      }),
      /reason/,
    );
    await assert.rejects(
      service.confirmPassage(rep, siteId, first.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'OTHER',
        reviewNote: 'Collect belongings',
      }),
    );
    const command = {
      idempotencyKey: randomUUID(),
      passagePurpose: 'OTHER' as const,
      reviewNote: 'Collect belongings',
    };
    const entries = await Promise.all([
      service.confirmPassage(security, siteId, first.id, command),
      service.confirmPassage(security, siteId, first.id, command),
    ]);
    assert.equal(entries[0].id, entries[1].id);
    assert.equal(entries[0].passagePurpose, 'OTHER');
    await assert.rejects(
      service.confirmPassage(security, siteId, first.id, { ...command, passagePurpose: 'WORK' }),
      /different/,
    );
    await assert.rejects(
      service.confirmPassage(security, siteId, first.id, {
        ...command,
        reviewNote: 'Changed reason',
      }),
      /different/,
    );
    assert.equal(await dataSource.getRepository(AttendanceEventEntity).countBy({ workerId }), 0);
    assert.equal(await dataSource.getRepository(AttendanceSessionEntity).countBy({ workerId }), 0);
    assert.equal(await dataSource.getRepository(AttendanceDayEntity).countBy({ workerId }), 0);
    const query = { workerId, fromDate: date, toDate: date, timezone: 'UTC' };
    const payrollBefore = await reports.list(rep, siteId, { ...query, includeDaily: true });
    assert.equal(payrollBefore.items[0]!.todayFirstCheckInAt, null);
    assert.equal(payrollBefore.items[0]!.totalMinutes, 0);
    const open = await reports.nonWorkPassages(rep, siteId, query);
    assert.equal(open.total, 1);
    assert.equal(open.items[0]!.exitedAt, null);
    assert.equal(open.items[0]!.reason, 'Collect belongings');
    assert.equal(open.items[0]!.confirmedByName, 'Synthetic operator');
    await assert.rejects(
      reports.nonWorkPassages(actor(otherId, UserRole.CONTRACTOR_REPRESENTATIVE), siteId, query),
    );
    await assert.rejects(reports.nonWorkPassages(rep, randomUUID(), query));
    const second = await attempt('IN');
    await assert.rejects(
      service.confirmPassage(security, siteId, second.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'WORK',
      }),
      /Record OUT/,
    );
    // Exit inherits OTHER, even after the scheduled shift starts; it cannot become work evidence.
    await dataSource
      .getRepository(ShiftEntity)
      .update(shiftId, { startsAt: new Date(+now - 60000), endsAt: new Date(+now + 3600000) });
    const exit = await attempt('OUT', 'QR');
    const outCommand = { idempotencyKey: randomUUID() };
    const out = await service.confirmPassage(security, siteId, exit.id, outCommand);
    assert.equal(out.passagePurpose, 'OTHER');
    assert.equal(out.entryEventId, entries[0].id);
    const schedule = await dataSource
      .getRepository(WorkerScheduleEntity)
      .findOneByOrFail({ workerId });
    const review = await attendanceGateAbsenceContext(dataSource.manager, {
      id: randomUUID(),
      siteId,
      workerId,
      scheduleId: schedule.id,
      workDate: date,
      timezone: 'UTC',
      startsAt: new Date(+now - 60000),
      endsAt: new Date(+now + 3600000),
      zoneAttendanceRequirement: {
        version: 1,
        required: true,
        teamId: randomUUID(),
        membershipId: randomUUID(),
        zoneId: randomUUID(),
      },
    } as AttendanceDayEntity);
    assert.equal(review?.gateEventCount, 0);
    assert.equal(review?.noEvidence, true);
    assert.equal((await service.confirmPassage(security, siteId, exit.id, outCommand)).id, out.id);
    const history = await reports.nonWorkPassages(rep, siteId, query);
    assert.ok(history.items[0]!.exitedAt);
    assert.equal(await dataSource.getRepository(AttendanceDayEntity).countBy({ workerId }), 0);
    await assert.rejects(
      dataSource.transaction(async (manager) => {
        await new WorkerPassagePurpose1797120000000().down(manager.queryRunner!);
      }),
      /history must be preserved/,
    );
    await dataSource.getRepository(WorkerScheduleEntity).update({ workerId }, { isActive: false });
    const noSchedule = await attempt('IN');
    await assert.rejects(
      service.confirmPassage(security, siteId, noSchedule.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'WORK',
      }),
      /no assigned shift/i,
    );
    const visit = await service.manualWorker(security, siteId, testGateId, {
      requestId: randomUUID(),
      workerId,
      direction: 'IN',
      identityConfirmed: true,
      reviewNote: 'Verified identity at the gate',
    });
    assert.equal(visit.status, 'PENDING');
    assert.equal(visit.scheduleStatus, 'NO_SCHEDULE');
    // OTHER never bypasses document or Contractor-site eligibility.
    const confirmOther = () =>
      service.confirmPassage(security, siteId, visit.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'OTHER',
        reviewNote: 'Collect belongings',
      });
    await dataSource
      .getRepository(WorkerDocumentEntity)
      .update({ workerId }, { status: 'REJECTED' });
    await assert.rejects(confirmOther(), /permission changed/i);
    await dataSource
      .getRepository(WorkerDocumentEntity)
      .update({ workerId }, { status: 'APPROVED' });
    await dataSource
      .getRepository(ContractorSiteParticipationEntity)
      .update({ contractorId, siteId }, { isActive: false });
    await assert.rejects(confirmOther(), /permission changed/i);
    await dataSource
      .getRepository(ContractorSiteParticipationEntity)
      .update({ contractorId, siteId }, { isActive: true });
    await dataSource.getRepository(WorkerEntity).update(workerId, { isActive: false });
    await assert.rejects(
      service.confirmPassage(security, siteId, visit.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'OTHER',
        reviewNote: 'Collect belongings',
      }),
      /permission changed/i,
    );
    await dataSource.getRepository(WorkerEntity).update(workerId, { isActive: true });
    await assert.rejects(
      service.confirmPassage(security, siteId, visit.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'OTHER',
        reviewNote: '  abc  ',
      }),
      /reason/,
    );
    const personal = await service.confirmPassage(security, siteId, visit.id, {
      idempotencyKey: randomUUID(),
      passagePurpose: 'OTHER',
      reviewNote: 'Collect belongings',
    });
    assert.equal(personal.passagePurpose, 'OTHER');
    const checkout = await attempt('OUT', 'QR');
    const closed = await service.confirmPassage(security, siteId, checkout.id, {
      idempotencyKey: randomUUID(),
    });
    assert.equal(closed.entryEventId, personal.id);
    assert.equal(closed.passagePurpose, 'OTHER');
    assert.equal(await dataSource.getRepository(AttendanceEventEntity).countBy({ workerId }), 0);
    assert.equal(await dataSource.getRepository(AttendanceSessionEntity).countBy({ workerId }), 0);
    assert.equal(await dataSource.getRepository(AttendanceDayEntity).countBy({ workerId }), 0);
    await dataSource.getRepository(WorkerScheduleEntity).update({ workerId }, { isActive: true });
    await dataSource.getRepository(ShiftEntity).update(shiftId, { startsAt, endsAt });
    const work = await attempt('IN');
    const workEntry = await service.confirmPassage(security, siteId, work.id, {
      idempotencyKey: randomUUID(),
      passagePurpose: 'WORK',
    });
    assert.equal(workEntry.passagePurpose, 'WORK');
    assert.equal(await dataSource.getRepository(AttendanceSessionEntity).countBy({ workerId }), 1);
    assert.equal(await dataSource.getRepository(AttendanceEventEntity).countBy({ workerId }), 1);
    assert.equal((await reports.nonWorkPassages(rep, siteId, query)).total, 2);
    const workOut = await attempt('OUT');
    await service.confirmPassage(security, siteId, workOut.id, { idempotencyKey: randomUUID() });
    await dataSource
      .getRepository(ShiftEntity)
      .update(shiftId, { startsAt: new Date(+now - 60000), endsAt: new Date(+now + 3600000) });
    const scheduled = await attempt('IN');
    const withNote = {
      idempotencyKey: randomUUID(),
      passagePurpose: 'WORK' as const,
      reviewNote: 'Optional operator context',
    };
    const noted = await service.confirmPassage(security, siteId, scheduled.id, withNote);
    assert.equal(
      (await service.confirmPassage(security, siteId, scheduled.id, withNote)).id,
      noted.id,
    );
    // An unfinished session from an expired shift must not absorb a new waiting entry.
    await dataSource.getRepository(ShiftEntity).update(shiftId, {
      startsAt: new Date(+now - 120000),
      endsAt: new Date(+now - 60000),
    });
    await dataSource.getRepository(AttendanceDayEntity).update(
      { workerId },
      {
        startsAt: new Date(+now - 120000),
        endsAt: new Date(+now - 60000),
      },
    );
    const nextShiftId = randomUUID(),
      nextScheduleId = randomUUID();
    await dataSource.getRepository(ShiftEntity).save({
      id: nextShiftId,
      siteId,
      name: 'Next shift',
      timezone: 'UTC',
      startsAt: new Date(+now + 60000),
      endsAt: new Date(+now + 3600000),
    });
    await dataSource.getRepository(WorkerScheduleEntity).save({
      id: nextScheduleId,
      siteId,
      workerId,
      shiftId: nextShiftId,
      scheduleVersionId: versionId,
      workDate: date,
      isActive: true,
    });
    const waiting = await attempt('IN');
    await service.confirmPassage(security, siteId, waiting.id, {
      idempotencyKey: randomUUID(),
      passagePurpose: 'WORK',
      separatePassage: true,
      reviewNote: 'Verified new physical passage',
    });
    const nextDay = await dataSource
      .getRepository(AttendanceDayEntity)
      .findOneByOrFail({ scheduleId: nextScheduleId });
    const nextSessions = await dataSource
      .getRepository(AttendanceSessionEntity)
      .findBy({ dayId: nextDay.id });
    assert.equal(nextSessions.length, 1);
    assert.ok(nextSessions[0]!.effectiveInAt);
    assert.equal(nextDay.regularMinutes, 0);
    const oldSessions = await dataSource
      .getRepository(AttendanceSessionEntity)
      .findBy({ shiftAssignmentId: schedule.id });
    assert.ok(oldSessions.some((s) => s.effectiveInAt && !s.effectiveOutAt));
    const waitingOut = await attempt('OUT');
    await service.confirmPassage(security, siteId, waitingOut.id, { idempotencyKey: randomUUID() });
    await dataSource.getRepository(ShiftEntity).update(nextShiftId, {
      startsAt: new Date(+now - 120000),
      endsAt: new Date(+now - 60000),
    });
    const worker = await dataSource.getRepository(WorkerEntity).findOneByOrFail({ id: workerId });
    assert.equal(
      (await evaluateWorkerAccess(dataSource.manager, worker, siteId, testGateId, 'IN', now))
        .scheduleStatus,
      'SHIFTS_ENDED',
    );
    const ended = await attempt('IN');
    const beforeEnded = await dataSource.getRepository(AttendanceEventEntity).countBy({ workerId });
    await assert.rejects(
      service.confirmPassage(security, siteId, ended.id, {
        idempotencyKey: randomUUID(),
        passagePurpose: 'WORK',
      }),
      /No remaining shift/,
    );
    const otherAfterEnd = await service.confirmPassage(security, siteId, ended.id, {
      idempotencyKey: randomUUID(),
      passagePurpose: 'OTHER',
      reviewNote: 'Collect belongings after shift',
    });
    assert.equal(otherAfterEnd.passagePurpose, 'OTHER');
    assert.equal(
      await dataSource.getRepository(AttendanceEventEntity).countBy({ workerId }),
      beforeEnded,
    );
    await assert.rejects(
      dataSource
        .getRepository(AccessAttemptEntity)
        .update(first.id, { passagePurpose: 'INVALID' as 'WORK' }),
      /ck_attempt_purpose/,
    );
    await assert.rejects(
      dataSource.getRepository(GateEventEntity).save({
        ...out,
        id: randomUUID(),
        accessAttemptId: randomUUID(),
        idempotencyKey: randomUUID(),
      }),
    );
  } finally {
    await cleanupSiteAccess(dataSource, [siteId]);
    await dataSource.query('DELETE FROM worker_schedule WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM shift WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM schedule_version WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM worker WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM contractor_representative_assignment WHERE site_id=$1', [
      siteId,
    ]);
    await dataSource.query('DELETE FROM contractor_site_participation WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM contractor WHERE id=$1', [contractorId]);
    await cleanupGateFixture(dataSource, [siteId]);
    await dataSource.query('DELETE FROM app_user WHERE id=ANY($1)', [userIds]);
    await dataSource.query('DELETE FROM site WHERE id=$1', [siteId]);
    await dataSource.destroy();
  }
});
