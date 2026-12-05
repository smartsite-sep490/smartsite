import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DataSource, EntityManager } from 'typeorm';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { TrackedFrameAdmission } from '../../src/integrations/ai/tracked-frame-admission.js';
import { TrackedFramePrototypeStore } from '../../src/integrations/ai/tracked-frame-storage.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: PlanNode[];
}

interface ExplainRoot {
  Plan: PlanNode;
  'Execution Time': number;
}

function collectPlanNodes(root: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [root];
  for (const child of root.Plans ?? []) nodes.push(...collectPlanNodes(child));
  return nodes;
}

function totalSharedBuffers(root: PlanNode): number {
  return (root['Shared Hit Blocks'] ?? 0) + (root['Shared Read Blocks'] ?? 0);
}

function wrapSourceWithSqlCapture(db: DataSource) {
  const captured: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const proxy = {
    transaction<T>(cb: (manager: EntityManager) => Promise<T>): Promise<T> {
      return db.transaction((manager) => {
        const origQuery = manager.query.bind(manager);
        const wrappedManager = new Proxy(manager, {
          get(target, prop, receiver) {
            if (prop === 'query') {
              return (sql: string, params?: unknown[]) => {
                captured.push({ sql, params });
                return origQuery(sql, params);
              };
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        return cb(wrappedManager);
      });
    },
  } as unknown as DataSource;
  return { proxy, captured };
}

async function explainQuery(db: DataSource, sql: string, params: unknown[] | undefined) {
  const cleanSql = sql.replace(/\s+FOR\s+UPDATE\s*$/i, '');
  const [row] = await db.query<Array<{ 'QUERY PLAN': ExplainRoot[] }>>(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cleanSql}`,
    params,
  );
  const root = row!['QUERY PLAN'][0]!;
  const nodes = collectPlanNodes(root.Plan);
  return {
    executionTimeMs: root['Execution Time'],
    sharedBuffers: totalSharedBuffers(root.Plan),
    nodeTypes: nodes.map((n) => n['Node Type']),
    aiEventSeqScans: nodes.filter(
      (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'ai_observation_event',
    ),
    indexesUsed: [
      ...new Set(nodes.map((n) => n['Index Name']).filter((v): v is string => Boolean(v))),
    ],
  };
}

test('Q2/Q5/Q7 use partial tracking indexes with zero Seq Scan and 100% row-set equivalence on populated isolated PG', async () => {
  const owned = createIsolatedTestDatabase();
  const migrationOptions = buildMigrationOptions(
    { DATABASE_URL: resolveTestDatabaseUrl() },
    { profile: 'tracked-v17-identification-ppe', schema: owned.dataSource.driver.schema! },
  );
  owned.dataSource.setOptions({ migrations: migrationOptions.migrations });
  const db = owned.dataSource;

  try {
    await owned.initialize();
    const f = await seedTrackedFrameFixture(db);
    const routeEpoch = '00000000-0000-4000-8000-000000000001';
    const profileSha256 = 'a'.repeat(64);
    const auth = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
      wireVersion: '1.7.0',
      profileSha256,
      allowedCameraIds: [f.cameraId],
      clockToleranceMs: 5000,
      routeEpoch,
    });
    const store = new TrackedFramePrototypeStore(auth, {
      pendingTtlMs: 30_000,
      maxPendingFrames: 16,
      maxPendingParts: 32,
      maxPendingPayloadBytes: 1_000_000,
    });
    const admission = new TrackedFrameAdmission(
      auth,
      {
        firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
        maxCaptureGapMs: 60_000,
        maxSourceSequenceGap: '64',
        maxSegmentRows: 32,
      },
      {
        async project() {
          await Promise.resolve();
        },
      },
    );

    // 1) Store and seal a genuine v1.7 frame (seq 1) through production code to obtain valid scope/context
    const frame1Id = randomUUID();
    const ev1 = {
      ...f.event(0, 1, '1', frame1Id),
      schemaVersion: '1.7.0',
    };
    const stored1 = await store.store(db, ev1, f.context, f.generation.secret);
    assert.equal(stored1.duplicate, false);
    const sealed1 = await admission.process(
      db,
      {
        cameraId: f.cameraId,
        generationId: f.generation.workerGenerationId,
        streamSessionId: f.generation.streamSessionId,
        frameId: frame1Id,
      },
      f.generation.secret,
    );
    assert.equal(sealed1.kind, 'SEALED');

    // Read real row metadata from seq 1 so bulk historical rows satisfy all v1.7 CHECK & FK constraints
    const [template] = await db.query<
      Array<{
        admissionContext: unknown;
        scopeSha256: string;
        capturedAt: Date;
        pendingUntil: Date;
      }>
    >(
      `SELECT admission_context AS "admissionContext", tracking_scope_sha256 AS "scopeSha256",
         captured_at AS "capturedAt", tracking_pending_until AS "pendingUntil"
       FROM ai_observation_event WHERE event_id=$1`,
      [ev1.eventId],
    );
    assert.ok(template);

    // Keep the 8,000-row planner corpus while bounding fixture writes by the normal query timeout.
    //    plus 500 legacy non-tracked rows (tracking_scope_sha256 IS NULL) from an earlier non-tracked session on the same camera
    const fixtureBatchSize = 250;
    for (let offset = 0; offset < 8000; offset += fixtureBatchSize) {
      await db.query(
        `INSERT INTO ai_observation_event(
           event_id, payload_hash, camera_external_id, resolved_camera_id, stream_session_id,
           captured_at, raw_payload, processing_status, processing_note, admission_context,
           tracking_scope_sha256, tracking_generation_id, tracking_site_id, tracking_frame_id,
           tracking_source_sequence, tracking_part_index, tracking_part_count,
           tracking_frame_state, tracking_pending_until, tracking_transport_ack,
           tracking_frame_result, safety_route_mode, safety_route_epoch
         )
         SELECT
           eid,
           md5(g::text) || md5((g + 100000)::text),
           $1::uuid::text,
           $1::uuid,
           $2::uuid,
           $3::timestamptz - ((8001 - g) * interval '1 millisecond'),
           jsonb_build_object(
             'schemaVersion', '1.7.0',
             'eventId', eid::text,
             'cameraExternalId', $1::uuid::text,
             'streamSessionId', $2::uuid::text,
             'capturedAt', to_char(($3::timestamptz - ((8001 - g) * interval '1 millisecond')) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'frameDimensions', jsonb_build_object('width', 120, 'height', 80),
             'framePartition', jsonb_build_object('frameId', fid::text, 'sequenceNumber', (g + 10)::text, 'partIndex', 0, 'partCount', 1),
             'observations', '[]'::jsonb,
             'evidence', '[]'::jsonb,
             'continuity', jsonb_build_object('schemaVersion', '1.0.0', 'profileSha256', $8::text, 'coverage', jsonb_build_object('status', 'COMPLETE'), 'subjects', '[]'::jsonb, 'retiredSegments', '[]'::jsonb)
           ),
           'PROCESSED',
           'TRACKED_RAW_STORED_NO_PROJECTION',
           $4::jsonb,
           $5::char(64),
           $6::uuid,
           $7::uuid,
           fid,
           g + 10,
           0,
           1,
           'SEALED',
           $9::timestamptz,
           jsonb_build_object('kind', 'RAW_STORED', 'eventId', eid::text, 'payloadHash', md5(g::text) || md5((g + 100000)::text), 'bindingHash', md5((g + 200000)::text) || md5((g + 300000)::text)),
           jsonb_build_object('kind', 'ADMITTED_TRACKED_FRAME', 'scopeSha256', $5::text, 'sequenceNumber', (g + 10)::text, 'subjects', '[]'::jsonb, 'retiredSegmentIds', '[]'::jsonb),
           'EPISODE_TRACKED',
           $10::uuid
         FROM (
           SELECT
             g,
             (substr(md5('ev-' || g::text), 1, 8) || '-' || substr(md5('ev-' || g::text), 9, 4) || '-4' || substr(md5('ev-' || g::text), 14, 3) || '-8' || substr(md5('ev-' || g::text), 18, 3) || '-' || substr(md5('ev-' || g::text), 21, 12))::uuid AS eid,
             (substr(md5('fr-' || g::text), 1, 8) || '-' || substr(md5('fr-' || g::text), 9, 4) || '-4' || substr(md5('fr-' || g::text), 14, 3) || '-8' || substr(md5('fr-' || g::text), 18, 3) || '-' || substr(md5('fr-' || g::text), 21, 12))::uuid AS fid
           FROM generate_series($11::integer, $12::integer) AS g
         ) s`,
        [
          f.cameraId,
          f.generation.streamSessionId,
          template.capturedAt,
          JSON.stringify(template.admissionContext),
          template.scopeSha256,
          f.generation.workerGenerationId,
          f.siteId,
          profileSha256,
          template.pendingUntil,
          routeEpoch,
          offset + 1,
          offset + fixtureBatchSize,
        ],
      );
    }

    // Legacy non-tracked rows (tracking_scope_sha256 IS NULL) in the same table on a sibling legacy camera
    const legacyCameraId = randomUUID();
    await db.query(
      "INSERT INTO camera(type,id,site_id,external_id,code,name) VALUES('ZONE',$1,$2,$1::uuid::text,$1::uuid::text,'Legacy sibling camera')",
      [legacyCameraId, f.siteId],
    );
    await db.query(
      `INSERT INTO ai_observation_event(
         event_id, payload_hash, camera_external_id, resolved_camera_id,
         stream_session_id, captured_at, raw_payload, processing_status
       )
       SELECT
         (substr(md5('leg-' || g::text), 1, 8) || '-' || substr(md5('leg-' || g::text), 9, 4) || '-4' || substr(md5('leg-' || g::text), 14, 3) || '-8' || substr(md5('leg-' || g::text), 18, 3) || '-' || substr(md5('leg-' || g::text), 21, 12))::uuid,
         md5('lh-' || g::text) || md5('lh2-' || g::text),
         $1::uuid::text,
         $1::uuid,
         $2::uuid,
         $3::timestamptz,
         jsonb_build_object('schemaVersion', '1.0.0', 'observations', '[]'::jsonb),
         'PROCESSED'
       FROM generate_series(1, 500) AS g`,
      [legacyCameraId, randomUUID(), template.capturedAt],
    );
    await db.query('ANALYZE ai_observation_event');

    // 3) Execute real production store (multi-part frame at seq 8015) + readSealed while capturing exact SQL
    const { proxy, captured } = wrapSourceWithSqlCapture(db);
    const targetFrameId = randomUUID();
    const part0 = {
      ...f.event(0, 2, '8015', targetFrameId),
      schemaVersion: '1.7.0',
    };
    const part1 = {
      ...f.event(1, 2, '8015', targetFrameId),
      schemaVersion: '1.7.0',
      // Both parts describe one capture, even if fixture construction crosses a clock tick.
      capturedAt: part0.capturedAt,
    };

    const res0 = await store.store(proxy, part0, f.context, f.generation.secret);
    assert.equal(res0.duplicate, false);
    const res1 = await store.store(proxy, part1, f.context, f.generation.secret);
    assert.equal(res1.duplicate, false);

    // Idempotency retry check
    const retry0 = await store.store(db, part0, f.context, f.generation.secret);
    assert.equal(retry0.duplicate, true);
    assert.deepEqual(retry0.receipt, res0.receipt);

    // Conflicting duplicate sequence check (409)
    const conflictingSeq = {
      ...f.event(0, 1, '8015', randomUUID()),
      schemaVersion: '1.7.0',
    };
    await assert.rejects(
      store.store(db, conflictingSeq, f.context, f.generation.secret),
      (e: unknown) => e instanceof PublicHttpException && e.getStatus() === 409,
    );

    // Seal multi-part frame and readSealed through captured proxy
    const sealedTarget = await admission.process(
      proxy,
      {
        cameraId: f.cameraId,
        generationId: f.generation.workerGenerationId,
        streamSessionId: f.generation.streamSessionId,
        frameId: targetFrameId,
      },
      f.generation.secret,
    );
    assert.equal(sealedTarget.kind, 'SEALED', JSON.stringify(sealedTarget));

    const readBack = await admission.readSealed(
      proxy,
      {
        cameraId: f.cameraId,
        generationId: f.generation.workerGenerationId,
        streamSessionId: f.generation.streamSessionId,
        frameId: targetFrameId,
      },
      f.generation.secret,
    );
    assert.equal(readBack?.sequenceNumber, '8015');

    // Cross-scope isolation check (mismatched generationId returns null)
    const crossScope = await admission.readSealed(
      db,
      {
        cameraId: f.cameraId,
        generationId: randomUUID(),
        streamSessionId: f.generation.streamSessionId,
        frameId: targetFrameId,
      },
      f.generation.secret,
    );
    assert.equal(crossScope, null);

    // 4) Locate exact captured Q1, Q2, Q5, Q7 emitted by production code
    const q1 = captured.find((q) =>
      q.sql.includes("safety_route_mode IS DISTINCT FROM 'EPISODE_TRACKED'"),
    );
    const q2 = [...captured]
      .reverse()
      .find((q) => q.sql.includes('tracking_frame_id=$4 OR tracking_source_sequence=$5'));
    const q5 = [...captured]
      .reverse()
      .find((q) => q.sql.includes('SELECT tracking_source_sequence::text AS sequence'));
    const q7 = [...captured]
      .reverse()
      .find(
        (q) =>
          q.sql.includes('FROM ai_observation_event') &&
          q.sql.includes('ORDER BY tracking_part_index LIMIT 1025 FOR UPDATE'),
      );
    assert.ok(q1 && q2 && q5 && q7, 'Expected Q1, Q2, Q5, Q7 to be captured from live execution');
    assert.equal(
      /\btracking_scope_sha256\s+IS\s+NOT\s+NULL\b/i.test(q1.sql),
      false,
      'Q1_sourceRoute must remain unmodified',
    );

    // 5) EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) on exact emitted Q2, Q5, Q7 — must use partial indexes with 0 Seq Scans
    const planQ2 = await explainQuery(db, q2.sql, q2.params);
    const planQ5 = await explainQuery(db, q5.sql, q5.params);
    const planQ7 = await explainQuery(db, q7.sql, q7.params);

    assert.equal(
      planQ2.aiEventSeqScans.length,
      0,
      `Q2_sameFrameOrSeq regressed to Seq Scan (indexes=${planQ2.indexesUsed.join(',')}, buffers=${planQ2.sharedBuffers})`,
    );
    assert.ok(
      planQ2.indexesUsed.includes('uq_ai_tracking_frame_part') &&
        planQ2.indexesUsed.includes('idx_ai_tracking_frame_parts'),
      `Q2_sameFrameOrSeq expected partial tracking indexes, got: ${planQ2.indexesUsed.join(',')}`,
    );

    assert.equal(
      planQ5.aiEventSeqScans.length,
      0,
      `Q5_readHeader regressed to Seq Scan (indexes=${planQ5.indexesUsed.join(',')}, buffers=${planQ5.sharedBuffers})`,
    );
    assert.ok(
      planQ5.indexesUsed.includes('uq_ai_tracking_frame_part'),
      `Q5_readHeader expected uq_ai_tracking_frame_part, got: ${planQ5.indexesUsed.join(',')}`,
    );

    assert.equal(
      planQ7.aiEventSeqScans.length,
      0,
      `Q7_readParts regressed to Seq Scan (indexes=${planQ7.indexesUsed.join(',')}, buffers=${planQ7.sharedBuffers})`,
    );
    assert.ok(
      planQ7.indexesUsed.includes('uq_ai_tracking_frame_part'),
      `Q7_readParts expected uq_ai_tracking_frame_part, got: ${planQ7.indexesUsed.join(',')}`,
    );

    // 6) Verify 100% row-set equivalence against unpredicated SQL (stripping AND tracking_scope_sha256 IS NOT NULL)
    //    AND measure exact BEFORE vs AFTER buffers & execution time on the same populated table
    const stripPredicate = (sql: string) =>
      sql.replace(/\s+AND\s+tracking_scope_sha256\s+IS\s+NOT\s+NULL/gi, '');

    const measurements: Record<string, unknown> = {};
    for (const [name, entry, afterPlan] of [
      ['Q2_sameFrameOrSeq', q2, planQ2],
      ['Q5_readHeader', q5, planQ5],
      ['Q7_readParts', q7, planQ7],
    ] as const) {
      const beforeSql = stripPredicate(entry.sql);
      const beforePlan = await explainQuery(db, beforeSql, entry.params);
      const afterRows = await db.query(entry.sql.replace(/\s+FOR\s+UPDATE\s*$/i, ''), entry.params);
      const beforeRows = await db.query(
        beforeSql.replace(/\s+FOR\s+UPDATE\s*$/i, ''),
        entry.params,
      );
      assert.deepEqual(
        afterRows,
        beforeRows,
        `${name} row-set must be 100% identical with/without predicate`,
      );

      // Also check non-existent frameId / sequenceNumber returns empty in both
      const missingParams =
        name === 'Q2_sameFrameOrSeq'
          ? [...(entry.params ?? []).slice(0, 3), randomUUID(), '9999999']
          : [...(entry.params ?? []).slice(0, 3), randomUUID()];
      const afterMissing = await db.query(
        entry.sql.replace(/\s+FOR\s+UPDATE\s*$/i, ''),
        missingParams,
      );
      const beforeMissing = await db.query(
        beforeSql.replace(/\s+FOR\s+UPDATE\s*$/i, ''),
        missingParams,
      );
      assert.deepEqual(afterMissing, []);
      assert.deepEqual(afterMissing, beforeMissing);

      assert.ok(
        afterPlan.sharedBuffers < beforePlan.sharedBuffers,
        `${name} expected fewer shared buffers (after=${afterPlan.sharedBuffers}, before=${beforePlan.sharedBuffers})`,
      );
      measurements[name] = {
        before: {
          seqScans: beforePlan.aiEventSeqScans.length,
          indexes: beforePlan.indexesUsed,
          sharedBuffers: beforePlan.sharedBuffers,
          executionTimeMs: Number(beforePlan.executionTimeMs.toFixed(3)),
        },
        after: {
          seqScans: afterPlan.aiEventSeqScans.length,
          indexes: afterPlan.indexesUsed,
          sharedBuffers: afterPlan.sharedBuffers,
          executionTimeMs: Number(afterPlan.executionTimeMs.toFixed(3)),
        },
      };
    }

    // Emit measured proof to test diagnostics (non-secret)
    console.info('TRACKED_QUERY_PARTIAL_INDEX_EXPLAIN_PROOF', JSON.stringify(measurements));
  } finally {
    await owned.dispose();
  }
});
