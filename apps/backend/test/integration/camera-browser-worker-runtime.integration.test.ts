import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { isFreshBrowserUplinkTimestamp } from '@smartsite/contracts/browser-camera-uplink';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { UserRole } from '../../src/database/entities/user.entity.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import {
  BrowserWorkerHost,
  BrowserWorkerOwnershipUncertainError,
} from '../../src/modules/cameras/browser-worker-host.js';
import { CameraBrowserUplinkController } from '../../src/modules/cameras/camera-browser-uplink.controller.js';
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

test('PostgreSQL 5433 claimBrowserFrameReader renews active matching reader at 2001ms frame age while blocking stale initial claims, invalid scope/auth/source renewals, and >2s frame reads', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();

    const siteA = randomUUID();
    const siteB = randomUUID();
    const camDyn = randomUUID();
    const camFreshOnly = randomUUID();
    const camPhysical = randomUUID();
    const camStatic = randomUUID();
    const mgrUser = randomUUID();
    const mgrSess = randomUUID();

    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Renew Site A'),($2,$2::uuid::text,'Renew Site B')",
      [siteA, siteB],
    );
    for (const [id, ext, name] of [
      [camDyn, 'pg-renew-dyn', 'Renew Dyn'],
      [camFreshOnly, 'pg-renew-fresh', 'Renew Fresh Only'],
      [camPhysical, 'pg-renew-phys', 'Renew Physical'],
      [camStatic, 'pg-renew-static', 'Renew Static'],
    ] as const) {
      await db.query(
        "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,$3,$3,$4)",
        [id, siteA, ext, name],
      );
    }

    let currentNowMs = Date.now();
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1::uuid,$1::text,'Renew Mgr','hash')",
      [mgrUser],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), mgrUser, siteA],
    );
    await db.query(
      `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,revoked_at,expires_at)
       VALUES($1,$2,'WEB',repeat('a',64),$3,NULL,$4)`,
      [mgrSess, mgrUser, new Date(currentNowMs), new Date(currentNowMs + 86_400_000)],
    );

    const auth = {
      authenticate: async (token: string) => {
        if (token === 'tok-mgr') {
          return {
            sessionId: mgrSess,
            clientType: 'WEB' as const,
            user: {
              id: mgrUser,
              username: 'renew-mgr',
              displayName: 'Renew Mgr',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteA }],
            },
          };
        }
        throw new PublicHttpException(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });
      },
    } as unknown as AuthService;

    const previewSources: Record<string, string> = {};
    const envState = {
      NODE_ENV: 'development',
      BROWSER_CAMERA_UPLINK_ENABLED: true,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
      AI_CONFIGURATION_CAMERA_IDS: [] as string[],
      SMARTSITE_AI_PREVIEW_SOURCES: previewSources,
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'host-a1', label: 'Host A1', siteIds: [siteA], origin: 'http://127.0.0.1:63111' },
        { id: 'host-b1', label: 'Host B1', siteIds: [siteB], origin: 'http://127.0.0.1:63112' },
      ]),
    };
    const config = new ConfigService<BackendEnvironment, true>(
      envState as unknown as BackendEnvironment,
    );
    const sites = new SiteConfigurationService(db);
    const zones = new ZoneConfigurationService(db, sites);
    const cameraConfig = new CameraConfigurationService(db, zones, sites);
    const uplink = new CameraBrowserUplinkService(
      config,
      auth,
      cameraConfig,
      db,
      () => currentNowMs,
    );

    // 1. Seed camDyn with fresh frame at T0 and claim active reader secret1 + generation.
    const t0 = currentNowMs;
    const leaseDyn = await uplink.start('tok-mgr', siteA, camDyn, { clientSessionId: 'tab-dyn' });
    const frame1CapturedAt = new Date(t0).toISOString();
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camDyn,
      {
        contentType: 'image/jpeg',
        leaseId: leaseDyn.leaseId,
        sequence: '1',
        capturedAt: frame1CapturedAt,
        width: '640',
        height: '480',
      },
      JPEG,
    );
    const secret1 = randomBytes(32).toString('base64url');
    const wrongSecret = randomBytes(32).toString('base64url');
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camDyn,
        leaseDyn.leaseId,
        secret1,
        false,
        'host-a1',
      ),
      true,
    );
    await bootstrapBrowserWorkerGeneration(db, camDyn, [camDyn], 60_000, {
      siteId: siteA,
      leaseId: leaseDyn.leaseId,
      readerSecret: secret1,
      hostId: 'host-a1',
    });

    // Advance clock to exact 2.001s frame age (> 2000ms freshness gate) while lease & reader TTL (10s) remain valid.
    currentNowMs = t0 + 2_001;
    assert.equal(
      await uplink.findAssignableBrowserLease(siteA, camDyn, 'host-a1'),
      null,
      'findAssignableBrowserLease must still reject >2s frame age',
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camDyn,
        leaseDyn.leaseId,
        secret1,
        true,
        'host-a1',
      ),
      true,
      'matching active reader must renew at 2001ms frame age while lease/auth/reader TTL remain valid',
    );
    const [renewedRow] = (await db.query(
      'SELECT reader_expires_at, reader_after_sequence FROM camera_browser_uplink_frame WHERE camera_id = $1',
      [camDyn],
    )) as Array<{ reader_expires_at: Date; reader_after_sequence: string | number }>;
    assert.equal(renewedRow?.reader_expires_at.getTime(), currentNowMs + 10_000);
    assert.equal(Number(renewedRow?.reader_after_sequence), 0);

    // 2. Frame read and forward freshness gate MUST still reject >2s frames even right after renewal.
    assert.equal(
      await uplink.readClaimedBrowserFrame(siteA, camDyn, leaseDyn.leaseId, 0, secret1),
      null,
      'readClaimedBrowserFrame must still block >2s frames',
    );
    assert.equal(await uplink.readFreshFrame(siteA, camDyn), null);
    assert.deepEqual(await uplink.pollFreshFrame(siteA, camDyn), { status: 'UNAVAILABLE' });
    assert.equal(isFreshBrowserUplinkTimestamp(frame1CapturedAt, currentNowMs), false);

    // Fresh frame uploaded afterwards is immediately readable through the renewed reader.
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camDyn,
      {
        contentType: 'image/jpeg',
        leaseId: leaseDyn.leaseId,
        sequence: '2',
        capturedAt: new Date(currentNowMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    const freshFrame = await uplink.readClaimedBrowserFrame(
      siteA,
      camDyn,
      leaseDyn.leaseId,
      1,
      secret1,
    );
    assert.equal(freshFrame?.sequence, 2);

    // Move back into 2.001s frame age window for negative renewal guards.
    currentNowMs += 2_001;
    const [beforeNegatives] = (await db.query(
      'SELECT reader_secret_sha256, reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
      [camDyn],
    )) as Array<{ reader_secret_sha256: string; reader_expires_at: Date }>;

    // 3. Initial claim (unclaimed or expired reader) MUST reject stale 2.001s frame.
    const leaseFresh = await uplink.start('tok-mgr', siteA, camFreshOnly, {
      clientSessionId: 'tab-fresh',
    });
    const freshUploadMs = currentNowMs;
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camFreshOnly,
      {
        contentType: 'image/jpeg',
        leaseId: leaseFresh.leaseId,
        sequence: '1',
        capturedAt: new Date(freshUploadMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    const freshSecret = randomBytes(32).toString('base64url');
    currentNowMs = freshUploadMs + 2_001;
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camFreshOnly,
        leaseFresh.leaseId,
        freshSecret,
        false,
        'host-a1',
      ),
      false,
      'unclaimed camera must not grant initial reader on 2001ms stale frame',
    );
    // Grant while fresh, then expire reader_expires_at and verify same secret cannot re-claim on 2001ms stale frame.
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camFreshOnly,
      {
        contentType: 'image/jpeg',
        leaseId: leaseFresh.leaseId,
        sequence: '2',
        capturedAt: new Date(currentNowMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camFreshOnly,
        leaseFresh.leaseId,
        freshSecret,
        false,
        'host-a1',
      ),
      true,
    );
    currentNowMs += 2_001;
    await db.query(
      'UPDATE camera_browser_uplink_frame SET reader_expires_at = $2 WHERE camera_id = $1',
      [camFreshOnly, new Date(currentNowMs)],
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camFreshOnly,
        leaseFresh.leaseId,
        freshSecret,
        false,
        'host-a1',
      ),
      false,
      'expired reader grant must not renew on stale frame even with same secret',
    );

    // Keep camDyn lease fresh enough (sliding TTL) then return to 2.001s frame age for negative checks.
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camDyn,
      {
        contentType: 'image/jpeg',
        leaseId: leaseDyn.leaseId,
        sequence: '3',
        capturedAt: new Date(currentNowMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camDyn,
        leaseDyn.leaseId,
        secret1,
        false,
        'host-a1',
      ),
      true,
    );
    currentNowMs += 2_001;
    const [baselineRow] = (await db.query(
      'SELECT reader_secret_sha256, reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
      [camDyn],
    )) as Array<{ reader_secret_sha256: string; reader_expires_at: Date }>;
    assert.equal(baselineRow?.reader_secret_sha256, beforeNegatives?.reader_secret_sha256);

    // 4. Wrong secret, wrong scope/host/lease must NOT renew.
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camDyn,
        leaseDyn.leaseId,
        wrongSecret,
        false,
        'host-a1',
      ),
      false,
      'wrong reader secret must be rejected',
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteB,
        camDyn,
        leaseDyn.leaseId,
        secret1,
        false,
        'host-b1',
      ),
      false,
      'wrong site scope must be rejected',
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camDyn,
        leaseDyn.leaseId,
        secret1,
        false,
        'host-b1',
      ),
      false,
      'foreign site hostId must be rejected',
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camDyn,
        leaseDyn.leaseId,
        secret1,
        false,
        'unknown-host',
      ),
      false,
      'unknown hostId must be rejected',
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(siteA, camDyn, leaseDyn.leaseId, secret1),
      false,
      'omitted hostId for non-static camera must be rejected',
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(siteA, camDyn, randomUUID(), secret1, false, 'host-a1'),
      false,
      'mismatched leaseId must be rejected',
    );
    const [afterScopeNegatives] = (await db.query(
      'SELECT reader_secret_sha256, reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
      [camDyn],
    )) as Array<{ reader_secret_sha256: string; reader_expires_at: Date }>;
    assert.deepEqual(afterScopeNegatives, baselineRow);

    // 5. Static preview source and physical worker generation must block renewal.
    const leaseStatic = await uplink.start('tok-mgr', siteA, camStatic, {
      clientSessionId: 'tab-static',
    });
    await uplink.uploadFrame(
      'tok-mgr',
      siteA,
      camStatic,
      {
        contentType: 'image/jpeg',
        leaseId: leaseStatic.leaseId,
        sequence: '1',
        capturedAt: new Date(currentNowMs).toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    const staticSecret = randomBytes(32).toString('base64url');
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camStatic,
        leaseStatic.leaseId,
        staticSecret,
        false,
        'host-a1',
      ),
      true,
    );
    previewSources['pg-renew-static'] = 'http://127.0.0.1:8099';
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camStatic,
        leaseStatic.leaseId,
        staticSecret,
        false,
        'host-a1',
      ),
      false,
      'static preview source must block reader renewal',
    );

    // Verify physical worker generation blocks browser reader renewal even if an active reader row exists.
    await bootstrapCameraWorkerGeneration(db, camPhysical, [camPhysical], 60_000);
    const physLeaseId = randomUUID();
    const physSecret = randomBytes(32).toString('base64url');
    const physDigest = createHash('sha256').update(physSecret).digest('hex');
    await db.query(
      `INSERT INTO camera_browser_uplink_frame (
         camera_id, site_id, lease_id, owner_user_id, owner_auth_session_id,
         reader_secret_sha256, reader_expires_at, reader_after_sequence,
         client_session_id, state, sequence, width, height, byte_length,
         captured_at, lease_expires_at, updated_at, jpeg_bytes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,0,'tab-phys','ACTIVE',1,640,480,$8,$9,$7,$10,$11)`,
      [
        camPhysical,
        siteA,
        physLeaseId,
        mgrUser,
        mgrSess,
        physDigest,
        new Date(currentNowMs + 10_000),
        JPEG.byteLength,
        new Date(currentNowMs - 2_001),
        new Date(currentNowMs),
        JPEG,
      ],
    );
    assert.equal(
      await uplink.claimBrowserFrameReader(
        siteA,
        camPhysical,
        physLeaseId,
        physSecret,
        false,
        'host-a1',
      ),
      false,
      'physical worker generation must block browser reader renewal',
    );

    // 6. Revoked/expired auth session, revoked role/user, inactive camera, expired/stopped lease must block renewal.
    const renewDyn = () =>
      uplink.claimBrowserFrameReader(siteA, camDyn, leaseDyn.leaseId, secret1, false, 'host-a1');

    // Revoked session
    await db.query('UPDATE auth_session SET revoked_at = $2 WHERE id = $1', [
      mgrSess,
      new Date(currentNowMs),
    ]);
    assert.equal(await renewDyn(), false, 'revoked auth session must block renewal');
    await db.query('UPDATE auth_session SET revoked_at = NULL WHERE id = $1', [mgrSess]);

    // Expired session
    await db.query('UPDATE auth_session SET expires_at = $2 WHERE id = $1', [
      mgrSess,
      new Date(currentNowMs),
    ]);
    assert.equal(await renewDyn(), false, 'expired auth session must block renewal');
    await db.query('UPDATE auth_session SET expires_at = $2 WHERE id = $1', [
      mgrSess,
      new Date(currentNowMs + 86_400_000),
    ]);

    // Lost SITE_MANAGER role
    await db.query(
      "UPDATE user_role_assignment SET role = 'SAFETY_OFFICER' WHERE user_id = $1 AND site_id = $2",
      [mgrUser, siteA],
    );
    assert.equal(await renewDyn(), false, 'non-SITE_MANAGER role must block renewal');
    await db.query(
      "UPDATE user_role_assignment SET role = 'SITE_MANAGER' WHERE user_id = $1 AND site_id = $2",
      [mgrUser, siteA],
    );

    // Inactive user
    await db.query('UPDATE app_user SET is_active = false WHERE id = $1', [mgrUser]);
    assert.equal(await renewDyn(), false, 'inactive user must block renewal');
    await db.query('UPDATE app_user SET is_active = true WHERE id = $1', [mgrUser]);

    // Inactive camera
    await db.query("UPDATE camera SET status = 'INACTIVE' WHERE id = $1", [camDyn]);
    assert.equal(await renewDyn(), false, 'inactive camera must block renewal');
    await db.query("UPDATE camera SET status = 'ACTIVE' WHERE id = $1", [camDyn]);

    // Expired lease TTL (must remain 10s; never renew once lease_expires_at <= now)
    const [savedLease] = (await db.query(
      'SELECT lease_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
      [camDyn],
    )) as Array<{ lease_expires_at: Date }>;
    await db.query(
      'UPDATE camera_browser_uplink_frame SET lease_expires_at = $2 WHERE camera_id = $1',
      [camDyn, new Date(currentNowMs)],
    );
    assert.equal(await renewDyn(), false, 'expired browser lease must block renewal');
    await db.query(
      'UPDATE camera_browser_uplink_frame SET lease_expires_at = $2 WHERE camera_id = $1',
      [camDyn, savedLease!.lease_expires_at],
    );

    // Sanity check: once valid state is restored at 2001ms frame age, renewal succeeds again.
    assert.equal(await renewDyn(), true);

    // Stopped lease
    await uplink.stop('tok-mgr', siteA, camDyn, { leaseId: leaseDyn.leaseId });
    assert.equal(await renewDyn(), false, 'stopped lease must block renewal');
  } finally {
    await owned.dispose();
  }
});

test('PostgreSQL 5433 CameraBrowserWorkerRuntime preserves active generation across findAssignableBrowserLease (<2s) -> claimBrowserFrameReader (2001ms) race and stops immediately on session revocation', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();

    const siteA = randomUUID();
    const cam1 = randomUUID();
    const mgrUser = randomUUID();
    const mgrSess = randomUUID();

    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Race Site A')", [
      siteA,
    ]);
    await db.query(
      "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,'pg-race-cam','pg-race-cam','Race Cam')",
      [cam1, siteA],
    );

    let currentNowMs = Date.now();
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1::uuid,$1::text,'Race Mgr','hash')",
      [mgrUser],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), mgrUser, siteA],
    );
    await db.query(
      `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,revoked_at,expires_at)
       VALUES($1,$2,'WEB',repeat('b',64),$3,NULL,$4)`,
      [mgrSess, mgrUser, new Date(currentNowMs), new Date(currentNowMs + 86_400_000)],
    );

    const auth = {
      authenticate: async () => ({
        sessionId: mgrSess,
        clientType: 'WEB' as const,
        user: {
          id: mgrUser,
          username: 'race-mgr',
          displayName: 'Race Mgr',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteA }],
        },
      }),
    } as unknown as AuthService;

    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'development',
      BROWSER_CAMERA_UPLINK_ENABLED: true,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
      AI_CONFIGURATION_CAMERA_IDS: [] as string[],
      SMARTSITE_AI_PREVIEW_SOURCES: {},
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'host-a1', label: 'Host A1', siteIds: [siteA], origin: 'http://127.0.0.1:63121' },
      ]),
    } as unknown as BackendEnvironment);

    const sites = new SiteConfigurationService(db);
    const zones = new ZoneConfigurationService(db, sites);
    const cameraConfig = new CameraConfigurationService(db, zones, sites);
    const uplink = new CameraBrowserUplinkService(
      config,
      auth,
      cameraConfig,
      db,
      () => currentNowMs,
    );

    const remoteActions: Array<{ action: string; generationId: string }> = [];
    const runtime = new CameraBrowserWorkerRuntime(config, db, uplink, {
      isConfigurationReady: async () => true,
      clock: () => currentNowMs,
      createHost: (origin, token) =>
        new BrowserWorkerHost(origin, token, (async (url) => {
          const parts = new URL(String(url)).pathname.split('/');
          const generationId = parts[5]!;
          const action = parts[6]!;
          remoteActions.push({ action, generationId });
          if (action === 'stop') return Response.json({ state: 'STOPPED', generationId });
          return Response.json({ state: 'RUNNING', generationId });
        }) as typeof fetch),
      logger: { warn: () => undefined, error: () => undefined } as unknown as Logger,
    });

    try {
      const t0 = currentNowMs;
      const lease1 = await uplink.start('tok-mgr', siteA, cam1, { clientSessionId: 'tab-race' });
      await uplink.uploadFrame(
        'tok-mgr',
        siteA,
        cam1,
        {
          contentType: 'image/jpeg',
          leaseId: lease1.leaseId,
          sequence: '1',
          capturedAt: new Date(t0).toISOString(),
          width: '640',
          height: '480',
        },
        JPEG,
      );

      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 1);
      const [gen1] = (await db.query(
        'SELECT id, revoked_at FROM camera_worker_generation WHERE camera_id = $1 AND is_current = true',
        [cam1],
      )) as Array<{ id: string; revoked_at: Date | null }>;
      assert.ok(gen1?.id);
      assert.equal(gen1.revoked_at, null);

      // Simulate heartbeat-boundary race: renewal lookup observes 1900ms (<2s),
      // then RTT advances clock by 101ms so claimBrowserFrameReader runs at 2001ms (>2s).
      currentNowMs = t0 + 1_900;
      let afterFindHook: (() => Promise<void>) | null = async () => {
        currentNowMs = t0 + 2_001;
      };
      const originalFindRenewable = uplink.findRenewableBrowserLease.bind(uplink);
      uplink.findRenewableBrowserLease = async (...args) => {
        const result = await originalFindRenewable(...args);
        if (afterFindHook) {
          const hook = afterFindHook;
          afterFindHook = null;
          await hook();
        }
        return result;
      };

      await runtime.progressCamera(siteA, cam1);
      assert.equal(
        runtime.activeCount(),
        1,
        'active generation must survive 1900ms -> 2001ms race during reader renewal',
      );
      assert.equal(
        remoteActions.filter((entry) => entry.action === 'stop').length,
        0,
        'AI worker must not be stopped on transient >2s renewal race',
      );
      const [genAfterRace] = (await db.query(
        'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
        [gen1.id],
      )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
      assert.equal(genAfterRace?.is_current, true);
      assert.equal(genAfterRace?.revoked_at, null);

      // Control: if auth_session is revoked between findAssignableBrowserLease and claimBrowserFrameReader,
      // renewal MUST fail and runtime MUST stop + revoke gen1 immediately.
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
      afterFindHook = async () => {
        await db.query('UPDATE auth_session SET revoked_at = $2 WHERE id = $1', [
          mgrSess,
          new Date(currentNowMs),
        ]);
      };

      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 0, 'revoked session must tear down owner immediately');
      assert.equal(
        remoteActions.filter((entry) => entry.action === 'stop' && entry.generationId === gen1.id)
          .length,
        1,
      );
      const [genRevoked] = (await db.query(
        'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
        [gen1.id],
      )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
      assert.equal(genRevoked?.is_current, false);
      assert.ok(genRevoked?.revoked_at);
    } finally {
      await runtime.onModuleDestroy();
    }
  } finally {
    await owned.dispose();
  }
});

test('PostgreSQL 5433 CameraBrowserWorkerRuntime renews valid active owner across repeated >2s frame-age polls past grantDeadline while stopping immediately on revoke/expiry/lease-or-camera-change and blocking stale reads', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();

    const siteA = randomUUID();
    const cam1 = randomUUID();
    const cam2 = randomUUID();
    const mgrUser = randomUUID();
    const mgrSess = randomUUID();

    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Deadline Site A')", [
      siteA,
    ]);
    await db.query(
      `INSERT INTO camera(type,status,id,site_id,external_id,code,name)
       VALUES('ZONE','ACTIVE',$1,$3,'pg-deadline-cam1','pg-deadline-cam1','Deadline Cam 1'),
             ('ZONE','ACTIVE',$2,$3,'pg-deadline-cam2','pg-deadline-cam2','Deadline Cam 2')`,
      [cam1, cam2, siteA],
    );

    let currentNowMs = Date.now();
    t.mock.method(Date, 'now', () => currentNowMs);
    t.mock.method(performance, 'now', () => currentNowMs);

    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1::uuid,$1::text,'Deadline Mgr','hash')",
      [mgrUser],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), mgrUser, siteA],
    );
    await db.query(
      `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,revoked_at,expires_at)
       VALUES($1,$2,'WEB',repeat('c',64),$3,NULL,$4)`,
      [mgrSess, mgrUser, new Date(currentNowMs), new Date(currentNowMs + 86_400_000)],
    );

    const auth = {
      authenticate: async () => ({
        sessionId: mgrSess,
        clientType: 'WEB' as const,
        user: {
          id: mgrUser,
          username: 'deadline-mgr',
          displayName: 'Deadline Mgr',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteA }],
        },
      }),
    } as unknown as AuthService;

    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'development',
      BROWSER_CAMERA_UPLINK_ENABLED: true,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
      AI_CONFIGURATION_CAMERA_IDS: [] as string[],
      SMARTSITE_AI_PREVIEW_SOURCES: {},
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'host-a1', label: 'Host A1', siteIds: [siteA], origin: 'http://127.0.0.1:63131' },
      ]),
    } as unknown as BackendEnvironment);

    const sites = new SiteConfigurationService(db);
    const zones = new ZoneConfigurationService(db, sites);
    const cameraConfig = new CameraConfigurationService(db, zones, sites);
    const uplink = new CameraBrowserUplinkService(
      config,
      auth,
      cameraConfig,
      db,
      () => currentNowMs,
    );

    const remoteActions: Array<{
      action: string;
      cameraId: string;
      generationId: string;
      readerSecret?: string;
    }> = [];
    const runtime = new CameraBrowserWorkerRuntime(config, db, uplink, {
      isConfigurationReady: async () => true,
      clock: () => currentNowMs,
      createHost: (origin, token) =>
        new BrowserWorkerHost(origin, token, (async (url, init) => {
          const parts = new URL(String(url)).pathname.split('/');
          const cameraId = parts[4]!;
          const generationId = parts[5]!;
          const action = parts[6]!;
          let readerSecret: string | undefined;
          if (action === 'start') {
            const body = JSON.parse(String(init?.body)) as {
              reader: { readerSecret: string };
            };
            readerSecret = body.reader.readerSecret;
          }
          remoteActions.push({
            action,
            cameraId,
            generationId,
            ...(readerSecret ? { readerSecret } : {}),
          });
          if (action === 'stop') return Response.json({ state: 'STOPPED', generationId });
          return Response.json({ state: 'RUNNING', generationId });
        }) as typeof fetch),
      logger: { warn: () => undefined, error: () => undefined } as unknown as Logger,
    });

    try {
      // 1. Initial start requires a fresh (<2s) frame and issues gen1 with 10s reader TTL / grantDeadline.
      const t0 = currentNowMs;
      const lease1 = await uplink.start('tok-mgr', siteA, cam1, {
        clientSessionId: 'tab-deadline',
      });
      await uplink.uploadFrame(
        'tok-mgr',
        siteA,
        cam1,
        {
          contentType: 'image/jpeg',
          leaseId: lease1.leaseId,
          sequence: '1',
          capturedAt: new Date(t0).toISOString(),
          width: '640',
          height: '480',
        },
        JPEG,
      );

      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 1);
      const start1 = remoteActions.find((a) => a.action === 'start' && a.cameraId === cam1);
      assert.ok(start1?.readerSecret);
      const gen1Id = start1.generationId;

      // 2. Repeated polls where findAssignableBrowserLease returns null (>2s metadata age, mirroring 23:32 trace)
      // while the capture lease remains active and valid — continuing past the original 10s grantDeadline!
      for (const offsetMs of [3_000, 6_000, 9_000, 11_000]) {
        currentNowMs = t0 + offsetMs;
        const staleCapturedAt = new Date(currentNowMs - 2_583);
        await db.query(
          'UPDATE camera_browser_uplink_frame SET captured_at = $2, lease_expires_at = $3, updated_at = $4 WHERE camera_id = $1',
          [cam1, staleCapturedAt, new Date(currentNowMs + 8_500), new Date(currentNowMs)],
        );

        assert.equal(
          await uplink.findAssignableBrowserLease(siteA, cam1, 'host-a1'),
          null,
          `initial assignable lookup must remain null at +${offsetMs}ms with 2583ms metadata age`,
        );
        // Frame reads and forward gate MUST still reject >2s frames.
        assert.equal(
          await uplink.readClaimedBrowserFrame(siteA, cam1, lease1.leaseId, 0, start1.readerSecret),
          null,
        );
        assert.equal(await uplink.readFreshFrame(siteA, cam1), null);
        assert.deepEqual(await uplink.pollFreshFrame(siteA, cam1), { status: 'UNAVAILABLE' });
        assert.equal(
          isFreshBrowserUplinkTimestamp(staleCapturedAt.toISOString(), currentNowMs),
          false,
        );

        await runtime.progressCamera(siteA, cam1);
        assert.equal(
          runtime.activeCount(),
          1,
          `active generation must survive repeated >2s metadata poll at +${offsetMs}ms (including past 10s grantDeadline)`,
        );
        assert.equal(
          remoteActions.filter((a) => a.action === 'stop' && a.generationId === gen1Id).length,
          0,
          `AI worker must not be stopped at +${offsetMs}ms while lease/auth/reader remain valid`,
        );
        const [readerRow] = (await db.query(
          'SELECT reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
          [cam1],
        )) as Array<{ reader_expires_at: Date | null }>;
        assert.equal(
          readerRow?.reader_expires_at?.getTime(),
          currentNowMs + 10_000,
          `reader_expires_at must be renewed to exact +10s TTL at +${offsetMs}ms`,
        );
      }

      const [gen1Row] = (await db.query(
        'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
        [gen1Id],
      )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
      assert.equal(gen1Row?.is_current, true);
      assert.equal(gen1Row?.revoked_at, null);

      // 3a. Expired lease MUST stop & revoke immediately even within reader TTL.
      currentNowMs += 1_000;
      await db.query(
        'UPDATE camera_browser_uplink_frame SET lease_expires_at = $2 WHERE camera_id = $1',
        [cam1, new Date(currentNowMs)],
      );
      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 0, 'expired lease must tear down owner immediately');
      const [gen1AfterExpiry] = (await db.query(
        'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
        [gen1Id],
      )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
      assert.equal(gen1AfterExpiry?.is_current, false);
      assert.ok(gen1AfterExpiry?.revoked_at);

      // 3b. Initial dispatch without an active owner MUST NOT start on stale >2s frame even if lease is unexpired.
      await db.query(
        'UPDATE camera_browser_uplink_frame SET lease_expires_at = $2, captured_at = $3 WHERE camera_id = $1',
        [cam1, new Date(currentNowMs + 8_500), new Date(currentNowMs - 2_583)],
      );
      await runtime.progressCamera(siteA, cam1);
      assert.equal(
        runtime.activeCount(),
        0,
        'initial lookup must still refuse to start a new owner on >2s metadata',
      );

      // 3c. Revoked auth session MUST stop & revoke immediately during >2s frame-age window (no grace delay).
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
      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 1);
      const gen2Id = remoteActions
        .filter((a) => a.action === 'start' && a.cameraId === cam1)
        .at(-1)!.generationId;
      assert.notEqual(gen2Id, gen1Id);

      currentNowMs += 2_583;
      await db.query('UPDATE auth_session SET revoked_at = $2 WHERE id = $1', [
        mgrSess,
        new Date(currentNowMs),
      ]);
      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 0, 'revoked session must stop owner immediately');
      const [gen2AfterRevoke] = (await db.query(
        'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
        [gen2Id],
      )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
      assert.equal(gen2AfterRevoke?.is_current, false);
      assert.ok(gen2AfterRevoke?.revoked_at);

      // 3d. Camera status change (INACTIVE) and lease swap to stale replacement MUST stop old owner immediately
      // and never issue on a stale replacement lease or another camera's stale capture.
      await db.query('UPDATE auth_session SET revoked_at = NULL WHERE id = $1', [mgrSess]);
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
      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 1);
      const gen3Id = remoteActions
        .filter((a) => a.action === 'start' && a.cameraId === cam1)
        .at(-1)!.generationId;

      currentNowMs += 2_583;
      await db.query("UPDATE camera SET status = 'INACTIVE' WHERE id = $1", [cam1]);
      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 0, 'deactivated camera must stop owner immediately');
      const [gen3AfterDeactivate] = (await db.query(
        'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
        [gen3Id],
      )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
      assert.equal(gen3AfterDeactivate?.is_current, false);
      assert.ok(gen3AfterDeactivate?.revoked_at);

      // Lease switch on cam1 to a replacement lease whose frame is >2s stale: stops old gen4, does NOT issue gen5.
      await db.query("UPDATE camera SET status = 'ACTIVE' WHERE id = $1", [cam1]);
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
      await runtime.progressCamera(siteA, cam1);
      assert.equal(runtime.activeCount(), 1);
      const gen4Id = remoteActions
        .filter((a) => a.action === 'start' && a.cameraId === cam1)
        .at(-1)!.generationId;

      currentNowMs += 2_583;
      const staleReplacementLeaseId = randomUUID();
      await db.query(
        `UPDATE camera_browser_uplink_frame
         SET lease_id = $2, reader_secret_sha256 = NULL, reader_expires_at = NULL,
             reader_after_sequence = 0, captured_at = $3, lease_expires_at = $4
         WHERE camera_id = $1`,
        [
          cam1,
          staleReplacementLeaseId,
          new Date(currentNowMs - 2_583),
          new Date(currentNowMs + 8_500),
        ],
      );
      await runtime.progressCamera(siteA, cam1);
      assert.equal(
        runtime.activeCount(),
        0,
        'lease switch to stale replacement must retire old generation and refuse new issuance',
      );
      const [gen4AfterSwitch] = (await db.query(
        'SELECT is_current, revoked_at FROM camera_worker_generation WHERE id = $1',
        [gen4Id],
      )) as Array<{ is_current: boolean; revoked_at: Date | null }>;
      assert.equal(gen4AfterSwitch?.is_current, false);
      assert.ok(gen4AfterSwitch?.revoked_at);

      // Switching to another camera (cam2): stale >2s capture does NOT start; fresh <2s capture starts cleanly on cam2.
      const leaseCam2 = await uplink.start('tok-mgr', siteA, cam2, { clientSessionId: 'tab-cam2' });
      await uplink.uploadFrame(
        'tok-mgr',
        siteA,
        cam2,
        {
          contentType: 'image/jpeg',
          leaseId: leaseCam2.leaseId,
          sequence: '1',
          capturedAt: new Date(currentNowMs).toISOString(),
          width: '640',
          height: '480',
        },
        JPEG,
      );
      currentNowMs += 2_583;
      await runtime.progressCamera(siteA, cam2);
      assert.equal(runtime.activeCount(), 0, 'cam2 stale >2s capture must not start initial owner');

      await uplink.uploadFrame(
        'tok-mgr',
        siteA,
        cam2,
        {
          contentType: 'image/jpeg',
          leaseId: leaseCam2.leaseId,
          sequence: '2',
          capturedAt: new Date(currentNowMs).toISOString(),
          width: '640',
          height: '480',
        },
        JPEG,
      );
      await runtime.progressCamera(siteA, cam2);
      assert.equal(runtime.activeCount(), 1, 'cam2 fresh capture starts its own scoped owner');
    } finally {
      await runtime.onModuleDestroy();
    }
  } finally {
    await owned.dispose();
  }
});

test('PostgreSQL 5433 POST /browser-uplink/frames dispatches startup immediately without GET /status, skips active owner reconcile per frame, isolates failures, and ACKs on startup error or hung host', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();

    const siteA = randomUUID();
    const siteB = randomUUID();
    const cam1 = randomUUID();
    const cam2 = randomUUID();
    const cam3 = randomUUID();
    const mgrUser = randomUUID();
    const mgrSess = randomUUID();

    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Frame Startup Site A'),($2,$2::uuid::text,'Frame Startup Site B')",
      [siteA, siteB],
    );
    await db.query(
      `INSERT INTO camera(type,status,id,site_id,external_id,code,name)
       VALUES('ZONE','ACTIVE',$1,$4,'pg-frame-start-cam1','pg-frame-start-cam1','Frame Start Cam 1'),
             ('ZONE','ACTIVE',$2,$4,'pg-frame-start-cam2','pg-frame-start-cam2','Frame Start Cam 2'),
             ('ZONE','ACTIVE',$3,$4,'pg-frame-start-cam3','pg-frame-start-cam3','Frame Start Cam 3')`,
      [cam1, cam2, cam3, siteA],
    );

    let currentNowMs = Date.now();
    t.mock.method(Date, 'now', () => currentNowMs);
    t.mock.method(performance, 'now', () => currentNowMs);

    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1::uuid,$1::text,'Frame Startup Mgr','hash')",
      [mgrUser],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), mgrUser, siteA],
    );
    await db.query(
      `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,revoked_at,expires_at)
       VALUES($1,$2,'WEB',repeat('d',64),$3,NULL,$4)`,
      [mgrSess, mgrUser, new Date(currentNowMs), new Date(currentNowMs + 86_400_000)],
    );

    const auth = {
      authenticate: async () => ({
        sessionId: mgrSess,
        clientType: 'WEB' as const,
        user: {
          id: mgrUser,
          username: 'frame-startup-mgr',
          displayName: 'Frame Startup Mgr',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteA }],
        },
      }),
    } as unknown as AuthService;

    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'development',
      BROWSER_CAMERA_UPLINK_ENABLED: true,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
      AI_CONFIGURATION_CAMERA_IDS: [] as string[],
      SMARTSITE_AI_PREVIEW_SOURCES: {},
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'host-fs1', label: 'Host FS1', siteIds: [siteA], origin: 'http://127.0.0.1:63141' },
      ]),
    } as unknown as BackendEnvironment);

    const sites = new SiteConfigurationService(db);
    const zones = new ZoneConfigurationService(db, sites);
    const cameraConfig = new CameraConfigurationService(db, zones, sites);
    const uplink = new CameraBrowserUplinkService(
      config,
      auth,
      cameraConfig,
      db,
      () => currentNowMs,
    );

    const remoteActions: Array<{ action: string; cameraId: string; generationId: string }> = [];
    const failStartCameras = new Set<string>();
    let hangCam2Fail = false;
    let hangCam2Entered!: () => void;
    let hangCam2Release!: () => void;
    const cam2FailStartEntered = new Promise<void>((resolve) => {
      hangCam2Entered = resolve;
    });
    const cam2FailStartGate = new Promise<void>((resolve) => {
      hangCam2Release = resolve;
    });
    let hangCam3Entered!: () => void;
    let hangCam3Release!: () => void;
    const cam3StartEntered = new Promise<void>((resolve) => {
      hangCam3Entered = resolve;
    });
    const cam3StartGate = new Promise<void>((resolve) => {
      hangCam3Release = resolve;
    });

    let committedSequenceObservedOnStart: number | null = null;
    const runtime = new CameraBrowserWorkerRuntime(config, db, uplink, {
      isConfigurationReady: async () => true,
      clock: () => currentNowMs,
      startupProgressMaxWaitMs: 500,
      createHost: (origin, token) =>
        new BrowserWorkerHost(origin, token, (async (url) => {
          const parts = new URL(String(url)).pathname.split('/');
          const cameraId = parts[4]!;
          const generationId = parts[5]!;
          const action = parts[6]!;
          remoteActions.push({ action, cameraId, generationId });
          if (action === 'start' && cameraId === cam1) {
            const [committed] = (await db.query(
              'SELECT sequence FROM camera_browser_uplink_frame WHERE camera_id = $1',
              [cam1],
            )) as Array<{ sequence: string | number }>;
            committedSequenceObservedOnStart = Number(committed?.sequence ?? 0);
          }
          if (action === 'start' && cameraId === cam2 && hangCam2Fail) {
            hangCam2Entered();
            await cam2FailStartGate;
          }
          if (action === 'start' && failStartCameras.has(cameraId)) {
            return Response.json({ code: 'BROWSER_WORKER_START_FAILED' }, { status: 500 });
          }
          if (action === 'start' && cameraId === cam3) {
            hangCam3Entered();
            await cam3StartGate;
          }
          if (action === 'stop') return Response.json({ state: 'STOPPED', generationId });
          return Response.json({ state: 'RUNNING', generationId });
        }) as typeof fetch),
      logger: { warn: () => undefined, error: () => undefined } as unknown as Logger,
    });

    const controller = new CameraBrowserUplinkController(uplink, runtime);
    const makeFrameRequest = (
      leaseId: string,
      sequence: number,
      capturedAtMs = currentNowMs,
    ): Request =>
      ({
        query: {},
        body: JPEG,
        headers: {
          authorization: 'Bearer tok-mgr',
          'content-type': 'image/jpeg',
          'x-uplink-lease-id': leaseId,
          'x-uplink-sequence': String(sequence),
          'x-uplink-captured-at': new Date(capturedAtMs).toISOString(),
          'x-uplink-width': '640',
          'x-uplink-height': '480',
        },
      }) as unknown as Request;

    try {
      // 1. Frame #1 via POST /frames ALONE (no GET /status!) dispatches AI worker immediately.
      const lease1 = await uplink.start('tok-mgr', siteA, cam1, { clientSessionId: 'tab-fs1' });
      const receipt1 = await controller.uploadFrame(
        makeFrameRequest(lease1.leaseId, 1),
        siteA,
        cam1,
      );
      assert.equal(receipt1.sequence, 1);
      assert.equal(
        committedSequenceObservedOnStart,
        1,
        'Frame #1 must already be committed in PostgreSQL before host.start network call',
      );
      assert.equal(
        runtime.activeCount(),
        1,
        'POST /frames must dispatch AI startup immediately without waiting for GET /status',
      );
      assert.equal(
        remoteActions.filter((a) => a.action === 'start' && a.cameraId === cam1).length,
        1,
      );

      const [rowAfterFrame1] = (await db.query(
        'SELECT sequence, reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
        [cam1],
      )) as Array<{ sequence: string | number; reader_expires_at: Date | string | null }>;
      assert.equal(Number(rowAfterFrame1?.sequence), 1);
      assert.ok(
        rowAfterFrame1?.reader_expires_at,
        'initial reader grant must exist after Frame #1',
      );
      const initialReaderExpiryMs = new Date(rowAfterFrame1.reader_expires_at).getTime();

      // 2. Subsequent POST /frames #2 and #3 on active owner must NOT poll host status or renew reader.
      currentNowMs += 1_500;
      const receipt2 = await controller.uploadFrame(
        makeFrameRequest(lease1.leaseId, 2),
        siteA,
        cam1,
      );
      assert.equal(receipt2.sequence, 2);
      currentNowMs += 1_500;
      const receipt3 = await controller.uploadFrame(
        makeFrameRequest(lease1.leaseId, 3),
        siteA,
        cam1,
      );
      assert.equal(receipt3.sequence, 3);

      assert.equal(
        remoteActions.filter((a) => a.action === 'status' && a.cameraId === cam1).length,
        0,
        'active owner must not be polled on subsequent POST /frames',
      );
      assert.equal(
        remoteActions.filter((a) => a.action === 'start' && a.cameraId === cam1).length,
        1,
        'active owner must not double-start on subsequent POST /frames',
      );
      const [rowAfterFrame3] = (await db.query(
        'SELECT sequence, reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
        [cam1],
      )) as Array<{ sequence: string | number; reader_expires_at: Date | string | null }>;
      assert.equal(Number(rowAfterFrame3?.sequence), 3);
      assert.equal(
        new Date(rowAfterFrame3!.reader_expires_at!).getTime(),
        initialReaderExpiryMs,
        'subsequent POST /frames must not renew/reconcile active owner (GET /status owns renewal)',
      );

      // 3. Failed uploads (wrong site, wrong lease, stale >2s frame) on unstarted cam2 trigger 0 dispatch.
      const lease2 = await uplink.start('tok-mgr', siteA, cam2, { clientSessionId: 'tab-fs2' });
      await assert.rejects(
        controller.uploadFrame(makeFrameRequest(lease2.leaseId, 1), siteB, cam2),
      );
      await assert.rejects(controller.uploadFrame(makeFrameRequest(randomUUID(), 1), siteA, cam2));
      await assert.rejects(
        controller.uploadFrame(
          makeFrameRequest(lease2.leaseId, 1, currentNowMs - 2_500),
          siteA,
          cam2,
        ),
      );
      assert.equal(
        remoteActions.filter((a) => a.cameraId === cam2).length,
        0,
        'rejected POST /frames must never trigger startup dispatch',
      );

      // 4. Startup host failure on cam2 must STILL ACK Frame #1 (200 receipt) and honor failure cooldown.
      failStartCameras.add(cam2);
      const cam2Receipt1 = await controller.uploadFrame(
        makeFrameRequest(lease2.leaseId, 1),
        siteA,
        cam2,
      );
      assert.equal(
        cam2Receipt1.sequence,
        1,
        'Frame #1 ACK must succeed despite AI host start failure',
      );
      assert.equal(
        remoteActions.filter((a) => a.action === 'start' && a.cameraId === cam2).length,
        1,
      );
      assert.equal(runtime.activeCount(), 1, 'cam2 failed start must not remain active');

      currentNowMs += 1_500;
      const cam2Receipt2 = await controller.uploadFrame(
        makeFrameRequest(lease2.leaseId, 2),
        siteA,
        cam2,
      );
      assert.equal(cam2Receipt2.sequence, 2);
      assert.equal(
        remoteActions.filter((a) => a.action === 'start' && a.cameraId === cam2).length,
        1,
        'Frame #2 within failure cooldown must not re-dispatch cam2',
      );

      // 5. Hung host start on cam3: Frame #1 returns ACK within bounded wait budget, Frame #2 does not
      //    double-dispatch, and GET /status joins the same unfinished startup cleanly.
      const lease3 = await uplink.start('tok-mgr', siteA, cam3, { clientSessionId: 'tab-fs3' });
      const cam3Frame1Promise = controller.uploadFrame(
        makeFrameRequest(lease3.leaseId, 1),
        siteA,
        cam3,
      );
      await cam3StartEntered;
      const cam3Receipt1 = await cam3Frame1Promise;
      assert.equal(
        cam3Receipt1.sequence,
        1,
        'Frame #1 must return committed ACK promptly when host.start exceeds bounded wait budget',
      );
      assert.equal(
        remoteActions.filter((a) => a.action === 'start' && a.cameraId === cam3).length,
        1,
      );

      currentNowMs += 1_500;
      const cam3Receipt2 = await controller.uploadFrame(
        makeFrameRequest(lease3.leaseId, 2),
        siteA,
        cam3,
      );
      assert.equal(cam3Receipt2.sequence, 2);
      assert.equal(
        remoteActions.filter((a) => a.action === 'start' && a.cameraId === cam3).length,
        1,
        'Frame #2 while cam3 startup is in-flight must not double-dispatch',
      );

      let cam3StatusJoined = false;
      const statusJoin = controller
        .status({ headers: { authorization: 'Bearer tok-mgr' }, query: {} } as Request, siteA, cam3)
        .then((res) => {
          cam3StatusJoined = true;
          return res;
        });
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(
        cam3StatusJoined,
        false,
        'GET /status must wait on the unfinished startup task opened by POST /frames',
      );
      hangCam3Release();
      await statusJoin;
      assert.equal(cam3StatusJoined, true);
      assert.equal(
        remoteActions.filter((a) => a.action === 'start' && a.cameraId === cam3).length,
        1,
        'GET /status must join the in-flight startup from POST /frames without starting twice',
      );
      assert.equal(runtime.activeCount(), 2, 'cam1 + cam3 active after cam3 startup completes');

      // Subsequent GET /status on cam3 progresses/renews the active owner (not stuck/blocked after join).
      const [cam3RowAfterJoin] = (await db.query(
        'SELECT reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
        [cam3],
      )) as Array<{ reader_expires_at: Date | string | null }>;
      const cam3ExpiryBeforeRenew = new Date(cam3RowAfterJoin!.reader_expires_at!).getTime();
      currentNowMs += 1_500;
      await controller.status(
        { headers: { authorization: 'Bearer tok-mgr' }, query: {} } as Request,
        siteA,
        cam3,
      );
      assert.equal(
        remoteActions.filter((a) => a.action === 'status' && a.cameraId === cam3).length,
        1,
        'subsequent GET /status after join must poll active owner normally',
      );
      const [cam3RowAfterRenew] = (await db.query(
        'SELECT reader_expires_at FROM camera_browser_uplink_frame WHERE camera_id = $1',
        [cam3],
      )) as Array<{ reader_expires_at: Date | string | null }>;
      assert.ok(
        new Date(cam3RowAfterRenew!.reader_expires_at!).getTime() > cam3ExpiryBeforeRenew,
        'subsequent GET /status after join must renew cam3 reader lease in PostgreSQL',
      );

      // 6. Hung-then-failing startup opened by POST /frames on cam2: GET /status joins the unfinished
      //    failing task, settles cleanly without throwing or blocking, and releases lock for later recovery.
      currentNowMs += 31_000;
      const lease2b = await uplink.start('tok-mgr', siteA, cam2, { clientSessionId: 'tab-fs2b' });
      hangCam2Fail = true;
      const cam2HungFramePromise = controller.uploadFrame(
        makeFrameRequest(lease2b.leaseId, 1),
        siteA,
        cam2,
      );
      await cam2FailStartEntered;
      const cam2HungReceipt = await cam2HungFramePromise;
      assert.equal(cam2HungReceipt.sequence, 1);

      let cam2FailStatusSettled = false;
      const cam2StatusJoinFail = controller
        .status({ headers: { authorization: 'Bearer tok-mgr' }, query: {} } as Request, siteA, cam2)
        .then((res) => {
          cam2FailStatusSettled = true;
          return res;
        });
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(
        cam2FailStatusSettled,
        false,
        'GET /status must join cam2 unfinished failing startup task',
      );
      hangCam2Release();
      await cam2StatusJoinFail;
      assert.equal(cam2FailStatusSettled, true, 'GET /status must resolve cleanly on failed join');
      assert.equal(runtime.activeCount(), 2, 'failed joined startup must not leave cam2 active');
      assert.equal(runtime.fencedCount(), 0, 'clean HTTP 500 failure must not fence cam2');

      // After failure cooldown, GET /status can cleanly start cam2 once host recovers (not blocked).
      hangCam2Fail = false;
      failStartCameras.delete(cam2);
      currentNowMs += 31_000;
      const lease2c = await uplink.start('tok-mgr', siteA, cam2, { clientSessionId: 'tab-fs2c' });
      await uplink.uploadFrame(
        'tok-mgr',
        siteA,
        cam2,
        {
          contentType: 'image/jpeg',
          leaseId: lease2c.leaseId,
          sequence: '1',
          capturedAt: new Date(currentNowMs).toISOString(),
          width: '640',
          height: '480',
        },
        JPEG,
      );
      await controller.status(
        { headers: { authorization: 'Bearer tok-mgr' }, query: {} } as Request,
        siteA,
        cam2,
      );
      assert.equal(
        runtime.activeCount(),
        3,
        'cam2 must recover cleanly via GET /status after cooldown',
      );
    } finally {
      hangCam2Release();
      hangCam3Release();
      await runtime.onModuleDestroy();
    }
  } finally {
    await owned.dispose();
  }
});
