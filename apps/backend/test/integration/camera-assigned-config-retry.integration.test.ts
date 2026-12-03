import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  computeCanonicalPayloadHash,
  type CameraPolicyConfigurationBundle,
} from '@smartsite/contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { insertCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-write.js';
import {
  bootstrapCameraWorkerGeneration,
  revokeCameraWorkerGeneration,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

async function seedAssignedPhysicalPolicyCamera(db: DataSource) {
  const siteId = randomUUID();
  const cameraId = randomUUID();
  const externalId = `cam-40001-${cameraId.slice(0, 8)}`;
  const hostId = 'test-site-laptop-ai';
  await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Assigned Retry Site')", [
    siteId,
  ]);
  await db.query(
    "INSERT INTO camera(type,status,id,site_id,external_id,code,name,configuration_version) VALUES('ZONE','ACTIVE',$1,$2,$3,$3,'Assigned Retry Cam',1)",
    [cameraId, siteId, externalId],
  );
  const generation = await bootstrapCameraWorkerGeneration(
    db,
    cameraId,
    [cameraId],
    60_000,
    undefined,
    {
      hostId,
      sourceKind: 'LIVE',
      sourceRevision: 1,
      probeReceiptId: randomUUID(),
      activationCommandId: randomUUID(),
    },
  );
  await db.query(
    `INSERT INTO camera_view_revision(camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
     VALUES($1,1,$2,$3,'LIVE',1280,720,'UNCONFIRMED',true,clock_timestamp())`,
    [cameraId, siteId, generation.streamSessionId],
  );
  const content: Omit<CameraPolicyConfigurationBundle, 'bundleSha256'> = {
    schemaVersion: '2.0.0',
    cameraId,
    cameraExternalId: externalId,
    configurationVersion: 1,
    viewRevision: 1,
    issuedAt: new Date().toISOString(),
    cameraPpePolicy: {
      mode: 'EXPLICIT',
      requiredPpe: ['HARD_HAT', 'SAFETY_VEST', 'GLOVES', 'BOOTS', 'GOGGLES'],
    },
    regions: [],
  };
  const bundle: CameraPolicyConfigurationBundle = {
    ...content,
    bundleSha256: computeCanonicalPayloadHash(content),
  };
  await db.transaction(async (tx) => {
    await insertCameraPolicyBundle(tx, siteId, bundle);
  });
  return {
    siteId,
    cameraId,
    externalId,
    hostId,
    bundle,
    credential: {
      siteId,
      cameraId,
      generationId: generation.workerGenerationId,
      streamSessionId: generation.streamSessionId,
      secret: generation.secret,
    },
    hosts: [{ id: hostId, siteIds: ['*'] }] as const,
  };
}

/**
 * Wraps DataSource.transaction so before the caller's first SQL inside REPEATABLE READ,
 * PostgreSQL establishes the transaction snapshot (`SELECT 1`), then runs `onSnapshotEstablished`
 * on an independent DB connection to force a genuine PostgreSQL SQLSTATE 40001 on FOR SHARE OF c,g.
 */
function wrapWithConcurrentUpdateHook(
  db: DataSource,
  onSnapshotEstablished: (attempt: number) => Promise<void>,
) {
  let attempts = 0;
  const isolations: string[] = [];
  const proxy = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'transaction') {
        return (
          isolationOrCb: string | ((manager: EntityManager) => Promise<unknown>),
          maybeCb?: (manager: EntityManager) => Promise<unknown>,
        ) => {
          attempts += 1;
          const currentAttempt = attempts;
          const isolation = typeof isolationOrCb === 'string' ? isolationOrCb : 'DEFAULT';
          isolations.push(isolation);
          const cb = typeof isolationOrCb === 'function' ? isolationOrCb : maybeCb!;
          const wrappedCb = async (manager: EntityManager) => {
            // Establish REPEATABLE READ snapshot before concurrent writer commits.
            await manager.query('SELECT 1');
            await onSnapshotEstablished(currentAttempt);
            return cb(manager);
          };
          if (typeof isolationOrCb === 'string') {
            return target.transaction(
              isolationOrCb as Parameters<DataSource['transaction']>[0],
              wrappedCb,
            );
          }
          return target.transaction(wrappedCb);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    proxy,
    getAttempts: () => attempts,
    getIsolations: () => isolations,
  };
}

test('readAssignedPolicyConfigurationBundle retries real PostgreSQL 40001 on concurrent generation route update, rechecks revoked auth fail-closed, and stops at 3 attempts', async () => {
  const owned = createIsolatedTestDatabase();
  const migrationOptions = buildMigrationOptions(
    { DATABASE_URL: resolveTestDatabaseUrl() },
    { profile: 'tracked-v17-identification-ppe', schema: owned.dataSource.driver.schema! },
  );
  owned.dataSource.setOptions({ migrations: migrationOptions.migrations });
  const db = owned.dataSource;

  try {
    await owned.initialize();
    const sites = new SiteConfigurationService(db);
    const zones = new ZoneConfigurationService(db, sites);

    // 1) Exact production race: concurrent first-frame observation_route_mode update triggers PG 40001 on FOR SHARE OF c,g
    const cam1 = await seedAssignedPhysicalPolicyCamera(db);
    const routeEpoch = '00000000-0000-4000-8000-000000000001';
    const hook1 = wrapWithConcurrentUpdateHook(db, async (attempt) => {
      if (attempt === 1) {
        await db.query(
          `UPDATE camera_worker_generation
           SET observation_route_mode='EPISODE_TRACKED', tracking_route_epoch=$2
           WHERE id=$1 AND camera_id=$3 AND observation_route_mode IS NULL`,
          [cam1.credential.generationId, routeEpoch, cam1.cameraId],
        );
      }
    });
    const service1 = new CameraConfigurationService(hook1.proxy, zones, sites);
    const loaded = await service1.readAssignedPolicyConfigurationBundle(
      cam1.credential,
      cam1.hosts,
    );
    assert.equal(hook1.getAttempts(), 2, 'Expected retry after genuine PG 40001 on attempt 1');
    assert.deepEqual(hook1.getIsolations(), ['REPEATABLE READ', 'REPEATABLE READ']);
    assert.equal(loaded.bundleSha256, cam1.bundle.bundleSha256);
    assert.deepEqual(loaded.cameraPpePolicy, cam1.bundle.cameraPpePolicy);

    // 2) Fail-closed recheck on retry: concurrent generation revocation triggers PG 40001 on attempt 1,
    //    and attempt 2 MUST re-evaluate requireAssignedConfigurationAuthority and reject with HTTP 401
    const cam2 = await seedAssignedPhysicalPolicyCamera(db);
    const hook2 = wrapWithConcurrentUpdateHook(db, async (attempt) => {
      if (attempt === 1) {
        await revokeCameraWorkerGeneration(
          db,
          cam2.cameraId,
          [cam2.cameraId],
          cam2.credential.generationId,
        );
      }
    });
    const service2 = new CameraConfigurationService(hook2.proxy, zones, sites);
    await assert.rejects(
      service2.readAssignedPolicyConfigurationBundle(cam2.credential, cam2.hosts),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 401,
    );
    assert.equal(
      hook2.getAttempts(),
      2,
      'Expected revoked generation to fail closed on retry attempt 2',
    );

    // 3) Bounded max 3 attempts: 3 consecutive real PG 40001 updates on camera row exhaust retry and return 503
    const cam3 = await seedAssignedPhysicalPolicyCamera(db);
    const hook3 = wrapWithConcurrentUpdateHook(db, async (attempt) => {
      await db.query('UPDATE camera SET name = $2 WHERE id = $1', [
        cam3.cameraId,
        `Assigned Retry Cam ${attempt}`,
      ]);
    });
    const service3 = new CameraConfigurationService(hook3.proxy, zones, sites);
    await assert.rejects(
      service3.readAssignedPolicyConfigurationBundle(cam3.credential, cam3.hosts),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
    );
    assert.equal(hook3.getAttempts(), 3, 'Expected retry loop to stop after exactly 3 attempts');
  } finally {
    await owned.dispose();
  }
});
