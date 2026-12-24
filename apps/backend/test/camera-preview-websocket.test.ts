import 'reflect-metadata';
import sharp from 'sharp';
import type { LiveFaceMatcher } from '../src/modules/cameras/live-face-matcher.js';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createConnection, type AddressInfo, type Socket } from 'node:net';
import { test } from 'node:test';
import { HttpStatus, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  MAX_CAMERA_MEDIA_FRAME_BYTES,
  parseCameraOverlayV2Payload,
  parseOptInCameraMediaStreamPayload,
} from '@smartsite/contracts/camera-preview';
import {
  CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES,
  CAMERA_PREVIEW_WS_MAX_TOKEN_LENGTH,
  parseCameraPreviewWebSocketControl,
  type CameraPreviewWebSocketMetadataVersion,
} from '@smartsite/contracts/camera-preview-websocket';
import { getDataSourceToken } from '@nestjs/typeorm';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { WebSocket } from 'ws';
import { AppModule } from '../src/app.module.js';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { configureApplication } from '../src/configure-app.js';
import { createLoggerParams } from '../src/observability/logger.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import { AuthService, type AuthenticatedUser } from '../src/modules/auth/auth.service.js';
import { CameraBrowserContinuousIngestService } from '../src/modules/cameras/camera-browser-continuous-ingest.service.js';
import { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraPreviewService } from '../src/modules/cameras/camera-preview.service.js';
import { CameraPreviewWebSocketGateway } from '../src/modules/cameras/camera-preview-websocket.gateway.js';
import { createTestConfig } from './support/config.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '22222222-2222-4222-8222-222222222222';
const CAMERA_1 = '33333333-3333-4333-8333-333333333333';
const CAMERA_2 = '44444444-4444-4444-8444-444444444444';
const CAMERA_3 = '55555555-5555-4555-8555-555555555555';
const LEASE_ID = '66666666-6666-4666-8666-666666666666';
const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const USER_ID = '88888888-8888-4888-8888-888888888888';
const SERVICE_TOKEN = 'test-ai-service-token-preview-ws';

const VALID_TINY_JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/2Q==';
// Valid ~120 KiB JPEG-prefixed data URL for backpressure tests (fits within MAX_CAMERA_MEDIA_FRAME_BYTES).
const LARGE_VALID_JPEG_DATA_URL = `data:image/jpeg;base64,/9j/${'A'.repeat(120_000)}2Q==`;

function wsPath(siteId: string, cameraId: string): string {
  return `/api/v1/sites/${siteId}/cameras/${cameraId}/video-stream/ws`;
}

function createMessageQueue(ws: WebSocket) {
  const queued: Array<{ text: string; isBinary: boolean }> = [];
  const waiters: Array<{
    resolve: (entry: { text: string; isBinary: boolean }) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  let closed: { code: number; reason: string } | null = null;
  let closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

  ws.on('message', (data, isBinary) => {
    const text = Buffer.isBuffer(data)
      ? data.toString('utf8')
      : Array.isArray(data)
        ? Buffer.concat(data).toString('utf8')
        : Buffer.from(data).toString('utf8');
    const waiter = waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve({ text, isBinary });
    } else {
      queued.push({ text, isBinary });
    }
  });

  ws.on('close', (code, reasonBuf) => {
    closed = { code, reason: reasonBuf.toString('utf8') };
    const remaining = waiters.splice(0, waiters.length);
    for (const waiter of remaining) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`WS closed (${code}) before message`));
    }
    const cWaiters = closeWaiters;
    closeWaiters = [];
    for (const resolve of cWaiters) resolve(closed);
  });

  ws.on('error', () => {
    // Handled via close or explicit rejection helpers.
  });

  return {
    next(timeoutMs = 3000): Promise<{ text: string; isBinary: boolean }> {
      const existing = queued.shift();
      if (existing) return Promise.resolve(existing);
      if (closed) return Promise.reject(new Error(`WS already closed (${closed.code})`));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error('Timed out waiting for WebSocket message'));
        }, timeoutMs);
        waiters.push({ resolve, reject, timer });
      });
    },
    waitForClose(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
      if (closed) return Promise.resolve(closed);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Timed out waiting for WebSocket close'));
        }, timeoutMs);
        closeWaiters.push((info) => {
          clearTimeout(timer);
          resolve(info);
        });
      });
    },
  };
}

function connectWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const onOpen = () => {
      cleanup();
      resolve(ws);
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onUnexpected = (_req: unknown, res: { statusCode?: number }) => {
      cleanup();
      reject(new Error(`HTTP_${res.statusCode ?? 0}`));
    };
    const cleanup = () => {
      ws.off('open', onOpen);
      ws.off('error', onError);
      ws.off('unexpected-response', onUnexpected);
    };
    ws.once('open', onOpen);
    ws.once('error', onError);
    ws.once('unexpected-response', onUnexpected);
  });
}

function expectUpgradeHttpStatus(
  url: string,
  expectedStatus: number,
  headers?: Record<string, string>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      ws.terminate();
      if (err) reject(err);
      else resolve();
    };
    ws.once('open', () => finish(new Error(`Expected HTTP ${expectedStatus} rejection, got open`)));
    ws.once('unexpected-response', (_req, res) => {
      try {
        assert.equal(res.statusCode, expectedStatus);
        finish();
      } catch (err) {
        finish(err as Error);
      }
    });
    ws.once('error', (err) => {
      if (!settled) finish(err);
    });
  });
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function createPreviewWsRig(options?: {
  authTimeoutMs?: number;
  sendTimeoutMs?: number;
  corsOrigins?: string[];
  uplinkEnabled?: boolean;
  largeFrames?: boolean;
  frameIntervalMs?: number;
  face?: LiveFaceMatcher;
  jpeg?: string;
}) {
  let upstreamActiveConnections = 0;
  let upstreamTotalConnections = 0;
  let upstreamClosedConnections = 0;
  const upstreamSockets = new Set<Socket>();

  const upstreamState = {
    unavailable: false,
    rejectV2: '',
    rawRequests: 0,
    largeFrames: options?.largeFrames ?? false,
    frameIntervalMs: options?.frameIntervalMs ?? 30,
  };

  const upstreamServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/v1/realtime/video-stream') {
      res.writeHead(404);
      res.end();
      return;
    }
    if (upstreamState.unavailable) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'UNAVAILABLE' }));
      return;
    }
    const cameraExternalId = url.searchParams.get('cameraExternalId') ?? 'cam-1';
    const metadataVersion = url.searchParams.get('metadataVersion');
    if (metadataVersion === '2' && upstreamState.rejectV2) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: { code: upstreamState.rejectV2 } }));
      return;
    }
    if (metadataVersion === null) upstreamState.rawRequests++;
    upstreamActiveConnections += 1;
    upstreamTotalConnections += 1;
    if (req.socket) upstreamSockets.add(req.socket);

    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-store',
    });

    let seq = 1;
    let closed = false;
    const writeEmission = () => {
      if (closed || res.destroyed) return;
      const nowIso = new Date().toISOString();
      const currentSeq = String(seq++);
      const imageDataUrl =
        options?.jpeg ??
        (upstreamState.largeFrames ? LARGE_VALID_JPEG_DATA_URL : VALID_TINY_JPEG_DATA_URL);
      const media = {
        type: 'media-frame',
        mediaVersion: 1,
        cameraExternalId,
        sessionId: SESSION_ID,
        sequenceNumber: currentSeq,
        capturedAt: nowIso,
        width: 640,
        height: 480,
        imageDataUrl,
      };
      res.write(`${JSON.stringify(media)}\n`);
      if (metadataVersion === '1') {
        res.write(
          `${JSON.stringify({
            type: 'overlay-metadata',
            overlayVersion: 1,
            sourceKind: 'LIVE',
            cameraExternalId,
            sessionId: SESSION_ID,
            sequenceNumber: currentSeq,
            capturedAt: nowIso,
            width: 640,
            height: 480,
            zonePolygons: [],
            detections: [],
            zoneDetections: [],
          })}\n`,
        );
      } else if (metadataVersion === '2') {
        res.write(
          `${JSON.stringify({
            type: 'overlay-metadata',
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
            sourceKind: 'LIVE',
            cameraExternalId,
            sessionId: SESSION_ID,
            sequenceNumber: currentSeq,
            capturedAt: nowIso,
            width: 640,
            height: 480,
            zonePolygons: [],
            detections: options?.jpeg
              ? [
                  {
                    trackId: 17,
                    active: false,
                    label: 'PERSON',
                    confidence: 0.95,
                    boundingBox: { x1: 0.1, y1: 0.1, x2: 0.8, y2: 0.9 },
                    ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
                    alertState: 'COMPLIANT',
                  },
                ]
              : [],
            zoneDetections: [],
          })}\n`,
        );
      }
    };

    const onClose = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      upstreamActiveConnections -= 1;
      upstreamClosedConnections += 1;
      if (!res.destroyed) res.destroy();
    };
    req.on('aborted', onClose);
    res.on('close', onClose);

    writeEmission();
    const timer = setInterval(writeEmission, upstreamState.frameIntervalMs);
  });

  await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
  const upstreamPort = (upstreamServer.address() as AddressInfo).port;
  const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`;

  const authState = {
    validToken: 'valid-preview-token',
    roleAssignments: [
      { role: UserRole.SITE_MANAGER, siteId: SITE_A },
    ] as AuthenticatedUser['roleAssignments'],
    isActive: true,
    mustChangePassword: false,
    revokeAfterCalls: null as number | null,
    authCalls: 0,
    authHook: null as ((token: string) => Promise<void> | void) | null,
    cameraStatusById: new Map<string, CameraStatus>([
      [CAMERA_1, CameraStatus.ACTIVE],
      [CAMERA_2, CameraStatus.ACTIVE],
      [CAMERA_3, CameraStatus.ACTIVE],
    ]),
    cameraSiteById: new Map<string, string>([
      [CAMERA_1, SITE_A],
      [CAMERA_2, SITE_A],
      [CAMERA_3, SITE_A],
    ]),
    cameraExternalById: new Map<string, string>([
      [CAMERA_1, 'cam-1'],
      [CAMERA_2, 'cam-2'],
      [CAMERA_3, 'cam-3'],
    ]),
  };

  const config = createTestConfig({
    CORS_ORIGINS: (options?.corsOrigins ?? ['https://smartsite.fun']).join(','),
    BROWSER_CAMERA_UPLINK_ENABLED: options?.uplinkEnabled === true ? 'true' : 'false',
    SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
    SMARTSITE_AI_PREVIEW_SOURCES: JSON.stringify({
      'cam-1': upstreamOrigin,
      'cam-2': upstreamOrigin,
      'cam-3': upstreamOrigin,
    }),
  });

  const auth = {
    async authenticate(token: string) {
      authState.authCalls += 1;
      if (authState.authHook) {
        await authState.authHook(token);
      }
      if (
        token !== authState.validToken ||
        (authState.revokeAfterCalls !== null && authState.authCalls > authState.revokeAfterCalls)
      ) {
        throw new UnauthorizedException('secret-sql-token-leak: invalid bearer');
      }
      return {
        sessionId: SESSION_ID,
        clientType: 'WEB' as const,
        user: {
          id: USER_ID,
          username: 'manager',
          displayName: 'Site Manager',
          isActive: authState.isActive,
          mustChangePassword: authState.mustChangePassword,
          roleAssignments: authState.roleAssignments,
        },
      };
    },
  } as unknown as AuthService;

  const cameras = {
    async get(siteId: string, cameraId: string) {
      const expectedSite = authState.cameraSiteById.get(cameraId);
      const externalId = authState.cameraExternalById.get(cameraId);
      if (!expectedSite || !externalId || expectedSite !== siteId) {
        throw new PublicHttpException(HttpStatus.NOT_FOUND, {
          code: 'NOT_FOUND',
          message: 'Camera not found in database table camera_config',
        });
      }
      return {
        id: cameraId,
        siteId: expectedSite,
        externalId,
        type: 'ZONE' as const,
        status: authState.cameraStatusById.get(cameraId) ?? CameraStatus.ACTIVE,
        code: externalId.toUpperCase(),
        name: externalId,
        configurationVersion: 1,
        createdAt: new Date('2026-12-07T00:00:00.000Z'),
      };
    },
  } as unknown as CameraConfigurationService;

  const database = {
    query: async () => [],
  } as unknown as DataSource;

  const previews = new CameraPreviewService(
    config,
    auth,
    cameras,
    globalThis.fetch,
    undefined,
    database,
    { warn: () => undefined },
  );
  const continuousIngest = new CameraBrowserContinuousIngestService(
    config,
    auth,
    cameras,
    database,
  );
  const gateway = new CameraPreviewWebSocketGateway(
    config,
    previews,
    options?.authTimeoutMs,
    options?.sendTimeoutMs,
    options?.face,
  );

  const server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  continuousIngest.attachToServer(server, (req, socket, head) =>
    gateway.handleUpgrade(req, socket, head),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const wsOrigin = `ws://127.0.0.1:${port}`;

  return {
    server,
    port,
    wsOrigin,
    config,
    previews,
    continuousIngest,
    gateway,
    authState,
    upstreamState,
    getUpstreamStats: () => ({
      active: upstreamActiveConnections,
      total: upstreamTotalConnections,
      closed: upstreamClosedConnections,
    }),
    async close() {
      await gateway.onModuleDestroy();
      continuousIngest.onModuleDestroy();
      previews.onModuleDestroy();
      for (const sock of upstreamSockets) sock.destroy();
      server.closeAllConnections();
      upstreamServer.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
    },
  };
}

async function openAuthenticatedViewer(
  wsOrigin: string,
  siteId: string,
  cameraId: string,
  token: string,
  metadataVersion: CameraPreviewWebSocketMetadataVersion,
  headers?: Record<string, string>,
  liveFace = false,
) {
  const ws = await connectWs(`${wsOrigin}${wsPath(siteId, cameraId)}`, headers);
  const queue = createMessageQueue(ws);
  ws.send(
    JSON.stringify({
      type: 'authenticate',
      accessToken: token,
      metadataVersion,
      ...(liveFace ? { liveFace: true } : {}),
    }),
  );
  const first = await queue.next();
  assert.equal(first.isBinary, false);
  const ready = parseCameraPreviewWebSocketControl(first.text);
  assert.deepEqual(ready, { type: 'ready', metadataVersion });
  return { ws, queue };
}

test('native WS cancellation frees viewer slot immediately across repeated v1/v2 navigation', async () => {
  const rig = await createPreviewWsRig();
  try {
    assert.equal(rig.server.listenerCount('upgrade'), 1);

    // 6 consecutive cycles alternating PPE (v1) and Zone (v2) exceeds the 2/camera limit by 3x.
    for (let i = 0; i < 6; i += 1) {
      const version: CameraPreviewWebSocketMetadataVersion = i % 2 === 0 ? 1 : 2;
      const { ws, queue } = await openAuthenticatedViewer(
        rig.wsOrigin,
        SITE_A,
        CAMERA_1,
        rig.authState.validToken,
        version,
        { Origin: 'https://smartsite.fun' },
      );

      const packetMsg = await queue.next();
      assert.equal(packetMsg.isBinary, false);
      const parsed =
        version === 2
          ? JSON.parse(packetMsg.text).type === 'media-frame'
            ? parseOptInCameraMediaStreamPayload(packetMsg.text)
            : parseCameraOverlayV2Payload(packetMsg.text)
          : parseOptInCameraMediaStreamPayload(packetMsg.text, { overlayVersion: 1 });
      assert.equal(parsed.cameraExternalId, 'cam-1');

      if (version === 2) {
        // Expect exact paired overlay packet on v2 as a separate text WS message.
        const secondMsg = await queue.next();
        assert.equal(secondMsg.isBinary, false);
        const overlay = parseCameraOverlayV2Payload(secondMsg.text);
        assert.equal(overlay.overlayVersion, 2);
        assert.equal(overlay.overlayStage, 'TRACKED_ANALYSIS');
      }

      ws.close(1000);
      await queue.waitForClose();
      await waitForCondition(
        () => rig.getUpstreamStats().active === 0,
        2000,
        `upstream cleanup after cycle ${i + 1}`,
      );
    }

    assert.equal(rig.getUpstreamStats().active, 0);
    assert.equal(rig.getUpstreamStats().total, 6);
    assert.equal(rig.getUpstreamStats().closed, 6);
  } finally {
    await rig.close();
  }
});

test('retains existing 2/camera and 4/instance viewer limits and returns exact safe 429 control', async () => {
  const rig = await createPreviewWsRig();
  try {
    const v1 = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      1,
    );
    const v2 = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      2,
    );

    // 3rd viewer on CAMERA_1 must hit existing 2/camera cap.
    const thirdWs = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
    const thirdQ = createMessageQueue(thirdWs);
    thirdWs.send(
      JSON.stringify({
        type: 'authenticate',
        accessToken: rig.authState.validToken,
        metadataVersion: 1,
      }),
    );
    const errMsg = await thirdQ.next();
    assert.deepEqual(JSON.parse(errMsg.text), {
      type: 'error',
      status: 429,
      code: 'RATE_LIMITED',
    });
    assert.deepEqual(parseCameraPreviewWebSocketControl(errMsg.text), {
      type: 'error',
      status: 429,
      code: 'RATE_LIMITED',
    });
    await thirdQ.waitForClose();

    // Closing v1 frees 1 slot immediately -> replacement succeeds.
    v1.ws.close(1000);
    await v1.queue.waitForClose();
    await waitForCondition(() => rig.getUpstreamStats().active === 1, 2000, 'slot release');

    const v1Replacement = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      1,
    );

    // Fill global 4/instance cap with 2 viewers on CAMERA_2.
    const c2v1 = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_2,
      rig.authState.validToken,
      1,
    );
    const c2v2 = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_2,
      rig.authState.validToken,
      2,
    );

    // 5th viewer on CAMERA_3 must hit global 4/instance cap.
    const fifthWs = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_3)}`);
    const fifthQ = createMessageQueue(fifthWs);
    fifthWs.send(
      JSON.stringify({
        type: 'authenticate',
        accessToken: rig.authState.validToken,
        metadataVersion: 1,
      }),
    );
    const globalErr = await fifthQ.next();
    assert.deepEqual(parseCameraPreviewWebSocketControl(globalErr.text), {
      type: 'error',
      status: 429,
      code: 'RATE_LIMITED',
    });
    await fifthQ.waitForClose();

    v2.ws.close(1000);
    v1Replacement.ws.close(1000);
    c2v1.ws.close(1000);
    c2v2.ws.close(1000);
    await Promise.all([
      v2.queue.waitForClose(),
      v1Replacement.queue.waitForClose(),
      c2v1.queue.waitForClose(),
      c2v2.queue.waitForClose(),
    ]);
    await waitForCondition(() => rig.getUpstreamStats().active === 0, 2000, 'all slots released');
  } finally {
    await rig.close();
  }
});

test('maps 401/403/404/503, auth timeout, and mid-stream revocation to exact safe error controls without secret reflection', async () => {
  const rig = await createPreviewWsRig({ authTimeoutMs: 80 });
  try {
    // 1. Invalid token -> 401 UNAUTHORIZED, no leaked message
    {
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send(
        JSON.stringify({ type: 'authenticate', accessToken: 'wrong-token', metadataVersion: 1 }),
      );
      const msg = await q.next();
      assert.ok(!msg.text.includes('secret-sql-token-leak'));
      assert.ok(!msg.text.includes('wrong-token'));
      assert.deepEqual(JSON.parse(msg.text), {
        type: 'error',
        status: 401,
        code: 'UNAUTHORIZED',
      });
      await q.waitForClose();
    }

    // 2. Cross-site role -> 403 FORBIDDEN
    {
      rig.authState.roleAssignments = [{ role: UserRole.SITE_MANAGER, siteId: SITE_B }];
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send(
        JSON.stringify({
          type: 'authenticate',
          accessToken: rig.authState.validToken,
          metadataVersion: 1,
        }),
      );
      const msg = await q.next();
      assert.deepEqual(JSON.parse(msg.text), {
        type: 'error',
        status: 403,
        code: 'FORBIDDEN',
      });
      await q.waitForClose();
      rig.authState.roleAssignments = [{ role: UserRole.SITE_MANAGER, siteId: SITE_A }];
    }

    // 3. Missing / cross-site camera -> 404 NOT_FOUND (never leaks table name)
    {
      const missingCam = '99999999-9999-4999-8999-999999999999';
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, missingCam)}`);
      const q = createMessageQueue(ws);
      ws.send(
        JSON.stringify({
          type: 'authenticate',
          accessToken: rig.authState.validToken,
          metadataVersion: 1,
        }),
      );
      const msg = await q.next();
      assert.ok(!msg.text.includes('camera_config'));
      assert.deepEqual(JSON.parse(msg.text), {
        type: 'error',
        status: 404,
        code: 'NOT_FOUND',
      });
      await q.waitForClose();
    }

    // 4. Upstream unavailable -> 503 UNAVAILABLE
    {
      rig.upstreamState.unavailable = true;
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send(
        JSON.stringify({
          type: 'authenticate',
          accessToken: rig.authState.validToken,
          metadataVersion: 1,
        }),
      );
      const msg = await q.next();
      assert.deepEqual(JSON.parse(msg.text), {
        type: 'error',
        status: 503,
        code: 'UNAVAILABLE',
      });
      await q.waitForClose();
      rig.upstreamState.unavailable = false;
    }

    // 5. Auth timeout -> 401 UNAUTHORIZED + close, zero slots consumed
    {
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      const msg = await q.next(1000);
      assert.deepEqual(JSON.parse(msg.text), {
        type: 'error',
        status: 401,
        code: 'UNAUTHORIZED',
      });
      await q.waitForClose();
      assert.equal(rig.getUpstreamStats().active, 0);
    }

    // 6. Mid-stream revocation -> ready + first frame, then 401 UNAUTHORIZED + close + slot freed
    {
      // Allow initial authorize (1) + first emission pre/post authorize (2, 3), revoke on 4th call.
      rig.authState.authCalls = 0;
      rig.authState.revokeAfterCalls = 3;
      const { queue } = await openAuthenticatedViewer(
        rig.wsOrigin,
        SITE_A,
        CAMERA_1,
        rig.authState.validToken,
        1,
      );
      let sawUnauthorized = false;
      for (let i = 0; i < 10; i += 1) {
        const msg = await queue.next();
        const obj = JSON.parse(msg.text) as { type?: string; status?: number; code?: string };
        if (obj.type === 'error') {
          assert.deepEqual(obj, { type: 'error', status: 401, code: 'UNAUTHORIZED' });
          sawUnauthorized = true;
          break;
        }
      }
      assert.equal(sawUnauthorized, true);
      await queue.waitForClose();
      await waitForCondition(() => rig.getUpstreamStats().active === 0, 2000, 'revoked cleanup');
      rig.authState.revokeAfterCalls = null;
    }
  } finally {
    await rig.close();
  }
});

function expectRawUpgradeHttpStatus(
  port: number,
  method: string,
  rawTarget: string,
  expectedStatus: number,
  origin = 'https://smartsite.fun',
): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = createConnection({ host: '127.0.0.1', port });
    let responseHead = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`Timed out waiting for raw HTTP ${expectedStatus} response`));
    }, 2000);
    sock.on('connect', () => {
      sock.write(
        `${method} ${rawTarget} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Origin: ${origin}\r\n` +
          `Upgrade: websocket\r\n` +
          `Connection: Upgrade\r\n` +
          `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
          `Sec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    sock.on('data', (chunk) => {
      responseHead += chunk.toString('latin1');
      if (responseHead.includes('\r\n')) {
        clearTimeout(timer);
        sock.destroy();
        try {
          const statusLine = responseHead.split('\r\n', 1)[0] ?? '';
          assert.ok(
            statusLine.startsWith(`HTTP/1.1 ${expectedStatus} `),
            `Expected HTTP ${expectedStatus}, got '${statusLine}'`,
          );
          resolve();
        } catch (err) {
          reject(err);
        }
      }
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('enforces upgrade Origin, query rejection, UUID validation, non-GET 405, and unknown route 404', async () => {
  const rig = await createPreviewWsRig({ corsOrigins: ['https://smartsite.fun'] });
  try {
    await expectUpgradeHttpStatus(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`, 403, {
      Origin: 'https://evil.example',
    });
    await expectUpgradeHttpStatus(
      `${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}?metadataVersion=1`,
      400,
      {
        Origin: 'https://smartsite.fun',
      },
    );
    await expectRawUpgradeHttpStatus(rig.port, 'GET', `${wsPath(SITE_A, CAMERA_1)}?`, 400);
    await expectRawUpgradeHttpStatus(rig.port, 'POST', wsPath(SITE_A, CAMERA_1), 405);
    await expectUpgradeHttpStatus(`${rig.wsOrigin}${wsPath('not-a-uuid', CAMERA_1)}`, 400, {
      Origin: 'https://smartsite.fun',
    });
    await expectUpgradeHttpStatus(`${rig.wsOrigin}${wsPath(SITE_A, 'bad-camera')}`, 400, {
      Origin: 'https://smartsite.fun',
    });
    await expectUpgradeHttpStatus(`${rig.wsOrigin}/api/v1/unknown/ws`, 404, {
      Origin: 'https://smartsite.fun',
    });
  } finally {
    await rig.close();
  }
});

test('bounds outstanding unauthenticated AUTHENTICATING handshakes at MAX_PENDING_AUTH_HANDSHAKES (16)', async () => {
  const rig = await createPreviewWsRig();
  const heldResolvers: Array<() => void> = [];
  rig.authState.authHook = () =>
    new Promise<void>((resolve) => {
      heldResolvers.push(resolve);
    });

  const sockets: WebSocket[] = [];
  const queues: Array<ReturnType<typeof createMessageQueue>> = [];
  try {
    // Open 16 sockets and send parse-valid junk tokens so all 16 enter AUTHENTICATING with pending auth promises.
    for (let i = 0; i < 16; i += 1) {
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send(
        JSON.stringify({
          type: 'authenticate',
          accessToken: `junk-token-${i}`,
          metadataVersion: 1,
        }),
      );
      sockets.push(ws);
      queues.push(q);
    }
    await waitForCondition(() => rig.authState.authCalls === 16, 2000, '16 pending auth calls');

    // 17th upgrade must be rejected with 503 BEFORE launching any 17th authorization call.
    await expectUpgradeHttpStatus(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`, 503);
    assert.equal(rig.authState.authCalls, 16);

    // Even if one client disconnects while auth is still held in-flight, the pending slot stays accounted until cleanup completes.
    sockets[0]!.close(1000);
    await queues[0]!.waitForClose();
    await expectUpgradeHttpStatus(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`, 503);

    // Release all held auth promises -> all 16 rejected/cleaned up, freeing pending slots for a valid viewer.
    rig.authState.authHook = null;
    for (const release of heldResolvers.splice(0, heldResolvers.length)) {
      release();
    }
    await Promise.all(queues.map((q) => q.waitForClose()));

    const healthy = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      1,
    );
    const frame = await healthy.queue.next();
    assert.equal(
      parseOptInCameraMediaStreamPayload(frame.text, { overlayVersion: 1 }).type,
      'media-frame',
    );
    healthy.ws.close(1000);
    await healthy.queue.waitForClose();
  } finally {
    rig.authState.authHook = null;
    for (const release of heldResolvers) release();
    for (const ws of sockets) ws.terminate();
    await rig.close();
  }
});

test('rejects malformed frames with close 1008, oversize frames with 1009, and later client messages with 1008', async () => {
  const rig = await createPreviewWsRig();
  try {
    // Binary first message -> 1008
    {
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send(Buffer.from('{"type":"authenticate","accessToken":"t","metadataVersion":1}'));
      const closed = await q.waitForClose();
      assert.equal(closed.code, 1008);
    }

    // Malformed / duplicate keys / extra field / bad version / oversized token (within 8192) -> 1008
    for (const payload of [
      '{',
      '{"type":"authenticate","accessToken":"a","accessToken":"b","metadataVersion":1}',
      JSON.stringify({
        type: 'authenticate',
        accessToken: rig.authState.validToken,
        metadataVersion: 1,
        extra: true,
      }),
      JSON.stringify({
        type: 'authenticate',
        accessToken: rig.authState.validToken,
        metadataVersion: 3,
      }),
      JSON.stringify({
        type: 'authenticate',
        accessToken: 'a'.repeat(CAMERA_PREVIEW_WS_MAX_TOKEN_LENGTH + 1),
        metadataVersion: 1,
      }),
    ]) {
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send(payload);
      const closed = await q.waitForClose();
      assert.equal(closed.code, 1008, `expected 1008 for payload length ${payload.length}`);
    }

    // Oversize control message (> 8192 bytes) -> 1009
    {
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send('x'.repeat(CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES + 1));
      const closed = await q.waitForClose();
      assert.equal(closed.code, 1009);
    }

    // Later client message during AUTHENTICATING (while auth promise is held) -> close 1008 and release pending slot
    {
      let releaseAuth: (() => void) | null = null;
      rig.authState.authHook = () =>
        new Promise<void>((resolve) => {
          releaseAuth = resolve;
        });
      const ws = await connectWs(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`);
      const q = createMessageQueue(ws);
      ws.send(
        JSON.stringify({
          type: 'authenticate',
          accessToken: rig.authState.validToken,
          metadataVersion: 1,
        }),
      );
      await waitForCondition(() => releaseAuth !== null, 2000, 'entered AUTHENTICATING');
      ws.send(
        JSON.stringify({
          type: 'authenticate',
          accessToken: rig.authState.validToken,
          metadataVersion: 1,
        }),
      );
      const closed = await q.waitForClose();
      assert.equal(closed.code, 1008);
      rig.authState.authHook = null;
      releaseAuth!();
      await waitForCondition(
        () => rig.getUpstreamStats().active === 0,
        2000,
        'no leaked upstream after second message during AUTHENTICATING',
      );
    }

    // Later client message after ready -> close 1008 and free viewer slot
    {
      const { ws, queue } = await openAuthenticatedViewer(
        rig.wsOrigin,
        SITE_A,
        CAMERA_1,
        rig.authState.validToken,
        1,
      );
      ws.send(JSON.stringify({ type: 'ping' }));
      const closed = await queue.waitForClose();
      assert.equal(closed.code, 1008);
      await waitForCondition(
        () => rig.getUpstreamStats().active === 0,
        2000,
        'slot release after unexpected client message',
      );
    }
  } finally {
    await rig.close();
  }
});

test('bounds backpressured sends (buffered bytes & 250ms timeout) and releases viewer slot', async () => {
  assert.equal(MAX_CAMERA_MEDIA_FRAME_BYTES, 262_144);
  const rig = await createPreviewWsRig({ largeFrames: true, frameIntervalMs: 10 });
  try {
    const { ws, queue } = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      1,
    );
    // Pause client TCP socket so server writes back up into bufferedAmount / hit 250ms send timeout.
    const rawSocket = (ws as unknown as { _socket?: Socket })._socket;
    assert.ok(rawSocket, 'expected underlying TCP socket on ws client');
    rawSocket.pause();

    // Server must terminate the stalled viewer and release upstream + viewer slot without hanging.
    await waitForCondition(
      () => rig.getUpstreamStats().active === 0,
      4000,
      'backpressured viewer eviction and upstream cleanup',
    );
    rawSocket.resume();
    await queue.waitForClose(2000);

    // A healthy replacement viewer on the same camera must succeed immediately.
    rig.upstreamState.largeFrames = false;
    const healthy = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      1,
    );
    const frame = await healthy.queue.next();
    assert.equal(
      parseOptInCameraMediaStreamPayload(frame.text, { overlayVersion: 1 }).type,
      'media-frame',
    );
    healthy.ws.close(1000);
    await healthy.queue.waitForClose();
  } finally {
    await rig.close();
  }
});

test('onModuleDestroy aborts active streams, awaits cleanup, closes sockets, and rejects new upgrades with 503', async () => {
  const rig = await createPreviewWsRig();
  try {
    const v1 = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      1,
    );
    const v2 = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      2,
    );
    assert.equal(rig.getUpstreamStats().active, 2);

    await rig.gateway.onModuleDestroy();
    await Promise.all([v1.queue.waitForClose(), v2.queue.waitForClose()]);
    assert.equal(rig.getUpstreamStats().active, 0);

    await expectUpgradeHttpStatus(`${rig.wsOrigin}${wsPath(SITE_A, CAMERA_1)}`, 503);
  } finally {
    await rig.close();
  }
});

test('coexists with continuous browser uplink and HTTP bootstrap under a single upgrade listener', async () => {
  const rig = await createPreviewWsRig({ uplinkEnabled: false });
  try {
    assert.equal(rig.server.listenerCount('upgrade'), 1);

    // Preview WS works even when browser uplink is disabled.
    const viewer = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      1,
    );
    viewer.ws.close(1000);
    await viewer.queue.waitForClose();

    // Unmatched browser-uplink path falls through to CameraBrowserContinuousIngestService (501 when disabled).
    await expectUpgradeHttpStatus(
      `${rig.wsOrigin}/api/v1/sites/${SITE_A}/cameras/${CAMERA_1}/browser-uplink/${LEASE_ID}/stream`,
      501,
    );
  } finally {
    await rig.close();
  }

  // Verify real NestJS AppModule + configureApplication(app) bootstrap wires ONE upgrade listener
  // across preview WS, browser continuous uplink, unknown upgrade 404, and existing HTTP /video-stream.
  const appConfig = createTestConfig({
    CORS_ORIGINS: 'https://smartsite.fun',
    BROWSER_CAMERA_UPLINK_ENABLED: 'false',
  });
  const stubDataSource = {
    isInitialized: true,
    query: async () => [{ '?column?': 1 }],
  } as unknown as DataSource;
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(ConfigService)
    .useValue(appConfig)
    .overrideProvider(PARAMS_PROVIDER_TOKEN)
    .useValue(createLoggerParams(appConfig, { write: () => undefined }))
    .overrideProvider(getDataSourceToken())
    .useValue(stubDataSource)
    .overrideProvider(DataSource)
    .useValue(stubDataSource)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    bodyParser: false,
  });
  try {
    await configureApplication(app);
    await app.listen(0, '127.0.0.1');
    const httpServer = app.getHttpServer() as ReturnType<typeof createServer>;
    assert.equal(httpServer.listenerCount('upgrade'), 1);
    const port = (httpServer.address() as AddressInfo).port;

    // Preview WS route is wired through AppModule + CamerasModule (rejects disallowed Origin with 403).
    await expectUpgradeHttpStatus(`ws://127.0.0.1:${port}${wsPath(SITE_A, CAMERA_1)}`, 403, {
      Origin: 'https://evil.example',
    });
    // Browser uplink WS route remains owned by continuous-ingest (501 when disabled).
    await expectUpgradeHttpStatus(
      `ws://127.0.0.1:${port}/api/v1/sites/${SITE_A}/cameras/${CAMERA_1}/browser-uplink/${LEASE_ID}/stream`,
      501,
    );
    // Unknown upgrade route still rejects cleanly with 404.
    await expectUpgradeHttpStatus(`ws://127.0.0.1:${port}/api/v1/does-not-exist`, 404);
    // Existing HTTP /video-stream route stays mounted (returns 401 without Bearer token).
    const httpRes = await fetch(
      `http://127.0.0.1:${port}/api/v1/sites/${SITE_A}/cameras/${CAMERA_1}/video-stream`,
    );
    assert.equal(httpRes.status, 401);
  } finally {
    await app.close();
  }
});

test('raw-only camera keeps WS video on explicit v2 rejection without fabricating overlays', async () => {
  const rig = await createPreviewWsRig();
  try {
    rig.upstreamState.rejectV2 = 'INVALID_PREVIEW_QUERY';
    const { ws, queue } = await openAuthenticatedViewer(
      rig.wsOrigin,
      SITE_A,
      CAMERA_1,
      rig.authState.validToken,
      2,
      { Origin: 'https://smartsite.fun' },
    );
    try {
      for (let i = 0; i < 3; i++) {
        const packet = parseOptInCameraMediaStreamPayload((await queue.next()).text);
        assert.equal(packet.type, 'media-frame');
      }
      assert.equal(rig.upstreamState.rawRequests, 1);
    } finally {
      ws.close(1000);
      await queue.waitForClose();
    }
  } finally {
    await rig.close();
  }
});

test('raw-only camera never retries unrelated bad requests', async () => {
  const rig = await createPreviewWsRig();
  try {
    rig.upstreamState.rejectV2 = 'INVALID_CAMERA';
    const ws = await connectWs(rig.wsOrigin + wsPath(SITE_A, CAMERA_1), {
      Origin: 'https://smartsite.fun',
    });
    const queue = createMessageQueue(ws);
    ws.send(
      JSON.stringify({
        type: 'authenticate',
        accessToken: rig.authState.validToken,
        metadataVersion: 2,
      }),
    );
    assert.deepEqual(parseCameraPreviewWebSocketControl((await queue.next()).text), {
      type: 'error',
      status: 503,
      code: 'UNAVAILABLE',
    });
    await queue.waitForClose();
    assert.equal(rig.upstreamState.rawRequests, 0);
  } finally {
    await rig.close();
  }
});

test(
  'only an opted-in v2 socket shows an isolated compliant person as a suggestion',
  { timeout: 15000 },
  async () => {
    const jpeg =
      'data:image/jpeg;base64,' +
      (
        await sharp({ create: { width: 640, height: 480, channels: 3, background: '#777' } })
          .jpeg()
          .toBuffer()
      ).toString('base64');
    let calls = 0;
    const rig = await createPreviewWsRig({
      jpeg,
      frameIntervalMs: 120,
      face: {
        async match({ siteId }: { siteId: string }) {
          assert.equal(siteId, SITE_A);
          calls++;
          return {
            workerId: 'hidden-worker',
            displayName: 'Sample',
            profileId: 'hidden-profile',
            revision: 'r',
          };
        },
        async recheck() {
          return true;
        },
      } as unknown as LiveFaceMatcher,
    });
    try {
      for (const optIn of [false, true]) {
        const { ws, queue } = await openAuthenticatedViewer(
          rig.wsOrigin,
          SITE_A,
          CAMERA_1,
          rig.authState.validToken,
          2,
          { Origin: 'https://smartsite.fun' },
          optIn,
        );
        try {
          let seen = false;
          for (let i = 0; i < (optIn ? 44 : 8); i++) {
            const { text } = await queue.next();
            assert.doesNotMatch(text, /hidden-worker|hidden-profile/);
            const packet = JSON.parse(text);
            if (packet.detections?.[0]?.liveFace) {
              assert.equal(packet.detections[0].alertState, 'COMPLIANT');
              assert.equal(packet.detections[0].liveFace.displayName, 'Sample');
              seen = true;
              break;
            }
          }
          assert.equal(seen, optIn);
          if (!optIn) assert.equal(calls, 0);
          else assert.ok(calls >= 2);
        } finally {
          ws.close(1000);
          await queue.waitForClose();
        }
      }
    } finally {
      await rig.close();
    }
  },
);
