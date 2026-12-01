import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import {
  BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
  decodeContinuousBrowserFrame,
  encodeContinuousBrowserFrame,
  parseBrowserContinuousServerMessage,
} from '@smartsite/contracts/browser-camera-uplink';
import type { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import type { DataSource } from 'typeorm';
import { WebSocket, WebSocketServer } from 'ws';
import type { BackendEnvironment } from '../src/config/environment.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import type { AuthService } from '../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraBrowserContinuousIngestService } from '../src/modules/cameras/camera-browser-continuous-ingest.service.js';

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

async function createTestRig() {
  const aiReceivedHeaders: Record<string, string | string[] | undefined>[] = [];
  const aiReceivedSeqs: number[] = [];
  let aiDelayAckMs = 0;
  let aiResponseGenerationHeader: string | null = GENERATION_ID;
  let aiClosedSockets = 0;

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
      ws.on('close', () => {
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
                recommendedIntervalMs: 67,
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
    sqlQueries: [] as string[],
    jpegWriteQueries: 0,
    leaseRenewUpdates: 0,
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
      if (state.revoked || tok !== 'valid-user-token') {
        throw new Error('Unauthorized');
      }
      return {
        sessionId: AUTH_SESSION_ID,
        clientType: 'WEB',
        user: {
          id: USER_ID,
          username: 'manager',
          displayName: 'Manager',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: state.role, siteId: SITE_ID }],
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
    async query(sql: string) {
      state.sqlQueries.push(sql);
      if (sql.includes('jpeg_bytes')) {
        state.jpegWriteQueries += 1;
      }
      if (sql.includes('UPDATE camera_browser_uplink_frame')) {
        state.leaseRenewUpdates += 1;
        return state.leaseActive ? [[{ lease_id: LEASE_ID }], 1] : [[], 0];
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
    () => state.nowMs,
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
    backendWsUrl,
    aiReceivedHeaders,
    aiReceivedSeqs,
    getAiClosedSockets: () => aiClosedSockets,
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

    // 6. Strict 1-in-flight backpressure: sending 2nd frame before 1st ack returns RATE_LIMITED
    rig.setAiDelayAckMs(80);
    {
      const ws = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws)).type, 'ready');

      const f1 = encodeContinuousBrowserFrame(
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
      const f2 = encodeContinuousBrowserFrame(
        {
          v: 1,
          leaseId: LEASE_ID,
          sequence: 2,
          capturedAt: new Date(rig.state.nowMs + 10).toISOString(),
          width: 320,
          height: 240,
          contentType: 'image/jpeg',
        },
        jpeg,
      );
      ws.send(f1);
      ws.send(f2);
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

    // 5. Concurrent second stream for same camera is rejected with 409, and onModuleDestroy closes active sockets
    {
      const ws1 = new WebSocket(rig.backendWsUrl);
      await new Promise<void>((resolve) => ws1.once('open', resolve));
      ws1.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      assert.equal(parseBrowserContinuousServerMessage(await nextMessage(ws1)).type, 'ready');

      await assert.rejects(
        () =>
          new Promise<void>((resolve, reject) => {
            const ws2 = new WebSocket(rig.backendWsUrl);
            ws2.once('open', () => resolve());
            ws2.once('error', reject);
          }),
      );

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
