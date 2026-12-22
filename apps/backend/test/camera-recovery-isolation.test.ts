import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CameraPhysicalRecoveryService } from '../src/modules/cameras/camera-physical-recovery.service.js';
import type { CameraSourceService } from '../src/modules/cameras/camera-source.service.js';
import {
  PhysicalRuntimeRecovery,
  type PhysicalRecoveryCandidate,
} from '../src/modules/cameras/physical-runtime-recovery.js';

test('inactive recovery windows cannot crowd out a newly exited camera', async () => {
  let now = 0;
  const starts: string[] = [];
  const recovery = new PhysicalRuntimeRecovery(
    async (siteId, cameraId) => ({
      siteId,
      cameraId,
      hostId: 'host',
      origin: 'https://host.test',
      configurationVersion: 1,
      viewRevision: null,
      bundleSha256: null,
      status: {
        schemaVersion: '1.0.0',
        sourceRevision: 1,
        generationBinding: {
          cameraId,
          workerGenerationId: 'generation',
          streamSessionId: 'session',
        },
        state: cameraId === 'new' ? 'EXITED' : 'RUNNING',
        admissionConfigured: true,
        resourcesReady: true,
        resourceReason: 'READY',
      },
    }),
    async (row, check) => {
      if (await check()) starts.push(row.cameraId);
    },
    () => now,
  );
  for (let i = 0; i < 128; i++) await recovery.progress('site', String(i));
  await recovery.progress('site', 'new');
  now = 30_000;
  await recovery.progress('site', 'new');
  assert.deepEqual(starts, ['new']);
  await recovery.onModuleDestroy();
});

test('a newer discovery discards queued cameras and never exceeds four concurrent host probes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const initial = ['a', 'b', 'c', 'd', 'retired'];
  let cameras = initial;
  const probes: string[] = [];
  let active = 0;
  let peak = 0;
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () =>
      cameras.map((cameraId) => ({
        siteId: 'site',
        cameraId,
        origin: 'https://' + cameraId + '.test',
      })),
    physicalRuntimeCandidate: async (_site: string, cameraId: string) => {
      probes.push(cameraId);
      peak = Math.max(peak, ++active);
      await gate;
      active--;
      return null;
    },
  } as unknown as CameraSourceService);
  async function tick() {
    t.mock.timers.tick(30_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  service.onApplicationBootstrap();
  try {
    await tick();
    assert.deepEqual(probes, initial.slice(0, 4));
    cameras = ['replacement'];
    await tick();
    assert.equal(active, 4);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(probes, ['a', 'b', 'c', 'd', 'replacement']);
    assert.equal(peak, 4);
  } finally {
    release();
    await service.onModuleDestroy();
  }
});

test('a slow origin cannot delay the next recovery sweep on a healthy host', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slowChecks: string[] = [];
  const starts: string[] = [];
  const service = new CameraPhysicalRecoveryService({
    backgroundRecoveryEnabled: () => true,
    backgroundRecoveryTargetsWithOrigin: async () =>
      ['slow1', 'slow2', 'healthy'].map((cameraId) => ({
        siteId: 'site',
        cameraId,
        origin: cameraId.startsWith('slow') ? 'https://slow.test' : 'https://healthy.test',
      })),
    physicalRuntimeCandidate: async (
      siteId: string,
      cameraId: string,
    ): Promise<PhysicalRecoveryCandidate | null> => {
      if (cameraId.startsWith('slow')) {
        slowChecks.push(cameraId);
        await slow;
        return null;
      }
      return {
        siteId,
        cameraId,
        hostId: 'healthy',
        origin: 'https://healthy.test',
        configurationVersion: 1,
        viewRevision: null,
        bundleSha256: null,
        status: {
          schemaVersion: '1.0.0',
          sourceRevision: 1,
          generationBinding: { cameraId, workerGenerationId: 'g', streamSessionId: 's' },
          state: 'EXITED',
          admissionConfigured: true,
          resourcesReady: true,
          resourceReason: 'READY',
        },
      };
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
    for (let i = 0; i < 3; i++) {
      now += 30_000;
      t.mock.timers.tick(30_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(starts, ['healthy']);
    assert.deepEqual(slowChecks, ['slow1']);
  } finally {
    const shutdown = service.onModuleDestroy();
    release();
    await shutdown;
  }
  assert.deepEqual(slowChecks, ['slow1']);
});
