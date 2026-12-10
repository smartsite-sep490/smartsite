import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import {
  BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
  BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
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
import {
  CameraBrowserContinuousIngestService,
  type ContinuousIngestFrameStageSample,
  type ContinuousIngestFrameTelemetryObserver,
} from '../src/modules/cameras/camera-browser-continuous-ingest.service.js';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const LEASE_ID = '33333333-3333-4333-8333-333333333333';
const GENERATION_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';
const AUTH_SESSION_ID = '66666666-6666-4666-8666-666666666666';
const SERVICE_TOKEN = 's'.repeat(32);

class FifoPoolSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  public totalAcquires = 0;
  public peakActive = 0;
  public peakWaiters = 0;
  public readonly waitSamplesMs: number[] = [];

  constructor(private readonly maxConcurrent: number) {}

  resetMetrics(): void {
    this.totalAcquires = 0;
    this.peakActive = this.active;
    this.peakWaiters = this.waiters.length;
    this.waitSamplesMs.length = 0;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    this.totalAcquires += 1;
    const enqueueStart = performance.now();
    if (this.active < this.maxConcurrent) {
      this.active += 1;
    } else {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        if (this.waiters.length > this.peakWaiters) {
          this.peakWaiters = this.waiters.length;
        }
      });
    }
    this.waitSamplesMs.push(performance.now() - enqueueStart);
    if (this.active > this.peakActive) {
      this.peakActive = this.active;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next) {
        next();
      } else {
        this.active -= 1;
      }
    }
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

async function makeRealJpeg(width: number, height: number): Promise<Uint8Array> {
  const buf = await sharp({
    create: { width, height, channels: 3, background: { r: 24, g: 120, b: 196 } },
  })
    .jpeg({ quality: 70 })
    .toBuffer();
  return new Uint8Array(buf);
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextMessage(ws: WebSocket, timeoutMs = 4000): Promise<string> {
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

function encodeFrame(
  seq: number,
  tsMs: number,
  jpeg: Uint8Array,
  width = 270,
  height = 480,
): Uint8Array {
  return encodeContinuousBrowserFrame(
    {
      v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
      leaseId: LEASE_ID,
      sequence: seq,
      capturedAt: new Date(tsMs).toISOString(),
      width,
      height,
      contentType: 'image/jpeg',
    },
    jpeg,
  );
}

interface BenchRigOptions {
  dbPoolMax: number;
  authDelayMs: number;
  cameraDelayMs: number;
  leaseDelayMs: number;
  sourceDelayMs: number;
  snapshotDelayMs: number;
  heartbeatDelayMs: number;
  aiDelayAckMs: number;
  stragglerEveryNPhase1?: number;
  stragglerExtraMs?: number;
  telemetry?: ContinuousIngestFrameTelemetryObserver;
  clock?: () => number;
}

async function createBenchRig(opts: BenchRigOptions) {
  const pool = new FifoPoolSemaphore(opts.dbPoolMax);
  const aiReceivedSeqs: number[] = [];
  const aiServer = createServer();
  const aiWss = new WebSocketServer({ noServer: true });
  aiWss.on('headers', (headers: string[]) => {
    headers.push(`X-SmartSite-Worker-Generation: ${GENERATION_ID}`);
  });
  aiServer.on('upgrade', (req, socket, head) => {
    if (req.url !== '/v1/realtime/browser-ingest') {
      socket.destroy();
      return;
    }
    aiWss.handleUpgrade(req, socket, head, (ws) => {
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
                recommendedIntervalMs: BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
              }),
            );
          }
        };
        if (opts.aiDelayAckMs > 0) setTimeout(sendAck, opts.aiDelayAckMs);
        else sendAck();
      });
    });
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  const aiPort = (aiServer.address() as AddressInfo).port;
  const aiOrigin = `http://127.0.0.1:${aiPort}`;

  const state = {
    revoked: false,
    leaseActive: true,
    assignedActive: true,
    assignedGenerationId: GENERATION_ID,
    cameraExternalId: 'CAM-BENCH-01',
    cameraStatus: CameraStatus.ACTIVE as CameraStatus,
    cameraType: 'ZONE' as 'ZONE' | 'GATE',
    nowMs: Date.now(),
    authCalls: 0,
    cameraGetCalls: 0,
    leaseQueryCalls: 0,
    sourceQueryCalls: 0,
    snapshotQueryCalls: 0,
    heartbeatCalls: 0,
    jpegWriteQueries: 0,
    handshakeComplete: false,
    authHook: null as ((callIndex: number) => Promise<void> | void) | null,
    viewHook: null as (() => Promise<void> | void) | null,
  };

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
      return pool.run(async () => {
        state.authCalls += 1;
        const callIndex = state.authCalls;
        if (state.authHook) {
          await state.authHook(callIndex);
        }
        await delay(state.handshakeComplete ? opts.authDelayMs : 0);
        if (state.revoked || tok !== 'valid-user-token') {
          throw new UnauthorizedException();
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
            roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: SITE_ID }],
          },
        };
      });
    },
  } as unknown as AuthService;

  const cameras = {
    async get(siteId: string, cameraId: string) {
      return pool.run(async () => {
        state.cameraGetCalls += 1;
        const extra =
          state.handshakeComplete &&
          opts.stragglerEveryNPhase1 &&
          opts.stragglerExtraMs &&
          state.cameraGetCalls % opts.stragglerEveryNPhase1 === 1
            ? opts.stragglerExtraMs
            : 0;
        await delay((state.handshakeComplete ? opts.cameraDelayMs : 0) + extra);
        return {
          id: cameraId,
          siteId,
          externalId: state.cameraExternalId,
          type: state.cameraType,
          status: state.cameraStatus,
          code: 'B1',
          name: 'Bench Cam',
          configurationVersion: 1,
          createdAt: new Date(),
        };
      });
    },
  } as unknown as CameraConfigurationService;

  const database = {
    async query(sql: string, params?: unknown[]) {
      return pool.run(async () => {
        const hasBinaryParam =
          Array.isArray(params) &&
          params.some((param) => Buffer.isBuffer(param) || param instanceof Uint8Array);
        if (hasBinaryParam || /jpeg_bytes\s*=\s*\$/.test(sql)) {
          state.jpegWriteQueries += 1;
        }
        if (sql.includes('SELECT EXISTS(SELECT 1 FROM camera_view_revision')) {
          return [{ current: true }];
        }
        if (sql.includes('UPDATE camera_view_revision')) {
          if (state.viewHook) {
            await state.viewHook();
          }
          return [];
        }
        if (sql.includes('UPDATE camera_browser_uplink_frame')) {
          state.heartbeatCalls += 1;
          await delay(state.handshakeComplete ? opts.heartbeatDelayMs : 0);
          return state.leaseActive ? [[{ lease_id: LEASE_ID }], 1] : [[], 0];
        }
        // Consolidated continuous-ingest authority snapshot query (Seam 1 & Seam 2)
        if (sql.includes('AS "leaseActive"') && sql.includes('AS "generations"')) {
          state.snapshotQueryCalls += 1;
          const extra =
            state.handshakeComplete &&
            opts.stragglerEveryNPhase1 &&
            opts.stragglerExtraMs &&
            state.snapshotQueryCalls % opts.stragglerEveryNPhase1 === 1
              ? opts.stragglerExtraMs
              : 0;
          await delay((state.handshakeComplete ? opts.snapshotDelayMs : 0) + extra);
          return [
            {
              externalId: state.cameraExternalId,
              status: state.cameraStatus,
              type: state.cameraType,
              leaseActive: state.leaseActive,
              generations: state.assignedActive
                ? [
                    {
                      generationId: state.assignedGenerationId,
                      streamSessionId: LEASE_ID,
                      hostId: 'ai-host-1',
                      active: true,
                    },
                  ]
                : [],
            },
          ];
        }
        // Legacy resolveAssignedPhysicalPreviewSourceState query
        if (sql.includes('FROM camera c')) {
          state.sourceQueryCalls += 1;
          await delay(state.handshakeComplete ? opts.sourceDelayMs : 0);
          return state.assignedActive
            ? [
                {
                  generationId: state.assignedGenerationId,
                  streamSessionId: LEASE_ID,
                  hostId: 'ai-host-1',
                  active: true,
                },
              ]
            : [];
        }
        // Legacy verifyLeaseReadOnly query
        if (sql.includes('FROM camera_browser_uplink_frame')) {
          state.leaseQueryCalls += 1;
          await delay(state.handshakeComplete ? opts.leaseDelayMs : 0);
          return state.leaseActive ? [{ ok: 1 }] : [];
        }
        return [];
      });
    },
  } as unknown as DataSource;

  const service = new CameraBrowserContinuousIngestService(
    config,
    auth,
    cameras,
    database,
    opts.clock ?? (() => state.nowMs),
    undefined,
    undefined,
    opts.telemetry,
  );
  const backendServer = createServer();
  service.attachToServer(backendServer);
  await new Promise<void>((resolve) => backendServer.listen(0, '127.0.0.1', resolve));
  const backendPort = (backendServer.address() as AddressInfo).port;
  const backendWsUrl = `ws://127.0.0.1:${backendPort}/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/browser-uplink/${LEASE_ID}/stream`;

  return {
    pool,
    state,
    service,
    backendWsUrl,
    aiReceivedSeqs,
    async openReadyClient(): Promise<WebSocket> {
      const ws = new WebSocket(backendWsUrl, {
        headers: { Origin: 'https://app.smartsite.local' },
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      ws.send(JSON.stringify({ type: 'auth', v: 1, token: 'valid-user-token' }));
      const ready = JSON.parse(await nextMessage(ws)) as { type: string };
      assert.equal(ready.type, 'ready');
      state.handshakeComplete = true;
      pool.resetMetrics();
      state.authCalls = 0;
      state.cameraGetCalls = 0;
      state.leaseQueryCalls = 0;
      state.sourceQueryCalls = 0;
      state.snapshotQueryCalls = 0;
      state.heartbeatCalls = 0;
      state.jpegWriteQueries = 0;
      return ws;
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

async function runDeterministic30FpsLoad(
  rig: Awaited<ReturnType<typeof createBenchRig>>,
  samples: ContinuousIngestFrameStageSample[],
  durationMs: number,
  jpeg: Uint8Array,
) {
  const client = await rig.openReadyClient();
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
  const ackRtts: number[] = [];
  const ackTimestamps: number[] = [];
  const ackSeqs: number[] = [];
  let terminalError: string | null = null;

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
      if (sentAt !== undefined) ackRtts.push(now - sentAt);
      ackSeqs.push(parsed.sequence);
      ackTimestamps.push(now);
    }
  });

  const startPerf = performance.now();
  let nextFrameIndex = 0;
  const drive30Fps = () => {
    if (stopped || client.readyState !== WebSocket.OPEN) return;
    const nowPerf = performance.now();
    if (nowPerf - startPerf >= durationMs) return;
    const nextFrameDue = startPerf + nextFrameIndex * (1_000 / 30);
    if (nowPerf >= nextFrameDue) {
      nextFrameIndex = Math.floor((nowPerf - startPerf) / (1_000 / 30)) + 1;
      if (inFlight < 3) {
        inFlight += 1;
        const seq = ++nextSeq;
        sentAtBySeq.set(seq, nowPerf);
        client.send(encodeFrame(seq, Date.now(), jpeg));
      }
    }
    const remaining = startPerf + nextFrameIndex * (1_000 / 30) - performance.now();
    if (remaining <= 16) setImmediate(drive30Fps);
    else schedule(Math.max(1, Math.floor(remaining - 15)), drive30Fps);
  };

  drive30Fps();
  await delay(durationMs);
  // Drain remaining in-flight frames briefly for clean telemetry sample accounting
  const drainDeadline = performance.now() + 600;
  while (inFlight > 0 && performance.now() < drainDeadline && terminalError === null) {
    await delay(10);
  }
  stopped = true;
  for (const id of pendingTimers) clearTimeout(id);
  pendingTimers.clear();

  const windowStart = startPerf + 300;
  const windowDurationSec = (durationMs - 300) / 1000;
  const acksInWindow = ackTimestamps.filter(
    (ts) => ts >= windowStart && ts <= startPerf + durationMs,
  ).length;
  const effectiveFps = acksInWindow / windowDurationSec;

  const ackSamples = samples.filter((s) => s.outcome === 'ACK');
  const totalQueries =
    rig.state.authCalls +
    rig.state.cameraGetCalls +
    rig.state.leaseQueryCalls +
    rig.state.sourceQueryCalls +
    rig.state.snapshotQueryCalls +
    rig.state.heartbeatCalls;
  const waitedCount = ackSamples.filter((s) => s.waitedOnPrior).length;

  client.close();
  await new Promise<void>((resolve) => client.once('close', () => resolve()));

  return {
    terminalError,
    ackCount: ackSeqs.length,
    ackSeqs,
    effectiveFps,
    ackRttP50: percentile(ackRtts, 50),
    ackRttP95: percentile(ackRtts, 95),
    phase1P50: percentile(
      ackSamples.map((s) => s.phase1TotalMs),
      50,
    ),
    phase1P95: percentile(
      ackSamples.map((s) => s.phase1TotalMs),
      95,
    ),
    phase2P50: percentile(
      ackSamples.map((s) => s.phase2PostAuthMs),
      50,
    ),
    fifoWaitP50: percentile(
      ackSamples.map((s) => s.fifoWaitMs),
      50,
    ),
    fifoWaitP95: percentile(
      ackSamples.map((s) => s.fifoWaitMs),
      95,
    ),
    fifoRecheckP50: percentile(
      ackSamples.map((s) => s.fifoRecheckTotalMs),
      50,
    ),
    fifoRecheckP95: percentile(
      ackSamples.map((s) => s.fifoRecheckTotalMs),
      95,
    ),
    upstreamAckP50: percentile(
      ackSamples.map((s) => s.upstreamSendToAckMs),
      50,
    ),
    fifoRecheckRate: ackSamples.length > 0 ? waitedCount / ackSamples.length : 0,
    sqlQueriesPerFrame: ackSeqs.length > 0 ? totalQueries / ackSeqs.length : 0,
    authCallsPerFrame: ackSeqs.length > 0 ? rig.state.authCalls / ackSeqs.length : 0,
    snapshotQueries: rig.state.snapshotQueryCalls,
    legacyCameraQueries: rig.state.cameraGetCalls,
    legacyLeaseQueries: rig.state.leaseQueryCalls,
    legacySourceQueries: rig.state.sourceQueryCalls,
    peakConcurrentDbQueries: rig.pool.peakActive,
    peakPoolWaiters: rig.pool.peakWaiters,
    poolWaitP50: percentile(rig.pool.waitSamplesMs, 50),
    poolWaitP95: percentile(rig.pool.waitSamplesMs, 95),
    jpegWriteQueries: rig.state.jpegWriteQueries,
  };
}

test('deterministic 5-connection pool benchmarks S1 (10ms fast DB), S2 (80ms remote DB), and S3 (straggler + fail-closed FIFO wait)', async (t) => {
  const jpeg = await makeRealJpeg(270, 480);

  // S1: Fast DB (10ms) + 5-connection simulated pool + 60ms AI ACK + 3-in-flight
  {
    const samples: ContinuousIngestFrameStageSample[] = [];
    const rig = await createBenchRig({
      dbPoolMax: 5,
      authDelayMs: 10,
      cameraDelayMs: 10,
      leaseDelayMs: 10,
      sourceDelayMs: 10,
      snapshotDelayMs: 10,
      heartbeatDelayMs: 10,
      aiDelayAckMs: 60,
      clock: () => Date.now(),
      telemetry: (s) => samples.push(s),
    });
    try {
      const m = await runDeterministic30FpsLoad(rig, samples, 1_500, jpeg);
      t.diagnostic(
        `BENCH_S1_FAST10MS fps=${m.effectiveFps.toFixed(2)} acks=${m.ackCount} ackP50=${m.ackRttP50.toFixed(1)}ms ackP95=${m.ackRttP95.toFixed(1)}ms phase1P50=${m.phase1P50.toFixed(1)}ms phase1P95=${m.phase1P95.toFixed(1)}ms fifoWaitP95=${m.fifoWaitP95.toFixed(1)}ms fifoRecheckRate=${(m.fifoRecheckRate * 100).toFixed(1)}% sqlPerFrame=${m.sqlQueriesPerFrame.toFixed(2)} authPerFrame=${m.authCallsPerFrame.toFixed(2)} peakPool=${m.peakConcurrentDbQueries} peakWaiters=${m.peakPoolWaiters} poolWaitP95=${m.poolWaitP95.toFixed(1)}ms snapshotCalls=${m.snapshotQueries} legacyCalls=${m.legacyCameraQueries + m.legacyLeaseQueries + m.legacySourceQueries} jpegWrites=${m.jpegWriteQueries}`,
      );
      assert.equal(m.terminalError, null);
      assert.equal(m.jpegWriteQueries, 0);
      assert.ok(m.peakConcurrentDbQueries <= 5, 'Pool semaphore must never exceed 5 connections');
      assert.ok(m.effectiveFps >= 22, `S1 fast DB expected >= 22 fps, got ${m.effectiveFps}`);
      assert.ok(m.authCallsPerFrame >= 2, 'Zero auth cache: >= 2 auth calls per frame');
      for (let i = 0; i < m.ackSeqs.length; i += 1) {
        assert.equal(m.ackSeqs[i], i + 1);
      }
      // Verify telemetry sample leaks zero identifiers or payloads
      for (const s of samples) {
        const keys = Object.keys(s);
        for (const forbidden of ['siteId', 'cameraId', 'leaseId', 'userId', 'sessionId', 'token']) {
          assert.equal(keys.includes(forbidden), false);
        }
      }
    } finally {
      await rig.close();
    }
  }

  // S2: Remote Cloud-DB (80ms) + 5-connection simulated pool + 60ms AI ACK + 3-in-flight
  {
    const samples: ContinuousIngestFrameStageSample[] = [];
    const rig = await createBenchRig({
      dbPoolMax: 5,
      authDelayMs: 80,
      cameraDelayMs: 80,
      leaseDelayMs: 80,
      sourceDelayMs: 80,
      snapshotDelayMs: 80,
      heartbeatDelayMs: 80,
      aiDelayAckMs: 60,
      clock: () => Date.now(),
      telemetry: (s) => samples.push(s),
    });
    try {
      const m = await runDeterministic30FpsLoad(rig, samples, 2_300, jpeg);
      t.diagnostic(
        `BENCH_S2_REMOTE80MS fps=${m.effectiveFps.toFixed(2)} acks=${m.ackCount} ackP50=${m.ackRttP50.toFixed(1)}ms ackP95=${m.ackRttP95.toFixed(1)}ms phase1P50=${m.phase1P50.toFixed(1)}ms phase1P95=${m.phase1P95.toFixed(1)}ms phase2P50=${m.phase2P50.toFixed(1)}ms fifoWaitP50=${m.fifoWaitP50.toFixed(1)}ms fifoWaitP95=${m.fifoWaitP95.toFixed(1)}ms fifoRecheckP95=${m.fifoRecheckP95.toFixed(1)}ms fifoRecheckRate=${(m.fifoRecheckRate * 100).toFixed(1)}% sqlPerFrame=${m.sqlQueriesPerFrame.toFixed(2)} authPerFrame=${m.authCallsPerFrame.toFixed(2)} peakPool=${m.peakConcurrentDbQueries} peakWaiters=${m.peakPoolWaiters} poolWaitP50=${m.poolWaitP50.toFixed(1)}ms poolWaitP95=${m.poolWaitP95.toFixed(1)}ms snapshotCalls=${m.snapshotQueries} legacyCalls=${m.legacyCameraQueries + m.legacyLeaseQueries + m.legacySourceQueries} jpegWrites=${m.jpegWriteQueries}`,
      );
      assert.equal(m.terminalError, null);
      assert.equal(m.jpegWriteQueries, 0);
      assert.ok(m.peakConcurrentDbQueries <= 5, 'Pool semaphore must never exceed 5 connections');
      assert.ok(m.ackCount >= 8);
      assert.ok(m.authCallsPerFrame >= 2);
      for (let i = 0; i < m.ackSeqs.length; i += 1) {
        assert.equal(m.ackSeqs[i], i + 1);
      }
    } finally {
      await rig.close();
    }
  }

  // S3a: Deterministic Straggler (+80ms every 5th frame Phase 1) under 80ms DB + 5-pool
  {
    const samples: ContinuousIngestFrameStageSample[] = [];
    const rig = await createBenchRig({
      dbPoolMax: 5,
      authDelayMs: 80,
      cameraDelayMs: 80,
      leaseDelayMs: 80,
      sourceDelayMs: 80,
      snapshotDelayMs: 80,
      heartbeatDelayMs: 80,
      aiDelayAckMs: 60,
      stragglerEveryNPhase1: 5,
      stragglerExtraMs: 80,
      clock: () => Date.now(),
      telemetry: (s) => samples.push(s),
    });
    try {
      const m = await runDeterministic30FpsLoad(rig, samples, 2_300, jpeg);
      t.diagnostic(
        `BENCH_S3_STRAGGLER fps=${m.effectiveFps.toFixed(2)} acks=${m.ackCount} ackP50=${m.ackRttP50.toFixed(1)}ms ackP95=${m.ackRttP95.toFixed(1)}ms fifoWaitP95=${m.fifoWaitP95.toFixed(1)}ms fifoRecheckP95=${m.fifoRecheckP95.toFixed(1)}ms fifoRecheckRate=${(m.fifoRecheckRate * 100).toFixed(1)}% sqlPerFrame=${m.sqlQueriesPerFrame.toFixed(2)} peakWaiters=${m.peakPoolWaiters} poolWaitP95=${m.poolWaitP95.toFixed(1)}ms jpegWrites=${m.jpegWriteQueries}`,
      );
      assert.equal(m.terminalError, null);
      assert.equal(m.jpegWriteQueries, 0);
      assert.ok(m.peakConcurrentDbQueries <= 5, 'Pool semaphore must never exceed 5 connections');
      assert.ok(
        m.fifoRecheckRate > 0,
        'Deterministic straggler must exercise waitedOnPrior recheck',
      );
      for (let i = 0; i < m.ackSeqs.length; i += 1) {
        assert.equal(m.ackSeqs[i], i + 1);
      }
    } finally {
      await rig.close();
    }
  }

  // S3b: Fail-closed changes while Frame 2 waits on priorSendGate (revoked / lease expired / generation changed)
  for (const scenario of [
    {
      name: 'revoked during FIFO wait',
      expectedCode: 'REVOKED',
      mutate: (s: { revoked: boolean; leaseActive: boolean; assignedGenerationId: string }) => {
        s.revoked = true;
      },
    },
    {
      name: 'lease expired during FIFO wait',
      expectedCode: 'LEASE_EXPIRED',
      mutate: (s: { revoked: boolean; leaseActive: boolean; assignedGenerationId: string }) => {
        s.leaseActive = false;
      },
    },
    {
      name: 'worker generation changed during FIFO wait',
      expectedCode: 'CONTINUOUS_INGEST_UNAVAILABLE',
      mutate: (s: { revoked: boolean; leaseActive: boolean; assignedGenerationId: string }) => {
        s.assignedGenerationId = '99999999-9999-4999-8999-999999999999';
      },
    },
  ]) {
    const samples: ContinuousIngestFrameStageSample[] = [];
    const rig = await createBenchRig({
      dbPoolMax: 5,
      authDelayMs: 0,
      cameraDelayMs: 0,
      leaseDelayMs: 0,
      sourceDelayMs: 0,
      snapshotDelayMs: 0,
      heartbeatDelayMs: 0,
      aiDelayAckMs: 0,
      telemetry: (s) => samples.push(s),
    });
    try {
      const ws = await rig.openReadyClient();
      // Hold Frame 1 AFTER it passes Phase 1 + Phase 2 auth (inside initial view check,
      // before upstream.send/finishSendGate) so Frame 1 forwards cleanly and Frame 2
      // genuinely executes the FIFO recheck branch on wake-up.
      let f1AtViewResolve!: () => void;
      const f1AtView = new Promise<void>((r) => {
        f1AtViewResolve = r;
      });
      let releaseF1!: () => void;
      const holdF1 = new Promise<void>((r) => {
        releaseF1 = r;
      });
      let f2Phase2Resolve!: () => void;
      const f2Phase2Done = new Promise<void>((r) => {
        f2Phase2Resolve = r;
      });
      rig.state.viewHook = async () => {
        rig.state.viewHook = null;
        f1AtViewResolve();
        await holdF1;
      };
      rig.state.authHook = (callIndex) => {
        // Calls 1 & 2 = Frame 1 Phase 1+2; calls 3 & 4 = Frame 2 Phase 1+2
        if (callIndex === 4) {
          f2Phase2Resolve();
        }
      };

      const errors: string[] = [];
      const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
      ws.on('message', (data: Buffer) => {
        const msg = parseBrowserContinuousServerMessage(data.toString('utf8'));
        if (msg.type === 'error') errors.push(msg.code);
      });

      ws.send(encodeFrame(1, rig.state.nowMs, jpeg));
      await f1AtView;
      rig.state.nowMs += 34;
      ws.send(encodeFrame(2, rig.state.nowMs, jpeg));
      await f2Phase2Done;
      await new Promise((r) => setImmediate(r));

      // Mutate authority AFTER Frame 1 & Frame 2 passed Phase 1+2 while Frame 2 waits on priorSendGate
      scenario.mutate(rig.state);
      releaseF1();

      await closed;
      assert.deepEqual(errors, [scenario.expectedCode], scenario.name);
      assert.deepEqual(
        rig.aiReceivedSeqs,
        [1],
        `${scenario.name}: Frame 1 should forward and Frame 2 must be blocked`,
      );
      assert.ok(
        rig.state.authCalls >= 5,
        `${scenario.name}: Frame 2 must execute FIFO recheck auth (got ${rig.state.authCalls})`,
      );
      assert.equal(rig.state.heartbeatCalls, 0, `${scenario.name}: no post-revoke heartbeat`);
      assert.ok(
        samples.some((s) => s.waitedOnPrior && s.outcome === scenario.expectedCode),
        `${scenario.name}: telemetry must observe waitedOnPrior failure outcome`,
      );
    } finally {
      await rig.close();
    }
  }
});

test('optional telemetry observer throwing never alters ACK, error codes, or fail-closed security', async () => {
  const jpeg = await makeRealJpeg(270, 480);
  let observerCalls = 0;
  const rig = await createBenchRig({
    dbPoolMax: 5,
    authDelayMs: 0,
    cameraDelayMs: 0,
    leaseDelayMs: 0,
    sourceDelayMs: 0,
    snapshotDelayMs: 0,
    heartbeatDelayMs: 0,
    aiDelayAckMs: 0,
    telemetry: () => {
      observerCalls += 1;
      throw new Error('simulated telemetry observer failure');
    },
  });
  try {
    const ws = await rig.openReadyClient();
    ws.send(encodeFrame(1, rig.state.nowMs, jpeg));
    const ack1 = parseBrowserContinuousServerMessage(await nextMessage(ws));
    assert.equal(ack1.type, 'ack');
    assert.equal(ack1.sequence, 1);
    assert.equal(observerCalls, 1);

    // Revoke after ACK 1 -> throwing observer still delivers exact REVOKED error and closes socket
    rig.state.revoked = true;
    rig.state.nowMs += 35;
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    ws.send(encodeFrame(2, rig.state.nowMs, jpeg));
    const err2 = parseBrowserContinuousServerMessage(await nextMessage(ws));
    assert.equal(err2.type, 'error');
    assert.equal(err2.code, 'REVOKED');
    await closed;
    assert.equal(observerCalls, 2);
    assert.deepEqual(rig.aiReceivedSeqs, [1]);
  } finally {
    await rig.close();
  }
});
