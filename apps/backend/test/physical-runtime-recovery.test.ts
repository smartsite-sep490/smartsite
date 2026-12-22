import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Logger } from '@nestjs/common';
import { CameraPhysicalRecoveryService } from '../src/modules/cameras/camera-physical-recovery.service.js';
import type { CameraSourceService } from '../src/modules/cameras/camera-source.service.js';
import {
  PHYSICAL_RECOVERY_BUDGET_EXHAUSTED_REASON,
  PhysicalRuntimeRecovery,
  type PhysicalRecoveryCandidate,
  type PhysicalRecoveryBudgetExhaustedReason,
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
function forCamera(cameraId: string) {
  const row = candidate();
  row.cameraId = row.status.generationBinding.cameraId = cameraId;
  return row;
}

test('background cooldown survives reordered host fields and rechecks the exact generation', async () => {
  let now = 0;
  let probes = 0;
  const started: string[] = [];
  const recovery = new PhysicalRuntimeRecovery(
    async () => {
      const row = candidate();
      if (++probes % 2 === 0) {
        const { generationBinding, ...status } = row.status;
        const { cameraId, ...generation } = generationBinding;
        row.status = { ...status, generationBinding: { ...generation, cameraId } };
      }
      return row;
    },
    async (row, recheck) => {
      if (await recheck()) started.push(row.status.generationBinding.workerGenerationId);
    },
    () => now,
  );
  for (now of [0, 15_000, 30_000, 60_000]) {
    await recovery.progress('site', 'camera', 'background');
    assert.equal(started.length, now < 30_000 ? 0 : 1);
  }
  assert.deepEqual(started, ['generation']);
});

test('background recovery only resumes the requested Site and bound camera after a full cooldown', async () => {
  for (const mismatch of ['site', 'camera', 'binding']) {
    let now = 0;
    let starts = 0;
    const row = candidate();
    if (mismatch === 'site') row.siteId = 'another-site';
    if (mismatch === 'camera') row.cameraId = 'another-camera';
    if (mismatch === 'binding') row.status.generationBinding.cameraId = 'another-camera';
    const recovery = new PhysicalRuntimeRecovery(
      async () => structuredClone(row),
      async (_, recheck) => {
        if (await recheck()) starts++;
      },
      () => now,
    );
    const tick = async () => {
      await recovery.progress('site', 'camera', 'background');
      now += 30_000;
    };
    await tick();
    await tick();
    assert.equal(starts, 0, mismatch);
    Object.assign(row, candidate());
    await tick();
    assert.equal(starts, 0);
    await tick();
    assert.equal(starts, 1);
    await recovery.onModuleDestroy();
  }
});

test('without viewers the timer waits for memory, resumes once and stops on shutdown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0,
    starts = 0,
    scans = 0;
  t.mock.method(performance, 'now', () => now);
  const row = candidate();
  row.status.resourcesReady = false;
  row.status.resourceReason = 'MEMORY_LOW';
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () => {
      scans++;
      return [{ siteId: 'site', cameraId: 'camera' }];
    },
    physicalRuntimeCandidate: async () => row,
    resumeAfterRuntimeExit: async (source: unknown, recheck: () => Promise<boolean>) => {
      assert.deepEqual(source, {
        cameraId: 'camera',
        generationId: 'generation',
        streamSessionId: 'session',
      });
      assert.ok(await recheck());
      starts++;
    },
  } as unknown as CameraSourceService);
  async function tick() {
    now += 30000;
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  service.onApplicationBootstrap();
  await tick();
  await tick();
  assert.equal(starts, 0);
  row.status.resourcesReady = true;
  row.status.resourceReason = 'READY';
  await tick();
  assert.equal(starts, 0);
  await tick();
  await tick();
  assert.equal(starts, 1);
  await service.onModuleDestroy();
  const before = scans;
  await tick();
  assert.equal(scans, before);
});

test('without viewers a preflight outage on a shared host only defers the affected camera', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const starts: string[] = [];
  let blocked = true;
  let deferred: string | undefined;
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () =>
      ['a', 'b'].map((cameraId) => ({ siteId: 'site', cameraId })),
    physicalRuntimeCandidate: async (_site: string, cameraId: string) => {
      const row = candidate();
      row.cameraId = row.status.generationBinding.cameraId = cameraId;
      row.status.generationBinding.workerGenerationId = 'generation-' + cameraId;
      row.status.generationBinding.streamSessionId = 'session-' + cameraId;
      return row;
    },
    resumeAfterRuntimeExit: async (
      { cameraId }: { cameraId: string },
      beforePrepare: () => Promise<boolean>,
    ) => {
      if (blocked && !deferred) {
        deferred = cameraId;
        throw new Error('capability lookup unavailable');
      }
      if (!(await beforePrepare())) return;
      starts.push(cameraId);
      if (cameraId !== deferred) throw new Error('lost reply after dispatch');
    },
  } as unknown as CameraSourceService);
  async function tick() {
    now += 30000;
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  service.onApplicationBootstrap();
  try {
    await tick();
    await tick();
    blocked = false;
    assert.ok(deferred);
    const sibling = deferred === 'a' ? 'b' : 'a';
    await tick();
    assert.deepEqual(starts, [sibling], 'the deferred camera must earn a new observation window');
    await tick();
    await tick();
    await tick();
    assert.deepEqual(
      starts,
      [sibling, deferred],
      'recover both without replaying the uncertain command',
    );
  } finally {
    await service.onModuleDestroy();
  }
});

test('a third camera cannot starve behind alternating preflight failures without viewers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const starts: string[] = [];
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () =>
      ['a', 'b', 'c'].map((cameraId) => ({ siteId: 'site', cameraId })),
    physicalRuntimeCandidate: async (_site: string, cameraId: string) => {
      // Even when scheduled first, c completes after a and b acquire their host.
      if (cameraId === 'c') await Promise.resolve();
      const row = candidate();
      row.cameraId = row.status.generationBinding.cameraId = cameraId;
      row.status.generationBinding.workerGenerationId = 'generation-' + cameraId;
      row.status.generationBinding.streamSessionId = 'session-' + cameraId;
      return row;
    },
    resumeAfterRuntimeExit: async (
      { cameraId }: { cameraId: string },
      beforePrepare: () => Promise<boolean>,
    ) => {
      if (cameraId !== 'c') throw new Error('preflight unavailable');
      if (await beforePrepare()) starts.push(cameraId);
    },
  } as unknown as CameraSourceService);
  service.onApplicationBootstrap();
  try {
    for (let i = 0; i < 8; i++) {
      now += 30000;
      t.mock.timers.tick(30000);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(starts, ['c']);
  } finally {
    await service.onModuleDestroy();
  }
});

test('a viewer does not wait on a slow background camera probe or start a second one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let probes = 0;
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () => [{ siteId: 'site', cameraId: 'camera' }],
    physicalRuntimeCandidate: async () => {
      probes++;
      await blocked;
      return candidate();
    },
  } as unknown as CameraSourceService);
  service.onApplicationBootstrap();
  try {
    t.mock.timers.tick(30000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(probes, 1);
    const viewer = service.progress('site', 'camera').then(() => 'ready');
    const nextTick = new Promise((resolve) => setImmediate(() => resolve('blocked')));
    assert.equal(await Promise.race([viewer, nextTick]), 'ready');
    assert.equal(probes, 1);
  } finally {
    release();
    await service.onModuleDestroy();
  }
});

test('four cameras waiting on one AI host do not block a ready camera on another host', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const starts: string[] = [];
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () =>
      ['other4', 'a', 'b', 'c', 'd', 'other1', 'other2', 'other3'].map((cameraId) => ({
        siteId: 'site',
        cameraId,
      })),
    physicalRuntimeCandidate: async (_site: string, cameraId: string) => {
      const row = candidate();
      row.cameraId = row.status.generationBinding.cameraId = cameraId;
      if (cameraId.startsWith('other')) row.origin = 'https://other.example.test';
      return row;
    },
    resumeAfterRuntimeExit: async (
      { cameraId }: { cameraId: string },
      check: () => Promise<boolean>,
    ) => {
      if (!cameraId.startsWith('other')) await gate;
      if (await check()) starts.push(cameraId);
    },
  } as unknown as CameraSourceService);
  service.onApplicationBootstrap();
  try {
    for (let i = 0; i < 2; i++) {
      now += 30000;
      t.mock.timers.tick(30000);
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(starts, ['other1', 'other2', 'other3', 'other4']);
  } finally {
    release();
    await service.onModuleDestroy();
  }
  assert.deepEqual(starts, ['other1', 'other2', 'other3', 'other4']);
});

test('unreachable cold host with five cameras occupies one slot and never blocks an independent healthy host', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  let deadGateRelease!: () => void;
  let deadGate = new Promise<void>((resolve) => {
    deadGateRelease = resolve;
  });
  let failDiscovery = false;
  let includeHealthy2 = false;
  let deadProbes = 0;
  let healthyProbes = 0;
  let healthy2Probes = 0;
  const starts: string[] = [];

  const resetDeadGate = () => {
    deadGate = new Promise<void>((resolve) => {
      deadGateRelease = resolve;
    });
  };

  const buildTargets = () => {
    if (failDiscovery) throw new Error('discovery temporarily unavailable');
    return [
      ...['dead1', 'dead2', 'dead3', 'dead4', 'dead5'].map((cameraId) => ({
        siteId: 'site',
        cameraId,
        origin: 'https://dead.example.test',
      })),
      { siteId: 'site', cameraId: 'healthy1', origin: 'https://healthy.example.test' },
      ...(includeHealthy2
        ? [{ siteId: 'site', cameraId: 'healthy2', origin: 'https://healthy.example.test' }]
        : []),
    ];
  };

  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () => buildTargets(),
    physicalRuntimeCandidate: async (_site: string, cameraId: string) => {
      if (cameraId.startsWith('dead')) {
        deadProbes++;
        await deadGate;
        throw new Error('host unreachable');
      }
      if (cameraId === 'healthy1') healthyProbes++;
      if (cameraId === 'healthy2') healthy2Probes++;
      const row = candidate();
      row.cameraId = row.status.generationBinding.cameraId = cameraId;
      row.origin = 'https://healthy.example.test';
      return row;
    },
    resumeAfterRuntimeExit: async (
      { cameraId }: { cameraId: string },
      check: () => Promise<boolean>,
    ) => {
      if (await check()) starts.push(cameraId);
    },
  } as unknown as CameraSourceService);

  service.onApplicationBootstrap();
  try {
    // Sweep 1 (cold start): dead host must occupy 1 slot and never block healthy1.
    now += 30000;
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(deadProbes, 1);
    assert.equal(healthyProbes, 1);
    deadGateRelease();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(deadProbes, 5);

    // Sweep 2 (still unreachable dead host): healthy1 restarts while dead1..5 await deadGate.
    resetDeadGate();
    deadProbes = 0;
    now += 30000;
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(deadProbes, 1);
    assert.deepEqual(starts, ['healthy1']);
    deadGateRelease();
    await new Promise<void>((resolve) => setImmediate(resolve));

    // Sweep 3: failed discovery clears zero-start entries via retainScope([]).
    failDiscovery = true;
    now += 30000;
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));

    // Sweep 4 (post-discovery-outage + new healthy2 camera): dead host still takes only 1 slot.
    failDiscovery = false;
    includeHealthy2 = true;
    resetDeadGate();
    deadProbes = 0;
    now += 30000;
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(deadProbes, 1);
    assert.equal(healthy2Probes, 1);
    deadGateRelease();
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    deadGateRelease();
    await service.onModuleDestroy();
  }
});

test('scheduling origin hint never overrides fresh probe authority or host serialization', async () => {
  let now = 0;
  let activeResumes = 0;
  let maxConcurrentResumes = 0;
  const starts: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const recovery = new PhysicalRuntimeRecovery(
    async (_site, cameraId) => {
      if (cameraId === 'removed') return null;
      const row = candidate();
      row.cameraId = row.status.generationBinding.cameraId = cameraId;
      row.origin = 'https://actual-host.example.test';
      return row;
    },
    async (row, recheck) => {
      activeResumes++;
      maxConcurrentResumes = Math.max(maxConcurrentResumes, activeResumes);
      try {
        if (!(await recheck())) return;
        starts.push(row.cameraId);
        if (starts.length === 1) await firstGate;
      } finally {
        activeResumes--;
      }
    },
    () => now,
    1000,
  );

  const grouped = recovery.groupByHost([
    { siteId: 'site', cameraId: 'a', origin: 'https://hint-1.example.test' },
    { siteId: 'site', cameraId: 'b', origin: 'https://hint-1.example.test' },
    { siteId: 'site', cameraId: 'removed', origin: 'https://hint-2.example.test' },
  ]);
  assert.deepEqual(
    grouped.map((g) => g.map((item) => item.cameraId)),
    [['a', 'b'], ['removed']],
  );

  await Promise.all([
    recovery.progress('site', 'a', 'background'),
    recovery.progress('site', 'b', 'background'),
    recovery.progress('site', 'removed', 'background'),
  ]);
  assert.deepEqual(starts, []);

  now = 1000;
  const inflight = Promise.all([
    recovery.progress('site', 'a', 'background'),
    recovery.progress('site', 'b', 'background'),
    recovery.progress('site', 'removed', 'background'),
  ]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(activeResumes, 1);
  releaseFirst();
  await inflight;

  assert.equal(maxConcurrentResumes, 1);
  assert.deepEqual(starts.sort(), ['a', 'b']);
  await recovery.onModuleDestroy();
});

test('background discovery stays idle when disabled, never overlaps and drains before shutdown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let enabled = false,
    reads = 0,
    probes = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => enabled,
    backgroundRecoveryTargetsWithOrigin: async () => {
      reads++;
      await gate;
      return [{ siteId: 'site', cameraId: 'camera' }];
    },
    physicalRuntimeCandidate: async () => {
      probes++;
      return candidate();
    },
  } as unknown as CameraSourceService);
  service.onApplicationBootstrap();
  t.mock.timers.tick(60000);
  assert.equal(reads, 0);
  enabled = true;
  service.onApplicationBootstrap();
  t.mock.timers.tick(30000);
  t.mock.timers.tick(90000);
  assert.equal(reads, 1);
  const shutdown = service.onModuleDestroy();
  release();
  await shutdown;
  t.mock.timers.tick(60000);
  assert.equal(reads, 1);
  assert.equal(probes, 0);
});

test('losing the assignment during a final probe invalidates the in-flight readiness window', async () => {
  let now = 0,
    reads = 0,
    starts = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async () => {
      if (++reads === 4) recovery.retainScope([]);
      return candidate();
    },
    async (_, gate) => {
      if (await gate()) starts++;
    },
    () => now,
    1000,
    1,
  );
  for (now of [0, 1000, 2000]) await recovery.progress('site', 'camera');
  assert.equal(starts, 0);
  now = 3000;
  await recovery.progress('site', 'camera');
  assert.equal(starts, 1);
  await recovery.onModuleDestroy();
});

test('assignment removal resets readiness without erasing attempted generations', async () => {
  let now = 0,
    starts = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async () => candidate(),
    async () => {
      starts++;
    },
    () => now,
    1000,
  );
  await recovery.progress('site', 'camera');
  recovery.retainScope([]);
  now = 1000;
  await recovery.progress('site', 'camera');
  assert.equal(starts, 0);
  now = 2000;
  await recovery.progress('site', 'camera');
  assert.equal(starts, 1);
  recovery.retainScope([]);
  for (now of [3000, 4000]) await recovery.progress('site', 'camera');
  assert.equal(starts, 1);
});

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
  // Editing geometry does not authorize retrying an already attempted generation.
  assert.ok(row.viewRevision !== null);
  row.viewRevision++;
  for (now of [10000, 11000]) await recovery.progress('site', 'camera');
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

test('queued background cameras recheck memory after the preceding startup and release the host', async () => {
  let now = 0;
  let low = false;
  const starts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const recovery = new PhysicalRuntimeRecovery(
    async (_site, cameraId) => {
      const row = candidate();
      row.cameraId = row.status.generationBinding.cameraId = cameraId;
      if (low && cameraId === 'b') {
        row.status.resourcesReady = false;
        row.status.resourceReason = 'MEMORY_LOW';
      }
      return row;
    },
    async (row, recheck) => {
      if (!(await recheck())) return;
      starts.push(row.cameraId);
      if (row.cameraId === 'a') await gate;
    },
    () => now,
    1000,
  );
  const sweep = () =>
    Promise.all(['a', 'b', 'c'].map((id) => recovery.progress('site', id, 'background')));
  await sweep();
  now = 1000;
  const pending = sweep();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(starts, ['a']);
  low = true;
  release();
  await pending;
  assert.deepEqual(starts, ['a', 'c']);
  low = false;
  now += 1000;
  await sweep();
  assert.deepEqual(starts, ['a', 'c']);
  now += 1000;
  await sweep();
  assert.deepEqual(starts, ['a', 'c', 'b']);
  await recovery.onModuleDestroy();
});

test('one host startup allocation is held across distinct camera requests', async () => {
  let now = 0,
    calls = 0;
  let release!: () => void;
  const wait = new Promise<void>((r) => {
    release = r;
  });
  const recovery = new PhysicalRuntimeRecovery(
    async (_site, cameraId) => forCamera(cameraId),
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

test('retired cameras free live capacity without restoring spent generations or start budgets', async () => {
  let now = 0;
  let generation = 'original';
  const starts: string[] = [];
  const recovery = new PhysicalRuntimeRecovery(
    async (_site, id) => {
      const row = candidate();
      row.cameraId = id;
      row.status.generationBinding.cameraId = id;
      row.status.generationBinding.workerGenerationId = generation;
      return row;
    },
    async (row) => {
      starts.push(row.cameraId);
    },
    () => now,
    1000,
    2,
  );
  const poll = async (id: string) => {
    await recovery.progress('site', id, 'background');
    now += 1000;
    await recovery.progress('site', id, 'background');
    now += 1000;
  };
  for (let i = 0; i < 128; i++) await poll('old-' + i);
  assert.equal(starts.length, 128);
  recovery.retainScope([{ siteId: 'site', cameraId: 'new' }]);
  await poll('new');
  assert.equal(starts.at(-1), 'new');
  await poll('old-0');
  assert.equal(starts.length, 129);
  generation = 'second';
  await poll('old-0');
  assert.equal(starts.length, 130);
  recovery.retainScope([]);
  generation = 'third';
  await poll('old-0');
  assert.equal(starts.length, 130);
  await recovery.onModuleDestroy();
});

test('full attempt history denies new starts but preserves recovery for a known camera', async () => {
  let now = 0;
  let generation = 'first';
  const blocked: string[] = [];
  let starts = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async (_site, id) => {
      const row = candidate();
      row.cameraId = id;
      row.status.generationBinding.cameraId = id;
      row.status.generationBinding.workerGenerationId = generation;
      return row;
    },
    async () => {
      starts++;
    },
    () => now,
    1000,
    2,
    undefined,
    (id, reason) => blocked.push(id + '-' + reason),
  );
  const poll = async (id: string) => {
    for (let i = 0; i < 3; i++) {
      await recovery.progress('site', id, 'background');
      now += 1000;
    }
  };
  for (let i = 0; i < 256; i++) {
    recovery.retainScope([]);
    await poll(String(i));
  }
  await poll('overflow');
  assert.equal(starts, 256);
  assert.deepEqual(blocked, ['overflow-PHYSICAL_RECOVERY_HISTORY_FULL']);
  await poll('0');
  assert.equal(starts, 256);
  generation = 'next';
  await poll('0');
  assert.equal(starts, 257);
  await recovery.onModuleDestroy();
});

test('negative/browser lookups cannot consume the physical recovery budget', async () => {
  let now = 0,
    calls = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async (_site, id) => (id === 'physical' ? forCamera(id) : null),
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

test('memory loss at either final check requires a new cooldown without spending a start', async () => {
  for (const refusedRead of [3, 4]) {
    let now = 0,
      reads = 0,
      starts = 0;
    const recovery = new PhysicalRuntimeRecovery(
      async () => {
        const row = candidate();
        if (++reads === refusedRead) {
          row.status.resourcesReady = false;
          row.status.resourceReason = 'MEMORY_LOW';
        }
        return row;
      },
      async (_, beforePrepare) => {
        if (!(await beforePrepare())) throw Error('prepare blocked');
        starts++;
      },
      () => now,
      1000,
      1,
    );
    for (now of [0, 1000, 2000]) await recovery.progress('site', 'camera');
    assert.equal(starts, 0, 'readiness must be stable again');
    now = 3000;
    await recovery.progress('site', 'camera');
    assert.equal(starts, 1, 'a blocked prepare has not started a process');
    await recovery.onModuleDestroy();
  }
});

test('a failed final runtime probe retries after fresh headroom without spending a start', async () => {
  let now = 0,
    reads = 0,
    starts = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async () => {
      if (++reads === 4) throw new Error('runtime probe timed out');
      return candidate();
    },
    async (_, beforePrepare) => {
      if (await beforePrepare()) starts++;
    },
    () => now,
    1000,
    1,
  );
  for (now of [0, 1000, 2000]) await recovery.progress('site', 'camera');
  assert.equal(starts, 0);
  now = 3000;
  await recovery.progress('site', 'camera');
  assert.equal(starts, 1);
  await recovery.onModuleDestroy();
});

test('a timeout after prepare was permitted keeps the same generation fenced', async () => {
  let now = 0,
    starts = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async () => candidate(),
    async (_, beforePrepare) => {
      if (!(await beforePrepare())) return;
      starts++;
      throw new Error('response lost after dispatch');
    },
    () => now,
    1000,
  );
  for (now of [0, 1000, 2000, 3000, 4000]) await recovery.progress('site', 'camera');
  assert.equal(starts, 1);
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

test('emits budget exhaustion once per exhaustion window per camera on real blocked attempts and resets after window', async () => {
  let now = 0;
  const rows = new Map<string, PhysicalRecoveryCandidate>();
  const startsByCamera = new Map<string, number>();
  const exhausted: Array<{ cameraId: string; reasonCode: PhysicalRecoveryBudgetExhaustedReason }> =
    [];

  const setCandidate = (
    cameraId: string,
    generationId: string,
    state: PhysicalRecoveryCandidate['status']['state'] = 'EXITED',
  ) => {
    const row = candidate();
    row.cameraId = row.status.generationBinding.cameraId = cameraId;
    row.status.generationBinding.workerGenerationId = generationId;
    row.status.state = state;
    rows.set(cameraId, row);
    return row;
  };

  const recovery = new PhysicalRuntimeRecovery(
    async (_site, cameraId) => structuredClone(rows.get(cameraId) ?? null),
    async (row, beforePrepare) => {
      if (!(await beforePrepare())) return;
      startsByCamera.set(row.cameraId, (startsByCamera.get(row.cameraId) ?? 0) + 1);
    },
    () => now,
    1000,
    3,
    () => {},
    (cameraId, reasonCode) => {
      exhausted.push({ cameraId, reasonCode });
    },
  );

  try {
    // Spend all 3 starts across distinct generations; no exhaustion warning during valid starts.
    for (let i = 0; i < 3; i++) {
      setCandidate('camera', `g${i}`);
      now += 1000;
      await recovery.progress('site', 'camera');
      now += 1000;
      await recovery.progress('site', 'camera');
    }
    assert.equal(startsByCamera.get('camera'), 3);
    assert.deepEqual(exhausted, []);

    // Re-observing the already-attempted generation g2 must not emit a budget exhaustion warning.
    now += 1000;
    await recovery.progress('site', 'camera');
    now += 1000;
    await recovery.progress('site', 'camera');
    assert.deepEqual(exhausted, []);

    // Unattempted generation g3: first observation starts cooldown (no emit yet),
    // second observation after cooldown hits budget exhaustion ONCE, later polls stay silent.
    setCandidate('camera', 'g3');
    now += 1000;
    await recovery.progress('site', 'camera');
    assert.deepEqual(exhausted, []);

    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(startsByCamera.get('camera'), 3);
    assert.deepEqual(exhausted, [
      { cameraId: 'camera', reasonCode: PHYSICAL_RECOVERY_BUDGET_EXHAUSTED_REASON },
    ]);

    now += 1000;
    await recovery.progress('site', 'camera');
    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(exhausted.length, 1);

    // Unrelated camera-b keeps an independent budget and emits only after exhausting its own starts.
    setCandidate('camera-b', 'b0');
    now += 1000;
    await recovery.progress('site', 'camera-b');
    now += 1000;
    await recovery.progress('site', 'camera-b');
    assert.equal(startsByCamera.get('camera-b'), 1);
    assert.equal(exhausted.length, 1);

    // Exiting ready EXITED state (RUNNING -> EXITED) resets the exhaustion window, not spent starts.
    setCandidate('camera', 'g3', 'RUNNING');
    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(exhausted.length, 1);

    setCandidate('camera', 'g3', 'EXITED');
    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(exhausted.length, 1, 'new window must observe cooldown before emitting');

    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(startsByCamera.get('camera'), 3);
    assert.equal(exhausted.length, 2);

    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(exhausted.length, 2);

    // Losing assignment scope (retainScope) also resets the diagnostic window cleanly.
    recovery.retainScope([{ siteId: 'site', cameraId: 'camera-b' }]);
    setCandidate('camera', 'g4', 'EXITED');
    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(exhausted.length, 2);

    now += 1000;
    await recovery.progress('site', 'camera');
    assert.equal(startsByCamera.get('camera'), 3);
    assert.equal(exhausted.length, 3);
  } finally {
    await recovery.onModuleDestroy();
  }
});

test('without viewers CameraPhysicalRecoveryService logs safe budget exhaustion once per window without secrets and resets after window', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  let starts = 0;
  t.mock.method(performance, 'now', () => now);
  const warnings: unknown[] = [];
  t.mock.method(Logger.prototype, 'warn', (message: unknown) => {
    warnings.push(message);
  });

  const row = candidate();
  row.origin = 'https://operator:secret-token@private-ai.example.test';
  row.bundleSha256 = 'b'.repeat(64);
  row.status.generationBinding.streamSessionId = 'secret-stream-session';
  row.status.generationBinding.workerGenerationId = 'gen-0';

  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () => [{ siteId: 'site', cameraId: 'camera' }],
    physicalRuntimeCandidate: async () => structuredClone(row),
    resumeAfterRuntimeExit: async (_source: unknown, beforePrepare: () => Promise<boolean>) => {
      if (!(await beforePrepare())) return;
      starts++;
      row.status.generationBinding.workerGenerationId = `gen-${starts}`;
    },
  } as unknown as CameraSourceService);

  async function tick() {
    now += 30000;
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  const exhaustionWarnings = () =>
    warnings.filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === 'object' &&
        entry !== null &&
        'event' in entry &&
        entry.event === 'PHYSICAL_RECOVERY_BUDGET_EXHAUSTED',
    );

  service.onApplicationBootstrap();
  try {
    // 3 successful background recoveries -> 6 sweeps total (no exhaustion warnings).
    for (let i = 0; i < 6; i++) await tick();
    assert.equal(starts, 3);
    assert.equal(exhaustionWarnings().length, 0);

    // First observation of unattempted gen-3 starts cooldown only.
    await tick();
    assert.equal(exhaustionWarnings().length, 0);

    // Cooldown complete while exhausted: emits safe structured warning once without secrets.
    await tick();
    assert.equal(starts, 3);
    assert.equal(exhaustionWarnings().length, 1);
    const firstWarning = exhaustionWarnings()[0]!;
    assert.deepEqual(Object.keys(firstWarning).sort(), ['cameraId', 'event', 'reasonCode']);
    assert.deepEqual(firstWarning, {
      event: 'PHYSICAL_RECOVERY_BUDGET_EXHAUSTED',
      cameraId: 'camera',
      reasonCode: PHYSICAL_RECOVERY_BUDGET_EXHAUSTED_REASON,
    });
    const serialized = JSON.stringify(firstWarning);
    for (const secretFragment of [
      'operator',
      'secret-token',
      'private-ai.example.test',
      'b'.repeat(64),
      'secret-stream-session',
    ]) {
      assert.equal(serialized.includes(secretFragment), false);
    }

    // Repeated ticks in the same exhaustion window do not duplicate warnings or starts.
    await tick();
    await tick();
    assert.equal(starts, 3);
    assert.equal(exhaustionWarnings().length, 1);

    // Leaving EXITED state (RUNNING) and re-entering EXITED resets the exhaustion window.
    row.status.state = 'RUNNING';
    await tick();
    assert.equal(exhaustionWarnings().length, 1);

    row.status.state = 'EXITED';
    await tick();
    assert.equal(exhaustionWarnings().length, 1);

    await tick();
    assert.equal(starts, 3);
    assert.equal(exhaustionWarnings().length, 2);

    await tick();
    assert.equal(exhaustionWarnings().length, 2);
  } finally {
    await service.onModuleDestroy();
  }
});

test('recovers a capture-only generation without viewers and fences the previous host', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);

  const rowA: PhysicalRecoveryCandidate = {
    siteId: 'site',
    cameraId: 'A',
    hostId: 'host-1',
    origin: 'https://host-1.example.test',
    configurationVersion: 1,
    viewRevision: null,
    bundleSha256: null,
    status: {
      schemaVersion: '1.0.0',
      sourceRevision: 1,
      generationBinding: {
        cameraId: 'A',
        workerGenerationId: 'gen-a-1',
        streamSessionId: 'session-a-1',
      },
      state: 'EXITED',
      admissionConfigured: true,
      resourcesReady: false,
      resourceReason: 'MEMORY_LOW',
    },
  };

  const rowB: PhysicalRecoveryCandidate = {
    siteId: 'site',
    cameraId: 'B',
    hostId: 'host-1',
    origin: 'https://host-1.example.test',
    configurationVersion: 1,
    viewRevision: null,
    bundleSha256: null,
    status: {
      schemaVersion: '1.0.0',
      sourceRevision: 1,
      generationBinding: {
        cameraId: 'B',
        workerGenerationId: 'gen-b-1',
        streamSessionId: 'session-b-1',
      },
      state: 'RUNNING',
      admissionConfigured: true,
      resourcesReady: false,
      resourceReason: 'NOT_CHECKED',
    },
  };

  let includeAInScope = true;
  let throwOnProbeA = false;
  let transitionHostBeforePrepare = false;
  let hostTransitionFenced = false;
  let observedBPolls = 0;
  let staleGenerationStarts = 0;
  const resumedCameras: string[] = [];

  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () => [
      ...(includeAInScope ? [{ siteId: 'site', cameraId: 'A', origin: rowA.origin }] : []),
      { siteId: 'site', cameraId: 'B', origin: rowB.origin },
    ],
    physicalRuntimeCandidate: async (siteId: string, cameraId: string) => {
      assert.equal(siteId, 'site');
      if (cameraId === 'B') {
        if (rowB.status.state === 'RUNNING') {
          observedBPolls++;
        }
        return structuredClone(rowB);
      }
      if (!includeAInScope) return null;
      if (throwOnProbeA) throw new Error('host status uncertain');
      return structuredClone(rowA);
    },
    resumeAfterRuntimeExit: async (
      {
        cameraId,
        generationId,
        streamSessionId,
      }: { cameraId: string; generationId: string; streamSessionId: string },
      beforePrepare: () => Promise<boolean>,
    ) => {
      if (transitionHostBeforePrepare && cameraId === 'A' && generationId === 'gen-a-2') {
        transitionHostBeforePrepare = false;
        rowA.hostId = 'host-2';
        rowA.origin = 'https://host-2.example.test';
        rowA.status.sourceRevision = 2;
        rowA.status.generationBinding.workerGenerationId = 'gen-a-3';
        rowA.status.generationBinding.streamSessionId = 'session-a-3';
        rowA.status.state = 'EXITED';
        rowA.status.resourcesReady = true;
        rowA.status.resourceReason = 'READY';
        const permitted = await beforePrepare();
        if (!permitted) {
          hostTransitionFenced = true;
          return;
        }
        staleGenerationStarts++;
        resumedCameras.push(cameraId);
        return;
      }

      if (!(await beforePrepare())) return;

      if (cameraId === 'A' && generationId === 'gen-a-1' && streamSessionId === 'session-a-1') {
        assert.equal(rowA.viewRevision, null);
        assert.equal(rowA.bundleSha256, null);
        resumedCameras.push(cameraId);
        rowA.status.generationBinding.workerGenerationId = 'gen-a-2';
        rowA.status.generationBinding.streamSessionId = 'session-a-2';
        rowA.status.state = 'RUNNING';
        rowA.status.resourcesReady = false;
        rowA.status.resourceReason = 'NOT_CHECKED';
        return;
      }

      staleGenerationStarts++;
      resumedCameras.push(cameraId);
    },
  } as unknown as CameraSourceService);

  async function tick() {
    now += 30_000;
    t.mock.timers.tick(30_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  service.onApplicationBootstrap();
  try {
    // This service observes runtime status only. Actual frame sequences belong to media tests.
    await tick();
    assert.equal(observedBPolls, 1);
    await tick();
    assert.deepEqual(resumedCameras, []);

    // Memory headroom recovers on capture-only camera A: cooldown then single resume.
    rowA.status.resourcesReady = true;
    rowA.status.resourceReason = 'READY';
    await tick();
    assert.deepEqual(resumedCameras, []);
    await tick();
    assert.deepEqual(resumedCameras, ['A']);

    // Sweep 5: A runs on gen-a-2 and B is still polled once per sweep.
    await tick();
    assert.equal(observedBPolls, 5);

    // Host transition during preflight must fence the previous host (host-1 / gen-a-2).
    rowA.status.state = 'EXITED';
    rowA.status.resourcesReady = true;
    rowA.status.resourceReason = 'READY';
    await tick();
    transitionHostBeforePrepare = true;
    await tick();
    assert.equal(hostTransitionFenced, true);
    assert.equal(staleGenerationStarts, 0);

    // Re-observing already-spent gen-a-1 on host-1 across two sweeps must remain fenced.
    rowA.hostId = 'host-1';
    rowA.origin = 'https://host-1.example.test';
    rowA.status.sourceRevision = 1;
    rowA.status.generationBinding.workerGenerationId = 'gen-a-1';
    rowA.status.generationBinding.streamSessionId = 'session-a-1';
    rowA.status.state = 'EXITED';
    rowA.status.resourcesReady = true;
    rowA.status.resourceReason = 'READY';
    await tick();
    await tick();
    assert.equal(staleGenerationStarts, 0);

    // Lost permission / assignment removal during cooldown prevents restart.
    rowA.hostId = 'host-2';
    rowA.origin = 'https://host-2.example.test';
    rowA.status.sourceRevision = 2;
    rowA.status.generationBinding.workerGenerationId = 'gen-a-3';
    rowA.status.generationBinding.streamSessionId = 'session-a-3';
    await tick();
    includeAInScope = false;
    await tick();

    // Explicit STOPPED state prevents restart.
    includeAInScope = true;
    rowA.status.generationBinding.workerGenerationId = 'gen-a-4';
    rowA.status.generationBinding.streamSessionId = 'session-a-4';
    rowA.status.state = 'EXITED';
    rowA.status.resourcesReady = true;
    rowA.status.resourceReason = 'READY';
    await tick();
    rowA.status.state = 'STOPPED';
    rowA.status.resourcesReady = false;
    rowA.status.resourceReason = 'NOT_CHECKED';
    await tick();

    // Uncertain states (RECONCILIATION_REQUIRED and probe error) prevent restart.
    rowA.status.generationBinding.workerGenerationId = 'gen-a-5';
    rowA.status.generationBinding.streamSessionId = 'session-a-5';
    rowA.status.state = 'EXITED';
    rowA.status.resourcesReady = true;
    rowA.status.resourceReason = 'READY';
    await tick();
    rowA.status.state = 'RECONCILIATION_REQUIRED';
    rowA.status.resourcesReady = false;
    rowA.status.resourceReason = 'NOT_CHECKED';
    await tick();

    rowA.status.generationBinding.workerGenerationId = 'gen-a-6';
    rowA.status.generationBinding.streamSessionId = 'session-a-6';
    rowA.status.state = 'EXITED';
    rowA.status.resourcesReady = true;
    rowA.status.resourceReason = 'READY';
    await tick();
    throwOnProbeA = true;
    await tick();

    assert.deepEqual(resumedCameras, ['A']);
    assert.equal(observedBPolls, now / 30_000);
    assert.equal(staleGenerationStarts, 0);
  } finally {
    await service.onModuleDestroy();
  }
});

test('sweep renews due owners only, with no viewer and no starts after shutdown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () =>
      ['due', 'healthy'].map((cameraId) => ({
        cameraId,
        siteId: 'site',
        origin: 'edge',
        renewalDue: cameraId === 'due',
      })),
    renewPhysicalLease: async (site: string, id: string, current: () => boolean) => {
      assert.equal(site, 'site');
      assert.ok(current());
      calls.push('renew ' + id);
      return true;
    },
    physicalRuntimeCandidate: async (_: string, id: string) => {
      calls.push('probe ' + id);
      return null;
    },
  } as unknown as CameraSourceService);
  service.onApplicationBootstrap();
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await service.onModuleDestroy();
  t.mock.timers.tick(60000);
  assert.deepEqual(calls, ['renew due', 'probe healthy']);
});

test('slow renewal survives unchanged discovery but loses authority permanently on scope change', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let origin = 'edge';
  let current: (() => boolean) | undefined;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let renewals = 0;
  let probes = 0;
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () => [
      { cameraId: 'A', siteId: 'site', origin, renewalDue: true },
    ],
    renewPhysicalLease: async (_site: string, _id: string, guard: () => boolean) => {
      if (++renewals > 1) return true;
      current = guard;
      await wait;
      return false;
    },
    physicalRuntimeCandidate: async () => {
      probes++;
      return null;
    },
  } as unknown as CameraSourceService);
  const tick = async () => {
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  service.onApplicationBootstrap();
  try {
    await tick();
    await tick();
    assert.equal(renewals, 1);
    assert.equal(current?.(), true);
    origin = 'other';
    await tick();
    assert.equal(current?.(), false);
    origin = 'edge';
    await tick();
    assert.equal(current?.(), false);
  } finally {
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await service.onModuleDestroy();
  }
  assert.equal(probes, 0);
});

test('an early second sweep waits out probe jitter without losing another polling period', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  let starts = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async () => {
      if (!now) now = 180;
      return candidate();
    },
    async (_, recheck) => {
      if (await recheck()) starts++;
    },
    () => now,
  );
  await recovery.progress('site', 'camera', 'background');
  now = 30_000;
  const second = recovery.progress('site', 'camera', 'background');
  now += 179;
  t.mock.timers.tick(179);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(starts, 0);
  now++;
  t.mock.timers.tick(1);
  await second;
  assert.equal(starts, 1);
});

test('scope loss during probe jitter cancels the deferred host inspection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 200;
  let probes = 0;
  const recovery = new PhysicalRuntimeRecovery(
    async () => {
      probes++;
      return candidate();
    },
    async () => assert.fail('cannot resume after removal'),
    () => now,
  );
  await recovery.progress('site', 'camera', 'background');
  now = 30_000;
  const second = recovery.progress('site', 'camera', 'background');
  recovery.retainScope([]);
  now += 200;
  t.mock.timers.tick(200);
  await second;
  assert.equal(probes, 1);
});
