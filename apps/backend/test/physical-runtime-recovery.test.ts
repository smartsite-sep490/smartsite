import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PhysicalRuntimeRecovery,
  type PhysicalRecoveryCandidate,
} from '../src/modules/cameras/physical-runtime-recovery.js';

const base: PhysicalRecoveryCandidate = {
  siteId: 'site',
  cameraId: 'camera',
  hostId: 'host',
  origin: 'https://host.example.test',
  configurationVersion: 1,
  viewRevision: 1,
  bundleSha256: 'a'.repeat(64),
  status: {
    schemaVersion: '1.0.0',
    sourceRevision: 1,
    generationBinding: {
      cameraId: 'camera',
      workerGenerationId: 'generation',
      streamSessionId: 'session',
    },
    state: 'EXITED',
    admissionConfigured: true,
    resourcesReady: true,
    resourceReason: 'READY',
  },
};
const candidate = () => structuredClone(base);

test('requires persistent exact exited evidence, coalesces viewers and never retries same generation', async () => {
  let now = 0,
    calls = 0;
  const row = candidate();
  const recovery = new PhysicalRuntimeRecovery(
    async () => row,
    async (_value, recheck) => {
      assert.equal(await recheck(), true);
      calls++;
    },
    () => now,
    1000,
  );
  await Promise.all([recovery.progress('site', 'camera'), recovery.progress('site', 'camera')]);
  assert.equal(calls, 0);
  now = 1000;
  await Promise.all([recovery.progress('site', 'camera'), recovery.progress('site', 'camera')]);
  assert.equal(calls, 1);
  now = 9000;
  await recovery.progress('site', 'camera');
  assert.equal(calls, 1);
  await recovery.onModuleDestroy();
});

test('memory wait, stopped, running, unknown, changed config and transport errors never start', async () => {
  for (const state of [
    'RUNNING',
    'STOPPED',
    'RECONCILIATION_REQUIRED',
    'MEMORY_LOW',
    'THROW',
    'CHANGED',
  ]) {
    let now = 0,
      calls = 0,
      reads = 0;
    const row = candidate();
    const recovery = new PhysicalRuntimeRecovery(
      async () => {
        reads++;
        if (reads === 1) return row;
        if (state === 'THROW') throw new Error('private host error');
        if (state === 'MEMORY_LOW')
          return {
            ...row,
            status: { ...row.status, resourcesReady: false, resourceReason: 'MEMORY_LOW' },
          };
        if (state === 'CHANGED') return { ...row, viewRevision: 2 };
        return { ...row, status: { ...row.status, state: state as 'STOPPED' } };
      },
      async () => {
        calls++;
      },
      () => now,
      1000,
    );
    await recovery.progress('site', 'camera');
    now = 1000;
    await recovery.progress('site', 'camera');
    assert.equal(calls, 0, state);
    await recovery.onModuleDestroy();
  }
});

test('bounds failed generations at three and rechecks stop before resume', async () => {
  let now = 0,
    calls = 0;
  const row = candidate();
  const recovery = new PhysicalRuntimeRecovery(
    async () => row,
    async () => {
      calls++;
      throw Error('uncertain');
    },
    () => now,
    1000,
  );
  for (let i = 0; i < 5; i++) {
    now += 1000;
    row.status.generationBinding.workerGenerationId = `g${i}`;
    await recovery.progress('site', 'camera');
    now += 1000;
    await recovery.progress('site', 'camera');
  }
  assert.equal(calls, 3);
  await recovery.onModuleDestroy();
  await recovery.progress('site', 'camera');
  assert.equal(calls, 3);
});

test('one host startup allocation is held across distinct camera requests', async () => {
  let now = 0,
    calls = 0;
  let release!: () => void;
  const wait = new Promise<void>((r) => {
    release = r;
  });
  const recovery = new PhysicalRuntimeRecovery(
    async (_site, cameraId) => ({ ...candidate(), cameraId }),
    async () => {
      calls++;
      await wait;
    },
    () => now,
    1000,
  );
  await recovery.progress('site', 'a');
  await recovery.progress('site', 'b');
  now = 1000;
  const first = recovery.progress('site', 'a');
  await new Promise((r) => setImmediate(r));
  await recovery.progress('site', 'b');
  assert.equal(calls, 1);
  release();
  await first;
  await recovery.onModuleDestroy();
});

test('negative/browser lookups cannot consume the physical recovery budget', async () => {
  let now = 0,
    calls = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async (_site, id) => (id === 'physical' ? candidate() : null),
    async () => {
      calls++;
    },
    () => now,
    1000,
  );
  for (let i = 0; i < 140; i++) await recovery.progress('site', `browser-${i}`);
  await recovery.progress('site', 'physical');
  now = 1000;
  await recovery.progress('site', 'physical');
  assert.equal(calls, 1);
  await recovery.onModuleDestroy();
});

test('resource refusal consumes no start and recovery waits for persistent restored headroom', async () => {
  let now = 0,
    calls = 0;
  const row = candidate();
  row.status.resourcesReady = false;
  row.status.resourceReason = 'MEMORY_LOW';
  const recovery = new PhysicalRuntimeRecovery(
    async () => row,
    async () => {
      calls++;
    },
    () => now,
    1000,
    1,
  );
  await recovery.progress('site', 'camera');
  now = 1000;
  await recovery.progress('site', 'camera');
  assert.equal(calls, 0);
  row.status.resourcesReady = true;
  row.status.resourceReason = 'READY';
  now = 2000;
  await recovery.progress('site', 'camera');
  assert.equal(calls, 0);
  now = 3000;
  await recovery.progress('site', 'camera');
  assert.equal(calls, 1);
  await recovery.onModuleDestroy();
});

test('stopping while the final authority recheck waits prevents an automatic restart', async () => {
  let now = 0,
    reads = 0,
    calls = 0,
    release!: (value: PhysicalRecoveryCandidate | null) => void;
  const gate = new Promise<PhysicalRecoveryCandidate | null>((resolve) => {
    release = resolve;
  });
  const recovery = new PhysicalRuntimeRecovery(
    async () => (++reads < 3 ? candidate() : gate),
    async () => {
      calls++;
    },
    () => now,
    1000,
  );
  await recovery.progress('site', 'camera');
  now = 1000;
  const pending = recovery.progress('site', 'camera');
  await new Promise((resolve) => setImmediate(resolve));
  const shutdown = recovery.onModuleDestroy();
  release(candidate());
  await pending;
  await shutdown;
  assert.equal(calls, 0);
});
