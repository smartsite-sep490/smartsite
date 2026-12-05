import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { TrackedFramePrototypeStore } from '../../src/integrations/ai/tracked-frame-storage.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { revokeCameraWorkerGeneration } from '../../src/modules/cameras/camera-worker-generations.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

const status = (value: number) => (error: unknown) =>
  error instanceof PublicHttpException && error.getStatus() === value;

test('one Backend authenticator stores exact v1.7/v2.0 and v1.8/v2.1 Camera pairs without widening recovery or scope', async () => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  db.setOptions(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: 'tracked-v17-identification-ppe', schema: db.driver.schema!, runtime: true },
    ),
  );
  try {
    await owned.initialize();
    await db.transaction((manager) =>
      new MaskPolicyStorage1795046400017().up(manager.queryRunner!),
    );
    const legacy = await seedTrackedFrameFixture(db),
      mask = await seedTrackedFrameFixture(db);
    const bind = async (fixture: typeof legacy, version: '2.0.0' | '2.1.0') => {
      const content = {
        schemaVersion: version,
        cameraId: fixture.cameraId,
        cameraExternalId: fixture.cameraId,
        configurationVersion: 2,
        viewRevision: 1,
        issuedAt: new Date().toISOString(),
        cameraPpePolicy: {
          mode: 'EXPLICIT',
          requiredPpe: [version === '2.1.0' ? 'MASK' : 'HARD_HAT'],
        },
        regions: [],
      };
      const bundleSha256 = computeCanonicalPayloadHash(content);
      await db.transaction(async (manager) => {
        await manager.query('UPDATE camera SET configuration_version=2 WHERE id=$1', [
          fixture.cameraId,
        ]);
        await manager.query(
          `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,view_revision,issued_at,bundle_sha256,schema_version,camera_ppe_policy) VALUES($1,2,$2,$1::uuid::text,1,$3,$4,$5,$6)`,
          [
            fixture.cameraId,
            fixture.siteId,
            content.issuedAt,
            bundleSha256,
            version,
            content.cameraPpePolicy,
          ],
        );
      });
      const commandId = randomUUID();
      await recordCameraConfigurationAcknowledgement(
        db,
        fixture.cameraId,
        fixture.generation.secret,
        {
          commandId,
          workerGenerationId: fixture.generation.workerGenerationId,
          streamSessionId: fixture.generation.streamSessionId,
          configurationVersion: 2,
          bundleSha256,
          viewRevision: 1,
          outcome: 'LOADED',
        },
      );
      return {
        ...fixture.context,
        receiptCommandId: commandId,
        configurationVersion: 2,
        bundleSha256,
      };
    };
    const legacyContext = await bind(legacy, '2.0.0'),
      maskContext = await bind(mask, '2.1.0');
    const configured = {
      wireVersion: '1.7.0' as const,
      profileSha256: 'a'.repeat(64),
      additionalProfiles: { '1.8.0': 'b'.repeat(64) },
      routeEpoch: randomUUID(),
      allowedCameraIds: [legacy.cameraId, mask.cameraId],
      clockToleranceMs: 1000,
    };
    const auth = new TrackedPartAuthenticator(new CameraEventAdmissionService(), configured);
    const store = new TrackedFramePrototypeStore(auth, {
      pendingTtlMs: 30000,
      maxPendingFrames: 16,
      maxPendingParts: 32,
      maxPendingPayloadBytes: 100000,
    });
    const old = { ...legacy.event(), schemaVersion: '1.7.0' };
    const maskBase = mask.event();
    const next = {
      ...maskBase,
      schemaVersion: '1.8.0',
      continuity: { ...maskBase.continuity, profileSha256: 'b'.repeat(64) },
    };
    const first = await store.store(db, old, legacyContext, legacy.generation.secret);
    const second = await store.store(db, next, maskContext, mask.generation.secret);
    assert.equal(first.receipt.kind, 'RAW_STORED');
    assert.equal(second.receipt.kind, 'RAW_STORED');
    assert.equal(
      (await db.query('SELECT count(*)::int AS count FROM ai_observation_event'))[0].count,
      2,
    );
    for (const [payload, context, secret] of [
      [old, legacyContext, legacy.generation.secret],
      [next, maskContext, mask.generation.secret],
    ] as const) {
      await db.transaction((manager) =>
        auth.recheckStored(manager, payload, context, payload.eventId),
      );
      await db.transaction((manager) =>
        auth.authenticateStored(manager, payload, context, payload.eventId, secret),
      );
    }
    await assert.rejects(
      db.transaction((manager) =>
        auth.authenticate(
          manager,
          { ...next, continuity: { ...next.continuity, profileSha256: 'a'.repeat(64) } },
          maskContext,
          mask.generation.secret,
        ),
      ),
      status(503),
    );
    await assert.rejects(
      db.transaction((manager) =>
        auth.authenticate(
          manager,
          {
            ...old,
            schemaVersion: '1.8.0',
            continuity: { ...old.continuity, profileSha256: 'b'.repeat(64) },
          },
          legacyContext,
          legacy.generation.secret,
        ),
      ),
      status(503),
    );
    await assert.rejects(
      db.transaction((manager) =>
        auth.authenticate(
          manager,
          {
            ...next,
            schemaVersion: '1.7.0',
            continuity: { ...next.continuity, profileSha256: 'a'.repeat(64) },
          },
          maskContext,
          mask.generation.secret,
        ),
      ),
      status(503),
    );
    await assert.rejects(
      db.transaction((manager) => auth.authenticate(manager, next, maskContext, 'z'.repeat(43))),
      status(401),
    );
    const scoped = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
      ...configured,
      allowedCameraIds: [legacy.cameraId],
    });
    await assert.rejects(
      db.transaction((manager) => scoped.recheckStored(manager, next, maskContext, next.eventId)),
      status(401),
    );
    await revokeCameraWorkerGeneration(
      db,
      mask.cameraId,
      [mask.cameraId],
      mask.generation.workerGenerationId,
    );
    await assert.rejects(
      db.transaction((manager) => auth.recheckStored(manager, next, maskContext, next.eventId)),
      status(401),
    );
    await db.transaction((manager) => auth.recheckStored(manager, old, legacyContext, old.eventId));
  } finally {
    await owned.dispose();
  }
});
