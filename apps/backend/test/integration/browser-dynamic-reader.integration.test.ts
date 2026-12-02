import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import {
  bootstrapBrowserWorkerGeneration,
  revokeCameraWorkerGeneration,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createBrowserWorkerSupervisor } from '../../src/scripts/browser-worker-supervisor.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { createTestConfig } from '../support/config.js';

function makeJpeg(seed: number): Buffer {
  const sofPayload = Buffer.from([
    0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
  ]);
  const sosPayload = Buffer.from([0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xc0]),
    sofPayload,
    Buffer.from([0xff, 0xda]),
    sosPayload,
    Buffer.alloc(512, seed & 0xff),
    Buffer.from([0xff, 0xd9]),
  ]);
}

test('PostgreSQL 5433 dynamic browser reader supports non-static camera via configured Site host and fails closed across revocation/expiry/cross-site/hybrid', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  try {
    await owned.initialize();

    const siteA = randomUUID();
    const siteB = randomUUID();
    const dynamicCam = randomUUID();
    const hostlessCam = randomUUID();
    const staticCam = randomUUID();
    const hybridCam = randomUUID();
    const managerId = randomUUID();
    const sessionId = randomUUID();
    const leaseA = randomUUID();
    const leaseHostless = randomUUID();
    const leaseStatic = randomUUID();
    const leaseHybrid = randomUUID();

    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Dynamic Site A'),($2,$2::uuid::text,'Dynamic Site B')",
      [siteA, siteB],
    );
    await db.query(
      `INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES
       ('ZONE','ACTIVE',$1,$5,'cam-dyn-a','cam-dyn-a','Dynamic Cam A'),
       ('ZONE','ACTIVE',$2,$5,'cam-hostless','cam-hostless','Hostless Cam'),
       ('ZONE','ACTIVE',$3,$5,'cam-static-a','cam-static-a','Static Cam A'),
       ('ZONE','ACTIVE',$4,$5,'cam-hybrid-a','cam-hybrid-a','Hybrid Cam A')`,
      [dynamicCam, hostlessCam, staticCam, hybridCam, siteA],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1::uuid,$1::text,'Manager','fixture',true,false)",
      [managerId],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), managerId, siteA],
    );
    await db.query(
      "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),clock_timestamp(),clock_timestamp() + interval '1 day')",
      [sessionId, managerId],
    );

    const jpeg = makeJpeg(0x5a);
    const seedUplinkFrame = (cameraId: string, leaseId: string, readerSecret?: string) =>
      db.query(
        `INSERT INTO camera_browser_uplink_frame
           (camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,
            state,sequence,width,height,byte_length,captured_at,lease_expires_at,
            reader_secret_sha256,reader_expires_at,reader_after_sequence,updated_at,jpeg_bytes)
         VALUES($1,$2,$3,$4,$5,'tab-1','ACTIVE',1,640,480,$6,
                clock_timestamp(),clock_timestamp() + interval '30 seconds',
                $7,CASE WHEN $7::char(64) IS NULL THEN NULL ELSE clock_timestamp() + interval '30 seconds' END,
                0,clock_timestamp(),$8)`,
        [
          cameraId,
          siteA,
          leaseId,
          managerId,
          sessionId,
          jpeg.byteLength,
          readerSecret ? createHash('sha256').update(readerSecret).digest('hex') : null,
          jpeg,
        ],
      );

    await seedUplinkFrame(dynamicCam, leaseA);
    const hostlessSecret = randomBytes(32).toString('base64url');
    await seedUplinkFrame(hostlessCam, leaseHostless, hostlessSecret);
    const staticSecret = randomBytes(32).toString('base64url');
    await seedUplinkFrame(staticCam, leaseStatic, staticSecret);
    const hybridSecret = randomBytes(32).toString('base64url');
    await seedUplinkFrame(hybridCam, leaseHybrid, hybridSecret);

    const hostId = 'edge-browser-a';
    const hostEntry = {
      id: hostId,
      label: 'Dynamic Browser Host',
      origin: 'http://127.0.0.1:62041',
      siteIds: [siteA],
    };
    const config = createTestConfig({
      BROWSER_CAMERA_UPLINK_ENABLED: 'true',
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: 'true',
      AI_CONFIGURATION_CAMERA_IDS: staticCam,
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([hostEntry]),
    });
    const sites = new SiteConfigurationService(db);
    const cameras = new CameraConfigurationService(
      db,
      new ZoneConfigurationService(db, sites),
      sites,
    );
    const capture = new CameraBrowserUplinkService(config, {} as AuthService, cameras, db);

    // 1. Find + claim fail without matching configured host and succeed with matching host (without static camera env).
    assert.equal(await capture.findAssignableBrowserLease(siteA, dynamicCam), null);
    assert.equal(await capture.findAssignableBrowserLease(siteA, dynamicCam, 'wrong-host'), null);
    assert.deepEqual(await capture.findAssignableBrowserLease(siteA, dynamicCam, hostId), {
      siteId: siteA,
      cameraId: dynamicCam,
      cameraExternalId: 'cam-dyn-a',
      leaseId: leaseA,
    });

    const preGenSecret = randomBytes(32).toString('base64url');
    assert.equal(
      await capture.claimBrowserFrameReader(
        siteA,
        dynamicCam,
        leaseA,
        preGenSecret,
        false,
        'wrong-host',
      ),
      false,
    );
    assert.equal(
      await capture.claimBrowserFrameReader(siteA, dynamicCam, leaseA, preGenSecret, false, hostId),
      true,
    );
    // Mere reader claim without a current host-bound browser generation never allows non-static frame read.
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, dynamicCam, leaseA, 0, preGenSecret),
      null,
    );
    await capture.releaseBrowserFrameReader(siteA, dynamicCam, leaseA, preGenSecret);

    // 2. Factory supervisor with hostId claims, bootstraps browser_host_id + reader digest, and unlocks readClaimedBrowserFrame.
    let issuedGenId = '';
    let activeReaderSecret = '';
    const supervisor = createBrowserWorkerSupervisor(
      {
        siteId: siteA,
        cameraId: dynamicCam,
        leaseMs: 60_000,
        allowedCameraIds: [dynamicCam],
        hostId,
      },
      capture,
      db,
      async (reader, generation) => {
        activeReaderSecret = reader.readerSecret;
        issuedGenId = generation.workerGenerationId;
        return { exited: new Promise(() => {}), stop: async () => {} };
      },
    );
    await supervisor.reconcile();

    const [genRow] = await db.query(
      'SELECT browser_host_id, browser_reader_sha256 FROM camera_worker_generation WHERE id = $1',
      [issuedGenId],
    );
    assert.equal(genRow.browser_host_id, hostId);
    assert.equal(
      genRow.browser_reader_sha256,
      createHash('sha256').update(activeReaderSecret).digest('hex'),
    );

    const dynamicFrame = await capture.readClaimedBrowserFrame(
      siteA,
      dynamicCam,
      leaseA,
      0,
      activeReaderSecret,
    );
    assert.equal(dynamicFrame?.leaseId, leaseA);
    assert.deepEqual(dynamicFrame?.jpegBytes, jpeg);

    // 3. Fail-closed gating: wrong site, source-apply off, wrong/cross-site host, duplicate host, expired reader, revoked owner/generation.
    assert.equal(
      await capture.readClaimedBrowserFrame(siteB, dynamicCam, leaseA, 0, activeReaderSecret),
      null,
    );
    config.set('SMARTSITE_AI_SOURCE_APPLY_ENABLED', false);
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, dynamicCam, leaseA, 0, activeReaderSecret),
      null,
    );
    config.set('SMARTSITE_AI_SOURCE_APPLY_ENABLED', true);

    config.set('SMARTSITE_AI_SOURCE_HOSTS', JSON.stringify([{ ...hostEntry, siteIds: [siteB] }]));
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, dynamicCam, leaseA, 0, activeReaderSecret),
      null,
    );
    config.set('SMARTSITE_AI_SOURCE_HOSTS', JSON.stringify([hostEntry, hostEntry]));
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, dynamicCam, leaseA, 0, activeReaderSecret),
      null,
    );
    config.set('SMARTSITE_AI_SOURCE_HOSTS', JSON.stringify([hostEntry]));
    assert.ok(
      await capture.readClaimedBrowserFrame(siteA, dynamicCam, leaseA, 0, activeReaderSecret),
    );

    // Legacy hostless browser generation never unlocks non-static reader.
    await bootstrapBrowserWorkerGeneration(db, hostlessCam, [hostlessCam], 60_000, {
      siteId: siteA,
      leaseId: leaseHostless,
      readerSecret: hostlessSecret,
    });
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, hostlessCam, leaseHostless, 0, hostlessSecret),
      null,
    );

    // Hybrid physical+browser generation never unlocks dynamic reader.
    await db.query(
      `INSERT INTO camera_worker_generation
         (id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,
          browser_reader_sha256,browser_host_id,
          physical_host_id,physical_source_kind,physical_source_revision,physical_probe_receipt_id,physical_activation_command_id)
       VALUES($1,$2,$3,$4,repeat('a',64),true,clock_timestamp(),clock_timestamp()+interval '1 minute',
          $5,$6,$6,'LIVE',1,$7,$8)`,
      [
        randomUUID(),
        hybridCam,
        siteA,
        leaseHybrid,
        createHash('sha256').update(hybridSecret).digest('hex'),
        hostId,
        randomUUID(),
        randomUUID(),
      ],
    );
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, hybridCam, leaseHybrid, 0, hybridSecret),
      null,
    );

    // Expired reader grant denies non-static read.
    await db.query(
      "UPDATE camera_browser_uplink_frame SET reader_expires_at = clock_timestamp() - interval '1 second' WHERE camera_id = $1",
      [dynamicCam],
    );
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, dynamicCam, leaseA, 0, activeReaderSecret),
      null,
    );
    await db.query(
      "UPDATE camera_browser_uplink_frame SET reader_expires_at = clock_timestamp() + interval '30 seconds' WHERE camera_id = $1",
      [dynamicCam],
    );

    // Revoked generation (via supervisor.close) immediately denies read.
    await supervisor.close();
    assert.equal(
      await capture.readClaimedBrowserFrame(siteA, dynamicCam, leaseA, 0, activeReaderSecret),
      null,
    );
    // Double-check direct revoke path too.
    await revokeCameraWorkerGeneration(db, dynamicCam, [dynamicCam], issuedGenId);

    // 4. Static allowlist exact-camera legacy path keeps working without hostId or browser_host_id.
    assert.equal(
      (await capture.findAssignableBrowserLease(siteA, staticCam))?.leaseId,
      leaseStatic,
    );
    assert.deepEqual(
      (await capture.readClaimedBrowserFrame(siteA, staticCam, leaseStatic, 0, staticSecret))
        ?.jpegBytes,
      jpeg,
    );
  } finally {
    await owned.dispose();
  }
});
