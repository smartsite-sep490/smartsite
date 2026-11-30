import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DataSource, EntityManager } from 'typeorm';
import { CameraEntity } from '../src/database/entities/camera.entity.js';
import { CameraWorkerGenerationEntity } from '../src/database/entities/camera-worker-generation.entity.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import type { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import {
  BrowserWorkerSupervisor,
  createBrowserWorkerSupervisor,
} from '../src/scripts/browser-worker-supervisor.js';

function createOwnershipUncertainError(): Error {
  const error = new Error('Browser worker stop was not confirmed');
  error.name = 'BrowserWorkerOwnershipUncertainError';
  return error;
}

test('supervisor renews the reader and stops the old child before issuing for another lease', async () => {
  const calls: string[] = [];
  let lease: string | null = null;
  const supervisor = new BrowserWorkerSupervisor({
    findLease: async () => lease,
    claimReader: async (id, secret) => {
      assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
      calls.push(`claim:${id}`);
      return true;
    },
    issue: async (id) => {
      calls.push(`issue:${id}`);
      return {
        workerGenerationId: id,
        streamSessionId: id,
        secret: 'synthetic-event-credential',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    retire: async (id) => {
      calls.push(`retire:${id}`);
    },
    launch: async (reader) => {
      calls.push(`start:${reader.leaseId}`);
      return {
        exited: new Promise(() => {}),
        stop: async () => {
          calls.push(`stop:${reader.leaseId}`);
        },
      };
    },
  });
  await supervisor.reconcile();
  lease = 'first';
  await supervisor.reconcile();
  await supervisor.reconcile();
  lease = 'second';
  await supervisor.reconcile();
  await supervisor.close();
  await supervisor.reconcile();
  assert.deepEqual(calls, [
    'claim:first',
    'issue:first',
    'start:first',
    'claim:first',
    'stop:first',
    'retire:first',
    'claim:second',
    'issue:second',
    'start:second',
    'stop:second',
    'retire:second',
  ]);
});

for (const scenario of ['launch rejected', 'generation expired'] as const) {
  test(`supervisor retires an issued generation when ${scenario} and respects maximumStarts budget`, async () => {
    const calls: string[] = [];
    const startFailure = new Error('Synthetic launch failure');
    const supervisor = new BrowserWorkerSupervisor(
      {
        findLease: async () => 'capture-lease',
        claimReader: async () => true,
        issue: async (id) => {
          calls.push('issue');
          return {
            workerGenerationId: 'issued-generation',
            streamSessionId: id,
            secret: 'synthetic-event-credential',
            expiresAt: new Date(
              Date.now() + (scenario === 'generation expired' ? -1 : 60_000),
            ).toISOString(),
          };
        },
        retire: async (id) => {
          calls.push(`retire:${id}`);
        },
        launch: async () => {
          calls.push('launch');
          throw startFailure;
        },
      },
      1,
    );
    const outcome = await supervisor.reconcile();
    assert.ok(outcome);
    if (scenario === 'launch rejected') assert.equal(outcome.startError, startFailure);
    else assert.match(String(outcome.startError), /could not be started safely/);
    await supervisor.close();
    // Budget exhausted after 1 failed attempt: subsequent reconcile does not loop endlessly.
    assert.equal(await supervisor.reconcile(), undefined);
    assert.deepEqual(
      calls,
      scenario === 'launch rejected'
        ? ['issue', 'launch', 'retire:issued-generation']
        : ['issue', 'retire:issued-generation'],
    );
  });
}

test('confirmed retire after launch failure retains stoppedOwner so the same supervisor can retry the lease', async () => {
  const calls: string[] = [];
  let attempt = 0;
  const supervisor = new BrowserWorkerSupervisor(
    {
      findLease: async () => 'lease-1',
      claimReader: async (lease, _secret, skipCurrentFrame) => {
        calls.push(`claim:${lease}:${skipCurrentFrame ? 'fresh' : 'initial'}`);
        return true;
      },
      issue: async (lease, _secret, previousId) => {
        attempt++;
        const generationId = 'gen-' + attempt;
        calls.push(`issue:${lease}:${previousId ?? 'initial'}:${generationId}`);
        return {
          workerGenerationId: generationId,
          streamSessionId: lease,
          secret: 'synthetic-event-credential',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
      retire: async (id) => {
        calls.push(`retire:${id}`);
      },
      launch: async (_reader, generation) => {
        calls.push(`launch:${generation.workerGenerationId}`);
        if (generation.workerGenerationId === 'gen-1') throw new Error('Transient launch error');
        return {
          exited: new Promise(() => {}),
          stop: async () => {
            calls.push(`stop:${generation.workerGenerationId}`);
          },
        };
      },
    },
    3,
  );
  const firstOutcome = await supervisor.reconcile();
  assert.ok(firstOutcome);
  const secondOutcome = await supervisor.reconcile();
  assert.equal(secondOutcome, undefined);
  await supervisor.close();
  assert.deepEqual(calls, [
    'claim:lease-1:initial',
    'issue:lease-1:initial:gen-1',
    'launch:gen-1',
    'retire:gen-1',
    'claim:lease-1:fresh',
    'issue:lease-1:gen-1:gen-2',
    'launch:gen-2',
    'stop:gen-2',
    'retire:gen-2',
  ]);
});

test('launch failures count toward maximumStarts so run() exits EXHAUSTED instead of retrying indefinitely', async () => {
  const controller = new AbortController();
  let launches = 0;
  let retries = 0;
  const supervisor = new BrowserWorkerSupervisor(
    {
      findLease: async () => 'sticky-lease',
      claimReader: async () => true,
      issue: async (lease, _secret, previousId) => {
        const id = `gen-${launches + 1}-${previousId ?? 'initial'}`;
        return {
          workerGenerationId: id,
          streamSessionId: lease,
          secret: 'synthetic-event-credential',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
      retire: async () => {},
      launch: async () => {
        launches++;
        throw new Error('Persistent remote launch rejection');
      },
    },
    2,
  );
  const status = await supervisor.run(
    AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    () => {
      retries++;
    },
  );
  assert.equal(status, 'EXHAUSTED');
  assert.equal(launches, 2);
  assert.equal(retries, 2);
});

test('run retries same lease once with previousGenerationId after confirmed retire then transitions to a replacement capture', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  let reads = 0;
  let seq = 0;
  const supervisor = new BrowserWorkerSupervisor({
    findLease: async () => (++reads <= 2 ? 'old' : 'replacement'),
    claimReader: async (lease, _secret, skipCurrentFrame) => {
      calls.push(`claim:${lease}:${skipCurrentFrame ? 'fresh' : 'initial'}`);
      return true;
    },
    issue: async (lease, _secret, previousId) => {
      const generationId = `gen-${++seq}`;
      calls.push(`issue:${lease}:${previousId ?? 'none'}:${generationId}`);
      return {
        workerGenerationId: generationId,
        streamSessionId: lease,
        secret: 'synthetic-event-credential',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    retire: async (id) => {
      calls.push('retired:' + id);
    },
    launch: async ({ leaseId }, generation) => {
      calls.push(`launch:${leaseId}:${generation.workerGenerationId}`);
      if (leaseId === 'old') throw new Error('Synthetic launch rejection');
      controller.abort();
      return {
        exited: new Promise(() => {}),
        stop: async () => {
          calls.push('stopped:' + leaseId);
        },
      };
    },
  });
  const failures: string[] = [];
  const status = await supervisor.run(
    AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    () => failures.push('start-failed'),
  );
  assert.equal(status, 'CANCELLED');
  assert.deepEqual(failures, ['start-failed', 'start-failed']);
  assert.deepEqual(calls, [
    'claim:old:initial',
    'issue:old:none:gen-1',
    'launch:old:gen-1',
    'retired:gen-1',
    'claim:old:fresh',
    'issue:old:gen-1:gen-2',
    'launch:old:gen-2',
    'retired:gen-2',
    'claim:replacement:initial',
    'issue:replacement:none:gen-3',
    'launch:replacement:gen-3',
    'stopped:replacement',
    'retired:gen-3',
  ]);
});

test('run stops if failed-start authority cannot be retired and refuses later starts', async () => {
  let reported = false;
  let issueCalls = 0;
  const supervisor = new BrowserWorkerSupervisor({
    findLease: async () => 'capture',
    claimReader: async () => true,
    issue: async (lease) => {
      issueCalls++;
      return {
        workerGenerationId: 'generation',
        streamSessionId: lease,
        secret: 'synthetic-event-credential',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    retire: async () => {
      throw new Error('Synthetic retirement failure');
    },
    launch: async () => {
      throw new Error('Synthetic launch rejection');
    },
  });
  await assert.rejects(
    supervisor.run(AbortSignal.timeout(8000), () => {
      reported = true;
    }),
    /authority could not be retired/,
  );
  assert.equal(reported, false);
  await supervisor.reconcile();
  assert.equal(issueCalls, 1);
});

test('restarts AI in the existing capture only after fencing the stopped worker', async () => {
  const calls: string[] = [];
  let finishFirst!: () => void;
  const lastExit = new Promise<{ code: number; termination: 'EXITED' }>((resolve) => {
    finishFirst = () => resolve({ code: 1, termination: 'EXITED' });
  });
  let generationCount = 0;
  const supervisor = new BrowserWorkerSupervisor({
    findLease: async () => 'existing-capture',
    claimReader: async (_lease, _secret, skipCurrentFrame) => {
      calls.push(skipCurrentFrame ? 'claim:fresh' : 'claim:initial');
      return true;
    },
    issue: async (lease, _secret, previousId) => {
      calls.push('issue:' + (previousId ?? 'initial'));
      return {
        workerGenerationId: 'g' + ++generationCount,
        streamSessionId: lease,
        secret: 'synthetic-event-credential',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    retire: async (id) => {
      calls.push('retire:' + id);
    },
    launch: async (_, generation) => {
      const id = generation.workerGenerationId;
      calls.push('launch:' + id);
      return {
        exited: id === 'g1' ? lastExit : new Promise(() => {}),
        stop: async () => {
          calls.push('stop:' + id);
        },
      };
    },
  });
  await supervisor.reconcile();
  finishFirst();
  await Promise.resolve();
  await supervisor.reconcile();
  await supervisor.close();
  assert.deepEqual(calls, [
    'claim:initial',
    'issue:initial',
    'launch:g1',
    'stop:g1',
    'retire:g1',
    'claim:fresh',
    'issue:g1',
    'launch:g2',
    'stop:g2',
    'retire:g2',
  ]);
});

test('initialRetiredGenerationId is used and consumed once on first issue attempt, including via createBrowserWorkerSupervisor', async () => {
  const retiredId = randomUUID();
  const siteId = randomUUID();
  const cameraId = randomUUID();
  const lease1 = randomUUID();
  const lease2 = randomUUID();
  let currentLease: string | null = null;
  let allowClaim = false;
  const claimArgs: boolean[] = [];
  const supersededIds: string[] = [];
  let generationRecord: {
    id: string;
    streamSessionId: string;
    readerDigest: string;
    revoked: boolean;
  } | null = {
    id: retiredId,
    streamSessionId: lease1,
    readerDigest: '0'.repeat(64),
    revoked: true,
  };

  const capture = {
    findAssignableBrowserLease: async () =>
      currentLease ? { siteId, cameraId, cameraExternalId: 'cam-1', leaseId: currentLease } : null,
    claimBrowserFrameReader: async (
      _siteId: string,
      _cameraId: string,
      _leaseId: string,
      _secret: string,
      skipCurrentFrame?: boolean,
    ) => {
      claimArgs.push(Boolean(skipCurrentFrame));
      return allowClaim;
    },
    releaseBrowserFrameReader: async () => {},
  } as unknown as Pick<
    CameraBrowserUplinkService,
    'findAssignableBrowserLease' | 'claimBrowserFrameReader' | 'releaseBrowserFrameReader'
  >;

  const db = {
    async transaction<T>(fn: (manager: EntityManager) => Promise<T>): Promise<T> {
      let currentIssuedId: string | null = null;
      const manager = {
        getRepository(entity: unknown) {
          if (entity === CameraEntity) {
            return {
              async findOne() {
                return { id: cameraId, siteId, type: 'ZONE', status: CameraStatus.ACTIVE };
              },
            };
          }
          if (entity === CameraWorkerGenerationEntity) {
            return {
              async findOneBy(where: { id: string }) {
                return generationRecord?.id === where.id
                  ? { ...generationRecord, cameraId, siteId, revokedAt: null }
                  : null;
              },
              create(input: Record<string, unknown>) {
                currentIssuedId = String(input.id);
                return input;
              },
              async update(criteria: { id?: string }) {
                if (criteria.id) supersededIds.push(criteria.id);
                return { affected: 1 };
              },
            };
          }
          throw new Error(`Unexpected repository: ${String(entity)}`);
        },
        async query(sql: string, params?: unknown[]) {
          if (sql.includes('FROM camera_worker_generation g')) {
            return generationRecord
              ? [{ ...generationRecord, browserHostId: null, route: null }]
              : [];
          }
          if (sql.includes('to_regclass')) return [{ installed: false }];
          if (sql.includes('SELECT clock_timestamp() AS now')) return [{ now: new Date() }];
          if (sql.includes('FROM camera_browser_uplink_frame')) {
            return [{ leaseId: currentLease }];
          }
          if (sql.includes('INSERT INTO camera_worker_generation')) {
            generationRecord = {
              id: String(params?.[0] ?? currentIssuedId),
              streamSessionId: String(params?.[3]),
              readerDigest: String(params?.[7]),
              revoked: false,
            };
            return [];
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        },
      } as unknown as EntityManager;
      return fn(manager);
    },
  } as unknown as DataSource;

  // Verify createBrowserWorkerSupervisor accepts initialRetiredGenerationId and forwards skipCurrentFrame=true on claim + recovery on first issue only.
  const supervisor = createBrowserWorkerSupervisor(
    {
      siteId,
      cameraId,
      leaseMs: 60_000,
      allowedCameraIds: [cameraId],
      maximumStarts: 3,
      initialRetiredGenerationId: retiredId,
    },
    capture,
    db,
    async () => ({
      exited: new Promise(() => {}),
      stop: async () => {},
    }),
  );

  // Before an issue attempt (no lease or failed claim), fallback must NOT be consumed.
  await supervisor.reconcile();
  currentLease = lease1;
  await supervisor.reconcile();
  allowClaim = true;
  await supervisor.reconcile();
  const firstIssuedId = generationRecord!.id;
  await supervisor.close();
  // Next lease must start fresh without reusing initialRetiredGenerationId.
  generationRecord = {
    id: firstIssuedId,
    streamSessionId: lease1,
    readerDigest: generationRecord!.readerDigest,
    revoked: true,
  };
  currentLease = lease2;
  await supervisor.reconcile();
  await supervisor.close();

  assert.deepEqual(claimArgs, [true, true, false]);
  assert.equal(supersededIds[0], retiredId);
  assert.equal(supersededIds.includes(firstIssuedId), true);

  // Also assert exact previousGenerationId arguments directly on BrowserWorkerSupervisor across launch retry + replacement lease.
  const issued: Array<{ lease: string; previousId: string | undefined }> = [];
  let lease: string | null = 'lease-a';
  let failLaunch = true;
  const directSupervisor = new BrowserWorkerSupervisor(
    {
      findLease: async () => lease,
      claimReader: async () => true,
      issue: async (id, _secret, previousId) => {
        issued.push({ lease: id, previousId });
        return {
          workerGenerationId: `issued-${issued.length}`,
          streamSessionId: id,
          secret: 'synthetic-event-credential',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
      retire: async () => {},
      launch: async () => {
        if (failLaunch) {
          failLaunch = false;
          throw new Error('First launch failed');
        }
        return {
          exited: new Promise(() => {}),
          stop: async () => {},
        };
      },
    },
    4,
    'host-stopped-gen',
  );
  await directSupervisor.reconcile();
  await directSupervisor.reconcile();
  await directSupervisor.close();
  lease = 'lease-b';
  await directSupervisor.reconcile();
  await directSupervisor.close();
  assert.deepEqual(issued, [
    { lease: 'lease-a', previousId: 'host-stopped-gen' },
    { lease: 'lease-a', previousId: 'issued-1' },
    { lease: 'lease-b', previousId: undefined },
  ]);
});

test('ambiguous issue failure consumes fallback/stoppedOwner without retiring and does not retry same lease', async () => {
  const calls: string[] = [];
  const supervisor = new BrowserWorkerSupervisor(
    {
      findLease: async () => 'lease-ambiguous',
      claimReader: async (_lease, _secret, skipCurrentFrame) => {
        calls.push(`claim:${skipCurrentFrame ? 'fresh' : 'initial'}`);
        return true;
      },
      issue: async (lease, _secret, previousId) => {
        calls.push(`issue:${lease}:${previousId ?? 'none'}`);
        throw new Error('Transaction status unknown');
      },
      retire: async (id) => {
        calls.push(`retire:${id}`);
      },
      launch: async () => {
        calls.push('launch');
        return { exited: new Promise(() => {}), stop: async () => {} };
      },
    },
    3,
    'initial-retired-id',
  );
  await assert.rejects(() => supervisor.reconcile(), /Transaction status unknown/);
  await supervisor.reconcile();
  assert.deepEqual(calls, ['claim:fresh', 'issue:lease-ambiguous:initial-retired-id']);
});

test('BrowserWorkerOwnershipUncertainError during launch skips retire, propagates unchanged, and blocks any later start', async () => {
  const calls: string[] = [];
  let lease: string | null = 'lease-1';
  const uncertain = createOwnershipUncertainError();
  const supervisor = new BrowserWorkerSupervisor(
    {
      findLease: async () => lease,
      claimReader: async (id) => {
        calls.push(`claim:${id}`);
        return true;
      },
      issue: async (id) => {
        calls.push(`issue:${id}`);
        return {
          workerGenerationId: `gen-${id}`,
          streamSessionId: id,
          secret: 'synthetic-event-credential',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
      retire: async (id) => {
        calls.push(`retire:${id}`);
      },
      launch: async (reader) => {
        calls.push(`launch:${reader.leaseId}`);
        throw uncertain;
      },
    },
    5,
  );

  await assert.rejects(
    () => supervisor.reconcile(),
    (error: unknown) => error === uncertain,
  );
  // Even if the lease rotates later, the supervisor must retain fencing and never start again.
  lease = 'lease-2';
  assert.equal(await supervisor.reconcile(), undefined);
  await supervisor.close();
  assert.deepEqual(calls, ['claim:lease-1', 'issue:lease-1', 'launch:lease-1']);

  // Non-Error plain object with same name must NOT bypass retirement.
  const plainCalls: string[] = [];
  const supervisorPlain = new BrowserWorkerSupervisor({
    findLease: async () => 'lease-plain',
    claimReader: async () => true,
    issue: async (id) => ({
      workerGenerationId: 'gen-plain',
      streamSessionId: id,
      secret: 'synthetic-event-credential',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
    retire: async (id) => {
      plainCalls.push(`retire:${id}`);
    },
    launch: async () => {
      throw { name: 'BrowserWorkerOwnershipUncertainError' };
    },
  });
  const outcome = await supervisorPlain.reconcile();
  assert.ok(outcome);
  assert.deepEqual(plainCalls, ['retire:gen-plain']);

  // run() must propagate BrowserWorkerOwnershipUncertainError without calling onStartFailed or retiring.
  const runCalls: string[] = [];
  let reportedFailure = false;
  const runSupervisor = new BrowserWorkerSupervisor({
    findLease: async () => 'lease-run',
    claimReader: async () => true,
    issue: async (id) => ({
      workerGenerationId: 'gen-run',
      streamSessionId: id,
      secret: 'synthetic-event-credential',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
    retire: async (id) => {
      runCalls.push(`retire:${id}`);
    },
    launch: async () => {
      runCalls.push('launch');
      throw createOwnershipUncertainError();
    },
  });
  await assert.rejects(
    () =>
      runSupervisor.run(AbortSignal.timeout(4000), () => {
        reportedFailure = true;
      }),
    (error: unknown) =>
      error instanceof Error && error.name === 'BrowserWorkerOwnershipUncertainError',
  );
  assert.equal(reportedFailure, false);
  assert.deepEqual(runCalls, ['launch']);

  // stop() throwing BrowserWorkerOwnershipUncertainError during close() must skip retire and block later reconcile().
  const stopCalls: string[] = [];
  let stopLease: string | null = 'lease-stop';
  const stopUncertain = createOwnershipUncertainError();
  const stopSupervisor = new BrowserWorkerSupervisor({
    findLease: async () => stopLease,
    claimReader: async () => true,
    issue: async (id) => {
      stopCalls.push(`issue:${id}`);
      return {
        workerGenerationId: `gen-${id}`,
        streamSessionId: id,
        secret: 'synthetic-event-credential',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    retire: async (id) => {
      stopCalls.push(`retire:${id}`);
    },
    launch: async () => ({
      exited: new Promise(() => {}),
      stop: async () => {
        stopCalls.push('stop');
        throw stopUncertain;
      },
    }),
  });
  await stopSupervisor.reconcile();
  await assert.rejects(
    () => stopSupervisor.close(),
    (error: unknown) => error === stopUncertain,
  );
  stopLease = 'lease-stop-next';
  assert.equal(await stopSupervisor.reconcile(), undefined);
  assert.deepEqual(stopCalls, ['issue:lease-stop', 'stop']);
});

test('createBrowserWorkerSupervisor validates and propagates optional hostId to find, claim, and bootstrap without breaking legacy omission', async () => {
  const siteId = randomUUID();
  const cameraId = randomUUID();
  const leaseId = randomUUID();
  const retiredId = randomUUID();
  const observedFindHosts: Array<string | undefined> = [];
  const observedClaimHosts: Array<string | undefined> = [];
  const insertedParams: unknown[][] = [];

  const mockCapture = {
    findAssignableBrowserLease: async (_site: string, _camera: string, hostId?: string) => {
      observedFindHosts.push(hostId);
      return { siteId, cameraId, cameraExternalId: 'cam-dyn', leaseId };
    },
    claimBrowserFrameReader: async (
      _site: string,
      _camera: string,
      _lease: string,
      _secret: string,
      _skip?: boolean,
      hostId?: string,
    ) => {
      observedClaimHosts.push(hostId);
      return true;
    },
    releaseBrowserFrameReader: async () => {},
  } as unknown as Pick<
    CameraBrowserUplinkService,
    'findAssignableBrowserLease' | 'claimBrowserFrameReader' | 'releaseBrowserFrameReader'
  >;

  const createDb = (hasRetired = false) =>
    ({
      async transaction<T>(fn: (manager: EntityManager) => Promise<T>): Promise<T> {
        let returnedOwner = !hasRetired;
        const manager = {
          getRepository(entity: unknown) {
            if (entity === CameraEntity) {
              return {
                async findOne() {
                  return { id: cameraId, siteId, type: 'ZONE', status: CameraStatus.ACTIVE };
                },
              };
            }
            if (entity === CameraWorkerGenerationEntity) {
              return {
                async findOneBy() {
                  return { id: retiredId, cameraId, siteId, revokedAt: null };
                },
                create(input: Record<string, unknown>) {
                  return input;
                },
                async update() {
                  return { affected: 1 };
                },
              };
            }
            throw new Error(`Unexpected repo: ${String(entity)}`);
          },
          async query(sql: string, params?: unknown[]) {
            if (sql.includes('FROM camera_worker_generation g')) {
              if (!returnedOwner) {
                returnedOwner = true;
                return [
                  {
                    id: retiredId,
                    streamSessionId: leaseId,
                    readerDigest: '0'.repeat(64),
                    browserHostId: 'edge-browser-a',
                    revoked: true,
                    route: null,
                  },
                ];
              }
              return [];
            }
            if (sql.includes('to_regclass')) return [{ installed: false }];
            if (sql.includes('SELECT clock_timestamp() AS now')) return [{ now: new Date() }];
            if (sql.includes('FROM camera_browser_uplink_frame')) return [{ leaseId }];
            if (sql.includes('INSERT INTO camera_worker_generation')) {
              insertedParams.push(params ?? []);
              return [];
            }
            throw new Error(`Unexpected SQL: ${sql}`);
          },
        } as unknown as EntityManager;
        return fn(manager);
      },
    }) as unknown as DataSource;

  for (const invalidHost of ['', 'bad host!', 'x'.repeat(129)]) {
    assert.throws(
      () =>
        createBrowserWorkerSupervisor(
          {
            siteId,
            cameraId,
            leaseMs: 60_000,
            allowedCameraIds: [cameraId],
            hostId: invalidHost,
          },
          mockCapture,
          createDb(),
          async () => ({ exited: new Promise(() => {}), stop: async () => {} }),
        ),
      /Invalid browser worker host binding/,
    );
  }

  const assigned = createBrowserWorkerSupervisor(
    {
      siteId,
      cameraId,
      leaseMs: 60_000,
      allowedCameraIds: [cameraId],
      hostId: 'edge-browser-a',
      initialRetiredGenerationId: retiredId,
    },
    mockCapture,
    createDb(true),
    async () => ({ exited: new Promise(() => {}), stop: async () => {} }),
  );
  await assigned.reconcile();
  await assigned.close();

  const legacy = createBrowserWorkerSupervisor(
    { siteId, cameraId, leaseMs: 60_000, allowedCameraIds: [cameraId] },
    mockCapture,
    createDb(false),
    async () => ({ exited: new Promise(() => {}), stop: async () => {} }),
  );
  await legacy.reconcile();
  await legacy.close();

  assert.deepEqual(observedFindHosts, ['edge-browser-a', undefined]);
  assert.deepEqual(observedClaimHosts, ['edge-browser-a', undefined]);
  assert.equal(insertedParams[0]?.length, 9);
  assert.equal(insertedParams[0]?.at(-1), 'edge-browser-a');
  assert.equal(insertedParams[1]?.length, 8);
});
