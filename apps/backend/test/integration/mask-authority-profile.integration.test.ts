import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { DataSource } from 'typeorm';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { DatabaseService } from '../../src/database/database.service.js';
import { hasMainAuthorityCapture } from '../../src/common/configuration/main-authority-capture-preflight.js';
import { executeMainConfigurationCommand } from '../../src/common/configuration/main-configuration-authority.js';
import { CameraPpePolicyRuntime } from '../../src/modules/cameras/camera-ppe-policy-runtime.js';
import { CameraPpePolicyService } from '../../src/modules/cameras/camera-ppe-policy.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { readMf06ReleaseAdmission } from '../../src/modules/zones/mf06-release-admission.service.js';
import { Mf06IngestionEnqueueService } from '../../src/modules/safety/assessments/mf06-ingestion-enqueue.service.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';
import { createTestConfig } from '../support/config.js';

const combined = 'tracked-v18-identification-ppe-mask-authority';
const oldAuthority = 'tracked-v17-identification-ppe-authority';

for (const upgrade of [false, true])
  test(`combined Mask authority profile preserves capture and retained history upgrade=${upgrade}`, async () => {
    const owned = createIsolatedTestDatabase();
    const db = owned.dataSource;
    const connections: DataSource[] = [];
    const open = async (profile: string) => {
      const source = new DataSource(
        buildMigrationOptions(
          { DATABASE_URL: resolveTestDatabaseUrl() },
          { profile, schema: db.driver.schema!, runtime: true },
        ),
      );
      connections.push(source);
      await source.initialize();
      return source;
    };
    const config = () =>
      createTestConfig({
        SMARTSITE_DB_MIGRATION_PROFILE: combined,
        DATABASE_SCHEMA: db.driver.schema!,
      });
    try {
      await owned.initialize();
      if (!upgrade) {
        const source = await open(combined);
        await source.runMigrations();
        assert.deepEqual(await source.runMigrations(), []);
        await new CameraPpePolicyRuntime(source, config()).onModuleInit();
        assert.equal(await hasMainAuthorityCapture(source.manager), true);
        assert.equal(await new DatabaseService(source).isSchemaCurrent(), true);
        assert.deepEqual(
          await readMf06ReleaseAdmission(source, {
            manifestSha256: 'a'.repeat(64),
            sourceRegistryHash: 'b'.repeat(64),
            releaseCommit: 'c'.repeat(40),
            provenance: 'SYNTHETIC_TEST',
          }),
          { ready: false, code: 'MF06_EPOCH_NOT_READY' },
        );
        // A profile selection never creates an epoch or bypasses migration readiness.
        const [record] = await source.query(
          "SELECT id,timestamp,name FROM migrations WHERE name='MaskPolicyStorage1795046400017'",
        );
        await source.query("DELETE FROM migrations WHERE name='MaskPolicyStorage1795046400017'");
        try {
          await assert.rejects(
            new CameraPpePolicyRuntime(source, config()).onModuleInit(),
            /profile is unavailable/,
          );
          assert.equal(await new DatabaseService(source).isSchemaCurrent(), false);
        } finally {
          await source.query('INSERT INTO migrations(id,timestamp,name) VALUES($1,$2,$3)', [
            record.id,
            record.timestamp,
            record.name,
          ]);
        }
        return;
      }
      await (await open('tracked-v17-identification-ppe')).runMigrations();
      const f = await seedTrackedFrameFixture(db);
      const admin = randomUUID(),
        actor = randomUUID();
      await db.query(
        "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Admin','synthetic'),($2,$2::uuid::text,'Manager','synthetic')",
        [admin, actor],
      );
      await db.query(
        "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,NULL,'ADMIN'),($3,$4,$5,'SITE_MANAGER')",
        [randomUUID(), admin, randomUUID(), actor, f.siteId],
      );
      const service = new CameraPpePolicyService(
        db,
        new ZoneConfigurationService(db, new SiteConfigurationService(db)),
      );
      const context = { actorUserId: actor, reauthorize: async () => {} };
      await service.initialize(
        f.siteId,
        f.cameraId,
        {
          commandId: randomUUID(),
          expectedConfigurationVersion: 1,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
          regionPolicies: [],
        },
        context,
      );
      const old = await open(oldAuthority);
      await old.runMigrations();
      const epoch = randomUUID();
      await executeMainConfigurationCommand(
        db,
        { actorUserId: admin },
        'MAIN_AUTHORITY_BASELINE',
        { epoch },
        async (tx) => {
          await tx.query(
            'INSERT INTO authorization_history_epoch(epoch_id,writer_manifest_hash) VALUES($1,$2)',
            [epoch, 'a'.repeat(64)],
          );
          await tx.query(
            "INSERT INTO authorization_history_baseline(epoch_id,command_id) VALUES($1,current_setting('smartsite.mf06_command_id')::uuid)",
            [epoch],
          );
          await tx.query('UPDATE authorization_history_control SET epoch_id=$1 WHERE singleton=1', [
            epoch,
          ]);
        },
      );
      const snapshot = async () => ({
        registry: await db.query('SELECT * FROM authorization_history_source ORDER BY source_kind'),
        functions: await db.query(
          "SELECT proname,prosrc,proconfig FROM pg_proc WHERE pronamespace=current_schema()::regnamespace AND proname LIKE 'mf06_%' ORDER BY proname,oidvectortypes(proargtypes)",
        ),
        triggers: await db.query(
          "SELECT c.relname,t.tgname,t.tgtype,encode(t.tgargs,'hex') AS arguments FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=current_schema()::regnamespace AND t.tgname LIKE 'trg_mf06_%' ORDER BY c.relname,t.tgname",
        ),
        epochs: await db.query('SELECT * FROM authorization_history_epoch ORDER BY epoch_id'),
        receipts: await db.query(
          'SELECT * FROM authorization_history_commit_receipt ORDER BY command_id',
        ),
        bundles: await db.query(
          'SELECT * FROM camera_configuration_bundle ORDER BY configuration_version',
        ),
        baseline: await db.query('SELECT * FROM authorization_history_baseline ORDER BY epoch_id'),
      });
      const before = await snapshot();
      const source = await open(combined);
      assert.equal(await new DatabaseService(source).isSchemaCurrent(), false);
      await assert.rejects(
        new CameraPpePolicyRuntime(source, config()).onModuleInit(),
        /profile is unavailable/,
      );
      assert.deepEqual(
        (await source.runMigrations()).map((m) => m.name),
        ['MaskPolicyStorage1795046400017'],
      );
      assert.deepEqual(await snapshot(), before);
      assert.equal(await hasMainAuthorityCapture(source.manager), true);
      await new CameraPpePolicyRuntime(source, config()).onModuleInit();
      const command = {
        commandId: randomUUID(),
        expectedConfigurationVersion: 2,
        policy: { mode: 'EXPLICIT', requiredPpe: ['MASK'] },
        regionPolicies: [],
      };
      const write = () => service.initialize(f.siteId, f.cameraId, command, context, '2.1.0');
      const receipt = await write();
      assert.equal(receipt.configurationVersion, 3);
      assert.equal((await write()).replayed, true);
      assert.deepEqual(await db.query('SELECT epoch_id FROM authorization_history_control'), [
        { epoch_id: epoch },
      ]);
      assert.deepEqual(
        await db.query('SELECT * FROM authorization_history_epoch ORDER BY epoch_id'),
        before.epochs,
      );
      assert.deepEqual(
        await db.query('SELECT * FROM authorization_history_baseline ORDER BY epoch_id'),
        before.baseline,
      );
      assert.deepEqual(
        await db.query('SELECT * FROM authorization_history_source ORDER BY source_kind'),
        before.registry,
      );
      assert.deepEqual(await db.query('SELECT * FROM authorization_history_gap'), []);
      const [capture] = await db.query(
        `SELECT count(*)::int AS count FROM authorization_history_revision r JOIN authorization_history_command c USING(command_id) JOIN authorization_history_commit_receipt w USING(command_id) WHERE c.operation='CAMERA_PPE_POLICY_UPDATE'`,
      );
      assert.equal(
        capture.count,
        1,
        'Mask write captures the camera revision; replay adds no revision',
      );
      await assert.rejects(source.undoLastMigration(), /Mask history must be retained/);
      const update = {
        commandId: randomUUID(),
        expectedConfigurationVersion: 3,
        policy: command.policy,
      };
      await assert.rejects(
        service.setCameraPolicy(randomUUID(), f.cameraId, update, context, '2.1.0'),
        (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 403,
      );
      await assert.rejects(
        service.setCameraPolicy(
          f.siteId,
          f.cameraId,
          { ...update, commandId: randomUUID() },
          { actorUserId: randomUUID() },
          '2.1.0',
        ),
      );
      const runner = source.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        await runner.query(
          'ALTER FUNCTION mf06_capture_main_authority() SET search_path TO public',
        );
        assert.equal(await hasMainAuthorityCapture(runner.manager), false);
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
      assert.equal(await hasMainAuthorityCapture(source.manager), true);
    } finally {
      for (const source of connections) if (source.isInitialized) await source.destroy();
      await owned.dispose();
    }
  });

test('retrospective gate admits only complete authority profiles and keeps disabled/missing bindings closed', async () => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  db.setOptions(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: combined, schema: db.driver.schema!, runtime: true },
    ),
  );
  try {
    await owned.initialize();
    const input = {
      siteId: randomUUID(),
      episodeId: randomUUID(),
      identificationRequestId: randomUUID(),
      identificationVersion: 1,
      initialRequestId: randomUUID(),
      commandId: randomUUID(),
    };
    for (const profile of [oldAuthority, combined]) {
      const config = createTestConfig({
        DATABASE_SCHEMA: db.driver.schema!,
        SMARTSITE_DB_MIGRATION_PROFILE: profile,
        MF06_ENQUEUE_ENABLED: 'true',
        MF06_ENQUEUE_MAX_OUTSTANDING: '10',
      });
      const enqueue = new Mf06IngestionEnqueueService(db, config);
      assert.deepEqual(await enqueue.listRetrospectiveOptions(db.manager, input), []);
      assert.deepEqual(await db.transaction((tx) => enqueue.enqueueRetrospective(tx, input)), []);
    }
    for (const profile of [
      undefined,
      'tracked-v16',
      'tracked-v17-identification-ppe',
      'tracked-v18-identification-ppe-mask',
      oldAuthority,
      combined,
    ]) {
      const enabled = profile !== oldAuthority && profile !== combined;
      const enqueue = new Mf06IngestionEnqueueService(
        db,
        createTestConfig({
          DATABASE_SCHEMA: profile === undefined ? undefined : db.driver.schema!,
          SMARTSITE_DB_MIGRATION_PROFILE: profile,
          MF06_ENQUEUE_ENABLED: String(enabled),
          MF06_ENQUEUE_MAX_OUTSTANDING: '10',
        }),
      );
      for (const action of [
        () => enqueue.listRetrospectiveOptions(db.manager, input),
        () => db.transaction((tx) => enqueue.enqueueRetrospective(tx, input)),
      ])
        await assert.rejects(
          action(),
          (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
        );
    }
    assert.deepEqual(await db.query('SELECT request_id FROM zone_entry_assessment_request'), []);
  } finally {
    await owned.dispose();
  }
});
