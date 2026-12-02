import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DataSource } from 'typeorm';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { runOperatorSupervisor } from '../../src/scripts/run-camera-worker-supervisor.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

test('browser supervisor entry waits in an isolated PostgreSQL schema and closes on cancellation', async () => {
  const owned = createIsolatedTestDatabase();
  const folder = await mkdtemp(path.join(tmpdir(), 'browser-supervisor-entry-'));
  try {
    await owned.initialize();
    const [{ schema }] = await owned.dataSource.query('SELECT current_schema() AS schema');
    const manifestFile = path.join(folder, 'manifest.json');
    const configFile = path.join(folder, 'operator.json');
    const cameraId = randomUUID();
    const settings = {
      cameraId,
      browserSiteId: randomUUID(),
      allowedCameraIds: [cameraId],
      credentialDirectory: folder,
      outboxPath: path.join(folder, 'retained.sqlite3'),
      databaseIdentity: `127.0.0.1:5433/smartsite_test/${schema}`,
      leaseMs: 60_000,
      maximumStarts: 1,
      worker: { pythonExecutable: process.execPath, manifestFile, workingDirectory: folder },
    };
    await writeFile(manifestFile, '{}');
    await writeFile(configFile, JSON.stringify(settings));
    const args = ['--config', configFile];
    const testUrl = new URL(resolveTestDatabaseUrl());
    testUrl.hostname = '127.0.0.1';
    const migrator = new DataSource(
      buildMigrationOptions(
        { DATABASE_URL: testUrl.href },
        { profile: 'tracked-v17-identification-ppe', schema },
      ),
    );
    try {
      await migrator.initialize();
      await migrator.runMigrations();
    } finally {
      if (migrator.isInitialized) await migrator.destroy();
    }
    const env = {
      DATABASE_URL: testUrl.href,
      BROWSER_CAMERA_UPLINK_ENABLED: 'true',
    };
    const foreignPort = new URL(testUrl.href);
    foreignPort.port = '5434';
    await assert.rejects(
      runOperatorSupervisor(
        args,
        { ...env, DATABASE_URL: foreignPort.href },
        AbortSignal.timeout(3000),
      ),
      /database identity mismatch/,
    );
    assert.deepEqual(await runOperatorSupervisor(args, env, AbortSignal.timeout(2000)), {
      status: 'CANCELLED',
    });
    assert.deepEqual((await readdir(folder)).sort(), ['manifest.json', 'operator.json']);
    const [rows] = await owned.dataSource.query(
      'SELECT count(*)::int AS count FROM camera_worker_generation',
    );
    assert.equal(rows?.count, 0);
  } finally {
    await owned.dispose();
    await rm(folder, { recursive: true, force: true });
  }
});
