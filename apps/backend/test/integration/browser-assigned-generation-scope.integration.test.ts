import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import {
  computeCanonicalPayloadHash,
  type CameraPolicyConfigurationBundle,
  type WorkerEventDeliveryContext,
} from '@smartsite/contracts';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { CameraPpePolicyStorage1795046400010 } from '../../src/database/migrations/1795046400010-CameraPpePolicyStorage.js';
import { CameraBrowserReaderAssignment1795824000001 } from '../../src/database/migrations/1795824000001-CameraBrowserReaderAssignment.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { requireAssignedConfigurationAuthority } from '../../src/modules/cameras/camera-assigned-configuration-authority.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import {
  bootstrapBrowserWorkerGeneration,
  bootstrapCameraWorkerGeneration,
  revokeCameraWorkerGeneration,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { insertCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-write.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

async function expectHttpStatus(promise: Promise<unknown>, status: number, label: string) {
  await assert.rejects(
    promise,
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === status,
    `expected HTTP ${status} for ${label}`,
  );
}

async function seedBrowserCameraScenario(
  db: DataSource,
  options: { hostId?: string; leaseMs?: number; authSessionMs?: number } = {},
) {
  const siteId = randomUUID();
  const foreignSiteId = randomUUID();
  const cameraId = randomUUID();
  const externalId = `cam-browser-scope-${cameraId.slice(0, 8)}`;
  const userId = randomUUID();
  const authSessionId = randomUUID();
  const leaseId = randomUUID();
  const readerSecret = randomBytes(32).toString('base64url');
  const readerDigest = createHash('sha256').update(readerSecret).digest('hex');

  await db.query(
    "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Browser Scope Site A'),($2,$2::uuid::text,'Foreign Site B')",
    [siteId, foreignSiteId],
  );
  await db.query(
    "INSERT INTO camera(type,status,id,site_id,external_id,code,name,configuration_version) VALUES('ZONE','ACTIVE',$1,$2,$3,$3,'Browser Assigned Cam',1)",
    [cameraId, siteId, externalId],
  );
  await db.query(
    "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1::uuid,$1::text,'Site Manager','fixture',true,false)",
    [userId],
  );
  await db.query(
    "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
    [randomUUID(), userId, siteId],
  );
  await db.query(
    "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),clock_timestamp(),clock_timestamp() + $3 * interval '1 millisecond')",
    [authSessionId, userId, options.authSessionMs ?? 86_400_000],
  );
  await db.query(
    `INSERT INTO camera_view_revision(camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
     VALUES($1,1,$2,$3,'LIVE',640,480,'UNCONFIRMED',true,clock_timestamp())`,
    [cameraId, siteId, leaseId],
  );
  const content: Omit<CameraPolicyConfigurationBundle, 'bundleSha256'> = {
    schemaVersion: '2.0.0',
    cameraId,
    cameraExternalId: externalId,
    configurationVersion: 1,
    viewRevision: 1,
    issuedAt: new Date().toISOString(),
    cameraPpePolicy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
    regions: [],
  };
  const bundle: CameraPolicyConfigurationBundle = {
    ...content,
    bundleSha256: computeCanonicalPayloadHash(content),
  };
  await db.transaction(async (tx) => {
    await insertCameraPolicyBundle(tx, siteId, bundle);
  });
  await db.query(
    `INSERT INTO camera_browser_uplink_frame
       (camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,
        state,sequence,width,height,byte_length,captured_at,lease_expires_at,
        reader_secret_sha256,reader_expires_at,reader_after_sequence,updated_at)
     VALUES($1,$2,$3,$4,$5,'tab-1','ACTIVE',1,640,480,1024,
            clock_timestamp(),clock_timestamp() + interval '15 seconds',$6,
            clock_timestamp() + interval '30 seconds',0,clock_timestamp())`,
    [cameraId, siteId, leaseId, userId, authSessionId, readerDigest],
  );
  const generation = await bootstrapBrowserWorkerGeneration(
    db,
    cameraId,
    [cameraId],
    options.leaseMs ?? 60_000,
    {
      siteId,
      leaseId,
      readerSecret,
      ...(options.hostId !== undefined ? { hostId: options.hostId } : {}),
    },
  );
  return {
    siteId,
    foreignSiteId,
    cameraId,
    externalId,
    userId,
    authSessionId,
    leaseId,
    readerSecret,
    readerDigest,
    bundle,
    generation,
  };
}

test('browser execution generation is bounded by actual owner session and eight-hour hard cap', async () => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    await owned.dataSource.transaction((tx) =>
      new CameraPpePolicyStorage1795046400010().up(tx.queryRunner!),
    );
    for (const [authSessionMs, leaseMs, expectedBudget] of [
      [86_400_000, 86_400_000, 28_800_000],
      [300_000, 28_800_000, 300_000],
      [86_400_000, 120_000, 120_000],
    ] as const) {
      const scenario = await seedBrowserCameraScenario(owned.dataSource, {
        authSessionMs,
        leaseMs,
      });
      const [row] = await owned.dataSource.query(
        'SELECT g.issued_at,g.expires_at,s.expires_at AS owner_expires_at FROM camera_worker_generation g JOIN auth_session s ON s.id=$2 WHERE g.id=$1',
        [scenario.generation.workerGenerationId, scenario.authSessionId],
      );
      const duration = row.expires_at.getTime() - row.issued_at.getTime();
      assert.ok(duration <= expectedBudget, `generation exceeds ${expectedBudget}ms budget`);
      assert.ok(duration >= expectedBudget - 10_000);
      assert.ok(row.expires_at.getTime() <= row.owner_expires_at.getTime());
      if (authSessionMs === 300_000)
        assert.equal(row.expires_at.getTime(), row.owner_expires_at.getTime());
    }
    await expectHttpStatus(
      seedBrowserCameraScenario(owned.dataSource, { authSessionMs: -1, leaseMs: 28_800_000 }),
      409,
      'expired authentication session cannot issue a long generation',
    );
  } finally {
    await owned.dispose();
  }
});

test('CameraBrowserReaderAssignment1795824000001 adds immutable optional browser_host_id with safe down/up before use', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  try {
    await owned.initialize();
    await db.transaction(async (manager) => {
      await new CameraBrowserReaderAssignment1795824000001().down(manager.queryRunner!);
    });
    const [droppedColumn] = await db.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'camera_worker_generation'
         AND column_name = 'browser_host_id'`,
    );
    assert.equal(droppedColumn, undefined);

    await db.transaction(async (manager) => {
      await new CameraBrowserReaderAssignment1795824000001().up(manager.queryRunner!);
    });
    const [restoredColumn] = await db.query(
      `SELECT column_name, character_maximum_length FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'camera_worker_generation'
         AND column_name = 'browser_host_id'`,
    );
    assert.equal(restoredColumn?.column_name, 'browser_host_id');
    assert.equal(restoredColumn?.character_maximum_length, 128);
  } finally {
    await owned.dispose();
  }
});

test('PostgreSQL 5433 assigned browser worker generation: Site host binding, reader expiry, cross-site isolation, and immutable history', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  try {
    await owned.initialize();
    await db.transaction((tx) => new CameraPpePolicyStorage1795046400010().up(tx.queryRunner!));

    const hostId = 'browser-edge-a';
    const scenario = await seedBrowserCameraScenario(db, { hostId });
    const hosts = [
      {
        id: hostId,
        label: 'Assigned Browser Edge A',
        origin: 'http://127.0.0.1:62041',
        siteIds: [scenario.siteId],
      },
    ];
    const sites = new SiteConfigurationService(db);
    const cameras = new CameraConfigurationService(
      db,
      new ZoneConfigurationService(db, sites),
      sites,
    );
    const serviceFor = (entries = hosts) =>
      new CameraEventAdmissionService(
        new ConfigService<BackendEnvironment, true>({
          SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify(entries),
        }),
      );
    const credential = {
      siteId: scenario.siteId,
      cameraId: scenario.cameraId,
      generationId: scenario.generation.workerGenerationId,
      streamSessionId: scenario.generation.streamSessionId,
      secret: scenario.generation.secret,
    };
    const ackPayload = (commandId = randomUUID()) => ({
      commandId,
      workerGenerationId: scenario.generation.workerGenerationId,
      streamSessionId: scenario.generation.streamSessionId,
      configurationVersion: 1,
      bundleSha256: scenario.bundle.bundleSha256,
      viewRevision: 1,
      outcome: 'LOADED',
    });

    await t.test(
      'persists browser_host_id immutably and leaves physical columns null',
      async () => {
        const [row] = await db.query(
          `SELECT browser_reader_sha256, browser_host_id, physical_host_id, physical_source_kind
         FROM camera_worker_generation WHERE id = $1`,
          [scenario.generation.workerGenerationId],
        );
        assert.equal(row.browser_reader_sha256, scenario.readerDigest);
        assert.equal(row.browser_host_id, hostId);
        assert.equal(row.physical_host_id, null);
        assert.equal(row.physical_source_kind, null);

        for (const mutation of ["browser_host_id = 'other-host'", 'browser_host_id = NULL']) {
          await assert.rejects(
            db.query(`UPDATE camera_worker_generation SET ${mutation} WHERE id = $1`, [
              scenario.generation.workerGenerationId,
            ]),
            /Browser reader binding is immutable/,
          );
        }

        // Check constraint rejects browser_host_id without browser_reader_sha256 and invalid characters.
        await assert.rejects(
          db.query(
            `INSERT INTO camera_worker_generation
             (id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,revoked_at,browser_host_id)
           VALUES($1,$2,$3,$4,repeat('a',64),false,now(),now()+interval '1 minute',now(),'orphan-host')`,
            [randomUUID(), scenario.cameraId, scenario.siteId, randomUUID()],
          ),
          /chk_generation_browser_host_binding/,
        );
        await assert.rejects(
          db.query(
            `INSERT INTO camera_worker_generation
             (id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,revoked_at,browser_reader_sha256,browser_host_id)
           VALUES($1,$2,$3,$4,repeat('a',64),false,now(),now()+interval '1 minute',now(),repeat('b',64),'bad host!')`,
            [randomUUID(), scenario.cameraId, scenario.siteId, randomUUID()],
          ),
          /chk_generation_browser_host_binding/,
        );
        await assert.rejects(
          db.transaction((tx) =>
            new CameraBrowserReaderAssignment1795824000001().down(tx.queryRunner!),
          ),
          /Browser capture generation history must be preserved/,
        );
      },
    );

    const initialAck = ackPayload();
    const deliveryContext: WorkerEventDeliveryContext = {
      schemaVersion: '1.0.0',
      cameraId: scenario.cameraId,
      workerGenerationId: scenario.generation.workerGenerationId,
      streamSessionId: scenario.generation.streamSessionId,
      configurationVersion: 1,
      bundleSha256: scenario.bundle.bundleSha256,
      viewRevision: 1,
      receiptCommandId: initialAck.commandId,
      sourceKind: 'LIVE',
    };

    await t.test(
      'new non-static browser camera reads policy bundle, ACKs idempotently, and admits LIVE',
      async () => {
        const readBundle = await cameras.readAssignedPolicyConfigurationBundle(credential, hosts);
        assert.equal(readBundle.bundleSha256, scenario.bundle.bundleSha256);

        const firstAck = await cameras.acknowledgeConfigurationForCamera(
          scenario.cameraId,
          scenario.generation.secret,
          initialAck,
          { credential, hosts },
        );
        assert.equal(firstAck.replayed, false);
        const replayedAck = await cameras.acknowledgeConfigurationForCamera(
          scenario.cameraId,
          scenario.generation.secret,
          initialAck,
          { credential, hosts },
        );
        assert.equal(replayedAck.replayed, true);

        const admitted = await db.transaction((tx) =>
          serviceFor().admit(
            tx,
            deliveryContext,
            scenario.generation.secret,
            scenario.externalId,
            [],
            new Date(),
            1000,
          ),
        );
        assert.equal(admitted.classification, 'LIVE');
      },
    );

    const assertAllAssignedPathsDeny = async (
      label: string,
      opts: {
        cred?: typeof credential;
        hostEntries?: typeof hosts;
        ctx?: WorkerEventDeliveryContext;
      } = {},
    ) => {
      const c = opts.cred ?? credential;
      const h = opts.hostEntries ?? hosts;
      const ctx = opts.ctx ?? deliveryContext;
      await expectHttpStatus(
        cameras.readAssignedPolicyConfigurationBundle(c, h),
        401,
        `bundle (${label})`,
      );
      await expectHttpStatus(
        cameras.acknowledgeConfigurationForCamera(
          scenario.cameraId,
          scenario.generation.secret,
          ackPayload(),
          { credential: c, hosts: h },
        ),
        401,
        `ack (${label})`,
      );
      await expectHttpStatus(
        db.transaction((tx) =>
          serviceFor(h).admit(
            tx,
            ctx,
            scenario.generation.secret,
            scenario.externalId,
            [],
            new Date(),
            1000,
          ),
        ),
        401,
        `admit (${label})`,
      );
    };

    await t.test(
      'cross-site host, wrong host, duplicate host, and wrong sessionSession deny 401',
      async () => {
        // Worker credential alone never grants cross-site access.
        await assertAllAssignedPathsDeny('foreign siteId in credential', {
          cred: { ...credential, siteId: scenario.foreignSiteId },
          hostEntries: [{ ...hosts[0]!, siteIds: [scenario.foreignSiteId] }],
        });
        await assertAllAssignedPathsDeny('host configured only for foreign site', {
          hostEntries: [{ ...hosts[0]!, siteIds: [scenario.foreignSiteId] }],
        });
        await assertAllAssignedPathsDeny('empty hosts', { hostEntries: [] });
        await assertAllAssignedPathsDeny('wrong host id', {
          hostEntries: [{ ...hosts[0]!, id: 'other-browser-host' }],
        });
        await assertAllAssignedPathsDeny('duplicate host id', {
          hostEntries: [hosts[0]!, { ...hosts[0]!, siteIds: [scenario.foreignSiteId] }],
        });
        await assertAllAssignedPathsDeny('wrong streamSessionId', {
          cred: { ...credential, streamSessionId: randomUUID() },
          ctx: { ...deliveryContext, streamSessionId: randomUUID() },
        });
      },
    );

    await t.test(
      'expired reader grant, rotated digest, stopped capture, and revoked owner session deny 401',
      async () => {
        await db.query(
          "UPDATE camera_browser_uplink_frame SET reader_expires_at = clock_timestamp() - interval '1 second' WHERE camera_id = $1",
          [scenario.cameraId],
        );
        await assertAllAssignedPathsDeny('reader grant expired');

        await db.query(
          "UPDATE camera_browser_uplink_frame SET reader_expires_at = clock_timestamp() + interval '30 seconds', reader_secret_sha256 = repeat('f', 64) WHERE camera_id = $1",
          [scenario.cameraId],
        );
        await assertAllAssignedPathsDeny('reader digest rotated');

        await db.query(
          "UPDATE camera_browser_uplink_frame SET reader_secret_sha256 = $2, state = 'STOPPED' WHERE camera_id = $1",
          [scenario.cameraId, scenario.readerDigest],
        );
        await assertAllAssignedPathsDeny('capture lease stopped');

        await db.query(
          "UPDATE camera_browser_uplink_frame SET state = 'ACTIVE', lease_expires_at = clock_timestamp() + interval '30 seconds' WHERE camera_id = $1",
          [scenario.cameraId],
        );
        await db.query('UPDATE auth_session SET revoked_at = clock_timestamp() WHERE id = $1', [
          scenario.authSessionId,
        ]);
        await assertAllAssignedPathsDeny('capture owner session revoked');

        await db.query('UPDATE auth_session SET revoked_at = NULL WHERE id = $1', [
          scenario.authSessionId,
        ]);
        assert.equal(
          (await cameras.readAssignedPolicyConfigurationBundle(credential, hosts)).bundleSha256,
          scenario.bundle.bundleSha256,
        );
      },
    );

    await t.test(
      'revoked generation and same-lease host recovery preserve host isolation',
      async () => {
        await revokeCameraWorkerGeneration(
          db,
          scenario.cameraId,
          [scenario.cameraId],
          scenario.generation.workerGenerationId,
        );
        await assertAllAssignedPathsDeny('revoked generation');

        const nextSecret = randomBytes(32).toString('base64url');
        const nextDigest = createHash('sha256').update(nextSecret).digest('hex');
        await db.query(
          `UPDATE camera_browser_uplink_frame
         SET reader_secret_sha256 = $2, reader_expires_at = clock_timestamp() + interval '30 seconds', reader_after_sequence = 1
         WHERE camera_id = $1`,
          [scenario.cameraId, nextDigest],
        );
        await expectHttpStatus(
          bootstrapBrowserWorkerGeneration(db, scenario.cameraId, [scenario.cameraId], 60_000, {
            siteId: scenario.siteId,
            leaseId: scenario.leaseId,
            readerSecret: nextSecret,
            previousGenerationId: scenario.generation.workerGenerationId,
            hostId: 'different-browser-host',
          }),
          409,
          'recovery with mismatched hostId',
        );
        await expectHttpStatus(
          bootstrapBrowserWorkerGeneration(db, scenario.cameraId, [scenario.cameraId], 60_000, {
            siteId: scenario.siteId,
            leaseId: scenario.leaseId,
            readerSecret: nextSecret,
            previousGenerationId: scenario.generation.workerGenerationId,
          }),
          409,
          'recovery omitting hostId',
        );
        const recovered = await bootstrapBrowserWorkerGeneration(
          db,
          scenario.cameraId,
          [scenario.cameraId],
          60_000,
          {
            siteId: scenario.siteId,
            leaseId: scenario.leaseId,
            readerSecret: nextSecret,
            previousGenerationId: scenario.generation.workerGenerationId,
            hostId,
          },
        );
        const recoveredCred = {
          siteId: scenario.siteId,
          cameraId: scenario.cameraId,
          generationId: recovered.workerGenerationId,
          streamSessionId: recovered.streamSessionId,
          secret: recovered.secret,
        };
        assert.equal(
          (await cameras.readAssignedPolicyConfigurationBundle(recoveredCred, hosts)).bundleSha256,
          scenario.bundle.bundleSha256,
        );
      },
    );

    await t.test(
      'legacy hostless browser generation keeps exact-camera path and never gains non-static assigned scope',
      async () => {
        const legacy = await seedBrowserCameraScenario(db);
        const [legacyRow] = await db.query(
          'SELECT browser_reader_sha256, browser_host_id FROM camera_worker_generation WHERE id = $1',
          [legacy.generation.workerGenerationId],
        );
        assert.equal(legacyRow.browser_reader_sha256, legacy.readerDigest);
        assert.equal(legacyRow.browser_host_id, null);

        const legacyHosts = [{ ...hosts[0]!, siteIds: [legacy.siteId] }];
        const legacyCred = {
          siteId: legacy.siteId,
          cameraId: legacy.cameraId,
          generationId: legacy.generation.workerGenerationId,
          streamSessionId: legacy.generation.streamSessionId,
          secret: legacy.generation.secret,
        };
        await expectHttpStatus(
          cameras.readAssignedPolicyConfigurationBundle(legacyCred, legacyHosts),
          401,
          'hostless browser bundle read via assigned path',
        );
        const exactBundle = await cameras.readPolicyConfigurationBundleForCamera(legacy.cameraId);
        assert.equal(exactBundle.bundleSha256, legacy.bundle.bundleSha256);
        const legacyAck = {
          commandId: randomUUID(),
          workerGenerationId: legacy.generation.workerGenerationId,
          streamSessionId: legacy.generation.streamSessionId,
          configurationVersion: 1,
          bundleSha256: exactBundle.bundleSha256,
          viewRevision: 1,
          outcome: 'LOADED',
        };
        await cameras.acknowledgeConfigurationForCamera(
          legacy.cameraId,
          legacy.generation.secret,
          legacyAck,
        );
        const staticAdmitted = await db.transaction((tx) =>
          serviceFor(legacyHosts).admit(
            tx,
            {
              schemaVersion: '1.0.0',
              cameraId: legacy.cameraId,
              workerGenerationId: legacy.generation.workerGenerationId,
              streamSessionId: legacy.generation.streamSessionId,
              configurationVersion: 1,
              bundleSha256: exactBundle.bundleSha256,
              viewRevision: 1,
              receiptCommandId: legacyAck.commandId,
              sourceKind: 'LIVE',
            },
            legacy.generation.secret,
            legacy.externalId,
            [legacy.cameraId],
            new Date(),
            1000,
          ),
        );
        assert.equal(staticAdmitted.classification, 'LIVE');

        await expectHttpStatus(
          db.transaction((tx) =>
            serviceFor(legacyHosts).admit(
              tx,
              {
                schemaVersion: '1.0.0',
                cameraId: legacy.cameraId,
                workerGenerationId: legacy.generation.workerGenerationId,
                streamSessionId: legacy.generation.streamSessionId,
                configurationVersion: 1,
                bundleSha256: exactBundle.bundleSha256,
                viewRevision: 1,
                receiptCommandId: legacyAck.commandId,
                sourceKind: 'LIVE',
              },
              legacy.generation.secret,
              legacy.externalId,
              [],
              new Date(),
              1000,
            ),
          ),
          401,
          'hostless browser non-static admit',
        );
      },
    );

    await t.test(
      'hybrid physical+browser row fails closed and clean physical assigned path stays unchanged',
      async () => {
        const hybridSite = randomUUID();
        const hybridCamera = randomUUID();
        const hybridGen = randomUUID();
        const hybridSession = randomUUID();
        const hybridSecret = randomBytes(32).toString('base64url');
        const hybridDigest = createHash('sha256').update(hybridSecret).digest('hex');
        const physCamera = randomUUID();
        await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Hybrid Site')", [
          hybridSite,
        ]);
        await db.query(
          "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$3,$1::uuid::text,$1::uuid::text,'Hybrid Cam'),('ZONE','ACTIVE',$2,$3,$2::uuid::text,$2::uuid::text,'Physical Cam')",
          [hybridCamera, physCamera, hybridSite],
        );
        await db.query(
          `INSERT INTO camera_worker_generation
           (id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,
            browser_reader_sha256,browser_host_id,
            physical_host_id,physical_source_kind,physical_source_revision,physical_probe_receipt_id,physical_activation_command_id)
         VALUES($1,$2,$3,$4,$5,true,clock_timestamp(),clock_timestamp()+interval '1 minute',
            $6,$7,'edge-phys','LIVE',1,$8,$9)`,
          [
            hybridGen,
            hybridCamera,
            hybridSite,
            hybridSession,
            hybridDigest,
            scenario.readerDigest,
            hostId,
            randomUUID(),
            randomUUID(),
          ],
        );
        const hybridHosts = [
          { id: hostId, label: 'Browser', origin: 'http://127.0.0.1:62041', siteIds: [hybridSite] },
          {
            id: 'edge-phys',
            label: 'Physical',
            origin: 'http://127.0.0.1:62042',
            siteIds: [hybridSite],
          },
        ];
        await expectHttpStatus(
          cameras.readAssignedPolicyConfigurationBundle(
            {
              siteId: hybridSite,
              cameraId: hybridCamera,
              generationId: hybridGen,
              streamSessionId: hybridSession,
              secret: hybridSecret,
            },
            hybridHosts,
          ),
          401,
          'hybrid physical+browser generation',
        );

        // Pure physical assigned generation continues passing configuration authority cleanly.
        const phys = await bootstrapCameraWorkerGeneration(
          db,
          physCamera,
          [physCamera],
          60_000,
          undefined,
          {
            hostId: 'edge-phys',
            sourceKind: 'LIVE',
            sourceRevision: 1,
            probeReceiptId: randomUUID(),
            activationCommandId: randomUUID(),
          },
        );
        await db.transaction((manager) =>
          requireAssignedConfigurationAuthority(
            manager,
            {
              siteId: hybridSite,
              cameraId: physCamera,
              generationId: phys.workerGenerationId,
              streamSessionId: phys.streamSessionId,
              secret: phys.secret,
            },
            hybridHosts,
          ),
        );
        await expectHttpStatus(
          cameras.readAssignedPolicyConfigurationBundle(
            {
              siteId: hybridSite,
              cameraId: physCamera,
              generationId: phys.workerGenerationId,
              streamSessionId: phys.streamSessionId,
              secret: phys.secret,
            },
            [],
          ),
          401,
          'physical sanity check with empty hosts',
        );
      },
    );
  } finally {
    await owned.dispose();
  }
});
