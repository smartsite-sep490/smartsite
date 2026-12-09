import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import net from 'node:net';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { CameraStatus } from '../../src/database/entities/enums.js';
import { UserRole } from '../../src/database/entities/user.entity.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraPreviewService } from '../../src/modules/cameras/camera-preview.service.js';
import { bootstrapCameraWorkerGeneration } from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { buildTypeOrmOptions } from '../../src/database/typeorm.options.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

function makeLargeValidJpeg(targetBytes: number, seed: number): Buffer {
  const sofPayload = Buffer.from([
    0x00,
    0x0b,
    0x08,
    0x01,
    0xe0, // height = 480
    0x02,
    0x80, // width = 640
    0x01,
    0x01,
    0x11,
    0x00,
  ]);
  const sosPayload = Buffer.from([0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  const head = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xc0]),
    sofPayload,
    Buffer.from([0xff, 0xda]),
    sosPayload,
  ]);
  const tail = Buffer.from([0xff, 0xd9]);
  const bodyLen = Math.max(64, targetBytes - head.length - tail.length);
  return Buffer.concat([head, Buffer.alloc(bodyLen, seed & 0xff), tail]);
}

async function createTcpByteMeterToTestPg(schema: string) {
  const baseUrl = new URL(resolveTestDatabaseUrl());
  assert.equal(baseUrl.port, '5433');
  const sockets = new Set<net.Socket>();
  let pgToBackendWireBytes = 0;

  const server = net.createServer((clientSocket) => {
    const upstream = net.createConnection({
      host: baseUrl.hostname,
      port: Number(baseUrl.port),
    });
    sockets.add(clientSocket);
    sockets.add(upstream);
    clientSocket.pipe(upstream);
    upstream.on('data', (chunk) => {
      pgToBackendWireBytes += chunk.byteLength;
    });
    upstream.pipe(clientSocket);
    const cleanup = () => {
      sockets.delete(clientSocket);
      sockets.delete(upstream);
      clientSocket.destroy();
      upstream.destroy();
    };
    clientSocket.on('error', cleanup);
    upstream.on('error', cleanup);
    clientSocket.on('close', cleanup);
    upstream.on('close', cleanup);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const meteredUrl = new URL(baseUrl.href);
  meteredUrl.port = String(address.port);

  const options = buildTypeOrmOptions({ DATABASE_URL: meteredUrl.href });
  assert.equal(options.type, 'postgres');
  const meteredDataSource = new DataSource({
    ...options,
    schema,
    extra: { ...options.extra, max: 1, options: `-c search_path=${schema}` },
  });
  await meteredDataSource.initialize();

  return {
    dataSource: meteredDataSource,
    readWireBytes: () => pgToBackendWireBytes,
    resetWireBytes: () => {
      pgToBackendWireBytes = 0;
    },
    async close() {
      if (meteredDataSource.isInitialized) await meteredDataSource.destroy();
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function persistOwnerSession(
  db: DataSource,
  siteId: string,
  userId: string,
  sessionId: string,
) {
  await db.query(
    "INSERT INTO app_user(id, username, display_name, password_hash) VALUES($1::uuid, $1::text, 'Owner', 'hash')",
    [userId],
  );
  await db.query(
    "INSERT INTO user_role_assignment(id, user_id, site_id, role) VALUES($1, $2, $3, 'SITE_MANAGER')",
    [randomUUID(), userId, siteId],
  );
  await db.query(
    "INSERT INTO auth_session(id, user_id, client_type, refresh_token_hash, last_refreshed_at, expires_at) VALUES($1, $2, 'WEB', repeat('0', 64), now(), now() + interval '1 day')",
    [sessionId, userId],
  );
}

test('PostgreSQL 5433 browser camera preview skips JPEG wire egress across N identical polls while delivering new sequences, replacement leases, and fail-closed stops', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  let meter: Awaited<ReturnType<typeof createTcpByteMeterToTestPg>> | undefined;

  try {
    await owned.initialize();
    const schemaMatch = String((owned.dataSource.options as { schema?: string }).schema ?? '');
    meter = await createTcpByteMeterToTestPg(schemaMatch);

    // Wrap metered DataSource.query to count returned jpeg_bytes column payload and uplink read queries.
    const rawQuery = meter.dataSource.query.bind(meter.dataSource);
    let uplinkReadSqlCalls = 0;
    let uplinkSqlJpegBytesReturned = 0;
    let beforeUplinkReadHook: ((callIndex: number) => Promise<void> | void) | undefined;

    meter.dataSource.query = (async (sql: string, parameters?: unknown[]) => {
      // Count preview read statements, not writes whose authorization subquery
      // reads this table. Otherwise an upload can trigger the next poll's hook
      // recursively and replace its lease before the current frame is delivered.
      if (
        /^\s*SELECT\b/i.test(sql) &&
        sql.includes('FROM camera_browser_uplink_frame') &&
        sql.includes('lease_id') &&
        sql.includes('jpeg_bytes')
      ) {
        uplinkReadSqlCalls += 1;
        await beforeUplinkReadHook?.(uplinkReadSqlCalls);
        const result = (await rawQuery(sql, parameters)) as Array<{ jpeg_bytes?: Buffer | null }>;
        for (const row of result) {
          if (Buffer.isBuffer(row.jpeg_bytes)) {
            uplinkSqlJpegBytesReturned += row.jpeg_bytes.byteLength;
          }
        }
        return result;
      }
      return rawQuery(sql, parameters);
    }) as typeof meter.dataSource.query;

    const siteA = randomUUID();
    const siteB = randomUUID();
    const cameraId = randomUUID();
    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Egress Site A')", [
      siteA,
    ]);
    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Egress Site B')", [
      siteB,
    ]);
    await db.query(
      "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,'cam-egress-1','CAM-E1','Egress Cam')",
      [cameraId, siteA],
    );

    const owner1 = randomUUID();
    const officer = randomUUID();
    const sess1 = randomUUID();
    const sess2 = randomUUID();
    const sessOfficer = randomUUID();
    await persistOwnerSession(db, siteA, owner1, sess1);
    await db.query(
      "INSERT INTO auth_session(id, user_id, client_type, refresh_token_hash, last_refreshed_at, expires_at) VALUES($1, $2, 'WEB', repeat('0', 64), now(), now() + interval '1 day')",
      [sess2, owner1],
    );

    let viewerRevoked = false;
    let nowMs = Date.parse('2026-11-29T14:00:00.000Z');
    const auth = {
      authenticate: async (token: string) => {
        if (token === 'tok-owner-1' || token === 'tok-owner-2') {
          return {
            sessionId: token === 'tok-owner-1' ? sess1 : sess2,
            clientType: 'WEB',
            user: {
              id: owner1,
              username: 'owner1',
              displayName: 'Owner 1',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteA }],
            },
          };
        }
        if (token === 'tok-officer' && !viewerRevoked) {
          return {
            sessionId: sessOfficer,
            clientType: 'WEB',
            user: {
              id: officer,
              username: 'officer',
              displayName: 'Officer',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [{ role: UserRole.SAFETY_OFFICER, siteId: siteA }],
            },
          };
        }
        throw new PublicHttpException(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });
      },
    } as unknown as AuthService;

    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'test',
      BROWSER_CAMERA_UPLINK_ENABLED: true,
      SMARTSITE_AI_PREVIEW_SOURCES: {},
      SMARTSITE_AI_SERVICE_TOKEN: 'synthetic-service-token',
    } as unknown as BackendEnvironment);

    const sites = new SiteConfigurationService(meter.dataSource);
    const zones = new ZoneConfigurationService(meter.dataSource, sites);
    const cameraConfig = new CameraConfigurationService(meter.dataSource, zones, sites);
    const uplink = new CameraBrowserUplinkService(
      config,
      auth,
      cameraConfig,
      meter.dataSource,
      () => nowMs,
    );
    const preview = new CameraPreviewService(config, auth, cameraConfig, globalThis.fetch, uplink);

    const lease1 = await uplink.start('tok-owner-1', siteA, cameraId, { clientSessionId: 'tab-1' });
    const jpeg1 = makeLargeValidJpeg(100_000, 0x41);
    const jpeg2 = makeLargeValidJpeg(96_000, 0x52);
    const jpeg3 = makeLargeValidJpeg(92_000, 0x63);

    await uplink.uploadFrame(
      'tok-owner-1',
      siteA,
      cameraId,
      {
        contentType: 'image/jpeg',
        leaseId: lease1.leaseId,
        sequence: '1',
        capturedAt: new Date(nowMs - 50).toISOString(),
        width: '640',
        height: '480',
      },
      jpeg1,
    );

    // Verify AI reader caller with assigned { leaseId, afterSequence } on real 5433 DB still works.
    assert.equal(
      createHash('sha256')
        .update(
          (await uplink.readFreshFrame(siteA, cameraId, {
            leaseId: lease1.leaseId,
            afterSequence: 0,
          }))!.jpegBytes,
        )
        .digest('hex'),
      createHash('sha256').update(jpeg1).digest('hex'),
    );
    assert.equal(
      await uplink.readFreshFrame(siteA, cameraId, { leaseId: lease1.leaseId, afterSequence: 1 }),
      null,
    );

    // Start preview stream and consume initial frame #1.
    const abort = new AbortController();
    const stream = preview.video('tok-officer', siteA, cameraId, abort.signal);
    let replacementLeaseId = '';
    try {
      const initial = await stream.next();
      assert.equal(initial.done, false);
      assert.equal(initial.value?.sessionId, lease1.leaseId);
      assert.equal(initial.value?.sequenceNumber, '1');
      assert.equal(
        initial.value?.imageDataUrl,
        `data:image/jpeg;base64,${jpeg1.toString('base64')}`,
      );

      // Reset counters RIGHT AFTER initial frame to measure N = 10 identical 150ms polls cleanly.
      const identicalPolls = 10;
      uplinkReadSqlCalls = 0;
      uplinkSqlJpegBytesReturned = 0;
      meter.resetWireBytes();

      let unchangedWireBytes = 0;
      let unchangedSqlJpegBytes = 0;

      beforeUplinkReadHook = async (callIndex) => {
        if (callIndex <= identicalPolls) {
          nowMs += 150;
          return;
        }
        if (callIndex === identicalPolls + 1) {
          unchangedSqlJpegBytes = uplinkSqlJpegBytesReturned;
          unchangedWireBytes = meter!.readWireBytes();
          console.log(
            `[egress-measurement] polls=${identicalPolls} sqlJpegBytes=${unchangedSqlJpegBytes} pgWireBytes=${unchangedWireBytes}`,
          );
          await uplink.uploadFrame(
            'tok-owner-1',
            siteA,
            cameraId,
            {
              contentType: 'image/jpeg',
              leaseId: lease1.leaseId,
              sequence: '2',
              capturedAt: new Date(nowMs).toISOString(),
              width: '640',
              height: '480',
            },
            jpeg2,
          );
        } else if (callIndex === identicalPolls + 2) {
          // Atomic replacement lease while active stream is polling: expire lease1 -> start owner2 -> upload seq=1.
          await db.query(
            'UPDATE camera_browser_uplink_frame SET lease_expires_at = $1 WHERE camera_id = $2',
            [new Date(nowMs - 1), cameraId],
          );
          const lease2 = await uplink.start('tok-owner-2', siteA, cameraId, {
            clientSessionId: 'tab-2',
          });
          replacementLeaseId = lease2.leaseId;
          await uplink.uploadFrame(
            'tok-owner-2',
            siteA,
            cameraId,
            {
              contentType: 'image/jpeg',
              leaseId: replacementLeaseId,
              sequence: '1',
              capturedAt: new Date(nowMs).toISOString(),
              width: '640',
              height: '480',
            },
            jpeg3,
          );
        }
      };

      const second = await stream.next();
      assert.equal(second.done, false);
      assert.equal(second.value?.sessionId, lease1.leaseId);
      assert.equal(second.value?.sequenceNumber, '2');
      assert.equal(
        second.value?.imageDataUrl,
        `data:image/jpeg;base64,${jpeg2.toString('base64')}`,
      );

      const third = await stream.next();
      assert.equal(third.done, false);
      assert.equal(third.value?.sessionId, replacementLeaseId);
      assert.equal(third.value?.sequenceNumber, '1');
      assert.equal(third.value?.imageDataUrl, `data:image/jpeg;base64,${jpeg3.toString('base64')}`);

      // Assert ZERO jpeg_bytes returned by PostgreSQL across all N = 10 unchanged polls,
      // and wire egress from postgres-test strictly below 50 KB (vs > 1 MB when repeating 100 KB JPEGs).
      assert.equal(
        unchangedSqlJpegBytes,
        0,
        `Expected 0 SQL jpeg_bytes across ${identicalPolls} unchanged polls, got ${unchangedSqlJpegBytes} bytes (PG wire=${unchangedWireBytes})`,
      );
      assert.ok(
        unchangedWireBytes < 50_000,
        `Expected PG wire egress < 50 KB for ${identicalPolls} unchanged polls, got ${unchangedWireBytes}`,
      );

      // Staleness on unchanged replacement frame terminates stream (never frozen LIVE).
      beforeUplinkReadHook = async () => {
        nowMs += 2000;
      };
      const afterStale = await stream.next();
      assert.equal(afterStale.done, true);
    } finally {
      abort.abort();
      await stream.return(undefined);
    }

    // Cross-site reader denied fail-closed.
    assert.equal(
      await uplink.readFreshFrame(siteB, cameraId, {
        leaseId: replacementLeaseId,
        afterSequence: 0,
      }),
      null,
    );

    // Owner revocation, stop, and physical worker replacement each terminate an unchanged stream cleanly.
    let terminationLeaseId = replacementLeaseId;
    for (const failMode of ['owner_revoked', 'stop', 'physical_worker_replaced'] as const) {
      beforeUplinkReadHook = undefined;
      if (failMode === 'physical_worker_replaced') {
        const lease3 = await uplink.start('tok-owner-2', siteA, cameraId, {
          clientSessionId: 'tab-worker-replace',
        });
        terminationLeaseId = lease3.leaseId;
      }
      await db.query('UPDATE auth_session SET revoked_at = NULL WHERE id = $1', [sess2]);
      await uplink.uploadFrame(
        'tok-owner-2',
        siteA,
        cameraId,
        {
          contentType: 'image/jpeg',
          leaseId: terminationLeaseId,
          sequence: failMode === 'owner_revoked' ? '2' : failMode === 'stop' ? '3' : '1',
          capturedAt: new Date(nowMs).toISOString(),
          width: '640',
          height: '480',
        },
        jpeg1,
      );
      const loopAbort = new AbortController();
      const s = preview.video('tok-officer', siteA, cameraId, loopAbort.signal);
      try {
        assert.equal((await s.next()).done, false);

        let pollCount = 0;
        beforeUplinkReadHook = async () => {
          pollCount += 1;
          if (pollCount === 2) {
            if (failMode === 'stop') {
              await uplink.stop('tok-owner-2', siteA, cameraId, {
                leaseId: terminationLeaseId,
                reason: 'USER_STOPPED',
              });
            } else if (failMode === 'owner_revoked') {
              await db.query('UPDATE auth_session SET revoked_at = now() WHERE id = $1', [sess2]);
            } else if (failMode === 'physical_worker_replaced') {
              await bootstrapCameraWorkerGeneration(db, cameraId, [cameraId], 60_000);
            }
          }
        };

        const terminated = await s.next();
        assert.equal(terminated.done, true, `expected ${failMode} to terminate stream`);
      } finally {
        loopAbort.abort();
        await s.return(undefined);
      }
    }

    // Revoked viewer fails closed with 401 before delivering any frozen/subsequent frame.
    const camRow = await db.query('SELECT status FROM camera WHERE id = $1', [cameraId]);
    assert.equal(camRow[0]?.status, CameraStatus.ACTIVE);
    viewerRevoked = true;
    await assert.rejects(
      preview.video('tok-officer', siteA, cameraId).next(),
      (err: unknown) => err instanceof PublicHttpException && err.getStatus() === 401,
    );
  } finally {
    if (meter) await meter.close();
    await owned.dispose();
  }
});
