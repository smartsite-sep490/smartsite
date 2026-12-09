import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

test('automatic Face jobs have durable per-case purpose uniqueness and bounded lease attempts', async () => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    const [table] = await owned.dataSource.query(
      "SELECT to_regclass(current_schema()||'.safety_episode_face_job') AS name",
    );
    assert.ok(table.name, 'automatic matching must survive request and process restarts');
    const checks: { definition: string }[] = await owned.dataSource
      .query(`SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
      WHERE r.relnamespace=current_schema()::regnamespace AND r.relname='safety_episode_face_job'`);
    assert.ok(checks.some((c) => /PRIMARY KEY \(episode_id, purpose\)/.test(c.definition)));
    assert.ok(checks.some((c) => /attempts/.test(c.definition) && /3/.test(c.definition)));
  } finally {
    await owned.dispose();
  }
});
