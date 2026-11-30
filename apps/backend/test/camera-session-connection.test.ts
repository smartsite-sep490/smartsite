import assert from 'node:assert/strict';
import test from 'node:test';
import type { DataSource, DataSourceOptions } from 'typeorm';
import { openCameraSessionConnection } from '../src/modules/cameras/camera-session-connection.js';

function fakeDatabase(url: string, failure?: string) {
  const calls: string[] = [];
  const database = {
    options: {
      type: 'postgres',
      url,
      schema: 'test_scope',
      extra: { max: 5, options: '-c search_path=test_scope', statement_timeout: 2000 },
    },
    initialize: async () => {
      calls.push('initialize');
      if (failure === 'initialize') throw new Error('unavailable');
    },
    destroy: async () => {
      calls.push('destroy');
    },
    createQueryRunner: () => ({
      connect: async () => {
        calls.push('connect');
        if (failure === 'connect') throw new Error('unavailable');
      },
      release: async () => {
        calls.push('release');
      },
    }),
  } as unknown as DataSource;
  return { calls, database };
}

test('session locks use a dedicated direct Neon connection while keeping database, TLS and schema', async () => {
  const pooled = fakeDatabase(
    'postgresql://fake:fake@ep-demo-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require',
  );
  const direct = fakeDatabase('unused');
  let observed: DataSourceOptions | undefined;
  const session = await openCameraSessionConnection(pooled.database, (options) => {
    observed = options;
    return direct.database;
  });
  assert.ok(observed, 'Transaction-pooling connection must not own session advisory locks');
  assert.equal(observed.type, 'postgres');
  assert.equal(
    observed.url,
    'postgresql://fake:fake@ep-demo.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require',
  );
  assert.equal(observed.schema, 'test_scope');
  assert.equal(observed.synchronize, false);
  assert.equal(observed.migrationsRun, false);
  assert.equal(observed.extra.max, 1);
  assert.equal(observed.extra.options, '-c search_path=test_scope');
  assert.deepEqual(pooled.calls, []);
  assert.deepEqual(direct.calls, ['initialize', 'connect']);
  await session.close();
  await session.close();
  assert.deepEqual(direct.calls, ['initialize', 'connect', 'release', 'destroy']);
});

test('ordinary direct and local connections reuse the existing pool and release once', async () => {
  for (const url of [
    'postgresql://fake:fake@127.0.0.1:5433/test',
    'postgresql://fake:fake@ep-demo.neon.tech/neondb',
    'postgresql://fake:fake@custom-pooler.example.test/db',
  ]) {
    const db = fakeDatabase(url);
    const session = await openCameraSessionConnection(db.database, () => {
      throw new Error('Unexpected new connection');
    });
    await session.close();
    await session.close();
    assert.deepEqual(db.calls, ['connect', 'release']);
  }
});

test('failed direct session connection disposes its owned pool without using the pooled fallback', async () => {
  const pooled = fakeDatabase('postgresql://fake:fake@ep-demo-pooler.neon.tech/db');
  const direct = fakeDatabase('unused', 'connect');
  await assert.rejects(
    openCameraSessionConnection(pooled.database, () => direct.database),
    /unavailable/,
  );
  assert.deepEqual(pooled.calls, []);
  assert.deepEqual(direct.calls, ['initialize', 'connect', 'release', 'destroy']);
});
