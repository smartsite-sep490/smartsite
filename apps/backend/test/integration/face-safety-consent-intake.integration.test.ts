import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { FaceEnrollmentService } from '../../src/modules/workforce/identity/face-enrollment.service.js';
import { SafetyFaceCandidateReader } from '../../src/modules/workforce/safety-face-candidate.reader.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { SafetyFacePurposeConsent1796774400000 } from '../../src/database/migrations/1796774400000-SafetyFacePurposeConsent.js';

test('personal Face confirmation creates only selected Safety purposes after enrollment completes', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  try {
    await owned.initialize();
    const siteId = randomUUID(),
      workerId = randomUUID(),
      actorId = randomUUID();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic consent site')",
      [siteId],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic actor','non-login')",
      [actorId],
    );
    await db.query(
      "INSERT INTO worker(id,site_id,external_id,display_name) VALUES($1,$2,$1::uuid::text,'Synthetic worker')",
      [workerId, siteId],
    );
    const actor = { id: actorId, mustChangePassword: false, roleAssignments: [] };
    const workforce = {
      requireWorkerEnrollmentAccess: async () => ({ id: workerId, siteId, userId: null }),
    };
    const adapter = {
      assessSampleQuality: async () => ({ status: 'ACCEPTED' as const }),
      submitSample: async ({ sampleIndex }: { sampleIndex: number }) => ({
        acceptedSampleCount: sampleIndex,
      }),
      completeEnrollment: async () => ({
        profileReference: `synthetic-${randomUUID()}`,
        modelVersion: 'synthetic-v1',
        encryptedTemplate: 'x'.repeat(128),
      }),
    };
    const service = new FaceEnrollmentService(db, workforce as never, adapter);
    const reader = new SafetyFaceCandidateReader(db);
    for (const purposes of [[], ['SAFETY_MF05'], ['SAFETY_MF06', 'SAFETY_MF05']] as const) {
      const session = await service.start(actor, workerId, { consentVersion: 'enrollment-v1' });
      const confirmation = {
        consentToken: session.consentToken,
        workerConfirmed: true,
        ...(purposes.length ? { safetyPurposes: [...purposes] } : {}),
      };
      await service.confirmConsent(session.id, confirmation);
      await service.confirmConsent(session.id, confirmation);
      await assert.rejects(
        service.confirmConsent(session.id, {
          ...confirmation,
          safetyPurposes: purposes.length ? [] : ['SAFETY_MF05'],
        }),
        /already been confirmed/,
      );
      for (let index = 0; index < 3; index++) {
        await service.submitSample(actor, session.id, {
          mimetype: 'image/jpeg',
          size: 3,
          buffer: Buffer.from([1, 2, 3]),
        });
      }
      const profile = await service.complete(actor, session.id);
      const receipts: { purpose: string }[] = await db.query(
        'SELECT purpose FROM safety_face_consent WHERE profile_id=$1 ORDER BY purpose',
        [profile.id],
      );
      assert.deepEqual(
        receipts.map((r) => r.purpose),
        [...purposes].sort(),
      );
      if (purposes.length) {
        const runner = db.createQueryRunner();
        try {
          await runner.connect();
          await runner.startTransaction();
          await assert.rejects(
            new SafetyFacePurposeConsent1796774400000().down(runner),
            /Retained Safety Face consent/,
          );
        } finally {
          if (runner.isTransactionActive) await runner.rollbackTransaction();
          await runner.release();
        }
      }
      for (const purpose of ['SAFETY_MF05', 'SAFETY_MF06'] as const) {
        const result = await reader.readForSafety(
          siteId,
          'synthetic-v1',
          new AbortController().signal,
          purpose,
        );
        assert.equal(result.status, 'AVAILABLE');
        if (result.status === 'AVAILABLE')
          assert.equal(result.candidates.length, purposes.some((p) => p === purpose) ? 1 : 0);
      }
    }
    await service.revokeProfile(actor, workerId);
    for (const purpose of ['SAFETY_MF05', 'SAFETY_MF06'] as const) {
      const result = await reader.readForSafety(
        siteId,
        'synthetic-v1',
        new AbortController().signal,
        purpose,
      );
      assert.deepEqual(result, { status: 'AVAILABLE', candidates: [] });
    }
    const expired = await service.start(actor, workerId, { consentVersion: 'enrollment-v1' });
    await db.query(
      "UPDATE face_enrollment_session SET expires_at=statement_timestamp()-interval '1 second' WHERE id=$1",
      [expired.id],
    );
    await assert.rejects(
      service.confirmConsent(expired.id, {
        consentToken: expired.consentToken,
        workerConfirmed: true,
        safetyPurposes: ['SAFETY_MF05'],
      }),
      /unavailable/,
    );
    const [expiredRow] = await db.query(
      'SELECT consented_at,safety_purposes,safety_consent_version FROM face_enrollment_session WHERE id=$1',
      [expired.id],
    );
    assert.equal(expiredRow.consented_at, null);
    assert.deepEqual(expiredRow.safety_purposes, []);
    assert.equal(expiredRow.safety_consent_version, null);
  } finally {
    await owned.dispose();
  }
});
