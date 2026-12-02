import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { BackendEnvironment } from '../../src/config/environment.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

// Structural JPEG fixture, no people or recordings; same bounded parser boundary as uplink tests.
function jpeg(seed = 0x22): Buffer {
  return Buffer.concat([
    Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 1, 0xe0, 2, 0x80, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0,
      0, 0x3f, 0,
    ]),
    Buffer.alloc(96_000, seed),
    Buffer.from([0xff, 0xd9]),
  ]);
}

test('pixel reuse saves JPEG payload across viewers while PostgreSQL remains authoritative', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  let nowMs = Date.now();
  const site = randomUUID(),
    owner = randomUUID(),
    session = randomUUID();
  const image = jpeg();
  const config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    BROWSER_CAMERA_UPLINK_ENABLED: true,
  } as BackendEnvironment);
  const makeReader = () =>
    new CameraBrowserUplinkService(
      config,
      {} as AuthService,
      {} as CameraConfigurationService,
      db,
      () => nowMs,
    );
  try {
    await owned.initialize();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic pixel cache Site')",
      [site],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$1::uuid::text,'Synthetic capture owner','fake',true,false)",
      [owner],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER')",
      [randomUUID(), owner, site],
    );
    await db.query(
      "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),$3,$4)",
      [session, owner, new Date(nowMs), new Date(nowMs + 86_400_000)],
    );
    const addCamera = async (capturedAt = nowMs) => {
      const camera = randomUUID(),
        lease = randomUUID();
      await db.query(
        "INSERT INTO camera(id,site_id,type,status,external_id,code,name) VALUES($1,$2,'ZONE','ACTIVE',$1::uuid::text,$1::uuid::text,'Synthetic pixel camera')",
        [camera, site],
      );
      await db.query(
        "INSERT INTO camera_browser_uplink_frame(camera_id,site_id,lease_id,owner_user_id,owner_auth_session_id,client_session_id,state,sequence,width,height,byte_length,captured_at,lease_expires_at,jpeg_bytes) VALUES($1,$2,$3,$4,$5,'pixel-cache-test','ACTIVE',1,640,480,$6,$7,$8,$9)",
        [
          camera,
          site,
          lease,
          owner,
          session,
          image.length,
          new Date(capturedAt),
          new Date(nowMs + 30_000),
          image,
        ],
      );
      return { camera, lease };
    };
    const rawQuery = db.query.bind(db);
    let readQueries = 0,
      returnedJpegBytes = 0;
    db.query = (async (sql: string, parameters?: unknown[]) => {
      const rows = await rawQuery(sql, parameters);
      if (sql.includes('FROM camera_browser_uplink_frame') && sql.includes('AS jpeg_bytes')) {
        readQueries++;
        for (const row of rows as { jpeg_bytes?: Buffer | null }[]) {
          if (Buffer.isBuffer(row.jpeg_bytes)) returnedJpegBytes += row.jpeg_bytes.length;
        }
      }
      return rows;
    }) as typeof db.query;

    await t.test(
      'new viewers still query DB metadata but fetch each JPEG only once per instance',
      async () => {
        const { camera } = await addCamera();
        const reader = makeReader();
        const queryStart = readQueries,
          bytesStart = returnedJpegBytes;
        for (let viewer = 0; viewer < 4; viewer++) {
          const frame = await reader.readFreshFrame(site, camera);
          assert.deepEqual(frame?.jpegBytes, image);
        }
        assert.equal(
          readQueries - queryStart,
          4,
          'a cache hit must never skip DB authority checks',
        );
        assert.equal(
          returnedJpegBytes - bytesStart,
          image.length,
          'four viewers must not fetch four JPEGs from DB',
        );
        t.diagnostic(
          `4 independent reads: ${readQueries - queryStart} metadata queries, ${returnedJpegBytes - bytesStart} JPEG bytes; uncached equivalent ${4 * image.length} bytes`,
        );
        const secondInstance = makeReader();
        assert.deepEqual((await secondInstance.readFreshFrame(site, camera))?.jpegBytes, image);
        assert.equal(
          returnedJpegBytes - bytesStart,
          2 * image.length,
          'a different process starts cold and checks its own pixels',
        );
        reader.onModuleDestroy();
        assert.equal(await reader.readFreshFrame(site, camera), null);
        assert.equal(
          returnedJpegBytes - bytesStart,
          2 * image.length,
          'shutdown cannot restart reads',
        );
      },
    );

    await t.test('warm pixels cannot bypass revoked capture owner or wrong Site', async () => {
      const { camera } = await addCamera();
      const reader = makeReader();
      assert.ok(await reader.readFreshFrame(site, camera));
      assert.equal(await reader.readFreshFrame(randomUUID(), camera), null);
      await db.query('UPDATE auth_session SET revoked_at=$2 WHERE id=$1', [
        session,
        new Date(nowMs),
      ]);
      assert.equal(await reader.readFreshFrame(site, camera), null);
      await db.query('UPDATE auth_session SET revoked_at=NULL WHERE id=$1', [session]);
      assert.ok(await reader.readFreshFrame(site, camera));
      await db.query('UPDATE app_user SET is_active=false WHERE id=$1', [owner]);
      assert.equal(await reader.readFreshFrame(site, camera), null);
      await db.query('UPDATE app_user SET is_active=true WHERE id=$1', [owner]);
      await db.query("UPDATE camera SET status='INACTIVE' WHERE id=$1", [camera]);
      assert.equal(await reader.readFreshFrame(site, camera), null);
      await db.query("UPDATE camera SET status='ACTIVE' WHERE id=$1", [camera]);
    });

    await t.test(
      'replaced metadata cannot be hydrated with pixels from the previous frame',
      async () => {
        const { camera } = await addCamera();
        const reader = makeReader();
        assert.ok(await reader.readFreshFrame(site, camera));
        const replacement = jpeg(0x44);
        await db.query(
          'UPDATE camera_browser_uplink_frame SET captured_at=$2,jpeg_bytes=$3 WHERE camera_id=$1',
          [camera, new Date(nowMs + 100), replacement],
        );
        assert.equal(
          await reader.readFreshFrame(site, camera),
          null,
          'changed metadata with omitted pixels must invalidate the held entry',
        );
        assert.deepEqual((await reader.readFreshFrame(site, camera))?.jpegBytes, replacement);
      },
    );

    await t.test(
      'cache has a fixed camera bound and an age bound independent of fresh DB timestamps',
      async () => {
        const reader = makeReader();
        const cameras = [];
        for (let index = 0; index < 17; index++) {
          const item = await addCamera();
          cameras.push(item.camera);
          assert.ok(await reader.readFreshFrame(site, item.camera));
        }
        const before = returnedJpegBytes;
        assert.ok(await reader.readFreshFrame(site, cameras[0]!));
        assert.equal(
          returnedJpegBytes - before,
          image.length,
          'oldest entry is not retained beyond 16 cameras',
        );
        const { camera } = await addCamera(nowMs + 500);
        assert.ok(await reader.readFreshFrame(site, camera));
        const ageStart = returnedJpegBytes;
        nowMs += 2100;
        assert.ok(
          await reader.readFreshFrame(site, camera),
          'source is still fresh due to permitted clock skew',
        );
        assert.equal(
          returnedJpegBytes - ageStart,
          image.length,
          'cache residence must expire independently',
        );
      },
    );
  } finally {
    await owned.dispose();
  }
});
