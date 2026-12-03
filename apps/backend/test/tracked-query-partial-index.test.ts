import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { TrackedFrameAdmission } from '../src/integrations/ai/tracked-frame-admission.js';
import { TrackedFramePrototypeStore } from '../src/integrations/ai/tracked-frame-storage.js';
import type { TrackedPartAuthenticator } from '../src/integrations/ai/tracked-part-authentication.js';

const SCOPE_NOT_NULL_RE = /\btracking_scope_sha256\s+IS\s+NOT\s+NULL\b/i;

function makeTransactionSource(handler: (sql: string, params?: unknown[]) => unknown): {
  source: DataSource;
  queries: Array<{ sql: string; params: unknown[] | undefined }>;
} {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const manager = {
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql, params });
      return handler(sql, params);
    },
  } as unknown as EntityManager;
  const source = {
    async transaction<T>(cb: (m: EntityManager) => Promise<T>): Promise<T> {
      return cb(manager);
    },
  } as unknown as DataSource;
  return { source, queries };
}

test('Q2_sameFrameOrSeq emits tracking_scope_sha256 IS NOT NULL while Q1_sourceRoute stays unmodified', async () => {
  const cameraId = randomUUID(),
    siteId = randomUUID(),
    generationId = randomUUID(),
    streamSessionId = randomUUID(),
    frameId = randomUUID(),
    eventId = randomUUID(),
    routeEpoch = randomUUID();
  const payload = {
    schemaVersion: '1.7.0',
    eventId,
    cameraExternalId: cameraId,
    streamSessionId,
    capturedAt: new Date().toISOString(),
    frameDimensions: { width: 1920, height: 1080 },
    framePartition: { frameId, sequenceNumber: '42', partIndex: 0, partCount: 1 },
    observations: [],
    evidence: [],
    continuity: {
      schemaVersion: '1.0.0',
      profileSha256: 'a'.repeat(64),
      coverage: { status: 'COMPLETE' },
      subjects: [],
      retiredSegments: [],
    },
  };
  const auth = {
    async authenticate() {
      return {
        eventId,
        cameraId,
        siteId,
        routeEpoch,
        payloadHash: computeCanonicalPayloadHash(payload),
        bindingHash: 'c'.repeat(64),
        scopeSha256: 'd'.repeat(64),
        classification: 'LIVE' as const,
        admittedAt: new Date().toISOString(),
        payload,
        context: {
          schemaVersion: '1.0.0',
          cameraId,
          workerGenerationId: generationId,
          streamSessionId,
          configurationVersion: 1,
          bundleSha256: 'e'.repeat(64),
          viewRevision: 1,
          receiptCommandId: randomUUID(),
          sourceKind: 'LIVE',
        },
      };
    },
  } as unknown as TrackedPartAuthenticator;

  const store = new TrackedFramePrototypeStore(auth, {
    pendingTtlMs: 30_000,
    maxPendingFrames: 8,
    maxPendingParts: 16,
    maxPendingPayloadBytes: 100_000,
  });

  const { source, queries } = makeTransactionSource((sql) => {
    if (sql.includes('SELECT clock_timestamp() AS now')) return [{ now: new Date() }];
    if (sql.includes('octet_length($1::jsonb::text)')) return [{ bytes: 512 }];
    return [];
  });

  const outcome = await store.store(source, payload, {}, 'x'.repeat(43));
  assert.equal(outcome.duplicate, false);

  const q1 = queries.find((q) =>
    q.sql.includes("safety_route_mode IS DISTINCT FROM 'EPISODE_TRACKED'"),
  );
  const q2 = queries.find((q) =>
    q.sql.includes('tracking_frame_id=$4 OR tracking_source_sequence=$5'),
  );
  assert.ok(q1, 'Expected Q1_sourceRoute query to be executed');
  assert.ok(q2, 'Expected Q2_sameFrameOrSeq query to be executed');
  assert.equal(
    SCOPE_NOT_NULL_RE.test(q1.sql),
    false,
    'Q1_sourceRoute must NOT filter tracking_scope_sha256 IS NOT NULL so malformed/non-tracked rows remain guarded',
  );
  assert.equal(
    SCOPE_NOT_NULL_RE.test(q2.sql),
    true,
    'Q2_sameFrameOrSeq must include tracking_scope_sha256 IS NOT NULL to match partial tracking indexes',
  );
});

test('Q5_readHeader and Q7_readParts emit tracking_scope_sha256 IS NOT NULL for partial index lookup', async () => {
  const cameraId = randomUUID(),
    generationId = randomUUID(),
    streamSessionId = randomUUID(),
    frameId = randomUUID(),
    eventId = randomUUID(),
    routeEpoch = randomUUID(),
    scopeSha256 = 'd'.repeat(64);
  const sealedResult = {
    kind: 'ADMITTED_TRACKED_FRAME' as const,
    scopeSha256,
    sequenceNumber: '42',
    subjects: [],
    retiredSegmentIds: [],
  };
  const auth = {
    async authenticateStored() {
      return {
        eventId,
        cameraId,
        siteId: randomUUID(),
        routeEpoch,
        payloadHash: 'b'.repeat(64),
        bindingHash: 'c'.repeat(64),
        scopeSha256,
        classification: 'LIVE' as const,
        admittedAt: new Date().toISOString(),
        payload: {},
        context: {
          workerGenerationId: generationId,
          streamSessionId,
        },
      };
    },
  } as unknown as TrackedPartAuthenticator;

  const admission = new TrackedFrameAdmission(
    auth,
    {
      firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
      maxCaptureGapMs: 2000,
      maxSourceSequenceGap: '64',
      maxSegmentRows: 32,
    },
    {
      async project() {
        await Promise.resolve();
      },
    },
  );

  const { source, queries } = makeTransactionSource((sql) => {
    if (sql.includes('SELECT id FROM camera WHERE id=$1 FOR UPDATE')) return [{ id: cameraId }];
    if (sql.includes('SELECT tracking_source_sequence::text AS sequence'))
      return [{ sequence: '42' }];
    if (sql.includes('FROM ai_observation_event') && sql.includes('FOR UPDATE')) {
      return [
        {
          eventId,
          payloadHash: 'b'.repeat(64),
          rawPayload: {},
          admissionContext: { context: {}, bindingHash: 'c'.repeat(64), classification: 'LIVE' },
          scopeSha256,
          frameState: 'SEALED',
          partIndex: 0,
          pendingUntil: new Date(Date.now() + 30_000),
          frameResult: sealedResult,
          routeMode: 'EPISODE_TRACKED',
          routeEpoch,
        },
      ];
    }
    return [];
  });

  const sealed = await admission.readSealed(
    source,
    { cameraId, generationId, streamSessionId, frameId },
    'x'.repeat(43),
  );
  assert.deepEqual(sealed, sealedResult);

  const q5 = queries.find((q) =>
    q.sql.includes('SELECT tracking_source_sequence::text AS sequence'),
  );
  const q7 = queries.find(
    (q) =>
      q.sql.includes('FROM ai_observation_event') &&
      q.sql.includes('ORDER BY tracking_part_index LIMIT 1025 FOR UPDATE'),
  );
  assert.ok(q5, 'Expected Q5_readHeader query to be executed');
  assert.ok(q7, 'Expected Q7_readParts query to be executed');
  assert.equal(
    SCOPE_NOT_NULL_RE.test(q5.sql),
    true,
    'Q5_readHeader must include tracking_scope_sha256 IS NOT NULL to match uq_ai_tracking_frame_part',
  );
  assert.equal(
    SCOPE_NOT_NULL_RE.test(q7.sql),
    true,
    'Q7_readParts must include tracking_scope_sha256 IS NOT NULL to match uq_ai_tracking_frame_part',
  );
});
