import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import type { AuthService } from '../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraSourceService } from '../src/modules/cameras/camera-source.service.js';
import { resumeAcceptedCameraSource } from '../src/modules/cameras/camera-source-resume.js';
const command = { commandId: 'command', expectedRevision: 3, expectedConfigurationVersion: 12 };
const owner = 'old-owner',
  generation = {
    workerGenerationId: 'new-owner',
    streamSessionId: 'new-session',
    secret: 'private-credential',
    expiresAt: '2026-11-21T01:00:00Z',
  };
const prepared = {
  state: 'PREPARED' as const,
  commandId: command.commandId,
  sourceRevision: 3,
  sourceKind: 'LIVE' as const,
  currentGenerationId: owner,
};
test('resume preserves source revision, rechecks authority, and only returns public host state', async () => {
  const calls: string[] = [];
  const result = await resumeAcceptedCameraSource(command, owner, {
    authorize: async () => {
      calls.push('auth');
    },
    prepare: async () => {
      calls.push('stop');
      return prepared;
    },
    issue: async (id, cmd) => {
      assert.equal(id, owner);
      assert.equal(cmd, command.commandId);
      calls.push('issue');
      return generation;
    },
    commit: async (cmd, issued) => {
      assert.equal(issued.secret, generation.secret);
      calls.push('start');
      return {
        ...prepared,
        state: 'RUNNING',
        commandId: cmd,
        currentGenerationId: issued.workerGenerationId,
      };
    },
  });
  assert.deepEqual(calls, ['auth', 'stop', 'auth', 'issue', 'auth', 'start']);
  assert.equal(result.sourceRevision, 3);
  assert.doesNotMatch(JSON.stringify(result), /private-credential/);
});
test('foreign owner or source revision and revoked caller never start a worker', async () => {
  for (const changed of [{ currentGenerationId: 'foreign' }, { sourceRevision: 4 }]) {
    let issued = 0;
    await assert.rejects(
      resumeAcceptedCameraSource(command, owner, {
        authorize: async () => {},
        prepare: async () => ({ ...prepared, ...changed }),
        issue: async () => {
          issued++;
          return generation;
        },
        commit: async () => {
          throw Error('must not start');
        },
      }),
    );
    assert.equal(issued, 0);
  }
  for (const revokeAt of [2, 3]) {
    let checks = 0,
      starts = 0;
    await assert.rejects(
      resumeAcceptedCameraSource(command, owner, {
        authorize: async () => {
          if (++checks === revokeAt) throw Error('revoked');
        },
        prepare: async () => prepared,
        issue: async () => generation,
        commit: async () => {
          starts++;
          throw Error('must not start');
        },
      }),
      /revoked/,
    );
    assert.equal(starts, 0);
  }
});
test('known running retry never issues again and uncertain commit is never retried', async () => {
  const running = {
    ...prepared,
    state: 'RUNNING' as const,
    currentGenerationId: generation.workerGenerationId,
  };
  let issues = 0,
    commits = 0;
  await resumeAcceptedCameraSource(command, generation.workerGenerationId, {
    authorize: async () => {},
    prepare: async () => running,
    issue: async () => {
      issues++;
      return generation;
    },
    commit: async () => {
      commits++;
      return running;
    },
  });
  assert.equal(issues, 0);
  assert.equal(commits, 0);
  await assert.rejects(
    resumeAcceptedCameraSource(command, owner, {
      authorize: async () => {},
      prepare: async () => prepared,
      issue: async () => generation,
      commit: async () => {
        commits++;
        throw Error('unknown outcome');
      },
    }),
    /unknown outcome/,
  );
  assert.equal(commits, 1);
});

test('resumeAfterSourceGap enforces feature flags, automaticResume opt-in, and database availability before remote calls', async () => {
  const site = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const camera = '33333333-3333-4333-8333-333333333333';
  const hostOrigin = 'http://127.0.0.1:62035';
  const basePolicy = {
    profile: {
      wireVersion: '1.7.0',
      routeEpoch: site,
      profileSha256: 'a'.repeat(64),
      allowedCameraIds: [camera],
      clockToleranceMs: 5000,
    },
    pending: {
      pendingTtlMs: 30000,
      maxPendingFrames: 8,
      maxPendingParts: 16,
      maxPendingPayloadBytes: 100000,
    },
    heads: {
      firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
      maxCaptureGapMs: 10000,
      maxSourceSequenceGap: '1',
      maxSegmentRows: 32,
    },
    recovery: {
      intervalMs: 50,
      maxFramesPerCamera: 8,
      automaticResume: { hostId: 'edge', minPersistentMs: 2000, maxStarts: 3 },
    },
    maxRecipients: 8,
  };
  let fetchCalls = 0;
  let dbCalls = 0;
  const fetcher = (async () => {
    fetchCalls++;
    throw new Error('must not fetch when disabled');
  }) as typeof fetch;
  const fakeDb = {
    async query() {
      dbCalls++;
      return [];
    },
  } as unknown as DataSource;

  const makeService = (overrides: Record<string, unknown>, includeDb = true) => {
    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'test',
      SMARTSITE_AI_SERVICE_TOKEN: 'a'.repeat(32),
      AI_TRACKED_FRAME_RUNTIME_ENABLED: true,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
      AI_CONFIGURATION_CAMERA_IDS: [camera],
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'edge', label: 'Local host', siteIds: [site], origin: hostOrigin },
      ]),
      AI_TRACKED_FRAME_RUNTIME_POLICY: basePolicy,
      ...overrides,
    });
    const auth = {
      authenticate: async () => {
        throw new Error('unexpected user auth');
      },
    } as unknown as AuthService;
    const cameras = {
      get: async () => {
        throw new Error('unexpected camera lookup');
      },
    } as unknown as CameraConfigurationService;
    return new CameraSourceService(config, auth, cameras, fetcher, includeDb ? fakeDb : undefined);
  };

  const source = { cameraId: camera, generationId: site, streamSessionId: other };
  const cases = [
    makeService({ AI_TRACKED_FRAME_RUNTIME_ENABLED: false }),
    makeService({ SMARTSITE_AI_SOURCE_APPLY_ENABLED: false }),
    makeService({
      AI_TRACKED_FRAME_RUNTIME_POLICY: {
        ...basePolicy,
        recovery: { intervalMs: 50, maxFramesPerCamera: 8 },
      },
    }),
    makeService({}, false),
  ];

  for (const service of cases) {
    await assert.rejects(
      service.resumeAfterSourceGap(source, async () => true),
      (err) => (err as { getStatus?: () => number }).getStatus?.() === 503,
    );
  }
  assert.equal(fetchCalls, 0);
  assert.equal(dbCalls, 0);
});

test('request-driven EXITED recovery never overlaps legacy autonomous SOURCE_GAP recovery', async () => {
  let queries = 0,
    requests = 0;
  const config = new ConfigService<BackendEnvironment, true>({
    SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED: true,
    SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
    AI_TRACKED_FRAME_RUNTIME_ENABLED: true,
    AI_TRACKED_FRAME_RUNTIME_POLICY: {
      recovery: { automaticResume: { hostId: 'edge', minPersistentMs: 1000, maxStarts: 3 } },
    },
  });
  const database = {
    query: async () => {
      queries++;
      throw Error('should not inspect');
    },
  } as unknown as DataSource;
  const source = new CameraSourceService(
    config,
    {} as AuthService,
    {} as CameraConfigurationService,
    (async () => {
      requests++;
      throw Error('should not request');
    }) as typeof fetch,
    database,
  );
  const id = '11111111-1111-4111-8111-111111111111';
  assert.equal(await source.physicalRuntimeCandidate(id, id), null);
  await assert.rejects(
    source.resumeAfterRuntimeExit(
      { cameraId: id, generationId: id, streamSessionId: id },
      async () => true,
    ),
  );
  assert.equal(queries, 0);
  assert.equal(requests, 0);
});

test('backgroundRecoveryTargetsWithOrigin resolves configured host origins while keeping backgroundRecoveryTargets shape and 128 cap', async () => {
  const site1 = '11111111-1111-4111-8111-111111111111';
  const site2 = '22222222-2222-4222-8222-222222222222';
  const cam1 = '33333333-3333-4333-8333-333333333333';
  const cam2 = '44444444-4444-4444-8444-444444444444';
  const cam3 = '55555555-5555-4555-8555-555555555555';

  let rows: Array<{ siteId: string; cameraId: string; hostId?: string }> = [
    { siteId: site1, cameraId: cam1, hostId: 'edge-1' },
    { siteId: site2, cameraId: cam2, hostId: 'edge-2' },
    { siteId: site2, cameraId: cam3 },
  ];
  const config = new ConfigService<BackendEnvironment, true>({
    SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND: true,
    SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED: true,
    SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
    AI_TRACKED_FRAME_RUNTIME_ENABLED: true,
    AI_TRACKED_FRAME_RUNTIME_POLICY: {
      recovery: { intervalMs: 50, maxFramesPerCamera: 8 },
    },
    SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
      { id: 'edge-1', label: 'Edge 1', siteIds: [site1], origin: 'https://edge1.example.test' },
      { id: 'edge-2', label: 'Edge 2', siteIds: ['*'], origin: 'https://edge2.example.test' },
    ]),
  });
  const database = {
    query: async () => rows,
  } as unknown as DataSource;
  const service = new CameraSourceService(
    config,
    {} as AuthService,
    {} as CameraConfigurationService,
    (async () => {
      throw new Error('unexpected remote fetch');
    }) as typeof fetch,
    database,
  );

  assert.deepEqual(await service.backgroundRecoveryTargetsWithOrigin(), [
    { siteId: site1, cameraId: cam1, origin: 'https://edge1.example.test' },
    { siteId: site2, cameraId: cam2, origin: 'https://edge2.example.test' },
    { siteId: site2, cameraId: cam3 },
  ]);
  assert.deepEqual(await service.backgroundRecoveryTargets(), [
    { siteId: site1, cameraId: cam1 },
    { siteId: site2, cameraId: cam2 },
    { siteId: site2, cameraId: cam3 },
  ]);

  rows = Array.from({ length: 129 }, (_unused, index) => ({
    siteId: site1,
    cameraId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    hostId: 'edge-1',
  }));
  await assert.rejects(
    service.backgroundRecoveryTargetsWithOrigin(),
    /Physical recovery scope exceeds capacity/,
  );
  await assert.rejects(
    service.backgroundRecoveryTargets(),
    /Physical recovery scope exceeds capacity/,
  );
});
