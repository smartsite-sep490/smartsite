import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  computeCanonicalPayloadHash,
  type CameraPolicyConfigurationBundle,
  type WorkerEventDeliveryContext,
} from '@smartsite/contracts';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { WorkerEventAdmission1795046400002 } from '../../src/database/migrations/1795046400002-WorkerEventAdmission.js';
import { TrackedSubjectStorage1795046400003 } from '../../src/database/migrations/1795046400003-TrackedSubjectStorage.js';
import { CameraPpePolicyStorage1795046400010 } from '../../src/database/migrations/1795046400010-CameraPpePolicyStorage.js';
import { UserRole } from '../../src/database/entities/user.entity.js';
import { readRecoveryCameraIds } from '../../src/integrations/ai/tracked-recovery-camera-scope.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import { BrowserWorkerHost } from '../../src/modules/cameras/browser-worker-host.js';
import { requireAssignedConfigurationAuthority } from '../../src/modules/cameras/camera-assigned-configuration-authority.js';
import { resolveCameraUpstreamSource } from '../../src/modules/cameras/camera-assigned-preview-source.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraBrowserWorkerRuntime } from '../../src/modules/cameras/camera-browser-worker-runtime.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { insertCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-write.js';
import { CameraSourceService } from '../../src/modules/cameras/camera-source.service.js';
import { bootstrapCameraWorkerGeneration } from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

const SERVICE_TOKEN = 'pg-shared-ai-site-scope-service-token-12345';

function makeValid640x480Jpeg(fillByte = 0x44): Buffer {
  const header = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00, 0xff,
    0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
  ]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([header, Buffer.alloc(64, fillByte), eoi]);
}

const JPEG = makeValid640x480Jpeg();

test('PostgreSQL 5433 readRecoveryCameraIds matches exact siteId or wildcard ["*"] while preserving physical/browser/unknown-host bounds', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();
    await db.transaction(async (tx) => {
      await new WorkerEventAdmission1795046400002().up(tx.queryRunner!);
      await new TrackedSubjectStorage1795046400003().up(tx.queryRunner!);
      await new CameraPpePolicyStorage1795046400010().up(tx.queryRunner!);
    });

    const legacy = randomUUID();
    const siteA = randomUUID();
    const siteNew = randomUUID();
    const camNewPhysical = randomUUID();
    const camNewBrowser = randomUUID();
    const camUnknownHost = randomUUID();
    const userNew = randomUUID();
    const sessionNew = randomUUID();
    const leaseId = randomUUID();
    const readerSecret = randomBytes(32).toString('base64url');
    const readerDigest = createHash('sha256').update(readerSecret).digest('hex');

    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Site A'),($2,$2::uuid::text,'Brand New Site')",
      [siteA, siteNew],
    );
    await db.query(
      `INSERT INTO camera(id,site_id,type,status,external_id,code,name)
       VALUES($1,$4,'ZONE','ACTIVE',$1::uuid::text,$1::uuid::text,'New Site Physical'),
             ($2,$4,'ZONE','ACTIVE',$2::uuid::text,$2::uuid::text,'New Site Browser'),
             ($3,$4,'ZONE','ACTIVE',$3::uuid::text,$3::uuid::text,'Unknown Host Cam')`,
      [camNewPhysical, camNewBrowser, camUnknownHost, siteNew],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1::uuid,$1::text,'New Site Mgr','hash',true,false)",
      [userNew],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), userNew, siteNew],
    );
    await db.query(
      "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),clock_timestamp(),clock_timestamp() + interval '1 day')",
      [sessionNew, userNew],
    );
    await db.query(
      `INSERT INTO camera_worker_generation(
         id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,
         physical_host_id,physical_source_kind,physical_source_revision,physical_probe_receipt_id,physical_activation_command_id,
         observation_route_mode,tracking_route_epoch)
       VALUES($1,$2,$3,$4,repeat('a',64),true,clock_timestamp() - interval '2 seconds',clock_timestamp() + interval '5 minutes',
              $5,'LIVE',1,$6,$7,'EPISODE_TRACKED',$8)`,
      [
        randomUUID(),
        camNewPhysical,
        siteNew,
        randomUUID(),
        'shared-edge',
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ],
    );
    await db.query(
      `INSERT INTO camera_worker_generation(
         id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,
         physical_host_id,physical_source_kind,physical_source_revision,physical_probe_receipt_id,physical_activation_command_id,
         observation_route_mode,tracking_route_epoch)
       VALUES($1,$2,$3,$4,repeat('b',64),true,clock_timestamp() - interval '2 seconds',clock_timestamp() + interval '5 minutes',
              'unconfigured-host','LIVE',1,$5,$6,'EPISODE_TRACKED',$7)`,
      [
        randomUUID(),
        camUnknownHost,
        siteNew,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ],
    );
    await db.query(
      `INSERT INTO camera_browser_uplink_frame(
         camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,
         state,sequence,width,height,byte_length,captured_at,lease_expires_at,
         reader_secret_sha256,reader_expires_at,reader_after_sequence,updated_at)
       VALUES($1,$2,$3,$4,$5,'tab-1','ACTIVE',1,640,480,64,clock_timestamp(),clock_timestamp() + interval '30 seconds',
         $6,clock_timestamp() + interval '30 seconds',0,clock_timestamp())`,
      [camNewBrowser, siteNew, leaseId, userNew, sessionNew, readerDigest],
    );
    await db.query(
      `INSERT INTO camera_worker_generation(
         id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,
         observation_route_mode,tracking_route_epoch,browser_reader_sha256,browser_host_id)
       VALUES($1,$2,$3,$4,repeat('c',64),true,clock_timestamp() - interval '2 seconds',clock_timestamp() + interval '5 minutes',
              'EPISODE_TRACKED',$5,$6,'shared-edge')`,
      [randomUUID(), camNewBrowser, siteNew, leaseId, randomUUID(), readerDigest],
    );

    // Exact SITE_A host excludes SITE_NEW cameras.
    assert.deepEqual(
      await readRecoveryCameraIds(
        db,
        [legacy],
        JSON.stringify([
          {
            id: 'shared-edge',
            label: 'Exact A',
            siteIds: [siteA],
            origin: 'http://127.0.0.1:62035',
          },
        ]),
      ),
      [legacy],
    );

    // Wildcard ['*'] includes BOTH SITE_NEW physical & browser cameras while STILL excluding unknown host.
    const recovered = await readRecoveryCameraIds(
      db,
      [legacy],
      JSON.stringify([
        { id: 'shared-edge', label: 'Shared', siteIds: ['*'], origin: 'http://127.0.0.1:62035' },
      ]),
    );
    assert.deepEqual(new Set(recovered), new Set([legacy, camNewPhysical, camNewBrowser]));
    assert.equal(recovered.includes(camUnknownHost), false);

    // Mixed invalid wildcard rejects.
    await assert.rejects(
      readRecoveryCameraIds(
        db,
        [legacy],
        JSON.stringify([
          {
            id: 'shared-edge',
            label: 'Bad',
            siteIds: ['*', siteNew],
            origin: 'http://127.0.0.1:62035',
          },
        ]),
      ),
    );
  } finally {
    await owned.dispose();
  }
});

test('PostgreSQL 5433 wildcard host serves brand-new Site & camera end-to-end without env edit while strictly enforcing user/worker Site isolation', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();
    await db.transaction(async (tx) => {
      await new CameraPpePolicyStorage1795046400010().up(tx.queryRunner!);
    });

    const siteA = randomUUID();
    const siteNew = randomUUID();
    const camNewBrowser = randomUUID();
    const camNewPhysical = randomUUID();
    const userSiteA = randomUUID();
    const userSiteNew = randomUUID();
    const sessSiteA = randomUUID();
    const sessSiteNew = randomUUID();

    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Existing Site A'),($2,$2::uuid::text,'New Site')",
      [siteA, siteNew],
    );
    await db.query(
      `INSERT INTO camera(type,status,id,site_id,external_id,code,name,configuration_version)
       VALUES('ZONE','ACTIVE',$1,$3,'cam-new-browser','cam-new-browser','New Browser Cam',1),
             ('ZONE','ACTIVE',$2,$3,'cam-new-physical','cam-new-physical','New Physical Cam',1)`,
      [camNewBrowser, camNewPhysical, siteNew],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1::uuid,$1::text,'Mgr A','hash'),($2::uuid,$2::text,'Mgr New','hash')",
      [userSiteA, userSiteNew],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER'),($4,$5,$6,'SITE_MANAGER')",
      [randomUUID(), userSiteA, siteA, randomUUID(), userSiteNew, siteNew],
    );
    await db.query(
      `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,revoked_at,expires_at)
       VALUES($1,$2,'WEB',repeat('0',64),now(),NULL,now() + interval '1 day'),
             ($3,$4,'WEB',repeat('1',64),now(),NULL,now() + interval '1 day')`,
      [sessSiteA, userSiteA, sessSiteNew, userSiteNew],
    );

    const auth = {
      authenticate: async (token: string) => {
        if (token === 'tok-site-a') {
          return {
            sessionId: sessSiteA,
            clientType: 'WEB' as const,
            user: {
              id: userSiteA,
              username: 'mgr-a',
              displayName: 'Mgr A',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteA }],
            },
          };
        }
        if (token === 'tok-site-new') {
          return {
            sessionId: sessSiteNew,
            clientType: 'WEB' as const,
            user: {
              id: userSiteNew,
              username: 'mgr-new',
              displayName: 'Mgr New',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteNew }],
            },
          };
        }
        throw new PublicHttpException(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });
      },
    } as unknown as AuthService;

    const envState = {
      NODE_ENV: 'development',
      BROWSER_CAMERA_UPLINK_ENABLED: true,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
      AI_CONFIGURATION_CAMERA_IDS: [] as string[],
      SMARTSITE_AI_PREVIEW_SOURCES: {},
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        {
          id: 'shared-edge',
          label: 'Shared Edge',
          siteIds: ['*'],
          origin: 'http://127.0.0.1:63199',
        },
      ]),
    };
    const config = new ConfigService<BackendEnvironment, true>(
      envState as unknown as BackendEnvironment,
    );

    const sites = new SiteConfigurationService(db);
    const cameraConfig = new CameraConfigurationService(
      db,
      new ZoneConfigurationService(db, sites),
      sites,
    );
    const uplink = new CameraBrowserUplinkService(config, auth, cameraConfig, db, () => Date.now());

    // 1. User isolation under wildcard: Site A manager CANNOT access New Site camera uplink or source list.
    await assert.rejects(
      uplink.start('tok-site-a', siteNew, camNewBrowser, {
        clientSessionId: 'tab-foreign',
      }),
      (e) => e instanceof PublicHttpException && e.getStatus() === 403,
    );

    const sourceService = new CameraSourceService(
      config,
      auth,
      cameraConfig,
      (async () =>
        Response.json({
          schemaVersion: '1.0.0',
          hostId: 'shared-edge',
          label: 'Shared Edge',
          sourceKinds: ['WEBCAM'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
        })) as typeof fetch,
      db,
    );
    await assert.rejects(
      sourceService.list('tok-site-a', siteNew, camNewPhysical),
      (e) => e instanceof PublicHttpException && e.getStatus() === 403,
    );
    const listNew = await sourceService.list('tok-site-new', siteNew, camNewPhysical);
    assert.equal(listNew.hosts.length, 1);
    assert.equal(listNew.hosts[0]?.id, 'shared-edge');
    assert.equal(listNew.hosts[0]?.available, true);

    // 2. Site New manager uploads fresh browser frame; wildcard runtime dispatches and keeps alive across ticks.
    const started = await uplink.start('tok-site-new', siteNew, camNewBrowser, {
      clientSessionId: 'tab-new',
    });
    await uplink.uploadFrame(
      'tok-site-new',
      siteNew,
      camNewBrowser,
      {
        contentType: 'image/jpeg',
        leaseId: started.leaseId,
        sequence: '1',
        width: '640',
        height: '480',
        capturedAt: new Date().toISOString(),
      },
      JPEG,
    );

    // A new Site becomes eligible after setup issues its current policy, using
    // the real canonical readiness reader rather than bypassing it in this test.
    await db.query(
      `INSERT INTO camera_view_revision(camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
       VALUES($1,1,$2,$3,'LIVE',640,480,'UNCONFIRMED',true,clock_timestamp())`,
      [camNewBrowser, siteNew, started.leaseId],
    );
    const browserBundleContent: Omit<CameraPolicyConfigurationBundle, 'bundleSha256'> = {
      schemaVersion: '2.0.0',
      cameraId: camNewBrowser,
      cameraExternalId: 'cam-new-browser',
      configurationVersion: 1,
      viewRevision: 1,
      issuedAt: new Date().toISOString(),
      cameraPpePolicy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      regions: [],
    };
    await db.transaction(async (tx) => {
      await insertCameraPolicyBundle(tx, siteNew, {
        ...browserBundleContent,
        bundleSha256: computeCanonicalPayloadHash(browserBundleContent),
      });
    });

    const remoteCredentials = new Map<
      string,
      {
        readerSecret: string;
        generationId: string;
        streamSessionId: string;
        secret: string;
      }
    >();
    const stops: string[] = [];
    const logger = { warn() {}, error() {} } as unknown as Logger;
    const runtime = new CameraBrowserWorkerRuntime(config, db, uplink, {
      clock: () => Date.now(),
      createHost: (origin, token) =>
        new BrowserWorkerHost(origin, token, (async (url, init) => {
          const parsed = new URL(String(url));
          const parts = parsed.pathname.split('/');
          const cameraId = parts[4]!;
          const generationId = parts[5]!;
          const action = parts[6]!;
          if (action === 'start') {
            const body = JSON.parse(String(init?.body)) as {
              reader: { leaseId: string; readerSecret: string };
              generation: { workerGenerationId: string; streamSessionId: string; secret: string };
            };
            remoteCredentials.set(cameraId, {
              readerSecret: body.reader.readerSecret,
              generationId: body.generation.workerGenerationId,
              streamSessionId: body.generation.streamSessionId,
              secret: body.generation.secret,
            });
            return Response.json({ state: 'RUNNING', generationId });
          }
          if (action === 'stop') {
            stops.push(generationId);
            return Response.json({ state: 'STOPPED', generationId });
          }
          return Response.json({ state: 'RUNNING', generationId });
        }) as typeof fetch),
      logger,
    });

    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    const creds = remoteCredentials.get(camNewBrowser);
    assert.ok(creds);

    // Dynamic reader works for brand-new Site camera outside AI_CONFIGURATION_CAMERA_IDS.
    const claimed = await uplink.readClaimedBrowserFrame(
      siteNew,
      camNewBrowser,
      creds.streamSessionId,
      0,
      creds.readerSecret,
    );
    assert.equal(claimed?.cameraExternalId, 'cam-new-browser');
    assert.deepEqual(claimed?.jpegBytes, JPEG);

    // Assigned preview routing + configuration authority + event admission succeed on siteNew.
    const upstream = await resolveCameraUpstreamSource(
      config,
      db,
      siteNew,
      camNewBrowser,
      'cam-new-browser',
    );
    assert.equal(upstream.kind, 'ASSIGNED');

    // Worker credential Site isolation: presenting valid camNewBrowser generation against siteA MUST fail 401.
    await db.transaction(async (tx) => {
      await requireAssignedConfigurationAuthority(
        tx,
        {
          siteId: siteNew,
          cameraId: camNewBrowser,
          generationId: creds.generationId,
          streamSessionId: creds.streamSessionId,
          secret: creds.secret,
        },
        [{ id: 'shared-edge', siteIds: ['*'] }],
      );
      await assert.rejects(
        requireAssignedConfigurationAuthority(
          tx,
          {
            siteId: siteA,
            cameraId: camNewBrowser,
            generationId: creds.generationId,
            streamSessionId: creds.streamSessionId,
            secret: creds.secret,
          },
          [{ id: 'shared-edge', siteIds: ['*'] }],
        ),
        (e) => e instanceof PublicHttpException && e.getStatus() === 401,
      );
    });

    // Next tick keeps running under wildcard without stopping.
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 1);
    assert.equal(stops.length, 0);

    // 3. Narrowing config from ['*'] to [siteA] stops siteNew worker cleanly and revokes reader access.
    envState.SMARTSITE_AI_SOURCE_HOSTS = JSON.stringify([
      {
        id: 'shared-edge',
        label: 'Exact A Only',
        siteIds: [siteA],
        origin: 'http://127.0.0.1:63199',
      },
    ]);
    await runtime.tick();
    await runtime.waitForIdle();
    assert.equal(runtime.activeCount(), 0);
    assert.equal(stops.length, 1);
    assert.equal(
      await uplink.readClaimedBrowserFrame(
        siteNew,
        camNewBrowser,
        creds.streamSessionId,
        0,
        creds.readerSecret,
      ),
      null,
    );

    // 4. Physical generation on new Site with wildcard host works for admission & preview, and rejects cross-site.
    const viewRevId = camNewPhysical;
    await db.query(
      `INSERT INTO camera_view_revision(camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
       VALUES($1,1,$2,$3,'LIVE',640,480,'UNCONFIRMED',true,clock_timestamp())`,
      [viewRevId, siteNew, randomUUID()],
    );
    const bundleContent: Omit<CameraPolicyConfigurationBundle, 'bundleSha256'> = {
      schemaVersion: '2.0.0',
      cameraId: camNewPhysical,
      cameraExternalId: 'cam-new-physical',
      configurationVersion: 1,
      viewRevision: 1,
      issuedAt: new Date().toISOString(),
      cameraPpePolicy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      regions: [],
    };
    const bundle: CameraPolicyConfigurationBundle = {
      ...bundleContent,
      bundleSha256: computeCanonicalPayloadHash(bundleContent),
    };
    await db.transaction(async (tx) => {
      await insertCameraPolicyBundle(tx, siteNew, bundle);
    });
    const physGen = await bootstrapCameraWorkerGeneration(
      db,
      camNewPhysical,
      [camNewPhysical],
      60_000,
      undefined,
      {
        hostId: 'shared-edge',
        sourceKind: 'LIVE',
        sourceRevision: 1,
        probeReceiptId: randomUUID(),
        activationCommandId: randomUUID(),
      },
    );
    const receiptCmd = randomUUID();
    const wildHosts = [{ id: 'shared-edge', siteIds: ['*'] }];
    const physCredential = {
      siteId: siteNew,
      cameraId: camNewPhysical,
      generationId: physGen.workerGenerationId,
      streamSessionId: physGen.streamSessionId,
      secret: physGen.secret,
    };
    const readPhysBundle = await cameraConfig.readAssignedPolicyConfigurationBundle(
      physCredential,
      wildHosts,
    );
    assert.equal(readPhysBundle.bundleSha256, bundle.bundleSha256);
    const ackResult = await cameraConfig.acknowledgeConfigurationForCamera(
      camNewPhysical,
      physGen.secret,
      {
        commandId: receiptCmd,
        workerGenerationId: physGen.workerGenerationId,
        streamSessionId: physGen.streamSessionId,
        configurationVersion: 1,
        bundleSha256: bundle.bundleSha256,
        viewRevision: 1,
        outcome: 'LOADED',
      },
      { credential: physCredential, hosts: wildHosts },
    );
    assert.equal(ackResult.replayed, false);
    envState.SMARTSITE_AI_SOURCE_HOSTS = JSON.stringify([
      { id: 'shared-edge', label: 'Shared Edge', siteIds: ['*'], origin: 'http://127.0.0.1:63199' },
    ]);
    const admission = new CameraEventAdmissionService(config);
    const context: WorkerEventDeliveryContext = {
      schemaVersion: '1.0.0',
      cameraId: camNewPhysical,
      workerGenerationId: physGen.workerGenerationId,
      streamSessionId: physGen.streamSessionId,
      configurationVersion: 1,
      bundleSha256: bundle.bundleSha256,
      viewRevision: 1,
      receiptCommandId: receiptCmd,
      sourceKind: 'LIVE',
    };
    await db.transaction(async (tx) => {
      const admitted = await admission.admit(
        tx,
        context,
        physGen.secret,
        'cam-new-physical',
        [],
        new Date(),
        1000,
      );
      assert.equal(admitted.classification, 'LIVE');
    });
    const physUpstream = await resolveCameraUpstreamSource(
      config,
      db,
      siteNew,
      camNewPhysical,
      'cam-new-physical',
    );
    assert.equal(physUpstream.kind, 'ASSIGNED');

    // Cross-site admission attempt MUST fail 401 even under wildcard ['*'].
    await db.transaction(async (tx) => {
      await assert.rejects(
        requireAssignedConfigurationAuthority(
          tx,
          {
            siteId: siteA,
            cameraId: camNewPhysical,
            generationId: physGen.workerGenerationId,
            streamSessionId: physGen.streamSessionId,
            secret: physGen.secret,
          },
          [{ id: 'shared-edge', siteIds: ['*'] }],
        ),
        (e) => e instanceof PublicHttpException && e.getStatus() === 401,
      );
    });

    await runtime.onModuleDestroy();
  } finally {
    await owned.dispose();
  }
});
