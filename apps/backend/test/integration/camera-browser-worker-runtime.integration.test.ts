import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { UserRole } from '../../src/database/entities/user.entity.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import {
  BrowserWorkerHost,
  BrowserWorkerOwnershipUncertainError,
} from '../../src/modules/cameras/browser-worker-host.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { findAuthorizedActiveBrowserCapture } from '../../src/modules/cameras/camera-browser-worker-dispatch.js';
import { CameraBrowserWorkerRuntime } from '../../src/modules/cameras/camera-browser-worker-runtime.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import {
  bootstrapBrowserWorkerGeneration,
  bootstrapCameraWorkerGeneration,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

const SERVICE_TOKEN = 'pg-browser-dispatch-service-token-123456';

function makeValid640x480Jpeg(fillByte = 0x33): Buffer {
  const header = Buffer.from([
    0xff,
    0xd8, // SOI
    0xff,
    0xc0, // SOF0 (640x480)
    0x00,
    0x0b,
    0x08,
    0x01,
    0xe0,
    0x02,
    0x80,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xda, // SOS
    0x00,
    0x08,
    0x01,
    0x01,
    0x00,
    0x00,
    0x3f,
    0x00,
  ]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([header, Buffer.alloc(64, fillByte), eoi]);
}

const JPEG = makeValid640x480Jpeg();

test('PostgreSQL 5433 CameraBrowserWorkerRuntime dispatches newly registered cameras dynamically via :browser-dispatch locks, real supervisor, recovery, and stop-before-revoke', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();

    const siteA = randomUUID();
    const siteB = randomUUID();
    const cam1 = randomUUID();
    const camSiteB = randomUUID();
    const camStatic = randomUUID();
    const camPhysical = randomUUID();
    const camRecovered = randomUUID();
    const camUnknownHost = randomUUID();
    const camRevokedSession = randomUUID();
    const camSafetyRole = randomUUID();

    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Dispatch Site A')", [
      siteA,
    ]);
    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Dispatch Site B')", [
      siteB,
    ]);

    const cameraSeeds = [
      { id: cam1, siteId: siteA, ext: 'pg-disp-1', name: 'Cam 1' },
      { id: camSiteB, siteId: siteB, ext: 'pg-disp-b', name: 'Cam Site B' },
      { id: camStatic, siteId: siteA, ext: 'pg-disp-static', name: 'Cam Static' },
      { id: camPhysical, siteId: siteA, ext: 'pg-disp-phys', name: 'Cam Physical' },
      { id: camRecovered, siteId: siteA, ext: 'pg-disp-rec', name: 'Cam Recovered' },
      { id: camUnknownHost, siteId: siteA, ext: 'pg-disp-unk', name: 'Cam Unknown Host' },
      { id: camRevokedSession, siteId: siteA, ext: 'pg-disp-rev', name: 'Cam Revoked Sess' },
      { id: camSafetyRole, siteId: siteA, ext: 'pg-disp-role', name: 'Cam Safety Role' },
    ];
    for (const cam of cameraSeeds) {
      await db.query(
        "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,$3,$3,$4)",
        [cam.id, cam.siteId, cam.ext, cam.name],
      );
    }

    const mgrUser = randomUUID();
    const officerUser = randomUUID();
    const mgrSess = randomUUID();
    const revokedSess = randomUUID();
    const officerSess = randomUUID();

    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1::uuid,$1::text,'Mgr','hash'),($2::uuid,$2::text,'Officer','hash')",
      [mgrUser, officerUser],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER'),($4,$5,$3,'SAFETY_OFFICER'),($6,$2,$7,'SITE_MANAGER')",
      [randomUUID(), mgrUser, siteA, randomUUID(), officerUser, randomUUID(), siteB],
    );
    await db.query(
      `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,revoked_at,expires_at)
       VALUES($1,$2,'WEB',repeat('0',64),now(),NULL,now() + interval '1 day'),
             ($3,$2,'WEB',repeat('1',64),now(),now(),now() + interval '1 day'),
             ($4,$5,'WEB',repeat('2',64),now(),NULL,now() + interval '1 day')`,
      [mgrSess, mgrUser, revokedSess, officerSess, officerUser],
    );

    const auth = {
      authenticate: async (token: string) => {
        if (token === 'tok-mgr') {
          return {
            sessionId: mgrSess,
            clientType: 'WEB' as const,
            user: {
              id: mgrUser,
              username: 'mgr',
              displayName: 'Mgr',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [
                { role: UserRole.SITE_MANAGER, siteId: siteA },
                { role: UserRole.SITE_MANAGER, siteId: siteB },
              ],
            },
          };
        }
        throw new PublicHttpException(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });
      },
    } as unknown as AuthService;

    const envState = {
      NODE_ENV: 'development',
      BROWSER_CAMERA_UPLINK_ENABLED: false,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: false,
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
      // Explicitly empty so newly registered cameras rely on dynamic host-scoped reader/dispatch.
      AI_CONFIGURATION_CAMERA_IDS: [] as string[],
      SMARTSITE_AI_PREVIEW_SOURCES: { 'pg-disp-static': 'http://127.0.0.1:8090' },
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'host-a1', label: 'Host A1', siteIds: [siteA], origin: 'http://127.0.0.1:63101' },
        { id: 'host-a2', label: 'Host A2', siteIds: [siteA], origin: 'http://127.0.0.1:63102' },
      ]),
    };
    const config = new ConfigService<BackendEnvironment, true>(
      envState as unknown as BackendEnvironment,
    );

    const sites = new SiteConfigurationService(db);
    const zones = new ZoneConfigurationService(db, sites);
    const cameraConfig = new CameraConfigurationService(db, zones, sites);
    let currentNowMs = Date.now();
    const uplink = new CameraBrowserUplinkService(
      config,
      auth,
      cameraConfig,
      db,
      () => currentNowMs,
    );

    const remoteCalls: Array<{
      runtime: string;
      origin: string;
      action: 'start' | 'stop' | 'status';
      cameraId: string;
      generationId: string;
      readerSecret?: string;
    }> = [];
    const failStopGenIds = new Set<string>();
    const warnings: unknown[] = [];
    const logger = {
      warn(msg: unknown) {
        warnings.push(msg);
      },
      error(msg: unknown) {
        warnings.push(msg);
      },
    } as unknown as Logger;

    // Ownership scenarios use an explicit readiness port; the unconfigured case below
    // exercises the real canonical policy reader against PostgreSQL.
    const makeRuntime = (runtimeTag: string, canonicalReadiness = false) =>
      new CameraBrowserWorkerRuntime(config, db, uplink, {
        ...(canonicalReadiness ? {} : { isConfigurationReady: async () => true }),
        clock: () => currentNowMs,
        createHost: (origin, token) =>
          new BrowserWorkerHost(origin, token, (async (url, init) => {
            const parsed = new URL(String(url));
            const parts = parsed.pathname.split('/');
            // /v1/browser-workers/:site/:camera/:generation/:action
            const cameraId = parts[4]!;
            const generationId = parts[5]!;
            const action = parts[6] as 'start' | 'stop' | 'status';
            let capturedReaderSecret: string | undefined;
            if (action === 'start') {
              assert.equal(
                new Headers(init?.headers).get('authorization'),
                `Bearer ${SERVICE_TOKEN}`,
              );
              const body = JSON.parse(String(init?.body)) as {
                reader: { leaseId: string; readerSecret: string };
                generation: { workerGenerationId: string; secret: string };
              };
              assert.match(body.reader.readerSecret, /^[A-Za-z0-9_-]{43}$/);
              assert.match(body.generation.secret, /^[A-Za-z0-9_-]{43}$/);
              capturedReaderSecret = body.reader.readerSecret;
            }
            remoteCalls.push({
              runtime: runtimeTag,
              origin: parsed.origin,
              action,
              cameraId,
              generationId,
              ...(capturedReaderSecret ? { readerSecret: capturedReaderSecret } : {}),
            });
            if (action === 'stop' && failStopGenIds.has(generationId)) {
              throw new BrowserWorkerOwnershipUncertainError();
            }
            if (action === 'start') {
              return Response.json({ state: 'RUNNING', generationId });
            }
            if (action === 'stop') {
              return Response.json({ state: 'STOPPED', generationId });
            }
            return Response.json({ state: 'RUNNING', generationId });
          }) as typeof fetch),
        logger,
      });

    const runtimeA = makeRuntime('A');
    const runtimeB = makeRuntime('B');

    // 1. Disabled flags -> zero DB work
    runtimeA.onApplicationBootstrap();
    assert.equal(await runtimeA.tick(), false);
    assert.equal(remoteCalls.length, 0);

    // Enable runtime flags + seed captures
    envState.BROWSER_CAMERA_UPLINK_ENABLED = true;
    envState.SMARTSITE_AI_SOURCE_APPLY_ENABLED = true;

    const lease1 = await uplink.start('tok-mgr', siteA, cam1, { clientSessionId: 'tab-1' });
    assert.ok(await findAuthorizedActiveBrowserCapture(db, siteA, cam1, new Date()));
    assert.equal(await findAuthorizedActiveBrowserCapture(db, siteA, cam1, new Date(), true), null);
    await runtimeA.progressCamera(siteA, cam1);
    assert.equal(remoteCalls.length, 0, 'No first frame must not recover or launch an owner');
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      cam1,
      {
        contentType: 'image/jpeg',
        leaseId: lease1.leaseId,
        sequence: '1',
        capturedAt: new Date().toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );

    // Unconfigured Site B, static cam, physical-bound cam, revoked-session cam, non-manager cam
    const leaseB = await uplink.start('tok-mgr', siteB, camSiteB, { clientSessionId: 'tab-b' });
    await uplink.uploadFrame(
      'tok-mgr',
      siteB,
      camSiteB,
      {
        contentType: 'image/jpeg',
        leaseId: leaseB.leaseId,
        sequence: '1',
        capturedAt: new Date().toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    await db.query(
      `INSERT INTO camera_browser_uplink_frame
         (camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,
          state,sequence,width,height,byte_length,captured_at,lease_expires_at,updated_at)
       VALUES($1,$2,$3,$4,$5,'tab-static','ACTIVE',1,640,480,100,clock_timestamp(),clock_timestamp() + interval '15 seconds',clock_timestamp()),
             ($6,$2,$7,$4,$8,'tab-rev','ACTIVE',1,640,480,100,clock_timestamp(),clock_timestamp() + interval '15 seconds',clock_timestamp()),
             ($9,$2,$10,$11,$12,'tab-role','ACTIVE',1,640,480,100,clock_timestamp(),clock_timestamp() + interval '15 seconds',clock_timestamp())`,
      [
        camStatic,
        siteA,
        randomUUID(),
        mgrUser,
        mgrSess,
        camRevokedSession,
        randomUUID(),
        revokedSess,
        camSafetyRole,
        randomUUID(),
        officerUser,
        officerSess,
      ],
    );
    await bootstrapCameraWorkerGeneration(db, camPhysical, [camPhysical], 60_000, undefined, {
      hostId: 'host-a1',
      sourceKind: 'LIVE',
      sourceRevision: 1,
      probeReceiptId: randomUUID(),
      activationCommandId: randomUUID(),
    });
    await db.query(
      `INSERT INTO camera_browser_uplink_frame
         (camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,
          state,sequence,width,height,byte_length,captured_at,lease_expires_at,updated_at)
       VALUES($1,$2,$3,$4,$5,'tab-phys','ACTIVE',1,640,480,100,clock_timestamp(),clock_timestamp() + interval '15 seconds',clock_timestamp())`,
      [camPhysical, siteA, randomUUID(), mgrUser, mgrSess],
    );

    // Raw webcam registration alone must not repeatedly issue workers before its
    // current geometry/PPE bundle exists (the deployed bootstrap failure).
    const unconfiguredRuntime = makeRuntime('unconfigured', true);
    for (let i = 0; i < 3; i++) {
      await unconfiguredRuntime.tick();
      await unconfiguredRuntime.waitForIdle();
    }
    assert.equal(unconfiguredRuntime.activeCount(), 0);
    assert.equal(remoteCalls.length, 0);
    assert.equal(
      (await db.query('SELECT id FROM camera_worker_generation WHERE camera_id=$1', [cam1])).length,
      0,
    );
    await unconfiguredRuntime.onModuleDestroy();

    // 2. An authenticated request drives this camera without any background timer tick.
    await runtimeA.progressCamera(siteA, cam1);
    assert.equal(runtimeA.activeCount(), 1);
    const [genRow1] = (await db.query(
      `SELECT id, to_jsonb(g)->>'browser_host_id' AS "hostId", revoked_at
       FROM camera_worker_generation g
       WHERE camera_id = $1 AND is_current = true`,
      [cam1],
    )) as Array<{ id: string; hostId: string; revoked_at: Date | null }>;
    assert.ok(genRow1?.id);
    assert.equal(genRow1.hostId, 'host-a1');
    assert.equal(genRow1.revoked_at, null);

    // Verify dynamic frame reader works end-to-end with the dispatched reader secret (AI_CONFIGURATION_CAMERA_IDS = [])
    const startCall1 = remoteCalls.find((c) => c.cameraId === cam1 && c.action === 'start');
    assert.ok(startCall1?.readerSecret);
    const dynamicRead = await uplink.readClaimedBrowserFrame(
      siteA,
      cam1,
      lease1.leaseId,
      0,
      startCall1.readerSecret,
    );
    assert.equal(dynamicRead?.leaseId, lease1.leaseId);
    assert.equal(dynamicRead?.sequence, 1);

    // Runtime B sees the same cam1 in PG but is cleanly denied by :browser-dispatch advisory lock
    const bStartCountBefore = remoteCalls.filter((c) => c.runtime === 'B').length;
    assert.equal(await runtimeB.tick(), true);
    await runtimeB.waitForIdle();
    assert.equal(runtimeB.activeCount(), 0);
    assert.equal(remoteCalls.filter((c) => c.runtime === 'B').length, bStartCountBefore);

    // 3. Startup recovery on real PG: seed camRecovered (known host-a2) + camUnknownHost (missing host)
    const oldRecSecret = randomBytes(32).toString('base64url');
    const leaseRec = await uplink.start('tok-mgr', siteA, camRecovered, {
      clientSessionId: 'tab-rec',
    });
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camRecovered,
      {
        contentType: 'image/jpeg',
        leaseId: leaseRec.leaseId,
        sequence: '1',
        capturedAt: new Date().toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camRecovered,
        leaseRec.leaseId,
        oldRecSecret,
        false,
        'host-a2',
      ),
      true,
    );
    const oldRecGen = await bootstrapBrowserWorkerGeneration(
      db,
      camRecovered,
      [camRecovered],
      60_000,
      {
        siteId: siteA,
        leaseId: leaseRec.leaseId,
        readerSecret: oldRecSecret,
        hostId: 'host-a2',
      },
    );

    const unkSecret = randomBytes(32).toString('base64url');
    const leaseUnk = await uplink.start('tok-mgr', siteA, camUnknownHost, {
      clientSessionId: 'tab-unk',
    });
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camUnknownHost,
      {
        contentType: 'image/jpeg',
        leaseId: leaseUnk.leaseId,
        sequence: '1',
        capturedAt: new Date().toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(siteA, camUnknownHost, leaseUnk.leaseId, unkSecret),
      false,
      'Unregistered camera without hostId must fail dynamic claim check too',
    );
    // Seed a direct DB reader claim + unknown host generation to verify runtime fail-closed recovery
    await db.query(
      `UPDATE camera_browser_uplink_frame SET reader_secret_sha256 = $2, reader_expires_at = clock_timestamp() + interval '15 seconds' WHERE camera_id = $1`,
      [camUnknownHost, createHash('sha256').update(unkSecret).digest('hex')],
    );
    const oldUnkGen = await bootstrapBrowserWorkerGeneration(
      db,
      camUnknownHost,
      [camUnknownHost],
      60_000,
      {
        siteId: siteA,
        leaseId: leaseUnk.leaseId,
        readerSecret: unkSecret,
        hostId: 'unknown-host',
      },
    );

    assert.equal(await runtimeA.tick(), true);
    await runtimeA.waitForIdle();
    assert.equal(runtimeA.activeCount(), 2); // cam1 + camRecovered (camUnknownHost failed closed)

    // Verify oldRecGen was stopped on host-a2, canonically revoked, superseded, and recovered on host-a2 via initialRetiredGenerationId
    const [oldRecAfter] = (await db.query(
      'SELECT is_current, revoked_at, superseded_at FROM camera_worker_generation WHERE id = $1',
      [oldRecGen.workerGenerationId],
    )) as Array<{ is_current: boolean; revoked_at: Date | null; superseded_at: Date | null }>;
    assert.equal(oldRecAfter?.is_current, false);
    assert.ok(oldRecAfter?.revoked_at);
    assert.ok(oldRecAfter?.superseded_at);

    const [newRecGen] = (await db.query(
      `SELECT id, to_jsonb(g)->>'browser_host_id' AS "hostId"
       FROM camera_worker_generation g WHERE camera_id = $1 AND is_current = true`,
      [camRecovered],
    )) as Array<{ id: string; hostId: string }>;
    assert.ok(newRecGen?.id && newRecGen.id !== oldRecGen.workerGenerationId);
    assert.equal(newRecGen.hostId, 'host-a2');

    // Verify camUnknownHost was NOT revoked/started (fail-closed)
    const [unkGenAfter] = (await db.query(
      'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
      [oldUnkGen.workerGenerationId],
    )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
    assert.equal(unkGenAfter?.is_current, true);
    assert.equal(unkGenAfter?.revoked_at, null);

    // 4. Failed stop on session/browser stop retains generation unrevoked + fenced; succeeding releases fence
    await uplink.stop('tok-mgr', siteA, camRecovered, { leaseId: leaseRec.leaseId });
    failStopGenIds.add(newRecGen.id);
    assert.equal(await runtimeA.tick(), true);
    await runtimeA.waitForIdle();
    assert.equal(runtimeA.fencedCount(), 1);
    const [fencedRow] = (await db.query(
      'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
      [newRecGen.id],
    )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
    assert.equal(fencedRow?.is_current, true);
    assert.equal(fencedRow?.revoked_at, null);

    failStopGenIds.delete(newRecGen.id);
    assert.equal(await runtimeA.tick(), true);
    await runtimeA.waitForIdle();
    assert.equal(runtimeA.fencedCount(), 0);
    assert.equal(runtimeA.activeCount(), 1); // only cam1 remains
    const [retiredRow] = (await db.query(
      'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
      [newRecGen.id],
    )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
    assert.equal(retiredRow?.is_current, false);
    assert.ok(retiredRow?.revoked_at);

    // 5. Shutdown releases :browser-dispatch lock after stopping cam1 cleanly; Runtime B honors contention cooldown then picks up cam1
    await runtimeA.onModuleDestroy();
    assert.equal(runtimeA.activeCount(), 0);
    assert.equal(runtimeB.cooldownCount(), 1);

    // Within contention cooldown (+2s): Runtime B skips immediate lock probe even with fresh frame
    currentNowMs += 2_000;
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      cam1,
      {
        contentType: 'image/jpeg',
        leaseId: lease1.leaseId,
        sequence: '2',
        capturedAt: new Date(currentNowMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    assert.equal(await runtimeB.tick(), true);
    await runtimeB.waitForIdle();
    assert.equal(runtimeB.activeCount(), 0);

    // Keep browser lease sliding (+5s -> +7s) then advance past 10s contention cooldown (+4s -> +11s)
    currentNowMs += 5_000;
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      cam1,
      {
        contentType: 'image/jpeg',
        leaseId: lease1.leaseId,
        sequence: '3',
        capturedAt: new Date(currentNowMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    currentNowMs += 4_000;
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      cam1,
      {
        contentType: 'image/jpeg',
        leaseId: lease1.leaseId,
        sequence: '4',
        capturedAt: new Date(currentNowMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    assert.equal(await runtimeB.tick(), true);
    await runtimeB.waitForIdle();
    assert.equal(runtimeB.activeCount(), 1);
    await runtimeB.onModuleDestroy();
    assert.equal(runtimeB.activeCount(), 0);
  } finally {
    await owned.dispose();
  }
});
