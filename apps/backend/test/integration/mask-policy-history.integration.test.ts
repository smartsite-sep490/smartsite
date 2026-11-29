import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import type { CameraPolicyConfigurationBundleV21 } from '@smartsite/contracts/camera-policy-configuration-bundle-v21';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { readHistoricalIssuedCameraBundleInTransaction } from '../../src/modules/cameras/camera-configuration-bundle-reader.js';
import { readStoredCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-reader.js';
import { resolveIssuedPpeLocation } from '../../src/modules/cameras/camera-ppe-location.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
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
      configurationVersion: 3,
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
      });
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
    assert.equal(await read({ ...requested, siteId: randomUUID() }), undefined);
    assert.equal(await read({ ...requested, viewRevision: 2 }), undefined);
    assert.equal(await read({ ...requested, bundleSha256: 'b'.repeat(64) }), undefined);
    const unavailable = (error: unknown) =>
      error instanceof PublicHttpException && error.getStatus() === 503;
    await assert.rejects(
      read({ ...requested, configurationVersion: 3, bundleSha256: 'a'.repeat(64) }),
      unavailable,
    );
    await assert.rejects(
      db.transaction((manager) => readStoredCameraPolicyBundle(manager, requested)),
      unavailable,
    );
  } finally {
    await owned.dispose();
  }
});
