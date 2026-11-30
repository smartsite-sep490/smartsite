import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoMigrationEnvironment } from '../apps/backend/scripts/migrate-demo.mjs';

test('demo migrations select the complete profile and public schema without changing the connection', () => {
  const environment = {
    DATABASE_URL: 'postgresql://demo:fake@localhost/demo',
    DIRECT_URL: 'postgresql://demo:fake@localhost/direct',
    NODE_ENV: 'production',
  };
  const before = { ...environment };
  assert.deepEqual(demoMigrationEnvironment(environment), {
    ...environment,
    DATABASE_SCHEMA: 'public',
    SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v17-identification-ppe-authority',
  });
  assert.deepEqual(environment, before);
});

test('demo migrations preserve an explicit schema and reject a conflicting profile', () => {
  assert.equal(demoMigrationEnvironment({ DATABASE_SCHEMA: 'demo' }).DATABASE_SCHEMA, 'demo');
  assert.equal(demoMigrationEnvironment({ DATABASE_SCHEMA: '' }).DATABASE_SCHEMA, '');
  assert.doesNotThrow(() =>
    demoMigrationEnvironment({
      SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v17-identification-ppe-authority',
    }),
  );
  for (const profile of ['', 'tracked-v16', 'unknown']) {
    assert.throws(
      () => demoMigrationEnvironment({ SMARTSITE_DB_MIGRATION_PROFILE: profile }),
      /Demo migrations require/,
    );
  }
});
