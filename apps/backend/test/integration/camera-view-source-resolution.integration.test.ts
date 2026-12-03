import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { EntityManager } from 'typeorm';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { CameraEntity, SiteEntity, UserEntity } from '../../src/database/entities/index.js';
import { CameraViewSourceDimensions1795950000000 } from '../../src/database/migrations/1795950000000-CameraViewSourceDimensions.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { recordCameraConfigurationBundle } from '../../src/modules/cameras/camera-configuration-bundles.js';
import type { CameraConfigurationImageService } from '../../src/modules/cameras/camera-configuration-image.service.js';
import { CameraConfigurationReferenceService } from '../../src/modules/cameras/camera-configuration-reference.service.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { resolveRegionReference } from '../../src/modules/cameras/camera-region-reference-write.js';
import { provisionCameraWorkerGeneration } from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

const status = (expected: number) => (error: unknown) =>
  error instanceof PublicHttpException && error.getStatus() === expected;

test('CameraViewSourceDimensions migration and strict 1920x1080 tracked authentication on isolated PostgreSQL', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const migration = new CameraViewSourceDimensions1795950000000();
  try {
    await owned.initialize();

    await t.test('empty rollback and re-apply preserve constraints', async () => {
      const name = CameraViewSourceDimensions1795950000000.name;
      assert.deepEqual(await db.query('SELECT name FROM migrations WHERE name=$1', [name]), [
        { name },
      ]);
      // Target this migration even when newer application migrations follow it.
      await db.transaction(async (manager) => {
        assert.ok(manager.queryRunner);
        await migration.down(manager.queryRunner);
        const [columns] = await manager.query(`SELECT count(*)::int AS count
          FROM information_schema.columns WHERE table_schema=current_schema()
          AND table_name IN ('camera_view_revision','camera_configuration_reference')
          AND column_name IN ('source_width','source_height')`);
        assert.equal(columns.count, 0);
      });
      await db.transaction(async (manager) => {
        assert.ok(manager.queryRunner);
        await migration.up(manager.queryRunner);
      });
    });

    const siteId = randomUUID();
    const cameraId = randomUUID();
    const legacyCameraId = randomUUID();
    const actorId = randomUUID();
    const externalId = `SYNTH-HD-${randomUUID()}`;
    const legacyExternalId = `SYNTH-LEGACY-${randomUUID()}`;

    await db
      .getRepository(SiteEntity)
      .insert({ id: siteId, code: siteId, name: 'Synthetic HD Source Resolution Site' });
    await db.getRepository(UserEntity).insert({
      id: actorId,
      username: actorId,
      displayName: 'Synthetic manager',
      passwordHash: 'synthetic-unused-hash',
    });
    await db.getRepository(CameraEntity).insert([
      {
        type: 'ZONE' as const,
        gateId: null,
        id: cameraId,
        siteId,
        externalId,
        code: cameraId,
        name: 'Synthetic Tapo 1080p Camera',
      },
      {
        type: 'ZONE' as const,
        gateId: null,
        id: legacyCameraId,
        siteId,
        externalId: legacyExternalId,
        code: legacyCameraId,
        name: 'Synthetic Legacy 720p Camera',
      },
    ]);

    const generation = await provisionCameraWorkerGeneration(db, cameraId, [cameraId], 120000);
    const legacyGeneration = await provisionCameraWorkerGeneration(
      db,
      legacyCameraId,
      [legacyCameraId],
      120000,
    );

    await t.test(
      'DB check constraints reject partial, undersized, or oversized source dims',
      async () => {
        await assert.rejects(
          db.query(
            `INSERT INTO camera_view_revision
               (camera_id,revision,site_id,session_id,source_kind,width,height,source_width,source_height,view_validity,is_current,created_at,retired_at)
             VALUES ($1,99,$2,$3,'LIVE',1280,720,1920,NULL,'UNCONFIRMED',false,clock_timestamp(),clock_timestamp())`,
            [cameraId, siteId, generation.streamSessionId],
          ),
          /chk_camera_view_source_dimensions/,
        );
        await assert.rejects(
          db.query(
            `INSERT INTO camera_view_revision
               (camera_id,revision,site_id,session_id,source_kind,width,height,source_width,source_height,view_validity,is_current,created_at,retired_at)
             VALUES ($1,98,$2,$3,'LIVE',1280,720,640,360,'UNCONFIRMED',false,clock_timestamp(),clock_timestamp())`,
            [cameraId, siteId, generation.streamSessionId],
          ),
          /chk_camera_view_source_dimensions/,
        );
        await assert.rejects(
          db.query(
            `INSERT INTO camera_view_revision
               (camera_id,revision,site_id,session_id,source_kind,width,height,source_width,source_height,view_validity,is_current,created_at,retired_at)
             VALUES ($1,97,$2,$3,'LIVE',1280,720,4097,4097,'UNCONFIRMED',false,clock_timestamp(),clock_timestamp())`,
            [cameraId, siteId, generation.streamSessionId],
          ),
          /chk_camera_view_source_dimensions/,
        );
      },
    );

    let emitMode: 'legacy' | 'hd1920' | 'explicit1280' = 'legacy';
    const images = {
      async read(_token: string, requestedSite: string, requestedCamera: string) {
        const capturedAt = new Date();
        const isLegacy = requestedCamera === legacyCameraId;
        const sourceDims = isLegacy
          ? {}
          : emitMode === 'hd1920'
            ? { sourceWidth: 1920, sourceHeight: 1080 }
            : emitMode === 'explicit1280'
              ? { sourceWidth: 1280, sourceHeight: 720 }
              : {};
        return {
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          siteId: requestedSite,
          cameraId: requestedCamera,
          configurationVersion: 1,
          referenceExpiresAt: new Date(capturedAt.getTime() + 300000).toISOString(),
          frame: {
            cameraExternalId: isLegacy ? legacyExternalId : externalId,
            sessionId: isLegacy ? legacyGeneration.streamSessionId : generation.streamSessionId,
            sequenceNumber: '1',
            capturedAt: capturedAt.toISOString(),
            width: 1280,
            height: 720,
            ...sourceDims,
            imageSha256: 'a'.repeat(64),
            imageDataUrl: 'SYNTHETIC_IMAGE_ADAPTER_NO_CAMERA',
          },
        };
      },
      async authorize(_token: string, _requestedSite: string, manager?: EntityManager) {
        if (manager) assert.equal(manager.queryRunner?.isTransactionActive, true);
        return actorId;
      },
    } as unknown as CameraConfigurationImageService;

    const service = new CameraConfigurationReferenceService(db, images);

    await t.test(
      'upgrading from legacy 1280x720 to 1920x1080 provenance rotates viewRevision, persists source dimensions, and validates resolveRegionReference',
      async () => {
        const legacyRef = await service.read('fixture-token', siteId, cameraId);
        assert.equal(legacyRef.reference.viewRevision, 1);
        assert.equal(legacyRef.reference.sourceWidth, undefined);

        // Switching legacy (null/null) -> explicit equal (1280/720) in same session rotates view
        // so resolveRegionReference() never rejects its own newly issued reference (P1-1).
        emitMode = 'explicit1280';
        const explicitRef = await service.read('fixture-token', siteId, cameraId);
        assert.equal(explicitRef.reference.viewRevision, 2);
        assert.equal(explicitRef.reference.sourceWidth, 1280);
        assert.equal(explicitRef.reference.sourceHeight, 720);

        const polygon = {
          coordinates: [
            [0.1, 0.1],
            [0.9, 0.1],
            [0.9, 0.9],
            [0.1, 0.9],
          ] as const,
        };
        const resolvedExplicit = await db.transaction(async (manager) => {
          const camera = await manager.getRepository(CameraEntity).findOneByOrFail({
            id: cameraId,
            siteId,
          });
          return resolveRegionReference(
            manager,
            camera,
            {
              token: 'fixture-token',
              command: {
                referenceId: explicitRef.reference.referenceId,
                viewRevision: 2,
                expectedConfigurationVersion: 1,
                confirmReferenceView: true,
                polygon,
              },
            },
            actorId,
          );
        });
        assert.equal(resolvedExplicit.viewRevision, '2');

        emitMode = 'hd1920';
        const hdRef = await service.read('fixture-token', siteId, cameraId);
        assert.equal(hdRef.reference.viewRevision, 3);
        assert.equal(hdRef.reference.width, 1280);
        assert.equal(hdRef.reference.height, 720);
        assert.equal(hdRef.reference.sourceWidth, 1920);
        assert.equal(hdRef.reference.sourceHeight, 1080);

        // Concurrent/subsequent read with identical 1920x1080 shares viewRevision 3.
        const hdRef2 = await service.read('fixture-token', siteId, cameraId);
        assert.equal(hdRef2.reference.viewRevision, 3);

        // resolveRegionReference accepts current v3 (1920x1080) and rejects stale v1/v2 with 409.
        const resolvedHd = await db.transaction(async (manager) => {
          const camera = await manager.getRepository(CameraEntity).findOneByOrFail({
            id: cameraId,
            siteId,
          });
          return resolveRegionReference(
            manager,
            camera,
            {
              token: 'fixture-token',
              command: {
                referenceId: hdRef.reference.referenceId,
                viewRevision: 3,
                expectedConfigurationVersion: 1,
                confirmReferenceView: true,
                polygon,
              },
            },
            actorId,
          );
        });
        assert.equal(resolvedHd.viewRevision, '3');

        await assert.rejects(
          db.transaction(async (manager) => {
            const camera = await manager.getRepository(CameraEntity).findOneByOrFail({
              id: cameraId,
              siteId,
            });
            return resolveRegionReference(
              manager,
              camera,
              {
                token: 'fixture-token',
                command: {
                  referenceId: legacyRef.reference.referenceId,
                  viewRevision: 1,
                  expectedConfigurationVersion: 1,
                  confirmReferenceView: true,
                  polygon,
                },
              },
              actorId,
            );
          }),
          status(409),
        );

        const [persisted] = await db.query(
          'SELECT width, height, source_width, source_height FROM camera_view_revision WHERE camera_id=$1 AND revision=3',
          [cameraId],
        );
        assert.deepEqual(persisted, {
          width: 1280,
          height: 720,
          source_width: 1920,
          source_height: 1080,
        });

        // Immutability trigger blocks mutating source_width/source_height on persisted views.
        await assert.rejects(
          db.query(
            'UPDATE camera_view_revision SET source_width=2560 WHERE camera_id=$1 AND revision=3',
            [cameraId],
          ),
          /retirement only/,
        );

        // Populated provenance refuses rollback.
        await assert.rejects(
          db.transaction(async (manager) => {
            assert.ok(manager.queryRunner);
            await migration.down(manager.queryRunner);
          }),
          /provenance must be retained/,
        );
      },
    );

    await t.test(
      'TrackedPartAuthenticator enforces strict 1920x1080 match for high-res view and strict 1280x720 for legacy view',
      async () => {
        await service.read('fixture-token', siteId, legacyCameraId);
        const zones = new ZoneConfigurationService(db, new SiteConfigurationService(db));
        for (const [cid, ext] of [
          [cameraId, externalId],
          [legacyCameraId, legacyExternalId],
        ] as const) {
          await db.transaction(async (manager) => {
            await recordCameraConfigurationBundle(
              manager,
              await manager.getRepository(CameraEntity).findOneByOrFail({ id: cid }),
              {
                schemaVersion: '1.0.0',
                configurationVersion: 1,
                cameraExternalId: ext,
                regions: [],
              },
              zones,
            );
          });
        }

        const [{ bundle_sha256: hdBundle }] = await db.query(
          'SELECT bundle_sha256 FROM camera_configuration_bundle WHERE camera_id=$1',
          [cameraId],
        );
        const [{ bundle_sha256: legacyBundle }] = await db.query(
          'SELECT bundle_sha256 FROM camera_configuration_bundle WHERE camera_id=$1',
          [legacyCameraId],
        );

        const hdAck = {
          commandId: randomUUID(),
          workerGenerationId: generation.workerGenerationId,
          streamSessionId: generation.streamSessionId,
          configurationVersion: 1,
          bundleSha256: hdBundle,
          viewRevision: 3,
          outcome: 'LOADED',
        };
        const legacyAck = {
          commandId: randomUUID(),
          workerGenerationId: legacyGeneration.workerGenerationId,
          streamSessionId: legacyGeneration.streamSessionId,
          configurationVersion: 1,
          bundleSha256: legacyBundle,
          viewRevision: 1,
          outcome: 'LOADED',
        };
        await recordCameraConfigurationAcknowledgement(db, cameraId, generation.secret, hdAck);
        await recordCameraConfigurationAcknowledgement(
          db,
          legacyCameraId,
          legacyGeneration.secret,
          legacyAck,
        );

        const auth = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
          profileSha256: 'a'.repeat(64),
          allowedCameraIds: [cameraId, legacyCameraId],
          clockToleranceMs: 1000,
          routeEpoch: '00000000-0000-4000-8000-000000000001',
        });

        const makeEvent = (ext: string, sess: string, width: number, height: number) => ({
          schemaVersion: '1.5.0',
          eventId: randomUUID(),
          cameraExternalId: ext,
          streamSessionId: sess,
          capturedAt: new Date().toISOString(),
          frameDimensions: { width, height },
          framePartition: {
            frameId: randomUUID(),
            sequenceNumber: '1',
            partIndex: 0,
            partCount: 1,
          },
          observations: [],
          evidence: [],
          continuity: {
            schemaVersion: '1.0.0',
            profileSha256: 'a'.repeat(64),
            coverage: { status: 'COMPLETE' },
            subjects: [],
            retiredSegments: [],
          },
        });

        const hdContext = {
          schemaVersion: '1.0.0',
          cameraId,
          workerGenerationId: generation.workerGenerationId,
          streamSessionId: generation.streamSessionId,
          configurationVersion: 1,
          bundleSha256: hdBundle,
          viewRevision: 3,
          receiptCommandId: hdAck.commandId,
          sourceKind: 'LIVE',
        };
        const legacyContext = {
          schemaVersion: '1.0.0',
          cameraId: legacyCameraId,
          workerGenerationId: legacyGeneration.workerGenerationId,
          streamSessionId: legacyGeneration.streamSessionId,
          configurationVersion: 1,
          bundleSha256: legacyBundle,
          viewRevision: 1,
          receiptCommandId: legacyAck.commandId,
          sourceKind: 'LIVE',
        };

        // High-res viewRevision 2 (1280x720 JPEG, source 1920x1080): accepts ONLY 1920x1080.
        const admittedHd = await db.transaction((m) =>
          auth.authenticate(
            m,
            makeEvent(externalId, generation.streamSessionId, 1920, 1080),
            hdContext,
            generation.secret,
          ),
        );
        assert.equal(admittedHd.cameraId, cameraId);

        for (const [w, h] of [
          [1280, 720],
          [640, 360],
          [1920, 1081],
        ] as const) {
          await assert.rejects(
            db.transaction((m) =>
              auth.authenticate(
                m,
                makeEvent(externalId, generation.streamSessionId, w, h),
                hdContext,
                generation.secret,
              ),
            ),
            status(409),
          );
        }

        // Legacy viewRevision 1 (1280x720, NULL/NULL): accepts ONLY 1280x720, rejects 1920x1080.
        const admittedLegacy = await db.transaction((m) =>
          auth.authenticate(
            m,
            makeEvent(legacyExternalId, legacyGeneration.streamSessionId, 1280, 720),
            legacyContext,
            legacyGeneration.secret,
          ),
        );
        assert.equal(admittedLegacy.cameraId, legacyCameraId);
        await assert.rejects(
          db.transaction((m) =>
            auth.authenticate(
              m,
              makeEvent(legacyExternalId, legacyGeneration.streamSessionId, 1920, 1080),
              legacyContext,
              legacyGeneration.secret,
            ),
          ),
          status(409),
        );
      },
    );
  } finally {
    await owned.dispose();
  }
});
