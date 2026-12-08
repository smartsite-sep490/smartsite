import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import type { CameraPolicyConfigurationBundleV21 } from '@smartsite/contracts/camera-policy-configuration-bundle-v21';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { readHistoricalIssuedCameraBundleInTransaction } from '../../src/modules/cameras/camera-configuration-bundle-reader.js';
import {
  readCurrentCameraPolicyBundle,
  readStoredCameraPolicyBundle,
} from '../../src/modules/cameras/camera-policy-bundle-reader.js';
import { readCameraApplicationStatus } from '../../src/modules/cameras/camera-application-status.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { preserveCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-write.js';
import { resolveIssuedPpeLocation } from '../../src/modules/cameras/camera-ppe-location.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { AlertCandidateEvaluator } from '../../src/modules/safety/alerts/alert-candidate-evaluator.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

test('v2.1 reads the exact historical camera and region policies in PostgreSQL', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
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
    await db.transaction((manager) =>
      new MaskPolicyStorage1795046400017().up(manager.queryRunner!),
    );
    const fixture = await seedTrackedFrameFixture(db, ['HARD_HAT']);
    const key = {
      ...fixture.context,
      siteId: fixture.siteId,
      cameraExternalId: fixture.cameraId,
    };
    const legacy = await db.transaction((manager) =>
      readHistoricalIssuedCameraBundleInTransaction(manager, key),
    );
    assert.ok(legacy && legacy.schemaVersion === '1.0.0');
    const content = {
      schemaVersion: '2.1.0',
      cameraId: legacy.cameraId,
      cameraExternalId: legacy.cameraExternalId,
      configurationVersion: 2,
      viewRevision: 1,
      issuedAt: '2026-11-29T00:00:00.000Z',
      cameraPpePolicy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'MASK'] },
      regions: legacy.regions.map((region, index) => ({
        regionId: region.regionId,
        geometryVersion: region.geometryVersion,
        coordinateSpace: region.coordinateSpace,
        polygon: region.polygon,
        zoneId: region.zoneId,
        policyRevision: region.policyRevision,
        ppePolicy: index === 0 ? { mode: 'EXPLICIT', requiredPpe: ['MASK'] } : { mode: 'INHERIT' },
      })),
    } satisfies Omit<CameraPolicyConfigurationBundleV21, 'bundleSha256'>;
    const issued = { ...content, bundleSha256: computeCanonicalPayloadHash(content) };
    const later = {
      ...content,
      configurationVersion: 4,
      cameraPpePolicy: { mode: 'DISABLED', reason: 'Later test policy' },
    } satisfies Omit<CameraPolicyConfigurationBundleV21, 'bundleSha256'>;

    for (const [bundle, storedHash] of [
      [content, issued.bundleSha256],
      [later, 'a'.repeat(64)],
    ] as const) {
      await db.transaction(async (manager) => {
        await manager.query('UPDATE camera SET configuration_version=$2 WHERE id=$1', [
          fixture.cameraId,
          bundle.configurationVersion,
        ]);
        await manager.query(
          `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,
             view_revision,issued_at,bundle_sha256,schema_version,camera_ppe_policy)
           VALUES($1,$2,$3,$1::uuid::text,$4,$5,$6,'2.1.0',$7)`,
          [
            bundle.cameraId,
            bundle.configurationVersion,
            fixture.siteId,
            bundle.viewRevision,
            bundle.issuedAt,
            storedHash,
            bundle.cameraPpePolicy,
          ],
        );
        for (const region of bundle.regions) {
          await manager.query(
            `INSERT INTO camera_configuration_bundle_region(camera_id,configuration_version,region_id,geometry_version,zone_id,policy_revision,ppe_policy)
             VALUES($1,$2,$3,$4,$5,$6,$7)`,
            [
              bundle.cameraId,
              bundle.configurationVersion,
              region.regionId,
              region.geometryVersion,
              region.zoneId,
              region.policyRevision,
              region.ppePolicy,
            ],
          );
        }
        if (bundle.configurationVersion === 2) {
          const nextGeometry = { ...legacy, configurationVersion: 3 };
          await manager.query('UPDATE camera SET configuration_version=3 WHERE id=$1', [
            fixture.cameraId,
          ]);
          assert.equal(
            await preserveCameraPolicyBundle(manager, fixture.siteId, nextGeometry),
            true,
          );
          const [header] = await manager.query(
            'SELECT bundle_sha256,schema_version FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=3',
            [fixture.cameraId],
          );
          assert.equal(header.schema_version, '2.1.0');
          const preserved = await readStoredCameraPolicyBundle(
            manager,
            {
              ...key,
              configurationVersion: 3,
              bundleSha256: header.bundle_sha256,
            },
            '2.1.0',
          );
          assert.deepEqual(preserved?.cameraPpePolicy, issued.cameraPpePolicy);
          assert.deepEqual(preserved?.regions, issued.regions);
        }
      });
      if (bundle.configurationVersion === 2) {
        const status = await readCameraApplicationStatus(
          db,
          fixture.siteId,
          fixture.cameraId,
          60000,
        );
        assert.equal(status.applicationState, 'PENDING');
        assert.equal(status.reasonCode, 'DESIRED_CONFIGURATION_PENDING');
        assert.equal(status.desiredRevision, 3);
        assert.equal(status.reportedRevision, 1);
        await assert.rejects(
          db.transaction((manager) => readCurrentCameraPolicyBundle(manager, fixture.cameraId)),
          (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
        );
        await assert.rejects(
          readCameraApplicationStatus(db, randomUUID(), fixture.cameraId, 60000),
          (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 404,
        );
        const [{ bundle_sha256: currentHash }] = await db.query(
          'SELECT bundle_sha256 FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=3',
          [fixture.cameraId],
        );
        await recordCameraConfigurationAcknowledgement(
          db,
          fixture.cameraId,
          fixture.generation.secret,
          {
            commandId: randomUUID(),
            workerGenerationId: fixture.generation.workerGenerationId,
            streamSessionId: fixture.generation.streamSessionId,
            configurationVersion: 3,
            viewRevision: 1,
            bundleSha256: currentHash,
            outcome: 'LOADED',
          },
        );
        const applied = await readCameraApplicationStatus(
          db,
          fixture.siteId,
          fixture.cameraId,
          60000,
        );
        assert.equal(applied.applicationState, 'LOADED');
        assert.equal(applied.reportedRevision, 3);
        assert.equal(applied.viewValidity, 'UNCONFIRMED');
      }
    }

    const requested = { ...key, configurationVersion: 2, bundleSha256: issued.bundleSha256 };
    const read = (query: typeof requested) =>
      db.transaction((manager) => readStoredCameraPolicyBundle(manager, query, '2.1.0'));
    const retained = await read(requested);
    assert.deepEqual(retained, issued);
    assert.ok(retained);

    const inside = { coordinateSpace: 'NORMALIZED_0_1', x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.9 };
    const outside = { ...inside, x1: 0, x2: 0.1 };
    const resolve = (box: typeof inside) => resolveIssuedPpeLocation(retained, box);
    assert.deepEqual(resolve(inside)?.policy, {
      scope: 'REGIONS',
      requiredPpe: ['HARD_HAT', 'MASK'],
      contributions: [
        { bindingIndex: 0, mode: 'EXPLICIT', source: 'REGION', requiredPpe: ['MASK'] },
        {
          bindingIndex: 1,
          mode: 'INHERIT',
          source: 'CAMERA_DEFAULT',
          requiredPpe: ['HARD_HAT', 'MASK'],
        },
      ],
    });
    assert.deepEqual(resolve(outside)?.policy, {
      scope: 'CAMERA',
      requiredPpe: ['HARD_HAT', 'MASK'],
      contributions: [
        {
          bindingIndex: null,
          mode: 'EXPLICIT',
          source: 'CAMERA_DEFAULT',
          requiredPpe: ['HARD_HAT', 'MASK'],
        },
      ],
    });
    assert.equal(resolve({ ...inside, y2: Number.NaN }), undefined);

    const original = fixture.event();
    const maskRegion = retained.regions[0]!;
    const event = {
      ...original,
      schemaVersion: '1.8.0',
      observations: [
        { type: 'PERSON', trackId: 1, boundingBox: inside },
        { type: 'PERSON', trackId: 2, boundingBox: outside },
        {
          type: 'PPE',
          trackId: 1,
          ppeItem: 'MASK',
          status: 'MISSING',
          regionId: maskRegion.regionId,
          geometryVersion: maskRegion.geometryVersion,
        },
        {
          type: 'PPE',
          trackId: 1,
          ppeItem: 'HARD_HAT',
          status: 'MISSING',
          regionId: maskRegion.regionId,
          geometryVersion: maskRegion.geometryVersion,
        },
        { type: 'PPE', trackId: 2, scope: 'CAMERA', ppeItem: 'HARD_HAT', status: 'MISSING' },
        { type: 'PPE', trackId: 2, scope: 'CAMERA', ppeItem: 'MASK', status: 'MISSING' },
      ],
      continuity: {
        ...original.continuity,
        subjects: [0, 1].map((personObservationIndex) => ({
          personObservationIndex,
          segmentId: randomUUID(),
          link: { kind: 'START', reason: 'INITIAL' },
        })),
      },
    };
    const evaluator = new AlertCandidateEvaluator();
    const evaluate = (
      payload: unknown,
    ): Array<{ candidateSubtype: string; trackId: number; zoneId?: string }> =>
      Reflect.apply(Reflect.get(evaluator, 'evaluateTrackedPpeV18'), evaluator, [
        payload,
        retained,
      ]);
    assert.deepEqual(
      evaluate(event).map(({ candidateSubtype, trackId, zoneId }) => ({
        candidateSubtype,
        trackId,
        zoneId,
      })),
      [
        { candidateSubtype: 'PPE_MASK_MISSING', trackId: 1, zoneId: maskRegion.zoneId },
        { candidateSubtype: 'PPE_HARD_HAT_MISSING', trackId: 2, zoneId: undefined },
        { candidateSubtype: 'PPE_MASK_MISSING', trackId: 2, zoneId: undefined },
      ],
    );
    for (const changedMask of [
      { status: 'PRESENT' },
      { geometryVersion: maskRegion.geometryVersion + 1 },
    ]) {
      const candidates = evaluate({
        ...event,
        observations: event.observations.map((item, index) =>
          index === 2 ? { ...item, ...changedMask } : item,
        ),
      });
      assert.equal(
        candidates.some((candidate) => candidate.trackId === 1),
        false,
      );
      assert.equal(candidates.filter((candidate) => candidate.trackId === 2).length, 2);
    }
    assert.equal(
      evaluate({
        ...event,
        observations: event.observations.filter(
          (item) => !('ppeItem' in item) || item.ppeItem !== 'MASK',
        ),
      }).some((candidate) => candidate.candidateSubtype === 'PPE_MASK_MISSING'),
      false,
    );
    assert.throws(
      () =>
        evaluate({
          ...event,
          observations: event.observations.map((item) =>
            'ppeItem' in item && item.ppeItem === 'MASK' ? { ...item, status: 'UNKNOWN' } : item,
          ),
        }),
      /Invalid tracked/,
    );
    assert.throws(() => evaluate({ ...event, schemaVersion: '1.7.0' }));
    assert.throws(() => evaluate({ ...event, cameraExternalId: 'wrong-camera' }));
    assert.throws(() =>
      evaluate({
        ...event,
        observations: event.observations.map((item, index) =>
          index === 2 ? { ...item, trackId: 99 } : item,
        ),
      }),
    );
    assert.equal(await read({ ...requested, siteId: randomUUID() }), undefined);
    assert.equal(await read({ ...requested, viewRevision: 2 }), undefined);
    assert.equal(await read({ ...requested, bundleSha256: 'b'.repeat(64) }), undefined);
    const unavailable = (error: unknown) =>
      error instanceof PublicHttpException && error.getStatus() === 503;
    await assert.rejects(
      readCameraApplicationStatus(db, fixture.siteId, fixture.cameraId, 60000),
      unavailable,
    );
    await assert.rejects(
      read({ ...requested, configurationVersion: 4, bundleSha256: 'a'.repeat(64) }),
      unavailable,
    );
    await assert.rejects(
      db.transaction((manager) => readStoredCameraPolicyBundle(manager, requested)),
      unavailable,
    );
    await assert.rejects(
      db.transaction((manager) =>
        preserveCameraPolicyBundle(manager, fixture.siteId, {
          ...legacy,
          configurationVersion: 5,
        }),
      ),
      unavailable,
    );
    // A newer legacy issuance after an adopted policy must not resurrect older policy rows.
    await db.query(
      `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,
        view_revision,issued_at,bundle_sha256,schema_version)
       SELECT camera_id,5,site_id,camera_external_id,view_revision,issued_at,$2,'1.0.0'
       FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=1`,
      [fixture.cameraId, 'c'.repeat(64)],
    );
    await assert.rejects(
      db.transaction((manager) =>
        preserveCameraPolicyBundle(manager, fixture.siteId, {
          ...legacy,
          configurationVersion: 6,
        }),
      ),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 409,
    );
  } finally {
    await owned.dispose();
  }
});
