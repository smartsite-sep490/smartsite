import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { Mf06AssessmentWorkerRuntime } from '../../src/modules/safety/assessments/mf06-assessment-worker-runtime.service.js';
import { readMf06ReleaseAdmission } from '../../src/modules/zones/mf06-release-admission.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

test('production permits a real PostgreSQL owner but still rejects incomplete schema and unsafe sessions', async () => {
  const owned = createIsolatedTestDatabase();
  let db: DataSource | undefined;
  let runtime: Mf06AssessmentWorkerRuntime | undefined;
  try {
    await owned.initialize();
    const schema = owned.dataSource.driver.schema!;
    const options = buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: 'tracked-v17-identification-ppe-authority', schema },
    );
    assert.equal(options.type, 'postgres');
    // Keep session mutations on this file-owned connection, never another test's pool.
    db = new DataSource({ ...options, extra: { ...options.extra, max: 1 } });
    await db.initialize();
    await db.runMigrations();
    assert.deepEqual(
      await readMf06ReleaseAdmission(db, {
        manifestSha256: 'a'.repeat(64),
        sourceRegistryHash: 'b'.repeat(64),
        releaseCommit: 'c'.repeat(40),
        provenance: 'SYNTHETIC_TEST',
      }),
      { ready: false, code: 'MF06_EPOCH_NOT_READY' },
    );
    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'production',
      MF06_WORKER_ENABLED: true,
      MF06_CUTOVER_MANIFEST_PATH: join(tmpdir(), `missing-mf06-${randomUUID()}.json`),
      MF06_CUTOVER_MANIFEST_SHA256: 'a'.repeat(64),
      MF06_CUTOVER_RELEASE_ROOT: tmpdir(),
      MF06_CUTOVER_RELEASE_COMMIT: 'b'.repeat(40),
    });
    runtime = new Mf06AssessmentWorkerRuntime(db, config);
    const reachesReleaseCheck = () =>
      assert.rejects(
        runtime!.onModuleInit(),
        (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT',
      );
    await reachesReleaseCheck();

    await db.query('ALTER TABLE authorization_history_control RENAME TO test_hidden_control');
    try {
      await assert.rejects(runtime.onModuleInit(), /MF06_RUNTIME_DATABASE_NOT_READY/);
    } finally {
      await db.query('ALTER TABLE test_hidden_control RENAME TO authorization_history_control');
    }
    await reachesReleaseCheck();

    await db.query("SET session_replication_role = 'replica'");
    try {
      await assert.rejects(runtime.onModuleInit(), /MF06_RUNTIME_DATABASE_NOT_READY/);
    } finally {
      await db.query("SET session_replication_role = 'origin'");
    }
    await reachesReleaseCheck();
  } finally {
    await runtime?.onModuleDestroy();
    if (db?.isInitialized) await db.destroy();
    await owned.dispose();
  }
});
