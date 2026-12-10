import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import {
  BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
  BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
  BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
  decodeContinuousBrowserFrame,
  encodeContinuousBrowserFrame,
  parseBrowserContinuousServerMessage,
} from '@smartsite/contracts/browser-camera-uplink';
import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import sharp from 'sharp';
import type { DataSource } from 'typeorm';
import { WebSocket, WebSocketServer } from 'ws';
import type { BackendEnvironment } from '../src/config/environment.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import { AuthTokenService } from '../src/modules/auth/auth-token.service.js';
import type { AuthService, AuthenticatedUser } from '../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { assertCameraMonitoringSiteAccess } from '../src/modules/cameras/camera-monitoring-access.js';
import {
  CameraBrowserContinuousIngestService,
  type ContinuousIngestSleep,
} from '../src/modules/cameras/camera-browser-continuous-ingest.service.js';
import { assertSafetySiteAccess } from '../src/modules/safety/alerts/safety-alert-access.guard.js';
import { createTestConfig } from './support/config.js';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const LEASE_ID = '33333333-3333-4333-8333-333333333333';
const GENERATION_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';
const AUTH_SESSION_ID = '66666666-6666-4666-8666-666666666666';
const SERVICE_TOKEN = 's'.repeat(32);

async function makeRealJpeg(width: number, height: number): Promise<Uint8Array> {
  const buf = await sharp({
    create: { width, height, channels: 3, background: { r: 24, g: 120, b: 196 } },
  })
    .jpeg({ quality: 70 })
    .toBuffer();
  return new Uint8Array(buf);
}

function nextMessage(ws: WebSocket, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Timed out waiting for WS message')),
      timeoutMs,
    );
    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMsg);
      ws.off('close', onClose);
      ws.off('error', onErr);
    };
    const onMsg = (data: Buffer) => {
      cleanup();
      resolve(data.toString('utf8'));
    };
    const onClose = (code: number) => {
      cleanup();
      reject(new Error(`WS closed (${code}) before message`));
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    ws.once('message', onMsg);
    ws.once('close', onClose);
    ws.once('error', onErr);
  });
}

async function createTestRig(options?: {
  sleep?: ContinuousIngestSleep;
  aiRecommendedIntervalMs?: number;
  clock?: () => number;
}) {
  const aiReceivedHeaders: Record<string, string | string[] | undefined>[] = [];
  const aiReceivedSeqs: number[] = [];
  const activeAiSockets = new Set<WebSocket>();
  let aiDelayAckMs = 0;
  let aiResponseGenerationHeader: string | null = GENERATION_ID;
  let aiClosedSockets = 0;
  const aiRecommendedIntervalMs = options?.aiRecommendedIntervalMs ?? 67;

  const aiServer = createServer();
  const aiWss = new WebSocketServer({ noServer: true });
  aiWss.on('headers', (headers: string[]) => {
    if (aiResponseGenerationHeader !== null) {
      headers.push(`X-SmartSite-Worker-Generation: ${aiResponseGenerationHeader}`);
    }
  });
  aiServer.on('upgrade', (req, socket, head) => {
    if (req.url !== '/v1/realtime/browser-ingest') {
      socket.destroy();
      return;
    }
    aiReceivedHeaders.push(req.headers);
    aiWss.handleUpgrade(req, socket, head, (ws) => {
      activeAiSockets.add(ws);
      if (state.closeAiOnConnectOnce) {
        state.closeAiOnConnectOnce = false;
        setImmediate(() => ws.terminate());
      }
      ws.on('close', () => {
        activeAiSockets.delete(ws);
        aiClosedSockets += 1;
      });
      ws.on('message', (data: Buffer) => {
        const decoded = decodeContinuousBrowserFrame(new Uint8Array(data));
        aiReceivedSeqs.push(decoded.header.sequence);
        const sendAck = () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'ack',
                v: 1,
                sequence: decoded.header.sequence,
                receivedAt: new Date().toISOString(),
                recommendedIntervalMs: aiRecommendedIntervalMs,
              }),
            );
          }
        };
        if (aiDelayAckMs > 0) setTimeout(sendAck, aiDelayAckMs);
        else sendAck();
      });
    });
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  const aiPort = (aiServer.address() as AddressInfo).port;
  const aiOrigin = `http://127.0.0.1:${aiPort}`;

  const state = {
    uplinkEnabled: true,
    revoked: false,
    role: UserRole.SITE_MANAGER as UserRole,
    leaseActive: true,
    assignedActive: true,
    assignedStreamSessionId: LEASE_ID,
    nowMs: Date.now(),
    authCalls: 0,
    sqlQueries: [] as string[],
    jpegWriteQueries: 0,
    leaseRenewUpdates: 0,
    failLeaseQuery: false,
    failAuthTransient: false,
    acceptedToken: 'valid-user-token',
    alsoAcceptedToken: null as string | null,
    authUserId: USER_ID,
    authSessionId: AUTH_SESSION_ID,
    authSiteId: SITE_ID,
    advanceClockOnAuthMs: 0,
    closeAiOnConnectOnce: false,
    authDelayMs: 0,
    authHook: null as ((callIndex: number) => Promise<void> | void) | null,
    changedView: false,
    viewRetirementChecks: 0,
    currentView: true,
  };

  const config = {
    get(key: string) {
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.uplinkEnabled;
      if (key === 'CORS_ORIGINS') return ['https://app.smartsite.local'];
      if (key === 'NODE_ENV') return 'test';
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return SERVICE_TOKEN;
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return {};
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') {
        return JSON.stringify([
          { id: 'ai-host-1', label: 'AI Host 1', origin: aiOrigin, siteIds: [SITE_ID] },
        ]);
      }
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  const auth = {
    async authenticate(tok: string) {
      state.authCalls += 1;
      if (state.authHook) {
        await state.authHook(state.authCalls);
      } else if (state.authDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.authDelayMs));
      }
      if (state.advanceClockOnAuthMs > 0) {
        state.nowMs += state.advanceClockOnAuthMs;
      }
      if (state.failAuthTransient) {
        throw new Error('ECONNRESET database pool unavailable');
      }
      if (state.revoked || (tok !== state.acceptedToken && tok !== state.alsoAcceptedToken)) {
        throw new UnauthorizedException();
      }
      return {
        sessionId: state.authSessionId,
        clientType: 'WEB',
        user: {
          id: state.authUserId,
          username: 'manager',
          displayName: 'Manager',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: state.role, siteId: state.authSiteId }],
        },
      };
    },
  } as unknown as AuthService;

  const cameras = {
    async get(siteId: string, cameraId: string) {
      return {
        id: cameraId,
        siteId,
        externalId: 'CAM-BROWSER-01',
        type: 'ZONE',
        status: CameraStatus.ACTIVE,
        code: 'B1',
        name: 'Browser Cam 1',
        configurationVersion: 1,
        createdAt: new Date(),
      };
    },
  } as unknown as CameraConfigurationService;

  const database = {
    async query(sql: string, params?: unknown[]) {
      state.sqlQueries.push(sql);
      if (sql.includes('SELECT EXISTS(SELECT 1 FROM camera_view_revision')) {
        return [{ current: state.currentView }];
      }
      if (sql.includes('UPDATE camera_view_revision')) {
        state.viewRetirementChecks += 1;
        return state.changedView ? [{ revision: '1' }] : [];
      }
      const hasBinaryParam =
        Array.isArray(params) &&
        params.some((param) => Buffer.isBuffer(param) || param instanceof Uint8Array);
      const bindsJpegParam = /jpeg_bytes\s*=\s*\$/.test(sql);
      if (hasBinaryParam || bindsJpegParam) {
        state.jpegWriteQueries += 1;
      }
      if (sql.includes('UPDATE camera_browser_uplink_frame')) {
        if (state.failLeaseQuery) throw new Error('PG transient write error');
        state.leaseRenewUpdates += 1;
        return state.leaseActive ? [[{ lease_id: LEASE_ID }], 1] : [[], 0];
      }
      if (sql.includes('AS "leaseActive"') && sql.includes('AS "generations"')) {
        if (state.failLeaseQuery) throw new Error('PG transient read error');
        return [
          {
            externalId: 'CAM-BROWSER-01',
            status: CameraStatus.ACTIVE,
            type: 'ZONE',
            leaseActive: state.leaseActive,
            generations: state.assignedActive
              ? [
                  {
                    generationId: GENERATION_ID,
                    streamSessionId: state.assignedStreamSessionId,
                    hostId: 'ai-host-1',
                    active: true,
                  },
                ]
              : [],
          },
        ];
      }
      if (sql.includes('FROM camera c')) {
        return state.assignedActive
          ? [
              {
                generationId: GENERATION_ID,
                streamSessionId: state.assignedStreamSessionId,
                hostId: 'ai-host-1',
                active: true,
              },
            ]
          : [];
      }
      if (sql.includes('FROM camera_browser_uplink_frame')) {
        if (state.failLeaseQuery) throw new Error('PG transient read error');
        return state.leaseActive ? [{ ok: 1 }] : [];
      }
      return [];
    },
  } as unknown as DataSource;

  const service = new CameraBrowserContinuousIngestService(
    config,
    auth,
    cameras,
    database,
    options?.clock ?? (() => state.nowMs),
    undefined,
    options?.sleep,
  );
  const backendServer = createServer();
  service.attachToServer(backendServer);
  await new Promise<void>((resolve) => backendServer.listen(0, '127.0.0.1', resolve));
  const backendPort = (backendServer.address() as AddressInfo).port;
  const wsPath = `/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/browser-uplink/${LEASE_ID}/stream`;
  const backendWsUrl = `ws://127.0.0.1:${backendPort}${wsPath}`;

  return {
    state,
    service,
    backendPort,
    backendWsUrl,
    aiReceivedHeaders,
    aiReceivedSeqs,
    getAiClosedSockets: () => aiClosedSockets,
    closeActiveAiSockets: () => {
      for (const sock of [...activeAiSockets]) {
        sock.terminate();
      }
    },
    setAiDelayAckMs: (ms: number) => {
      aiDelayAckMs = ms;
    },
    setAiResponseGenerationHeader: (value: string | null) => {
      aiResponseGenerationHeader = value;
    },
    async close() {
      service.onModuleDestroy();
      aiWss.close();
      await Promise.all([
        new Promise<void>((resolve) => backendServer.close(() => resolve())),
        new Promise<void>((resolve) => aiServer.close(() => resolve())),
      ]);
    },
  };
}

test('retired browser view keeps reference authoring on HTTP instead of upgrading to a stale worker', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    rig.state.currentView = false;
    ws = new WebSocket(rig.backendWsUrl);
    await new Promise<void>((resolve) => ws!.once('open', resolve));
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: rig.state.acceptedToken }));
    const error = JSON.parse(await nextMessage(ws));
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'CONTINUOUS_INGEST_UNAVAILABLE');
    assert.deepEqual(rig.aiReceivedSeqs, []);
    assert.equal(rig.state.leaseRenewUpdates, 0);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

test('changed browser image dimensions retire the view before forwarding to AI', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    rig.state.changedView = true;
    ws = new WebSocket(rig.backendWsUrl);
    await new Promise<void>((resolve) => ws!.once('open', resolve));
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: rig.state.acceptedToken }));
    assert.equal(JSON.parse(await nextMessage(ws)).type, 'ready');
    ws.send(
      encodeContinuousBrowserFrame(
        {
          v: 1,
          leaseId: LEASE_ID,
          sequence: 1,
          capturedAt: new Date(rig.state.nowMs).toISOString(),
          width: 270,
          height: 480,
          contentType: 'image/jpeg',
        },
        await makeRealJpeg(270, 480),
      ),
    );
    const error = JSON.parse(await nextMessage(ws));
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'VIEW_DIMENSIONS_CHANGED');
    assert.equal(rig.state.viewRetirementChecks, 1);
    assert.deepEqual(rig.aiReceivedSeqs, []);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

test('reauthenticates the same browser capture without closing its AI upstream or changing sequence', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    ws = new WebSocket(rig.backendWsUrl, 'smartsite.browser-camera.reauth.v1');
    await new Promise<void>((resolve) => ws!.once('open', resolve));
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
    assert.equal(JSON.parse(await nextMessage(ws)).supportsReauth, true);
    const jpeg = await makeRealJpeg(320, 240);
    const sendFrame = async (sequence: number) => {
      rig.state.nowMs += 67;
      ws!.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const ack = JSON.parse(await nextMessage(ws!));
      assert.equal(ack.type, 'ack');
      assert.equal(ack.sequence, sequence);
    };
    await sendFrame(1);
    const mutationsBeforeRenewal = rig.state.leaseRenewUpdates;

    // Simulate the old credential becoming invalid: only the refreshed token
    // can authorize the next frame. Capture ownership and lease stay the same.
    rig.state.acceptedToken = 'refreshed-user-token';
    const requestId = '77777777-7777-4777-8777-777777777777';
    ws.send(JSON.stringify({ type: 'reauth', v: 1, requestId, token: rig.state.acceptedToken }));
    const renewed = JSON.parse(await nextMessage(ws));
    assert.deepEqual(renewed, { type: 'reauth_ack', v: 1, requestId });
    assert.equal(rig.state.leaseRenewUpdates, mutationsBeforeRenewal);
    await sendFrame(2);
    assert.equal(rig.aiReceivedHeaders.length, 1);
    assert.equal(rig.getAiClosedSockets(), 0);
    assert.deepEqual(rig.aiReceivedSeqs, [1, 2]);
    assert.equal(rig.state.jpegWriteQueries, 0);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

test('negotiates the supported renewal protocol from a multi-protocol offer', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    ws = new WebSocket(rig.backendWsUrl, ['unknown.v2', 'smartsite.browser-camera.reauth.v1']);
    await new Promise<void>((resolve, reject) => {
      ws!.once('open', resolve);
      ws!.once('error', reject);
    });
    assert.equal(ws.protocol, 'smartsite.browser-camera.reauth.v1');
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: rig.state.acceptedToken }));
    assert.equal(JSON.parse(await nextMessage(ws)).supportsReauth, true);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

test('rejects unknown-only renewal protocols before an authenticated upgrade', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    ws = new WebSocket(rig.backendWsUrl, 'unknown.v2');
    const failure = await new Promise<Error>((resolve, reject) => {
      ws!.once('error', resolve);
      ws!.once('open', () => reject(new Error('Unknown protocol unexpectedly accepted')));
    });
    assert.match(failure.message, /400/);
    assert.equal(rig.state.authCalls, 0);
    assert.equal(rig.aiReceivedHeaders.length, 0);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

test('a legacy socket cannot renew credentials without negotiating support', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    ws = new WebSocket(rig.backendWsUrl);
    await new Promise<void>((resolve) => ws!.once('open', resolve));
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: rig.state.acceptedToken }));
    assert.equal('supportsReauth' in JSON.parse(await nextMessage(ws)), false);
    const authCalls = rig.state.authCalls;
    ws.send(
      JSON.stringify({
        type: 'reauth',
        v: 1,
        requestId: '77777777-7777-4777-8777-777777777777',
        token: rig.state.acceptedToken,
      }),
    );
    assert.equal(JSON.parse(await nextMessage(ws)).code, 'INVALID_FRAME');
    assert.equal(rig.state.authCalls, authCalls);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

test('allows credential renewal after a backward clock correction without weakening its cooldown', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    ws = await readyCapture(rig);
    const renew = async (requestId: string) => {
      ws!.send(JSON.stringify({ type: 'reauth', v: 1, requestId, token: rig.state.acceptedToken }));
      return JSON.parse(await nextMessage(ws!));
    };
    assert.equal((await renew('77777777-7777-4777-8777-777777777777')).type, 'reauth_ack');
    rig.state.nowMs -= 5000;
    assert.equal((await renew('88888888-8888-4888-8888-888888888888')).type, 'reauth_ack');
    rig.state.nowMs += 500;
    assert.equal((await renew('99999999-9999-4999-8999-999999999999')).code, 'RATE_LIMITED');
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

type ContinuousTestRig = Awaited<ReturnType<typeof createTestRig>>;
async function readyCapture(rig: ContinuousTestRig): Promise<WebSocket> {
  const ws = new WebSocket(rig.backendWsUrl, 'smartsite.browser-camera.reauth.v1');
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ type: 'auth', v: 1, token: rig.state.acceptedToken }));
  assert.equal(JSON.parse(await nextMessage(ws)).supportsReauth, true);
  return ws;
}

const renewalDenials: Array<{
  name: string;
  code: string;
  change: (rig: ContinuousTestRig) => void;
}> = [
  {
    name: 'different user',
    code: 'REVOKED',
    change: (rig) => {
      rig.state.authUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    },
  },
  {
    name: 'different login session',
    code: 'REVOKED',
    change: (rig) => {
      rig.state.authSessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    },
  },
  {
    name: 'different Site',
    code: 'FORBIDDEN',
    change: (rig) => {
      rig.state.authSiteId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    },
  },
  {
    name: 'revoked manager role',
    code: 'FORBIDDEN',
    change: (rig) => {
      rig.state.role = UserRole.SECURITY_OFFICER;
    },
  },
  {
    name: 'revoked account',
    code: 'REVOKED',
    change: (rig) => {
      rig.state.revoked = true;
    },
  },
  {
    name: 'expired lease',
    code: 'LEASE_EXPIRED',
    change: (rig) => {
      rig.state.leaseActive = false;
    },
  },
  {
    name: 'retired AI generation',
    code: 'CONTINUOUS_INGEST_UNAVAILABLE',
    change: (rig) => {
      rig.state.assignedActive = false;
    },
  },
  {
    name: 'unavailable authority data',
    code: 'UNAVAILABLE',
    change: (rig) => {
      rig.state.failAuthTransient = true;
    },
  },
  {
    name: 'unavailable lease data',
    code: 'UNAVAILABLE',
    change: (rig) => {
      rig.state.failLeaseQuery = true;
    },
  },
];
for (const scenario of renewalDenials) {
  test(`fails credential renewal closed for ${scenario.name}`, async () => {
    const rig = await createTestRig();
    let ws: WebSocket | undefined;
    try {
      ws = await readyCapture(rig);
      const closed = new Promise<void>((resolve) => ws!.once('close', () => resolve()));
      scenario.change(rig);
      ws.send(
        JSON.stringify({
          type: 'reauth',
          v: 1,
          requestId: '77777777-7777-4777-8777-777777777777',
          token: rig.state.acceptedToken,
        }),
      );
      const response = JSON.parse(await nextMessage(ws));
      assert.equal(response.type, 'error');
      assert.equal(response.code, scenario.code);
      await closed;
      assert.deepEqual(rig.aiReceivedSeqs, []);
      assert.equal(rig.state.jpegWriteQueries, 0);
    } finally {
      ws?.terminate();
      await rig.close();
    }
  });
}

test('rechecks a lease revoked during credential renewal before acknowledging the token', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    ws = await readyCapture(rig);
    const startCalls = rig.state.authCalls;
    rig.state.authHook = (call) => {
      if (call === startCalls + 2) rig.state.leaseActive = false;
    };
    ws.send(
      JSON.stringify({
        type: 'reauth',
        v: 1,
        requestId: '77777777-7777-4777-8777-777777777777',
        token: rig.state.acceptedToken,
      }),
    );
    const response = JSON.parse(await nextMessage(ws));
    assert.equal(response.type, 'error');
    assert.equal(response.code, 'LEASE_EXPIRED');
    assert.equal(rig.aiReceivedHeaders.length, 1);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

test('preserves an in-flight binary frame ACK while renewing the same socket credential', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  try {
    ws = await readyCapture(rig);
    rig.state.alsoAcceptedToken = 'refreshed-user-token';
    rig.setAiDelayAckMs(80);
    const messages = new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const received: Array<Record<string, unknown>> = [];
      const timer = setTimeout(() => {
        ws!.off('message', listener);
        reject(new Error('ACKs were not both delivered'));
      }, 2500);
      const listener = (raw: Buffer) => {
        received.push(JSON.parse(raw.toString('utf8')));
        if (received.length === 2) {
          clearTimeout(timer);
          ws!.off('message', listener);
          resolve(received);
        }
      };
      ws!.on('message', listener);
    });
    const jpeg = await makeRealJpeg(320, 240);
    ws.send(
      encodeContinuousBrowserFrame(
        {
          v: 1,
          leaseId: LEASE_ID,
          sequence: 1,
          capturedAt: new Date(rig.state.nowMs).toISOString(),
          width: 320,
          height: 240,
          contentType: 'image/jpeg',
        },
        jpeg,
      ),
    );
    ws.send(
      JSON.stringify({
        type: 'reauth',
        v: 1,
        requestId: '77777777-7777-4777-8777-777777777777',
        token: rig.state.alsoAcceptedToken,
      }),
    );
    const received = await messages;
    assert.deepEqual(received.map((message) => message.type).sort(), ['ack', 'reauth_ack']);
    assert.equal(received.find((message) => message.type === 'ack')?.sequence, 1);
    assert.equal(rig.aiReceivedHeaders.length, 1);
    assert.equal(rig.getAiClosedSockets(), 0);
  } finally {
    ws?.terminate();
    await rig.close();
  }
});

for (const malformed of [
  { type: 'reauth', v: 1, requestId: 'invalid', token: 'valid-user-token' },
  {
    type: 'reauth',
    v: 1,
    requestId: '77777777-7777-4777-8777-777777777777',
    token: 'valid-user-token',
    siteId: SITE_ID,
  },
]) {
  test(`rejects malformed renewal before authority reads (${Object.keys(malformed).join(',')})`, async () => {
    const rig = await createTestRig();
    let ws: WebSocket | undefined;
    try {
      ws = await readyCapture(rig);
      const calls = rig.state.authCalls;
      ws.send(JSON.stringify(malformed));
      const response = JSON.parse(await nextMessage(ws));
      assert.equal(response.code, 'INVALID_FRAME');
      assert.equal(rig.state.authCalls, calls);
    } finally {
      ws?.terminate();
      await rig.close();
    }
  });
}

test('bounds concurrent credential renewal without a second authority request', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const blocked = new Promise<void>((resolve) => {
    entered = resolve;
  });
  try {
    ws = await readyCapture(rig);
    const calls = rig.state.authCalls;
    rig.state.authHook = async () => {
      entered();
      await gate;
    };
    ws.send(
      JSON.stringify({
        type: 'reauth',
        v: 1,
        requestId: '77777777-7777-4777-8777-777777777777',
        token: rig.state.acceptedToken,
      }),
    );
    await blocked;
    ws.send(
      JSON.stringify({
        type: 'reauth',
        v: 1,
        requestId: '88888888-8888-4888-8888-888888888888',
        token: rig.state.acceptedToken,
      }),
    );
    const response = JSON.parse(await nextMessage(ws));
    assert.equal(response.code, 'RATE_LIMITED');
    assert.equal(rig.state.authCalls, calls + 1);
    assert.deepEqual(rig.aiReceivedSeqs, []);
  } finally {
    release();
    ws?.terminate();
    await rig.close();
  }
});

test('times out stalled credential renewal and ignores its late authority completion', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    ws = await readyCapture(rig);
    rig.state.authHook = () => gate;
    const closed = new Promise<void>((resolve) => ws!.once('close', () => resolve()));
    ws.send(
      JSON.stringify({
        type: 'reauth',
        v: 1,
        requestId: '77777777-7777-4777-8777-777777777777',
        token: rig.state.acceptedToken,
      }),
    );
    const response = JSON.parse(await nextMessage(ws, 6000));
    assert.equal(response.type, 'error');
    assert.equal(response.code, 'UNAVAILABLE');
    await closed;
    release();
    rig.state.authHook = null;
    const replacement = await readyCapture(rig);
    assert.equal(rig.aiReceivedHeaders.length, 2);
    replacement.terminate();
  } finally {
    release();
    ws?.terminate();
    await rig.close();
  }
});

test('releases ownership when capture closes during credential renewal', async () => {
  const rig = await createTestRig();
  let ws: WebSocket | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const blocked = new Promise<void>((resolve) => {
    entered = resolve;
  });
  try {
    ws = await readyCapture(rig);
    rig.state.authHook = async () => {
      entered();
      await gate;
    };
    ws.send(
      JSON.stringify({
        type: 'reauth',
        v: 1,
        requestId: '77777777-7777-4777-8777-777777777777',
        token: rig.state.acceptedToken,
      }),
    );
    await blocked;
    const closed = new Promise<void>((resolve) => ws!.once('close', () => resolve()));
    ws.close();
    await closed;
    release();
    rig.state.authHook = null;
    const replacement = await readyCapture(rig);
    assert.equal(rig.aiReceivedHeaders.length, 2);
    replacement.terminate();
  } finally {
    release();
    ws?.terminate();
    await rig.close();
  }
});

test('relays 1-in-flight binary JPEG frames directly to assigned AI host with ZERO Postgres jpeg_bytes writes and periodic lease TTL heartbeat', async () => {
  const rig = await createTestRig();
  try {
    const jpeg = await makeRealJpeg(320, 240);
    const client = new WebSocket(rig.backendWsUrl, {
      headers: { Origin: 'https://app.smartsite.local' },
    });
    await new Promise<void>((resolve, reject) => {
      client.once('open', resolve);
      client.once('error', reject);
    });

    client.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
    const ready = parseBrowserContinuousServerMessage(await nextMessage(client));
    assert.equal(ready.type, 'ready');
    assert.equal(ready.leaseId, LEASE_ID);
    assert.equal(
      'supportsReauth' in ready,
      false,
      'Legacy clients must receive the original strict ready shape',
    );
    assert.equal(rig.aiReceivedHeaders.length, 1);
    assert.equal(rig.aiReceivedHeaders[0]?.authorization, `Bearer ${SERVICE_TOKEN}`);
    assert.equal(rig.aiReceivedHeaders[0]?.['x-smartsite-camera-id'], CAMERA_ID);
    assert.equal(rig.aiReceivedHeaders[0]?.['x-smartsite-worker-generation'], GENERATION_ID);
    assert.equal(rig.aiReceivedHeaders[0]?.['x-smartsite-browser-lease-id'], LEASE_ID);
    assert.equal(rig.aiReceivedHeaders[0]?.['x-smartsite-camera-external-id'], 'CAM-BROWSER-01');

    // Send 5 frames across 3.5s: 0 jpeg_bytes writes to Postgres, lease TTL renewed only once after 3s.
    const initialRenews = rig.state.leaseRenewUpdates;
    for (let seq = 1; seq <= 5; seq += 1) {
      if (seq === 5) rig.state.nowMs += 3100;
      else rig.state.nowMs += 67;
      const frame = encodeContinuousBrowserFrame(
        {
          v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
          leaseId: LEASE_ID,
          sequence: seq,
          capturedAt: new Date(rig.state.nowMs).toISOString(),
          width: 320,
          height: 240,
          contentType: 'image/jpeg',
        },
        jpeg,
      );
      client.send(frame);
      const ack = parseBrowserContinuousServerMessage(await nextMessage(client));
      assert.equal(ack.type, 'ack');
      assert.equal(ack.sequence, seq);
    }

    assert.deepEqual(rig.aiReceivedSeqs, [1, 2, 3, 4, 5]);
    assert.equal(rig.state.jpegWriteQueries, 0);
    assert.equal(rig.state.leaseRenewUpdates, initialRenews + 1);
    client.close();
  } finally {
    await rig.close();
  }
});

async function expiredCameraCredentialVerifier(): Promise<() => Promise<void>> {
  const jwt = new JwtService();
  const secret = 'camera-token-expiry-test-secret-at-least-32-characters';
  const tokens = new AuthTokenService(jwt, createTestConfig({ AUTH_JWT_SECRET: secret }));
  const expiredToken = await jwt.signAsync(
    { sub: USER_ID, sid: AUTH_SESSION_ID, typ: 'access' },
    {
      algorithm: 'HS256',
      issuer: 'smartsite-backend',
      audience: 'smartsite-clients',
      secret,
      expiresIn: -1,
    },
  );
  return async () => {
    await tokens.verifyAccessToken(expiredToken);
  };
}

test('refreshes an expired access token on an established websocket without forwarding the rejected frame', async () => {
  const rig = await createTestRig();
  try {
    const ws = new WebSocket(rig.backendWsUrl);
    await new Promise<void>((resolve) => ws.once('open', resolve));
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
    assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

    rig.state.authHook = await expiredCameraCredentialVerifier();
    const jpeg = await makeRealJpeg(320, 240);
    const frame = encodeContinuousBrowserFrame(
      {
        v: 1,
        leaseId: LEASE_ID,
        sequence: 1,
        capturedAt: new Date(rig.state.nowMs).toISOString(),
        width: 320,
        height: 240,
        contentType: 'image/jpeg',
      },
      jpeg,
    );
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    ws.send(frame);
    const error = parseBrowserContinuousServerMessage(await nextMessage(ws));
    await closed;
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'UNAUTHORIZED');
    assert.deepEqual(rig.aiReceivedSeqs, []);

    rig.state.authHook = null;
    rig.state.acceptedToken = 'refreshed-user-token';
    const replacement = new WebSocket(rig.backendWsUrl);
    await new Promise<void>((resolve) => replacement.once('open', resolve));
    replacement.send(JSON.stringify({ type: 'auth', v: 1, token: 'refreshed-user-token' }));
    assert.equal(parseBrowserContinuousServerMessage(await nextMessage(replacement)).type, 'ready');
    replacement.send(frame);
    assert.equal(parseBrowserContinuousServerMessage(await nextMessage(replacement)).type, 'ack');
    assert.deepEqual(rig.aiReceivedSeqs, [1]);
    replacement.close();
  } finally {
    await rig.close();
  }
});

test('requests refreshed credentials when a signed token expires during websocket admission', async () => {
  const rig = await createTestRig();
  try {
    const verifyExpiredToken = await expiredCameraCredentialVerifier();
    rig.state.authHook = async (callIndex) => {
      if (callIndex === 2) await verifyExpiredToken();
    };
    const ws = new WebSocket(rig.backendWsUrl);
    await new Promise<void>((resolve) => ws.once('open', resolve));
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
    const error = parseBrowserContinuousServerMessage(await nextMessage(ws));
    await closed;
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'UNAUTHORIZED');
    assert.equal(rig.state.leaseRenewUpdates, 0);
    assert.deepEqual(rig.aiReceivedSeqs, []);
  } finally {
    await rig.close();
  }
});

test('fails closed on query string tokens, disallowed Origin, unassigned AI host, mid-stream revocation, concurrent second frame, and mismatched SOF dimensions', async () => {
  const rig = await createTestRig();
  try {
    const jpeg = await makeRealJpeg(320, 240);

    // 1. Query string rejected at HTTP upgrade (prevents token-in-URL leaks)
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`${rig.backendWsUrl}?token=secret`);
          ws.once('open', () => resolve());
          ws.once('error', reject);
        }),
    );

    // 2. Disallowed Origin rejected at HTTP upgrade
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(rig.backendWsUrl, {
            headers: { Origin: 'https://evil.example' },
          });
          ws.once('open', () => resolve());
          ws.once('error', reject);
        }),
    );

    // 3. Unassigned camera returns CONTINUOUS_INGEST_UNAVAILABLE so browser falls back cleanly to HTTP POST
    rig.state.assignedActive = false;
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const msg = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(msg.type, 'error');
      assert.equal(msg.code, 'CONTINUOUS_INGEST_UNAVAILABLE');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }
    rig.state.assignedActive = true;

    // 4. Mid-stream auth revocation fails closed immediately BEFORE forwarding next frame
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      rig.state.revoked = true;
      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'REVOKED');
      assert.equal(rig.aiReceivedSeqs.length, 0);
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }
    rig.state.revoked = false;

    // 5. Mismatched JPEG SOF dimensions (declares 640x480 for 320x240 JPEG) fails closed
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 640,
            height: 480,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'INVALID_FRAME');
      assert.equal(rig.aiReceivedSeqs.length, 0);
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }

    // 6. Bounded max-in-flight backpressure: sending (MAX_IN_FLIGHT + 1) frames before 1st ack returns RATE_LIMITED
    rig.setAiDelayAckMs(80);
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const ready = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(ready.type, 'ready');
      assert.equal(ready.maxInFlight, BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT);

      for (let seq = 1; seq <= BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT + 1; seq += 1) {
        ws.send(
          encodeContinuousBrowserFrame(
            {
              v: 1,
              leaseId: LEASE_ID,
              sequence: seq,
              capturedAt: new Date(rig.state.nowMs + seq * 34).toISOString(),
              width: 320,
              height: 240,
              contentType: 'image/jpeg',
            },
            jpeg,
          ),
        );
      }
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'RATE_LIMITED');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }
  } finally {
    await rig.close();
  }
});

test('enforces AI generation response pinning, lease expiry, generation rotation, single camera slot, stale/non-monotonic frames, and clean shutdown', async () => {
  const rig = await createTestRig();
  try {
    const jpeg = await makeRealJpeg(320, 240);

    // 1. Mismatched AI X-SmartSite-Worker-Generation response header fails closed
    rig.setAiResponseGenerationHeader('99999999-9999-4999-8999-999999999999');
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'CONTINUOUS_INGEST_UNAVAILABLE');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }
    rig.setAiResponseGenerationHeader(GENERATION_ID);

    // 2. Lease expiry mid-stream fails closed BEFORE forwarding frame
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      rig.state.leaseActive = false;
      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'LEASE_EXPIRED');
      assert.equal(rig.aiReceivedSeqs.length, 0);
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }
    rig.state.leaseActive = true;

    // 3. Assigned AI worker generation replacement mid-stream fails closed BEFORE forwarding
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      rig.state.assignedActive = false;
      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'CONTINUOUS_INGEST_UNAVAILABLE');
      assert.equal(rig.aiReceivedSeqs.length, 0);
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }
    rig.state.assignedActive = true;

    // 4. Stale timestamp (> 2s old) fails closed with FRAME_STALE
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt: new Date(rig.state.nowMs - 2_500).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'FRAME_STALE');
      assert.equal(rig.aiReceivedSeqs.length, 0);
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }

    // 5. Second authenticated stream on same camera returns LEASE_HELD (leaving ws1 active),
    // and non-monotonic sequence fails closed with INVALID_FRAME
    {
      const ws1 = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws1.once('open', resolve));
      ws1.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws1)).type, 'ready');

      const ws2 = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws2.once('open', resolve));
      ws2.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const heldErr = parseBrowserContinuousServerMessage(await nextMessage(ws2));
      assert.equal(heldErr.type, 'error');
      assert.equal(heldErr.code, 'LEASE_HELD');
      await new Promise<void>((resolve) => ws2.once('close', () => resolve()));

      // Non-monotonic sequence after seq 5 fails closed with INVALID_FRAME
      ws1.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 5,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws1)).type, 'ack');

      ws1.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 4,
            capturedAt: new Date(rig.state.nowMs + 10).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const nonMonotonicErr = parseBrowserContinuousServerMessage(await nextMessage(ws1));
      assert.equal(nonMonotonicErr.type, 'error');
      assert.equal(nonMonotonicErr.code, 'INVALID_FRAME');
      await new Promise<void>((resolve) => ws1.once('close', () => resolve()));

      // 6. onModuleDestroy immediately closes both active client and upstream sockets
      const wsActive = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => wsActive.once('open', resolve));
      wsActive.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(wsActive)).type, 'ready');

      const closedBeforeDestroy = rig.getAiClosedSockets();
      const wsActiveClosePromise = new Promise<void>((resolve) =>
        wsActive.once('close', () => resolve()),
      );
      rig.service.onModuleDestroy();
      await wsActiveClosePromise;
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(rig.getAiClosedSockets() > closedBeforeDestroy);
    }
  } finally {
    await rig.close();
  }
});

test('independent review P0/P1/P2 regressions: zero pre-auth lease mutation, handshake DB/upstream crash safety, pre-auth DoS isolation, duplicate auth, 404 unknown upgrade, oversize JPEG, post-IO stale & transient DB error', async () => {
  const rig = await createTestRig();
  try {
    const jpeg = await makeRealJpeg(320, 240);

    // P0-1: Role downgrade on renewal boundary (>= 1,200ms) returns FORBIDDEN with ZERO Postgres lease UPDATE
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      const renewsBefore = rig.state.leaseRenewUpdates;
      rig.state.nowMs += 1_500;
      rig.state.role = UserRole.WORKER;
      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'FORBIDDEN');
      assert.equal(rig.state.leaseRenewUpdates, renewsBefore);
      assert.equal(rig.aiReceivedSeqs.length, 0);
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }
    rig.state.role = UserRole.SITE_MANAGER;

    // P0-2a: Transient DB throw in handleAuthMessage fails closed with UNAVAILABLE (no unhandled rejection)
    {
      rig.state.failLeaseQuery = true;
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'UNAVAILABLE');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
      rig.state.failLeaseQuery = false;
    }

    // P0-2b: Upstream AI closes right after connect during post-connect auth recheck -> fail closed cleanly without crashing
    {
      rig.state.closeAiOnConnectOnce = true;
      rig.state.authDelayMs = 20;
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'CONTINUOUS_INGEST_UNAVAILABLE');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
      rig.state.authDelayMs = 0;
    }

    // P1-1: Unauthenticated idle connection on camera does NOT block a legitimate SITE_MANAGER
    {
      const unauthIdle = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => unauthIdle.once('open', resolve));

      const legit = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => legit.once('open', resolve));
      legit.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const ready = parseBrowserContinuousServerMessage(await nextMessage(legit));
      assert.equal(ready.type, 'ready');
      legit.close();
      await new Promise<void>((resolve) => legit.once('close', () => resolve()));
      unauthIdle.close();
      await new Promise<void>((resolve) => unauthIdle.once('close', () => resolve()));
    }

    // P1-2: Duplicate auth frames while AUTHENTICATING fail closed immediately without opening 2 AI sockets
    {
      const headersBefore = rig.aiReceivedHeaders.length;
      rig.state.authDelayMs = 25;
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'UNAUTHORIZED');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(rig.aiReceivedHeaders.length, headersBefore);
      rig.state.authDelayMs = 0;
    }

    // P1-3: Unknown upgrade path rejects with 404 instead of leaking a hanging socket
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${rig.backendPort}/api/v1/unknown-ws`);
          ws.once('open', () => resolve());
          ws.once('error', reject);
        }),
      /404/,
    );

    // P2-1: Transient DB error in auth.authenticate maps to UNAVAILABLE (NOT REVOKED)
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      rig.state.failAuthTransient = true;
      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt: new Date(rig.state.nowMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'UNAVAILABLE');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
      rig.state.failAuthTransient = false;
    }

    // P2-2a: Oversize JPEG (130,001 B inside <= 131,584 B envelope) reports FRAME_TOO_LARGE
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      const headerBytes = Buffer.from(
        JSON.stringify({
          v: 1,
          leaseId: LEASE_ID,
          sequence: 1,
          capturedAt: new Date(rig.state.nowMs).toISOString(),
          width: 320,
          height: 240,
          contentType: 'image/jpeg',
        }),
        'utf8',
      );
      const oversizeJpeg = Buffer.alloc(130_001);
      oversizeJpeg[0] = 0xff;
      oversizeJpeg[1] = 0xd8;
      oversizeJpeg[2] = 0xff;
      const rawEnvelope = Buffer.alloc(4 + headerBytes.byteLength + oversizeJpeg.byteLength);
      rawEnvelope.writeUInt32BE(headerBytes.byteLength, 0);
      headerBytes.copy(rawEnvelope, 4);
      oversizeJpeg.copy(rawEnvelope, 4 + headerBytes.byteLength);

      ws.send(rawEnvelope);
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'FRAME_TOO_LARGE');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    }

    // P2-2b: Frame becoming stale during DB/auth verification fails closed post-I/O with FRAME_STALE
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      const capturedAt = new Date(rig.state.nowMs).toISOString();
      rig.state.advanceClockOnAuthMs = 1_200; // Phase 1 + Phase 2 auth advances clock by 2,400ms (> 2s)
      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: 1,
            leaseId: LEASE_ID,
            sequence: 1,
            capturedAt,
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'FRAME_STALE');
      assert.equal(rig.aiReceivedSeqs.length, 0);
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
      rig.state.advanceClockOnAuthMs = 0;
    }
  } finally {
    await rig.close();
  }
});

interface PendingSleep {
  ms: number;
  signal: AbortSignal;
  resolve: () => void;
}

function createFakeSleepHarness() {
  const calls: Array<{ ms: number; aborted: boolean }> = [];
  const pendingList: PendingSleep[] = [];
  let onSleepEntered: ((entry: PendingSleep) => void) | null = null;
  let countWaiter: { target: number; resolve: () => void } | null = null;

  const sleep: ContinuousIngestSleep = (ms, signal) => {
    const record = { ms, aborted: signal.aborted };
    calls.push(record);
    return new Promise<void>((resolve) => {
      const finish = () => {
        if (signal.aborted) record.aborted = true;
        const idx = pendingList.indexOf(entry);
        if (idx >= 0) pendingList.splice(idx, 1);
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        record.aborted = true;
        finish();
      };
      const entry: PendingSleep = { ms, signal, resolve: finish };
      pendingList.push(entry);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      if (onSleepEntered) {
        const cb = onSleepEntered;
        onSleepEntered = null;
        cb(entry);
      }
      if (countWaiter && pendingList.length >= countWaiter.target) {
        const done = countWaiter.resolve;
        countWaiter = null;
        done();
      }
    });
  };

  return {
    calls,
    pendingList,
    sleep,
    waitForNextSleep: () =>
      pendingList.length > 0
        ? Promise.resolve(pendingList[pendingList.length - 1]!)
        : new Promise<PendingSleep>((resolve) => {
            onSleepEntered = resolve;
          }),
    waitForPendingCount: (target: number) =>
      pendingList.length >= target
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            countWaiter = { target, resolve };
          }),
  };
}

async function openReadyClient(wsUrl: string): Promise<WebSocket> {
  const ws = new WebSocket(wsUrl, {
    headers: { Origin: 'https://app.smartsite.local' },
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
  const ready = parseBrowserContinuousServerMessage(await nextMessage(ws));
  assert.equal(ready.type, 'ready');
  return ws;
}

function encodeJpegFrame(seq: number, capturedAtMs: number, jpeg: Uint8Array): Uint8Array {
  return encodeContinuousBrowserFrame(
    {
      v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
      leaseId: LEASE_ID,
      sequence: seq,
      capturedAt: new Date(capturedAtMs).toISOString(),
      width: 320,
      height: 240,
      contentType: 'image/jpeg',
    },
    jpeg,
  );
}

test('bounded server-side sustained pacing enforces MIN_INTERVAL_MS before DB/auth without penalizing honest cadence, aborts mid-sleep disconnects/destroys cleanly, and fails closed on revocation, staleness, concurrency, and clock regression', async () => {
  const jpeg = await makeRealJpeg(320, 240);

  // (a) Wait-for-ACK spammer at t+2ms triggers bounded sleep (48ms) BEFORE DB/auth runs, then acks
  {
    const harness = createFakeSleepHarness();
    const rig = await createTestRig({ sleep: harness.sleep });
    try {
      const ws = await openReadyClient(rig.backendWsUrl);
      ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
      const ack1 = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(ack1.type, 'ack');
      assert.equal(ack1.sequence, 1);
      assert.equal(harness.calls.length, 0);

      const authAfterF1 = rig.state.authCalls;
      const sqlAfterF1 = rig.state.sqlQueries.length;
      rig.state.nowMs += 2;
      const sleepPromise = harness.waitForNextSleep();
      ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));

      const paused = await sleepPromise;
      assert.equal(paused.ms, BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS - 2);
      assert.equal(rig.state.authCalls, authAfterF1);
      assert.equal(rig.state.sqlQueries.length, sqlAfterF1);
      assert.deepEqual(rig.aiReceivedSeqs, [1]);

      rig.state.nowMs += paused.ms;
      paused.resolve();
      const ack2 = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(ack2.type, 'ack');
      assert.equal(ack2.sequence, 2);
      assert.ok(rig.state.authCalls > authAfterF1);
      assert.deepEqual(rig.aiReceivedSeqs, [1, 2]);
      ws.close();
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    } finally {
      await rig.close();
    }
  }

  // (b) Overflow frame arriving while MAX_IN_FLIGHT frames are in pacing sleep returns RATE_LIMITED,
  //     aborts ALL sleeping frames, with 0 DB/upstream calls for the blocked frames
  {
    const harness = createFakeSleepHarness();
    const rig = await createTestRig({ sleep: harness.sleep });
    try {
      const ws = await openReadyClient(rig.backendWsUrl);
      ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
      const ack1 = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(ack1.type, 'ack');
      assert.equal(ack1.sequence, 1);

      const authAfterF1 = rig.state.authCalls;
      const sqlAfterF1 = rig.state.sqlQueries.length;
      rig.state.nowMs += 5;
      const allSleeping = harness.waitForPendingCount(BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT);
      for (let i = 0; i < BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT; i += 1) {
        ws.send(encodeJpegFrame(2 + i, rig.state.nowMs + i, jpeg));
      }
      await allSleeping;
      const sleepingSignals = harness.pendingList.map((entry) => entry.signal);
      assert.equal(sleepingSignals.length, BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT);
      for (const sig of sleepingSignals) {
        assert.equal(sig.aborted, false);
      }

      // Frame (MAX_IN_FLIGHT + 2) overflows the bounded in-flight window -> RATE_LIMITED
      ws.send(
        encodeJpegFrame(
          2 + BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
          rig.state.nowMs + BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
          jpeg,
        ),
      );
      const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'RATE_LIMITED');
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));

      for (const sig of sleepingSignals) {
        assert.equal(sig.aborted, true);
      }
      assert.equal(harness.calls.length, BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT);
      assert.ok(harness.calls.every((call) => call.aborted));
      assert.equal(rig.state.authCalls, authAfterF1);
      assert.equal(rig.state.sqlQueries.length, sqlAfterF1);
      assert.deepEqual(rig.aiReceivedSeqs, [1]);
    } finally {
      await rig.close();
    }
  }

  // (c) Honest cadence >= MIN_INTERVAL_MS (+67ms and exact +50ms) triggers 0 sleep calls
  {
    const harness = createFakeSleepHarness();
    const rig = await createTestRig({ sleep: harness.sleep });
    try {
      const ws = await openReadyClient(rig.backendWsUrl);
      ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ack');

      rig.state.nowMs += 67;
      ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ack');

      rig.state.nowMs += BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS;
      ws.send(encodeJpegFrame(3, rig.state.nowMs, jpeg));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ack');

      assert.equal(harness.calls.length, 0);
      assert.deepEqual(rig.aiReceivedSeqs, [1, 2, 3]);
      ws.close();
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    } finally {
      await rig.close();
    }
  }

  // (d) Client disconnect, upstream close, and onModuleDestroy() mid-sleep abort immediately with 0 DB calls after cancel
  {
    const harness = createFakeSleepHarness();
    const rig = await createTestRig({ sleep: harness.sleep });
    try {
      // d1: Client disconnect mid-sleep
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        await nextMessage(ws);
        const authAfterF1 = rig.state.authCalls;
        const sqlAfterF1 = rig.state.sqlQueries.length;
        rig.state.nowMs += 3;
        const sleepPromise = harness.waitForNextSleep();
        ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
        const paused = await sleepPromise;
        const abortPromise = new Promise<void>((resolve) =>
          paused.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        ws.close();
        await abortPromise;
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(paused.signal.aborted, true);
        assert.equal(rig.state.authCalls, authAfterF1);
        assert.equal(rig.state.sqlQueries.length, sqlAfterF1);
      }

      // d2: Upstream AI socket close mid-sleep
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        await nextMessage(ws);
        const authAfterF1 = rig.state.authCalls;
        const sqlAfterF1 = rig.state.sqlQueries.length;
        rig.state.nowMs += 4;
        const sleepPromise = harness.waitForNextSleep();
        ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
        const paused = await sleepPromise;
        rig.closeActiveAiSockets();
        const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
        assert.equal(err.type, 'error');
        assert.equal(err.code, 'CONTINUOUS_INGEST_UNAVAILABLE');
        await new Promise<void>((resolve) => ws.once('close', () => resolve()));
        assert.equal(paused.signal.aborted, true);
        assert.equal(rig.state.authCalls, authAfterF1);
        assert.equal(rig.state.sqlQueries.length, sqlAfterF1);
      }

      // d3: onModuleDestroy() mid-sleep aborts immediately
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        await nextMessage(ws);
        const authAfterF1 = rig.state.authCalls;
        const sqlAfterF1 = rig.state.sqlQueries.length;
        rig.state.nowMs += 4;
        const sleepPromise = harness.waitForNextSleep();
        ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
        const paused = await sleepPromise;
        const wsClosed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        rig.service.onModuleDestroy();
        assert.equal(paused.signal.aborted, true);
        await wsClosed;
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(rig.state.authCalls, authAfterF1);
        assert.equal(rig.state.sqlQueries.length, sqlAfterF1);
      }
    } finally {
      await rig.close();
    }

    // d4: Default abortable sleep clears its timer cleanly on immediate onModuleDestroy()
    const defaultSleepRig = await createTestRig();
    try {
      const ws = await openReadyClient(defaultSleepRig.backendWsUrl);
      ws.send(encodeJpegFrame(1, defaultSleepRig.state.nowMs, jpeg));
      await nextMessage(ws);
      const authAfterF1 = defaultSleepRig.state.authCalls;
      const sqlAfterF1 = defaultSleepRig.state.sqlQueries.length;
      defaultSleepRig.state.nowMs += 1;
      const wsClosed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
      ws.send(encodeJpegFrame(2, defaultSleepRig.state.nowMs, jpeg));
      await new Promise((r) => setTimeout(r, 10));
      defaultSleepRig.service.onModuleDestroy();
      await wsClosed;
      await new Promise((r) => setTimeout(r, BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS + 15));
      assert.equal(defaultSleepRig.state.authCalls, authAfterF1);
      assert.equal(defaultSleepRig.state.sqlQueries.length, sqlAfterF1);
    } finally {
      await defaultSleepRig.close();
    }
  }

  // (e) Token revocation and frame staleness occurring during pacing sleep still fail closed BEFORE upstream forward
  {
    const harness = createFakeSleepHarness();
    const rig = await createTestRig({ sleep: harness.sleep });
    try {
      // e1: Token revoked during pacing sleep -> REVOKED, 0 upstream sends
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        await nextMessage(ws);
        const aiCountAfterF1 = rig.aiReceivedSeqs.length;
        rig.state.nowMs += 5;
        const sleepPromise = harness.waitForNextSleep();
        ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
        const paused = await sleepPromise;
        rig.state.revoked = true;
        rig.state.nowMs += paused.ms;
        paused.resolve();
        const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
        assert.equal(err.type, 'error');
        assert.equal(err.code, 'REVOKED');
        assert.equal(rig.aiReceivedSeqs.length, aiCountAfterF1);
        await new Promise<void>((resolve) => ws.once('close', () => resolve()));
        rig.state.revoked = false;
      }

      // e2: Frame becomes stale during pacing sleep -> FRAME_STALE with 0 post-sleep DB/auth/upstream calls
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        await nextMessage(ws);
        const aiCountAfterF1 = rig.aiReceivedSeqs.length;
        rig.state.nowMs += 5;
        const sleepPromise = harness.waitForNextSleep();
        ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
        const paused = await sleepPromise;
        const authBeforeWake = rig.state.authCalls;
        const sqlBeforeWake = rig.state.sqlQueries.length;
        rig.state.nowMs += 2_500;
        paused.resolve();
        const err = parseBrowserContinuousServerMessage(await nextMessage(ws));
        assert.equal(err.type, 'error');
        assert.equal(err.code, 'FRAME_STALE');
        assert.equal(rig.state.authCalls, authBeforeWake);
        assert.equal(rig.state.sqlQueries.length, sqlBeforeWake);
        assert.equal(rig.aiReceivedSeqs.length, aiCountAfterF1);
        await new Promise<void>((resolve) => ws.once('close', () => resolve()));
      }
    } finally {
      await rig.close();
    }
  }

  // (f) Backward clock jump clamps pacing wait strictly to <= MIN_INTERVAL_MS (50ms) and recovers cleanly
  {
    const harness = createFakeSleepHarness();
    const rig = await createTestRig({ sleep: harness.sleep });
    try {
      const ws = await openReadyClient(rig.backendWsUrl);
      const t0 = rig.state.nowMs;
      ws.send(encodeJpegFrame(1, t0, jpeg));
      await nextMessage(ws);

      rig.state.nowMs = t0 - 500;
      const sleepPromise = harness.waitForNextSleep();
      ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
      const paused = await sleepPromise;
      assert.equal(paused.ms, BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS);

      rig.state.nowMs += paused.ms;
      paused.resolve();
      const ack2 = parseBrowserContinuousServerMessage(await nextMessage(ws));
      assert.equal(ack2.type, 'ack');
      assert.equal(ack2.sequence, 2);
      assert.deepEqual(rig.aiReceivedSeqs, [1, 2]);
      ws.close();
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
    } finally {
      await rig.close();
    }
  }
});

test('bounded pipelining sustains >= 25 fps on 30 fps input under real backend->AI + DB >=80ms RTT with strict per-frame auth, ordered sequence/ACK, stale-wait revalidation, and fail-closed revoke/rate-limit/teardown', async (t) => {
  const jpeg = await makeRealJpeg(320, 240);
  // (a) Full-path >= 80ms server RTT: real Backend->AI ACK delay (60ms) + real DB auth delay
  //     (10ms x 2 phases = 20ms) = >= 80ms end-to-end RTT without client-only mock delay.
  //     1-in-flight or serialized post-auth/AI-ACK gate caps at <= 12.5 fps (< 15 fps);
  //     full-path 3-in-flight pipelining sustains >= 25 fps on 30fps input.
  {
    const rig = await createTestRig({
      aiRecommendedIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
      clock: () => Date.now(),
    });
    rig.setAiDelayAckMs(60);
    rig.state.authDelayMs = 10;
    try {
      const client = new WebSocket(rig.backendWsUrl, {
        headers: { Origin: 'https://app.smartsite.local' },
      });
      await new Promise<void>((resolve, reject) => {
        client.once('open', resolve);
        client.once('error', reject);
      });
      client.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const readyRaw = JSON.parse(await nextMessage(client)) as {
        type: string;
        targetIntervalMs: number;
        maxInFlight?: number;
      };
      assert.equal(readyRaw.type, 'ready');
      const negotiatedMaxInFlight = readyRaw.maxInFlight ?? 1;

      const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
      const schedule = (ms: number, fn: () => void) => {
        const id = setTimeout(() => {
          pendingTimers.delete(id);
          fn();
        }, ms);
        pendingTimers.add(id);
      };

      let inFlight = 0;
      let nextSeq = 0;
      let stopped = false;
      const sentAtBySeq = new Map<number, number>();
      const measuredRtts: number[] = [];
      const ackTimestamps: number[] = [];
      const ackSeqs: number[] = [];
      let terminalError: string | null = null;

      const authBeforeFrames = rig.state.authCalls;
      client.on('message', (data: Buffer) => {
        if (stopped) return;
        const parsed = parseBrowserContinuousServerMessage(data.toString('utf8'));
        if (parsed.type === 'error') {
          terminalError = parsed.code;
          return;
        }
        if (parsed.type === 'ack') {
          const now = performance.now();
          inFlight = Math.max(0, inFlight - 1);
          const sentAt = sentAtBySeq.get(parsed.sequence);
          if (sentAt !== undefined) {
            measuredRtts.push(now - sentAt);
          }
          ackSeqs.push(parsed.sequence);
          ackTimestamps.push(now);
        }
      });

      // Drift-compensated 30fps input generator (immune to Windows 15.6ms setInterval quantization)
      const startPerf = performance.now();
      const totalDurationMs = 1_250;
      let nextFrameIndex = 0;
      const drive30FpsInput = () => {
        if (stopped || client.readyState !== WebSocket.OPEN) return;
        const nowPerf = performance.now();
        if (nowPerf - startPerf >= totalDurationMs) return;
        const nextFrameDue = startPerf + nextFrameIndex * (1_000 / 30);
        if (nowPerf >= nextFrameDue) {
          // Advance to latest due 30fps camera slot (latest-only, never bursts backlog)
          nextFrameIndex = Math.floor((nowPerf - startPerf) / (1_000 / 30)) + 1;
          if (inFlight < negotiatedMaxInFlight) {
            inFlight += 1;
            const seq = ++nextSeq;
            sentAtBySeq.set(seq, nowPerf);
            client.send(encodeJpegFrame(seq, Date.now(), jpeg));
          }
        }
        const remainingToNext = startPerf + nextFrameIndex * (1_000 / 30) - performance.now();
        if (remainingToNext <= 16) {
          setImmediate(drive30FpsInput);
        } else {
          schedule(Math.max(1, Math.floor(remainingToNext - 15)), drive30FpsInput);
        }
      };

      drive30FpsInput();
      await new Promise((r) => setTimeout(r, totalDurationMs));
      stopped = true;
      for (const id of pendingTimers) clearTimeout(id);
      pendingTimers.clear();

      assert.equal(terminalError, null);
      const windowStart = startPerf + 200;
      const ackedInOneSecond = ackTimestamps.filter(
        (ts) => ts >= windowStart && ts <= windowStart + 1_000,
      ).length;
      const minMeasuredRtt = measuredRtts.length > 0 ? Math.min(...measuredRtts) : 0;
      const maxMeasuredRtt = measuredRtts.length > 0 ? Math.max(...measuredRtts) : 0;
      const authDelta = rig.state.authCalls - authBeforeFrames;
      t.diagnostic(
        `measured_fps=${ackedInOneSecond} total_acks=${ackSeqs.length} maxInFlight=${negotiatedMaxInFlight} targetIntervalMs=${readyRaw.targetIntervalMs} minRttMs=${minMeasuredRtt.toFixed(1)} maxRttMs=${maxMeasuredRtt.toFixed(1)} authCalls=${authDelta} (${(authDelta / Math.max(1, ackSeqs.length)).toFixed(2)}/frame) jpegWrites=${rig.state.jpegWriteQueries}`,
      );
      assert.ok(
        minMeasuredRtt >= 78,
        `Measured server DB + Backend->AI ACK RTT must be >= 80ms (got min=${minMeasuredRtt.toFixed(1)}ms)`,
      );

      assert.ok(
        ackedInOneSecond >= 25,
        `Expected >= 25 fps at >=80ms real DB+AI RTT on 30fps input, got ${ackedInOneSecond} fps (maxInFlight=${negotiatedMaxInFlight}, targetIntervalMs=${readyRaw.targetIntervalMs}, minRtt=${minMeasuredRtt.toFixed(1)}ms)`,
      );
      assert.ok(ackSeqs.length >= 25);
      for (let i = 0; i < ackSeqs.length; i += 1) {
        assert.equal(ackSeqs[i], i + 1);
      }
      assert.deepEqual(rig.aiReceivedSeqs.slice(0, ackSeqs.length), ackSeqs);
      // Zero auth cache: every accepted frame executed both Phase 1 and Phase 2 auth checks
      assert.ok(rig.state.authCalls - authBeforeFrames >= ackSeqs.length * 2);
      assert.equal(rig.state.jpegWriteQueries, 0);

      client.close();
      await new Promise<void>((resolve) => client.once('close', () => resolve()));
    } finally {
      await rig.close();
    }
  }

  // (b) Fail-closed mid-pipeline cases: 4th frame RATE_LIMITED, REVOKED, queued stale-lease
  //     revalidation before commit, and clean onModuleDestroy while 3 upstream ACKs are pending
  {
    const rig = await createTestRig({
      aiRecommendedIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
    });
    try {
      // b1: 4th concurrent frame while 3 frames are in-flight -> RATE_LIMITED
      rig.setAiDelayAckMs(60);
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        ws.send(encodeJpegFrame(2, rig.state.nowMs + 34, jpeg));
        ws.send(encodeJpegFrame(3, rig.state.nowMs + 68, jpeg));
        ws.send(encodeJpegFrame(4, rig.state.nowMs + 102, jpeg));
        let sawRateLimited = false;
        const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        ws.on('message', (data: Buffer) => {
          const msg = parseBrowserContinuousServerMessage(data.toString('utf8'));
          if (msg.type === 'error' && msg.code === 'RATE_LIMITED') {
            sawRateLimited = true;
          }
        });
        await closed;
        assert.equal(sawRateLimited, true);
      }

      // b2: Mid-pipeline REVOKED during 3-in-flight -> fail-closed immediately, 0 post-revoke forwards
      rig.setAiDelayAckMs(0);
      rig.state.authDelayMs = 20;
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        const aiBefore = rig.aiReceivedSeqs.length;
        const renewsBefore = rig.state.leaseRenewUpdates;
        rig.state.nowMs += 1_500;
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        ws.send(encodeJpegFrame(2, rig.state.nowMs + 34, jpeg));
        ws.send(encodeJpegFrame(3, rig.state.nowMs + 68, jpeg));
        // Revoke token immediately while all 3 frames are in-flight in Phase 1 / before commit
        rig.state.revoked = true;
        let errorCode: string | null = null;
        const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        ws.on('message', (data: Buffer) => {
          const msg = parseBrowserContinuousServerMessage(data.toString('utf8'));
          if (msg.type === 'error') errorCode = msg.code;
        });
        await closed;
        assert.equal(errorCode, 'REVOKED');
        assert.equal(rig.aiReceivedSeqs.length, aiBefore);
        assert.equal(rig.state.leaseRenewUpdates, renewsBefore);
        rig.state.revoked = false;
      }
      rig.state.authDelayMs = 0;

      // b3: Deterministic queued-wait revalidation: Frame 2 finishes Phase 1+2 before slower Frame 1
      //     and blocks on priorSendGate; lease expires while queued -> revalidation fails closed
      //     LEASE_EXPIRED with 0 Frame 2 pixels to AI and proves the extra revalidation auth call ran.
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        const callsAfterHandshake = rig.state.authCalls;
        const aiBefore = rig.aiReceivedSeqs.length;
        let f1EnteredResolve!: () => void;
        const f1Entered = new Promise<void>((resolve) => {
          f1EnteredResolve = resolve;
        });
        let releaseF1!: () => void;
        const holdF1 = new Promise<void>((resolve) => {
          releaseF1 = resolve;
        });
        let f2Phase2Resolve!: () => void;
        const f2Phase2Done = new Promise<void>((resolve) => {
          f2Phase2Resolve = resolve;
        });

        rig.state.authHook = async (callIndex) => {
          if (callIndex === callsAfterHandshake + 1) {
            f1EnteredResolve();
            await holdF1;
          } else if (callIndex === callsAfterHandshake + 3) {
            f2Phase2Resolve();
          }
        };

        const receivedCodes: string[] = [];
        const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        ws.on('message', (data: Buffer) => {
          const msg = parseBrowserContinuousServerMessage(data.toString('utf8'));
          if (msg.type === 'error') receivedCodes.push(msg.code);
        });

        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        await f1Entered;

        rig.state.nowMs += 34; // Honest >= 33ms spacing -> Frame 2 has 0ms pacing sleep
        ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
        await f2Phase2Done;
        await new Promise((r) => setImmediate(r));

        // Expire lease AFTER Frame 2 passed Phase 1+2 while waiting behind Frame 1's sendGate
        rig.state.leaseActive = false;
        releaseF1();

        await closed;
        assert.deepEqual(receivedCodes, ['LEASE_EXPIRED']);
        const forwardedAfterStart = rig.aiReceivedSeqs.slice(aiBefore);
        assert.equal(forwardedAfterStart.includes(2), false);
        assert.ok(forwardedAfterStart.length <= 1);
        // Proves Frame 2 executed its extra queued-wait revalidation auth call (>= 5 total: F1 x2 + F2 x2 + revalidation x1)
        assert.ok(rig.state.authCalls >= callsAfterHandshake + 5);
        rig.state.authHook = null;
        rig.state.leaseActive = true;
      }

      // b4: onModuleDestroy() while 3 frames are awaiting upstream AI ACKs closes both sockets cleanly
      rig.setAiDelayAckMs(500);
      {
        const ws = await openReadyClient(rig.backendWsUrl);
        const closedAiBefore = rig.getAiClosedSockets();
        const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        ws.send(encodeJpegFrame(1, rig.state.nowMs, jpeg));
        rig.state.nowMs += 34;
        ws.send(encodeJpegFrame(2, rig.state.nowMs, jpeg));
        rig.state.nowMs += 34;
        ws.send(encodeJpegFrame(3, rig.state.nowMs, jpeg));
        await new Promise((r) => setTimeout(r, 20));
        rig.service.onModuleDestroy();
        await closed;
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(rig.getAiClosedSockets() > closedAiBefore);
      }
    } finally {
      await rig.close();
    }
  }
});

test('same-site multi-laptop browser streams coexist independently alongside RTSP and Officer remote-view/alerts boundaries', async () => {
  const jpeg = await makeRealJpeg(320, 240);
  const SITE_B = '99999999-9999-4999-8999-999999999999';
  const CAMERA_A = '22222222-2222-4222-8222-222222222201';
  const CAMERA_B = '22222222-2222-4222-8222-222222222202';
  const CAMERA_RTSP = '22222222-2222-4222-8222-222222222203';
  const LEASE_A = '33333333-3333-4333-8333-333333333301';
  const LEASE_B = '33333333-3333-4333-8333-333333333302';
  const GEN_A = '44444444-4444-4444-8444-444444444401';
  const GEN_B = '44444444-4444-4444-8444-444444444402';
  const USER_A = '55555555-5555-4555-8555-555555555501';
  const USER_B = '55555555-5555-4555-8555-555555555502';
  const USER_OFFICER = '55555555-5555-4555-8555-555555555503';
  const USER_OTHER_SITE = '55555555-5555-4555-8555-555555555504';
  const SESSION_A = '66666666-6666-4666-8666-666666666601';
  const SESSION_B = '66666666-6666-4666-8666-666666666602';
  const SESSION_OFFICER = '66666666-6666-4666-8666-666666666603';
  const SESSION_OTHER_SITE = '66666666-6666-4666-8666-666666666604';

  const aiSeqsByExternalId = new Map<string, number[]>([
    ['CAM-LAPTOP-01', []],
    ['CAM-LAPTOP-02', []],
  ]);
  const aiServer = createServer();
  const aiWss = new WebSocketServer({ noServer: true });
  aiServer.on('upgrade', (req, socket, head) => {
    const genHeader = String(req.headers['x-smartsite-worker-generation'] ?? '');
    const extId = String(req.headers['x-smartsite-camera-external-id'] ?? '');
    aiWss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data: Buffer) => {
        const decoded = decodeContinuousBrowserFrame(new Uint8Array(data));
        aiSeqsByExternalId.get(extId)?.push(decoded.header.sequence);
        ws.send(
          JSON.stringify({
            type: 'ack',
            v: 1,
            sequence: decoded.header.sequence,
            receivedAt: new Date().toISOString(),
            recommendedIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
          }),
        );
      });
    });
    // Respond with matching generation header via upgrade event hook below
    void genHeader;
  });
  aiWss.on('headers', (headers: string[], req) => {
    const genHeader = req.headers['x-smartsite-worker-generation'];
    if (typeof genHeader === 'string') {
      headers.push(`X-SmartSite-Worker-Generation: ${genHeader}`);
    }
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  const aiPort = (aiServer.address() as AddressInfo).port;
  const aiOrigin = `http://127.0.0.1:${aiPort}`;

  let userARevoked = false;
  let nowMs = Date.now();
  const officerUser: AuthenticatedUser = {
    id: USER_OFFICER,
    username: 'officer',
    displayName: 'Safety Officer',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ role: UserRole.SAFETY_OFFICER, siteId: SITE_ID }],
  };

  // Same-site Safety Officer retains remote camera monitoring view & safety alerts access
  assert.doesNotThrow(() => assertCameraMonitoringSiteAccess(officerUser, SITE_ID));
  assert.doesNotThrow(() => assertSafetySiteAccess(officerUser, SITE_ID));

  const config = {
    get(key: string) {
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return true;
      if (key === 'CORS_ORIGINS') return ['https://app.smartsite.local'];
      if (key === 'NODE_ENV') return 'test';
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return SERVICE_TOKEN;
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return {};
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') {
        return JSON.stringify([
          { id: 'ai-host-1', label: 'AI Host 1', origin: aiOrigin, siteIds: [SITE_ID] },
        ]);
      }
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  const auth = {
    async authenticate(tok: string) {
      if (tok === 'tok-laptop-a') {
        if (userARevoked) throw new Error('Unauthorized');
        return {
          sessionId: SESSION_A,
          clientType: 'WEB',
          user: {
            id: USER_A,
            username: 'mgr-a',
            displayName: 'Manager A',
            isActive: true,
            mustChangePassword: false,
            roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: SITE_ID }],
          },
        };
      }
      if (tok === 'tok-laptop-b') {
        return {
          sessionId: SESSION_B,
          clientType: 'WEB',
          user: {
            id: USER_B,
            username: 'mgr-b',
            displayName: 'Manager B',
            isActive: true,
            mustChangePassword: false,
            roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: SITE_ID }],
          },
        };
      }
      if (tok === 'tok-officer') {
        return { sessionId: SESSION_OFFICER, clientType: 'WEB', user: officerUser };
      }
      if (tok === 'tok-other-site') {
        return {
          sessionId: SESSION_OTHER_SITE,
          clientType: 'WEB',
          user: {
            id: USER_OTHER_SITE,
            username: 'mgr-other',
            displayName: 'Other Site Manager',
            isActive: true,
            mustChangePassword: false,
            roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: SITE_B }],
          },
        };
      }
      throw new Error('Unauthorized');
    },
  } as unknown as AuthService;

  const cameras = {
    async get(siteId: string, cameraId: string) {
      const externalByCamera: Record<string, string> = {
        [CAMERA_A]: 'CAM-LAPTOP-01',
        [CAMERA_B]: 'CAM-LAPTOP-02',
        [CAMERA_RTSP]: 'CAM-RTSP-01',
      };
      return {
        id: cameraId,
        siteId,
        externalId: externalByCamera[cameraId] ?? 'CAM-UNKNOWN',
        type: 'ZONE',
        status: CameraStatus.ACTIVE,
        code: 'C1',
        name: 'Site Camera',
        configurationVersion: 1,
        createdAt: new Date(),
      };
    },
  } as unknown as CameraConfigurationService;

  const database = {
    async query(sql: string, params?: unknown[]) {
      const camId = String(params?.[0] ?? '');
      const leaseId = String(params?.[3] ?? '');
      if (sql.includes('SELECT EXISTS(SELECT 1 FROM camera_view_revision')) {
        return [{ current: camId === CAMERA_A || camId === CAMERA_B }];
      }
      if (sql.includes('UPDATE camera_view_revision')) return [];
      if (sql.includes('UPDATE camera_browser_uplink_frame')) {
        if (
          (camId === CAMERA_A && leaseId === LEASE_A) ||
          (camId === CAMERA_B && leaseId === LEASE_B)
        ) {
          return [[{ lease_id: leaseId }], 1];
        }
        return [[], 0];
      }
      if (sql.includes('AS "leaseActive"') && sql.includes('AS "generations"')) {
        const ownerId = String(params?.[4] ?? '');
        if (camId === CAMERA_A) {
          return [
            {
              externalId: 'CAM-LAPTOP-01',
              status: CameraStatus.ACTIVE,
              type: 'ZONE',
              leaseActive: leaseId === LEASE_A && ownerId === USER_A,
              generations: [
                {
                  generationId: GEN_A,
                  streamSessionId: LEASE_A,
                  hostId: 'ai-host-1',
                  active: true,
                },
              ],
            },
          ];
        }
        if (camId === CAMERA_B) {
          return [
            {
              externalId: 'CAM-LAPTOP-02',
              status: CameraStatus.ACTIVE,
              type: 'ZONE',
              leaseActive: leaseId === LEASE_B && ownerId === USER_B,
              generations: [
                {
                  generationId: GEN_B,
                  streamSessionId: LEASE_B,
                  hostId: 'ai-host-1',
                  active: true,
                },
              ],
            },
          ];
        }
        return [];
      }
      if (sql.includes('FROM camera c')) {
        if (camId === CAMERA_A) {
          return [
            { generationId: GEN_A, streamSessionId: LEASE_A, hostId: 'ai-host-1', active: true },
          ];
        }
        if (camId === CAMERA_B) {
          return [
            { generationId: GEN_B, streamSessionId: LEASE_B, hostId: 'ai-host-1', active: true },
          ];
        }
        return [];
      }
      if (sql.includes('FROM camera_browser_uplink_frame')) {
        const ownerId = String(params?.[4] ?? '');
        if (camId === CAMERA_A && leaseId === LEASE_A && ownerId === USER_A) return [{ ok: 1 }];
        if (camId === CAMERA_B && leaseId === LEASE_B && ownerId === USER_B) return [{ ok: 1 }];
        return [];
      }
      return [];
    },
  } as unknown as DataSource;

  const service = new CameraBrowserContinuousIngestService(
    config,
    auth,
    cameras,
    database,
    () => nowMs,
  );
  const backendServer = createServer();
  service.attachToServer(backendServer);
  await new Promise<void>((resolve) => backendServer.listen(0, '127.0.0.1', resolve));
  const backendPort = (backendServer.address() as AddressInfo).port;
  const wsUrlFor = (camId: string, leaseId: string) =>
    `ws://127.0.0.1:${backendPort}/api/v1/sites/${SITE_ID}/cameras/${camId}/browser-uplink/${leaseId}/stream`;

  const openAuthenticated = async (camId: string, leaseId: string, token: string) => {
    const ws = new WebSocket(wsUrlFor(camId, leaseId), {
      headers: { Origin: 'https://app.smartsite.local' },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'auth', v: 1, token }));
    const reply = parseBrowserContinuousServerMessage(await nextMessage(ws));
    return { ws, reply };
  };

  try {
    // 1. Safety Officer & cross-site Site Manager MUST fail closed FORBIDDEN on browser uplink WSS
    const officerAttempt = await openAuthenticated(CAMERA_A, LEASE_A, 'tok-officer');
    assert.equal(officerAttempt.reply.type, 'error');
    assert.equal(officerAttempt.reply.code, 'FORBIDDEN');
    await new Promise<void>((resolve) => officerAttempt.ws.once('close', () => resolve()));

    const crossSiteAttempt = await openAuthenticated(CAMERA_A, LEASE_A, 'tok-other-site');
    assert.equal(crossSiteAttempt.reply.type, 'error');
    assert.equal(crossSiteAttempt.reply.code, 'FORBIDDEN');
    await new Promise<void>((resolve) => crossSiteAttempt.ws.once('close', () => resolve()));

    // 2. Two laptops on the same site (alongside an RTSP camera on the same site) stream simultaneously
    const laptopA = await openAuthenticated(CAMERA_A, LEASE_A, 'tok-laptop-a');
    assert.equal(laptopA.reply.type, 'ready');
    const laptopB = await openAuthenticated(CAMERA_B, LEASE_B, 'tok-laptop-b');
    assert.equal(laptopB.reply.type, 'ready');

    const sendFrame = (ws: WebSocket, leaseId: string, seq: number, tsMs: number) =>
      ws.send(
        encodeContinuousBrowserFrame(
          {
            v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
            leaseId,
            sequence: seq,
            capturedAt: new Date(tsMs).toISOString(),
            width: 320,
            height: 240,
            contentType: 'image/jpeg',
          },
          jpeg,
        ),
      );

    sendFrame(laptopA.ws, LEASE_A, 1, nowMs);
    sendFrame(laptopB.ws, LEASE_B, 1, nowMs);
    const ackA1 = parseBrowserContinuousServerMessage(await nextMessage(laptopA.ws));
    const ackB1 = parseBrowserContinuousServerMessage(await nextMessage(laptopB.ws));
    assert.equal(ackA1.type, 'ack');
    assert.equal(ackA1.sequence, 1);
    assert.equal(ackB1.type, 'ack');
    assert.equal(ackB1.sequence, 1);

    // 3. Revoking Laptop A mid-stream fails Laptop A closed while Laptop B continues uninterrupted
    userARevoked = true;
    nowMs += 40;
    sendFrame(laptopA.ws, LEASE_A, 2, nowMs);
    const errA = parseBrowserContinuousServerMessage(await nextMessage(laptopA.ws));
    assert.equal(errA.type, 'error');
    assert.equal(errA.code, 'REVOKED');
    await new Promise<void>((resolve) => laptopA.ws.once('close', () => resolve()));

    sendFrame(laptopB.ws, LEASE_B, 2, nowMs);
    const ackB2 = parseBrowserContinuousServerMessage(await nextMessage(laptopB.ws));
    assert.equal(ackB2.type, 'ack');
    assert.equal(ackB2.sequence, 2);

    // 4. Cross-lease spoofing (sending LEASE_A frame on Laptop B socket) fails closed INVALID_FRAME with 0 AI forward
    nowMs += 40;
    sendFrame(laptopB.ws, LEASE_A, 3, nowMs);
    const errB = parseBrowserContinuousServerMessage(await nextMessage(laptopB.ws));
    assert.equal(errB.type, 'error');
    assert.equal(errB.code, 'INVALID_FRAME');
    await new Promise<void>((resolve) => laptopB.ws.once('close', () => resolve()));

    assert.deepEqual(aiSeqsByExternalId.get('CAM-LAPTOP-01'), [1]);
    assert.deepEqual(aiSeqsByExternalId.get('CAM-LAPTOP-02'), [1, 2]);
  } finally {
    service.onModuleDestroy();
    aiWss.close();
    await Promise.all([
      new Promise<void>((resolve) => backendServer.close(() => resolve())),
      new Promise<void>((resolve) => aiServer.close(() => resolve())),
    ]);
  }
});
