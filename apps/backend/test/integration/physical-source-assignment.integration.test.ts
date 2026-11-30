import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  bootstrapCameraWorkerGeneration,
  renewCameraWorkerGeneration,
  revokeCameraWorkerGeneration,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { PhysicalSourceAssignment1795824000002 } from '../../src/database/migrations/1795824000002-PhysicalSourceAssignment.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { requireAssignedConfigurationAuthority } from '../../src/modules/cameras/camera-assigned-configuration-authority.js';

test('physical assignment issuance, immutable history, renewal and rollback in PostgreSQL', async (t) => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    await owned.dataSource.transaction(async (manager) =>
      new PhysicalSourceAssignment1795824000002().up(manager.queryRunner!),
    );
    const db = owned.dataSource,
      site = randomUUID(),
      camera = randomUUID(),
      legacy = randomUUID();
    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Assignment test')", [
      site,
    ]);
    for (const id of [camera, legacy])
      await db.query(
        "INSERT INTO camera(id,site_id,type,status,external_id,code,name) VALUES($1,$2,'ZONE','ACTIVE',$1::uuid::text,$1::uuid::text,'Assignment test')",
        [id, site],
      );
    const assignment = {
      hostId: 'edge-a',
      sourceKind: 'LIVE' as const,
      sourceRevision: 1,
      probeReceiptId: randomUUID(),
      activationCommandId: randomUUID(),
    };
    const generation = await bootstrapCameraWorkerGeneration(
      db,
      camera,
      [camera],
      60000,
      undefined,
      assignment,
    );
    await t.test(
      'configuration authority binds active generation, Site, session and configured host',
      async () => {
        const credential = {
          siteId: site,
          cameraId: camera,
          generationId: generation.workerGenerationId,
          streamSessionId: generation.streamSessionId,
          secret: generation.secret,
        };
        const hosts = [{ id: assignment.hostId, siteIds: [site] }];
        await db.transaction((manager) =>
          requireAssignedConfigurationAuthority(manager, credential, hosts),
        );
        for (const patch of [
          { siteId: randomUUID() },
          { cameraId: randomUUID() },
          { generationId: randomUUID() },
          { streamSessionId: randomUUID() },
          { secret: 'x'.repeat(43) },
          { secret: 'malformed' },
        ])
          await assert.rejects(
            db.transaction((manager) =>
              requireAssignedConfigurationAuthority(manager, { ...credential, ...patch }, hosts),
            ),
          );
        for (const denied of [
          [],
          [{ id: 'other-host', siteIds: [site] }],
          [{ id: assignment.hostId, siteIds: [randomUUID()] }],
        ])
          await assert.rejects(
            db.transaction((manager) =>
              requireAssignedConfigurationAuthority(manager, credential, denied),
            ),
          );
      },
    );
    await t.test('stores the exact assignment at issuance', async () => {
      const [row] = await db.query(
        'SELECT physical_host_id,physical_source_kind,physical_source_revision,physical_probe_receipt_id,physical_activation_command_id FROM camera_worker_generation WHERE id=$1',
        [generation.workerGenerationId],
      );
      assert.deepEqual(row, {
        physical_host_id: 'edge-a',
        physical_source_kind: 'LIVE',
        physical_source_revision: '1',
        physical_probe_receipt_id: assignment.probeReceiptId,
        physical_activation_command_id: assignment.activationCommandId,
      });
    });
    await t.test('rejects each mutation, including clearing all fields', async () => {
      const mutations = [
        "physical_host_id='other'",
        "physical_source_kind='REPLAY'",
        'physical_source_revision=2',
        `physical_probe_receipt_id='${randomUUID()}'`,
        `physical_activation_command_id='${randomUUID()}'`,
        'physical_host_id=NULL,physical_source_kind=NULL,physical_source_revision=NULL,physical_probe_receipt_id=NULL,physical_activation_command_id=NULL',
      ];
      for (const change of mutations)
        await assert.rejects(
          db.query('UPDATE camera_worker_generation SET ' + change + ' WHERE id=$1', [
            generation.workerGenerationId,
          ]),
          /Physical assignment is immutable/,
        );
    });
    await t.test('legacy generations remain usable but cannot gain metadata later', async () => {
      const old = await bootstrapCameraWorkerGeneration(db, legacy, [legacy], 60000);
      const [row] = await db.query(
        'SELECT physical_host_id FROM camera_worker_generation WHERE id=$1',
        [old.workerGenerationId],
      );
      assert.equal(row.physical_host_id, null);
      await assert.rejects(
        db.query("UPDATE camera_worker_generation SET physical_host_id='edge-a' WHERE id=$1", [
          old.workerGenerationId,
        ]),
        /Physical assignment is immutable/,
      );
    });
    await t.test(
      'renewal cannot silently strip assignment or change activation command',
      async () => {
        await assert.rejects(
          renewCameraWorkerGeneration(
            db,
            camera,
            [camera],
            60000,
            undefined,
            generation.workerGenerationId,
            randomUUID(),
          ),
          /explicitly renewed/,
        );
        await assert.rejects(
          renewCameraWorkerGeneration(
            db,
            camera,
            [camera],
            60000,
            undefined,
            generation.workerGenerationId,
            randomUUID(),
            undefined,
            assignment,
          ),
          /activation command changed/,
        );
      },
    );
    await t.test(
      'new generation receives explicit new metadata while old history persists',
      async () => {
        const next = { ...assignment, sourceRevision: 2, activationCommandId: randomUUID() };
        const renewed = await renewCameraWorkerGeneration(
          db,
          camera,
          [camera],
          60000,
          undefined,
          generation.workerGenerationId,
          next.activationCommandId,
          undefined,
          next,
        );
        const rows = await db.query(
          'SELECT id,physical_source_revision,is_current FROM camera_worker_generation WHERE camera_id=$1 ORDER BY physical_source_revision',
          [camera],
        );
        assert.deepEqual(rows, [
          { id: generation.workerGenerationId, physical_source_revision: '1', is_current: false },
          { id: renewed.workerGenerationId, physical_source_revision: '2', is_current: true },
        ]);
        await revokeCameraWorkerGeneration(db, camera, [camera], renewed.workerGenerationId);
      },
    );
    await t.test('rollback refuses losing populated history', async () => {
      await assert.rejects(
        db.transaction(async (manager) =>
          new PhysicalSourceAssignment1795824000002().down(manager.queryRunner!),
        ),
        /history must be preserved/,
      );
    });
    await t.test('failed local delivery rolls back both assignment and generation', async () => {
      const id = randomUUID();
      await db.query(
        "INSERT INTO camera(id,site_id,type,status,external_id,code,name) VALUES($1,$2,'ZONE','ACTIVE',$1::uuid::text,$1::uuid::text,'Delivery test')",
        [id, site],
      );
      await assert.rejects(
        bootstrapCameraWorkerGeneration(
          db,
          id,
          [id],
          60000,
          async () => {
            throw new Error('delivery failure');
          },
          assignment,
        ),
        /delivery failure/,
      );
      const [row] = await db.query(
        'SELECT count(*) AS count FROM camera_worker_generation WHERE camera_id=$1',
        [id],
      );
      assert.equal(row.count, '0');
    });
  } finally {
    await owned.dispose();
  }
});

test('physical assignment migration rolls back and reapplies before assignment use', async () => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    await owned.dataSource.transaction(async (manager) =>
      new PhysicalSourceAssignment1795824000002().up(manager.queryRunner!),
    );
    await owned.dataSource.transaction(async (manager) =>
      new PhysicalSourceAssignment1795824000002().down(manager.queryRunner!),
    );
    await owned.dataSource.transaction(async (manager) =>
      new PhysicalSourceAssignment1795824000002().up(manager.queryRunner!),
    );
    assert.deepEqual(
      await owned.dataSource.query('SELECT physical_host_id FROM camera_worker_generation LIMIT 1'),
      [],
    );
  } finally {
    await owned.dispose();
  }
});
