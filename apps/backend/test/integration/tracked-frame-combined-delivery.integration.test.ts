import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { parseTrackedPartDeliveryResponse } from '@smartsite/contracts';
import { configureApplication } from '../../src/configure-app.js';
import { createLoggerParams } from '../../src/observability/logger.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { AuthClientType } from '../../src/database/entities/auth-session.entity.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { hashPassword } from '../../src/modules/auth/password.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { createTestConfig } from '../support/config.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

interface TestHarness {
  owned: ReturnType<typeof createIsolatedTestDatabase>;
  app: NestExpressApplication;
  runtimeDb: DataSource;
  prefix: string;
  token: string;
  evidenceRoot: string;
  fixture: Awaited<ReturnType<typeof seedTrackedFrameFixture>>;
  saved: Map<string, string | undefined>;
}

async function bootCombinedDeliveryHarness(
  tag: string,
  recoveryMode: 'REQUEST_DRIVEN' | 'TIMER' = 'REQUEST_DRIVEN',
): Promise<TestHarness> {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const saved = new Map<string, string | undefined>();
  await owned.initialize();

  const cli = new DataSource(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: 'tracked-v17-identification-ppe', schema: db.driver.schema! },
    ),
  );
  try {
    await cli.initialize();
    await cli.runMigrations();
  } finally {
    if (cli.isInitialized) await cli.destroy();
  }

  const fixture = await seedTrackedFrameFixture(db, ['HARD_HAT', 'SAFETY_VEST']);
  const routeEpoch = randomUUID();
  await db.query(
    "UPDATE camera_worker_generation SET observation_route_mode='EPISODE_TRACKED',tracking_route_epoch=$2,tracked_wire_version='1.7.0' WHERE id=$1",
    [fixture.generation.workerGenerationId, routeEpoch],
  );

  const managerId = randomUUID();
  const password = 'Synthetic_combined_delivery_123';
  const passwordHash = await hashPassword(password);
  const evidenceRoot = await mkdtemp(join(tmpdir(), 'tracked-combined-delivery-'));
  await db.query(
    "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic manager',$2)",
    [managerId, passwordHash],
  );
  await db.query(
    "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
    [randomUUID(), managerId, fixture.siteId],
  );

  const token = randomUUID() + randomUUID();
  const env = {
    NODE_ENV: 'test',
    EVIDENCE_LOCAL_ROOT: evidenceRoot,
    STORAGE_LOCAL_ROOT: evidenceRoot,
    SAFETY_IDENTIFICATION_ENABLED: 'true',
    SMARTSITE_AI_SERVICE_TOKEN: token,
    AI_CONFIGURATION_CAMERA_IDS: fixture.cameraId,
    DATABASE_URL: resolveTestDatabaseUrl(),
    DATABASE_SCHEMA: db.driver.schema!,
    SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v17-identification-ppe',
    AI_TRACKED_FRAME_RUNTIME_ENABLED: 'true',
    AI_EVIDENCE_OBJECT_STORAGE_ENABLED: 'false',
    MF06_ENQUEUE_ENABLED: 'false',
    AI_TRACKED_FRAME_RUNTIME_POLICY: JSON.stringify({
      profile: {
        wireVersion: '1.7.0',
        routeEpoch,
        profileSha256: 'a'.repeat(64),
        allowedCameraIds: [fixture.cameraId],
        clockToleranceMs: 5000,
      },
      pending: {
        pendingTtlMs: 30000,
        maxPendingFrames: 8,
        maxPendingParts: 16,
        maxPendingPayloadBytes: 100000,
      },
      heads: {
        firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
        maxCaptureGapMs: 10000,
        maxSourceSequenceGap: '1',
        maxSegmentRows: 32,
      },
      recovery: {
        intervalMs: 50,
        maxFramesPerCamera: 8,
        mode: recoveryMode,
      },
      maxRecipients: 8,
    }),
  };

  for (const [key, value] of Object.entries(env)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }

  const { AppModule } = await import(
    new URL('../../src/app.module.js?combined-' + tag, import.meta.url).href
  );
  const config = createTestConfig(env);
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ConfigService)
    .useValue(config)
    .overrideProvider(PARAMS_PROVIDER_TOKEN)
    .useValue(createLoggerParams(config, { write: () => undefined }))
    .compile();

  const runtimeDb = module.get(DataSource);
  const app = module.createNestApplication<NestExpressApplication>({
    bufferLogs: true,
    bodyParser: false,
  });
  await configureApplication(app);
  await app.listen(0, '127.0.0.1');

  // Initialize v2 PPE policy so v1.7 tracked frames project real episodes.
  const manager = await module.get(AuthService).login(managerId, password, AuthClientType.WEB);
  const activeRegions = await runtimeDb.query<Array<{ id: string }>>(
    'SELECT id FROM camera_observation_region WHERE camera_id=$1 AND is_active=true',
    [fixture.cameraId],
  );
  const initialized = await fetch(
    `${await app.getUrl()}/api/v1/sites/${fixture.siteId}/cameras/${fixture.cameraId}/ppe-policy/initialize`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${manager.accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        commandId: randomUUID(),
        expectedConfigurationVersion: 1,
        policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'SAFETY_VEST'] },
        regionPolicies: activeRegions.map(({ id }) => ({
          regionId: id,
          policy: { mode: 'INHERIT' },
        })),
      }),
    },
  );
  assert.equal(initialized.status, 201, await initialized.clone().text());
  const [{ bundle_sha256: bundleSha256 }] = await runtimeDb.query(
    'SELECT bundle_sha256 FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=2',
    [fixture.cameraId],
  );
  const receiptCommandId = randomUUID();
  await recordCameraConfigurationAcknowledgement(
    runtimeDb,
    fixture.cameraId,
    fixture.generation.secret,
    {
      commandId: receiptCommandId,
      workerGenerationId: fixture.generation.workerGenerationId,
      streamSessionId: fixture.generation.streamSessionId,
      configurationVersion: 2,
      bundleSha256,
      viewRevision: 1,
      outcome: 'LOADED',
    },
  );
  Object.assign(fixture.context, {
    configurationVersion: 2,
    bundleSha256,
    receiptCommandId,
  });

  return {
    owned,
    app,
    runtimeDb,
    prefix: `${await app.getUrl()}/api/v1/integrations/ai`,
    token,
    evidenceRoot,
    fixture,
    saved,
  };
}

async function teardownHarness(harness: TestHarness) {
  try {
    await harness.app.close();
  } finally {
    for (const [key, value] of harness.saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await harness.owned.dispose();
  }
}

async function writeFrameEvidence(
  evidenceRoot: string,
  streamSessionId: string,
  sequenceNumber: string,
  eventId: string,
) {
  const bytes = await sharp({
    create: { width: 120, height: 80, channels: 3, background: '#334455' },
  })
    .jpeg()
    .toBuffer();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(
    join(evidenceRoot, `${streamSessionId}_${sequenceNumber}_${eventId}.jpg`),
    bytes,
    { flag: 'wx' },
  );
  return {
    kind: 'FRAME',
    uri: `local://evidence/${streamSessionId}/${sequenceNumber}/${eventId}.jpg`,
    sha256,
  };
}

test('combined POST /tracked-parts/deliver seals in one round-trip, handles duplicate sealed retries, multipart, SOURCE_GAP vs SOURCE_REVIEW_ONLY, auth failures, lock contention 503, and keeps legacy routes intact', async () => {
  const harness = await bootCombinedDeliveryHarness('request-driven', 'REQUEST_DRIVEN');
  try {
    const { prefix, token, evidenceRoot, fixture, runtimeDb } = harness;
    const headers = {
      authorization: `Bearer ${token}`,
      'x-worker-generation-secret': fixture.generation.secret,
      'content-type': 'application/json',
    };
    const deliver = (event: unknown, context: unknown = fixture.context, customHeaders = headers) =>
      fetch(`${prefix}/tracked-parts/deliver`, {
        method: 'POST',
        headers: customHeaders,
        body: JSON.stringify({ schemaVersion: '1.0.0', event, context }),
      });
    const readResult = (frameId: string) =>
      fetch(
        `${prefix}/cameras/${fixture.cameraId}/generations/${fixture.generation.workerGenerationId}/sessions/${fixture.generation.streamSessionId}/tracked-frames/${frameId}/result`,
        {
          headers: {
            authorization: `Bearer ${token}`,
            'x-worker-generation-secret': fixture.generation.secret,
          },
        },
      );

    // 1. Single-part seq 0 seals immediately in one HTTP call and matches read-only GET /result.
    const seq0Base = fixture.event(0, 1, '0');
    const seq0SegmentId = randomUUID();
    const seq0Evidence = await writeFrameEvidence(
      evidenceRoot,
      seq0Base.streamSessionId,
      '0',
      seq0Base.eventId,
    );
    const seq0Event = {
      ...seq0Base,
      schemaVersion: '1.7.0',
      evidence: [seq0Evidence],
      observations: [
        {
          type: 'PERSON',
          trackId: 1,
          boundingBox: {
            coordinateSpace: 'NORMALIZED_0_1',
            x1: 0.2,
            y1: 0.2,
            x2: 0.6,
            y2: 0.8,
          },
        },
        {
          type: 'PPE',
          trackId: 1,
          ppeItem: 'HARD_HAT',
          status: 'MISSING',
          regionId: fixture.ppeRegionId,
          geometryVersion: 1,
        },
      ],
      continuity: {
        ...seq0Base.continuity,
        subjects: [
          {
            personObservationIndex: 0,
            segmentId: seq0SegmentId,
            link: { kind: 'START', reason: 'INITIAL' },
          },
        ],
      },
    };

    const planningQueries: string[] = [];
    const originalLogQuery = runtimeDb.logger.logQuery;
    runtimeDb.logger.logQuery = function (query, ...args) {
      if (
        /SELECT 1 FROM ai_observation_event p WHERE p.resolved_camera_id|SELECT 1 FROM ai_subject_segment WHERE camera_id=.*state='ACTIVE'/.test(
          query,
        )
      )
        planningQueries.push(query);
      originalLogQuery.call(this, query, ...args);
    };
    let res0: Response;
    try {
      res0 = await deliver(seq0Event);
    } finally {
      runtimeDb.logger.logQuery = originalLogQuery;
    }
    assert.equal(res0.status, 200, await res0.clone().text());
    assert.equal(res0.headers.get('cache-control'), 'no-store');
    const body0 = parseTrackedPartDeliveryResponse(await res0.json());
    assert.ok(body0);
    assert.equal(body0.receipt.eventId, seq0Event.eventId);
    assert.equal(body0.frame.status, 'SEALED');
    assert.equal(body0.frame.result.sequenceNumber, '0');
    assert.equal(body0.frame.result.subjects.length, 1);
    assert.equal(body0.frame.result.subjects[0]!.segmentId, seq0SegmentId);
    assert.equal(planningQueries.length, 1, 'frame planning must use one database roundtrip');

    const get0 = await readResult(seq0Base.framePartition.frameId);
    assert.equal(get0.status, 200);
    assert.deepEqual(await get0.json(), body0.frame.result);

    const countRows = async () => {
      const [counts] = await runtimeDb.query<
        Array<{ events: string; segments: string; episodes: string; alerts: string }>
      >(
        `SELECT
           (SELECT count(*) FROM ai_observation_event) AS events,
           (SELECT count(*) FROM ai_subject_segment) AS segments,
           (SELECT count(*) FROM safety_episode) AS episodes,
           (SELECT count(*) FROM safety_alert) AS alerts`,
      );
      return counts!;
    };
    const countsAfterSeq0 = await countRows();
    assert.equal(Number(countsAfterSeq0.events), 1);
    assert.equal(Number(countsAfterSeq0.segments), 1);
    assert.equal(Number(countsAfterSeq0.episodes), 1);

    // 2. Duplicate sealed part retry returns 200 with exact original receipt + sealed result, zero side effects.
    const dupRes0 = await deliver(seq0Event);
    assert.equal(dupRes0.status, 200);
    const dupBody0 = parseTrackedPartDeliveryResponse(await dupRes0.json());
    assert.deepEqual(dupBody0, body0);
    assert.deepEqual(await countRows(), countsAfterSeq0);

    // Conflicting payload with same eventId -> 409; new eventId on sealed frameId -> 409.
    const conflictSameEvent = await deliver({
      ...seq0Event,
      observations: [],
      continuity: { ...seq0Event.continuity, subjects: [] },
    });
    assert.equal(conflictSameEvent.status, 409);
    const conflictSealedFrame = await deliver({ ...seq0Event, eventId: randomUUID() });
    assert.equal(conflictSealedFrame.status, 409);
    assert.deepEqual(await countRows(), countsAfterSeq0);

    // 3. Multipart frame (partCount: 2): part 0 -> PENDING_PARTS, part 1 -> SEALED, retries on both -> 200 SEALED.
    const multiFrameId = randomUUID();
    const multiCapturedAt = new Date(Date.now() + 100).toISOString();
    const part0Base = fixture.event(0, 2, '1', multiFrameId);
    const part1Base = fixture.event(1, 2, '1', multiFrameId);
    const part0Event = {
      ...part0Base,
      schemaVersion: '1.7.0',
      capturedAt: multiCapturedAt,
      observations: [],
      evidence: [],
    };
    const part1Event = {
      ...part1Base,
      schemaVersion: '1.7.0',
      capturedAt: multiCapturedAt,
      observations: [],
      evidence: [],
    };

    const resPart0 = await deliver(part0Event);
    assert.equal(resPart0.status, 200, await resPart0.clone().text());
    const bodyPart0 = parseTrackedPartDeliveryResponse(await resPart0.json());
    assert.ok(bodyPart0);
    assert.equal(bodyPart0.receipt.eventId, part0Event.eventId);
    assert.deepEqual(bodyPart0.frame, { status: 'PENDING', reason: 'PENDING_PARTS' });
    assert.equal((await readResult(multiFrameId)).status, 404);

    const resPart1 = await deliver(part1Event);
    assert.equal(resPart1.status, 200, await resPart1.clone().text());
    const bodyPart1 = parseTrackedPartDeliveryResponse(await resPart1.json());
    assert.ok(bodyPart1);
    assert.equal(bodyPart1.receipt.eventId, part1Event.eventId);
    assert.equal(bodyPart1.frame.status, 'SEALED');
    assert.equal(bodyPart1.frame.result.sequenceNumber, '1');

    const countsAfterMulti = await countRows();
    // Retry both part 0 and part 1 after seal -> 200 with each part's own immutable receipt + existing SEALED result.
    const retryPart0 = parseTrackedPartDeliveryResponse(await (await deliver(part0Event)).json());
    assert.ok(retryPart0);
    assert.deepEqual(retryPart0.receipt, bodyPart0.receipt);
    assert.deepEqual(retryPart0.frame, bodyPart1.frame);

    const retryPart1 = parseTrackedPartDeliveryResponse(await (await deliver(part1Event)).json());
    assert.deepEqual(retryPart1, bodyPart1);
    assert.deepEqual(await countRows(), countsAfterMulti);

    // 4. Continuity gap (seq 10 > watermark 1 + maxSourceSequenceGap 1) -> PENDING / SOURCE_GAP (distinct from SOURCE_REVIEW_ONLY).
    const gapBase = fixture.event(0, 1, '10');
    const gapEvent = {
      ...gapBase,
      schemaVersion: '1.7.0',
      capturedAt: new Date(Date.now() + 200).toISOString(),
      observations: [],
      evidence: [],
    };
    const resGap = await deliver(gapEvent);
    assert.equal(resGap.status, 200, await resGap.clone().text());
    const bodyGap = parseTrackedPartDeliveryResponse(await resGap.json());
    assert.ok(bodyGap);
    assert.deepEqual(bodyGap.frame, { status: 'PENDING', reason: 'SOURCE_GAP' });
    assert.equal((await readResult(gapBase.framePartition.frameId)).status, 404);

    // 5. Existing raw-only POST /tracked-parts remains untouched and does NOT seal seq 2.
    const legacyBase = fixture.event(0, 1, '2');
    const legacyEvent = {
      ...legacyBase,
      schemaVersion: '1.7.0',
      capturedAt: new Date(Date.now() + 250).toISOString(),
      observations: [],
      evidence: [],
    };
    const resRawOnly = await fetch(`${prefix}/tracked-parts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        schemaVersion: '1.0.0',
        event: legacyEvent,
        context: fixture.context,
      }),
    });
    assert.equal(resRawOnly.status, 200);
    const rawReceipt = await resRawOnly.json();
    assert.equal(rawReceipt.kind, 'RAW_STORED');
    assert.equal(rawReceipt.eventId, legacyEvent.eventId);
    assert.equal((await readResult(legacyBase.framePartition.frameId)).status, 404);

    // Deliver seq 2 via combined endpoint -> seals seq 2 cleanly without duplicate raw row.
    const resSeq2 = await deliver(legacyEvent);
    assert.equal(resSeq2.status, 200);
    const bodySeq2 = parseTrackedPartDeliveryResponse(await resSeq2.json());
    assert.ok(bodySeq2);
    assert.deepEqual(bodySeq2.receipt, rawReceipt);
    assert.equal(bodySeq2.frame.status, 'SEALED');
    assert.equal(bodySeq2.frame.result.sequenceNumber, '2');

    // 6. Transient lock contention in Step 2 (tracked-segment advisory lock under 1500ms lock_timeout)
    // deterministically returns 503 after Step 1 persists, and identical retry seals idempotently with 200.
    const seq3Base = fixture.event(0, 1, '3');
    const seq3SegmentId = randomUUID();
    const seq3Event = {
      ...seq3Base,
      schemaVersion: '1.7.0',
      capturedAt: new Date(Date.now() + 300).toISOString(),
      observations: [
        {
          type: 'PERSON',
          trackId: 2,
          boundingBox: {
            coordinateSpace: 'NORMALIZED_0_1',
            x1: 0.2,
            y1: 0.2,
            x2: 0.5,
            y2: 0.7,
          },
        },
      ],
      evidence: [],
      continuity: {
        ...seq3Base.continuity,
        subjects: [
          {
            personObservationIndex: 0,
            segmentId: seq3SegmentId,
            link: { kind: 'START', reason: 'INITIAL' },
          },
        ],
      },
    };
    const locker = runtimeDb.createQueryRunner();
    await locker.connect();
    await locker.startTransaction();
    try {
      // Hold only the Step 2 segment lock so Step 1 raw storage succeeds while Step 2 deterministically hits 55P03.
      await locker.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `tracked-segment:${seq3SegmentId}`,
      ]);
      const contended = await deliver(seq3Event);
      assert.equal(contended.status, 503, await contended.clone().text());
      assert.equal((await contended.json()).code, 'AI_INGESTION_UNAVAILABLE');
    } finally {
      if (locker.isTransactionActive) await locker.rollbackTransaction();
      await locker.release();
    }
    const countsAfterContended = await countRows();
    const retrySeq3 = await deliver(seq3Event);
    assert.equal(retrySeq3.status, 200, await retrySeq3.clone().text());
    const bodySeq3 = parseTrackedPartDeliveryResponse(await retrySeq3.json());
    assert.ok(bodySeq3);
    assert.equal(bodySeq3.receipt.eventId, seq3Event.eventId);
    assert.equal(bodySeq3.frame.status, 'SEALED');
    assert.equal(bodySeq3.frame.result.sequenceNumber, '3');
    // Retry sealed seq3 without inserting another raw event row.
    const countsAfterSeq3 = await countRows();
    assert.equal(Number(countsAfterSeq3.events), Number(countsAfterContended.events));

    // 7. Distinct SOURCE_REVIEW_ONLY outcome when capturedAt falls outside the live admission clock window.
    const reviewBase = fixture.event(0, 1, '4');
    const reviewEvent = {
      ...reviewBase,
      schemaVersion: '1.7.0',
      capturedAt: new Date(Date.now() - 30_000).toISOString(),
      observations: [],
      evidence: [],
    };
    const resReview = await deliver(reviewEvent);
    assert.equal(resReview.status, 200, await resReview.clone().text());
    const bodyReview = parseTrackedPartDeliveryResponse(await resReview.json());
    assert.ok(bodyReview);
    assert.deepEqual(bodyReview.frame, { status: 'REVIEW_ONLY', reason: 'SOURCE_REVIEW_ONLY' });
    assert.equal((await readResult(reviewBase.framePartition.frameId)).status, 404);

    // 8. Invalid secret, foreign camera, and revoked generation fail closed with 401 and write nothing.
    const countsBeforeDenied = await countRows();
    const deniedBase = fixture.event(0, 1, '5');
    const deniedEvent = {
      ...deniedBase,
      schemaVersion: '1.7.0',
      capturedAt: new Date(Date.now() + 500).toISOString(),
      observations: [],
      evidence: [],
    };
    assert.equal(
      (
        await deliver(deniedEvent, fixture.context, {
          ...headers,
          'x-worker-generation-secret': 'z'.repeat(43),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await deliver(
          { ...deniedEvent, cameraExternalId: randomUUID() },
          { ...fixture.context, cameraId: randomUUID() },
        )
      ).status,
      401,
    );
    await runtimeDb.query(
      'UPDATE camera_worker_generation SET is_current = false, revoked_at = clock_timestamp() WHERE id = $1',
      [fixture.generation.workerGenerationId],
    );
    assert.equal((await deliver(deniedEvent)).status, 401);
    assert.deepEqual(await countRows(), countsBeforeDenied);
  } finally {
    await teardownHarness(harness);
  }
});

test('combined POST /tracked-parts/deliver fails closed with 404 when recovery mode is TIMER', async () => {
  const harness = await bootCombinedDeliveryHarness('timer-mode', 'TIMER');
  try {
    const { prefix, token, fixture } = harness;
    const event = {
      ...fixture.event(0, 1, '0'),
      schemaVersion: '1.7.0',
      observations: [],
      evidence: [],
    };
    const response = await fetch(`${prefix}/tracked-parts/deliver`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-worker-generation-secret': fixture.generation.secret,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ schemaVersion: '1.0.0', event, context: fixture.context }),
    });
    assert.equal(response.status, 404);
  } finally {
    await teardownHarness(harness);
  }
});
