import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserWorkerSupervisor } from '../src/scripts/browser-worker-supervisor.js';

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
  test(`supervisor retires an issued generation when ${scenario} before ownership is established`, async () => {
    const calls: string[] = [];
    const startFailure = new Error('Synthetic launch failure');
    const supervisor = new BrowserWorkerSupervisor({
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
    });
    const outcome = await supervisor.reconcile();
    assert.ok(outcome);
    if (scenario === 'launch rejected') assert.equal(outcome.startError, startFailure);
    else assert.match(String(outcome.startError), /could not be started safely/);
    await supervisor.close();
    await supervisor.reconcile();
    assert.deepEqual(
      calls,
      scenario === 'launch rejected'
        ? ['issue', 'launch', 'retire:issued-generation']
        : ['issue', 'retire:issued-generation'],
    );
  });
}

test('run assigns a replacement capture after a confirmed failed start without restarting the old lease', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  let reads = 0;
  const supervisor = new BrowserWorkerSupervisor({
    findLease: async () => (++reads <= 2 ? 'old' : 'replacement'),
    claimReader: async () => true,
    issue: async (lease) => ({
      workerGenerationId: 'generation-' + lease,
      streamSessionId: lease,
      secret: 'synthetic-event-credential',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
    retire: async (id) => {
      calls.push('retired:' + id);
    },
    launch: async ({ leaseId }) => {
      calls.push('launch:' + leaseId);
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
  assert.deepEqual(failures, ['start-failed']);
  assert.deepEqual(calls, [
    'launch:old',
    'retired:generation-old',
    'launch:replacement',
    'stopped:replacement',
    'retired:generation-replacement',
  ]);
});

test('run stops if failed-start authority cannot be retired', async () => {
  let reported = false;
  const supervisor = new BrowserWorkerSupervisor({
    findLease: async () => 'capture',
    claimReader: async () => true,
    issue: async (lease) => ({
      workerGenerationId: 'generation',
      streamSessionId: lease,
      secret: 'synthetic-event-credential',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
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
