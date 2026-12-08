import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import { readHistoricalIssuedCameraBundleInTransaction } from '../../src/modules/cameras/camera-configuration-bundle-reader.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraPpePolicyRuntime } from '../../src/modules/cameras/camera-ppe-policy-runtime.js';
import { createTestConfig } from '../support/config.js';
import { readNegotiatedCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-reader.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import { CameraPpePolicyService } from '../../src/modules/cameras/camera-ppe-policy.service.js';
import { readSavedPpePolicy } from '../../src/modules/cameras/camera-ppe-policy-management-read.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

test('explicit v2.1 policy commands save Mask, replay exactly and block legacy downgrade', async () => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  db.setOptions(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      {
        profile: 'tracked-v17-identification-ppe',
        schema: db.driver.schema!,
        runtime: true,
      },
    ),
  );
  try {
    await owned.initialize();
    await db.transaction((tx) => new MaskPolicyStorage1795046400017().up(tx.queryRunner!));
    const f = await seedTrackedFrameFixture(db);
    const actorUserId = randomUUID();
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Mask manager','synthetic-non-login-hash')",
      [actorUserId],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), actorUserId, f.siteId],
    );
    const context = { actorUserId, reauthorize: async () => {} };
    const service = new CameraPpePolicyService(
      db,
      new ZoneConfigurationService(db, new SiteConfigurationService(db)),
    );
    const command = {
      commandId: randomUUID(),
      expectedConfigurationVersion: 1,
      policy: { mode: 'EXPLICIT', requiredPpe: ['MASK'] },
      regionPolicies: [],
    };
    const initialize = (body = command, siteId = f.siteId) =>
      Reflect.apply(service.initialize, service, [siteId, f.cameraId, body, context, '2.1.0']);
    const receipt = await initialize();
    assert.equal(receipt.configurationVersion, 2);
    assert.equal(receipt.replayed, false);
    assert.equal((await initialize()).replayed, true);
    const saved = await Reflect.apply(readSavedPpePolicy, undefined, [
      db,
      f.siteId,
      f.cameraId,
      undefined,
      '2.1.0',
    ]);
    assert.deepEqual(saved.policy, command.policy);
    const [header] = await db.query(
      'SELECT schema_version FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=2',
      [f.cameraId],
    );
    assert.equal(header.schema_version, '2.1.0');
    await assert.rejects(
      initialize({ ...command, policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] } }),
      /already used/,
    );
    await assert.rejects(
      initialize(command, randomUUID()),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 403,
    );
    const update = {
      commandId: randomUUID(),
      expectedConfigurationVersion: 2,
      policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
    };
    await assert.rejects(
      service.setCameraPolicy(f.siteId, f.cameraId, update, context),
      /downgrade|version/,
    );
    const next = await Reflect.apply(service.setCameraPolicy, service, [
      f.siteId,
      f.cameraId,
      update,
      context,
      '2.1.0',
    ]);
    assert.equal(next.configurationVersion, 3);
    await assert.rejects(
      Reflect.apply(service.setCameraPolicy, service, [
        f.siteId,
        f.cameraId,
        { ...update, commandId: randomUUID() },
        context,
        '2.1.0',
      ]),
      /version changed/,
    );
  } finally {
    await owned.dispose();
  }
});

test('v2.1 upgrade requires every active Region, preserves scope and negotiates only issued schema', async () => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  db.setOptions(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: 'tracked-v18-identification-ppe-mask', schema: db.driver.schema!, runtime: true },
    ),
  );
  try {
    await owned.initialize();
    const config = createTestConfig({
      SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v18-identification-ppe-mask',
      DATABASE_SCHEMA: db.driver.schema!,
    });
    await new CameraPpePolicyRuntime(db, config).onModuleInit();
    const f = await seedTrackedFrameFixture(db, ['HARD_HAT']);
    const actorUserId = randomUUID();
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Manager','synthetic-non-login-hash')",
      [actorUserId],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), actorUserId, f.siteId],
    );
    const zones = new ZoneConfigurationService(db, new SiteConfigurationService(db));
    const service = new CameraPpePolicyService(db, zones),
      cameras = new CameraConfigurationService(db, zones, new SiteConfigurationService(db));
    const context = { actorUserId, reauthorize: async () => {} };
    const regions = await db.query<{ id: string }[]>(
      'SELECT id FROM camera_observation_region WHERE camera_id=$1 ORDER BY id',
      [f.cameraId],
    );
    const legacy = {
      commandId: randomUUID(),
      expectedConfigurationVersion: 1,
      policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      regionPolicies: regions.map((r) => ({ regionId: r.id, policy: { mode: 'INHERIT' } })),
    };
    await service.initialize(f.siteId, f.cameraId, legacy, context);
    assert.equal(
      (await cameras.readPolicyConfigurationBundleForCamera(f.cameraId)).schemaVersion,
      '2.0.0',
    );
    const upgrade = {
      ...legacy,
      commandId: randomUUID(),
      expectedConfigurationVersion: 2,
      policy: { mode: 'EXPLICIT', requiredPpe: ['MASK'] },
    };
    await assert.rejects(
      service.initialize(
        f.siteId,
        f.cameraId,
        { ...upgrade, regionPolicies: [] },
        context,
        '2.1.0',
      ),
      /Every active Region/,
    );
    await service.initialize(f.siteId, f.cameraId, upgrade, context, '2.1.0');
    assert.equal(
      (await service.initialize(f.siteId, f.cameraId, legacy, context)).replayed,
      true,
      'legacy receipts remain replayable without writes',
    );
    await assert.rejects(cameras.buildConfigurationForCamera(f.cameraId), /requires policy/);
    await assert.rejects(cameras.readConfigurationBundleForCamera(f.cameraId));
    await assert.rejects(readSavedPpePolicy(db, f.siteId, f.cameraId), /downgrade/);
    assert.equal(
      (await cameras.readPolicyConfigurationBundleForCamera(f.cameraId)).schemaVersion,
      '2.1.0',
    );
    const update = {
      commandId: randomUUID(),
      expectedConfigurationVersion: 3,
      policy: { mode: 'EXPLICIT', requiredPpe: ['MASK'] },
    };
    await service.setRegionPolicy(f.siteId, f.cameraId, regions[0]!.id, update, context, '2.1.0');
    assert.deepEqual(
      (await readSavedPpePolicy(db, f.siteId, f.cameraId, regions[0]!.id, '2.1.0')).policy,
      update.policy,
    );
    await assert.rejects(
      service.setCameraPolicy(
        f.siteId,
        f.cameraId,
        { ...update, expectedConfigurationVersion: 4 },
        { actorUserId },
        '2.1.0',
      ),
    );
    await assert.rejects(
      service.setCameraPolicy(
        f.siteId,
        f.cameraId,
        { ...update, expectedConfigurationVersion: 4 },
        {
          actorUserId,
          reauthorize: async () => {
            throw new PublicHttpException(403, { code: 'FORBIDDEN', message: 'Forbidden' });
          },
        },
        '2.1.0',
      ),
    );
    await db.query('DELETE FROM user_role_assignment WHERE user_id=$1', [actorUserId]);
    await assert.rejects(
      service.setRegionPolicy(f.siteId, f.cameraId, regions[0]!.id, update, context, '2.1.0'),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 403,
    );
    await db.transaction(async (tx) => {
      const issued = await readNegotiatedCameraPolicyBundle(tx, f.cameraId);
      assert.equal(issued.schemaVersion, '2.1.0');
    });
    // A valid later legacy header must not reopen delivery after v2.1 adoption.
    const original = await db.transaction((tx) =>
      readHistoricalIssuedCameraBundleInTransaction(tx, {
        ...f.context,
        siteId: f.siteId,
        cameraExternalId: f.cameraId,
      }),
    );
    assert.ok(original && original.schemaVersion === '1.0.0');
    const { bundleSha256: oldHash, ...oldContent } = original;
    assert.equal(oldHash, f.context.bundleSha256);
    const futureHash = computeCanonicalPayloadHash({ ...oldContent, configurationVersion: 5 });
    await db.query(
      `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,view_revision,issued_at,bundle_sha256)
      SELECT camera_id,5,site_id,camera_external_id,view_revision,issued_at,$2 FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=1`,
      [f.cameraId, futureHash],
    );
    await db.query(
      `INSERT INTO camera_configuration_bundle_region(camera_id,configuration_version,region_id,geometry_version,zone_id,policy_revision)
      SELECT camera_id,5,region_id,geometry_version,zone_id,policy_revision FROM camera_configuration_bundle_region WHERE camera_id=$1 AND configuration_version=1`,
      [f.cameraId],
    );
    await db.query('UPDATE camera SET configuration_version=5 WHERE id=$1', [f.cameraId]);
    await assert.rejects(cameras.readConfigurationBundleForCamera(f.cameraId), /requires policy/);
    await assert.rejects(cameras.readPolicyConfigurationBundleForCamera(f.cameraId));
    await assert.rejects(
      readSavedPpePolicy(db, f.siteId, f.cameraId, undefined, '2.1.0'),
      /downgrade/,
    );
    await db.query('DELETE FROM migrations WHERE name=$1', ['MaskPolicyStorage1795046400017']);
    await assert.rejects(
      new CameraPpePolicyRuntime(db, config).onModuleInit(),
      /profile is unavailable/,
    );
  } finally {
    await owned.dispose();
  }
});
