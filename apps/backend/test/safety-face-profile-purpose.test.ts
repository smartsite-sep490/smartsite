import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EntityManager } from 'typeorm';
import { SafetyFaceProfileMetadataReader } from '../src/modules/workforce/safety-face-profile.reader.js';

const siteId = '11111111-1111-4111-8111-111111111111';
const reference = {
  profileReferenceHash: 'a'.repeat(64),
  profileRevision: '22222222-2222-4222-8222-222222222222',
  modelVersion: 'test-face-v1',
};

function fixture() {
  const queries: { sql: string; params?: unknown[] }[] = [];
  const manager = {
    connection: { driver: { schema: 'test_face_purpose', options: { type: 'postgres' } } },
    query: async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      return [];
    },
  } as unknown as EntityManager;
  return { queries, manager };
}

test('final profile lookup checks the same explicit PPE purpose as candidate selection', async () => {
  const { manager, queries } = fixture();
  const reader = new SafetyFaceProfileMetadataReader();
  const result = await Reflect.apply(reader.findCurrentForSafety, reader, [
    manager,
    siteId,
    reference,
    false,
    'SAFETY_MF05',
  ]);
  assert.deepEqual(result, { state: 'UNAVAILABLE' });
  assert.equal(queries.length, 1);
  assert.equal(queries[0]!.params?.[4], 'SAFETY_MF05');
  assert.equal((queries[0]!.sql.match(/purpose\s*=\s*\$5/g) ?? []).length, 2);
});

test('invalid purpose never reaches the profile metadata query', async () => {
  const { manager, queries } = fixture();
  const reader = new SafetyFaceProfileMetadataReader();
  for (const purpose of ['GATE', null, 'SAFETY_MF06 ']) {
    assert.deepEqual(
      await Reflect.apply(reader.findCurrentForSafety, reader, [
        manager,
        siteId,
        reference,
        false,
        purpose,
      ]),
      { state: 'UNAVAILABLE' },
    );
  }
  assert.equal(queries.length, 0);
});

test('existing Zone callers retain MF06 purpose when the new argument is omitted', async () => {
  const { manager, queries } = fixture();
  await new SafetyFaceProfileMetadataReader().findCurrentForSafety(manager, siteId, reference);
  assert.equal(queries[0]!.params?.[4], 'SAFETY_MF06');
});

test('PPE finalization retains serializable validation and profile consent locks', async () => {
  const queries: { sql: string; params?: unknown[] }[] = [];
  const manager = {
    connection: { driver: { schema: 'test_face_purpose', options: { type: 'postgres' } } },
    queryRunner: { isTransactionActive: true },
    query: async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      return sql === 'SHOW transaction_isolation'
        ? [{ transaction_isolation: 'serializable' }]
        : [];
    },
  } as unknown as EntityManager;
  const reader = new SafetyFaceProfileMetadataReader();
  assert.deepEqual(
    await reader.findCurrentForSafety(manager, siteId, reference, true, 'SAFETY_MF05'),
    { state: 'UNAVAILABLE' },
  );
  assert.equal(queries.length, 2);
  assert.equal(queries[0]!.sql, 'SHOW transaction_isolation');
  assert.match(queries[1]!.sql, /FOR UPDATE OF p,w,c/);
  assert.equal(queries[1]!.params?.[4], 'SAFETY_MF05');
  assert.equal((queries[1]!.sql.match(/purpose\s*=\s*\$5/g) ?? []).length, 2);
});

test('invalid finalization purpose fails before checking transaction isolation', async () => {
  const { manager, queries } = fixture();
  Object.assign(manager, { queryRunner: { isTransactionActive: true } });
  const reader = new SafetyFaceProfileMetadataReader();
  assert.deepEqual(
    await Reflect.apply(reader.findCurrentForSafety, reader, [
      manager,
      siteId,
      reference,
      true,
      'GATE',
    ]),
    { state: 'UNAVAILABLE' },
  );
  assert.equal(queries.length, 0);
});
