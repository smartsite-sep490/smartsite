import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { inspectTrackedFrameParts } from '../../src/integrations/ai/tracked-frame-parts.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

test('Mask storage preserves predecessor constraints and binds v1.8 to a tracked generation', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  db.setOptions(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      {
        profile: 'tracked-v17-identification-ppe-authority',
        schema: db.driver.schema!,
        runtime: true,
      },
    ),
  );
  try {
    await owned.initialize();
    const fixture = await seedTrackedFrameFixture(db);
    const routeEpoch = randomUUID();
    await db.query(
      "UPDATE camera_worker_generation SET observation_route_mode='EPISODE_TRACKED',tracking_route_epoch=$2 WHERE id=$1",
      [fixture.generation.workerGenerationId, routeEpoch],
    );
    const migration = new MaskPolicyStorage1795046400017();
    const up = () => db.transaction((manager) => migration.up(manager.queryRunner!));
    const down = () => db.transaction((manager) => migration.down(manager.queryRunner!));
    const checks = () =>
      db.query(`SELECT c.conname,pg_get_constraintdef(c.oid) AS definition
        FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
        JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname=current_schema()
        AND c.contype='c' AND r.relname IN
          ('ai_observation_event','camera_worker_generation','camera_configuration_bundle')
        ORDER BY r.relname,c.conname`);
    const original = await checks();
    const baseEvent = fixture.event();
    const mask = {
      ...baseEvent,
      schemaVersion: '1.8.0',
      observations: [
        {
          type: 'PERSON',
          trackId: 1,
          boundingBox: { coordinateSpace: 'NORMALIZED_0_1', x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.8 },
        },
        { type: 'PPE', trackId: 1, scope: 'CAMERA', ppeItem: 'MASK', status: 'MISSING' },
      ],
      continuity: {
        ...baseEvent.continuity,
        subjects: [
          {
            personObservationIndex: 0,
            segmentId: randomUUID(),
            link: { kind: 'START', reason: 'INITIAL' },
          },
        ],
      },
    };
    const insertBundle = (policy: unknown) =>
      db.query(
        `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,
           camera_external_id,view_revision,issued_at,bundle_sha256,schema_version,camera_ppe_policy)
         VALUES($1,2,$2,$1::uuid::text,1,clock_timestamp(),$3,'2.1.0',$4)`,
        [fixture.cameraId, fixture.siteId, 'f'.repeat(64), policy],
      );
    const maskPolicy = { mode: 'EXPLICIT', requiredPpe: ['MASK'] };
    const insertPart = (payload: typeof mask) =>
      db.query(
        `INSERT INTO ai_observation_event(event_id,payload_hash,camera_external_id,resolved_camera_id,
           stream_session_id,captured_at,raw_payload,processing_status,tracking_scope_sha256,
           tracking_generation_id,tracking_site_id,tracking_frame_id,tracking_source_sequence,
           tracking_part_index,tracking_part_count,tracking_frame_state,tracking_pending_until,
           tracking_transport_ack,safety_route_mode,safety_route_epoch)
         VALUES($1,$2,$3::uuid::text,$3,$4,$5,$6,'PROCESSED',$7,$8,$9,$10,$11,0,1,
           'PENDING_PARTS',clock_timestamp()+INTERVAL '1 minute','{}','EPISODE_TRACKED',$12)`,
        [
          payload.eventId,
          computeCanonicalPayloadHash(payload),
          fixture.cameraId,
          payload.streamSessionId,
          payload.capturedAt,
          payload,
          'a'.repeat(64),
          fixture.generation.workerGenerationId,
          fixture.siteId,
          payload.framePartition.frameId,
          payload.framePartition.sequenceNumber,
          routeEpoch,
        ],
      );

    await t.test(
      'old constraints reject new storage and empty rollback restores exact definitions',
      async () => {
        await assert.rejects(insertBundle(maskPolicy), /chk_camera_bundle_/);
        await assert.rejects(
          insertPart(mask),
          /chk_(ai_event_tracking_fields|generation_tracked_wire_version)/,
        );
        await up();
        const widened = await checks();
        assert.equal(widened.length, original.length + 1);
        await assert.rejects(up(), /constraint source pin changed/);
        assert.deepEqual(await checks(), widened);
        await down();
        assert.deepEqual(await checks(), original);
        await up();
        assert.deepEqual(await checks(), widened);
      },
    );

    await t.test(
      'Mask parts require tracking and cannot mix wire versions within a generation',
      async () => {
        await assert.rejects(
          db.query(
            `INSERT INTO ai_observation_event(event_id,payload_hash,camera_external_id,
             resolved_camera_id,stream_session_id,captured_at,raw_payload,processing_status)
           VALUES($1,$2,$3::uuid::text,NULL,$4,$5,$6,'PROCESSED')`,
            [
              mask.eventId,
              computeCanonicalPayloadHash(mask),
              fixture.cameraId,
              mask.streamSessionId,
              mask.capturedAt,
              mask,
            ],
          ),
          /chk_v18_requires_tracked_route/,
        );
        await insertPart(mask);
        const [{ version }] = await db.query(
          'SELECT tracked_wire_version AS version FROM camera_worker_generation WHERE id=$1',
          [fixture.generation.workerGenerationId],
        );
        assert.equal(version, '1.8.0');
        await assert.rejects(
          insertPart({ ...fixture.event(0, 1, '1'), schemaVersion: '1.7.0' }),
          /Tracked generation wire version mismatch/,
        );
        await assert.rejects(down(), /Mask history must be retained/);
        const [retained] = await db.query(
          'SELECT payload_hash, raw_payload FROM ai_observation_event WHERE event_id=$1',
          [mask.eventId],
        );
        assert.deepEqual(retained, {
          payload_hash: computeCanonicalPayloadHash(mask),
          raw_payload: mask,
        });
        const recovered = inspectTrackedFrameParts([
          {
            eventId: mask.eventId,
            payloadHash: retained.payload_hash,
            rawPayload: retained.raw_payload,
            scopeSha256: 'a'.repeat(64),
          },
        ]);
        assert.equal(recovered.kind, 'COMPLETE');
        assert.equal(recovered.kind === 'COMPLETE' && recovered.subjects.length, 1);
      },
    );

    await t.test(
      'v2.1 policy requires a non-null object and preserves the original issuance',
      async () => {
        await assert.rejects(insertBundle(null), /chk_camera_bundle_ppe_mode/);
        await insertBundle(maskPolicy);
        assert.deepEqual(
          await db.query(
            'SELECT schema_version, camera_ppe_policy FROM camera_configuration_bundle WHERE camera_id=$1 ORDER BY configuration_version',
            [fixture.cameraId],
          ),
          [
            { schema_version: '1.0.0', camera_ppe_policy: null },
            { schema_version: '2.1.0', camera_ppe_policy: maskPolicy },
          ],
        );
      },
    );
  } finally {
    await owned.dispose();
  }
});
