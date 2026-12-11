import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { queryObjects } from 'node:v8';
import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { BackendEnvironment } from '../src/config/environment.js';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import type { AuthService, AuthenticatedUser } from '../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import {
  CameraPreviewService,
  type CameraPreviewLogger,
} from '../src/modules/cameras/camera-preview.service.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';

function buildFixture() {
  const state = {
    roleAssignments: [
      { role: UserRole.SITE_MANAGER, siteId: SITE_A },
    ] as AuthenticatedUser['roleAssignments'],
    isActive: true,
    mustChangePassword: false,
    revokedAfterFetch: false,
    authCalls: 0,
    fetchCalls: 0,
    cameraType: 'ZONE' as 'ZONE' | 'GATE',
    cameraStatus: CameraStatus.ACTIVE,
    cameraSiteId: SITE_A,
    frameZoneAnchor: undefined as unknown,
  };

  const config = {
    get(key: keyof BackendEnvironment) {
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return { 'camera-a': 'http://127.0.0.1:8002' };
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return 'fake-service-token-for-unit-test';
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  const auth = {
    async authenticate() {
      state.authCalls++;
      if (state.revokedAfterFetch && state.fetchCalls > 0) {
        throw new UnauthorizedException();
      }
      return {
        sessionId: SESSION_ID,
        clientType: 'WEB',
        user: {
          id: randomUUID(),
          username: 'actor',
          displayName: 'Actor',
          isActive: state.isActive,
          mustChangePassword: state.mustChangePassword,
          roleAssignments: state.roleAssignments,
        },
      };
    },
  } as unknown as AuthService;

  const cameras = {
    async get() {
      return {
        id: CAMERA_ID,
        siteId: state.cameraSiteId,
        externalId: 'camera-a',
        type: state.cameraType,
        status: state.cameraStatus,
        code: 'CAM-A',
        name: 'Camera A',
        configurationVersion: 1,
        createdAt: new Date('2026-11-20T00:00:00.000Z'),
      };
    },
    async list() {
      return {
        items: [
          {
            id: CAMERA_ID,
            siteId: SITE_A,
            externalId: 'camera-a',
            code: 'CAM-A',
            name: 'Camera A',
            status: CameraStatus.ACTIVE,
            configurationVersion: 1,
            createdAt: new Date('2026-11-20T00:00:00.000Z'),
          },
        ],
        total: 1,
      };
    },
    async observationZones() {
      return {
        siteId: SITE_A,
        cameraId: CAMERA_ID,
        configurationVersion: 1,
        items: [],
        total: 0,
        unresolvedRegionCount: 0,
      };
    },
  } as unknown as CameraConfigurationService;

  const fetcher: typeof fetch = async () => {
    state.fetchCalls++;
    return Response.json({
      sourceKind: 'LIVE',
      frame: {
        type: 'frame',
        previewVersion: 1,
        cameraExternalId: 'camera-a',
        sessionId: SESSION_ID,
        sequenceNumber: '1',
        capturedAt: new Date().toISOString(),
        width: 640,
        height: 480,
        imageDataUrl: 'data:image/jpeg;base64,AA==',
        detections: [],
        zoneDetections: [],
        zonePolygons: [],
        ...(state.frameZoneAnchor !== undefined ? { zoneAnchor: state.frameZoneAnchor } : {}),
      },
    });
  };

  return { state, service: new CameraPreviewService(config, auth, cameras, fetcher) };
}

test('live video releases consumed upstream chunks before the viewer disconnects', async () => {
  class MediaChunk extends Uint8Array {}
  const f = buildFixture();
  const fixture = f.service as unknown as {
    config: ConfigService<BackendEnvironment, true>;
    auth: AuthService;
    cameras: CameraConfigurationService;
  };
  let produced = 0;
  let markProduced!: () => void;
  const allProduced = new Promise<void>((resolve) => {
    markProduced = resolve;
  });
  const fetcher: typeof fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (produced === 256) {
            markProduced();
            return;
          }
          const line = JSON.stringify({
            type: 'media-frame',
            mediaVersion: 1,
            cameraExternalId: 'camera-a',
            sessionId: SESSION_ID,
            sequenceNumber: String(++produced),
            capturedAt: new Date().toISOString(),
            width: 640,
            height: 480,
            imageDataUrl: 'data:image/jpeg;base64,AA==',
          });
          controller.enqueue(new MediaChunk(new TextEncoder().encode(line + '\n')));
        },
      }),
      { headers: { 'content-type': 'application/x-ndjson' } },
    );
  const service = new CameraPreviewService(fixture.config, fixture.auth, fixture.cameras, fetcher);
  const abort = new AbortController();
  const stream = service.video('token', SITE_A, CAMERA_ID, abort.signal);
  try {
    assert.equal((await stream.next()).done, false);
    await allProduced;
    await new Promise<void>((resolve) => setImmediate(resolve));
    // queryObjects performs full GC; a live abort waiter must not retain old JPEG chunks.
    const retained = queryObjects(MediaChunk, { format: 'count' });
    assert.ok(retained <= 2, `Consumed stream chunks still reachable: ${retained}`);
    assert.equal(abort.signal.aborted, false);
  } finally {
    abort.abort();
    await stream.return(undefined);
    await service.onModuleDestroy();
  }
});

test('video frames and EOF cannot race past an uninstalled consumer wake wait', async () => {
  for (let phase = 0; phase < 9; phase++) {
    const f = buildFixture();
    const fixture = f.service as unknown as {
      config: ConfigService<BackendEnvironment, true>;
      auth: AuthService;
      cameras: CameraConfigurationService;
    };
    const frame = (sequence: number) =>
      new TextEncoder().encode(
        JSON.stringify({
          type: 'media-frame',
          mediaVersion: 1,
          cameraExternalId: 'camera-a',
          sessionId: SESSION_ID,
          sequenceNumber: String(sequence),
          capturedAt: new Date().toISOString(),
          width: 640,
          height: 480,
          imageDataUrl: 'data:image/jpeg;base64,AA==',
        }) + '\n',
      );
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const fetcher: typeof fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            source = controller;
            controller.enqueue(frame(1));
          },
        }),
        { headers: { 'content-type': 'application/x-ndjson' } },
      );
    const service = new CameraPreviewService(
      fixture.config,
      fixture.auth,
      fixture.cameras,
      fetcher,
    );
    const abort = new AbortController();
    const stream = service.video('token', SITE_A, CAMERA_ID, abort.signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      assert.equal((await stream.next()).value?.sequenceNumber, '1');
      const eof = phase === 8;
      if (eof) {
        source.close();
        await Promise.resolve();
        await Promise.resolve();
      } else source.enqueue(frame(2));
      const next = new Promise<Awaited<ReturnType<typeof stream.next>>>((resolve, reject) => {
        const resume = (remaining: number) => {
          if (remaining > 0) queueMicrotask(() => resume(remaining - 1));
          else void stream.next().then(resolve, reject);
        };
        if (eof) void stream.next().then(resolve, reject);
        else queueMicrotask(() => resume(phase));
      });
      const result = await Promise.race([
        next,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`Lost frame wake at phase ${phase}`)), 250);
        }),
      ]);
      if (eof) assert.equal(result.done, true);
      else assert.equal(result.value?.sequenceNumber, '2');
    } finally {
      clearTimeout(timer);
      abort.abort();
      await stream.return(undefined);
      await service.onModuleDestroy();
    }
  }
});

test('CameraPreviewService allows assigned same-site SITE_MANAGER and SAFETY_OFFICER across monitoring endpoints', async () => {
  for (const role of [UserRole.SITE_MANAGER, UserRole.SAFETY_OFFICER] as const) {
    const f = buildFixture();
    f.state.roleAssignments = [{ role, siteId: SITE_A }];
    const preview = await f.service.read('token', SITE_A, CAMERA_ID);
    assert.equal(preview.cameraId, CAMERA_ID);
    assert.equal(preview.siteId, SITE_A);
    assert.equal(f.state.fetchCalls, 1);

    const listResult = await f.service.list('token', SITE_A, 0, 20);
    assert.equal(listResult.total, 1);

    const zones = await f.service.observationZones('token', SITE_A, CAMERA_ID, 0, 20);
    assert.equal(zones.cameraId, CAMERA_ID);
  }
});

test('CameraPreviewService denies cross-site, unassigned, global admin, non-monitoring roles, inactive users, and password-change-required before fetch', async () => {
  for (const mutate of [
    (s: ReturnType<typeof buildFixture>['state']) =>
      (s.roleAssignments = [{ role: UserRole.ADMIN, siteId: null }]),
    (s: ReturnType<typeof buildFixture>['state']) =>
      (s.roleAssignments = [{ role: UserRole.SITE_MANAGER, siteId: null }]),
    (s: ReturnType<typeof buildFixture>['state']) =>
      (s.roleAssignments = [{ role: UserRole.SITE_MANAGER, siteId: SITE_B }]),
    (s: ReturnType<typeof buildFixture>['state']) =>
      (s.roleAssignments = [{ role: UserRole.SAFETY_OFFICER, siteId: SITE_B }]),
    (s: ReturnType<typeof buildFixture>['state']) =>
      (s.roleAssignments = [{ role: UserRole.WORKER, siteId: SITE_A }]),
    (s: ReturnType<typeof buildFixture>['state']) => (s.isActive = false),
  ]) {
    const f = buildFixture();
    mutate(f.state);
    await assert.rejects(f.service.read('token', SITE_A, CAMERA_ID), (error: unknown) => {
      return error instanceof PublicHttpException && error.getStatus() === 403;
    });
    assert.equal(f.state.fetchCalls, 0);
  }

  const pwdBlocked = buildFixture();
  pwdBlocked.state.mustChangePassword = true;
  await assert.rejects(
    pwdBlocked.service.read('token', SITE_A, CAMERA_ID),
    (error: unknown) =>
      error instanceof PublicHttpException &&
      error.getStatus() === 403 &&
      error.publicPayload.code === 'PASSWORD_CHANGE_REQUIRED',
  );
  assert.equal(pwdBlocked.state.fetchCalls, 0);
});

test('CameraPreviewService retains GATE camera 503 denial and post-fetch revocation 401 denial for SITE_MANAGER', async () => {
  const gate = buildFixture();
  gate.state.cameraType = 'GATE';
  await assert.rejects(
    gate.service.read('token', SITE_A, CAMERA_ID),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
  );
  assert.equal(gate.state.fetchCalls, 0);

  const revoked = buildFixture();
  revoked.state.revokedAfterFetch = true;
  await assert.rejects(
    revoked.service.read('token', SITE_A, CAMERA_ID),
    (error: unknown) => error instanceof UnauthorizedException,
  );
  assert.equal(revoked.state.fetchCalls, 1);
});

test('CameraPreviewService preserves optional canonical zoneAnchor and fails closed on invalid anchor values', async () => {
  const legacy = buildFixture();
  const legacyPreview = await legacy.service.read('token', SITE_A, CAMERA_ID);
  assert.equal(legacyPreview.frame.zoneAnchor, undefined);

  const boxCenter = buildFixture();
  boxCenter.state.frameZoneAnchor = 'BOX_CENTER';
  const boxCenterPreview = await boxCenter.service.read('token', SITE_A, CAMERA_ID);
  assert.equal(boxCenterPreview.frame.zoneAnchor, 'BOX_CENTER');

  const bottomCenter = buildFixture();
  bottomCenter.state.frameZoneAnchor = 'BOTTOM_CENTER';
  const bottomCenterPreview = await bottomCenter.service.read('token', SITE_A, CAMERA_ID);
  assert.equal(bottomCenterPreview.frame.zoneAnchor, 'BOTTOM_CENTER');

  const invalid = buildFixture();
  invalid.state.frameZoneAnchor = 'TOP_CENTER';
  await assert.rejects(
    invalid.service.read('token', SITE_A, CAMERA_ID),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
  );
});

test('CameraPreviewService logs safe non-sensitive reason codes on video-stream rejections without loosening 2000ms freshness guard', async () => {
  const secretToken = 'super-secret-preview-token-never-log';
  const upstreamOrigin = 'http://127.0.0.1:8002';

  const runStreamCase = async (line: string) => {
    const warnings: unknown[] = [];
    const logger: CameraPreviewLogger = {
      warn(message: unknown) {
        warnings.push(message);
      },
    };
    const config = {
      get(key: keyof BackendEnvironment) {
        if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return { 'camera-a': upstreamOrigin };
        if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return secretToken;
        return undefined;
      },
    } as unknown as ConfigService<BackendEnvironment, true>;
    const f = buildFixture();
    const fetcher: typeof fetch = async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`${line}\n`));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      });
    };
    const service = new CameraPreviewService(
      config,
      (f.service as unknown as { auth: AuthService }).auth,
      (f.service as unknown as { cameras: CameraConfigurationService }).cameras,
      fetcher,
      undefined,
      undefined,
      logger,
    );
    await assert.rejects(
      async () => {
        const stream = service.video('token', SITE_A, CAMERA_ID);
        while (!(await stream.next()).done) {
          // drain
        }
      },
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
    );
    const serialized = JSON.stringify(warnings);
    assert.ok(!serialized.includes(secretToken), 'warning must never leak service token');
    assert.ok(!serialized.includes(upstreamOrigin), 'warning must never leak upstream origin URL');
    return warnings as Array<Record<string, unknown>>;
  };

  // 1) Stale frame (> 2000ms old) fails closed with 503 and logs FRESHNESS_STALE + safe ageMs
  const staleCapturedAt = new Date(Date.now() - 2500).toISOString();
  const staleWarnings = await runStreamCase(
    JSON.stringify({
      type: 'media-frame',
      mediaVersion: 1,
      cameraExternalId: 'camera-a',
      sessionId: SESSION_ID,
      sequenceNumber: '1',
      capturedAt: staleCapturedAt,
      width: 640,
      height: 480,
      imageDataUrl: 'data:image/jpeg;base64,AA==',
    }),
  );
  assert.equal(staleWarnings.length, 1);
  assert.equal(staleWarnings[0]?.event, 'camera_preview_stream_rejected');
  assert.equal(staleWarnings[0]?.reason, 'FRESHNESS_STALE');
  assert.equal(staleWarnings[0]?.siteId, SITE_A);
  assert.equal(staleWarnings[0]?.cameraId, CAMERA_ID);
  assert.equal(typeof staleWarnings[0]?.ageMs, 'number');
  assert.ok((staleWarnings[0]?.ageMs as number) >= 2000);

  // 2) Future-skewed frame (< -1000ms) fails closed with 503 and logs FRESHNESS_FUTURE
  const futureCapturedAt = new Date(Date.now() + 2500).toISOString();
  const futureWarnings = await runStreamCase(
    JSON.stringify({
      type: 'media-frame',
      mediaVersion: 1,
      cameraExternalId: 'camera-a',
      sessionId: SESSION_ID,
      sequenceNumber: '1',
      capturedAt: futureCapturedAt,
      width: 640,
      height: 480,
      imageDataUrl: 'data:image/jpeg;base64,AA==',
    }),
  );
  assert.equal(futureWarnings.length, 1);
  assert.equal(futureWarnings[0]?.reason, 'FRESHNESS_FUTURE');

  // 3) Malformed JSON fails closed with 503 and logs PARSE_ERROR
  const parseWarnings = await runStreamCase('{not-json');
  assert.equal(parseWarnings.length, 1);
  assert.equal(parseWarnings[0]?.reason, 'PARSE_ERROR');

  // 4) Wrong cameraExternalId fails closed with 503 and logs CAMERA_EXTERNAL_ID_MISMATCH
  const mismatchWarnings = await runStreamCase(
    JSON.stringify({
      type: 'media-frame',
      mediaVersion: 1,
      cameraExternalId: 'other-camera',
      sessionId: SESSION_ID,
      sequenceNumber: '1',
      capturedAt: new Date().toISOString(),
      width: 640,
      height: 480,
      imageDataUrl: 'data:image/jpeg;base64,AA==',
    }),
  );
  assert.equal(mismatchWarnings.length, 1);
  assert.equal(mismatchWarnings[0]?.reason, 'CAMERA_EXTERNAL_ID_MISMATCH');
});
