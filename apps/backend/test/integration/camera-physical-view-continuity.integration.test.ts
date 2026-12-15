import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hasPhysicalViewContinuity } from '../../src/modules/cameras/camera-physical-view-continuity.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import type { CameraEntity } from '../../src/database/entities/camera.entity.js';
import { CameraStatus } from '../../src/database/entities/enums.js';
import { resolveRegionReference } from '../../src/modules/cameras/camera-region-reference-write.js';

test('physical view continuation requires an uninterrupted accepted source in PostgreSQL', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  db.setOptions({ migrations: [], entities: [] });
  const camera = randomUUID(),
    site = randomUUID(),
    previous = randomUUID(),
    current = randomUUID();
  try {
    await owned.initialize();
    assert.equal(
      await hasPhysicalViewContinuity(db.manager, camera, site, previous, current),
      false,
    );
    await db.query(`CREATE TABLE camera_worker_generation (
      id uuid PRIMARY KEY, camera_id uuid NOT NULL, site_id uuid NOT NULL,
      stream_session_id uuid NOT NULL, is_current boolean NOT NULL,
      issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
      superseded_at timestamptz, revoked_at timestamptz,
      physical_host_id text, physical_source_kind text, physical_source_revision text,
      physical_probe_receipt_id uuid
    )`);
    const probe = randomUUID();
    await db.query(
      `INSERT INTO camera_worker_generation
      VALUES ($1,$2,$3,$4,false,now()-interval '2 minute',now()+interval '1 hour',now()-interval '1 minute',NULL,'fixture-host','LIVE','2',$7),
             ($5,$2,$3,$6,true,now()-interval '1 minute',now()+interval '1 hour',NULL,NULL,'fixture-host','LIVE','2',$7)`,
      [randomUUID(), camera, site, previous, randomUUID(), current, probe],
    );
    await t.test('accepted renewal continues the same physical view', async () => {
      assert.equal(
        await hasPhysicalViewContinuity(db.manager, camera, site, previous, current),
        true,
      );
    });
    await t.test('unknown sessions and cross-scope requests fail closed', async () => {
      for (const ids of [
        [randomUUID(), site, previous, current],
        [camera, randomUUID(), previous, current],
        [camera, site, previous, randomUUID()],
      ]) {
        assert.equal(
          await hasPhysicalViewContinuity(db.manager, ...(ids as [string, string, string, string])),
          false,
        );
      }
    });
    const changes = [
      'revoked_at=now()',
      "expires_at=now()-interval '1 second'",
      'is_current=false',
      "physical_host_id='another-host'",
      "physical_source_kind='REPLAY'",
      "physical_source_revision='3'",
      'physical_probe_receipt_id=NULL',
    ];
    for (const change of changes) {
      await t.test(`rejects changed authority ${change.split('=')[0]}`, async () => {
        const runner = db.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          await runner.query(
            `UPDATE camera_worker_generation SET ${change} WHERE stream_session_id=$1`,
            [current],
          );
          assert.equal(
            await hasPhysicalViewContinuity(runner.manager, camera, site, previous, current),
            false,
          );
        } finally {
          await runner.rollbackTransaction();
          await runner.release();
        }
      });
    }
    await t.test('rejects a source change between matching endpoint generations', async () => {
      const runner = db.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        await runner.query(
          `INSERT INTO camera_worker_generation
          VALUES ($1,$2,$3,$4,false,now()-interval '90 second',now()+interval '1 hour',now()-interval '80 second',NULL,'another-host','LIVE','2',$5)`,
          [randomUUID(), camera, site, randomUUID(), probe],
        );
        assert.equal(
          await hasPhysicalViewContinuity(runner.manager, camera, site, previous, current),
          false,
        );
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
    });

    // The save resolver consumes these columns under the camera lock held by its caller.
    await db.query(`CREATE TABLE camera_view_revision (
      camera_id uuid, site_id uuid, revision bigint, session_id uuid,
      source_kind text, width integer, height integer, source_width integer,
      source_height integer, retired_at timestamptz, is_current boolean
    )`);
    await db.query(`CREATE TABLE camera_configuration_reference (
      id uuid, camera_id uuid, site_id uuid, view_revision bigint,
      configuration_version integer, session_id uuid, source_kind text,
      width integer, height integer, source_width integer, source_height integer,
      issued_at timestamptz, expires_at timestamptz
    )`);
    const reference = randomUUID(),
      actor = randomUUID();
    await db.query(
      `INSERT INTO camera_view_revision
      VALUES ($1,$2,1,$3,'LIVE',1280,720,1920,1080,NULL,true)`,
      [camera, site, previous],
    );
    await db.query(
      `INSERT INTO camera_configuration_reference
      VALUES ($1,$2,$3,1,3,$4,'LIVE',1280,720,1920,1080,now()-interval '1 second',now()+interval '5 minute')`,
      [reference, camera, site, current],
    );
    const cameraScope = {
      id: camera,
      siteId: site,
      status: CameraStatus.ACTIVE,
      configurationVersion: 3,
    } as CameraEntity;
    const binding = {
      token: 'synthetic-caller-authorized-token',
      command: {
        expectedConfigurationVersion: 3,
        referenceId: reference,
        viewRevision: 1,
        confirmReferenceView: true as const,
        polygon: {
          coordinates: [
            [0, 0],
            [1, 0],
            [1, 1],
          ] as [number, number][],
        },
      },
    };
    await t.test(
      'saving a reference from the renewed session preserves view provenance',
      async () => {
        const result = await db.transaction((manager) =>
          resolveRegionReference(manager, cameraScope, binding, actor),
        );
        assert.equal(result.referenceId, reference);
        assert.equal(result.viewRevision, '1');
        assert.equal(result.confirmedByUserId, actor);
        const [view] = await db.query(
          'SELECT session_id FROM camera_view_revision WHERE camera_id=$1',
          [camera],
        );
        const [savedReference] = await db.query(
          'SELECT session_id FROM camera_configuration_reference WHERE id=$1',
          [reference],
        );
        assert.equal(view.session_id, previous);
        assert.equal(savedReference.session_id, current);
      },
    );
    await t.test('revocation after reference issuance blocks saving geometry', async () => {
      const runner = db.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        await runner.query(
          'UPDATE camera_worker_generation SET revoked_at=now() WHERE stream_session_id=$1',
          [current],
        );
        await assert.rejects(
          resolveRegionReference(runner.manager, cameraScope, binding, actor),
          (error: unknown) => (error as { getStatus(): number }).getStatus() === 409,
        );
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
    });
  } finally {
    await owned.dispose();
  }
});
