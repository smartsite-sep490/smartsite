import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { retireMismatchedBrowserView } from '../../src/modules/cameras/camera-browser-view-dimensions.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

test('browser view retirement requires changed dimensions and the current scoped capture owner on PostgreSQL', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  try {
    await owned.initialize();
    const siteId = randomUUID();
    const cameraId = randomUUID();
    const leaseId = randomUUID();
    const ownerUserId = randomUUID();
    const ownerSessionId = randomUUID();
    const nowMs = Date.now();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic dimensions site')",
      [siteId],
    );
    await db.query(
      "INSERT INTO camera(id,site_id,code,name,external_id,type,status) VALUES($1,$2,$1::uuid::text,'Synthetic webcam',$1::uuid::text,'ZONE','ACTIVE')",
      [cameraId, siteId],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic manager','fixture')",
      [ownerUserId],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), ownerUserId, siteId],
    );
    await db.query(
      "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),now(),now()+interval '1 day')",
      [ownerSessionId, ownerUserId],
    );
    await db.query(
      `INSERT INTO camera_browser_uplink_frame
      (camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,state,sequence,width,height,byte_length,captured_at,lease_expires_at,jpeg_bytes)
      VALUES($1,$2,$3,$4,$5,'synthetic','ACTIVE',1,270,480,3,now(),now()+interval '1 minute',$6)`,
      [cameraId, siteId, leaseId, ownerUserId, ownerSessionId, Buffer.from([1, 2, 3])],
    );
    await db.query(
      `INSERT INTO camera_view_revision
      (camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
      VALUES($1,1,$2,$3,'LIVE',640,480,'UNCONFIRMED',true,now())`,
      [cameraId, siteId, randomUUID()],
    );
    const input = {
      siteId,
      cameraId,
      leaseId,
      ownerUserId,
      ownerSessionId,
      width: 270,
      height: 480,
      nowMs,
    };
    for (const denied of [
      { ...input, siteId: randomUUID() },
      { ...input, cameraId: randomUUID() },
      { ...input, leaseId: randomUUID() },
      { ...input, ownerUserId: randomUUID() },
      { ...input, ownerSessionId: randomUUID() },
      { ...input, nowMs: nowMs + 86_400_001 },
      { ...input, width: 640, height: 480 },
    ])
      assert.equal(await retireMismatchedBrowserView(db, denied), false);
    assert.equal(await retireMismatchedBrowserView(db, input), true);
    assert.equal(
      await retireMismatchedBrowserView(db, input),
      false,
      'retry is idempotent and fresh reference authoring remains possible',
    );
    const [view] = await db.query(
      'SELECT is_current,retired_at FROM camera_view_revision WHERE camera_id=$1',
      [cameraId],
    );
    assert.equal(view.is_current, false);
    assert.ok(view.retired_at);
    await db.query(
      `INSERT INTO camera_view_revision
      (camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
      VALUES($1,2,$2,$3,'LIVE',270,480,'UNCONFIRMED',true,now())`,
      [cameraId, siteId, randomUUID()],
    );
    assert.equal(
      await retireMismatchedBrowserView(db, input),
      false,
      'fresh matching reference survives',
    );
    await db.query(
      'UPDATE camera_view_revision SET is_current=false,retired_at=clock_timestamp() WHERE camera_id=$1 AND is_current=true',
      [cameraId],
    );
    await db.query(
      `INSERT INTO camera_view_revision
       (camera_id,revision,site_id,session_id,source_kind,width,height,source_width,source_height,view_validity,is_current,created_at)
       VALUES($1,3,$2,$3,'LIVE',270,480,540,960,'UNCONFIRMED',true,clock_timestamp()+interval '1 second')`,
      [cameraId, siteId, randomUUID()],
    );
    assert.equal(
      await retireMismatchedBrowserView(db, input),
      true,
      'source dimensions remain authoritative over preview dimensions, including clock skew',
    );
    const [futureView] = await db.query(
      'SELECT retired_at>=created_at AS valid FROM camera_view_revision WHERE camera_id=$1 AND revision=3',
      [cameraId],
    );
    assert.equal(futureView.valid, true);
  } finally {
    await owned.dispose();
  }
});
