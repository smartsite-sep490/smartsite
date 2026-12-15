import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { SafetyFacePurposeConsent1796774400000 } from '../../src/database/migrations/1796774400000-SafetyFacePurposeConsent.js';

test('Safety Face schema permits separate PPE purpose without granting existing profiles consent', async () => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    const [columns] = await owned.dataSource
      .query(`SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='face_enrollment_session'
      AND column_name IN ('safety_purposes','safety_consent_version')`);
    assert.equal(columns.n, 2);
    const [purposeCheck] = await owned.dataSource
      .query(`SELECT pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
      WHERE r.relnamespace=current_schema()::regnamespace AND r.relname='safety_face_consent'
      AND c.conname='chk_safety_face_consent_purpose'`);
    assert.match(purposeCheck.definition, /SAFETY_MF05/);
    assert.match(purposeCheck.definition, /SAFETY_MF06/);
    assert.equal(
      (await owned.dataSource.query('SELECT count(*)::int AS n FROM safety_face_consent'))[0].n,
      0,
    );
    const runner = owned.dataSource.createQueryRunner();
    const siteId = randomUUID(),
      actorId = randomUUID(),
      workerId = randomUUID(),
      sessionId = randomUUID();
    try {
      await runner.connect();
      await runner.startTransaction();
      await new SafetyFacePurposeConsent1796774400000().down(runner);
      await runner.query(
        "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic upgrade site')",
        [siteId],
      );
      await runner.query(
        "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic actor','non-login')",
        [actorId],
      );
      await runner.query(
        "INSERT INTO worker(id,site_id,external_id,display_name) VALUES($1,$2,$1::uuid::text,'Synthetic worker')",
        [workerId, siteId],
      );
      await runner.query(
        `INSERT INTO face_enrollment_session(id,worker_id,actor_user_id,consent_version,
        consented_at,status,accepted_sample_count,started_at)
        VALUES($1,$2,$3,'legacy-enrollment',statement_timestamp(),'COMPLETED',3,statement_timestamp())`,
        [sessionId, workerId, actorId],
      );
      await new SafetyFacePurposeConsent1796774400000().up(runner);
      await runner.commitTransaction();
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
    }
    const [legacy] = await owned.dataSource.query(
      'SELECT safety_purposes,safety_consent_version FROM face_enrollment_session WHERE id=$1',
      [sessionId],
    );
    assert.deepEqual(legacy.safety_purposes, []);
    assert.equal(legacy.safety_consent_version, null);
    for (const [purposes, version] of [
      [['GATE'], 'v1'],
      [['SAFETY_MF05', 'SAFETY_MF05'], 'v1'],
      [['SAFETY_MF06', 'SAFETY_MF05'], 'v1'],
      [[null], 'v1'],
      [['SAFETY_MF05'], null],
      [[], 'v1'],
    ]) {
      await assert.rejects(
        owned.dataSource.query(
          'UPDATE face_enrollment_session SET safety_purposes=$2,safety_consent_version=$3 WHERE id=$1',
          [sessionId, purposes, version],
        ),
        (error: unknown) => (error as { code?: string }).code === '23514',
      );
    }
  } finally {
    await owned.dispose();
  }
});
