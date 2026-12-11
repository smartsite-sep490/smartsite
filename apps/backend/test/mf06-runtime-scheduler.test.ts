import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import {
  MAIN_AUTHORITY_CUTOVER_RELEASE_FILES,
  MAIN_AUTHORITY_CUTOVER_RUNTIME_FILES,
} from '../src/modules/zones/main-authority-cutover-release.js';
import { Mf06AssessmentWorkerRuntime } from '../src/modules/safety/assessments/mf06-assessment-worker-runtime.service.js';
import type { Mf06ReleaseAdmissionService } from '../src/modules/zones/mf06-release-admission.service.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const syntheticRoots: string[] = [];
after(async () => {
  for (const root of syntheticRoots) await rm(root, { recursive: true, force: true });
});
async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 4000;
  while (!predicate()) {
    assert(Date.now() < deadline, 'Expected lifecycle transition');
    await sleep(20);
  }
}
async function syntheticRelease(omitPath?: string, omitRuntimePath?: string) {
  const runs = tmpdir();
  await mkdir(runs, { recursive: true });
  const root = await mkdtemp(join(runs, 'mf06-synthetic-runtime-'));
  syntheticRoots.push(root);
  const releaseRoot = join(root, 'release');
  const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
  const files = [];
  for (const path of MAIN_AUTHORITY_CUTOVER_RELEASE_FILES) {
    if (path === omitPath) continue;
    const target = resolve(releaseRoot, path);
    await mkdir(dirname(target), { recursive: true });
    // Synthetic review input only, never represented as operational source/writer review.
    const bytes = Buffer.from(`// SYNTHETIC_TEST pin ${path}\n`);
    await writeFile(target, bytes, { flag: 'wx' });
    files.push({ path, sha256: hash(bytes) });
  }
  const runtimeFiles = await Promise.all(
    MAIN_AUTHORITY_CUTOVER_RUNTIME_FILES.filter((path) => path !== omitRuntimePath).map(
      async (path) => ({
        path,
        sha256: hash(await readFile(resolve(runtimeRoot, path))),
      }),
    ),
  );
  const manifestPath = join(root, 'SYNTHETIC-NOT-OPERATIONAL.json');
  const releaseCommit = 'b'.repeat(40);
  const bytes = Buffer.from(
    JSON.stringify({
      version: 'MF06_REVIEWED_CUTOVER_RELEASE_V1',
      releaseCommit,
      captureProfile: 'NAMED_V2_CONTROLLED_CUTOVER_V1',
      provenance: 'SYNTHETIC_TEST',
      sourceRegistryHash: 'a'.repeat(64),
      files,
      runtimeFiles,
      writerReview: {
        protocol: 'PINNED_AUTHORITY_SOURCE_REVIEW_RECONCILIATION_V1',
        sourceIndexSha256: 'c'.repeat(64),
        methods: 1,
        files: 1,
        exactQuotesAndSourcePinsVerified: true,
        missingOrDuplicateMethods: false,
        completeWriterClosureEstablished: true,
        rows: [
          {
            file: 'modules/auth/auth.service.ts',
            method: 'syntheticFixtureOnly',
            fileSha256: files.find((f) => f.path.endsWith('/auth.service.ts'))!.sha256,
            methodBodySha256: 'd'.repeat(64),
            classification: 'MASKED_COMMAND',
          },
        ],
      },
    }),
  );
  await writeFile(manifestPath, bytes, { flag: 'wx' });
  const config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    MF06_WORKER_ENABLED: true,
    MF06_CUTOVER_MANIFEST_PATH: manifestPath,
    MF06_CUTOVER_MANIFEST_SHA256: hash(bytes),
    MF06_CUTOVER_RELEASE_ROOT: releaseRoot,
    MF06_CUTOVER_RELEASE_COMMIT: releaseCommit,
  });
  return {
    config,
    corrupt: () => writeFile(manifestPath, '{}'),
    restore: () => writeFile(manifestPath, bytes),
  };
}
for (const path of [
  'apps/backend/src/modules/zones/zone-authority-transaction.ts',
  'apps/backend/src/common/configuration/authorization-history-cutover-predecessor-v1.ts',
  'apps/backend/src/config/cli-environment.ts',
  'apps/backend/src/database/typeorm.data-source.ts',
  'apps/backend/src/database/typeorm.options.ts',
  'apps/backend/src/database/typeorm.migration-profile.ts',
  'apps/backend/src/database/migration-profile-names.ts',
  'apps/backend/src/database/tracked-schema-metadata.ts',
  'apps/backend/src/database/migrations/1795046400012-InstallAuthorityJournal.ts',
  'apps/backend/src/database/migrations/1795046400013-InstallAuthorityCutover.ts',
  'apps/backend/src/database/migrations/1795046400016-Mf06RetrospectiveResult.ts',
  'apps/backend/src/modules/safety/assessments/mf06-retrospective-context.ts',
  'apps/backend/src/modules/safety/identification/c02-accepted-subject.ts',
  'apps/backend/src/modules/safety/alerts/mf06-denied-episode-projection.ts',
  'apps/backend/src/database/migrations/extendAuthorityJournalToTeams.ts',
  'apps/backend/src/database/migrations/installAuthorityJournal.ts',
  'apps/backend/src/modules/auth/auth-token.service.ts',
  'apps/backend/src/scripts/activate-authority-cutover.ts',
  'apps/backend/src/common/configuration/authority-storage-relations.ts',
  'apps/backend/src/common/configuration/zone-entry-storage-profile-v1.ts',
  'apps/backend/src/modules/users/site-representatives.controller.ts',
  'apps/backend/src/modules/workforce/directory/contractors.controller.ts',
  'apps/backend/src/modules/workforce/directory/workforce-configuration.service.ts',
  'apps/backend/src/modules/workforce/directory/workforce.controller.ts',
  'apps/backend/src/modules/workforce/directory/contractor-operations.service.ts',
  'apps/backend/src/modules/workforce/directory/contractor-operations.controller.ts',
  'apps/backend/src/modules/workforce/directory/contractor-worker-accounts.controller.ts',
  'apps/backend/src/modules/workforce/directory/contractor-worker-accounts.service.ts',
  'apps/backend/src/modules/workforce/documents/worker-documents.controller.ts',
  'apps/backend/src/modules/workforce/documents/worker-documents.service.ts',
  'apps/backend/src/modules/workforce/directory/worker-assignment.controller.ts',
  'apps/backend/src/modules/workforce/shared/access-audit.ts',
  'apps/backend/src/modules/workforce/access/site-access-setup.controller.ts',
  'apps/backend/src/modules/workforce/access/site-access-setup.service.ts',
  'apps/backend/src/modules/workforce/teams/contractor-teams.controller.ts',
  'apps/backend/src/modules/workforce/teams/contractor-teams.service.ts',
  'apps/backend/src/modules/workforce/teams/dto/contractor-team.dto.ts',
  'apps/backend/src/modules/zones/zone-access-management.service.ts',
  'apps/backend/src/modules/zones/zone-access.controller.ts',
]) {
  test(`runtime refuses release missing authority dependency ${path}`, async () => {
    const release = await syntheticRelease(path);
    const db = idleDatabase();
    const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
    try {
      await assert.rejects(runtime.onModuleInit());
      assert.equal(db.count(), 0);
    } finally {
      await runtime.onModuleDestroy();
    }
  });
}
test('runtime refuses release missing the loaded cutover operator even with complete source pins', async () => {
  const release = await syntheticRelease(undefined, 'scripts/activate-authority-cutover.js');
  const db = idleDatabase();
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
  try {
    await assert.rejects(runtime.onModuleInit());
    assert.equal(db.count(), 0);
  } finally {
    await runtime.onModuleDestroy();
  }
});
test('production worker refuses an incomplete database before scheduling claims', async () => {
  const release = await syntheticRelease();
  release.config.set('NODE_ENV', 'production');
  const db = idleDatabase();
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
  try {
    await assert.rejects(runtime.onModuleInit(), /MF06_RUNTIME_DATABASE_NOT_READY/);
    assert.equal(db.count(), 1);
  } finally {
    await runtime.onModuleDestroy();
  }
});

test('production worker checks the release after database readiness passes', async () => {
  const release = await syntheticRelease();
  release.config.set('NODE_ENV', 'production');
  const db = idleDatabase(
    async () => {},
    async (sql) => (sql.startsWith('WITH target_schema') ? [{ safe: true }] : []),
  );
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
  try {
    await assert.rejects(runtime.onModuleInit(), /Synthetic cutover release is test-only/);
    assert.equal(db.count(), 1);
  } finally {
    await runtime.onModuleDestroy();
  }
});

test('runtime schedules MF06 work with an enrollment URL and no MF06 face model', async () => {
  const release = await syntheticRelease();
  release.config.set('SMARTSITE_AI_IDENTITY_URL', 'https://identity.example.invalid');
  const db = idleDatabase();
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
  try {
    await runtime.onModuleInit();
    await waitFor(() => db.count() >= 1);
  } finally {
    await runtime.onModuleDestroy();
  }
});

function idleDatabase(
  beforeClaim: () => Promise<void> = async () => {},
  query: (sql: string, parameters?: unknown[]) => Promise<unknown[]> = async () => [],
) {
  let count = 0,
    active = 0,
    maxActive = 0;
  const db = {
    driver: { schema: 'synthetic_runtime_only' },
    transaction: async (level: string, work: (manager: EntityManager) => Promise<unknown>) => {
      assert.equal(level, 'READ COMMITTED');
      count++;
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await beforeClaim();
        return await work({ query } as unknown as EntityManager);
      } finally {
        active--;
      }
    },
  } as unknown as DataSource;
  return { db, count: () => count, active: () => active, maxActive: () => maxActive };
}

test(
  'synthetically pinned runtime never overlaps an unfinished claim and stops future ticks',
  { timeout: 10000 },
  async () => {
    const release = await syntheticRelease();
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const db = idleDatabase(() => blocked);
    const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
    try {
      await runtime.onModuleInit();
      await waitFor(() => db.count() === 1);
      await sleep(1150);
      assert.equal(db.count(), 1);
      assert.equal(db.maxActive(), 1);
      unblock();
      await waitFor(() => db.active() === 0);
    } finally {
      unblock();
      await runtime.onModuleDestroy();
    }
    const stopped = db.count();
    await sleep(1100);
    assert.equal(db.count(), stopped);
  },
);

test(
  'runtime rechecks pinned release before dequeue, pauses on tamper and resumes after restoration',
  { timeout: 10000 },
  async () => {
    const release = await syntheticRelease();
    const db = idleDatabase();
    const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
    try {
      await runtime.onModuleInit();
      await waitFor(() => db.count() >= 1 && db.active() === 0);
      await release.corrupt();
      const before = db.count();
      await sleep(1300);
      assert.equal(db.count(), before);
      await release.restore();
      await waitFor(() => db.count() > before);
    } finally {
      await runtime.onModuleDestroy();
    }
  },
);

test('production database check failures never expose the underlying connection error', async () => {
  const release = await syntheticRelease();
  release.config.set('NODE_ENV', 'production');
  const db = idleDatabase(
    async () => {},
    async () => {
      throw new Error('postgresql://fake:secret-test-password@localhost/unavailable');
    },
  );
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config);
  try {
    await assert.rejects(runtime.onModuleInit(), { message: 'MF06_RUNTIME_DATABASE_UNVERIFIED' });
    assert.equal(db.count(), 1);
  } finally {
    await runtime.onModuleDestroy();
  }
});

test('an incompatible candidate never claims jobs and resumes only after release admission succeeds', async () => {
  const release = await syntheticRelease();
  const db = idleDatabase();
  let admitted = false;
  let checks = 0;
  const admission = {
    async check() {
      checks++;
      return admitted
        ? { ready: true as const }
        : { ready: false as const, code: 'MF06_EPOCH_MANIFEST_MISMATCH' as const };
    },
  } as Mf06ReleaseAdmissionService;
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config, admission);
  try {
    await runtime.onModuleInit();
    await waitFor(() => checks > 0);
    assert.equal(db.count(), 0, 'No-traffic candidates must not claim shared MF06 jobs');
    admitted = true;
    await waitFor(() => db.count() > 0 && db.active() === 0);
    admitted = false;
    const count = db.count();
    await waitFor(() => checks >= 3);
    assert.equal(db.count(), count, 'Revoked admission pauses future claims');
  } finally {
    await runtime.onModuleDestroy();
  }
});

test('shutdown aborts a stalled admission probe without claiming jobs or waiting for its database', async () => {
  const release = await syntheticRelease();
  const db = idleDatabase();
  let started = false;
  let finish!: (result: { ready: true }) => void;
  const admission = {
    check: () => {
      started = true;
      return new Promise<{ ready: true }>((resolve) => {
        finish = resolve;
      });
    },
  } as Mf06ReleaseAdmissionService;
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config, admission);
  await runtime.onModuleInit();
  await waitFor(() => started);
  const outcome = await Promise.race([
    runtime.onModuleDestroy().then(() => 'stopped'),
    sleep(500).then(() => 'timeout'),
  ]);
  finish({ ready: true });
  assert.equal(outcome, 'stopped');
  assert.equal(db.count(), 0);
});

test('a throwing admission dependency pauses and retries instead of losing the scheduler', async () => {
  const release = await syntheticRelease();
  const db = idleDatabase();
  let checks = 0;
  const admission = {
    async check() {
      if (++checks === 1) throw new Error('Synthetic transient failure');
      return { ready: true as const };
    },
  } as Mf06ReleaseAdmissionService;
  const runtime = new Mf06AssessmentWorkerRuntime(db.db, release.config, admission);
  try {
    await runtime.onModuleInit();
    await waitFor(() => checks > 0);
    assert.equal(db.count(), 0);
    await waitFor(() => db.count() > 0);
  } finally {
    await runtime.onModuleDestroy();
  }
});

test('object-storage MF06 identity mode fails closed without privateFrameReader and starts when injected without EVIDENCE_LOCAL_ROOT', async () => {
  const release = await syntheticRelease();
  const db = idleDatabase();
  const admission = {
    async check() {
      return { ready: true as const };
    },
  } as Mf06ReleaseAdmissionService;
  const objectStorageConfig = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    MF06_WORKER_ENABLED: true,
    MF06_CUTOVER_MANIFEST_PATH: release.config.get('MF06_CUTOVER_MANIFEST_PATH', { infer: true }),
    MF06_CUTOVER_MANIFEST_SHA256: release.config.get('MF06_CUTOVER_MANIFEST_SHA256', {
      infer: true,
    }),
    MF06_CUTOVER_RELEASE_ROOT: release.config.get('MF06_CUTOVER_RELEASE_ROOT', { infer: true }),
    MF06_CUTOVER_RELEASE_COMMIT: release.config.get('MF06_CUTOVER_RELEASE_COMMIT', {
      infer: true,
    }),
    SMARTSITE_AI_IDENTITY_URL: 'https://identity.example.invalid',
    SMARTSITE_AI_SERVICE_TOKEN: 's'.repeat(40),
    MF06_FACE_MODEL_VERSION: 'arcface-r100-v1',
    AI_EVIDENCE_OBJECT_STORAGE_ENABLED: true,
  });

  const missingReader = new Mf06AssessmentWorkerRuntime(db.db, objectStorageConfig, admission);
  try {
    await assert.rejects(missingReader.onModuleInit(), /MF06_PARTIAL_IDENTITY_CONFIG/);
  } finally {
    await missingReader.onModuleDestroy();
  }

  const withReader = new Mf06AssessmentWorkerRuntime(
    db.db,
    objectStorageConfig,
    admission,
    async () => null,
  );
  try {
    await withReader.onModuleInit();
    await waitFor(() => db.count() > 0 && db.active() === 0);
  } finally {
    await withReader.onModuleDestroy();
  }
});
