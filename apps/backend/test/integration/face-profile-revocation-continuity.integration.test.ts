import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DataSource, EntityManager } from 'typeorm';
import { FaceEnrollmentService } from '../../src/modules/workforce/identity/face-enrollment.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

test('revocation waits for concurrent enrollment and revokes its newly committed profile', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  let pending: ReturnType<FaceEnrollmentService['revokeProfile']> | undefined;
  const writer = db.createQueryRunner();
  try {
    await owned.initialize();
    const siteId = randomUUID(),
      workerId = randomUUID(),
      actorId = randomUUID();
    const oldProfileId = randomUUID(),
      newProfileId = randomUUID();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic Face site')",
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
    const insertProfile = `INSERT INTO face_profile(id,worker_id,encrypted_template,profile_reference_hash,model_version,status,consent_version,consented_at,created_by_user_id,consent_method,created_at,revoked_at)
      VALUES($1,$2,$3,$4,'synthetic-v1',$5,'enrollment-v1','2024-01-01T00:00:00Z',$6,'SUPERVISED_WORKER_CONFIRMATION',$7,$8)`;
    await db.query(insertProfile, [
      oldProfileId,
      workerId,
      null,
      'a'.repeat(64),
      'REVOKED',
      actorId,
      '2024-01-01T00:00:00Z',
      '2024-01-02T00:00:00Z',
    ]);
    await writer.connect();
    await writer.startTransaction();
    await writer.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `face-enrollment:${workerId}`,
    ]);

    let signalRequested!: () => void;
    const lockRequested = new Promise<void>((resolve) => {
      signalRequested = resolve;
    });
    const source = {
      transaction: (run: (manager: EntityManager) => unknown) =>
        db.transaction(async (manager) => {
          const query = manager.query.bind(manager);
          manager.query = (async (...args: Parameters<EntityManager['query']>) => {
            if (args[0].includes('pg_advisory_xact_lock')) signalRequested();
            return query(...args);
          }) as EntityManager['query'];
          return run(manager);
        }),
    } as unknown as DataSource;
    const workforce = { requireWorkerEnrollmentAccess: async () => ({ id: workerId, siteId }) };
    const service = new FaceEnrollmentService(source, workforce as never);
    pending = service.revokeProfile(
      { id: actorId, mustChangePassword: false, roleAssignments: [] },
      workerId,
    );
    assert.equal(
      await Promise.race([lockRequested.then(() => true), pending.then(() => false)]),
      true,
      'revocation must request the enrollment lock before returning an old revoked profile',
    );
    await writer.query(insertProfile, [
      newProfileId,
      workerId,
      'x'.repeat(128),
      'b'.repeat(64),
      'ACTIVE',
      actorId,
      new Date(),
      null,
    ]);
    await writer.commitTransaction();
    const result = await pending;
    assert.equal(result.id, newProfileId);
    assert.equal(result.status, 'REVOKED');
    const [saved] = await db.query(
      'SELECT status, encrypted_template FROM face_profile WHERE id=$1',
      [newProfileId],
    );
    assert.equal(saved.status, 'REVOKED');
    assert.equal(saved.encrypted_template, null);
    const [audit] = await db.query(
      "SELECT count(*)::int AS count FROM audit_log WHERE entity_id=$1 AND action='FACE_CONSENT_REVOKED'",
      [newProfileId],
    );
    assert.equal(audit.count, 1);
  } finally {
    if (writer.isTransactionActive) await writer.rollbackTransaction();
    if (!writer.isReleased) await writer.release();
    await pending?.catch(() => undefined);
    await owned.dispose();
  }
});
