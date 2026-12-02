import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { DataSource } from 'typeorm';
import { buildTypeOrmOptions } from '../../src/database/typeorm.options.js';
import {
  tryAcquireBrowserDispatchLock,
  type BrowserDispatchLock,
} from '../../src/modules/cameras/camera-browser-worker-dispatch.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

type LivenessAwareDispatchLock = BrowserDispatchLock & {
  isAlive?: () => Promise<boolean>;
};

const LOCK_PIDS_SQL = `SELECT pid
FROM pg_locks
WHERE locktype = 'advisory'
  AND classid = ((hashtext(current_schema() || ':browser-dispatch')::bigint + 4294967296) % 4294967296)::oid
  AND objid = ((hashtext($1)::bigint + 4294967296) % 4294967296)::oid
  AND objsubid = 2
  AND granted = true`;

async function queryDispatchLockPids(database: DataSource, cameraId: string): Promise<number[]> {
  const rows = (await database.query(LOCK_PIDS_SQL, [cameraId.toLowerCase()])) as Array<{
    pid?: string | number;
  }>;
  return rows
    .map((row) => Number(row.pid))
    .filter((pid) => Number.isSafeInteger(pid) && pid > 0);
}

async function waitForLockCleared(
  database: DataSource,
  cameraId: string,
  timeoutMs = 2_000,
): Promise<number[]> {
  const deadline = Date.now() + timeoutMs;
  let pids = await queryDispatchLockPids(database, cameraId);
  while (pids.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    pids = await queryDispatchLockPids(database, cameraId);
  }
  return pids;
}

async function createPeerOwnerDataSource(isolatedDb: DataSource): Promise<DataSource> {
  const connection = resolveTestDatabaseUrl();
  assert.equal(new URL(connection).port, '5433', 'Dedicated test PostgreSQL port required');
  const rows = (await isolatedDb.query('SELECT current_schema() AS name')) as Array<{
    name?: string;
  }>;
  const schema = rows[0]?.name;
  assert.ok(schema && /^isolated_test_[0-9a-f]{32}$/.test(schema), 'Isolated test schema required');
  const options = buildTypeOrmOptions({ DATABASE_URL: connection });
  assert.equal(options.type, 'postgres');
  const peer = new DataSource({
    ...options,
    schema,
    entities: [],
    migrations: [],
    extra: { ...options.extra, options: `-c search_path=${schema}` },
  });
  await peer.initialize();
  const peerRows = (await peer.query('SELECT current_schema() AS name')) as Array<{
    name?: string;
  }>;
  assert.equal(peerRows[0]?.name, schema);
  return peer;
}

async function checkLockAlive(lock: BrowserDispatchLock): Promise<boolean> {
  const livenessLock = lock as LivenessAwareDispatchLock;
  if (typeof livenessLock.isAlive !== 'function') {
    assert.fail('BrowserDispatchLock must expose isAlive()');
  }
  return livenessLock.isAlive();
}

test('PostgreSQL 5433 dispatch lock enforces 2-owner mutual exclusion, fails closed without reconnect on pg_terminate_backend, releases cleanly, and allows second owner recovery', async () => {
  const owned = createIsolatedTestDatabase();
  let ownerB: DataSource | undefined;
  let lock1: BrowserDispatchLock | null = null;
  let lock2: BrowserDispatchLock | null = null;
  let lock3: BrowserDispatchLock | null = null;

  try {
    await owned.initialize();
    const ownerA = owned.dataSource;
    ownerB = await createPeerOwnerDataSource(ownerA);

    const cameraId = randomUUID();

    // 1. Owner A acquires the per-camera dispatch lock and confirms liveness.
    const acquiredLock1 = await tryAcquireBrowserDispatchLock(ownerA, cameraId);
    assert.ok(acquiredLock1, 'Owner A must acquire the browser dispatch lock');
    lock1 = acquiredLock1;
    assert.equal(acquiredLock1.cameraId, cameraId.toLowerCase());
    assert.equal(
      await checkLockAlive(acquiredLock1),
      true,
      'Freshly acquired dispatch lock must be alive',
    );

    // 2. Mutual exclusion: Owner B (and a concurrent second attempt on Owner A) must fail to acquire.
    const ownerBContended = await tryAcquireBrowserDispatchLock(ownerB, cameraId);
    assert.equal(ownerBContended, null, 'Second owner must not acquire a held browser dispatch lock');
    const ownerAContended = await tryAcquireBrowserDispatchLock(ownerA, cameraId);
    assert.equal(
      ownerAContended,
      null,
      'Concurrent second acquisition on Owner A must return null',
    );

    // 3. Locate the exact PostgreSQL backend PID holding lock1 from Owner B's independent session.
    const initialPids = await queryDispatchLockPids(ownerB, cameraId);
    assert.equal(initialPids.length, 1, 'Exactly one backend PID must hold the advisory lock');
    const lock1Pid = initialPids[0];
    assert.ok(lock1Pid !== undefined);

    const ownerBIdentityRows = (await ownerB.query('SELECT pg_backend_pid() AS pid')) as Array<{
      pid?: string | number;
    }>;
    assert.notEqual(
      Number(ownerBIdentityRows[0]?.pid),
      lock1Pid,
      'Termination must run from a separate PostgreSQL backend session',
    );

    // 4. Terminate Owner A's lock-holding backend from Owner B to force real PG lock loss.
    const terminatedRows = (await ownerB.query(
      'SELECT pg_terminate_backend($1) AS terminated',
      [lock1Pid],
    )) as Array<{ terminated?: boolean }>;
    assert.equal(
      terminatedRows[0]?.terminated,
      true,
      'pg_terminate_backend must terminate lock1 backend',
    );

    const remainingAfterTerminate = await waitForLockCleared(ownerB, cameraId);
    assert.deepEqual(
      remainingAfterTerminate,
      [],
      'Advisory lock must vanish once its holding PostgreSQL backend is terminated',
    );

    // 5. Old lock must report isAlive() === false without silently reconnecting or re-acquiring.
    assert.equal(
      await checkLockAlive(acquiredLock1),
      false,
      'Old lock must fail closed (isAlive === false) after backend termination',
    );
    assert.equal(
      await checkLockAlive(acquiredLock1),
      false,
      'Repeated isAlive() check must remain false without reconnecting',
    );
    assert.deepEqual(
      await queryDispatchLockPids(ownerB, cameraId),
      [],
      'isAlive() on terminated lock must not reconnect or re-acquire the advisory lock',
    );

    // 6. Second owner can acquire a fresh lock on a new backend PID after disconnect.
    const acquiredLock2 = await tryAcquireBrowserDispatchLock(ownerB, cameraId);
    assert.ok(acquiredLock2, 'Owner B must acquire a fresh dispatch lock after Owner A disconnect');
    lock2 = acquiredLock2;
    assert.equal(
      await checkLockAlive(acquiredLock2),
      true,
      'Second owner fresh lock must report alive',
    );

    const lock2Pids = await queryDispatchLockPids(ownerB, cameraId);
    assert.equal(lock2Pids.length, 1, 'Fresh lock must be held by one backend PID');
    const lock2Pid = lock2Pids[0];
    assert.ok(lock2Pid !== undefined);
    assert.notEqual(lock2Pid, lock1Pid, 'Fresh lock must belong to a new PostgreSQL backend PID');

    // 7. Releasing the terminated old lock must NOT throw and must NOT disturb Owner B's lock.
    await assert.doesNotReject(
      async () => acquiredLock1.release(),
      'Old lock release() must not throw after backend termination',
    );
    await assert.doesNotReject(
      async () => acquiredLock1.release(),
      'Repeated release() on terminated lock must remain idempotent without throwing',
    );
    lock1 = null;

    assert.equal(
      await checkLockAlive(acquiredLock2),
      true,
      'Old lock release() must not disturb Owner B active lock',
    );
    assert.deepEqual(await queryDispatchLockPids(ownerB, cameraId), [lock2Pid]);

    // 8. Owner B releases cleanly; Owner A can then acquire a healthy new lock.
    await assert.doesNotReject(async () => acquiredLock2.release());
    assert.equal(
      await checkLockAlive(acquiredLock2),
      false,
      'Released lock must report isAlive === false',
    );
    lock2 = null;
    assert.deepEqual(await queryDispatchLockPids(ownerB, cameraId), []);

    const acquiredLock3 = await tryAcquireBrowserDispatchLock(ownerA, cameraId);
    assert.ok(acquiredLock3, 'Owner A pool must remain usable to acquire a new lock later');
    lock3 = acquiredLock3;
    assert.equal(await checkLockAlive(acquiredLock3), true);
    await assert.doesNotReject(async () => acquiredLock3.release());
    lock3 = null;
  } finally {
    await lock3?.release().catch(() => {});
    await lock2?.release().catch(() => {});
    await lock1?.release().catch(() => {});
    if (ownerB?.isInitialized) await ownerB.destroy();
    await owned.dispose();
  }
});

test('PostgreSQL 5433 terminated dispatch lock release() resolves without throwing even before isAlive() is called', async () => {
  const owned = createIsolatedTestDatabase();
  let ownerB: DataSource | undefined;
  let lock1: BrowserDispatchLock | null = null;
  let lock2: BrowserDispatchLock | null = null;

  try {
    await owned.initialize();
    const ownerA = owned.dataSource;
    ownerB = await createPeerOwnerDataSource(ownerA);

    const cameraId = randomUUID();

    const acquiredLock1 = await tryAcquireBrowserDispatchLock(ownerA, cameraId);
    assert.ok(acquiredLock1, 'Owner A must acquire dispatch lock');
    lock1 = acquiredLock1;

    const initialPids = await queryDispatchLockPids(ownerB, cameraId);
    assert.equal(initialPids.length, 1);
    const lock1Pid = initialPids[0];
    assert.ok(lock1Pid !== undefined);

    const terminatedRows = (await ownerB.query(
      'SELECT pg_terminate_backend($1) AS terminated',
      [lock1Pid],
    )) as Array<{ terminated?: boolean }>;
    assert.equal(terminatedRows[0]?.terminated, true);
    assert.deepEqual(await waitForLockCleared(ownerB, cameraId), []);

    // Release directly without polling isAlive() first: must still resolve cleanly.
    await assert.doesNotReject(
      async () => acquiredLock1.release(),
      'release() on dead connection must not throw',
    );
    lock1 = null;

    // Second owner must be able to acquire and hold the lock cleanly afterwards.
    const acquiredLock2 = await tryAcquireBrowserDispatchLock(ownerB, cameraId);
    assert.ok(acquiredLock2, 'Owner B must acquire lock cleanly after Owner A dead lock release');
    lock2 = acquiredLock2;
    assert.equal(await checkLockAlive(acquiredLock2), true);
    await assert.doesNotReject(async () => acquiredLock2.release());
    lock2 = null;
  } finally {
    await lock2?.release().catch(() => {});
    await lock1?.release().catch(() => {});
    if (ownerB?.isInitialized) await ownerB.destroy();
    await owned.dispose();
  }
});
