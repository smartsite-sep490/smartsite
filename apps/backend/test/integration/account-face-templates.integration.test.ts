import { seedGateFixture, cleanupGateFixture, sourceForGate } from '../support/gate-fixture.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { FaceEnrollmentService } from '../../src/modules/workforce/identity/face-enrollment.service.js';
import { FaceEnrollmentController } from '../../src/modules/workforce/identity/face-enrollment.controller.js';
import { FaceGateService } from '../../src/modules/workforce/access/face-gate.service.js';
import { GateAccessLogsService } from '../../src/modules/workforce/access/gate-access-logs.service.js';
import { ContractorOperationsService } from '../../src/modules/workforce/directory/contractor-operations.service.js';
import { WorkforceConfigurationService } from '../../src/modules/workforce/directory/workforce-configuration.service.js';
import {
  FaceProfileEntity,
  UserEntity,
  UserRoleAssignmentEntity,
  UserRole,
  SiteEntity,
  WorkerEntity,
  ContractorEntity,
  ContractorSiteParticipationEntity,
  WorkerSiteZoneAssignmentEntity,
  GateAccessLogEntity,
  ContractorRepresentativeGrantEntity,
} from '../../src/database/entities/index.js';
import type { FaceVerificationInput } from '../../src/modules/workforce/identity/face-enrollment.adapter.js';
import type { FaceVerificationTechnicalOutcome } from '@smartsite/contracts';
import dataSource from '../support/test-data-source.js';
import { cleanupSiteAccess } from '../support/cleanup-site-access.js';
import { assignTestShift } from '../support/assigned-shift.js';
import { approvedWorkerDocuments } from '../support/approved-worker-documents.js';

after(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

test('account linking, encrypted DB enrollment, scoped matching and revocation', async () => {
  await dataSource.initialize();
  const siteId = randomUUID();
  const otherSiteId = randomUUID();
  const accountId = randomUUID();
  const actorId = randomUUID();
  const workerId = randomUUID();
  const secondWorkerId = randomUUID();
  const contractorId = randomUUID();
  const participationId = randomUUID();
  const actor = {
    id: actorId,
    mustChangePassword: false,
    roleAssignments: [
      UserRole.CONTRACTOR_REPRESENTATIVE,
      UserRole.SECURITY_OFFICER,
      UserRole.SITE_MANAGER,
    ].map((role) => ({ role, siteId })),
  };
  const cipher = 'gAAAA' + 'a'.repeat(150) + '=='; // synthetic ciphertext; no real biometric data
  let reference = '';
  let verification: FaceVerificationInput | undefined;
  let technicalStatus: FaceVerificationTechnicalOutcome = 'MATCHED';
  const adapter = {
    async assessSampleQuality() {
      return { status: 'ACCEPTED' as const };
    },
    async submitSample(input: { sampleIndex: number }) {
      return { acceptedSampleCount: input.sampleIndex };
    },
    async completeEnrollment(sessionId: string) {
      reference = `fp_${sessionId.replaceAll('-', '')}`;
      return {
        profileReference: reference,
        modelVersion: 'synthetic-v1',
        encryptedTemplate: cipher,
      };
    },
    async verify(input: FaceVerificationInput) {
      if (input.gatePresenceSession) {
        verification = input;
        return { status: 'UNKNOWN' as const, reasonCode: 'FACE_PRESENCE_NEW' };
      }
      verification = input;
      if (technicalStatus !== 'MATCHED') return { status: technicalStatus };
      return {
        status: 'MATCHED' as const,
        candidateProfileReference: reference,
        modelVersion: 'synthetic-v1',
        scoreBand: 'HIGH' as const,
      };
    },
  };
  try {
    for (const id of [siteId, otherSiteId])
      await dataSource.getRepository(SiteEntity).save({ id, code: id, name: 'Synthetic site' });
    await seedGateFixture(dataSource, siteId);
    await seedGateFixture(dataSource, otherSiteId, true);
    for (const id of [accountId, actorId])
      await dataSource.getRepository(UserEntity).save({
        id,
        username: id,
        displayName: 'Synthetic user',
        passwordHash: 'synthetic-not-a-login-hash',
        isActive: true,
        mustChangePassword: false,
      });
    await dataSource
      .getRepository(UserRoleAssignmentEntity)
      .save({ id: randomUUID(), userId: accountId, role: UserRole.WORKER, siteId });
    await dataSource
      .getRepository(ContractorEntity)
      .save({ id: contractorId, code: contractorId, name: 'Synthetic contractor', isActive: true });
    await dataSource.getRepository(ContractorSiteParticipationEntity).save({
      id: participationId,
      contractorId,
      siteId,
      validFrom: new Date(Date.now() - 60_000),
      validUntil: null,
      isActive: true,
    });
    await dataSource
      .getRepository(ContractorRepresentativeGrantEntity)
      .save({ id: randomUUID(), contractorId, userId: actorId });
    for (const id of [workerId, secondWorkerId])
      await dataSource.getRepository(WorkerEntity).save({
        id,
        siteId,
        contractorId,
        externalId: id,
        displayName: 'Synthetic worker',
        isActive: true,
      });
    const workforce = new WorkforceConfigurationService(dataSource);
    const prepared = await Promise.all([
      workforce.forAccount(siteId, { userId: accountId }),
      workforce.forAccount(siteId, { userId: accountId }),
    ]);
    assert.equal(prepared[0]!.id, prepared[1]!.id);
    assert.equal(prepared[0]!.userId, accountId);
    await dataSource.getRepository(WorkerEntity).delete(prepared[0]!.id);
    await assert.rejects(workforce.forAccount(siteId, { userId: randomUUID() }));
    const enrollment = new FaceEnrollmentService(
      dataSource,
      new ContractorOperationsService(dataSource),
      adapter,
    );
    const unlinkedSession = await enrollment.start(actor, secondWorkerId, {
      consentVersion: 'synthetic-v1',
    });
    assert.equal(unlinkedSession.consentedAt, null);
    const sample = { mimetype: 'image/jpeg', buffer: Buffer.from('synthetic-jpeg'), size: 14 };
    await assert.rejects(
      enrollment.submitSample(actor, unlinkedSession.id, sample),
      /confirm consent/,
    );
    await assert.rejects(
      enrollment.confirmConsent(unlinkedSession.id, {
        consentToken: 'f'.repeat(64),
        workerConfirmed: true,
      }),
    );
    await enrollment.confirmConsent(unlinkedSession.id, {
      consentToken: unlinkedSession.consentToken,
      workerConfirmed: true,
    });
    for (let i = 0; i < 3; i++) await enrollment.submitSample(actor, unlinkedSession.id, sample);
    const unlinkedProfile = await enrollment.complete(actor, unlinkedSession.id);
    assert.equal(unlinkedProfile.userId, null);
    await enrollment.revokeProfile(actor, secondWorkerId, true);
    assert.equal((await enrollment.getProfile(actor, secondWorkerId)).status, 'DELETED');
    const cancelledSession = await enrollment.start(actor, secondWorkerId, {
      consentVersion: 'synthetic-v2',
    });
    await enrollment.cancel(actor, cancelledSession.id);
    await assert.rejects(
      enrollment.confirmConsent(cancelledSession.id, {
        consentToken: cancelledSession.consentToken,
        workerConfirmed: true,
      }),
      /unavailable/,
    );
    const renewedSession = await enrollment.start(actor, secondWorkerId, {
      consentVersion: 'synthetic-v2',
    });
    await enrollment.confirmConsent(renewedSession.id, {
      consentToken: renewedSession.consentToken,
      workerConfirmed: true,
    });
    for (let i = 0; i < 3; i++) await enrollment.submitSample(actor, renewedSession.id, sample);
    const renewedProfile = await enrollment.complete(actor, renewedSession.id);
    assert.notEqual(renewedProfile.id, unlinkedProfile.id);
    assert.equal((await enrollment.getProfile(actor, secondWorkerId)).id, renewedProfile.id);
    assert.equal(
      (
        await dataSource
          .getRepository(FaceProfileEntity)
          .findOneByOrFail({ id: unlinkedProfile.id })
      ).status,
      'DELETED',
    );
    assert.equal(
      await dataSource
        .getRepository(FaceProfileEntity)
        .countBy({ workerId: secondWorkerId, status: renewedProfile.status }),
      1,
    );
    await enrollment.revokeProfile(actor, secondWorkerId, true);
    await assert.rejects(workforce.linkAccount(otherSiteId, workerId, { userId: accountId }));
    await assert.rejects(
      workforce.linkAccount(siteId, workerId, { userId: actorId }),
      /account assigned/,
    );
    await workforce.linkAccount(siteId, workerId, { userId: accountId });
    assert.equal((await workforce.forAccount(siteId, { userId: accountId })).id, workerId);
    await assert.rejects(workforce.forAccount(otherSiteId, { userId: accountId }));
    await workforce.linkAccount(siteId, workerId, { userId: accountId }); // idempotent
    await assert.rejects(workforce.linkAccount(siteId, secondWorkerId, { userId: accountId }));
    const session = await enrollment.start(actor, workerId, { consentVersion: 'synthetic-v1' });
    await enrollment.confirmConsent(session.id, {
      consentToken: session.consentToken,
      workerConfirmed: true,
    });
    const frame = { mimetype: 'image/jpeg', buffer: Buffer.from('synthetic-jpeg'), size: 14 };
    for (let index = 0; index < 3; index++) await enrollment.submitSample(actor, session.id, frame);
    const profile = await enrollment.complete(actor, session.id);
    assert.equal(profile.userId, accountId);
    const response = await new FaceEnrollmentController(enrollment).getProfile(
      { user: actor } as never,
      workerId,
    );
    assert.equal(response.userId, accountId);
    assert.equal('encryptedTemplate' in response, false);
    assert.equal(
      profile.profileReferenceHash,
      createHash('sha256').update(reference).digest('hex'),
    );
    const stored = await dataSource
      .getRepository(FaceProfileEntity)
      .createQueryBuilder('profile')
      .addSelect('profile.encryptedTemplate')
      .where('profile.id = :id', { id: profile.id })
      .getOneOrFail();
    assert.equal(stored.encryptedTemplate, cipher);
    const publicLoad = await dataSource
      .getRepository(FaceProfileEntity)
      .findOneByOrFail({ id: profile.id });
    assert.equal(publicLoad.encryptedTemplate, undefined);
    const gate = new FaceGateService(dataSource, adapter);
    await assert.rejects(
      gate.verify(
        { ...actor, roleAssignments: [{ role: UserRole.SECURITY_OFFICER, siteId: otherSiteId }] },
        siteId,
        'a1000000-0000-4000-8000-000000000001',
        frame,
        'IN',
        sourceForGate('a1000000-0000-4000-8000-000000000001'),
      ),
    );
    const matched = await gate.verify(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      frame,
      'IN',
      sourceForGate('a1000000-0000-4000-8000-000000000001'),
    );
    assert.equal(verification?.templates?.length, 1);
    assert.equal(matched.worker?.userId, accountId);
    assert.notEqual(matched.decision.authorization, 'ALLOWED'); // account is not permission
    assert.equal(matched.log?.workerId, workerId);
    await approvedWorkerDocuments(dataSource, [workerId], actorId);
    const pendingNoShift = await gate.verify(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      frame,
      'IN',
      sourceForGate('a1000000-0000-4000-8000-000000000001'),
    );
    assert.equal(pendingNoShift.decision.authorization, 'MANUAL_REVIEW');
    assert.equal(pendingNoShift.decision.reasonCode, 'NO_SCHEDULE');
    assert.equal(pendingNoShift.decision.qrFallbackAllowed, false);
    assert.equal(pendingNoShift.attempt?.status, 'PENDING');
    await assignTestShift(dataSource, siteId, workerId);
    const entry = await gate.verify(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      frame,
      'IN',
    );
    assert.equal(entry.decision.authorization, 'ALLOWED');
    assert.equal(entry.worker?.scheduleStatus, 'SCHEDULED');
    assert.equal(
      await dataSource.getRepository(WorkerSiteZoneAssignmentEntity).countBy({ workerId }),
      0,
    );
    const allowed = await gate.verify(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      frame,
      'OUT',
      sourceForGate('a1000000-0000-4000-8000-000000000001'),
    );
    assert.equal(allowed.decision.authorization, 'ALLOWED');
    assert.equal(allowed.log?.direction, 'OUT');
    assert.equal(allowed.log?.userId, accountId);
    const savedLog = await dataSource
      .getRepository(GateAccessLogEntity)
      .findOneByOrFail({ id: allowed.log!.id });
    assert.equal(savedLog.decision.authorization, 'ALLOWED');
    const afterRestart = await new FaceGateService(dataSource, adapter).listLogs(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
    );
    assert.ok(afterRestart.items.some((log) => log.id === allowed.log?.id));
    const history = new GateAccessLogsService(dataSource);
    const pageOne = await history.list(actor, siteId, 'a1000000-0000-4000-8000-000000000001', {
      offset: 0,
      limit: 1,
    });
    const pageTwo = await history.list(actor, siteId, 'a1000000-0000-4000-8000-000000000001', {
      offset: 1,
      limit: 1,
    });
    assert.equal(pageOne.items.length, 1);
    assert.equal(pageOne.hasMore, true);
    assert.equal(pageTwo.items.length, 1);
    assert.notEqual(pageOne.items[0]!.id, pageTwo.items[0]!.id);
    assert.equal(pageOne.items[0]!.id, afterRestart.items[0]!.id);
    for (const roleAssignments of [
      [],
      [{ role: UserRole.WORKER, siteId }],
      [{ role: UserRole.SECURITY_OFFICER, siteId: otherSiteId }],
    ]) {
      await assert.rejects(
        history.list({ ...actor, roleAssignments }, siteId, 'a1000000-0000-4000-8000-000000000001'),
        /Gate operator access is required/,
      );
    }
    await assert.rejects(
      history.list(
        { ...actor, mustChangePassword: true },
        siteId,
        'a1000000-0000-4000-8000-000000000001',
      ),
      /Gate operator access is required/,
    );
    const managerHistory = await history.list(
      { ...actor, roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId }] },
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      { offset: 0, limit: 1 },
    );
    assert.equal(managerHistory.items[0]!.id, pageOne.items[0]!.id);
    const countBeforeUnknown = await dataSource
      .getRepository(GateAccessLogEntity)
      .countBy({ siteId });
    const presenceSessionId = randomUUID();
    const presence = await gate.observe(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      presenceSessionId,
      frame,
      sourceForGate('a1000000-0000-4000-8000-000000000001'),
    );
    assert.equal(presence.state, 'NEW_FACE');
    assert.deepEqual(verification?.templates, []);
    assert.match(verification?.gatePresenceSession ?? '', /^[a-f0-9]{64}$/);
    const presenceScope = verification?.gatePresenceSession;
    await gate.observe(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000002',
      presenceSessionId,
      frame,
      sourceForGate('a1000000-0000-4000-8000-000000000002'),
    );
    assert.notEqual(verification?.gatePresenceSession, presenceScope);
    await assert.rejects(
      gate.observe(
        { ...actor, roleAssignments: [{ role: UserRole.WORKER, siteId }] },
        siteId,
        'a1000000-0000-4000-8000-000000000001',
        presenceSessionId,
        frame,
        sourceForGate('a1000000-0000-4000-8000-000000000001'),
      ),
    );
    assert.equal(
      await dataSource.getRepository(GateAccessLogEntity).countBy({ siteId }),
      countBeforeUnknown,
    );
    for (const status of [
      'UNKNOWN',
      'LOW_CONFIDENCE',
      'QUALITY_FAILED',
      'AI_UNAVAILABLE',
    ] as const) {
      technicalStatus = status;
      const unknown = await gate.verify(
        actor,
        siteId,
        'a1000000-0000-4000-8000-000000000001',
        frame,
        'IN',
        sourceForGate('a1000000-0000-4000-8000-000000000001'),
      );
      assert.equal(unknown.worker, undefined);
      assert.equal(unknown.log, undefined);
      assert.equal(
        await dataSource.getRepository(GateAccessLogEntity).countBy({ siteId }),
        countBeforeUnknown,
      );
    }
    technicalStatus = 'MATCHED';
    await assert.rejects(
      gate.verify(
        { ...actor, id: randomUUID() },
        siteId,
        'a1000000-0000-4000-8000-000000000001',
        frame,
        'IN',
        sourceForGate('a1000000-0000-4000-8000-000000000001'),
      ),
    ); // cannot acknowledge ALLOWED when audit persistence fails
    assert.equal(
      (
        await gate.verify(
          actor,
          siteId,
          'a1000000-0000-4000-8000-000000000002',
          frame,
          'IN',
          sourceForGate('a1000000-0000-4000-8000-000000000002'),
        )
      ).decision.authorization,
      'ALLOWED',
    );
    await assert.rejects(
      gate.listLogs(
        { ...actor, roleAssignments: [{ role: UserRole.WORKER, siteId }] },
        siteId,
        'a1000000-0000-4000-8000-000000000001',
      ),
    );
    await assert.rejects(
      gate.listLogs(
        { ...actor, roleAssignments: [{ role: UserRole.SECURITY_OFFICER, siteId: otherSiteId }] },
        siteId,
        'a1000000-0000-4000-8000-000000000001',
      ),
    );
    await assert.rejects(
      gate.verify(
        actor,
        siteId,
        'a1000000-0000-4000-8000-000000000001',
        frame,
        'INVALID' as 'IN',
        sourceForGate('a1000000-0000-4000-8000-000000000001'),
      ),
    );
    for (const gateId of [
      'a1000000-0000-4000-8000-000000000001',
      'a1000000-0000-4000-8000-000000000002',
      'a1000000-0000-4000-8000-000000000003',
    ]) {
      assert.equal(
        (await gate.verify(actor, siteId, gateId, frame, 'IN', sourceForGate(gateId))).decision
          .authorization,
        'ALLOWED',
      );
    }
    await gate.verify(
      { ...actor, roleAssignments: [{ role: UserRole.SECURITY_OFFICER, siteId: otherSiteId }] },
      otherSiteId,
      'a2000000-0000-4000-8000-000000000001',
      frame,
      'IN',
      sourceForGate('a2000000-0000-4000-8000-000000000001'),
    );
    assert.equal(verification?.templates?.length, 0);
    await dataSource.getRepository(UserEntity).update(accountId, { isActive: false });
    await assert.rejects(workforce.forAccount(siteId, { userId: accountId }));
    const disabled = await gate.verify(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      frame,
      'IN',
      sourceForGate('a1000000-0000-4000-8000-000000000001'),
    );
    assert.equal(verification?.templates?.length, 1);
    assert.equal(disabled.worker?.id, workerId); // Worker identity is independent of the login account
    await dataSource.getRepository(UserEntity).update(accountId, { isActive: true });
    await enrollment.revokeProfile(actor, workerId);
    const revoked = await dataSource
      .getRepository(FaceProfileEntity)
      .createQueryBuilder('profile')
      .addSelect('profile.encryptedTemplate')
      .where('profile.id = :id', { id: profile.id })
      .getOneOrFail();
    assert.equal(revoked.encryptedTemplate, null);
    await gate.verify(
      actor,
      siteId,
      'a1000000-0000-4000-8000-000000000001',
      frame,
      'IN',
      sourceForGate('a1000000-0000-4000-8000-000000000001'),
    );
    assert.equal(verification?.templates?.length, 0);
  } finally {
    await cleanupSiteAccess(dataSource, [siteId, otherSiteId]);
    await dataSource.query('DELETE FROM worker_schedule WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM shift WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM schedule_version WHERE site_id=$1', [siteId]);
    await dataSource.query('DELETE FROM qr_fallback_session WHERE site_id = ANY($1)', [
      [siteId, otherSiteId],
    ]);
    await dataSource.query('DELETE FROM gate_access_log WHERE site_id = ANY($1)', [
      [siteId, otherSiteId],
    ]);
    await dataSource.query('DELETE FROM worker_site_zone_assignment WHERE worker_id = $1', [
      workerId,
    ]);
    await dataSource.query('DELETE FROM contractor_site_participation WHERE contractor_id = $1', [
      contractorId,
    ]);
    await dataSource.query('DELETE FROM face_profile WHERE worker_id = ANY($1)', [
      [workerId, secondWorkerId],
    ]);
    await dataSource.query('DELETE FROM face_enrollment_session WHERE worker_id = ANY($1)', [
      [workerId, secondWorkerId],
    ]);
    await dataSource.query('DELETE FROM worker WHERE id = ANY($1)', [[workerId, secondWorkerId]]);
    await dataSource.getRepository(ContractorRepresentativeGrantEntity).delete({ contractorId });
    await dataSource.query('DELETE FROM contractor WHERE id = $1', [contractorId]);
    await dataSource.query('DELETE FROM app_user WHERE id = ANY($1)', [[accountId, actorId]]);

    await cleanupGateFixture(dataSource, [siteId, otherSiteId]);
    await dataSource.query('DELETE FROM site WHERE id = ANY($1)', [[siteId, otherSiteId]]);
  }
});
