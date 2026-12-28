import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { parseTrackedPartDeliveryResponse } from '@smartsite/contracts';
import { TrackedFrameDeliveryController } from '../src/integrations/ai/tracked-frame-delivery.controller.js';
import { TrackedFrameDeliveryService } from '../src/integrations/ai/tracked-frame-delivery.service.js';
import { TrackedFramePrototypeStore } from '../src/integrations/ai/tracked-frame-storage.js';
import { TrackedFrameAdmission } from '../src/integrations/ai/tracked-frame-admission.js';
import { TrackedFrameRecovery } from '../src/integrations/ai/tracked-frame-recovery.js';
import type { TrackedPartAuthenticator } from '../src/integrations/ai/tracked-part-authentication.js';
import { ServiceAuthGuard } from '../src/modules/auth/service-auth.guard.js';
import { HttpExceptionFilter } from '../src/common/http/http-exception.filter.js';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';

const TOKEN = 'synthetic-combined-delivery-token';
const SECRET = 'q'.repeat(43);
const AUTH_KEY = {
  cameraId: '11111111-1111-4111-8111-111111111111',
  generationId: '22222222-2222-4222-8222-222222222222',
  streamSessionId: '33333333-3333-4333-8333-333333333333',
  frameId: '44444444-4444-4444-8444-444444444444',
};
const RECEIPT = {
  kind: 'RAW_STORED' as const,
  eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  payloadHash: 'b'.repeat(64),
  bindingHash: 'c'.repeat(64),
};
const SEALED_RESULT = {
  kind: 'ADMITTED_TRACKED_FRAME' as const,
  scopeSha256: 'd'.repeat(64),
  sequenceNumber: '7',
  subjects: [
    {
      segmentId: '55555555-5555-4555-8555-555555555555',
      eventId: RECEIPT.eventId,
      personObservationIndex: 0,
    },
  ],
  retiredSegmentIds: [] as string[],
};

const VALID_ENVELOPE = {
  schemaVersion: '1.0.0',
  event: {
    // Deliberately different/untrusted IDs in raw payload to prove Step 2 never trusts raw params.
    cameraExternalId: 'forged-camera',
    framePartition: { frameId: '99999999-9999-4999-8999-999999999999' },
  },
  context: {
    cameraId: '88888888-8888-4888-8888-888888888888',
  },
};

test('combined tracked-parts/deliver enforces auth, mode gate, auth-bound key, idempotent sealed retry, distinct outcomes, and fail-closed errors', async (t) => {
  const calls: string[] = [];
  let storeHandler: (
    db: unknown,
    event: unknown,
    context: unknown,
    credential: string,
  ) => Promise<{ receipt: typeof RECEIPT; duplicate: boolean }> = async () => ({
    receipt: RECEIPT,
    duplicate: false,
  });
  let processStoredHandler: (
    db: unknown,
    receipt: unknown,
    credential: string,
  ) => Promise<{ key: typeof AUTH_KEY; outcome: Record<string, unknown> }> = async () => ({
    key: AUTH_KEY,
    outcome: { kind: 'SEALED', result: SEALED_RESULT },
  });
  let processRequestHandler: (
    db: unknown,
    key: unknown,
    credential: string,
  ) => Promise<Record<string, unknown>> = async () => ({
    kind: 'PENDING_PREDECESSOR',
    reason: 'SOURCE_GAP',
  });
  let recoveryHandler: (scope: unknown) => Promise<void> = async () => undefined;

  const fakeDb = { fake: 'datasource' };
  const module = await Test.createTestingModule({
    controllers: [TrackedFrameDeliveryController],
    providers: [
      ServiceAuthGuard,
      TrackedFrameDeliveryService,
      {
        provide: ConfigService,
        useValue: new ConfigService({
          SMARTSITE_AI_SERVICE_TOKEN: TOKEN,
          AI_TRACKED_FRAME_RUNTIME_POLICY: { recovery: { mode: 'REQUEST_DRIVEN' } },
        }),
      },
      { provide: DataSource, useValue: fakeDb },
      {
        provide: TrackedFramePrototypeStore,
        useValue: {
          async store(db: unknown, event: unknown, context: unknown, credential: string) {
            assert.equal(db, fakeDb);
            assert.equal(credential, SECRET);
            calls.push('store');
            return storeHandler(db, event, context, credential);
          },
        },
      },
      {
        provide: TrackedFrameAdmission,
        useValue: {
          async processStoredReceipt(db: unknown, receipt: unknown, credential: string) {
            assert.equal(db, fakeDb);
            assert.deepEqual(receipt, RECEIPT);
            assert.equal(credential, SECRET);
            calls.push('processStoredReceipt');
            return processStoredHandler(db, receipt, credential);
          },
          async processRequest(db: unknown, key: unknown, credential: string) {
            assert.equal(db, fakeDb);
            assert.deepEqual(key, AUTH_KEY);
            assert.equal(credential, SECRET);
            calls.push('processRequest');
            return processRequestHandler(db, key, credential);
          },
        },
      },
      {
        provide: TrackedFrameRecovery,
        useValue: {
          isRequestDriven: true,
          async progressCamera(scope: unknown) {
            assert.deepEqual(scope, AUTH_KEY);
            calls.push('progressCamera');
            return recoveryHandler(scope);
          },
        },
      },
    ],
  }).compile();

  const app = module.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.listen(0, '127.0.0.1');

  try {
    const url = `${await app.getUrl()}/api/v1/integrations/ai/tracked-parts/deliver`;
    const headers = {
      authorization: `Bearer ${TOKEN}`,
      'x-worker-generation-secret': SECRET,
      'content-type': 'application/json',
    };
    const post = (
      body: unknown = VALID_ENVELOPE,
      extraHeaders: Record<string, string> = headers,
      suffix = '',
    ) =>
      fetch(url + suffix, {
        method: 'POST',
        headers: extraHeaders,
        body: JSON.stringify(body),
      });

    // 1. Auth and HTTP envelope boundaries fail closed before any service call.
    assert.equal((await post(VALID_ENVELOPE, { 'content-type': 'application/json' })).status, 401);
    assert.equal(
      (
        await post(VALID_ENVELOPE, {
          authorization: headers.authorization,
          'content-type': 'application/json',
        })
      ).status,
      401,
    );
    assert.equal((await post(VALID_ENVELOPE, headers, '?mode=fast')).status, 400);
    for (const invalidBody of [
      null,
      [],
      { schemaVersion: '2.0.0', event: {}, context: {} },
      { schemaVersion: '1.0.0', event: {} },
      { schemaVersion: '1.0.0', event: {}, context: {}, allowed: true },
    ]) {
      assert.equal((await post(invalidBody)).status, 400);
    }
    assert.deepEqual(calls, []);

    // 2. TIMER mode fails closed with 404 before storing or admitting anything.
    const recovery = module.get<{ isRequestDriven: boolean }>(TrackedFrameRecovery);
    recovery.isRequestDriven = false;
    assert.equal((await post()).status, 404);
    assert.deepEqual(calls, []);
    recovery.isRequestDriven = true;

    // 3. Happy path: single round-trip stores and seals with auth-bound key and canonical shape.
    let response = await post();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    let body = await response.json();
    assert.deepEqual(parseTrackedPartDeliveryResponse(body), {
      schemaVersion: '1.0.0',
      kind: 'TRACKED_PART_DELIVERED',
      receipt: RECEIPT,
      frame: { status: 'SEALED', result: SEALED_RESULT },
    });
    assert.deepEqual(calls, ['store', 'processStoredReceipt']);

    // 4. Duplicate sealed part retry returns 200 with immutable receipt + existing sealed result (never 409).
    calls.length = 0;
    storeHandler = async () => ({ receipt: RECEIPT, duplicate: true });
    processStoredHandler = async () => ({
      key: AUTH_KEY,
      outcome: { kind: 'SEALED', result: SEALED_RESULT },
    });
    response = await post();
    assert.equal(response.status, 200);
    body = await response.json();
    assert.deepEqual(parseTrackedPartDeliveryResponse(body), {
      schemaVersion: '1.0.0',
      kind: 'TRACKED_PART_DELIVERED',
      receipt: RECEIPT,
      frame: { status: 'SEALED', result: SEALED_RESULT },
    });
    assert.deepEqual(calls, ['store', 'processStoredReceipt']);

    // 5. Conflicting duplicate/sealed payload still rejects with 409 and never invokes Step 2.
    calls.length = 0;
    storeHandler = async () => {
      throw new PublicHttpException(409, {
        code: 'CONFLICT',
        message: 'Tracked raw storage is unavailable',
      });
    };
    assert.equal((await post()).status, 409);
    assert.deepEqual(calls, ['store']);

    // 6. Multipart incomplete frame returns PENDING/PENDING_PARTS and bounds recovery on auth-bound key.
    calls.length = 0;
    storeHandler = async () => ({ receipt: RECEIPT, duplicate: false });
    processStoredHandler = async () => ({
      key: AUTH_KEY,
      outcome: { kind: 'PENDING_PARTS' },
    });
    response = await post();
    assert.equal(response.status, 200);
    body = await response.json();
    assert.deepEqual(parseTrackedPartDeliveryResponse(body), {
      schemaVersion: '1.0.0',
      kind: 'TRACKED_PART_DELIVERED',
      receipt: RECEIPT,
      frame: { status: 'PENDING', reason: 'PENDING_PARTS' },
    });
    assert.deepEqual(calls, ['store', 'processStoredReceipt', 'progressCamera']);

    // 7. Continuity SOURCE_GAP stays PENDING/SOURCE_GAP after bounded recovery (never faked SEALED or SOURCE_REVIEW_ONLY).
    calls.length = 0;
    processStoredHandler = async () => ({
      key: AUTH_KEY,
      outcome: { kind: 'PENDING_PREDECESSOR', reason: 'SOURCE_GAP' },
    });
    processRequestHandler = async () => ({
      kind: 'PENDING_PREDECESSOR',
      reason: 'SOURCE_GAP',
    });
    response = await post();
    assert.equal(response.status, 200);
    body = await response.json();
    assert.deepEqual(parseTrackedPartDeliveryResponse(body), {
      schemaVersion: '1.0.0',
      kind: 'TRACKED_PART_DELIVERED',
      receipt: RECEIPT,
      frame: { status: 'PENDING', reason: 'SOURCE_GAP' },
    });
    assert.deepEqual(calls, ['store', 'processStoredReceipt', 'progressCamera', 'processRequest']);

    // 8. EARLIER_PENDING unblocked during bounded recovery seals immediately on the same response.
    calls.length = 0;
    processStoredHandler = async () => ({
      key: AUTH_KEY,
      outcome: { kind: 'PENDING_PREDECESSOR', reason: 'EARLIER_PENDING' },
    });
    processRequestHandler = async () => ({
      kind: 'SEALED',
      result: SEALED_RESULT,
    });
    response = await post();
    assert.equal(response.status, 200);
    body = await response.json();
    assert.deepEqual(parseTrackedPartDeliveryResponse(body), {
      schemaVersion: '1.0.0',
      kind: 'TRACKED_PART_DELIVERED',
      receipt: RECEIPT,
      frame: { status: 'SEALED', result: SEALED_RESULT },
    });
    assert.deepEqual(calls, ['store', 'processStoredReceipt', 'progressCamera', 'processRequest']);

    // 9. REVIEW_ONLY / SOURCE_REVIEW_ONLY is distinct from SOURCE_GAP and never calls progressCamera.
    calls.length = 0;
    processStoredHandler = async () => ({
      key: AUTH_KEY,
      outcome: { kind: 'REVIEW_ONLY', reason: 'SOURCE_REVIEW_ONLY' },
    });
    response = await post();
    assert.equal(response.status, 200);
    body = await response.json();
    assert.deepEqual(parseTrackedPartDeliveryResponse(body), {
      schemaVersion: '1.0.0',
      kind: 'TRACKED_PART_DELIVERED',
      receipt: RECEIPT,
      frame: { status: 'REVIEW_ONLY', reason: 'SOURCE_REVIEW_ONLY' },
    });
    assert.deepEqual(calls, ['store', 'processStoredReceipt']);

    // 10. Repeated auth revocation in Step 2 (or Step 2 re-check) fails closed with 401.
    calls.length = 0;
    processStoredHandler = async () => {
      throw new PublicHttpException(401, {
        code: 'UNAUTHORIZED',
        message: 'Worker generation is not active',
      });
    };
    assert.equal((await post()).status, 401);
    assert.deepEqual(calls, ['store', 'processStoredReceipt']);

    calls.length = 0;
    processStoredHandler = async () => ({
      key: AUTH_KEY,
      outcome: { kind: 'PENDING_PREDECESSOR', reason: 'EARLIER_PENDING' },
    });
    processRequestHandler = async () => {
      throw new PublicHttpException(401, {
        code: 'UNAUTHORIZED',
        message: 'Worker generation was revoked',
      });
    };
    assert.equal((await post()).status, 401);
    assert.deepEqual(calls, ['store', 'processStoredReceipt', 'progressCamera', 'processRequest']);

    // One rolled-back transaction can recover without replaying a committed stage.
    calls.length = 0;
    let conflict = true;
    processStoredHandler = async () => {
      if (conflict) {
        conflict = false;
        throw { driverError: { code: '40001' } };
      }
      return { key: AUTH_KEY, outcome: { kind: 'SEALED', result: SEALED_RESULT } };
    };
    assert.equal((await post()).status, 200);
    assert.deepEqual(calls, ['store', 'processStoredReceipt', 'processStoredReceipt']);

    calls.length = 0;
    let attempts = 0;
    storeHandler = async () => {
      if (++attempts === 1) throw { code: '40P01' };
      return { receipt: RECEIPT, duplicate: true };
    };
    processStoredHandler = async () => { throw { code: '55P03' }; };
    assert.equal((await post()).status, 503);
    assert.deepEqual(calls, ['store', 'store', 'processStoredReceipt']);

    // No additional wait after a slow failed transaction.
    calls.length = 0;
    let clock = 0;
    const timer = t.mock.method(performance, 'now', () => clock);
    try {
      storeHandler = async () => {
        clock = 500;
        throw { code: '55P03' };
      };
      await assert.rejects(
        app.get(TrackedFrameDeliveryService).deliver(VALID_ENVELOPE.event, VALID_ENVELOPE.context, SECRET),
        (err: unknown) => err instanceof PublicHttpException && err.getStatus() === 503,
      );
      assert.deepEqual(calls, ['store']);
    } finally {
      timer.mock.restore();
    }

    for (const code of ['57014', 'ECONNRESET', '08006']) {
      calls.length = 0;
      storeHandler = async () => { throw { code }; };
      assert.equal((await post()).status, 503);
      assert.deepEqual(calls, ['store']);
    }

    // 11. Transient DB contention in Step 1, Step 2, or recovery translates to retryable 503.
    calls.length = 0;
    storeHandler = async () => {
      throw { code: '57014', message: 'statement timeout' };
    };
    response = await post();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'AI_INGESTION_UNAVAILABLE');

    calls.length = 0;
    storeHandler = async () => ({ receipt: RECEIPT, duplicate: false });
    processStoredHandler = async () => {
      throw { driverError: { code: '55P03' } };
    };
    response = await post();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'AI_INGESTION_UNAVAILABLE');

    calls.length = 0;
    processStoredHandler = async () => ({
      key: AUTH_KEY,
      outcome: { kind: 'PENDING_PARTS' },
    });
    recoveryHandler = async () => {
      throw { code: '40001' };
    };
    response = await post();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'AI_INGESTION_UNAVAILABLE');
    recoveryHandler = async () => undefined;

    // 12. Malformed/unexpected internal outcomes fail closed with 503 (never leak unvalidated payload).
    for (const badOutcome of [
      { kind: 'NOT_FOUND' },
      { kind: 'SEALED', result: { ...SEALED_RESULT, allowed: true } },
      { kind: 'REVIEW_ONLY', reason: 'UNRECOGNIZED_REASON' },
    ]) {
      processStoredHandler = async () => ({ key: AUTH_KEY, outcome: badOutcome });
      response = await post();
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'AI_INGESTION_UNAVAILABLE');
    }
  } finally {
    await app.close();
  }
});

test('TrackedFrameAdmission.processStoredReceipt derives key strictly from verified stored receipt and fails closed on mismatch', async () => {
  const admission = new TrackedFrameAdmission(
    {} as TrackedPartAuthenticator,
    {
      firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
      maxCaptureGapMs: 2000,
      maxSourceSequenceGap: '64',
      maxSegmentRows: 32,
    },
    { project: async () => undefined },
  );

  // Rejects malformed receipt synchronously before opening a transaction.
  assert.throws(() =>
    admission.processStoredReceipt({} as DataSource, { ...RECEIPT, eventId: 'not-a-uuid' }, SECRET),
  );
  assert.throws(() =>
    admission.processStoredReceipt({} as DataSource, { ...RECEIPT, payloadHash: 'short' }, SECRET),
  );

  // Missing row or binding/payload/routeMode mismatch fails closed with 503 without acquiring row locks.
  for (const row of [
    undefined,
    {
      cameraId: AUTH_KEY.cameraId,
      generationId: AUTH_KEY.generationId,
      streamSessionId: AUTH_KEY.streamSessionId,
      frameId: AUTH_KEY.frameId,
      payloadHash: 'f'.repeat(64),
      bindingHash: RECEIPT.bindingHash,
      routeMode: 'EPISODE_TRACKED',
    },
    {
      cameraId: AUTH_KEY.cameraId,
      generationId: AUTH_KEY.generationId,
      streamSessionId: AUTH_KEY.streamSessionId,
      frameId: AUTH_KEY.frameId,
      payloadHash: RECEIPT.payloadHash,
      bindingHash: 'f'.repeat(64),
      routeMode: 'EPISODE_TRACKED',
    },
    {
      cameraId: AUTH_KEY.cameraId,
      generationId: AUTH_KEY.generationId,
      streamSessionId: AUTH_KEY.streamSessionId,
      frameId: AUTH_KEY.frameId,
      payloadHash: RECEIPT.payloadHash,
      bindingHash: RECEIPT.bindingHash,
      routeMode: 'LEGACY',
    },
  ]) {
    const queries: string[] = [];
    const fakeSource = {
      async transaction<T>(
        fn: (manager: { query: (sql: string) => Promise<unknown[]> }) => Promise<T>,
      ) {
        return fn({
          async query(sql: string) {
            queries.push(sql);
            if (sql.includes('FROM ai_observation_event')) return row ? [row] : [];
            return [];
          },
        });
      },
    } as unknown as DataSource;

    await assert.rejects(
      () => admission.processStoredReceipt(fakeSource, RECEIPT, SECRET),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
    );
    assert.equal(queries[0], "SET LOCAL lock_timeout='1500ms'");
    assert.equal(queries[1], "SET LOCAL statement_timeout='1800ms'");
    assert.equal(queries[2]?.includes('FOR UPDATE'), false);
  }
});
