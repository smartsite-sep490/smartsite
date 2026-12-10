import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DataSource, QueryRunner } from 'typeorm';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import {
  resolveCameraUpstreamSource,
  verifyContinuousIngestCameraSnapshot,
} from '../../src/modules/cameras/camera-assigned-preview-source.js';
import { createBrowserWorkerSupervisor } from '../../src/scripts/browser-worker-supervisor.js';
import { createTestConfig } from '../support/config.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

test('continuous authority snapshot preserves scoped current ownership in one real PostgreSQL query', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const site = randomUUID(),
    camera = randomUUID(),
    owner = randomUUID(),
    session = randomUUID(),
    lease = randomUUID();
  const hostId = 'synthetic-snapshot-host',
    externalId = 'synthetic-snapshot-camera';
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
  let generationId = '';
  const supervisor = createBrowserWorkerSupervisor(
    { siteId: site, cameraId: camera, allowedCameraIds: [camera], hostId, leaseMs: 60_000 },
    capture,
    db,
    async (_reader, generation) => {
      generationId = generation.workerGenerationId;
      return { exited: new Promise(() => {}), stop: async () => {} };
    },
  );
  try {
    await owned.initialize();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic snapshot Site')",
      [site],
    );
    await db.query(
      "INSERT INTO camera(id,site_id,type,status,external_id,code,name) VALUES($1,$2,'ZONE','ACTIVE',$3,$1::uuid::text,'Synthetic snapshot camera')",
      [camera, site, externalId],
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
      `INSERT INTO camera_browser_uplink_frame(camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,state,sequence,lease_expires_at,width,height,byte_length,captured_at,updated_at)
       VALUES($1,$2,$3,$4,$5,'synthetic-snapshot-tab','ACTIVE',1,clock_timestamp()+interval '60 seconds',270,480,512,clock_timestamp(),clock_timestamp())`,
      [camera, site, lease, owner, session],
    );
    await supervisor.reconcile();
    assert.ok(generationId, 'real trusted supervisor must issue the generation');
    const expectedSource = await resolveCameraUpstreamSource(config, db, site, camera, externalId);
    assert.equal(expectedSource.kind, 'ASSIGNED');
    if (expectedSource.kind !== 'ASSIGNED') throw new Error('Synthetic source was not assigned');
    const input = {
      siteId: site,
      cameraId: camera,
      expectedCameraExternalId: externalId,
      leaseId: lease,
      ownerUserId: owner,
      ownerSessionId: session,
      nowMs: Date.now(),
      expectedSource,
    };
    type Input = typeof input;
    async function scenario(
      name: string,
      expectedStatus: string,
      mutate?: (runner: QueryRunner) => Promise<unknown>,
      override: Partial<Input> = {},
    ) {
      await t.test(name, async () => {
        const runner = db.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          await mutate?.(runner);
          let reads = 0;
          const executor = {
            query: async (sql: string, parameters?: unknown[]) => {
              reads++;
              return runner.query(sql, parameters);
            },
          } as Pick<DataSource, 'query'>;
          const result = await verifyContinuousIngestCameraSnapshot(config, executor, {
            ...input,
            nowMs: Date.now(),
            ...override,
          });
          assert.equal(result.status, expectedStatus);
          assert.equal(
            reads,
            1,
            'each valid-shaped snapshot uses exactly one current SQL statement',
          );
        } finally {
          await runner.rollbackTransaction();
          await runner.release();
        }
      });
    }
    await scenario('valid owner and assigned source', 'OK');
    await scenario('another Site cannot read the camera', 'CAMERA_UNAVAILABLE', undefined, {
      siteId: randomUUID(),
    });
    await scenario('unknown camera cannot reuse an assignment', 'CAMERA_UNAVAILABLE', undefined, {
      cameraId: randomUUID(),
    });
    await scenario('inactive camera wins over lease/source failure', 'CAMERA_UNAVAILABLE', (r) =>
      r.query("UPDATE camera SET status='INACTIVE' WHERE id=$1", [camera]),
    );
    const gateCamera = randomUUID();
    await scenario(
      'GATE camera is unavailable',
      'CAMERA_UNAVAILABLE',
      async (r) => {
        const gate = randomUUID();
        await r.query(
          "INSERT INTO gate(id,site_id,code,name) VALUES($1,$2,$1::uuid::text,'Synthetic gate')",
          [gate, site],
        );
        await r.query(
          "INSERT INTO camera(id,site_id,type,status,external_id,code,name,gate_id) VALUES($1,$2,'GATE','ACTIVE',$1::uuid::text,$1::uuid::text,'Synthetic gate camera',$3)",
          [gateCamera, site, gate],
        );
      },
      { cameraId: gateCamera },
    );
    await scenario(
      'changed external ID has original precedence',
      'CAMERA_EXTERNAL_ID_CHANGED',
      undefined,
      { expectedCameraExternalId: 'wrong-external-id' },
    );
    await scenario('wrong lease is not a valid owner', 'LEASE_EXPIRED', undefined, {
      leaseId: randomUUID(),
    });
    await scenario('wrong user is not a valid owner', 'LEASE_EXPIRED', undefined, {
      ownerUserId: randomUUID(),
    });
    await scenario('wrong session is not a valid owner', 'LEASE_EXPIRED', undefined, {
      ownerSessionId: randomUUID(),
    });
    await scenario('expired capture is not revived by a current generation', 'LEASE_EXPIRED', (r) =>
      r.query(
        "UPDATE camera_browser_uplink_frame SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE camera_id=$1",
        [camera],
      ),
    );
    await scenario('revoked auth session invalidates the capture', 'LEASE_EXPIRED', (r) =>
      r.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [session]),
    );
    await scenario('disabled owner invalidates the capture', 'LEASE_EXPIRED', (r) =>
      r.query('UPDATE app_user SET is_active=false WHERE id=$1', [owner]),
    );
    await scenario('removed Site Manager role invalidates the capture', 'LEASE_EXPIRED', (r) =>
      r.query(
        "DELETE FROM user_role_assignment WHERE user_id=$1 AND site_id=$2 AND role='SITE_MANAGER'",
        [owner, site],
      ),
    );
    await scenario('expired reader remains source unavailable', 'SOURCE_UNAVAILABLE', (r) =>
      r.query(
        "UPDATE camera_browser_uplink_frame SET reader_expires_at=clock_timestamp()-interval '1 second' WHERE camera_id=$1",
        [camera],
      ),
    );
    await scenario('revoked generation remains source unavailable', 'SOURCE_UNAVAILABLE', (r) =>
      r.query(
        'UPDATE camera_worker_generation SET is_current=false,revoked_at=clock_timestamp() WHERE id=$1',
        [generationId],
      ),
    );
    await scenario(
      'expected upstream origin cannot be substituted',
      'SOURCE_UNAVAILABLE',
      undefined,
      {
        expectedSource: {
          kind: 'ASSIGNED',
          assignment: { ...expectedSource.assignment, origin: 'http://127.0.0.1:62042' },
        },
      },
    );
    await scenario('two unsuperseded assignments remain ambiguous', 'SOURCE_UNAVAILABLE', (r) =>
      r.query(
        `INSERT INTO camera_worker_generation
        SELECT (jsonb_populate_record(NULL::camera_worker_generation,
          to_jsonb(g)||jsonb_build_object('id',$2::text,'is_current',false,'revoked_at',clock_timestamp()))).* 
        FROM camera_worker_generation g WHERE g.id=$1`,
        [generationId, randomUUID()],
      ),
    );
    await scenario('failed scenarios did not mutate the valid baseline', 'OK');
    const [pixels] = await db.query(
      'SELECT jpeg_bytes AS bytes FROM camera_browser_uplink_frame WHERE camera_id=$1',
      [camera],
    );
    assert.equal(pixels.bytes, null, 'authority snapshot must not store or hydrate JPEG data');
  } finally {
    await supervisor.close();
    await owned.dispose();
  }
});
