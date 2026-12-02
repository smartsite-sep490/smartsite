import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { resolveCameraUpstreamSource } from '../../src/modules/cameras/camera-assigned-preview-source.js';
import { bootstrapBrowserWorkerGeneration } from '../../src/modules/cameras/camera-worker-generations.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

test('assigned browser preview uses current host and never falls back to static source after reader revocation', async () => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    const db = owned.dataSource;
    const site = randomUUID(),
      camera = randomUUID(),
      user = randomUUID(),
      session = randomUUID(),
      lease = randomUUID();
    const secret = 'r'.repeat(43);
    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic')", [site]);
    await db.query(
      "INSERT INTO camera(id,site_id,type,status,external_id,code,name) VALUES($1,$2,'ZONE','ACTIVE','browser-new','browser-new','Synthetic')",
      [camera, site],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$1::uuid::text,'Synthetic','fake',true,false)",
      [user],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), user, site],
    );
    await db.query(
      "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),now(),now()+interval '1 hour')",
      [session, user],
    );
    await db.query(
      `INSERT INTO camera_browser_uplink_frame(camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,state,sequence,width,height,byte_length,captured_at,lease_expires_at,reader_secret_sha256,reader_expires_at)
      VALUES($1,$2,$3,$4,$5,'synthetic','ACTIVE',1,120,80,3,now(),now()+interval '1 minute',$6,now()+interval '1 minute')`,
      [camera, site, lease, user, session, createHash('sha256').update(secret).digest('hex')],
    );
    const generation = await bootstrapBrowserWorkerGeneration(db, camera, [camera], 60000, {
      siteId: site,
      leaseId: lease,
      readerSecret: secret,
      hostId: 'edge',
    });
    const env = {
      NODE_ENV: 'test',
      SMARTSITE_AI_PREVIEW_SOURCES: { 'browser-new': 'https://stale.example' },
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'edge', label: 'Trusted', siteIds: [site], origin: 'https://assigned.example' },
      ]),
    };
    const config = new ConfigService<BackendEnvironment, true>(
      env as unknown as BackendEnvironment,
    );
    const resolve = () => resolveCameraUpstreamSource(config, db, site, camera, 'browser-new');
    assert.deepEqual(await resolve(), {
      kind: 'ASSIGNED',
      assignment: {
        hostId: 'edge',
        origin: 'https://assigned.example',
        generationId: generation.workerGenerationId,
        streamSessionId: lease,
      },
    });
    await db.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [session]);
    assert.deepEqual(await resolve(), { kind: 'ASSIGNED_UNAVAILABLE' });
    await db.query('UPDATE auth_session SET revoked_at=NULL WHERE id=$1', [session]);
    await db.query(
      "UPDATE camera_browser_uplink_frame SET reader_expires_at=clock_timestamp()-interval '1 second' WHERE camera_id=$1",
      [camera],
    );
    assert.deepEqual(await resolve(), { kind: 'ASSIGNED_UNAVAILABLE' });
    await db.query(
      "UPDATE camera_browser_uplink_frame SET reader_expires_at=clock_timestamp()+interval '1 minute' WHERE camera_id=$1",
      [camera],
    );
    await db.query(
      'UPDATE camera_worker_generation SET is_current=false,revoked_at=clock_timestamp() WHERE id=$1',
      [generation.workerGenerationId],
    );
    assert.deepEqual(await resolve(), { kind: 'ASSIGNED_UNAVAILABLE' });
  } finally {
    await owned.dispose();
  }
});
