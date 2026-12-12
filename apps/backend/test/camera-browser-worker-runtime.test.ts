import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, QueryRunner } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import { BrowserWorkerOwnershipUncertainError } from '../src/modules/cameras/browser-worker-host.js';
import type { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import {
  BROWSER_DISPATCH_GENERATION_TTL_MS,
  BROWSER_DISPATCH_LOCK_SQL,
} from '../src/modules/cameras/camera-browser-worker-dispatch.js';
import {
  CameraBrowserWorkerRuntime,
  type BrowserWorkerHostFactory,
  type BrowserWorkerSupervisorCameraConfig,
  type BrowserWorkerSupervisorFactory,
} from '../src/modules/cameras/camera-browser-worker-runtime.js';
import type { OwnedWorker } from '../src/scripts/camera-worker-supervisor.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '11111111-1111-4111-8111-222222222222';
const CAM_1 = '22222222-2222-4222-8222-222222222201';
const CAM_2 = '22222222-2222-4222-8222-222222222202';
const CAM_3 = '22222222-2222-4222-8222-222222222203';
const CAM_4 = '22222222-2222-4222-8222-222222222204';
const CAM_5 = '22222222-2222-4222-8222-222222222205';
const CAM_STATIC = '22222222-2222-4222-8222-222222222206';
const LEASE_1 = '33333333-3333-4333-8333-333333333301';
const LEASE_2 = '33333333-3333-4333-8333-333333333302';
const GEN_OLD = '44444444-4444-4444-8444-444444444400';
const GEN_1 = '44444444-4444-4444-8444-444444444401';
const GEN_2 = '44444444-4444-4444-8444-444444444402';
const SERVICE_TOKEN = 'automatic-browser-dispatch-service-token-123456';

interface MockCandidate {
  siteId: string;
  cameraId: string;
  cameraExternalId: string;
  leaseId: string;
}

interface MockOwnerGeneration {
  id: string;
  streamSessionId: string;
  revoked: boolean;
  readerDigest: string | null;
  browserHostId: string | null;
  physicalHostId: string | null;
}

function createRuntimeHarness(sessionGenerations = false) {
  const nowMs = Date.parse('2026-11-30T11:00:00.000Z');
  const state = {
    nowMs,
    nodeEnv: 'development' as 'development' | 'test' | 'production',
    uplinkEnabled: true,
    sourceApplyEnabled: true,
    serviceToken: SERVICE_TOKEN as string | undefined,
    previewSources: {} as Record<string, string>,
    sourceHostsRaw: JSON.stringify([
      { id: 'host-a', label: 'Host A', siteIds: [SITE_A], origin: 'https://host-a.example' },
      { id: 'host-a2', label: 'Host A2', siteIds: [SITE_A], origin: 'https://host-a2.example' },
    ]) as string | undefined,
    candidates: [] as MockCandidate[],
    configurationReady: true,
    authorizedLeases: new Map<string, { cameraExternalId: string; leaseId: string }>(),
    ownerGenerations: new Map<string, MockOwnerGeneration[]>(),
    lockAcquirable: new Map<string, boolean>(),
    heldLocks: new Set<string>(),
    lockAcquireAttempts: [] as string[],
    lockUnlockCalls: [] as string[],
    runnerReleases: 0,
    runnerStartsTx: 0,
    queries: [] as Array<{ sql: string; params: unknown[] }>,
    clearedReaderDigests: [] as Array<{
      cameraId: string;
      siteId: string;
      leaseId: string;
      digest: string;
    }>,
    revokedGenerations: [] as Array<{ cameraId: string; generationId: string }>,
    supervisorCalls: [] as BrowserWorkerSupervisorCameraConfig[],
    claimCalls: [] as Array<{ siteId: string; cameraId: string; leaseId: string; skip: boolean }>,
    releaseCalls: [] as Array<{ siteId: string; cameraId: string; leaseId: string }>,
    hostCalls: [] as Array<{
      origin: string;
      action: 'start' | 'stop' | 'status';
      siteId: string;
      cameraId: string;
      generationId: string;
    }>,
    events: [] as string[],
    hostStartBehavior: new Map<string, 'OK' | 'STOPPED_ERROR' | 'UNCERTAIN_ERROR'>(),
    hostStartHook: undefined as undefined | ((cameraId: string, origin: string) => Promise<void>),
    hostStateHook: undefined as
      | undefined
      | ((cameraId: string, generationId: string) => Promise<'RUNNING' | 'STOPPED' | undefined>),
    hostStopFails: new Set<string>(),
    retireFails: new Set<string>(),
    issueFails: new Set<string>(),
    hostStateReplies: new Map<string, 'RUNNING' | 'STOPPED' | 'ERROR'>(),
    warnings: [] as unknown[],
    queryHook: undefined as undefined | ((sql: string) => Promise<void>),
    missingFreshFrame: new Set<string>(),
  };

  const genCounterByCamera = new Map<string, number>();

  const config = {
    get(key: keyof BackendEnvironment) {
      if (key === 'NODE_ENV') return state.nodeEnv;
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.uplinkEnabled;
      if (key === 'SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED') return sessionGenerations;
      if (key === 'SMARTSITE_AI_SOURCE_APPLY_ENABLED') return state.sourceApplyEnabled;
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return state.serviceToken;
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return state.previewSources;
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') return state.sourceHostsRaw;
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  async function runQuery(sql: string, params: unknown[] = []) {
    state.queries.push({ sql, params });
    await state.queryHook?.(sql);
    if (sql.includes('pg_try_advisory_lock')) {
      assert.equal(sql.includes(BROWSER_DISPATCH_LOCK_SQL), true);
      assert.equal(sql.includes(':source-apply'), false);
      const cameraId = String(params[0]);
      state.lockAcquireAttempts.push(cameraId);
      const allowed = state.lockAcquirable.get(cameraId) ?? true;
      if (!allowed || state.heldLocks.has(cameraId)) return [{ acquired: false }];
      state.heldLocks.add(cameraId);
      state.events.push(`lock:acquire:${cameraId}`);
      return [{ acquired: true }];
    }
    if (sql.includes('pg_advisory_unlock')) {
      assert.equal(sql.includes(BROWSER_DISPATCH_LOCK_SQL), true);
      const cameraId = String(params[0]);
      state.lockUnlockCalls.push(cameraId);
      state.heldLocks.delete(cameraId);
      state.events.push(`lock:unlock:${cameraId}`);
      return [{ pg_advisory_unlock: true }];
    }
    if (sql.includes('FROM camera_browser_uplink_frame f') && sql.includes('ANY($1::uuid[])')) {
      assert.equal(sql.includes('jpeg_bytes'), false, 'Metadata query must not read jpeg_bytes');
      assert.equal(sql.includes('LIMIT'), true, 'Metadata query must be bounded with LIMIT');
      const allowedSites = new Set((params[0] as string[]).map((s) => s.toLowerCase()));
      const limit = Number(params[2] ?? 16);
      return state.candidates
        .filter((c) => allowedSites.has(c.siteId.toLowerCase()))
        .slice(0, limit);
    }
    if (sql.includes('FROM camera_browser_uplink_frame f') && sql.includes('f.camera_id = $1')) {
      assert.equal(sql.includes('jpeg_bytes'), false, 'Auth check query must not read jpeg_bytes');
      const cameraId = String(params[0]);
      if (sql.includes('f.sequence > 0') && state.missingFreshFrame.has(cameraId)) return [];
      const authLease = state.authorizedLeases.get(cameraId);
      return authLease ? [authLease] : [];
    }
    if (sql.includes('FROM camera_worker_generation g')) {
      const cameraId = String(params[0]);
      return state.ownerGenerations.get(cameraId) ?? [];
    }
    if (
      sql.includes('UPDATE camera_browser_uplink_frame') &&
      sql.includes('reader_secret_sha256')
    ) {
      const cameraId = String(params[0]);
      const siteId = String(params[1]);
      const leaseId = String(params[2]);
      const digest = String(params[3]);
      state.clearedReaderDigests.push({ cameraId, siteId, leaseId, digest });
      state.events.push(`clear-digest:${leaseId}`);
      return [];
    }
    return [];
  }

  const database = {
    query: runQuery,
    createQueryRunner(): QueryRunner {
      const client = Object.assign(new EventEmitter(), { processID: 42 });
      return {
        databaseConnection: client,
        async connect() {},
        async startTransaction() {
          state.runnerStartsTx += 1;
        },
        query: (sql: string, params: unknown[] = []) =>
          sql.includes('pg_backend_pid()') ? Promise.resolve([{ pid: 42 }]) : runQuery(sql, params),
        async release() {
          state.runnerReleases += 1;
        },
      } as unknown as QueryRunner;
    },
  } as unknown as DataSource;

  const capture = {
    async findAssignableBrowserLease(siteId: string, cameraId: string) {
      const match = state.candidates.find((c) => c.siteId === siteId && c.cameraId === cameraId);
      if (!match || Object.hasOwn(state.previewSources, match.cameraExternalId)) return null;
      return match;
    },
    async claimBrowserFrameReader(
      siteId: string,
      cameraId: string,
      leaseId: string,
      secret: string,
      skip = false,
    ) {
      assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
      state.claimCalls.push({ siteId, cameraId, leaseId, skip });
      state.events.push(`claim:skip=${skip}`);
      return state.authorizedLeases.get(cameraId)?.leaseId === leaseId;
    },
    async releaseBrowserFrameReader(
      siteId: string,
      cameraId: string,
      leaseId: string,
      secret: string,
    ) {
      assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
      state.releaseCalls.push({ siteId, cameraId, leaseId });
      state.events.push(`release-reader:${cameraId}`);
    },
  } as unknown as CameraBrowserUplinkService;

  const createHost: BrowserWorkerHostFactory = (origin, token) => {
    assert.equal(token, state.serviceToken);
    return {
      async start(input) {
        state.hostCalls.push({
          origin,
          action: 'start',
          siteId: input.siteId,
          cameraId: input.cameraId,
          generationId: input.generation.workerGenerationId,
        });
        state.events.push(`host:start:${origin}:${input.generation.workerGenerationId}`);
        await state.hostStartHook?.(input.cameraId, origin);
        const mode = state.hostStartBehavior.get(input.cameraId) ?? 'OK';
        if (mode === 'UNCERTAIN_ERROR') {
          throw new BrowserWorkerOwnershipUncertainError();
        }
        if (mode === 'STOPPED_ERROR') {
          throw new Error('Browser worker start failed; worker stopped');
        }
      },
      async stop(siteId, cameraId, generationId) {
        state.hostCalls.push({ origin, action: 'stop', siteId, cameraId, generationId });
        state.events.push(`host:stop:${origin}:${generationId}`);
        if (state.hostStopFails.has(cameraId) || state.hostStopFails.has(generationId)) {
          throw new BrowserWorkerOwnershipUncertainError();
        }
      },
      async state(siteId, cameraId, generationId) {
        state.hostCalls.push({ origin, action: 'status', siteId, cameraId, generationId });
        const custom = await state.hostStateHook?.(cameraId, generationId);
        if (custom) return custom;
        const reply =
          state.hostStateReplies.get(generationId) ??
          state.hostStateReplies.get(cameraId) ??
          'RUNNING';
        if (reply === 'ERROR') {
          throw new Error(`private transport detail https://internal-secret/${SERVICE_TOKEN}`);
        }
        return reply;
      },
    };
  };

  const createSupervisor: BrowserWorkerSupervisorFactory = (cameraConfig, cap, _db, launch) => {
    state.supervisorCalls.push(cameraConfig);
    state.events.push(
      `supervisor:create:${cameraConfig.hostId ?? 'none'}:${cameraConfig.initialRetiredGenerationId ?? 'none'}`,
    );
    let active:
      | {
          generationId: string;
          generationExpiresAt: number;
          reader: { leaseId: string; readerSecret: string };
          worker: OwnedWorker;
          exited: boolean;
        }
      | undefined;
    let stoppedOwner: { leaseId: string; generationId: string } | undefined =
      cameraConfig.initialRetiredGenerationId && state.authorizedLeases.has(cameraConfig.cameraId)
        ? {
            leaseId: state.authorizedLeases.get(cameraConfig.cameraId)!.leaseId,
            generationId: cameraConfig.initialRetiredGenerationId,
          }
        : undefined;

    const retireOwner = async (
      generationId: string,
      reader: { leaseId: string; readerSecret: string },
    ) => {
      if (state.retireFails.has(cameraConfig.cameraId) || state.retireFails.has(generationId)) {
        throw new Error('Simulated retire failure');
      }
      state.revokedGenerations.push({ cameraId: cameraConfig.cameraId, generationId });
      state.events.push(`revoke:${generationId}`);
      await cap.releaseBrowserFrameReader(
        cameraConfig.siteId,
        cameraConfig.cameraId,
        reader.leaseId,
        reader.readerSecret,
      );
    };

    const closeActive = async () => {
      if (!active) return;
      const current = active;
      await current.worker.stop();
      await retireOwner(current.generationId, current.reader);
      active = undefined;
    };

    return {
      async reconcile() {
        const lease =
          (await cap.findAssignableBrowserLease(cameraConfig.siteId, cameraConfig.cameraId))
            ?.leaseId ?? null;
        if (active) {
          if (
            !active.exited &&
            state.nowMs < active.generationExpiresAt &&
            lease === active.reader.leaseId
          ) {
            if (
              await cap.claimBrowserFrameReader(
                cameraConfig.siteId,
                cameraConfig.cameraId,
                lease,
                active.reader.readerSecret,
              )
            ) {
              return undefined;
            }
          }
          const retired = { leaseId: active.reader.leaseId, generationId: active.generationId };
          await closeActive();
          stoppedOwner = retired;
        }
        if (!lease) return undefined;
        const secret = 'r'.repeat(43);
        const prev = stoppedOwner?.leaseId === lease ? stoppedOwner.generationId : undefined;
        if (
          !(await cap.claimBrowserFrameReader(
            cameraConfig.siteId,
            cameraConfig.cameraId,
            lease,
            secret,
            prev !== undefined,
          ))
        ) {
          return undefined;
        }
        stoppedOwner = undefined;
        if (state.issueFails.has(cameraConfig.cameraId)) {
          throw new Error('Simulated ambiguous issue failure');
        }
        const nextCount = (genCounterByCamera.get(cameraConfig.cameraId) ?? 0) + 1;
        genCounterByCamera.set(cameraConfig.cameraId, nextCount);
        const genId = nextCount === 1 ? GEN_1 : GEN_2;
        const generation = {
          workerGenerationId: genId,
          streamSessionId: lease,
          secret: 'g'.repeat(43),
          expiresAt: new Date(state.nowMs + cameraConfig.leaseMs).toISOString(),
        };
        const reader = { leaseId: lease, readerSecret: secret };
        try {
          const worker = await launch(reader, generation);
          const entry = {
            generationId: genId,
            generationExpiresAt: Date.parse(generation.expiresAt),
            reader,
            worker,
            exited: false,
          };
          active = entry;
          void worker.exited.then(
            () => {
              entry.exited = true;
            },
            () => {
              entry.exited = true;
            },
          );
        } catch (startError) {
          await retireOwner(genId, reader);
          return { startError };
        }
        return undefined;
      },
      close: closeActive,
      async run() {
        return 'CANCELLED' as const;
      },
    } as never;
  };

  const logger = {
    warn(message: unknown) {
      state.warnings.push(message);
    },
    error(message: unknown) {
      state.warnings.push(message);
    },
  } as unknown as Logger;

  const runtime = new CameraBrowserWorkerRuntime(config, database, capture, {
    isConfigurationReady: async () => state.configurationReady,
    clock: () => state.nowMs,
    createHost,
    createSupervisor,
    revokeGeneration: async (_db, cameraId, _allowed, generationId) => {
      state.revokedGenerations.push({ cameraId, generationId });
      state.events.push(`revoke:${generationId}`);
    },
    logger,
  });

  return { state, runtime };
}

test('authenticated camera progress starts and settles a worker without background timers', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    { siteId: SITE_B, cameraId: CAM_2, cameraExternalId: 'cam-2', leaseId: LEASE_2 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  state.authorizedLeases.set(CAM_2, { cameraExternalId: 'cam-2', leaseId: LEASE_2 });
  await runtime.progressCamera(SITE_A, CAM_1);
  assert.deepEqual(
    state.supervisorCalls.map((call) => call.cameraId),
    [CAM_1],
  );
  assert.equal(runtime.activeCount(), 1);
  await runtime.progressCamera(SITE_B, CAM_1);
  assert.equal(state.hostCalls.filter((call) => call.action === 'stop').length, 0);
  await runtime.onModuleDestroy();
});

test('concurrent request progress joins the same unfinished camera lifecycle', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  let releaseStart!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  state.hostStartHook = async () => {
    started();
    await gate;
  };
  let firstDone = false;
  let secondDone = false;
  const first = runtime.progressCamera(SITE_A, CAM_1).then(() => {
    firstDone = true;
  });
  await entered;
  const second = runtime.progressCamera(SITE_A, CAM_1).then(() => {
    secondDone = true;
  });
  await Promise.resolve();
  assert.equal(firstDone, false);
  assert.equal(secondDone, false);
  releaseStart();
  await Promise.all([first, second]);
  assert.equal(state.hostCalls.filter((call) => call.action === 'start').length, 1);
  assert.equal(runtime.activeCount(), 1);
  await runtime.onModuleDestroy();
});

test('request progress refuses an unconfigured, disabled, unauthorized or static source', async () => {
  for (const condition of ['unconfigured', 'disabled', 'unauthorized', 'static'] as const) {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    if (condition === 'unconfigured') state.configurationReady = false;
    if (condition === 'disabled') state.uplinkEnabled = false;
    if (condition === 'unauthorized') state.authorizedLeases.clear();
    if (condition === 'static') state.previewSources['cam-1'] = 'https://preview.example';
    await runtime.progressCamera(SITE_A, CAM_1);
    assert.equal(state.supervisorCalls.length, 0, condition);
    assert.equal(state.heldLocks.size, 0, condition);
    await runtime.onModuleDestroy();
  }
});

test('request progress preserves host capacity and never starts after shutdown', async () => {
  const { state, runtime } = createRuntimeHarness();
  const cameras = [CAM_1, CAM_2, CAM_3, CAM_4, CAM_5];
  state.candidates = cameras.map((cameraId, index) => ({
    siteId: SITE_A,
    cameraId,
    cameraExternalId: `cam-${index}`,
    leaseId: LEASE_1,
  }));
  for (const candidate of state.candidates) {
    state.authorizedLeases.set(candidate.cameraId, {
      cameraExternalId: candidate.cameraExternalId,
      leaseId: candidate.leaseId,
    });
  }
  await Promise.all(cameras.map((cameraId) => runtime.progressCamera(SITE_A, cameraId)));
  assert.equal(runtime.activeCount(), 4);
  assert.equal(state.supervisorCalls.length, 4);
  await runtime.onModuleDestroy();
  await runtime.progressCamera(SITE_A, CAM_5);
  assert.equal(state.supervisorCalls.length, 4);
  assert.equal(state.heldLocks.size, 0);
});

test('request progress does not acquire a dispatch lock for a missing or stale first frame', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  state.missingFreshFrame.add(CAM_1);
  await runtime.progressCamera(SITE_A, CAM_1);
  assert.equal(state.lockAcquireAttempts.length, 0);
  assert.equal(state.supervisorCalls.length, 0);
  await runtime.onModuleDestroy();
});

test('an explicit stop drains a pending start and releases its owner without another status poll', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  let finish!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  state.hostStartHook = async () => {
    entered();
    await gate;
  };
  const progress = runtime.progressCamera(SITE_A, CAM_1);
  await started;
  state.authorizedLeases.clear();
  state.candidates = [];
  const stopping = runtime.settleStoppedCamera(SITE_A, CAM_1);
  finish();
  await Promise.all([progress, stopping]);
  assert.equal(runtime.activeCount(), 0);
  assert.equal(state.heldLocks.size, 0);
  assert.equal(state.hostCalls.filter((call) => call.action === 'stop').length, 1);
  await runtime.onModuleDestroy();
});

test('browser session lifetime is an explicit paired-runtime opt-in, not the two-minute restart budget', async () => {
  for (const enabled of [false, true]) {
    const { state, runtime } = createRuntimeHarness(enabled);
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    await runtime.tick();
    await runtime.waitForIdle();
    // The host ceiling is eight hours; preserve the existing three-minute clock margin.
    assert.equal(state.supervisorCalls[0]?.leaseMs, enabled ? 28_620_000 : 120_000);
    state.nowMs += 121_000;
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(
      state.hostCalls.filter((entry) => entry.action === 'start').length,
      enabled ? 1 : 2,
    );
    await runtime.onModuleDestroy();
  }
});

test('unissued configuration does not mint repeated browser workers and setup completion permits dispatch', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.configurationReady = false;
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  for (let i = 0; i < 4; i++) {
    await runtime.tick();
    await runtime.waitForIdle();
    state.nowMs += 2000;
  }
  assert.equal(state.supervisorCalls.length, 0);
  assert.equal(state.hostCalls.length, 0);
  assert.equal(state.heldLocks.size, 0);
  state.configurationReady = true;
  state.nowMs += 10_000;
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(state.supervisorCalls.length, 1);
  await runtime.onModuleDestroy();
});

test('configuration loss keeps a running worker, but an exited worker retires before waiting for setup', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  await runtime.tick();
  await runtime.waitForIdle();
  state.configurationReady = false;
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 1);
  assert.equal(state.hostCalls.filter((call) => call.action === 'stop').length, 0);
  state.hostStateReplies.set(CAM_1, 'STOPPED');
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 0);
  assert.equal(state.heldLocks.size, 0);
  assert.equal(state.hostCalls.filter((call) => call.action === 'start').length, 1);
  const stopped = state.events.findIndex((event) => event.startsWith('host:stop:'));
  const revoked = state.events.findIndex((event) => event.startsWith('revoke:'));
  assert.ok(stopped >= 0 && revoked > stopped);
  state.configurationReady = true;
  state.hostStateReplies.clear();
  state.nowMs += 10_000;
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 1);
  assert.equal(state.hostCalls.filter((call) => call.action === 'start').length, 2);
  await runtime.onModuleDestroy();
});

test('disabled flags, invalid token, empty/SSRF hosts perform zero DB queries and schedule no timer', async () => {
  const invalidMutations: Array<(s: ReturnType<typeof createRuntimeHarness>['state']) => void> = [
    (s) => {
      s.uplinkEnabled = false;
    },
    (s) => {
      s.sourceApplyEnabled = false;
    },
    (s) => {
      s.serviceToken = '';
    },
    (s) => {
      s.serviceToken = 'bad token with space';
    },
    (s) => {
      s.nodeEnv = 'production';
      s.serviceToken = 'smartsite_local_dev_service_token_only';
    },
    (s) => {
      s.sourceHostsRaw = '[]';
    },
    (s) => {
      s.nodeEnv = 'production';
      s.sourceHostsRaw = JSON.stringify([
        { id: 'local', label: 'Loopback', siteIds: [SITE_A], origin: 'http://127.0.0.1:8000' },
      ]);
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'lan', label: 'LAN HTTP', siteIds: [SITE_A], origin: 'http://10.0.0.5:8000' },
      ]);
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'path', label: 'With path', siteIds: [SITE_A], origin: 'https://h.example/v1' },
      ]);
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'dup', label: 'A', siteIds: [SITE_A], origin: 'https://a.example' },
        { id: 'dup', label: 'B', siteIds: [SITE_A], origin: 'https://b.example' },
      ]);
    },
  ];

  for (const mutate of invalidMutations) {
    const { state, runtime } = createRuntimeHarness();
    mutate(state);
    runtime.onApplicationBootstrap();
    assert.equal(await runtime.tick(), false);
    await runtime.onModuleDestroy();
    assert.equal(state.queries.length, 0);
    assert.equal(state.hostCalls.length, 0);
    assert.equal(runtime.activeCount(), 0);
  }
});

test('bounded metadata query excludes JPEG, scopes configured hosts and non-static cameras, and caps at 4 active', async () => {
  const { state, runtime } = createRuntimeHarness();
  const cams = [CAM_1, CAM_2, CAM_3, CAM_4, CAM_5];
  state.previewSources = { 'cam-static': 'http://127.0.0.1:8090' };
  state.candidates = [
    { siteId: SITE_B, cameraId: CAM_STATIC, cameraExternalId: 'cam-b', leaseId: LEASE_2 },
    { siteId: SITE_A, cameraId: CAM_STATIC, cameraExternalId: 'cam-static', leaseId: LEASE_2 },
    ...cams.map((id, idx) => ({
      siteId: SITE_A,
      cameraId: id,
      cameraExternalId: `cam-${idx + 1}`,
      leaseId: LEASE_1,
    })),
  ];
  for (const id of cams) {
    state.authorizedLeases.set(id, { cameraExternalId: `cam-${id}`, leaseId: LEASE_1 });
  }

  assert.equal(await runtime.tick(), true);
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 4);
  assert.deepEqual(
    state.supervisorCalls.map((c) => c.cameraId),
    [CAM_1, CAM_2, CAM_3, CAM_4],
  );
  assert.equal(state.supervisorCalls[0]?.leaseMs, BROWSER_DISPATCH_GENERATION_TTL_MS);
  assert.equal(state.supervisorCalls[0]?.hostId, 'host-a');
  assert.equal(state.heldLocks.size, 4);
  assert.equal(state.runnerStartsTx, 0, 'Advisory lock must never wrap remote calls in DB tx');

  await runtime.onModuleDestroy();
  assert.equal(runtime.activeCount(), 0);
  assert.equal(state.heldLocks.size, 0);
});

test('prevents overlapping ticks and enforces :browser-dispatch multi-BE advisory lock exclusivity', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    { siteId: SITE_A, cameraId: CAM_2, cameraExternalId: 'cam-2', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  state.authorizedLeases.set(CAM_2, { cameraExternalId: 'cam-2', leaseId: LEASE_1 });
  state.lockAcquirable.set(CAM_1, false);

  let releaseQuery!: () => void;
  let queryEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    queryEntered = resolve;
  });
  state.queryHook = async (sql) => {
    if (sql.includes('ANY($1::uuid[])')) {
      state.queryHook = undefined;
      queryEntered();
      await new Promise<void>((resolve) => {
        releaseQuery = resolve;
      });
    }
  };

  const tick1 = runtime.tick();
  await entered;
  const tick2Result = await runtime.tick();
  assert.equal(tick2Result, false, 'Overlapping tick must immediately return false');

  releaseQuery();
  assert.equal(await tick1, true);
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 1);
  assert.equal(state.supervisorCalls[0]?.cameraId, CAM_2);
  assert.equal(state.heldLocks.has(CAM_1), false);
  assert.equal(state.heldLocks.has(CAM_2), true);
  assert.ok(state.runnerReleases >= 1);

  await runtime.onModuleDestroy();
});

test('hung host start on one camera never blocks healthy owner reader renewals, and 4 slow status polls run concurrently', async () => {
  // 1. One hung host.start() on CAM_2 leaves CAM_1 healthy reader claim ticks running without overlap on CAM_2
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(state.claimCalls.filter((c) => c.cameraId === CAM_1).length, 1);

    let releaseHungStart!: () => void;
    let hungStartEntered!: () => void;
    const hungEnteredPromise = new Promise<void>((resolve) => {
      hungStartEntered = resolve;
    });
    state.hostStartHook = async (cameraId) => {
      if (cameraId === CAM_2) {
        hungStartEntered();
        await new Promise<void>((resolve) => {
          releaseHungStart = resolve;
        });
      }
    };
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
      { siteId: SITE_A, cameraId: CAM_2, cameraExternalId: 'cam-2', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_2, { cameraExternalId: 'cam-2', leaseId: LEASE_1 });

    // Tick 2 starts CAM_2 hung and renews CAM_1 (claim #2); Ticks 3..5 continue renewing CAM_1 (#3..#5).
    assert.equal(await runtime.tick(), true);
    await hungEnteredPromise;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(state.claimCalls.filter((c) => c.cameraId === CAM_1).length, 2);

    for (const expectedClaims of [3, 4, 5]) {
      assert.equal(await runtime.tick(), true);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(state.claimCalls.filter((c) => c.cameraId === CAM_1).length, expectedClaims);
    }

    assert.equal(
      state.hostCalls.filter((c) => c.cameraId === CAM_2 && c.action === 'start').length,
      1,
      'Must never start overlapping jobs on hung CAM_2',
    );

    releaseHungStart();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 2);
    await runtime.onModuleDestroy();
  }

  // 2. Four slow status polls run concurrently (all 4 enter barrier simultaneously -> zero serial TTL starvation)
  {
    const { state, runtime } = createRuntimeHarness();
    const cams = [CAM_1, CAM_2, CAM_3, CAM_4];
    state.candidates = cams.map((id, i) => ({
      siteId: SITE_A,
      cameraId: id,
      cameraExternalId: `cam-${i + 1}`,
      leaseId: LEASE_1,
    }));
    for (const id of cams) {
      state.authorizedLeases.set(id, { cameraExternalId: `cam-${id}`, leaseId: LEASE_1 });
    }

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 4);

    let inFlightPolls = 0;
    let releaseBarrier!: () => void;
    const allFourEntered = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    state.hostStateHook = async () => {
      inFlightPolls += 1;
      if (inFlightPolls === 4) releaseBarrier();
      await Promise.race([
        allFourEntered,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Serial poll deadlock: inFlight=${inFlightPolls}`)),
            1000,
          ),
        ),
      ]);
      return 'RUNNING';
    };

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(inFlightPolls, 4);
    assert.equal(
      cams.every((id) => state.claimCalls.filter((c) => c.cameraId === id).length === 2),
      true,
    );
    await runtime.onModuleDestroy();
  }
});

test('startup recovery enforces confirmed host stop BEFORE canonical revoke, matching digest clear, and initialRetiredGenerationId order', async () => {
  // Known host, same lease -> strict chronological ordering + skipCurrentFrame=true
  {
    const { state, runtime } = createRuntimeHarness();
    const digest = createHash('sha256').update('old-secret').digest('hex');
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    state.ownerGenerations.set(CAM_1, [
      {
        id: GEN_OLD,
        streamSessionId: LEASE_1,
        revoked: false,
        readerDigest: digest,
        browserHostId: 'host-a2',
        physicalHostId: null,
      },
    ]);

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.deepEqual(state.events, [
      `lock:acquire:${CAM_1}`,
      `host:stop:https://host-a2.example:${GEN_OLD}`,
      `revoke:${GEN_OLD}`,
      `clear-digest:${LEASE_1}`,
      `supervisor:create:host-a2:${GEN_OLD}`,
      'claim:skip=true',
      `host:start:https://host-a2.example:${GEN_1}`,
    ]);
    assert.deepEqual(state.clearedReaderDigests, [
      { cameraId: CAM_1, siteId: SITE_A, leaseId: LEASE_1, digest },
    ]);
    await runtime.onModuleDestroy();
  }

  // Known host, DIFFERENT old lease -> clears matching digest for OLD lease and picks first configured host without initialRetiredGenerationId
  {
    const { state, runtime } = createRuntimeHarness();
    const digest = createHash('sha256').update('old-secret').digest('hex');
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_2 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_2 });
    state.ownerGenerations.set(CAM_1, [
      {
        id: GEN_OLD,
        streamSessionId: LEASE_1,
        revoked: false,
        readerDigest: digest,
        browserHostId: 'host-a2',
        physicalHostId: null,
      },
    ]);

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(state.clearedReaderDigests[0]?.leaseId, LEASE_1);
    assert.equal(state.supervisorCalls[0]?.hostId, 'host-a');
    assert.equal(state.supervisorCalls[0]?.initialRetiredGenerationId, undefined);
    await runtime.onModuleDestroy();
  }

  // Failed startup stop, unknown host, physical owner, ambiguous rows -> fail closed
  for (const mode of ['stop_fail', 'unknown_host', 'physical_owner', 'multiple_owners'] as const) {
    const { state, runtime } = createRuntimeHarness();
    const digest = createHash('sha256').update('old-secret').digest('hex');
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    if (mode === 'stop_fail') {
      state.hostStopFails.add(GEN_OLD);
      state.ownerGenerations.set(CAM_1, [
        {
          id: GEN_OLD,
          streamSessionId: LEASE_1,
          revoked: false,
          readerDigest: digest,
          browserHostId: 'host-a',
          physicalHostId: null,
        },
      ]);
    } else if (mode === 'unknown_host') {
      state.ownerGenerations.set(CAM_1, [
        {
          id: GEN_OLD,
          streamSessionId: LEASE_1,
          revoked: false,
          readerDigest: digest,
          browserHostId: 'missing-host',
          physicalHostId: null,
        },
      ]);
    } else if (mode === 'physical_owner') {
      state.ownerGenerations.set(CAM_1, [
        {
          id: GEN_OLD,
          streamSessionId: LEASE_1,
          revoked: false,
          readerDigest: null,
          browserHostId: null,
          physicalHostId: 'host-a',
        },
      ]);
    } else {
      state.ownerGenerations.set(CAM_1, [
        {
          id: GEN_OLD,
          streamSessionId: LEASE_1,
          revoked: false,
          readerDigest: digest,
          browserHostId: 'host-a',
          physicalHostId: null,
        },
        {
          id: GEN_2,
          streamSessionId: LEASE_1,
          revoked: false,
          readerDigest: digest,
          browserHostId: 'host-a',
          physicalHostId: null,
        },
      ]);
    }

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 0);
    assert.equal(state.revokedGenerations.length, 0);
    assert.equal(state.clearedReaderDigests.length, 0);
    assert.equal(state.supervisorCalls.length, 0);
    assert.equal(state.heldLocks.size, 0, `${mode} must unlock advisory lock on fail-closed exit`);
  }
});

test('RemoteOwnedWorker polls status cleanly without transport logs, handles STOPPED exit, and fences ambiguous start without premature revoke', async () => {
  // Status poll error logs safely; subsequent STOPPED triggers recovery restart
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(state.claimCalls.length, 1);

    state.hostStateReplies.set(GEN_1, 'ERROR');
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(state.claimCalls.length, 2, 'Reader still renewed every 2s tick');
    const serializedLogs = JSON.stringify(state.warnings);
    assert.equal(serializedLogs.includes(SERVICE_TOKEN), false);
    assert.equal(serializedLogs.includes('internal-secret'), false);

    state.hostStateReplies.set(GEN_1, 'STOPPED');
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(
      state.revokedGenerations.some((r) => r.generationId === GEN_1),
      true,
    );
    assert.equal(
      state.hostCalls.some((c) => c.action === 'start' && c.generationId === GEN_2),
      true,
    );
    await runtime.onModuleDestroy();
  }

  // Ambiguous start retains fenced worker and NEVER revokes until host.stop() confirms STOPPED
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    state.hostStartBehavior.set(CAM_1, 'UNCERTAIN_ERROR');
    state.hostStopFails.add(GEN_1);

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.revokedGenerations.length, 0);
    assert.equal(state.heldLocks.has(CAM_1), true);

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.revokedGenerations.length, 0);

    // Clear host stop failure -> next tick confirms stop BEFORE revoking & releasing lock, then cleanly recovers
    state.hostStopFails.clear();
    state.hostStartBehavior.set(CAM_1, 'OK');
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.fencedCount(), 0);
    assert.equal(state.revokedGenerations[0]?.generationId, GEN_1);
    assert.equal(state.releaseCalls[0]?.cameraId, CAM_1);
    await runtime.onModuleDestroy();
  }
});

test('stop-before-revoke on session/stop loss and parent host origin change; retire/stop failures retain fence and retry safely; shutdown never fakes completion', async () => {
  // 1. Capture lost -> failed stop retains fence & lock; retire failure AFTER confirmed stop ALSO retains fence/lock until resolved
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);

    state.authorizedLeases.delete(CAM_1);
    state.candidates = [];
    state.hostStopFails.add(CAM_1);
    state.events.length = 0;

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.revokedGenerations.length, 0);
    assert.equal(state.heldLocks.has(CAM_1), true);

    // Remote stop now succeeds, but DB retire fails -> still retained fenced & locked
    state.hostStopFails.delete(CAM_1);
    state.retireFails.add(CAM_1);
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.revokedGenerations.length, 0);
    assert.equal(state.heldLocks.has(CAM_1), true);

    // DB retire now succeeds -> strict close order and lock unlock
    state.retireFails.delete(CAM_1);
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 0);
    assert.equal(runtime.fencedCount(), 0);
    assert.deepEqual(state.revokedGenerations, [{ cameraId: CAM_1, generationId: GEN_1 }]);
    assert.equal(state.heldLocks.has(CAM_1), false);
    const stopIdx = state.events.lastIndexOf(`host:stop:https://host-a.example:${GEN_1}`);
    const revokeIdx = state.events.lastIndexOf(`revoke:${GEN_1}`);
    const releaseIdx = state.events.lastIndexOf(`release-reader:${CAM_1}`);
    const unlockIdx = state.events.lastIndexOf(`lock:unlock:${CAM_1}`);
    assert.ok(
      stopIdx >= 0 && stopIdx < revokeIdx && revokeIdx < releaseIdx && releaseIdx < unlockIdx,
    );
  }

  // 2. Parent host origin change fails closed: stops OLD origin BEFORE revoke/release/unlock; retries OLD origin if stop fails
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);

    state.sourceHostsRaw = JSON.stringify([
      {
        id: 'host-a',
        label: 'Host A Moved',
        siteIds: [SITE_A],
        origin: 'https://host-a-new.example',
      },
    ]);
    state.hostStopFails.add(GEN_1);
    state.hostCalls.length = 0;

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.heldLocks.has(CAM_1), true);
    assert.equal(state.hostCalls[0]?.origin, 'https://host-a.example');
    assert.equal(state.hostCalls[0]?.action, 'stop');
    assert.equal(
      state.hostCalls.some((c) => c.origin === 'https://host-a-new.example'),
      false,
    );

    // Keep candidates cleared so test observes clean close on OLD origin before shutdown
    state.candidates = [];
    state.hostStopFails.clear();
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.fencedCount(), 0);
    assert.equal(state.heldLocks.has(CAM_1), false);
    assert.equal(state.hostCalls[1]?.origin, 'https://host-a.example');
    assert.equal(state.hostCalls[1]?.action, 'stop');
    assert.equal(state.revokedGenerations[0]?.generationId, GEN_1);
    await runtime.onModuleDestroy();
  }

  // 3. Shutdown stop failure logs safely, still stops remaining owners, retains fence/lock, no fake completion
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
      { siteId: SITE_A, cameraId: CAM_2, cameraExternalId: 'cam-2', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    state.authorizedLeases.set(CAM_2, { cameraExternalId: 'cam-2', leaseId: LEASE_1 });
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 2);

    state.hostStopFails.add(CAM_1);
    assert.equal(state.heldLocks.has(CAM_1), true);
    await runtime.onModuleDestroy();

    assert.equal(runtime.activeCount(), 1);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.heldLocks.has(CAM_1), false);
    assert.equal(state.heldLocks.has(CAM_2), false);
    assert.equal(state.revokedGenerations.length, 1);
    assert.equal(state.revokedGenerations[0]?.cameraId, CAM_2);
    assert.ok(state.warnings.length >= 1);
    assert.equal(JSON.stringify(state.warnings).includes(SERVICE_TOKEN), false);
  }
});

test('UNRESOLVED_ISSUANCE fence: failed retire after launch failure and ambiguous issue retain owner & :browser-dispatch lock across ticks and shutdown', async () => {
  // 1. Initial start: launch rejects (confirmed stopped) AND retire(G1) throws -> active undefined, fence UNRESOLVED_ISSUANCE
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    state.hostStartBehavior.set(CAM_1, 'STOPPED_ERROR');
    state.retireFails.add(CAM_1);

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(runtime.cooldownCount(), 0);
    assert.equal(state.heldLocks.has(CAM_1), true);

    // Clear failures: future ticks MUST NOT treat supervisor.close() no-op as proof or reissue!
    state.hostStartBehavior.set(CAM_1, 'OK');
    state.retireFails.clear();
    const startsBefore = state.supervisorCalls.length;

    await runtime.tick();
    await runtime.waitForIdle();
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(state.supervisorCalls.length, startsBefore);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.heldLocks.has(CAM_1), true);

    await runtime.onModuleDestroy();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.revokedGenerations.length, 0);
    assert.equal(state.heldLocks.has(CAM_1), false);
  }

  // 2. Restart inside reconcileOwned: G1 stops & retires cleanly, then issue(G2) throws ambiguously -> retains lock until shutdown
  {
    const { state, runtime } = createRuntimeHarness();
    state.candidates = [
      { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    ];
    state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);

    state.hostStateReplies.set(GEN_1, 'STOPPED');
    state.issueFails.add(CAM_1);
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.heldLocks.has(CAM_1), true);

    state.issueFails.clear();
    const startsBefore = state.supervisorCalls.length;
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(state.supervisorCalls.length, startsBefore);
    assert.equal(state.heldLocks.has(CAM_1), true);

    await runtime.onModuleDestroy();
    assert.equal(runtime.fencedCount(), 1);
    assert.equal(state.heldLocks.has(CAM_1), false);
  }
});

test('fairness 30s retry cooldown skips failing cameras so healthy cameras run, bounds cooldown map <= 512, and never puts fenced uncertain starts into cooldown', async () => {
  // 1. First 4 failing cameras (confirmed stop + retire) enter 30s cooldown -> 5th healthy camera runs on very next tick
  {
    const { state, runtime } = createRuntimeHarness();
    const failing = [CAM_1, CAM_2, CAM_3, CAM_4];
    for (const id of failing) {
      state.hostStartBehavior.set(id, 'STOPPED_ERROR');
      state.authorizedLeases.set(id, { cameraExternalId: `cam-${id}`, leaseId: LEASE_1 });
    }
    state.authorizedLeases.set(CAM_5, { cameraExternalId: 'cam-5', leaseId: LEASE_1 });
    state.candidates = [CAM_1, CAM_2, CAM_3, CAM_4, CAM_5].map((id, i) => ({
      siteId: SITE_A,
      cameraId: id,
      cameraExternalId: `cam-${i + 1}`,
      leaseId: LEASE_1,
    }));

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 0);
    assert.equal(runtime.cooldownCount(), 4);

    // 2s later: failing 4 are skipped cleanly -> CAM_5 gets dispatched!
    state.nowMs += 2_000;
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(
      state.hostCalls.some((c) => c.cameraId === CAM_5 && c.action === 'start'),
      true,
    );

    // After +31s: cooldown expires and failing cameras become eligible again
    state.nowMs += 31_000;
    for (const id of failing.slice(0, 3)) {
      state.hostStartBehavior.set(id, 'OK');
    }
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 4);
    await runtime.onModuleDestroy();
  }

  // 2. Cooldown map stays strictly bounded <= 512 entries across >512 unique camera failures
  {
    const { state, runtime } = createRuntimeHarness();
    const runtimeAny = runtime as unknown as {
      recordFailureCooldown(cameraId: string): void;
    };
    void state;
    for (let i = 0; i < 600; i++) {
      runtimeAny.recordFailureCooldown(`22222222-2222-4222-8222-${String(i).padStart(12, '0')}`);
    }
    assert.ok(runtime.cooldownCount() <= 512);
  }
});

test('two-host fallback advances to next eligible Site host ONLY after confirmed stop + canonical revoke, never on unconfirmed stop', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });

  // Uncertain start on host-a -> fenced on host-a, zero failover to host-a2
  state.hostStartBehavior.set(CAM_1, 'UNCERTAIN_ERROR');
  state.hostStopFails.add(GEN_1);
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.fencedCount(), 1);
  assert.equal(state.supervisorCalls[0]?.hostId, 'host-a');
  assert.equal(
    state.hostCalls.some((c) => c.origin === 'https://host-a2.example'),
    false,
  );

  // Confirm stop + retire on host-a, then fail CAM_1 with confirmed STOPPED_ERROR -> advances cursor to host-a2!
  state.hostStopFails.clear();
  state.hostStartBehavior.set(CAM_1, 'STOPPED_ERROR');
  await runtime.tick();
  await runtime.waitForIdle();
  await runtime.tick();
  await runtime.waitForIdle();

  // CAM_2 on same Site A now dispatches cleanly onto second configured host-a2
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    { siteId: SITE_A, cameraId: CAM_2, cameraExternalId: 'cam-2', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_2, { cameraExternalId: 'cam-2', leaseId: LEASE_1 });
  state.hostStartBehavior.set(CAM_2, 'OK');
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(state.supervisorCalls.find((c) => c.cameraId === CAM_2)?.hostId, 'host-a2');
  assert.equal(
    state.hostCalls.some(
      (c) => c.cameraId === CAM_2 && c.action === 'start' && c.origin === 'https://host-a2.example',
    ),
    true,
  );
  await runtime.onModuleDestroy();
});

test('pre-issuance findLease/claimReader DB failures do not permanently fence and recover cleanly after cooldown', async () => {
  const { state, runtime } = createRuntimeHarness();
  let findThrows = true;
  let claimThrows = true;
  let nextPhase: 'BEFORE_ISSUE' | 'ACTIVE' | 'UNCERTAIN' = 'BEFORE_ISSUE';
  let launchRef: Parameters<BrowserWorkerSupervisorFactory>[3] | undefined;

  const phaseSupervisorRuntime = new CameraBrowserWorkerRuntime(
    {
      get(key: keyof BackendEnvironment) {
        if (key === 'NODE_ENV') return state.nodeEnv;
        if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.uplinkEnabled;
        if (key === 'SMARTSITE_AI_SOURCE_APPLY_ENABLED') return state.sourceApplyEnabled;
        if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return state.serviceToken;
        if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return state.previewSources;
        if (key === 'SMARTSITE_AI_SOURCE_HOSTS') return state.sourceHostsRaw;
        return undefined;
      },
    } as unknown as ConfigService<BackendEnvironment, true>,
    {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('ANY($1::uuid[])')) return state.candidates;
        if (
          sql.includes('FROM camera_browser_uplink_frame f') &&
          sql.includes('f.camera_id = $1')
        ) {
          return state.authorizedLeases.has(String(params[0]))
            ? [state.authorizedLeases.get(String(params[0]))]
            : [];
        }
        return [];
      },
      createQueryRunner: () =>
        ({
          databaseConnection: Object.assign(new EventEmitter(), { processID: 42 }),
          async connect() {},
          async query(sql: string, params: unknown[] = []) {
            if (sql.includes('pg_backend_pid()')) return [{ pid: 42 }];
            const cam = String(params[0]);
            if (sql.includes('pg_try_advisory_lock')) {
              state.heldLocks.add(cam);
              return [{ acquired: true }];
            }
            if (sql.includes('pg_advisory_unlock')) {
              state.heldLocks.delete(cam);
              return [{ pg_advisory_unlock: true }];
            }
            return [];
          },
          async release() {},
        }) as unknown as QueryRunner,
    } as unknown as DataSource,
    {} as CameraBrowserUplinkService,
    {
      isConfigurationReady: async () => true,
      clock: () => state.nowMs,
      createHost: (origin, token) => ({
        async start(input) {
          assert.equal(token, state.serviceToken);
          state.hostCalls.push({
            origin,
            action: 'start',
            siteId: input.siteId,
            cameraId: input.cameraId,
            generationId: input.generation.workerGenerationId,
          });
        },
        async stop() {},
        async state() {
          return 'RUNNING';
        },
      }),
      createSupervisor: (_cam, _cap, _db, launch) => {
        launchRef = launch;
        let currentWorker: OwnedWorker | undefined;
        return {
          get ownershipPhase() {
            return nextPhase;
          },
          async reconcile() {
            if (findThrows) {
              nextPhase = 'BEFORE_ISSUE';
              throw new Error('findLease transient DB timeout');
            }
            if (claimThrows) {
              nextPhase = 'BEFORE_ISSUE';
              throw new Error('claimReader transient DB timeout');
            }
            nextPhase = 'ACTIVE';
            currentWorker = await launchRef!(
              { leaseId: LEASE_1, readerSecret: 'r'.repeat(43) },
              {
                workerGenerationId: GEN_1,
                streamSessionId: LEASE_1,
                secret: 'g'.repeat(43),
                expiresAt: new Date(state.nowMs + 120_000).toISOString(),
              },
            );
            return undefined;
          },
          async close() {
            if (currentWorker) {
              await currentWorker.stop();
              currentWorker = undefined;
            }
            nextPhase = 'BEFORE_ISSUE';
          },
          async run() {
            return 'CANCELLED' as const;
          },
        } as never;
      },
      logger: {
        warn(msg: unknown) {
          state.warnings.push(msg);
        },
        error(msg: unknown) {
          state.warnings.push(msg);
        },
      } as unknown as Logger,
    },
  );
  void runtime;

  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });

  await phaseSupervisorRuntime.tick();
  await phaseSupervisorRuntime.waitForIdle();
  assert.equal(phaseSupervisorRuntime.activeCount(), 0);
  assert.equal(phaseSupervisorRuntime.fencedCount(), 0);
  assert.equal(phaseSupervisorRuntime.cooldownCount(), 1);
  assert.equal(state.heldLocks.has(CAM_1), false);

  findThrows = false;
  state.nowMs += 31_000;
  await phaseSupervisorRuntime.tick();
  await phaseSupervisorRuntime.waitForIdle();
  assert.equal(phaseSupervisorRuntime.activeCount(), 0);
  assert.equal(phaseSupervisorRuntime.fencedCount(), 0);
  assert.equal(state.heldLocks.has(CAM_1), false);

  claimThrows = false;
  state.nowMs += 31_000;
  await phaseSupervisorRuntime.tick();
  await phaseSupervisorRuntime.waitForIdle();
  assert.equal(phaseSupervisorRuntime.activeCount(), 1);
  assert.equal(phaseSupervisorRuntime.fencedCount(), 0);
  assert.equal(state.heldLocks.has(CAM_1), true);

  await phaseSupervisorRuntime.onModuleDestroy();
  assert.equal(phaseSupervisorRuntime.activeCount(), 0);
  assert.equal(state.heldLocks.has(CAM_1), false);
});

test('lock.release errors never invent UNRESOLVED_ISSUANCE, lock denial enters contention cooldown, and BrowserDispatchLock.isAlive loss closes exact child', async () => {
  const { state } = createRuntimeHarness();
  let failUnlock = true;
  let lockAlive = true;
  let lockAcquires = 0;
  const hostCalls: Array<{ action: string; generationId: string }> = [];
  const revokes: string[] = [];

  const envConfig = {
    get(key: keyof BackendEnvironment) {
      if (key === 'NODE_ENV') return state.nodeEnv;
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.uplinkEnabled;
      if (key === 'SMARTSITE_AI_SOURCE_APPLY_ENABLED') return state.sourceApplyEnabled;
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return state.serviceToken;
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return state.previewSources;
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') return state.sourceHostsRaw;
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('ANY($1::uuid[])')) return state.candidates;
      if (sql.includes('FROM camera_browser_uplink_frame f') && sql.includes('f.camera_id = $1')) {
        const cam = String(params[0]);
        const auth = state.authorizedLeases.get(cam);
        return auth ? [auth] : [];
      }
      return [];
    },
    createQueryRunner: () =>
      ({
        databaseConnection: Object.assign(new EventEmitter(), { processID: 42 }),
        async connect() {},
        async query(sql: string, params: unknown[] = []) {
          if (sql.includes('pg_backend_pid()')) return [{ pid: 42 }];
          const cam = String(params[0] ?? '');
          if (sql.includes('pg_try_advisory_lock')) {
            lockAcquires += 1;
            const allow = state.lockAcquirable.get(cam) ?? true;
            if (!allow || state.heldLocks.has(cam)) return [{ acquired: false }];
            state.heldLocks.add(cam);
            return [{ acquired: true }];
          }
          if (sql.includes('pg_advisory_unlock')) {
            if (failUnlock) {
              throw new Error('Direct lock socket closed before unlock');
            }
            state.heldLocks.delete(cam);
            return [{ pg_advisory_unlock: true }];
          }
          return [];
        },
        async release() {},
      }) as unknown as QueryRunner,
  } as unknown as DataSource;

  // Test 1: lock.release throws on startError -> no false UNRESOLVED_ISSUANCE; no-lock acquire applies contention cooldown.
  const runtime = new CameraBrowserWorkerRuntime(envConfig, db, {} as CameraBrowserUplinkService, {
    isConfigurationReady: async () => true,
    clock: () => state.nowMs,
    lockContentionCooldownMs: 10_000,
    createHost: () => ({
      async start(cmd) {
        hostCalls.push({ action: 'start', generationId: cmd.generation.workerGenerationId });
        if (state.hostStartBehavior.get(cmd.cameraId) === 'STOPPED_ERROR') {
          throw new Error('clean start failure');
        }
      },
      async stop(_site, _cam, genId) {
        hostCalls.push({ action: 'stop', generationId: genId });
      },
      async state() {
        return 'RUNNING';
      },
    }),
    createSupervisor: (_cam, _cap, _d, launch) => {
      let currentWorker: OwnedWorker | undefined;
      let currentGen: string | undefined;
      let currentPhase: 'BEFORE_ISSUE' | 'ACTIVE' | 'UNCERTAIN' = 'BEFORE_ISSUE';
      return {
        get ownershipPhase() {
          return currentPhase;
        },
        async reconcile() {
          if (currentWorker) return undefined;
          const cam = _cam.cameraId;
          try {
            currentWorker = await launch(
              { leaseId: LEASE_1, readerSecret: 'r'.repeat(43) },
              {
                workerGenerationId: GEN_1,
                streamSessionId: LEASE_1,
                secret: 'g'.repeat(43),
                expiresAt: new Date(state.nowMs + 120_000).toISOString(),
              },
            );
            currentGen = GEN_1;
            currentPhase = 'ACTIVE';
            return undefined;
          } catch (startError) {
            if (cam === CAM_1) {
              revokes.push(`retire:${GEN_1}`);
              currentPhase = 'BEFORE_ISSUE';
              return { startError };
            }
            return { startError };
          }
        },
        async close() {
          if (!currentWorker) return;
          await currentWorker.stop();
          revokes.push(`retire:${currentGen}`);
          currentWorker = undefined;
          currentPhase = 'BEFORE_ISSUE';
        },
        async run() {
          return 'CANCELLED' as const;
        },
      } as never;
    },
    logger: {
      warn(msg: unknown) {
        state.warnings.push(msg);
      },
      error(msg: unknown) {
        state.warnings.push(msg);
      },
    } as unknown as Logger,
  });

  // Override internal tryAcquireBrowserDispatchLock? Notice db returns real lock without isAlive; confirm failUnlock on clean startError!
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    { siteId: SITE_A, cameraId: CAM_2, cameraExternalId: 'cam-2', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  state.authorizedLeases.set(CAM_2, { cameraExternalId: 'cam-2', leaseId: LEASE_1 });
  state.hostStartBehavior.set(CAM_1, 'STOPPED_ERROR');
  state.lockAcquirable.set(CAM_2, false);

  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.fencedCount(), 0, 'lock.release failure after clean retire must not fence');
  assert.equal(runtime.activeCount(), 0);
  assert.equal(lockAcquires, 2);

  // Within lock contention cooldown (+2s): CAM_2 is NOT queried for advisory lock again!
  state.nowMs += 2_000;
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(lockAcquires, 2, 'Denied lock acquire must honor contention cooldown');

  // After cooldown (+9s => +11s total): lock becomes acquirable and CAM_2 launches cleanly.
  state.nowMs += 9_000;
  state.lockAcquirable.set(CAM_2, true);
  failUnlock = false;
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 1);
  assert.ok(lockAcquires >= 3);

  // Inject optional isAlive() loss onto the active owner's lock and verify reconcileOwned stops & revokes exact child.
  const runtimeOwners = (
    runtime as unknown as {
      owners: Map<string, { lock: { release(): Promise<void>; isAlive?: () => Promise<boolean> } }>;
    }
  ).owners;
  const cam2Owner = runtimeOwners.get(CAM_2)!;
  cam2Owner.lock.isAlive = async () => lockAlive;
  lockAlive = false;
  hostCalls.length = 0;
  revokes.length = 0;

  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 0);
  assert.equal(runtime.fencedCount(), 0);
  assert.deepEqual(hostCalls, [{ action: 'stop', generationId: GEN_1 }]);
  assert.deepEqual(revokes, [`retire:${GEN_1}`]);

  await runtime.onModuleDestroy();

  // Also verify onModuleDestroy on a CLOSE_FAILED active owner attempts stop and releases lock without false DB revoke.
  const { state: sClose, runtime: rClose } = createRuntimeHarness();
  sClose.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  sClose.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  await rClose.tick();
  await rClose.waitForIdle();
  assert.equal(rClose.activeCount(), 1);
  sClose.hostStopFails.add(GEN_1);
  sClose.authorizedLeases.delete(CAM_1);
  await rClose.tick();
  await rClose.waitForIdle();
  assert.equal(rClose.fencedCount(), 1);
  assert.equal(sClose.heldLocks.has(CAM_1), true);
  assert.equal(sClose.revokedGenerations.length, 0);

  const stopsBeforeDestroy = sClose.hostCalls.filter((c) => c.action === 'stop').length;
  await rClose.onModuleDestroy();
  assert.ok(sClose.hostCalls.filter((c) => c.action === 'stop').length > stopsBeforeDestroy);
  assert.equal(sClose.heldLocks.has(CAM_1), false);
  assert.equal(sClose.revokedGenerations.length, 0);
});

test('startupOnly progressCamera starts unowned scoped camera once, skips active owner reconcile/poll, bounds ACK wait, and honors cooldown', async () => {
  const { state, runtime } = createRuntimeHarness();

  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
    { siteId: SITE_A, cameraId: CAM_2, cameraExternalId: 'cam-2', leaseId: LEASE_2 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  state.authorizedLeases.set(CAM_2, { cameraExternalId: 'cam-2', leaseId: LEASE_2 });

  // 1. Foreign site scope never starts CAM_1 (no configured host for SITE_B).
  await runtime.progressCamera(SITE_B, CAM_1, { startupOnly: true });
  assert.equal(runtime.activeCount(), 0);
  assert.equal(state.queries.length, 0);

  // 2. Startup-only progress for valid (SITE_A, CAM_1) starts CAM_1 immediately (no GET /status needed).
  await runtime.progressCamera(SITE_A, CAM_1, { startupOnly: true });
  assert.equal(runtime.activeCount(), 1);
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'start' && c.cameraId === CAM_1).length,
    1,
  );

  // 3. Subsequent startupOnly calls while CAM_1 already has an active owner must be complete no-ops
  //    (zero DB queries, zero host status polls, zero claim renewals).
  const queriesAfterStart = state.queries.length;
  const hostCallsAfterStart = state.hostCalls.length;
  const claimsAfterStart = state.claimCalls.length;
  await runtime.progressCamera(SITE_A, CAM_1, { startupOnly: true });
  await runtime.progressCamera(SITE_A, CAM_1, { startupOnly: true });
  await runtime.progressCamera(SITE_B, CAM_1, { startupOnly: true });
  assert.equal(
    state.queries.length,
    queriesAfterStart,
    'startupOnly must run 0 DB queries on active owner',
  );
  assert.equal(
    state.hostCalls.length,
    hostCallsAfterStart,
    'startupOnly must not poll host status on active owner',
  );
  assert.equal(
    state.claimCalls.length,
    claimsAfterStart,
    'startupOnly must not renew reader on active owner',
  );

  // 4. Regular progressCamera (GET /status) still polls & renews the active owner normally.
  await runtime.progressCamera(SITE_A, CAM_1);
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'status' && c.cameraId === CAM_1).length,
    1,
    'regular progressCamera still polls active owner',
  );
  assert.equal(
    state.claimCalls.length,
    claimsAfterStart + 1,
    'regular progressCamera still renews reader',
  );

  // 5. Hung host start on CAM_2: startupOnly with bounded maxWaitMs returns promptly without double-dispatch,
  //    a second startupOnly returns immediately while pending, and regular progressCamera joins the unfinished task.
  let enteredStart!: () => void;
  let releaseStart!: () => void;
  const startEntered = new Promise<void>((resolve) => {
    enteredStart = resolve;
  });
  const startGate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  state.hostStartHook = async (cameraId) => {
    if (cameraId === CAM_2) {
      enteredStart();
      await startGate;
    }
  };

  const tStart = performance.now();
  const firstFrameProgress = runtime.progressCamera(SITE_A, CAM_2, {
    startupOnly: true,
    maxWaitMs: 30,
  });
  await startEntered;
  await firstFrameProgress;
  assert.ok(
    performance.now() - tStart < 500,
    'startupOnly bounded ACK wait must return promptly while host.start is hung',
  );
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'start' && c.cameraId === CAM_2).length,
    1,
  );

  // Second frame while startup is still in-flight: must return immediately with zero double-dispatch.
  const queriesDuringPending = state.queries.length;
  await runtime.progressCamera(SITE_A, CAM_2, { startupOnly: true, maxWaitMs: 30 });
  assert.equal(state.queries.length, queriesDuringPending, 'pending startup must not double-query');
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'start' && c.cameraId === CAM_2).length,
    1,
    'pending startup must not double-dispatch',
  );

  // Regular GET /status joins the exact same unfinished startup task and waits until host.start settles.
  let statusDone = false;
  const statusJoin = runtime.progressCamera(SITE_A, CAM_2).then(() => {
    statusDone = true;
  });
  await Promise.resolve();
  assert.equal(statusDone, false);
  releaseStart();
  await statusJoin;
  assert.equal(statusDone, true);
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'start' && c.cameraId === CAM_2).length,
    1,
  );
  assert.equal(runtime.activeCount(), 2);

  // Subsequent GET /status after join continues normal in-request progression (task is not stuck/blocked).
  const cam2ClaimsBeforeRenew = state.claimCalls.filter((c) => c.cameraId === CAM_2).length;
  await runtime.progressCamera(SITE_A, CAM_2);
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'status' && c.cameraId === CAM_2).length,
    1,
    'subsequent GET /status after join must poll active owner cleanly',
  );
  assert.equal(
    state.claimCalls.filter((c) => c.cameraId === CAM_2).length,
    cam2ClaimsBeforeRenew + 1,
    'subsequent GET /status after join must renew active owner cleanly',
  );

  // 6. Startup failure records cooldown; subsequent startupOnly calls within cooldown do zero work.
  state.hostStartHook = undefined;
  state.candidates.push({
    siteId: SITE_A,
    cameraId: CAM_3,
    cameraExternalId: 'cam-3',
    leaseId: LEASE_1,
  });
  state.authorizedLeases.set(CAM_3, { cameraExternalId: 'cam-3', leaseId: LEASE_1 });
  state.hostStartBehavior.set(CAM_3, 'STOPPED_ERROR');

  await runtime.progressCamera(SITE_A, CAM_3, { startupOnly: true });
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'start' && c.cameraId === CAM_3).length,
    1,
  );
  assert.equal(runtime.activeCount(), 2);

  const queriesInCooldown = state.queries.length;
  state.nowMs += 5_000;
  await runtime.progressCamera(SITE_A, CAM_3, { startupOnly: true });
  assert.equal(state.queries.length, queriesInCooldown, 'startupOnly must honor failure cooldown');
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'start' && c.cameraId === CAM_3).length,
    1,
  );

  // 7. Hung-then-failing startup opened by POST /frames: GET /status joins the unfinished task,
  //    resolves cleanly on STOPPED_ERROR without leaking lock/blocked task, and recovers after cooldown.
  state.nowMs += 31_000;
  let cam3Entered!: () => void;
  let cam3Release!: () => void;
  const cam3StartEntered = new Promise<void>((resolve) => {
    cam3Entered = resolve;
  });
  const cam3StartGate = new Promise<void>((resolve) => {
    cam3Release = resolve;
  });
  state.hostStartHook = async (cameraId) => {
    if (cameraId === CAM_3) {
      cam3Entered();
      await cam3StartGate;
    }
  };

  const cam3FrameStart = runtime.progressCamera(SITE_A, CAM_3, {
    startupOnly: true,
    maxWaitMs: 30,
  });
  await cam3StartEntered;
  await cam3FrameStart;
  assert.equal(
    state.hostCalls.filter((c) => c.action === 'start' && c.cameraId === CAM_3).length,
    2,
  );

  let statusFailDone = false;
  const statusJoinFail = runtime.progressCamera(SITE_A, CAM_3).then(() => {
    statusFailDone = true;
  });
  await Promise.resolve();
  assert.equal(statusFailDone, false, 'GET /status must wait on unfinished failing startup task');
  cam3Release();
  await statusJoinFail;
  assert.equal(statusFailDone, true, 'GET /status join must settle cleanly on startup failure');
  assert.equal(
    state.heldLocks.has(CAM_3),
    false,
    'failed joined startup must release dispatch lock',
  );
  assert.equal(runtime.activeCount(), 2);
  assert.equal(runtime.fencedCount(), 0);

  // Verify CAM_3 is not stuck in cameraTasks/startingCameras: after cooldown, GET /status starts it.
  state.hostStartHook = undefined;
  state.hostStartBehavior.delete(CAM_3);
  state.nowMs += 31_000;
  await runtime.progressCamera(SITE_A, CAM_3);
  assert.equal(
    runtime.activeCount(),
    3,
    'CAM_3 must recover cleanly via GET /status after cooldown',
  );

  await runtime.onModuleDestroy();
});

test('successful uploads reconcile an abandoned owner once when dispatch ticks and GET status stop', async () => {
  const { state, runtime } = createRuntimeHarness();
  state.candidates = [
    { siteId: SITE_A, cameraId: CAM_1, cameraExternalId: 'cam-1', leaseId: LEASE_1 },
  ];
  state.authorizedLeases.set(CAM_1, { cameraExternalId: 'cam-1', leaseId: LEASE_1 });
  const upload = (site = SITE_A) => runtime.progressCamera(site, CAM_1, { startupOnly: true });
  await upload();
  assert.equal(runtime.activeCount(), 1);
  state.hostStateReplies.set(GEN_1, 'STOPPED');
  state.nowMs += 3999;
  await upload();
  assert.equal(state.hostCalls.filter((c) => c.action === 'status').length, 0);
  state.nowMs += 1;
  await upload(SITE_B);
  assert.equal(state.hostCalls.filter((c) => c.action === 'status').length, 0);
  await Promise.all([upload(), upload(), upload()]);
  await runtime.waitForIdle();
  assert.equal(state.hostCalls.filter((c) => c.action === 'status').length, 1);
  assert.deepEqual(
    state.hostCalls.filter((c) => c.action === 'start').map((c) => c.generationId),
    [GEN_1, GEN_2],
  );
  assert.ok(state.revokedGenerations.some((r) => r.generationId === GEN_1));
  state.nowMs += 3000;
  await runtime.progressCamera(SITE_A, CAM_1);
  state.nowMs += 2000;
  await upload();
  assert.equal(state.hostCalls.filter((c) => c.action === 'status').length, 2);
  state.authorizedLeases.delete(CAM_1);
  state.nowMs += 4000;
  await upload();
  assert.equal(runtime.activeCount(), 0);
  assert.equal(state.hostCalls.filter((c) => c.action === 'start').length, 2);
  await runtime.onModuleDestroy();
});
