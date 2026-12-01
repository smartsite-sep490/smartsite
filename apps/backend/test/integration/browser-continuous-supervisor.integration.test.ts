import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { createBrowserWorkerSupervisor } from '../../src/scripts/browser-worker-supervisor.js';
import { createTestConfig } from '../support/config.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

test('continuous metadata heartbeats retain the assigned supervisor without exposing absent DB pixels', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const site = randomUUID(),
    camera = randomUUID(),
    owner = randomUUID(),
    session = randomUUID(),
    lease = randomUUID();
  const hostId = 'synthetic-continuous-host';
  const config = createTestConfig({
    BROWSER_CAMERA_UPLINK_ENABLED: 'true',
    SMARTSITE_AI_SOURCE_APPLY_ENABLED: 'true',
    SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
      { id: hostId, label: 'Synthetic host', origin: 'http://127.0.0.1:62041', siteIds: [site] },
    ]),
  });
  const capture = new CameraBrowserUplinkService(
    config,
    {} as AuthService,
    {} as CameraConfigurationService,
    db,
  );
  let starts = 0,
    stops = 0,
    generationId = '',
    readerSecret = '';
  const supervisor = createBrowserWorkerSupervisor(
    { siteId: site, cameraId: camera, allowedCameraIds: [camera], hostId, leaseMs: 60_000 },
    capture,
    db,
    async (reader, generation) => {
      starts++;
      generationId = generation.workerGenerationId;
      readerSecret = reader.readerSecret;
      return {
        exited: new Promise(() => {}),
        stop: async () => {
          stops++;
        },
      };
    },
  );
  try {
    await owned.initialize();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic continuous Site')",
      [site],
    );
    await db.query(
      "INSERT INTO camera(id,site_id,type,status,external_id,code,name) VALUES($1,$2,'ZONE','ACTIVE','continuous-cam',$1::uuid::text,'Synthetic camera')",
      [camera, site],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$1::uuid::text,'Synthetic owner','fake',true,false)",
      [owner],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), owner, site],
    );
    await db.query(
      "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),clock_timestamp(),clock_timestamp()+interval '1 day')",
      [session, owner],
    );
    await db.query(
      `INSERT INTO camera_browser_uplink_frame(camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,state,sequence,lease_expires_at) VALUES($1,$2,$3,$4,$5,'synthetic-tab','ACTIVE',0,clock_timestamp()+interval '30 seconds')`,
      [camera, site, lease, owner, session],
    );
    assert.equal(
      await capture.findAssignableBrowserLease(site, camera, hostId),
      null,
      'an empty capture must not launch AI',
    );

    // Continuous relay validates pixels in memory, persisting only this bounded frame metadata.
    const heartbeat = (sequence: number) =>
      db.query(
        `UPDATE camera_browser_uplink_frame SET sequence=$2,width=640,height=480,byte_length=512,captured_at=clock_timestamp(),updated_at=clock_timestamp(),lease_expires_at=clock_timestamp()+interval '30 seconds',jpeg_bytes=NULL WHERE camera_id=$1`,
        [camera, sequence],
      );
    await heartbeat(1);
    await supervisor.reconcile();
    assert.equal(starts, 1, 'a valid continuous capture must be assignable without a stored JPEG');
    const firstGeneration = generationId;
    const [{ expiry: firstExpiry }] = await db.query(
      'SELECT reader_expires_at AS expiry FROM camera_browser_uplink_frame WHERE camera_id=$1',
      [camera],
    );
    for (let sequence = 2; sequence <= 4; sequence++) {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      await heartbeat(sequence);
      assert.equal(
        (await capture.findAssignableBrowserLease(site, camera, hostId))?.leaseId,
        lease,
      );
      await supervisor.reconcile();
      assert.equal(await capture.readFreshFrame(site, camera), null);
      assert.equal((await capture.pollFreshFrame(site, camera)).status, 'UNAVAILABLE');
      assert.equal(
        await capture.readClaimedBrowserFrame(site, camera, lease, 0, readerSecret),
        null,
      );
    }
    assert.equal(starts, 1, 'metadata heartbeats renew the existing worker instead of relaunching');
    assert.equal(stops, 0);
    assert.equal(generationId, firstGeneration);
    const [{ expiry: nextExpiry, jpeg_bytes: pixels }] = await db.query(
      'SELECT reader_expires_at AS expiry,jpeg_bytes FROM camera_browser_uplink_frame WHERE camera_id=$1',
      [camera],
    );
    assert.ok(new Date(nextExpiry).getTime() > new Date(firstExpiry).getTime());
    assert.equal(pixels, null);
    assert.equal(await capture.findAssignableBrowserLease(randomUUID(), camera, hostId), null);
    assert.equal(await capture.findAssignableBrowserLease(site, camera, 'foreign-host'), null);

    await db.query(
      "UPDATE camera_browser_uplink_frame SET captured_at=clock_timestamp()-interval '3 seconds' WHERE camera_id=$1",
      [camera],
    );
    assert.equal(await capture.findAssignableBrowserLease(site, camera, hostId), null);
    assert.equal(
      await capture.claimBrowserFrameReader(site, camera, lease, readerSecret, false, hostId),
      false,
    );
    await heartbeat(5);
    await db.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [session]);
    assert.equal(await capture.findAssignableBrowserLease(site, camera, hostId), null);
    assert.equal(
      await capture.claimBrowserFrameReader(site, camera, lease, readerSecret, false, hostId),
      false,
    );
  } finally {
    await supervisor.close();
    await owned.dispose();
  }
});
