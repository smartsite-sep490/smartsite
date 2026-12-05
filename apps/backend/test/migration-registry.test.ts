import assert from 'node:assert/strict';
import test from 'node:test';
import { MIGRATIONS } from '../src/database/migrations.js';
import { buildTypeOrmOptions } from '../src/database/typeorm.options.js';
import { buildMigrationOptions } from '../src/database/typeorm.migration-profile.js';
import * as profiles from '../src/database/migration-profile-names.js';

test('combined Mask authority profile extends only the full authority inventory', () => {
  const config = { DATABASE_URL: 'postgresql://unit:unit@localhost/unit' };
  const select = (profile: string) =>
    buildMigrationOptions(config, { profile, schema: 'authority_fixture' });
  const authority = select('tracked-v17-identification-ppe-authority');
  const combined = select('tracked-v18-identification-ppe-mask-authority');
  const storage = select('tracked-v18-identification-ppe-mask');
  assert.ok(
    Array.isArray(authority.migrations) &&
      Array.isArray(combined.migrations) &&
      Array.isArray(storage.migrations),
  );
  const names = (migrations: typeof combined.migrations) =>
    (migrations as { name: string }[]).map((m) => m.name);
  assert.deepEqual(names(combined.migrations), [
    ...names(authority.migrations),
    'MaskPolicyStorage1795046400017',
  ]);
  assert.equal(new Set(names(combined.migrations)).size, names(combined.migrations).length);
  assert.equal(
    names(storage.migrations).some((name) => name.startsWith('InstallAuthority')),
    false,
  );
  assert.equal(combined.synchronize, false);
  assert.equal(combined.migrationsRun, false);
  assert.throws(
    () =>
      buildMigrationOptions(config, { profile: 'tracked-v18-identification-ppe-mask-authority' }),
    /Explicit tracked schema/,
  );
  const predicate = Reflect.get(profiles, 'includesAuthorityProfile');
  assert.equal(typeof predicate, 'function');
  for (const profile of [
    ...profiles.TRACKED_MIGRATION_PROFILES,
    undefined,
    'legacy',
    'tracked-v18-identification-ppe-mask-authority-extra',
  ]) {
    assert.equal(
      predicate(profile),
      profile === 'tracked-v17-identification-ppe-authority' ||
        profile === 'tracked-v18-identification-ppe-mask-authority',
    );
  }
});

test('registers general migrations exactly once and preserves the authority profile safety boundary', () => {
  const config = { DATABASE_URL: 'postgresql://unit:unit@localhost/unit' };
  const base = buildTypeOrmOptions(config);
  const authority = buildMigrationOptions(config, {
    profile: 'tracked-v17-identification-ppe-authority',
    schema: 'authority_fixture',
  });
  assert.deepEqual(base.migrations, MIGRATIONS);
  assert.notEqual(base.migrations, MIGRATIONS, 'each connection must own its migration array');
  assert.equal(new Set(MIGRATIONS.map((migration) => migration.name)).size, MIGRATIONS.length);
  assert.ok(Array.isArray(authority.migrations));
  const names = authority.migrations.map((migration) => {
    assert.equal(typeof migration, 'function');
    return typeof migration === 'function' ? migration.name : '';
  });
  assert.deepEqual(names.slice(-5), [
    'InstallAuthorityJournal1795046400012',
    'InstallAuthorityCutover1795046400013',
    'ExactMf06AuthorityTime1795046400014',
    'Mf06RetrospectiveBinding1795046400015',
    'Mf06RetrospectiveResult1795046400016',
  ]);
  assert.equal(new Set(names).size, names.length);
  assert.equal(authority.synchronize, false);
  assert.equal(authority.migrationsRun, false);
});

test('a new application migration is included without changing the authority profile or existing connections', () => {
  const config = { DATABASE_URL: 'postgresql://unit:unit@localhost/unit' };
  const before = buildTypeOrmOptions(config);
  class ApplicationOnly1800000000000 {
    async up() {}
    async down() {}
  }
  MIGRATIONS.push(ApplicationOnly1800000000000);
  try {
    const next = buildTypeOrmOptions(config);
    const authority = buildMigrationOptions(config, {
      profile: 'tracked-v17-identification-ppe-authority',
      schema: 'authority_fixture',
    });
    assert.ok(Array.isArray(before.migrations));
    assert.ok(Array.isArray(next.migrations));
    assert.ok(Array.isArray(authority.migrations));
    assert.equal(before.migrations.includes(ApplicationOnly1800000000000), false);
    assert.equal(next.migrations.at(-1), ApplicationOnly1800000000000);
    assert.equal(authority.migrations.filter((m) => m === ApplicationOnly1800000000000).length, 1);
    assert.deepEqual(next, {
      ...before,
      migrations: [...before.migrations, ApplicationOnly1800000000000],
    });
  } finally {
    assert.equal(MIGRATIONS.pop(), ApplicationOnly1800000000000);
  }
});

test('camera source assignment storage is installed by the general migration registry', () => {
  const names = MIGRATIONS.map((migration) => migration.name);
  for (const name of [
    'CameraBrowserReaderAssignment1795824000001',
    'PhysicalSourceAssignment1795824000002',
  ])
    assert.equal(names.filter((registered) => registered === name).length, 1);
});
