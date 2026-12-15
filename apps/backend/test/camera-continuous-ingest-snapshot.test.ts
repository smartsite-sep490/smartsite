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
import { UnauthorizedException } from '@nestjs/common';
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
import {
  verifyContinuousIngestCameraSnapshot,
  type ActiveCameraUpstreamSource,
  type ContinuousIngestCameraSnapshotInput,
} from '../src/modules/cameras/camera-assigned-preview-source.js';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const LEASE_ID = '33333333-3333-4333-8333-333333333333';
const GENERATION_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';
const SESSION_ID = '66666666-6666-4666-8666-666666666666';
const HOST_ID = 'ai-host-1';
const ORIGIN = 'http://127.0.0.1:18901';
const EXTERNAL_ID = 'CAM-SNAP-01';

function makeConfig(hostsOverride?: unknown): ConfigService<BackendEnvironment, true> {
  return {
    get(key: string) {
      if (key === 'NODE_ENV') return 'test';
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') {
        return JSON.stringify(
          hostsOverride ?? [{ id: HOST_ID, label: 'Host 1', origin: ORIGIN, siteIds: [SITE_ID] }],
        );
      }
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;
}

function baseInput(
  override: Partial<ContinuousIngestCameraSnapshotInput> = {},
): ContinuousIngestCameraSnapshotInput {
  const expectedSource: ActiveCameraUpstreamSource = {
    kind: 'ASSIGNED',
    assignment: {
      hostId: HOST_ID,
      origin: ORIGIN,
      generationId: GENERATION_ID,
      streamSessionId: LEASE_ID,
    },
  };
  return {
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    expectedCameraExternalId: EXTERNAL_ID,
    leaseId: LEASE_ID,
    ownerUserId: USER_ID,
    ownerSessionId: SESSION_ID,
    nowMs: 1_700_000_000_000,
    expectedSource,
    ...override,
  };
}

function validRow(override: Record<string, unknown> = {}) {
  return {
    externalId: EXTERNAL_ID,
    status: 'ACTIVE',
    type: 'ZONE',
    leaseActive: true,
    generations: [
      {
        generationId: GENERATION_ID,
        streamSessionId: LEASE_ID,
        hostId: HOST_ID,
        active: true,
      },
    ],
    ...override,
  };
}

test('verifyContinuousIngestCameraSnapshot executes 1 read-only SQL query and preserves exact error precedence', async () => {
  const config = makeConfig();

  // 1. Happy path -> OK with exactly 1 SQL query and normalized params
  {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const db = {
      async query(sql: string, params?: unknown[]) {
        calls.push({ sql, params });
        return [validRow()];
      },
    } as Pick<DataSource, 'query'>;

    const result = await verifyContinuousIngestCameraSnapshot(
      config,
      db,
      baseInput({
        siteId: SITE_ID.toUpperCase(),
        cameraId: CAMERA_ID.toUpperCase(),
        leaseId: LEASE_ID.toUpperCase(),
        ownerUserId: USER_ID.toUpperCase(),
        ownerSessionId: SESSION_ID.toUpperCase(),
      }),
    );
    assert.deepEqual(result, { status: 'OK' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.params?.length, 8);
    assert.equal(calls[0]!.params?.[0], CAMERA_ID);
    assert.equal(calls[0]!.params?.[1], SITE_ID);
    assert.ok(calls[0]!.params?.[2] instanceof Date);
    assert.equal((calls[0]!.params?.[2] as Date).getTime(), 1_700_000_000_000);
    assert.equal(calls[0]!.params?.[3], LEASE_ID);
    assert.equal(calls[0]!.params?.[4], USER_ID);
    assert.equal(calls[0]!.params?.[5], SESSION_ID);
    assert.equal(calls[0]!.params?.[6], EXTERNAL_ID);
    assert.ok(calls[0]!.params?.[7] instanceof Date);
  }

  // 2. Camera missing / INACTIVE / GATE -> CAMERA_UNAVAILABLE (wins over externalId/lease/source)
  for (const rows of [
    [],
    [validRow({ status: 'INACTIVE', externalId: 'CHANGED', leaseActive: false, generations: [] })],
    [validRow({ type: 'GATE', externalId: 'CHANGED', leaseActive: false, generations: [] })],
  ]) {
    const db = {
      async query() {
        return rows;
      },
    } as unknown as Pick<DataSource, 'query'>;
    assert.deepEqual(await verifyContinuousIngestCameraSnapshot(config, db, baseInput()), {
      status: 'CAMERA_UNAVAILABLE',
    });
  }

  // 3. Camera externalId changed -> CAMERA_EXTERNAL_ID_CHANGED (wins over lease/source failure)
  {
    const db = {
      async query() {
        return [validRow({ externalId: 'CAM-OTHER', leaseActive: false, generations: [] })];
      },
    } as unknown as Pick<DataSource, 'query'>;
    assert.deepEqual(await verifyContinuousIngestCameraSnapshot(config, db, baseInput()), {
      status: 'CAMERA_EXTERNAL_ID_CHANGED',
    });
  }

  // 4. Lease inactive -> LEASE_EXPIRED (wins over source failure)
  {
    const db = {
      async query() {
        return [validRow({ leaseActive: false, generations: [] })];
      },
    } as unknown as Pick<DataSource, 'query'>;
    assert.deepEqual(await verifyContinuousIngestCameraSnapshot(config, db, baseInput()), {
      status: 'LEASE_EXPIRED',
    });
  }

  // 5. Source unavailable cases: STATIC expectedSource, 0 generations, 2 ambiguous generations,
  //    inactive generation, unconfigured host, mismatched origin/generationId/streamSessionId
  for (const [label, rows, override, hostsOverride] of [
    [
      'STATIC expectedSource',
      [validRow()],
      { expectedSource: { kind: 'STATIC' as const, origin: ORIGIN } },
      undefined,
    ],
    ['no generations', [validRow({ generations: [] })], {}, undefined],
    ['null generations', [validRow({ generations: null })], {}, undefined],
    [
      'mismatched streamSessionId',
      [
        validRow({
          generations: [
            {
              generationId: GENERATION_ID,
              streamSessionId: '99999999-9999-4999-8999-999999999999',
              hostId: HOST_ID,
              active: true,
            },
          ],
        }),
      ],
      {},
      undefined,
    ],
    [
      'ambiguous 2 generations (LIMIT 2)',
      [
        validRow({
          generations: [
            {
              generationId: GENERATION_ID,
              streamSessionId: LEASE_ID,
              hostId: HOST_ID,
              active: true,
            },
            {
              generationId: '77777777-7777-4777-8777-777777777777',
              streamSessionId: LEASE_ID,
              hostId: HOST_ID,
              active: false,
            },
          ],
        }),
      ],
      {},
      undefined,
    ],
    [
      'inactive generation',
      [
        validRow({
          generations: [
            {
              generationId: GENERATION_ID,
              streamSessionId: LEASE_ID,
              hostId: HOST_ID,
              active: false,
            },
          ],
        }),
      ],
      {},
      undefined,
    ],
    ['unconfigured host', [validRow()], {}, []],
    [
      'mismatched generationId',
      [
        validRow({
          generations: [
            {
              generationId: '88888888-8888-4888-8888-888888888888',
              streamSessionId: LEASE_ID,
              hostId: HOST_ID,
              active: true,
            },
          ],
        }),
      ],
      {},
      undefined,
    ],
    [
      'mismatched origin',
      [validRow()],
      {
        expectedSource: {
          kind: 'ASSIGNED' as const,
          assignment: {
            hostId: HOST_ID,
            origin: 'http://127.0.0.1:19999',
            generationId: GENERATION_ID,
            streamSessionId: LEASE_ID,
          },
        },
      },
      undefined,
    ],
  ] as const) {
    const db = {
      async query() {
        return rows;
      },
    } as unknown as Pick<DataSource, 'query'>;
    assert.deepEqual(
      await verifyContinuousIngestCameraSnapshot(
        makeConfig(hostsOverride),
        db,
        baseInput(override),
      ),
      { status: 'SOURCE_UNAVAILABLE' },
      label,
    );
  }

  // 6. Fail-closed UNAVAILABLE on missing DB, invalid UUID/nowMs/externalId, or DB throw (0 queries on bad inputs)
  {
    let calls = 0;
    const db = {
      async query() {
        calls += 1;
        return [validRow()];
      },
    } as unknown as Pick<DataSource, 'query'>;
    assert.deepEqual(await verifyContinuousIngestCameraSnapshot(config, undefined, baseInput()), {
      status: 'UNAVAILABLE',
    });
    for (const bad of [
      { siteId: 'not-a-uuid' },
      { cameraId: 'not-a-uuid' },
      { leaseId: 'not-a-uuid' },
      { ownerUserId: 'not-a-uuid' },
      { ownerSessionId: 'not-a-uuid' },
      { expectedCameraExternalId: '' },
      { nowMs: Number.NaN },
      { nowMs: 1e20 },
    ]) {
      assert.deepEqual(await verifyContinuousIngestCameraSnapshot(config, db, baseInput(bad)), {
        status: 'UNAVAILABLE',
      });
    }
    assert.equal(calls, 0);

    for (const malformedReturn of [null, {}, [null]]) {
      const weirdDb = {
        async query() {
          return malformedReturn;
        },
      } as unknown as Pick<DataSource, 'query'>;
      assert.deepEqual(await verifyContinuousIngestCameraSnapshot(config, weirdDb, baseInput()), {
        status: 'UNAVAILABLE',
      });
    }

    const throwingDb = {
      async query() {
        throw new Error('PG connection lost');
      },
    } as unknown as Pick<DataSource, 'query'>;
    assert.deepEqual(await verifyContinuousIngestCameraSnapshot(config, throwingDb, baseInput()), {
      status: 'UNAVAILABLE',
    });
  }
});

test('CameraBrowserContinuousIngestService Phase 1 and FIFO recheck enforce exact consolidated snapshot error precedence with 0 cameras.get calls per frame', async () => {
  const jpeg = new Uint8Array(
    await sharp({
      create: { width: 270, height: 480, channels: 3, background: { r: 10, g: 80, b: 140 } },
    })
      .jpeg({ quality: 70 })
      .toBuffer(),
  );

  const aiReceivedSeqs: number[] = [];
  const aiServer = createServer();
  const aiWss = new WebSocketServer({ noServer: true });
  aiWss.on('headers', (headers: string[]) => {
    headers.push(`X-SmartSite-Worker-Generation: ${GENERATION_ID}`);
  });
  aiServer.on('upgrade', (req, socket, head) => {
    aiWss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data: Buffer) => {
        const decoded = decodeContinuousBrowserFrame(new Uint8Array(data));
        aiReceivedSeqs.push(decoded.header.sequence);
        ws.send(
          JSON.stringify({
            type: 'ack',
            v: 1,
            sequence: decoded.header.sequence,
            receivedAt: new Date().toISOString(),
            recommendedIntervalMs: 33,
          }),
        );
      });
    });
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  const aiOrigin = `http://127.0.0.1:${(aiServer.address() as AddressInfo).port}`;

  const state = {
    nowMs: Date.now(),
    revoked: false,
    cameraStatus: CameraStatus.ACTIVE as CameraStatus,
    cameraType: 'ZONE' as 'ZONE' | 'GATE',
    cameraExternalId: EXTERNAL_ID,
    cameraMissing: false,
    leaseActive: true,
    assignedActive: true,
    cameraGetCalls: 0,
    snapshotCalls: 0,
    legacyLeaseCalls: 0,
    legacySourceCalls: 0,
    authCalls: 0,
    authHook: null as ((callIndex: number) => Promise<void> | void) | null,
    viewHook: null as (() => Promise<void> | void) | null,
  };

  const config = {
    get(key: string) {
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return true;
      if (key === 'CORS_ORIGINS') return ['https://app.smartsite.local'];
      if (key === 'NODE_ENV') return 'test';
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return 's'.repeat(32);
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return {};
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') {
        return JSON.stringify([
          { id: HOST_ID, label: 'Host 1', origin: aiOrigin, siteIds: [SITE_ID] },
        ]);
      }
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  const auth = {
    async authenticate(tok: string) {
      state.authCalls += 1;
      if (state.authHook) await state.authHook(state.authCalls);
      if (state.revoked || tok !== 'valid-user-token') throw new UnauthorizedException();
      return {
        sessionId: SESSION_ID,
        clientType: 'WEB',
        user: {
          id: USER_ID,
          username: 'mgr',
          displayName: 'Mgr',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: SITE_ID }],
        },
      };
    },
  } as unknown as AuthService;

  const cameras = {
    async get(siteId: string, cameraId: string) {
      state.cameraGetCalls += 1;
      return {
        id: cameraId,
        siteId,
        externalId: EXTERNAL_ID,
        type: 'ZONE',
        status: CameraStatus.ACTIVE,
        code: 'C1',
        name: 'Cam',
        configurationVersion: 1,
        createdAt: new Date(),
      };
    },
  } as unknown as CameraConfigurationService;

  const database = {
    async query(sql: string) {
      if (sql.includes('SELECT EXISTS(SELECT 1 FROM camera_view_revision')) {
        return [{ current: true }];
      }
      if (sql.includes('UPDATE camera_view_revision')) {
        if (state.viewHook) await state.viewHook();
        return [];
      }
      if (sql.includes('UPDATE camera_browser_uplink_frame')) {
        return state.leaseActive ? [[{ lease_id: LEASE_ID }], 1] : [[], 0];
      }
      if (sql.includes('AS "leaseActive"') && sql.includes('AS "generations"')) {
        state.snapshotCalls += 1;
        if (state.cameraMissing) return [];
        return [
          {
            externalId: state.cameraExternalId,
            status: state.cameraStatus,
            type: state.cameraType,
            leaseActive: state.leaseActive,
            generations: state.assignedActive
              ? [
                  {
                    generationId: GENERATION_ID,
                    streamSessionId: LEASE_ID,
                    hostId: HOST_ID,
                    active: true,
                  },
                ]
              : [],
          },
        ];
      }
      if (sql.includes('FROM camera c')) {
        state.legacySourceCalls += 1;
        return [
          {
            generationId: GENERATION_ID,
            streamSessionId: LEASE_ID,
            hostId: HOST_ID,
            active: true,
          },
        ];
      }
      if (sql.includes('FROM camera_browser_uplink_frame')) {
        state.legacyLeaseCalls += 1;
        return [{ ok: 1 }];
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
  const wsUrl = `ws://127.0.0.1:${(backendServer.address() as AddressInfo).port}/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/browser-uplink/${LEASE_ID}/stream`;

  const nextMsg = (ws: WebSocket) =>
    new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 3000);
      ws.once('message', (d: Buffer) => {
        clearTimeout(t);
        resolve(d.toString('utf8'));
      });
    });

  const openReady = async () => {
    state.revoked = false;
    state.cameraStatus = CameraStatus.ACTIVE;
    state.cameraType = 'ZONE';
    state.cameraExternalId = EXTERNAL_ID;
    state.cameraMissing = false;
    state.leaseActive = true;
    state.assignedActive = true;
    state.authHook = null;
    state.viewHook = null;
    const ws = new WebSocket(wsUrl, { headers: { Origin: 'https://app.smartsite.local' } });
    await new Promise<void>((r, j) => {
      ws.once('open', r);
      ws.once('error', j);
    });
    ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
    assert.equal(JSON.parse(await nextMsg(ws)).type, 'ready');
    return ws;
  };

  const makeFrame = (seq: number) =>
    encodeContinuousBrowserFrame(
      {
        v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
        leaseId: LEASE_ID,
        sequence: seq,
        capturedAt: new Date(state.nowMs).toISOString(),
        width: 270,
        height: 480,
        contentType: 'image/jpeg',
      },
      jpeg,
    );

  try {
    // Steady frame uses 1 consolidated snapshot + 2 auth calls, 0 cameras.get, 0 legacy lease/source calls
    {
      const ws = await openReady();
      const camBefore = state.cameraGetCalls;
      const snapBefore = state.snapshotCalls;
      const legLeaseBefore = state.legacyLeaseCalls;
      const legSourceBefore = state.legacySourceCalls;
      const authBefore = state.authCalls;

      ws.send(makeFrame(1));
      const ack = parseBrowserContinuousServerMessage(await nextMsg(ws));
      assert.equal(ack.type, 'ack');
      assert.equal(state.cameraGetCalls - camBefore, 0);
      assert.equal(state.snapshotCalls - snapBefore, 1);
      assert.equal(state.legacyLeaseCalls - legLeaseBefore, 0);
      assert.equal(state.legacySourceCalls - legSourceBefore, 0);
      assert.equal(state.authCalls - authBefore, 2);

      ws.close();
      await new Promise<void>((r) => ws.once('close', () => r()));
    }

    // Phase 1 error precedence matrix (concurrent failures resolve in exact original order)
    for (const scenario of [
      {
        name: 'auth REVOKED wins over camera+lease+source failures',
        code: 'REVOKED',
        mutate: () => {
          state.revoked = true;
          state.cameraStatus = CameraStatus.INACTIVE;
          state.leaseActive = false;
          state.assignedActive = false;
        },
      },
      {
        name: 'camera INACTIVE -> UNAVAILABLE wins over externalId+lease+source',
        code: 'UNAVAILABLE',
        mutate: () => {
          state.cameraStatus = CameraStatus.INACTIVE;
          state.cameraExternalId = 'CHANGED';
          state.leaseActive = false;
          state.assignedActive = false;
        },
      },
      {
        name: 'camera GATE -> UNAVAILABLE wins over externalId+lease+source',
        code: 'UNAVAILABLE',
        mutate: () => {
          state.cameraType = 'GATE';
          state.cameraExternalId = 'CHANGED';
          state.leaseActive = false;
        },
      },
      {
        name: 'camera externalId changed -> REVOKED wins over lease+source',
        code: 'REVOKED',
        mutate: () => {
          state.cameraExternalId = 'CHANGED';
          state.leaseActive = false;
          state.assignedActive = false;
        },
      },
      {
        name: 'lease expired -> LEASE_EXPIRED wins over source unavailable',
        code: 'LEASE_EXPIRED',
        mutate: () => {
          state.leaseActive = false;
          state.assignedActive = false;
        },
      },
      {
        name: 'source unavailable -> CONTINUOUS_INGEST_UNAVAILABLE',
        code: 'CONTINUOUS_INGEST_UNAVAILABLE',
        mutate: () => {
          state.assignedActive = false;
        },
      },
    ]) {
      const ws = await openReady();
      const seqBefore = aiReceivedSeqs.length;
      const closed = new Promise<void>((r) => ws.once('close', () => r()));
      scenario.mutate();
      ws.send(makeFrame(1));
      const err = parseBrowserContinuousServerMessage(await nextMsg(ws));
      assert.equal(err.type, 'error', scenario.name);
      assert.equal(err.code, scenario.code, scenario.name);
      await closed;
      assert.equal(aiReceivedSeqs.length, seqBefore, `${scenario.name}: must not forward frame`);
    }

    // FIFO recheck catches camera INACTIVE, externalId change, and concurrent auth REVOKED precedence
    // by holding Frame 1 after Phase 2 auth so Frame 1 forwards and Frame 2 genuinely executes FIFO recheck.
    for (const fifoCase of [
      {
        name: 'FIFO camera INACTIVE -> UNAVAILABLE',
        code: 'UNAVAILABLE',
        mutate: () => {
          state.cameraStatus = CameraStatus.INACTIVE;
        },
      },
      {
        name: 'FIFO externalId changed -> REVOKED',
        code: 'REVOKED',
        mutate: () => {
          state.cameraExternalId = 'CHANGED-MID-FIFO';
        },
      },
      {
        name: 'FIFO auth REVOKED wins over camera INACTIVE + lease expired',
        code: 'REVOKED',
        mutate: () => {
          state.revoked = true;
          state.cameraStatus = CameraStatus.INACTIVE;
          state.leaseActive = false;
        },
      },
    ]) {
      const ws = await openReady();
      const callsAtReady = state.authCalls;
      const snapAtReady = state.snapshotCalls;
      const seqBefore = aiReceivedSeqs.length;
      let f1AtViewResolve!: () => void;
      const f1AtView = new Promise<void>((r) => {
        f1AtViewResolve = r;
      });
      let releaseF1!: () => void;
      const holdF1 = new Promise<void>((r) => {
        releaseF1 = r;
      });
      let f2Phase2DoneResolve!: () => void;
      const f2Phase2Done = new Promise<void>((r) => {
        f2Phase2DoneResolve = r;
      });
      state.viewHook = async () => {
        state.viewHook = null;
        f1AtViewResolve();
        await holdF1;
      };
      state.authHook = (callIdx) => {
        if (callIdx === callsAtReady + 4) {
          f2Phase2DoneResolve();
        }
      };

      const errors: string[] = [];
      const closed = new Promise<void>((r) => ws.once('close', () => r()));
      ws.on('message', (d: Buffer) => {
        const m = parseBrowserContinuousServerMessage(d.toString('utf8'));
        if (m.type === 'error') errors.push(m.code);
      });

      ws.send(makeFrame(1));
      await f1AtView;
      state.nowMs += 40;
      ws.send(makeFrame(2));
      await f2Phase2Done;
      await new Promise((r) => setImmediate(r));

      fifoCase.mutate();
      releaseF1();

      await closed;
      assert.deepEqual(errors, [fifoCase.code], fifoCase.name);
      assert.deepEqual(aiReceivedSeqs.slice(seqBefore), [1], fifoCase.name);
      assert.ok(state.authCalls >= callsAtReady + 5, fifoCase.name);
      assert.ok(state.snapshotCalls >= snapAtReady + 3, fifoCase.name);
    }
  } finally {
    service.onModuleDestroy();
    aiWss.close();
    await Promise.all([
      new Promise<void>((r) => backendServer.close(() => r())),
      new Promise<void>((r) => aiServer.close(() => r())),
    ]);
  }
});
