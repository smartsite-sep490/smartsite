import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { DataSource } from 'typeorm';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { UserRole } from '../../src/database/entities/index.js';
import { SiteAccessSetupService } from '../../src/modules/workforce/access/site-access-setup.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

const owned = createIsolatedTestDatabase();
const db = owned.dataSource;
let upgrade: DataSource;
before(async () => {
  await owned.initialize();
  upgrade = new DataSource(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: 'tracked-v18-identification-ppe-mask', schema: db.driver.schema },
    ),
  );
  await upgrade.initialize();
  await upgrade.runMigrations();
});
after(async () => {
  if (upgrade?.isInitialized) await upgrade.destroy();
  await owned.dispose();
});
test('access setup reports active Face enrollment only inside the permitted Site and Contractor scope', async () => {
  const site = randomUUID(),
    otherSite = randomUUID(),
    contractor = randomUUID(),
    otherContractor = randomUUID(),
    user = randomUUID();
  for (const id of [site, otherSite])
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic Face setup Site')",
      [id],
    );
  for (const id of [contractor, otherContractor])
    await db.query(
      "INSERT INTO contractor(id,code,name,is_active) VALUES($1,$1::uuid::text,'Synthetic contractor',true)",
      [id],
    );
  await db.query(
    "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$1::uuid::text,'Synthetic manager','not-login',true,false)",
    [user],
  );
  const active = randomUUID(),
    revoked = randomUUID(),
    missing = randomUUID(),
    foreign = randomUUID();
  for (const [id, siteId, c] of [
    [active, site, contractor],
    [revoked, site, contractor],
    [missing, site, otherContractor],
    [foreign, otherSite, contractor],
  ]) {
    await db.query(
      "INSERT INTO worker(id,site_id,contractor_id,external_id,display_name,is_active) VALUES($1,$2,$3,$1::uuid::text,'Synthetic worker',true)",
      [id, siteId, c],
    );
  }
  for (const [workerId, status] of [
    [active, 'ACTIVE'],
    [revoked, 'REVOKED'],
    [foreign, 'ACTIVE'],
  ])
    await db.query(
      `INSERT INTO face_profile(id,worker_id,encrypted_template,profile_reference_hash,model_version,status,consent_version,consented_at,created_by_user_id,consent_method,revoked_at) VALUES($1,$2,$3,$4,'synthetic-model',$5::varchar,'v2.0-2026',statement_timestamp(),$6,'SUPERVISED_WORKER_CONFIRMATION',CASE WHEN $5::varchar='REVOKED' THEN statement_timestamp() ELSE NULL END)`,
      [
        randomUUID(),
        workerId,
        'SYNTHETIC-NOT-A-TEMPLATE'.padEnd(128, 'x'),
        createHash('sha256').update(String(workerId)).digest('hex'),
        status,
        user,
      ],
    );
  const service = new SiteAccessSetupService(db);
  const actor = {
    id: user,
    mustChangePassword: false,
    roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: site }],
  };
  const result = await service.options(actor, site);
  assert.equal(result.workers.find((w) => w.id === active)?.faceRegistered, true);
  assert.equal(result.workers.find((w) => w.id === revoked)?.faceRegistered, false);
  assert.equal(result.workers.find((w) => w.id === missing)?.faceRegistered, false);
  assert.equal(
    result.workers.some((w) => w.id === foreign),
    false,
  );
  assert.equal(JSON.stringify(result).includes('SYNTHETIC-NOT-A-TEMPLATE'), false);
  for (const c of [contractor, otherContractor])
    await db.query(
      'INSERT INTO contractor_site_participation(id,site_id,contractor_id,valid_from,is_active) VALUES($1,$2,$3,statement_timestamp(),true)',
      [randomUUID(), site, c],
    );
  await db.query(
    'INSERT INTO contractor_representative_assignment(id,site_id,contractor_id,user_id) VALUES($1,$2,$3,$4)',
    [randomUUID(), site, contractor, user],
  );
  const representative = await service.options(
    { ...actor, roleAssignments: [{ role: UserRole.CONTRACTOR_REPRESENTATIVE, siteId: site }] },
    site,
  );
  assert.equal(
    representative.workers.some((w) => w.id === active && w.faceRegistered),
    true,
  );
  assert.equal(
    representative.workers.some((w) => w.id === missing || w.id === foreign),
    false,
  );
  await assert.rejects(service.options(actor, otherSite), { status: 403 });
});
