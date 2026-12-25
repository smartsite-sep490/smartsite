import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { HttpStatus, Logger, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import {
  MAX_CAMERA_MEDIA_FRAME_BYTES,
  MAX_CAMERA_OVERLAY_METADATA_BYTES,
  type CameraMediaFrame,
  type CameraOverlayMetadataFrame,
} from '@smartsite/contracts/camera-preview';
import type { DataSource } from 'typeorm';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { HttpExceptionFilter } from '../src/common/http/http-exception.filter.js';
import { requestIdMiddleware } from '../src/common/http/request-id.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import type { AuthService, AuthenticatedUser } from '../src/modules/auth/auth.service.js';
import { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import { UserAuthGuard } from '../src/modules/auth/user-auth.guard.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraPreviewController } from '../src/modules/cameras/camera-preview.controller.js';
import { CameraPreviewService } from '../src/modules/cameras/camera-preview.service.js';
import { createTestConfig } from './support/config.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '22222222-2222-4222-8222-222222222222';
const CAM_1 = '33333333-3333-4333-8333-333333333331';
const CAM_2 = '33333333-3333-4333-8333-333333333332';
const CAM_3 = '33333333-3333-4333-8333-333333333333';
const CAM_BROWSER = '33333333-3333-4333-8333-333333333334';
const SESSION_1 = '44444444-4444-4444-8444-444444444441';
const SESSION_2 = '44444444-4444-4444-8444-444444444442';
const SESSION_FOREIGN = '44444444-4444-4444-8444-444444444499';
const BROWSER_LEASE = '55555555-5555-4555-8555-555555555551';
const ARTIFACT_SHA = 'e'.repeat(64);
const encoder = new TextEncoder();

test('v2 HTTP negotiation emits exact raw and tracked metadata and retains scope checks', async () => {
  const h = createHarness();
  const raw = mediaFrame();
  const overlay = {
    ...overlayFrame({ capturedAt: raw.capturedAt }),
    overlayVersion: 2,
    overlayStage: 'TRACKED_ANALYSIS',
  };
  h.state.handler = () =>
    ndjsonResponse([JSON.stringify(raw) + '\n' + JSON.stringify(overlay) + '\n']);
  const app = await h.startHttpServer();
  try {
    const response = await fetch(
      `${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream?metadataVersion=2`,
      {
        headers: { Authorization: 'Bearer token' },
      },
    );
    assert.equal(response.status, 200);
    const lines = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(lines, [raw, overlay]);
    assert.match(h.state.fetchCalls[0]!.url, /metadataVersion=2/);
    assert.equal(
      h.state.authCalls,
      3,
      'one initial scope check and one rechecked cycle for the exact pair',
    );
    const denied = await fetch(
      `${app.baseUrl}/api/v1/sites/${SITE_B}/cameras/${CAM_1}/video-stream?metadataVersion=2`,
      {
        headers: { Authorization: 'Bearer token' },
      },
    );
    assert.equal(denied.status, 403);
  } finally {
    await app.close();
  }
});

test('v2 skips an exact pair that expires during authorization when fresh pixels are queued', async () => {
  const h = createHarness();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  const first = mediaFrame({ capturedAt: new Date(now - 1900).toISOString() });
  const newer = mediaFrame({ sequenceNumber: '2', capturedAt: new Date(now).toISOString() });
  const tracked = {
    ...overlayFrame({ capturedAt: first.capturedAt }),
    overlayVersion: 2,
    overlayStage: 'TRACKED_ANALYSIS',
  };
  h.state.handler = () =>
    new Response([first, tracked, newer].map((v) => JSON.stringify(v) + '\n').join(''), {
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
  h.state.onAuthCheck = (count) => {
    if (count === 3) now += 150;
  };
  const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1);
  try {
    assert.deepEqual((await stream.next()).value, [newer]);
    assert.equal((await stream.next()).done, true);
  } finally {
    Date.now = originalNow;
    await stream.return(undefined);
  }
});

test('v2 discards a late summary expiring during authorization and continues fresh raw', async () => {
  const h = createHarness();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  const first = mediaFrame({ capturedAt: new Date(now - 1900).toISOString() });
  const newer = mediaFrame({ sequenceNumber: '20', capturedAt: new Date(now).toISOString() });
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          upstream = controller;
          controller.enqueue(encoder.encode(JSON.stringify(first) + '\n'));
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1);
  try {
    assert.deepEqual((await stream.next()).value, [first]);
    h.state.onAuthCheck = (count) => {
      if (count === 4) now += 150;
    };
    upstream.enqueue(
      encoder.encode(
        JSON.stringify(newer) +
          '\n' +
          JSON.stringify({
            ...overlayFrame({ capturedAt: first.capturedAt }),
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
          }) +
          '\n',
      ),
    );
    assert.deepEqual((await stream.next()).value, [newer]);
  } finally {
    await stream.return(undefined);
    Date.now = originalNow;
  }
});

test('v2 keeps the exact JPEG pair when tracked metadata arrives during delayed authorization', async () => {
  const h = createHarness();
  const originalNow = Date.now;
  const now = originalNow();
  Date.now = () => now;
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const rawFrames = Array.from({ length: 12 }, (_, index) => {
    const seq = index + 1;
    return mediaFrame({
      sequenceNumber: String(seq),
      capturedAt: new Date(now - (12 - seq) * 50).toISOString(),
    });
  });
  const raw9 = rawFrames[8]!;
  const tracked9 = {
    ...overlayFrame({
      sequenceNumber: raw9.sequenceNumber,
      capturedAt: raw9.capturedAt,
    }),
    overlayVersion: 2,
    overlayStage: 'TRACKED_ANALYSIS',
  };
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          upstream = controller;
          controller.enqueue(encoder.encode(rawFrames.map((v) => JSON.stringify(v) + '\n').join('')));
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  h.state.onAuthCheck = async (count) => {
    if (count !== 2) return;
    upstream.enqueue(encoder.encode(JSON.stringify(tracked9) + '\n'));
    await pause(15);
  };
  const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1);
  try {
    const first = await stream.next();
    assert.equal(first.done, false);
    assert.deepEqual(first.value, [raw9, tracked9]);
    assert.equal(
      h.state.authCalls,
      3,
      'one initial scope check and one rechecked cycle with no extra auth call',
    );
    upstream.close();
    let lastMediaSeq = BigInt(raw9.sequenceNumber);
    while (true) {
      const next = await stream.next();
      if (next.done) break;
      for (const packet of next.value) {
        if (packet.type === 'media-frame') {
          const seq = BigInt(packet.sequenceNumber);
          assert.ok(seq > lastMediaSeq, `expected strictly monotonic sequence after ${lastMediaSeq}, got ${seq}`);
          lastMediaSeq = seq;
        }
      }
    }
  } finally {
    Date.now = originalNow;
    await stream.return(undefined);
  }
});

test('v2 denies delivery when auth is revoked or role downgraded during delayed authorization', async () => {
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  for (const scenario of ['revoked', 'downgraded'] as const) {
    const h = createHarness();
    const now = Date.now();
    const rawFrames = Array.from({ length: 12 }, (_, index) => {
      const seq = index + 1;
      return mediaFrame({
        sequenceNumber: String(seq),
        capturedAt: new Date(now - (12 - seq) * 50).toISOString(),
      });
    });
    const raw9 = rawFrames[8]!;
    const tracked9 = {
      ...overlayFrame({
        sequenceNumber: raw9.sequenceNumber,
        capturedAt: raw9.capturedAt,
      }),
      overlayVersion: 2,
      overlayStage: 'TRACKED_ANALYSIS',
    };
    let upstream!: ReadableStreamDefaultController<Uint8Array>;
    h.state.handler = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            upstream = controller;
            controller.enqueue(
              encoder.encode(rawFrames.map((v) => JSON.stringify(v) + '\n').join('')),
            );
          },
        }),
        { headers: { 'Content-Type': 'application/x-ndjson' } },
      );
    h.state.onAuthCheck = async (count) => {
      if (count !== 2) return;
      upstream.enqueue(encoder.encode(JSON.stringify(tracked9) + '\n'));
      await pause(15);
      if (scenario === 'revoked') h.state.revoked = true;
      else h.state.roleAssignments = [{ role: UserRole.WORKER, siteId: SITE_A }];
    };
    let emitted = 0;
    const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1);
    try {
      await assert.rejects(
        async () => {
          const next = await stream.next();
          if (!next.done) emitted += 1;
        },
        (error: unknown) => {
          if (scenario === 'revoked') return error instanceof UnauthorizedException;
          return error instanceof PublicHttpException && error.getStatus() === 403;
        },
      );
      assert.equal(emitted, 0);
    } finally {
      await stream.return(undefined);
    }
  }
});

test('v2 fails closed when camera externalId changes, deactivates, or source retargets during delayed authorization', async () => {
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  for (const scenario of ['externalIdChanged', 'deactivated', 'retargeted'] as const) {
    const h = createHarness();
    const now = Date.now();
    const rawFrames = Array.from({ length: 12 }, (_, index) => {
      const seq = index + 1;
      return mediaFrame({
        sequenceNumber: String(seq),
        capturedAt: new Date(now - (12 - seq) * 50).toISOString(),
      });
    });
    const raw9 = rawFrames[8]!;
    const tracked9 = {
      ...overlayFrame({
        sequenceNumber: raw9.sequenceNumber,
        capturedAt: raw9.capturedAt,
      }),
      overlayVersion: 2,
      overlayStage: 'TRACKED_ANALYSIS',
    };
    let upstream!: ReadableStreamDefaultController<Uint8Array>;
    h.state.handler = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            upstream = controller;
            controller.enqueue(
              encoder.encode(rawFrames.map((v) => JSON.stringify(v) + '\n').join('')),
            );
          },
        }),
        { headers: { 'Content-Type': 'application/x-ndjson' } },
      );
    h.state.onAuthCheck = async (count) => {
      if (count !== 2) return;
      upstream.enqueue(encoder.encode(JSON.stringify(tracked9) + '\n'));
      if (scenario === 'externalIdChanged')
        h.cameraMap.get(CAM_1)!.externalId = 'camera-1-retargeted';
      else if (scenario === 'deactivated') h.cameraMap.get(CAM_1)!.status = CameraStatus.INACTIVE;
      else h.state.sources['camera-1'] = 'http://127.0.0.1:9999';
      await pause(15);
    };
    let emitted = 0;
    const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1);
    try {
      await assert.rejects(
        async () => {
          const next = await stream.next();
          if (!next.done) emitted += 1;
        },
        (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
      );
      assert.equal(emitted, 0);
    } finally {
      await stream.return(undefined);
    }
  }
});

test('v2 switches cleanly to a new session during delayed authorization and rejects retired session', async () => {
  const h = createHarness();
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const now = Date.now();
  const session1Raw = mediaFrame({
    sessionId: SESSION_1,
    sequenceNumber: '1',
    capturedAt: new Date(now - 100).toISOString(),
  });
  const session2Raw = mediaFrame({
    sessionId: SESSION_2,
    sequenceNumber: '1',
    capturedAt: new Date(now - 50).toISOString(),
  });
  const retiredSession1Raw = mediaFrame({
    sessionId: SESSION_1,
    sequenceNumber: '2',
    capturedAt: new Date(now).toISOString(),
  });
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          upstream = controller;
          controller.enqueue(encoder.encode(JSON.stringify(session1Raw) + '\n'));
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  h.state.onAuthCheck = async (count) => {
    if (count !== 2) return;
    upstream.enqueue(encoder.encode(JSON.stringify(session2Raw) + '\n'));
    await pause(15);
  };
  const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1);
  try {
    const first = await stream.next();
    assert.equal(first.done, false);
    assert.deepEqual(first.value, [session2Raw]);
    assert.equal(
      h.state.authCalls,
      3,
      'session switch during auth must not emit old session or add an extra auth cycle',
    );
    upstream.enqueue(encoder.encode(JSON.stringify(retiredSession1Raw) + '\n'));
    await assert.rejects(
      stream.next(),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
    );
  } finally {
    await stream.return(undefined);
  }
});

test('v2 fails closed when the only buffered frame expires during delayed authorization', async () => {
  const h = createHarness();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  const expiring = mediaFrame({ capturedAt: new Date(now - 1900).toISOString() });
  h.state.handler = () => ndjsonResponse([JSON.stringify(expiring) + '\n']);
  h.state.onAuthCheck = (count) => {
    if (count === 2) now += 200;
  };
  let emitted = 0;
  const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1);
  try {
    await assert.rejects(
      async () => {
        const next = await stream.next();
        if (!next.done) emitted += 1;
      },
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
    );
    assert.equal(emitted, 0);
  } finally {
    Date.now = originalNow;
    await stream.return(undefined);
  }
});

const VALID_BROWSER_JPEG = Buffer.from([
  255, 216, 255, 192, 0, 17, 8, 0, 80, 0, 120, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0, 255, 217,
]);

function mediaFrame(overrides: Partial<CameraMediaFrame> = {}): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: 'camera-1',
    sessionId: SESSION_1,
    sequenceNumber: '1',
    capturedAt: new Date().toISOString(),
    width: 640,
    height: 360,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
    ...overrides,
  };
}

function overlayFrame(
  overrides: Partial<CameraOverlayMetadataFrame> = {},
): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: 'camera-1',
    sessionId: SESSION_1,
    sequenceNumber: '1',
    capturedAt: new Date().toISOString(),
    width: 1280,
    height: 720,
    zoneAnchor: 'BOX_CENTER',
    zonePolygons: [
      {
        regionId: '55555555-5555-4555-8555-555555555555',
        geometryVersion: 3,
        coordinates: [
          [0.1, 0.15],
          [0.9, 0.15],
          [0.9, 0.92],
        ],
      },
    ],
    detections: [
      {
        trackId: 7,
        confidence: 0.94,
        active: true,
        label: 'MISSING HARD HAT',
        boundingBox: {
          x1: 0.22,
          y1: 0.18,
          x2: 0.44,
          y2: 0.84,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: {
          HARD_HAT: 'PRESENT',
          SAFETY_VEST: 'PRESENT',
        },
        alertState: 'CONFIRMED',
        confirmedMissingItems: ['HARD_HAT'],
        regionId: '55555555-5555-4555-8555-555555555555',
      },
    ],
    zoneDetections: [
      {
        trackId: 7,
        confidence: 0.94,
        active: true,
        label: 'ZONE ENTRY',
        boundingBox: {
          x1: 0.22,
          y1: 0.18,
          x2: 0.44,
          y2: 0.84,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        alertState: 'CONFIRMED',
        regionId: '55555555-5555-4555-8555-555555555555',
      },
    ],
    modelObjects: {
      modelFamily: 'yolo11s',
      experimental: true,
      scope: 'OBJECT_DETECTION_ONLY',
      artifactId: 'yolo11s-ppe-candidate-v1',
      artifactSha256: ARTIFACT_SHA,
      detections: [
        {
          classId: 13,
          className: 'fullbody-Harness',
          confidence: 0.88,
          boundingBox: {
            x1: 0.25,
            y1: 0.3,
            x2: 0.4,
            y2: 0.66,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
      ],
    },
    ...overrides,
  };
}

function ndjsonResponse(chunks: readonly (string | Uint8Array)[], onCancel?: () => void): Response {
  const encoded = chunks.map((chunk) =>
    typeof chunk === 'string' ? encoder.encode(chunk) : chunk,
  );
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (index < encoded.length) {
            controller.enqueue(encoded[index++]!);
            return;
          }
          controller.close();
        },
        cancel() {
          onCancel?.();
        },
      },
      { highWaterMark: 0 },
    ),
    {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    },
  );
}

function createHarness() {
  const nowMs = Date.now();
  const cameraMap = new Map([
    [
      CAM_1,
      {
        id: CAM_1,
        siteId: SITE_A,
        externalId: 'camera-1',
        type: 'ZONE' as 'ZONE' | 'GATE',
        status: CameraStatus.ACTIVE,
        code: 'CAM-1',
        name: 'Camera 1',
        configurationVersion: 1,
        createdAt: new Date('2026-11-20T00:00:00.000Z'),
      },
    ],
    [
      CAM_2,
      {
        id: CAM_2,
        siteId: SITE_A,
        externalId: 'camera-2',
        type: 'ZONE' as 'ZONE' | 'GATE',
        status: CameraStatus.ACTIVE,
        code: 'CAM-2',
        name: 'Camera 2',
        configurationVersion: 1,
        createdAt: new Date('2026-11-20T00:00:00.000Z'),
      },
    ],
    [
      CAM_3,
      {
        id: CAM_3,
        siteId: SITE_A,
        externalId: 'camera-3',
        type: 'ZONE' as 'ZONE' | 'GATE',
        status: CameraStatus.ACTIVE,
        code: 'CAM-3',
        name: 'Camera 3',
        configurationVersion: 1,
        createdAt: new Date('2026-11-20T00:00:00.000Z'),
      },
    ],
    [
      CAM_BROWSER,
      {
        id: CAM_BROWSER,
        siteId: SITE_A,
        externalId: 'camera-browser-fallback',
        type: 'ZONE' as 'ZONE' | 'GATE',
        status: CameraStatus.ACTIVE,
        code: 'CAM-BR',
        name: 'Browser Camera',
        configurationVersion: 1,
        createdAt: new Date('2026-11-20T00:00:00.000Z'),
      },
    ],
  ]);

  const state = {
    now: nowMs,
    sources: {
      'camera-1': 'http://127.0.0.1:8001',
      'camera-2': 'http://127.0.0.1:8002',
      'camera-3': 'http://127.0.0.1:8003',
    } as Record<string, string>,
    browserUplinkEnabled: false,
    browserFrameActive: false,
    browserLeaseWaiting: false,
    onBrowserRead: undefined as (() => void) | undefined,
    browserFrameSeq: 1,
    roleAssignments: [
      { role: UserRole.SITE_MANAGER, siteId: SITE_A },
    ] as AuthenticatedUser['roleAssignments'],
    isActive: true,
    mustChangePassword: false,
    revoked: false,
    authCalls: 0,
    cameraReads: 0,
    fetchCalls: [] as { url: string; init: RequestInit | undefined }[],
    onAuthCheck: undefined as ((authCallNumber: number) => Promise<void> | void) | undefined,
    onCameraGet: undefined as ((cameraReadNumber: number) => Promise<void> | void) | undefined,
    handler: undefined as
      ((url: string, init: RequestInit | undefined) => Promise<Response> | Response) | undefined,
  };

  const config = {
    get(key: string) {
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return state.sources;
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return 'fake-service-token';
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.browserUplinkEnabled;
      return createTestConfig().get(key as never);
    },
  };

  const auth = {
    async authenticate() {
      state.authCalls += 1;
      const hook = state.onAuthCheck?.(state.authCalls);
      if (hook) await hook;
      if (state.revoked) throw new UnauthorizedException();
      return {
        sessionId: SESSION_1,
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
    async get(_siteId: string, cameraId: string) {
      state.cameraReads += 1;
      const hook = state.onCameraGet?.(state.cameraReads);
      if (hook) await hook;
      const record = cameraMap.get(cameraId.toLowerCase());
      if (!record) {
        throw new PublicHttpException(HttpStatus.NOT_FOUND, {
          code: 'NOT_FOUND',
          message: 'Configuration resource not found',
        });
      }
      return record;
    },
  } as unknown as CameraConfigurationService;

  const database = {
    async query(sql: string, params: unknown[] = []) {
      if (
        sql.includes('FROM camera_browser_uplink_frame') &&
        !sql.includes('JOIN camera_worker_generation')
      ) {
        if (state.browserLeaseWaiting && params.length === 2 && params[0] === CAM_BROWSER) {
          state.browserFrameActive = true;
          return [
            {
              state: 'ACTIVE',
              lease_id: BROWSER_LEASE,
              lease_expires_at: new Date(state.now + 10_000),
              sequence: 0,
            },
          ];
        }
        if (!state.browserFrameActive) return [];
        state.onBrowserRead?.();
        const [camId, sId] = [String(params[0] ?? ''), String(params[1] ?? '')];
        if (camId !== CAM_BROWSER || sId !== SITE_A) return [];
        const afterSeq = Number(params[4] ?? 0);
        if (state.browserFrameSeq <= afterSeq) return [];
        return [
          {
            lease_id: BROWSER_LEASE,
            sequence: state.browserFrameSeq,
            width: 120,
            height: 80,
            captured_at: new Date(state.now - 100),
            jpeg_bytes: VALID_BROWSER_JPEG,
            camera_external_id: 'camera-browser-fallback',
          },
        ];
      }
      return [];
    },
  } as unknown as DataSource;

  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    state.fetchCalls.push({ url, init });
    if (!state.handler) {
      return ndjsonResponse([`${JSON.stringify(mediaFrame())}\n`]);
    }
    return state.handler(url, init);
  };

  const browserUplink = new CameraBrowserUplinkService(
    config as never,
    auth,
    cameras,
    database,
    () => state.now,
  );
  const service = new CameraPreviewService(
    config as never,
    auth,
    cameras,
    fetcher,
    browserUplink,
    database,
  );
  const controller = new CameraPreviewController(service);

  async function startHttpServer() {
    const moduleRef = await Test.createTestingModule({
      controllers: [CameraPreviewController],
      providers: [{ provide: CameraPreviewService, useValue: service }],
    })
      .overrideGuard(UserAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.use(requestIdMiddleware);
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    return {
      baseUrl: await app.getUrl(),
      close: () => app.close(),
    };
  }

  return { state, cameraMap, service, controller, startHttpServer };
}

async function collectService(
  stream: AsyncGenerator<CameraMediaFrame | CameraOverlayMetadataFrame>,
): Promise<{ items: (CameraMediaFrame | CameraOverlayMetadataFrame)[]; error: unknown }> {
  const items: (CameraMediaFrame | CameraOverlayMetadataFrame)[] = [];
  try {
    for await (const item of stream) {
      items.push(item);
    }
    return { items, error: null };
  } catch (error) {
    return { items, error };
  }
}

function assertUnavailable(error: unknown): void {
  assert.ok(error instanceof PublicHttpException, `Expected PublicHttpException, got ${error}`);
  assert.equal(error.getStatus(), 503);
}

test('controller preserves legacy query validation, negotiates explicit metadataVersion=1 over one stream, and forwards mixed or raw-only packets', async () => {
  const h = createHarness();
  const app = await h.startHttpServer();
  try {
    // Reject unknown query parameters and invalid/duplicated metadataVersion before auth/fetch.
    for (const badQuery of [
      '?foo=bar',
      '?overlayVersion=1',
      '?metadataVersion=',
      '?metadataVersion=0',
      '?metadataVersion=3',
      '?metadataVersion=01',
      '?metadataVersion=1.0',
      '?metadataVersion=null',
      '?metadataVersion=1&metadataVersion=1',
      '?metadataVersion=1&foo=bar',
    ]) {
      const beforeFetches = h.state.fetchCalls.length;
      const beforeAuth = h.state.authCalls;
      const res = await fetch(
        `${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream${badQuery}`,
        { headers: { Authorization: 'Bearer token-1' } },
      );
      assert.equal(res.status, 400, `Expected 400 for query ${badQuery}, got ${res.status}`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'VALIDATION_FAILED');
      assert.equal(h.state.fetchCalls.length, beforeFetches);
      assert.equal(h.state.authCalls, beforeAuth);
    }

    // Legacy omitted query forwards no metadataVersion and keeps legacy 262_144 media-frame ceiling.
    const largeJpegPad = 'A'.repeat(40_000);
    h.state.handler = () =>
      ndjsonResponse([
        `${JSON.stringify(mediaFrame({ sequenceNumber: '10', imageDataUrl: `data:image/jpeg;base64,${largeJpegPad}` }))}\n`,
      ]);
    const legacyRes = await fetch(
      `${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream`,
      { headers: { Authorization: 'Bearer token-1' } },
    );
    assert.equal(legacyRes.status, 200);
    assert.equal(legacyRes.headers.get('content-type')?.split(';', 1)[0], 'application/x-ndjson');
    assert.equal(legacyRes.headers.get('cache-control'), 'no-store');
    assert.equal(legacyRes.headers.get('x-accel-buffering'), 'no');
    const legacyLines = (await legacyRes.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(legacyLines.length, 1);
    assert.equal(legacyLines[0]?.type, 'media-frame');
    assert.equal(
      h.state.fetchCalls[0]?.url,
      'http://127.0.0.1:8001/v1/realtime/video-stream?cameraExternalId=camera-1',
    );

    // Explicit opt-in metadataVersion=1 opens a SINGLE upstream stream and forwards media + metadata cleanly.
    const f10 = mediaFrame({ sequenceNumber: '10' });
    const m10 = overlayFrame({ sequenceNumber: '10' });
    const f11 = mediaFrame({ sequenceNumber: '11' });
    const m11 = overlayFrame({ sequenceNumber: '11' });
    const wire = [f10, m10, f11, m11].map((p) => `${JSON.stringify(p)}\n`).join('');
    const splitAt = Math.floor(wire.length / 2);
    h.state.fetchCalls.length = 0;
    h.state.handler = () => ndjsonResponse([wire.slice(0, splitAt), wire.slice(splitAt)]);

    const optInRes = await fetch(
      `${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream?metadataVersion=1`,
      { headers: { Authorization: 'Bearer token-1' } },
    );
    assert.equal(optInRes.status, 200);
    assert.equal(h.state.fetchCalls.length, 1);
    assert.equal(
      h.state.fetchCalls[0]?.url,
      'http://127.0.0.1:8001/v1/realtime/video-stream?cameraExternalId=camera-1&metadataVersion=1',
    );
    assert.equal(h.state.fetchCalls[0]?.init?.redirect, 'error');
    assert.equal(h.state.fetchCalls[0]?.init?.cache, 'no-store');
    const packets = (await optInRes.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    // A newer live packet may replace a pending predecessor while HTTP/auth waits.
    assert.ok(packets.length >= 2 && packets.length <= 4);
    let precedingIndex = -1;
    for (const packet of packets) {
      const index = [f10, m10, f11, m11].findIndex(
        (expected) => JSON.stringify(expected) === JSON.stringify(packet),
      );
      assert.ok(index > precedingIndex);
      precedingIndex = index;
    }
    assert.deepEqual(packets.at(-1), m11);
    assert.ok(packets.some((packet) => JSON.stringify(packet) === JSON.stringify(f11)));

    // Raw-only operation under ?metadataVersion=1 (no overlay packets sent) works identically.
    h.state.fetchCalls.length = 0;
    h.state.handler = () =>
      ndjsonResponse([
        `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
        `${JSON.stringify(mediaFrame({ sequenceNumber: '2' }))}\n`,
      ]);
    const rawOnlyRes = await fetch(
      `${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream?metadataVersion=1`,
      { headers: { Authorization: 'Bearer token-1' } },
    );
    assert.equal(rawOnlyRes.status, 200);
    assert.equal(h.state.fetchCalls.length, 1);
    const rawOnlyLines = (await rawOnlyRes.text()).trim().split('\n');
    assert.equal(rawOnlyLines.length, 2);
  } finally {
    await app.close();
  }
});

test('upstream unsupported response fails closed on a single upstream request and frees viewer slot', async () => {
  const h = createHarness();
  const app = await h.startHttpServer();
  try {
    let bodyCancelled = 0;
    for (const status of [400, 501]) {
      h.state.fetchCalls.length = 0;
      h.state.handler = () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(
                encoder.encode('{"code":"INVALID_PREVIEW_QUERY","detail":"secret-origin"}'),
              );
            },
            cancel() {
              bodyCancelled += 1;
            },
          }),
          { status, headers: { 'Content-Type': 'application/json' } },
        );
      const res = await fetch(
        `${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream?metadataVersion=1`,
        { headers: { Authorization: 'Bearer token-1' } },
      );
      assert.equal(res.status, 503);
      assert.equal(
        h.state.fetchCalls.length,
        1,
        'must never retry or open a second upstream stream',
      );
      const errBody = await res.text();
      assert.ok(!errBody.includes('INVALID_PREVIEW_QUERY'));
      assert.ok(!errBody.includes('secret-origin'));
    }
    assert.equal(bodyCancelled, 2);

    // Slot was freed: two subsequent concurrent connections still succeed.
    h.state.handler = () =>
      ndjsonResponse([`${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`]);
    const r1 = await fetch(`${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream`, {
      headers: { Authorization: 'Bearer token-1' },
    });
    const r2 = await fetch(`${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_1}/video-stream`, {
      headers: { Authorization: 'Bearer token-1' },
    });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    await r1.text();
    await r2.text();
  } finally {
    await app.close();
  }
});

test('rejects unnegotiated metadata, replay/preview/image fields, and enforces 32 KiB metadata limit while preserving 262 KiB media-frame limit', async () => {
  const h = createHarness();

  // Unnegotiated overlay-metadata when metadataVersion is omitted (first line)
  let cancelled = false;
  h.state.handler = () =>
    ndjsonResponse([`${JSON.stringify(overlayFrame({ sequenceNumber: '1' }))}\n`], () => {
      cancelled = true;
    });
  const unnegFirst = await collectService(h.service.video('token', SITE_A, CAM_1));
  assert.equal(unnegFirst.items.length, 0);
  assertUnavailable(unnegFirst.error);
  assert.equal(cancelled, true);

  // Unnegotiated overlay-metadata injected after valid media-frame
  cancelled = false;
  h.state.handler = () =>
    ndjsonResponse(
      [
        `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
        `${JSON.stringify(overlayFrame({ sequenceNumber: '1' }))}\n`,
      ],
      () => {
        cancelled = true;
      },
    );
  const unnegMid = await collectService(h.service.video('token', SITE_A, CAM_1));
  assert.ok(unnegMid.items.length <= 1);
  assert.ok(unnegMid.items.every((packet) => packet.type === 'media-frame'));
  assertUnavailable(unnegMid.error);
  assert.equal(cancelled, true);

  // Negotiated metadataVersion=1 still rejects REPLAY, overlayVersion: 2, preview frame, imageDataUrl, and >32 KiB lines.
  const hugePadding = 'P'.repeat(120);
  const over32KOverlay = overlayFrame({
    sequenceNumber: '1',
    detections: Array.from({ length: 120 }, (_, i) => ({
      trackId: i + 1,
      confidence: 0.9,
      active: true,
      label: hugePadding,
      boundingBox: { x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.4, coordinateSpace: 'NORMALIZED_0_1' },
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
      alertState: 'CONFIRMED',
      confirmedMissingItems: ['HARD_HAT'],
    })),
  });
  assert.ok(
    Buffer.byteLength(JSON.stringify(over32KOverlay), 'utf8') > MAX_CAMERA_OVERLAY_METADATA_BYTES,
  );

  for (const badPacket of [
    { ...overlayFrame({ sequenceNumber: '1' }), sourceKind: 'REPLAY' },
    { ...overlayFrame({ sequenceNumber: '1' }), overlayVersion: 2 },
    { ...overlayFrame({ sequenceNumber: '1' }), imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==' },
    {
      type: 'frame',
      previewVersion: 1,
      cameraExternalId: 'camera-1',
      sessionId: SESSION_1,
      sequenceNumber: '1',
      capturedAt: new Date().toISOString(),
      width: 640,
      height: 360,
      imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      detections: [],
      zoneDetections: [],
      zonePolygons: [],
    },
    over32KOverlay,
  ]) {
    cancelled = false;
    h.state.handler = () =>
      ndjsonResponse(
        [
          `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
          `${JSON.stringify(badPacket)}\n`,
        ],
        () => {
          cancelled = true;
        },
      );
    const res = await collectService(
      h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
    );
    assert.ok(res.items.length <= 1);
    assert.ok(res.items.every((packet) => packet.type === 'media-frame'));
    assertUnavailable(res.error);
    assert.equal(cancelled, true);
  }

  // Meanwhile, a valid 45 KiB media-frame on an opted-in stream (< 262_144) succeeds alongside valid metadata.
  const largeMedia = mediaFrame({
    sequenceNumber: '1',
    imageDataUrl: `data:image/jpeg;base64,${'A'.repeat(45_000)}`,
  });
  assert.ok(
    Buffer.byteLength(JSON.stringify(largeMedia), 'utf8') > MAX_CAMERA_OVERLAY_METADATA_BYTES,
  );
  assert.ok(Buffer.byteLength(JSON.stringify(largeMedia), 'utf8') <= MAX_CAMERA_MEDIA_FRAME_BYTES);
  const validMeta = overlayFrame({ sequenceNumber: '1' });
  h.state.handler = () =>
    ndjsonResponse([`${JSON.stringify(largeMedia)}\n`, `${JSON.stringify(validMeta)}\n`]);
  const ok = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.equal(ok.error, null);
  assert.equal(ok.items.length, 2);
});

test('enforces same-camera/session metadata ordering, overlay <= mediaSequence, retiredSessions cap, and freshness', async () => {
  const h = createHarness();

  // Pipelined metadata behind latest raw sequence within same session succeeds & advances monotonically.
  const pipelinePackets = [
    mediaFrame({ sequenceNumber: '10' }),
    mediaFrame({ sequenceNumber: '11' }),
    overlayFrame({ sequenceNumber: '10' }),
    mediaFrame({ sequenceNumber: '12' }),
    overlayFrame({ sequenceNumber: '11' }),
  ];
  h.state.handler = () => ndjsonResponse(pipelinePackets.map((p) => `${JSON.stringify(p)}\n`));
  const pipelined = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.equal(pipelined.error, null);
  assert.ok(pipelined.items.length <= 5);
  assert.equal(pipelined.items.at(-1)?.type, 'overlay-metadata');
  assert.equal(pipelined.items.at(-1)?.sequenceNumber, '11');
  assert.ok(
    pipelined.items.some(
      (packet) => packet.type === 'media-frame' && packet.sequenceNumber === '12',
    ),
  );

  // Exact NEW SESSION anchor: S1 -> S2 resets media & metadata sequences cleanly (including UUID case invariance).
  const newSessionPackets = [
    mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }),
    overlayFrame({ sessionId: SESSION_1.toUpperCase(), sequenceNumber: '10' }),
    mediaFrame({ sessionId: SESSION_2, sequenceNumber: '1' }),
    overlayFrame({ sessionId: SESSION_2.toUpperCase(), sequenceNumber: '1' }),
  ];
  h.state.handler = () => ndjsonResponse(newSessionPackets.map((p) => `${JSON.stringify(p)}\n`));
  const rotated = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.equal(rotated.error, null);
  assert.ok(rotated.items.length <= 4);
  assert.equal(rotated.items.at(-1)?.type, 'overlay-metadata');
  assert.equal(rotated.items.at(-1)?.sessionId.toLowerCase(), SESSION_2);

  // Exact STALE SESSION anchor A: late S1 metadata after S2 started is rejected cleanly.
  let cancelled = false;
  h.state.handler = () =>
    ndjsonResponse(
      [
        `${JSON.stringify(mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }))}\n`,
        `${JSON.stringify(overlayFrame({ sessionId: SESSION_1, sequenceNumber: '10' }))}\n`,
        `${JSON.stringify(mediaFrame({ sessionId: SESSION_2, sequenceNumber: '1' }))}\n`,
        `${JSON.stringify(overlayFrame({ sessionId: SESSION_1, sequenceNumber: '11' }))}\n`,
      ],
      () => {
        cancelled = true;
      },
    );
  const staleSessionMeta = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.ok(staleSessionMeta.items.length <= 3);
  assertUnavailable(staleSessionMeta.error);
  assert.equal(cancelled, true);

  // Exact STALE SESSION anchor B: retired S1 media attempting to resume after S2 fails closed.
  h.state.handler = () =>
    ndjsonResponse([
      `${JSON.stringify(mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }))}\n`,
      `${JSON.stringify(mediaFrame({ sessionId: SESSION_2, sequenceNumber: '1' }))}\n`,
      `${JSON.stringify(mediaFrame({ sessionId: SESSION_1, sequenceNumber: '11' }))}\n`,
    ]);
  const staleSessionMedia = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.ok(staleSessionMedia.items.length <= 2);
  assertUnavailable(staleSessionMedia.error);

  // Exact STALE & FUTURE TIMESTAMP anchors: age >= 2000ms or age < -1000ms fail closed.
  for (const offsetMs of [-2500, 1500]) {
    cancelled = false;
    h.state.handler = () =>
      ndjsonResponse(
        [
          `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
          `${JSON.stringify(overlayFrame({ sequenceNumber: '1', capturedAt: new Date(Date.now() + offsetMs).toISOString() }))}\n`,
        ],
        () => {
          cancelled = true;
        },
      );
    const badTime = await collectService(
      h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
    );
    assert.ok(badTime.items.length <= 1);
    assert.ok(badTime.items.every((packet) => packet.type === 'media-frame'));
    assertUnavailable(badTime.error);
    assert.equal(cancelled, true);
  }

  // Ahead of raw (seq 11 overlay after seq 10 media) fails closed immediately without forwarding ahead packet.
  cancelled = false;
  h.state.handler = () =>
    ndjsonResponse(
      [
        `${JSON.stringify(mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }))}\n`,
        `${JSON.stringify(overlayFrame({ sessionId: SESSION_1, sequenceNumber: '11' }))}\n`,
      ],
      () => {
        cancelled = true;
      },
    );
  const aheadRes = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.ok(aheadRes.items.length <= 1);
  assert.ok(aheadRes.items.every((packet) => packet.type === 'media-frame'));
  assertUnavailable(aheadRes.error);
  assert.equal(cancelled, true);

  // Overlay before first media, wrong camera, foreign session, duplicate or regressing metadata seq fail closed.
  for (const sequence of [
    [overlayFrame({ sessionId: SESSION_1, sequenceNumber: '1' })],
    [
      mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }),
      overlayFrame({ cameraExternalId: 'camera-2', sessionId: SESSION_1, sequenceNumber: '10' }),
    ],
    [
      mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }),
      overlayFrame({ sessionId: SESSION_FOREIGN, sequenceNumber: '1' }),
    ],
    [
      mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }),
      overlayFrame({ sessionId: SESSION_1, sequenceNumber: '10' }),
      overlayFrame({ sessionId: SESSION_1, sequenceNumber: '10' }),
    ],
    [
      mediaFrame({ sessionId: SESSION_1, sequenceNumber: '10' }),
      mediaFrame({ sessionId: SESSION_1, sequenceNumber: '12' }),
      overlayFrame({ sessionId: SESSION_1, sequenceNumber: '12' }),
      overlayFrame({ sessionId: SESSION_1, sequenceNumber: '11' }),
    ],
  ]) {
    cancelled = false;
    h.state.handler = () =>
      ndjsonResponse(
        sequence.map((p) => `${JSON.stringify(p)}\n`),
        () => {
          cancelled = true;
        },
      );
    const invalidOrder = await collectService(
      h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
    );
    assertUnavailable(invalidOrder.error);
    assert.equal(cancelled, true);
  }

  // Bounded retiredSessions: >1024 session rotations fail closed without unbounded growth.
  const manySessions = Array.from({ length: 1026 }, (_, idx) =>
    mediaFrame({
      sessionId: `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
      sequenceNumber: '1',
    }),
  );
  cancelled = false;
  h.state.handler = () =>
    ndjsonResponse(
      manySessions.map((p) => `${JSON.stringify(p)}\n`),
      () => {
        cancelled = true;
      },
    );
  const capped = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.ok(capped.items.length <= 1025);
  assertUnavailable(capped.error);
  assert.equal(cancelled, true);
});

test('enforces 2/camera and 4/total viewer slots across opted-in and legacy streams without double counting', async () => {
  const h = createHarness();
  const releases: (() => void)[] = [];
  let openedCount = 0;

  h.state.handler = (url) => {
    const extId = new URL(url).searchParams.get('cameraExternalId')!;
    openedCount += 1;
    let pushed = false;
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            if (!pushed) {
              pushed = true;
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify(mediaFrame({ cameraExternalId: extId, sequenceNumber: '1' }))}\n`,
                ),
              );
              return;
            }
            await new Promise<void>((resolve) => {
              releases.push(resolve);
            });
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
      { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  };

  const c1a = new AbortController();
  const c1b = new AbortController();
  const c2a = new AbortController();
  const c2b = new AbortController();
  const s1a = h.service.video('token', SITE_A, CAM_1, c1a.signal, { overlayVersion: 1 });
  const s1b = h.service.video('token', SITE_A, CAM_1, c1b.signal, { overlayVersion: 1 });
  assert.equal((await s1a.next()).value?.type, 'media-frame');
  assert.equal((await s1b.next()).value?.type, 'media-frame');

  // 3rd viewer on CAM_1 hits 2/camera limit (zero extra upstream fetch)
  await assert.rejects(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }).next(),
    (error: unknown) =>
      error instanceof PublicHttpException &&
      error.getStatus() === 429 &&
      error.publicPayload.code === 'RATE_LIMIT_EXCEEDED',
  );
  assert.equal(openedCount, 2);

  // Open 2 more on CAM_2 (total = 4)
  const s2a = h.service.video('token', SITE_A, CAM_2, c2a.signal, { overlayVersion: 1 });
  const s2b = h.service.video('token', SITE_A, CAM_2, c2b.signal);
  assert.equal((await s2a.next()).value?.type, 'media-frame');
  assert.equal((await s2b.next()).value?.type, 'media-frame');
  assert.equal(openedCount, 4);

  // 5th total viewer on CAM_3 hits 4/total limit
  await assert.rejects(
    h.service.video('token', SITE_A, CAM_3, undefined, { overlayVersion: 1 }).next(),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 429,
  );
  assert.equal(openedCount, 4);

  // Release 1 slot on CAM_1 and verify CAM_3 recovers cleanly
  c1a.abort();
  for (const r of releases) r();
  await s1a.return(undefined);

  const s3 = h.service.video('token', SITE_A, CAM_3, undefined, { overlayVersion: 1 });
  assert.equal((await s3.next()).value?.cameraExternalId, 'camera-3');
  assert.equal(openedCount, 5);

  c1b.abort();
  c2a.abort();
  c2b.abort();
  for (const r of releases) r();
  await Promise.all([
    s1b.return(undefined),
    s2a.return(undefined),
    s2b.return(undefined),
    s3.return(undefined),
  ]);
});

test('rechecks scope, auth, revocation and source mapping before yielding any overlay-metadata packet', async () => {
  for (const scenario of ['revoked', 'downgraded', 'deactivated', 'retargeted'] as const) {
    const h = createHarness();
    let packetsSent = 0;
    let readerCancelled = false;
    h.state.handler = () =>
      ndjsonResponse(
        [
          `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
          `${JSON.stringify(overlayFrame({ sequenceNumber: '1' }))}\n`,
        ],
        () => {
          readerCancelled = true;
        },
      );

    // Trigger mutation after 1st packet yields, before 2nd (overlay-metadata) yields.
    const stream = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
    const first = await stream.next();
    assert.equal(first.done, false);
    assert.equal(first.value?.type, 'media-frame');
    packetsSent += 1;

    if (scenario === 'revoked') h.state.revoked = true;
    else if (scenario === 'downgraded')
      h.state.roleAssignments = [{ role: UserRole.WORKER, siteId: SITE_A }];
    else if (scenario === 'deactivated') h.cameraMap.get(CAM_1)!.status = CameraStatus.INACTIVE;
    else if (scenario === 'retargeted') h.state.sources['camera-1'] = 'http://127.0.0.1:9999';

    await assert.rejects(stream.next(), (error: unknown) => {
      if (scenario === 'revoked') return error instanceof UnauthorizedException;
      if (scenario === 'downgraded') {
        return error instanceof PublicHttpException && error.getStatus() === 403;
      }
      return error instanceof PublicHttpException && error.getStatus() === 503;
    });
    assert.equal(packetsSent, 1);
    assert.ok(readerCancelled || h.state.fetchCalls[0]?.init?.signal?.aborted);
  }
});

test('disconnect during the first browser upload releases the slot without reporting a source failure', async () => {
  const h = createHarness();
  h.state.browserUplinkEnabled = true;
  h.state.browserLeaseWaiting = true;
  const controller = new AbortController();
  h.state.onBrowserRead = () => controller.abort();
  const stream = h.service.video('token', SITE_A, CAM_BROWSER, controller.signal);
  assert.equal((await stream.next()).done, true);
  h.state.onBrowserRead = undefined;
  const viewers = [1, 2].map(() => h.service.video('token', SITE_A, CAM_BROWSER));
  try {
    for (const viewer of viewers) assert.equal((await viewer.next()).value?.type, 'media-frame');
  } finally {
    for (const viewer of viewers) await viewer.return(undefined);
  }
});

test('revoking viewer access before the first browser upload prevents delivery', async () => {
  const h = createHarness();
  h.state.browserUplinkEnabled = true;
  h.state.browserLeaseWaiting = true;
  h.state.onAuthCheck = () => {
    if (h.state.browserFrameActive) h.state.revoked = true;
  };
  const stream = h.service.video('token', SITE_A, CAM_BROWSER);
  await assert.rejects(stream.next(), UnauthorizedException);
  assert.equal(h.state.fetchCalls.length, 0);
});

test('active browser publisher may upload its first JPEG after the viewer connects', async () => {
  const h = createHarness();
  h.state.browserUplinkEnabled = true;
  h.state.browserLeaseWaiting = true;
  const stream = h.service.video('token', SITE_A, CAM_BROWSER);
  try {
    const first = await stream.next();
    assert.equal(first.value?.type, 'media-frame');
    assert.equal(first.value?.sessionId, BROWSER_LEASE);
    assert.equal(h.state.fetchCalls.length, 0);
  } finally {
    await stream.return(undefined);
  }
});

test('browser-uplink fallback streams raw media-frame only under metadataVersion=1 and rejects invalid options with 400', async () => {
  const h = createHarness();
  h.state.browserUplinkEnabled = true;
  h.state.browserFrameActive = true;

  // Service validates options strictly with 400 even before auth/uplink lookup.
  for (const badOptions of [
    { overlayVersion: 2 },
    { overlayVersion: 0 },
    { overlayVersion: 1, extra: true } as unknown as { overlayVersion?: number },
  ]) {
    const authBefore = h.state.authCalls;
    await assert.rejects(
      h.service.video('token', SITE_A, CAM_BROWSER, undefined, badOptions).next(),
      (error: unknown) =>
        error instanceof PublicHttpException &&
        error.getStatus() === 400 &&
        error.publicPayload.code === 'VALIDATION_FAILED',
    );
    assert.equal(h.state.authCalls, authBefore);
  }

  // Controller rejects invalid query on browser-uplink camera with 400 too.
  const app = await h.startHttpServer();
  try {
    const badRes = await fetch(
      `${app.baseUrl}/api/v1/sites/${SITE_A}/cameras/${CAM_BROWSER}/video-stream?metadataVersion=3`,
      { headers: { Authorization: 'Bearer token-1' } },
    );
    assert.equal(badRes.status, 400);

    // Valid metadataVersion=1 falls back to raw browser uplink frames (no fabricated overlays, zero fetches).
    const abort = new AbortController();
    const stream = h.service.video('token', SITE_A, CAM_BROWSER, abort.signal, {
      overlayVersion: 1,
    });
    const first = await stream.next();
    assert.equal(first.done, false);
    assert.equal(first.value?.type, 'media-frame');
    assert.equal(first.value?.sessionId, BROWSER_LEASE);
    assert.equal(first.value?.cameraExternalId, 'camera-browser-fallback');
    assert.equal(h.state.fetchCalls.length, 0);
    abort.abort();
    await stream.return(undefined);
  } finally {
    await app.close();
  }
});

test('enforces bounded upstream chunk/line buffers and bounded downstream HTTP backpressure', async () => {
  const h = createHarness();

  // Unterminated chunk exceeding pending buffer limit (262_144 bytes) fails closed
  let cancelled = false;
  h.state.handler = () =>
    ndjsonResponse([new Uint8Array(MAX_CAMERA_MEDIA_FRAME_BYTES + 1)], () => {
      cancelled = true;
    });
  const oversizePending = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.equal(oversizePending.items.length, 0);
  assertUnavailable(oversizePending.error);
  assert.equal(cancelled, true);

  // Oversized chunk exceeding 1_048_576 byte bound fails closed before buffering.
  cancelled = false;
  h.state.handler = () =>
    ndjsonResponse([new Uint8Array(1_048_577)], () => {
      cancelled = true;
    });
  const oversizeChunk = await collectService(
    h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 }),
  );
  assert.equal(oversizeChunk.items.length, 0);
  assertUnavailable(oversizeChunk.error);
  assert.equal(cancelled, true);

  // Cross-site & GATE pre-fetch denial on opted-in stream denies before opening upstream connection.
  h.state.fetchCalls.length = 0;
  await assert.rejects(
    h.service.video('token', SITE_B, CAM_1, undefined, { overlayVersion: 1 }).next(),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 403,
  );
  h.cameraMap.get(CAM_2)!.type = 'GATE';
  await assert.rejects(
    h.service.video('token', SITE_A, CAM_2, undefined, { overlayVersion: 1 }).next(),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
  );
  assert.equal(h.state.fetchCalls.length, 0);

  // Downstream HTTP backpressure: response.write() stalls on 2nd packet without 'drain' -> destroys stream & frees slot
  h.state.handler = () =>
    ndjsonResponse([
      `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
      `${JSON.stringify(overlayFrame({ sequenceNumber: '1' }))}\n`,
    ]);
  const reqEmitter = new EventEmitter() as EventEmitter & {
    headers: Record<string, string>;
    query: Record<string, unknown>;
  };
  reqEmitter.headers = { authorization: 'Bearer token-1' };
  reqEmitter.query = { metadataVersion: '1' };

  const resEmitter = new EventEmitter() as EventEmitter & {
    statusCode: number;
    destroyed: boolean;
    ended: boolean;
    headersSent: boolean;
    headersMap: Map<string, string>;
    writes: string[];
    setHeader(name: string, value: string): void;
    write(chunk: string): boolean;
    end(): void;
    destroy(): void;
  };
  resEmitter.statusCode = 200;
  resEmitter.destroyed = false;
  resEmitter.ended = false;
  resEmitter.headersSent = false;
  resEmitter.headersMap = new Map();
  resEmitter.writes = [];
  resEmitter.setHeader = (name, value) => {
    resEmitter.headersMap.set(name.toLowerCase(), value);
  };
  resEmitter.write = (chunk) => {
    resEmitter.headersSent = true;
    resEmitter.writes.push(chunk);
    // Apply backpressure on the 2nd packet without emitting 'drain'
    return resEmitter.writes.length === 1;
  };
  resEmitter.end = () => {
    resEmitter.ended = true;
  };
  resEmitter.destroy = () => {
    resEmitter.destroyed = true;
    resEmitter.emit('close');
  };

  await h.controller.video(
    reqEmitter as unknown as ExpressRequest,
    resEmitter as unknown as ExpressResponse,
    SITE_A,
    CAM_1,
  );
  assert.equal(resEmitter.writes.length, 2);
  assert.equal(resEmitter.destroyed, true);

  // Confirm slot was freed even after downstream backpressure abort
  h.state.handler = () =>
    ndjsonResponse([`${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`]);
  const s1 = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
  const s2 = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
  assert.equal((await s1.next()).value?.type, 'media-frame');
  assert.equal((await s2.next()).value?.type, 'media-frame');
  await Promise.all([s1.return(undefined), s2.return(undefined)]);
});

test('slow authorization keeps only the latest pending raw and overlay without buffering obsolete frames', async () => {
  const h = createHarness();
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  let releaseAuth!: () => void;
  let enteredAuth!: () => void;
  const heldAuth = new Promise<void>((resolve) => {
    releaseAuth = resolve;
  });
  const authEntered = new Promise<void>((resolve) => {
    enteredAuth = resolve;
  });
  h.state.onAuthCheck = async (call) => {
    if (call === 2) {
      enteredAuth();
      await heldAuth;
    }
  };
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          upstream = controller;
          controller.enqueue(encoder.encode(`${JSON.stringify(mediaFrame())}\n`));
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  const stream = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
  const first = stream.next();
  try {
    await authEntered;
    for (let seq = 2; seq <= 30; seq++) {
      const sequenceNumber = String(seq);
      upstream.enqueue(
        encoder.encode(
          `${JSON.stringify(mediaFrame({ sequenceNumber }))}\n${JSON.stringify(overlayFrame({ sequenceNumber }))}\n`,
        ),
      );
    }
    // Allow the independent reader to drain while the current authorization is held.
    for (let turn = 0; turn < 5; turn++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    upstream.close();
    releaseAuth();
    assert.equal((await first).value?.type, 'media-frame');
    const latestRaw = await stream.next();
    assert.equal(latestRaw.value?.type, 'media-frame');
    assert.equal(latestRaw.value?.sequenceNumber, '30');
    const latestOverlay = await stream.next();
    assert.equal(latestOverlay.value?.type, 'overlay-metadata');
    assert.equal(latestOverlay.value?.sequenceNumber, '30');
    assert.equal((await stream.next()).done, true);
  } finally {
    releaseAuth();
    await stream.return(undefined);
  }
});

test('continuous raw arrivals cannot starve the matching analyzed overlay while authorization is slower than capture', async () => {
  const h = createHarness();
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  let sequence = 1;
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          upstream = controller;
          controller.enqueue(
            encoder.encode(`${JSON.stringify(mediaFrame())}\n${JSON.stringify(overlayFrame())}\n`),
          );
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  h.state.onAuthCheck = async (call) => {
    if (call < 2) return;
    const sequenceNumber = String(++sequence);
    upstream.enqueue(
      encoder.encode(
        `${JSON.stringify(mediaFrame({ sequenceNumber }))}\n${JSON.stringify(overlayFrame({ sequenceNumber }))}\n`,
      ),
    );
  };
  const stream = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
  let lastRaw = -1n;
  let overlays = 0;
  try {
    for (let count = 0; count < 8; count++) {
      const next = await stream.next();
      assert.equal(next.done, false);
      const packet = next.value!;
      if (packet.type === 'media-frame') lastRaw = BigInt(packet.sequenceNumber);
      else {
        assert.ok(BigInt(packet.sequenceNumber) <= lastRaw);
        overlays++;
      }
    }
    assert.ok(
      overlays >= 2,
      'analyzed overlays must continue even while fresh raw frames keep arriving',
    );
  } finally {
    await stream.return(undefined);
  }
});

test('fresh raw survives an expired matching-overlay snapshot after consumer pause or session rotation', async () => {
  for (const scenario of ['same-session', 'rotated', 'raw-only'] as const) {
    const h = createHarness();
    const originalNow = Date.now;
    let now = originalNow();
    let sequence = 1;
    let upstream!: ReadableStreamDefaultController<Uint8Array>;
    const enqueue = (seq: number, sessionId = SESSION_1) => {
      const context = {
        sequenceNumber: String(seq),
        sessionId,
        capturedAt: new Date(now).toISOString(),
      };
      upstream.enqueue(
        encoder.encode(
          `${JSON.stringify(mediaFrame(context))}\n${JSON.stringify(overlayFrame(context))}\n`,
        ),
      );
    };
    h.state.handler = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            upstream = controller;
            enqueue(1);
          },
        }),
        { headers: { 'Content-Type': 'application/x-ndjson' } },
      );
    h.state.onAuthCheck = async (call) => {
      if (call >= 2) enqueue(++sequence);
    };
    const stream = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
    Date.now = () => now;
    try {
      assert.equal((await stream.next()).value?.type, 'media-frame');
      assert.equal((await stream.next()).value?.type, 'media-frame');
      h.state.onAuthCheck = undefined;
      now += 2500;
      const sessionId = scenario === 'rotated' ? SESSION_2 : SESSION_1;
      if (scenario === 'raw-only')
        upstream.enqueue(
          encoder.encode(
            JSON.stringify(
              mediaFrame({
                sequenceNumber: '999',
                sessionId,
                capturedAt: new Date(now).toISOString(),
              }),
            ) + '\n',
          ),
        );
      else enqueue(999, sessionId);
      for (let turn = 0; turn < 5; turn++)
        await new Promise<void>((resolve) => setImmediate(resolve));
      const next = await stream.next();
      assert.equal(next.value?.type, 'media-frame');
      assert.equal(next.value?.sequenceNumber, '999');
      assert.equal(next.value?.sessionId, sessionId);
    } finally {
      Date.now = originalNow;
      await stream.return(undefined);
    }
  }
});

test('coalescing cannot hide an invalid packet overwritten during authorization', async () => {
  const h = createHarness();
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let cancelled = false;
  h.state.onAuthCheck = async (call) => {
    if (call === 2) {
      entered();
      await held;
    }
  };
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          upstream = controller;
          controller.enqueue(encoder.encode(`${JSON.stringify(mediaFrame())}\n`));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  const stream = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
  const first = stream.next();
  try {
    await started;
    upstream.enqueue(
      encoder.encode(
        `${JSON.stringify(mediaFrame({ cameraExternalId: 'camera-2', sequenceNumber: '2' }))}\n${JSON.stringify(mediaFrame({ sequenceNumber: '3' }))}\n`,
      ),
    );
    for (let turn = 0; turn < 5; turn++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    release();
    await assert.rejects(first, (error: unknown) => {
      assertUnavailable(error);
      return true;
    });
    assert.equal(cancelled, true);
  } finally {
    release();
    await stream.return(undefined);
  }
});

test('static source metadataVersion=1 per-packet recheck overlaps auth and camera reads and fails closed on revocation during camera lookup', async () => {
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  // Part 1: Parallelization cuts per-packet latency and overlaps authorize + camera lookup without caching
  {
    const h = createHarness();
    let inFlight = 0;
    let maxConcurrent = 0;
    let measureLoop = false;
    let loopStartedAt = 0;
    let authCallsAtFetch = 0;
    let cameraReadsAtFetch = 0;

    const trackIo = async () => {
      if (!measureLoop) return;
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      try {
        await delay(80);
      } finally {
        inFlight -= 1;
      }
    };

    h.state.onAuthCheck = trackIo;
    h.state.onCameraGet = trackIo;
    h.state.handler = () => {
      measureLoop = true;
      authCallsAtFetch = h.state.authCalls;
      cameraReadsAtFetch = h.state.cameraReads;
      loopStartedAt = Date.now();
      return ndjsonResponse([
        `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
        `${JSON.stringify(overlayFrame({ sequenceNumber: '1' }))}\n`,
      ]);
    };

    const stream = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
    try {
      const p1 = await stream.next();
      const p2 = await stream.next();
      const elapsedMs = Date.now() - loopStartedAt;

      assert.equal(p1.done, false);
      assert.equal(p1.value?.type, 'media-frame');
      assert.equal(p2.done, false);
      assert.equal(p2.value?.type, 'overlay-metadata');
      assert.equal(maxConcurrent >= 2, true);
      assert.ok(
        elapsedMs < 400,
        `expected overlapped auth+camera recheck (<400ms for 2 packets), got ${elapsedMs}ms`,
      );
      assert.equal(h.state.authCalls - authCallsAtFetch, 4);
      assert.equal(h.state.cameraReads - cameraReadsAtFetch, 2);
    } finally {
      await stream.return(undefined);
    }
  }

  // Part 2: Revocation triggered during cameras.get() fails closed before yielding overlay-metadata and cancels upstream reader
  {
    const h = createHarness();
    let canceled = false;
    h.state.handler = () =>
      ndjsonResponse(
        [
          `${JSON.stringify(mediaFrame({ sequenceNumber: '1' }))}\n`,
          `${JSON.stringify(overlayFrame({ sequenceNumber: '1' }))}\n`,
          `${JSON.stringify(mediaFrame({ sequenceNumber: '2' }))}\n`,
        ],
        () => {
          canceled = true;
        },
      );

    const stream = h.service.video('token', SITE_A, CAM_1, undefined, { overlayVersion: 1 });
    try {
      const first = await stream.next();
      assert.equal(first.done, false);
      assert.equal(first.value?.type, 'media-frame');

      h.state.onCameraGet = async () => {
        await delay(15);
        h.state.revoked = true;
      };

      await assert.rejects(stream.next(), UnauthorizedException);
      assert.ok(canceled || h.state.fetchCalls[0]?.init?.signal?.aborted);
    } finally {
      await stream.return(undefined);
    }
  }
});

test('raw fallback inherits the original viewer deadline after v2 negotiation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const h = createHarness();
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  h.state.handler = (url) => {
    if (new URL(url).searchParams.get('metadataVersion') === '2') {
      t.mock.timers.setTime(Date.now() + 1000);
      return Response.json({ detail: { code: 'INVALID_PREVIEW_QUERY' } }, { status: 400 });
    }
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          feed = controller;
          controller.enqueue(encoder.encode(JSON.stringify(mediaFrame()) + '\n'));
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  };
  const stream = h.service.videoV2Emissions('token', SITE_A, CAM_1, undefined, {
    allowRawOnUnsupportedQuery: true,
  });
  assert.equal((await stream.next()).done, false);
  t.mock.timers.setTime(Date.now() + 598_500);
  feed.enqueue(encoder.encode(JSON.stringify(mediaFrame({ sequenceNumber: '2' })) + '\n'));
  assert.equal((await stream.next()).done, false);
  let finished = false;
  const last = stream.next().then((packet) => {
    finished = !!packet.done;
  });
  t.mock.timers.tick(500);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(finished, true);
  await last;
});

test('ten-minute viewer deadline ends cleanly even during an upstream read', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const h = createHarness();
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          feed = controller;
          controller.enqueue(encoder.encode(JSON.stringify(mediaFrame()) + '\n'));
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  const stream = h.service.video('token', SITE_A, CAM_1);
  assert.equal((await stream.next()).done, false);
  t.mock.timers.setTime(Date.now() + 599_500);
  feed.enqueue(encoder.encode(JSON.stringify(mediaFrame({ sequenceNumber: '2' })) + '\n'));
  assert.equal((await stream.next()).done, false);
  const last = stream.next();
  t.mock.timers.tick(500);
  assert.equal((await last).done, true);
});

test('closing a viewer while a read is pending does not report a camera fault', async (t) => {
  const warn = t.mock.method(Logger.prototype, 'warn', () => {});
  const h = createHarness();
  h.state.handler = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(JSON.stringify(mediaFrame()) + '\n'));
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  const stream = h.service.video('token', SITE_A, CAM_1);
  assert.equal((await stream.next()).done, false);
  await stream.return(undefined);
  assert.equal(warn.mock.callCount(), 0);
});
