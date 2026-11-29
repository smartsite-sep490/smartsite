import assert from 'node:assert/strict';
import test from 'node:test';
import { MIGRATIONS } from '../src/database/migrations.js';
import { buildTypeOrmOptions } from '../src/database/typeorm.options.js';
import { buildMigrationOptions } from '../src/database/typeorm.migration-profile.js';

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
