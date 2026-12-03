import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import {
  Mf06ReleaseAdmissionService,
  readMf06ReleaseAdmission,
} from '../src/modules/zones/mf06-release-admission.service.js';

const release = {
  manifestSha256: 'a'.repeat(64),
  sourceRegistryHash: 'b'.repeat(64),
  releaseCommit: 'c'.repeat(40),
  provenance: 'OPERATIONAL_REVIEWED',
} as const;

function database(
  options: {
    catalog?: boolean;
    migrated?: boolean;
    epoch?: Record<string, unknown> | null;
    failure?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const db = {
    isInitialized: true,
    driver: { schema: 'mf06_admission_test' },
    options: {},
    migrations: [{ name: 'ExampleMigration1234567890000' }],
    async query(sql: string) {
      calls.push(sql);
      assert(sql.startsWith('SELECT'), 'Admission must only read existing state');
      if (options.failure) throw new Error('postgresql://fake:private-password@private-host/db');
      if (sql.includes('AS "schemaCurrent"')) return [{ schemaCurrent: options.migrated ?? true }];
      return options.epoch === null
        ? []
        : [
            {
              schemaValid: options.catalog ?? true,
              epochId: 'current',
              manifestSha256: release.manifestSha256,
              sourceRegistryHash: release.sourceRegistryHash,
              qualified: true,
              ...options.epoch,
            },
          ];
    },
  } as unknown as DataSource;
  return { db, calls };
}

test('a qualified epoch and configured migration profile admit the verified release read-only', async () => {
  const { db, calls } = database();
  assert.deepEqual(await readMf06ReleaseAdmission(db, release), { ready: true });
  assert(!calls.some((sql) => /\b(CREATE|INSERT|UPDATE|DELETE|ALTER)\b/.test(sql)));
});

for (const [name, options, code] of [
  ['missing schema', { catalog: false }, 'MF06_RELEASE_SCHEMA_UNVERIFIED'],
  ['missing control', { epoch: null }, 'MF06_EPOCH_NOT_READY'],
  ['NULL epoch', { epoch: { epochId: null } }, 'MF06_EPOCH_NOT_READY'],
  ['older release', { epoch: { manifestSha256: 'd'.repeat(64) } }, 'MF06_EPOCH_MANIFEST_MISMATCH'],
  ['unqualified baseline', { epoch: { qualified: false } }, 'MF06_EPOCH_NOT_READY'],
  [
    'another source registry',
    { epoch: { sourceRegistryHash: 'e'.repeat(64) } },
    'MF06_SOURCE_REGISTRY_MISMATCH',
  ],
  ['database error', { failure: true }, 'MF06_RELEASE_DATABASE_UNAVAILABLE'],
] as const) {
  test(`${name} prevents release admission without exposing private database details`, async () => {
    const { db } = database(options);
    const result = await readMf06ReleaseAdmission(db, release);
    assert.deepEqual(result, { ready: false, code });
    assert(!JSON.stringify(result).includes('private-password'));
  });
}

test('disabled MF06 still refuses an unqualified production schema', async () => {
  const { db } = database({ migrated: false });
  const config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'production',
    MF06_WORKER_ENABLED: false,
  });
  assert.deepEqual(await new Mf06ReleaseAdmissionService(db, config).check(), {
    ready: false,
    code: 'SCHEMA_MIGRATION_PENDING',
  });
});

test('missing or tampered operational files cannot be masked by a reachable database', async () => {
  const { db, calls } = database();
  const config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'production',
    MF06_WORKER_ENABLED: true,
    MF06_CUTOVER_MANIFEST_PATH: '/synthetic/nonexistent.json',
    MF06_CUTOVER_MANIFEST_SHA256: release.manifestSha256,
    MF06_CUTOVER_RELEASE_ROOT: '/synthetic/nonexistent',
    MF06_CUTOVER_RELEASE_COMMIT: release.releaseCommit,
  });
  assert.deepEqual(await new Mf06ReleaseAdmissionService(db, config).check(), {
    ready: false,
    code: 'MF06_RELEASE_UNAVAILABLE',
  });
  assert.equal(calls.length, 1, 'Only the bounded schema probe runs before artifact rejection');
});

test('disabled MF06 needs no artifact or epoch when its production schema is current', async () => {
  const { db, calls } = database();
  const config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'production',
    MF06_WORKER_ENABLED: false,
  });
  const service = new Mf06ReleaseAdmissionService(db, config);
  const results = await Promise.all(Array.from({ length: 30 }, () => service.checkHealth()));
  assert(results.every((result) => result.ready));
  assert.equal(
    calls.length,
    1,
    'Concurrent health requests coalesce instead of amplifying Neon reads',
  );
});

test('worker checks never cache epoch admission, and synthetic provenance is rejected in production', async () => {
  const epoch = { manifestSha256: release.manifestSha256 as string };
  const { db } = database({ epoch });
  const config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'production',
    MF06_WORKER_ENABLED: true,
    MF06_CUTOVER_MANIFEST_PATH: '/synthetic/unused.json',
    MF06_CUTOVER_MANIFEST_SHA256: release.manifestSha256,
    MF06_CUTOVER_RELEASE_ROOT: '/synthetic/unused',
    MF06_CUTOVER_RELEASE_COMMIT: release.releaseCommit,
  });
  const service = new Mf06ReleaseAdmissionService(db, config);
  assert.deepEqual(await service.check(release), { ready: true });
  epoch.manifestSha256 = 'e'.repeat(64);
  assert.deepEqual(await service.check(release), {
    ready: false,
    code: 'MF06_EPOCH_MANIFEST_MISMATCH',
  });
  assert.deepEqual(await service.check({ ...release, provenance: 'SYNTHETIC_TEST' }), {
    ready: false,
    code: 'MF06_RELEASE_UNAVAILABLE',
  });
});
