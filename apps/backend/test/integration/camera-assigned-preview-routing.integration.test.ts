import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { UserRole } from '../../src/database/entities/user.entity.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import {
  resolveAssignedPhysicalPreviewSourceState,
  resolveCameraUpstreamSource,
} from '../../src/modules/cameras/camera-assigned-preview-source.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraConfigurationImageService } from '../../src/modules/cameras/camera-configuration-image.service.js';
import { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraPreviewService } from '../../src/modules/cameras/camera-preview.service.js';
import {
  bootstrapBrowserWorkerGeneration,
  bootstrapCameraWorkerGeneration,
  provisionCameraWorkerGeneration,
  renewCameraWorkerGeneration,
  revokeCameraWorkerGeneration,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

const SERVICE_TOKEN = 'pg-assigned-preview-service-token-123456';
const isHttpStatus = (code: number) => (error: unknown) =>
  error instanceof PublicHttpException && error.getStatus() === code;

function makeValid640x480Jpeg(fillByte = 0x41): Buffer {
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
const JPEG_SHA256 = createHash('sha256').update(JPEG).digest('hex');
const JPEG_DATA_URL = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

test('PostgreSQL 5433 assigned physical camera preview routing, stale-static override, and lifecycle fail-closed guards', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;

  try {
    await owned.initialize();

    const siteA = randomUUID();
    const siteB = randomUUID();
    const camAssigned = randomUUID();
    const camLegacy = randomUUID();
    const camRevoked = randomUUID();
    const camBrowser = randomUUID();
    const extAssigned = 'pg-cam-assigned-1';
    const extLegacy = 'pg-cam-legacy-1';
    const extRevoked = 'pg-cam-revoked-1';
    const extBrowser = 'pg-cam-browser-1';

    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Preview Site A')", [
      siteA,
    ]);
    await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Preview Site B')", [
      siteB,
    ]);
    await db.query(
      "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,$3,'CAM-PA','Assigned Cam')",
      [camAssigned, siteA, extAssigned],
    );
    await db.query(
      "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,$3,'CAM-PL','Legacy Cam')",
      [camLegacy, siteA, extLegacy],
    );
    await db.query(
      "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,$3,'CAM-PR','Revoked Cam')",
      [camRevoked, siteA, extRevoked],
    );
    await db.query(
      "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,$3,'CAM-PB','Browser Cam')",
      [camBrowser, siteA, extBrowser],
    );

    const managerUserId = randomUUID();
    const managerSessionId = randomUUID();
    await db.query(
      "INSERT INTO app_user(id, username, display_name, password_hash) VALUES($1::uuid, $1::text, 'Site Manager', 'hash')",
      [managerUserId],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id, user_id, site_id, role) VALUES($1, $2, $3, 'SITE_MANAGER')",
      [randomUUID(), managerUserId, siteA],
    );
    await db.query(
      "INSERT INTO auth_session(id, user_id, client_type, refresh_token_hash, last_refreshed_at, expires_at) VALUES($1, $2, 'WEB', repeat('0', 64), now(), now() + interval '1 day')",
      [managerSessionId, managerUserId],
    );

    const safetyUserId = randomUUID();
    const safetySessionId = randomUUID();
    let safetyAssigned = true;
    const auth = {
      authenticate: async (token: string) => {
        if (token === 'tok-safety-a') {
          return {
            sessionId: safetySessionId,
            clientType: 'WEB' as const,
            user: {
              id: safetyUserId,
              username: 'safety-a',
              displayName: 'Safety',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: safetyAssigned
                ? [{ role: UserRole.SAFETY_OFFICER, siteId: siteA }]
                : [],
            },
          };
        }
        if (token === 'tok-manager-a') {
          return {
            sessionId: managerSessionId,
            clientType: 'WEB' as const,
            user: {
              id: managerUserId,
              username: 'manager-a',
              displayName: 'Site Manager',
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: siteA }],
            },
          };
        }
        throw new PublicHttpException(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });
      },
    } as unknown as AuthService;

    const envState = {
      NODE_ENV: 'development',
      BROWSER_CAMERA_UPLINK_ENABLED: false,
      AI_CONFIGURATION_CAMERA_IDS: [camAssigned, camBrowser],
      SMARTSITE_AI_PREVIEW_SOURCES: {} as Record<string, string>,
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
        { id: 'edge-a', label: 'Edge A', siteIds: [siteA], origin: 'http://127.0.0.1:62035' },
        {
          id: 'edge-other',
          label: 'Other Host',
          siteIds: [siteA],
          origin: 'http://127.0.0.1:62036',
        },
        { id: 'edge-b', label: 'Site B Host', siteIds: [siteB], origin: 'http://127.0.0.1:62037' },
      ]),
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
    };
    const config = new ConfigService<BackendEnvironment, true>(
      envState as unknown as BackendEnvironment,
    );

    let warmingResponses = 0;
    let duringWarmup: (() => Promise<void>) | undefined;
    const upstreamResponder = {
      generationHeader: '' as string | undefined,
      sessionId: '',
      calls: [] as Array<{ url: string; cameraIdHeader: string | null }>,
    };
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      upstreamResponder.calls.push({
        url,
        cameraIdHeader: headers.get('x-smartsite-camera-id'),
      });
      const pathname = new URL(url).pathname;
      if (pathname === '/v1/realtime/video-stream' && warmingResponses > 0) {
        warmingResponses--;
        await duringWarmup?.();
        return new Response(null, { status: 503 });
      }
      const cameraExternalId = new URL(url).searchParams.get('cameraExternalId') ?? extAssigned;
      const responseHeaders: Record<string, string> = {};
      if (upstreamResponder.generationHeader) {
        responseHeaders['X-SmartSite-Worker-Generation'] = upstreamResponder.generationHeader;
      }
      if (pathname === '/v1/realtime/configuration-image') {
        return Response.json(
          {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            frame: {
              cameraExternalId,
              sessionId: upstreamResponder.sessionId,
              sequenceNumber: '1',
              capturedAt: new Date(Date.now() - 150).toISOString(),
              width: 640,
              height: 480,
              imageDataUrl: JPEG_DATA_URL,
              imageSha256: JPEG_SHA256,
            },
          },
          { headers: responseHeaders },
        );
      }
      if (pathname === '/v1/realtime/preview/latest') {
        return Response.json(
          {
            sourceKind: 'LIVE',
            frame: {
              type: 'frame',
              previewVersion: 1,
              cameraExternalId,
              sessionId: upstreamResponder.sessionId,
              sequenceNumber: '2',
              capturedAt: new Date(Date.now() - 150).toISOString(),
              width: 640,
              height: 480,
              imageDataUrl: JPEG_DATA_URL,
              detections: [],
              zoneDetections: [],
              zonePolygons: [],
            },
          },
          { headers: responseHeaders },
        );
      }
      if (pathname === '/v1/realtime/video-stream') {
        const line =
          JSON.stringify({
            type: 'media-frame',
            mediaVersion: 1,
            cameraExternalId,
            sessionId: upstreamResponder.sessionId,
            sequenceNumber: '3',
            capturedAt: new Date(Date.now() - 100).toISOString(),
            width: 640,
            height: 480,
            imageDataUrl: JPEG_DATA_URL,
          }) + '\n';
        return new Response(line, {
          headers: { 'Content-Type': 'application/x-ndjson', ...responseHeaders },
        });
      }
      return new Response(null, { status: 404 });
    };

    const sites = new SiteConfigurationService(db);
    const zones = new ZoneConfigurationService(db, sites);
    const cameraConfig = new CameraConfigurationService(db, zones, sites);
    const uplink = new CameraBrowserUplinkService(config, auth, cameraConfig, db, () => Date.now());
    const imageService = new CameraConfigurationImageService(
      config,
      auth,
      cameraConfig,
      fetcher,
      () => Date.now(),
      uplink,
      db,
    );
    const previewService = new CameraPreviewService(
      config,
      auth,
      cameraConfig,
      fetcher,
      uplink,
      db,
    );

    // 1. Pre-migration schema (without physical_host_id columns): resolves NONE safely without SQL errors.
    await provisionCameraWorkerGeneration(db, camLegacy, [camLegacy], 60_000);
    assert.deepEqual(
      await resolveAssignedPhysicalPreviewSourceState(config, db, siteA, camAssigned, extAssigned),
      { status: 'NONE' },
    );
    await assert.rejects(imageService.read('tok-manager-a', siteA, camAssigned), isHttpStatus(503));
    await assert.rejects(
      previewService.read('tok-manager-a', siteA, camAssigned),
      isHttpStatus(503),
    );
    envState.SMARTSITE_AI_PREVIEW_SOURCES = { [extLegacy]: 'http://127.0.0.1:8091' };
    upstreamResponder.generationHeader = undefined;
    upstreamResponder.sessionId = randomUUID();
    const preMigrationStatic = await imageService.read('tok-manager-a', siteA, camLegacy);
    assert.equal(preMigrationStatic.frame.cameraExternalId, extLegacy);
    assert.equal(
      new URL(upstreamResponder.calls[upstreamResponder.calls.length - 1]!.url).origin,
      'http://127.0.0.1:8091',
    );

    // 2. Apply PhysicalSourceAssignment1795824000002 inside the isolated schema.

    const assignment1 = {
      hostId: 'edge-other',
      sourceKind: 'LIVE' as const,
      sourceRevision: 1,
      probeReceiptId: randomUUID(),
      activationCommandId: randomUUID(),
    };
    const gen1 = await bootstrapCameraWorkerGeneration(
      db,
      camAssigned,
      [camAssigned],
      60_000,
      undefined,
      assignment1,
    );

    // Put a stale static origin in SMARTSITE_AI_PREVIEW_SOURCES for camAssigned: assigned physical host MUST win.
    envState.SMARTSITE_AI_PREVIEW_SOURCES = {
      [extLegacy]: 'http://127.0.0.1:8091',
      [extAssigned]: 'http://127.0.0.1:8090',
      [extRevoked]: 'http://127.0.0.1:8090',
    };
    upstreamResponder.calls.length = 0;
    upstreamResponder.generationHeader = gen1.workerGenerationId;
    upstreamResponder.sessionId = gen1.streamSessionId;

    const assignedLookup = await resolveAssignedPhysicalPreviewSourceState(
      config,
      db,
      siteA,
      camAssigned,
      extAssigned,
    );
    assert.equal(assignedLookup.status, 'ASSIGNED');
    if (assignedLookup.status === 'ASSIGNED') {
      assert.equal(assignedLookup.assignment.hostId, 'edge-other');
      assert.equal(assignedLookup.assignment.origin, 'http://127.0.0.1:62036');
    }

    const imgAssigned = await imageService.read('tok-manager-a', siteA, camAssigned);
    assert.equal(imgAssigned.sourceKind, 'LIVE');
    assert.equal(imgAssigned.frame.sessionId, gen1.streamSessionId);

    const previewAssigned = await previewService.read('tok-manager-a', siteA, camAssigned);
    assert.equal(previewAssigned.sourceKind, 'LIVE');
    assert.equal(previewAssigned.frame.sessionId, gen1.streamSessionId);

    const streamFrames = [];
    for await (const frame of previewService.video('tok-manager-a', siteA, camAssigned)) {
      streamFrames.push(frame);
    }
    assert.equal(streamFrames.length, 1);
    assert.equal(streamFrames[0]?.sessionId, gen1.streamSessionId);
    assert.equal(upstreamResponder.calls.length, 3);
    for (const call of upstreamResponder.calls) {
      assert.equal(new URL(call.url).origin, 'http://127.0.0.1:62036');
      assert.equal(call.cameraIdHeader, camAssigned);
    }
    await assert.rejects(
      previewService.recordedVideo('tok-manager-a', siteA, camAssigned),
      isHttpStatus(503),
    );
    assert.equal(
      upstreamResponder.calls.some((call) => new URL(call.url).origin === 'http://127.0.0.1:8090'),
      false,
    );

    // Mismatched generation header must fail closed without falling back to stale 8090.
    upstreamResponder.generationHeader = randomUUID();
    upstreamResponder.calls.length = 0;
    await assert.rejects(imageService.read('tok-manager-a', siteA, camAssigned), isHttpStatus(503));
    assert.equal(
      upstreamResponder.calls.every(
        (call) => new URL(call.url).origin === 'http://127.0.0.1:62036',
      ),
      true,
    );

    // Legacy camera with no physical assignment still resolves STATIC cleanly post-migration.
    upstreamResponder.generationHeader = undefined;
    const legacyPost = await imageService.read('tok-manager-a', siteA, camLegacy);
    assert.equal(legacyPost.frame.cameraExternalId, extLegacy);

    // 3. Cross-site & missing host configs fail closed (UNAVAILABLE) without falling back to stale static 8090.
    const savedHosts = envState.SMARTSITE_AI_SOURCE_HOSTS;
    envState.SMARTSITE_AI_SOURCE_HOSTS = JSON.stringify([
      { id: 'edge-other', label: 'Foreign B', siteIds: [siteB], origin: 'http://127.0.0.1:62037' },
    ]);
    upstreamResponder.calls.length = 0;
    assert.deepEqual(
      await resolveCameraUpstreamSource(config, db, siteA, camAssigned, extAssigned),
      { kind: 'ASSIGNED_UNAVAILABLE' },
    );
    await assert.rejects(imageService.read('tok-manager-a', siteA, camAssigned), isHttpStatus(503));
    assert.equal(upstreamResponder.calls.length, 0);
    envState.SMARTSITE_AI_SOURCE_HOSTS = savedHosts;

    // 4. Superseded generation -> old header fails 503, new generation succeeds.
    upstreamResponder.generationHeader = gen1.workerGenerationId;
    upstreamResponder.sessionId = gen1.streamSessionId;
    const replaced = previewService.video('tok-manager-a', siteA, camAssigned);
    assert.equal((await replaced.next()).value?.sessionId, gen1.streamSessionId);
    const cmd2 = randomUUID();
    const gen2 = await renewCameraWorkerGeneration(
      db,
      camAssigned,
      [camAssigned],
      60_000,
      undefined,
      gen1.workerGenerationId,
      cmd2,
      undefined,
      {
        ...assignment1,
        hostId: 'edge-a',
        sourceRevision: 2,
        activationCommandId: cmd2,
      },
    );
    upstreamResponder.generationHeader = gen1.workerGenerationId;
    upstreamResponder.sessionId = gen1.streamSessionId;
    await assert.rejects(imageService.read('tok-manager-a', siteA, camAssigned), isHttpStatus(503));

    upstreamResponder.calls.length = 0;
    upstreamResponder.generationHeader = gen2.workerGenerationId;
    upstreamResponder.sessionId = gen2.streamSessionId;
    assert.equal((await replaced.next()).done, true);
    const imgGen2 = await imageService.read('tok-manager-a', siteA, camAssigned);
    assert.equal(imgGen2.frame.sessionId, gen2.streamSessionId);
    assert.equal(new URL(upstreamResponder.calls[0]!.url).origin, 'http://127.0.0.1:62035');

    // A cold open has no confirmed predecessor and must not hide an outage.
    warmingResponses = 2;
    const cold = previewService.video('tok-manager-a', siteA, camAssigned);
    await assert.rejects(cold.next(), isHttpStatus(503));
    assert.equal(warmingResponses, 1);
    warmingResponses = 0;

    // A lease rotation must continue delivering frames on the open viewer.
    const viewer = previewService.video('tok-manager-a', siteA, camAssigned);
    assert.equal((await viewer.next()).value?.sessionId, gen2.streamSessionId);
    // EOF arrives during PREPARE, before the database transaction commits.
    const following = viewer.next();
    await new Promise((resolve) => setTimeout(resolve, 75));
    const renewalId = randomUUID();
    const renewed = await renewCameraWorkerGeneration(
      db,
      camAssigned,
      [camAssigned],
      60_000,
      undefined,
      gen2.workerGenerationId,
      renewalId,
      undefined,
      { ...assignment1, hostId: 'edge-a', sourceRevision: 2, activationCommandId: renewalId },
    );
    // ISSUE is committed while the AI host is still warming the replacement.
    warmingResponses = 2;
    upstreamResponder.generationHeader = renewed.workerGenerationId;
    upstreamResponder.sessionId = renewed.streamSessionId;
    assert.equal((await following).value?.sessionId, renewed.streamSessionId);
    assert.equal(warmingResponses, 0);
    // A second approved lease can replace a warming successor before its retry.
    const rotate = async (previous: string) => {
      const command = randomUUID();
      return renewCameraWorkerGeneration(
        db,
        camAssigned,
        [camAssigned],
        60_000,
        undefined,
        previous,
        command,
        undefined,
        { ...assignment1, hostId: 'edge-a', sourceRevision: 2, activationCommandId: command },
      );
    };
    const warming = await rotate(renewed.workerGenerationId);
    upstreamResponder.generationHeader = warming.workerGenerationId;
    upstreamResponder.sessionId = warming.streamSessionId;
    duringWarmup = async () => {
      duringWarmup = undefined;
      const latest = await rotate(warming.workerGenerationId);
      upstreamResponder.generationHeader = latest.workerGenerationId;
      upstreamResponder.sessionId = latest.streamSessionId;
    };
    warmingResponses = 1;
    const afterWarmup = await viewer.next();
    assert.equal(warmingResponses, 0);
    assert.notEqual(upstreamResponder.sessionId, warming.streamSessionId);
    assert.equal(afterWarmup.value?.sessionId, upstreamResponder.sessionId);
    // Both viewers follow the same lease. Revoking one during the next
    // warmup must not leak a replacement frame or interrupt the other.
    const safety = previewService.video('tok-safety-a', siteA, camAssigned);
    const safetyFirst = await safety.next();
    assert.equal(safetyFirst.value?.sessionId, afterWarmup.value?.sessionId);
    const shared = await rotate(upstreamResponder.generationHeader!);
    upstreamResponder.generationHeader = shared.workerGenerationId;
    upstreamResponder.sessionId = shared.streamSessionId;
    const [managerFrame, safetyFrame] = await Promise.all([viewer.next(), safety.next()]);
    assert.equal(managerFrame.value?.sessionId, shared.streamSessionId);
    assert.equal(safetyFrame.value?.sessionId, shared.streamSessionId);
    const retiring = await rotate(shared.workerGenerationId);
    upstreamResponder.generationHeader = retiring.workerGenerationId;
    upstreamResponder.sessionId = retiring.streamSessionId;
    duringWarmup = async () => {
      duringWarmup = undefined;
      safetyAssigned = false;
      const replacement = await rotate(retiring.workerGenerationId);
      upstreamResponder.generationHeader = replacement.workerGenerationId;
      upstreamResponder.sessionId = replacement.streamSessionId;
    };
    upstreamResponder.calls.length = 0;
    warmingResponses = 1;
    await assert.rejects(safety.next(), isHttpStatus(403));
    assert.equal(warmingResponses, 0);
    assert.equal(upstreamResponder.calls.length, 1);
    assert.equal((await viewer.next()).value?.sessionId, upstreamResponder.sessionId);
    const fresh = previewService.video('tok-manager-a', siteA, camAssigned);
    assert.equal((await fresh.next()).value?.sessionId, upstreamResponder.sessionId);
    await fresh.return(undefined);
    await viewer.return(undefined);

    // 5. Expired assignment never falls back to stale static 8090.
    const cmdShort = randomUUID();
    const shortGen = await renewCameraWorkerGeneration(
      db,
      camAssigned,
      [camAssigned],
      1000,
      undefined,
      upstreamResponder.generationHeader,
      cmdShort,
      undefined,
      {
        ...assignment1,
        hostId: 'edge-other',
        sourceRevision: 3,
        activationCommandId: cmdShort,
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 1100));
    upstreamResponder.calls.length = 0;
    upstreamResponder.generationHeader = shortGen.workerGenerationId;
    upstreamResponder.sessionId = shortGen.streamSessionId;
    assert.deepEqual(
      await resolveCameraUpstreamSource(config, db, siteA, camAssigned, extAssigned),
      { kind: 'ASSIGNED_UNAVAILABLE' },
    );
    await assert.rejects(imageService.read('tok-manager-a', siteA, camAssigned), isHttpStatus(503));
    await assert.rejects(
      previewService.read('tok-manager-a', siteA, camAssigned),
      isHttpStatus(503),
    );
    await assert.rejects(
      previewService.video('tok-manager-a', siteA, camAssigned).next(),
      isHttpStatus(503),
    );
    assert.equal(upstreamResponder.calls.length, 0);

    // 6. Revoked assignment never falls back to stale static 8090.
    const genRevoked = await bootstrapCameraWorkerGeneration(
      db,
      camRevoked,
      [camRevoked],
      60_000,
      undefined,
      { ...assignment1, activationCommandId: randomUUID() },
    );
    await revokeCameraWorkerGeneration(db, camRevoked, [camRevoked], genRevoked.workerGenerationId);
    upstreamResponder.calls.length = 0;
    assert.deepEqual(await resolveCameraUpstreamSource(config, db, siteA, camRevoked, extRevoked), {
      kind: 'ASSIGNED_UNAVAILABLE',
    });
    await assert.rejects(imageService.read('tok-manager-a', siteA, camRevoked), isHttpStatus(503));
    await assert.rejects(
      previewService.read('tok-manager-a', siteA, camRevoked),
      isHttpStatus(503),
    );
    assert.equal(upstreamResponder.calls.length, 0);

    // 7. Browser-reader generation remains non-physical (NONE) and keeps browser uplink first path.
    envState.BROWSER_CAMERA_UPLINK_ENABLED = true;
    const lease = await uplink.start('tok-manager-a', siteA, camBrowser, {
      clientSessionId: 'tab-pg',
    });
    await uplink.uploadFrame(
      'tok-manager-a',
      siteA,
      camBrowser,
      {
        contentType: 'image/jpeg',
        leaseId: lease.leaseId,
        sequence: '1',
        capturedAt: new Date().toISOString(),
        width: '640',
        height: '480',
      },
      JPEG,
    );
    const readerSecret = 'B'.repeat(43);
    assert.equal(
      await uplink.claimBrowserFrameReader(siteA, camBrowser, lease.leaseId, readerSecret),
      true,
    );
    await bootstrapBrowserWorkerGeneration(db, camBrowser, [camBrowser], 60_000, {
      siteId: siteA,
      leaseId: lease.leaseId,
      readerSecret,
    });
    assert.deepEqual(
      await resolveAssignedPhysicalPreviewSourceState(config, db, siteA, camBrowser, extBrowser),
      { status: 'NONE' },
    );
    assert.deepEqual(await resolveCameraUpstreamSource(config, db, siteA, camBrowser, extBrowser), {
      kind: 'NONE',
    });

    upstreamResponder.calls.length = 0;
    const browserImg = await imageService.read('tok-manager-a', siteA, camBrowser);
    const browserPreview = await previewService.read('tok-manager-a', siteA, camBrowser);
    assert.equal(browserImg.frame.sessionId, lease.leaseId);
    assert.equal(browserPreview.frame.sessionId, lease.leaseId);
    const abort = new AbortController();
    const browserStream = previewService.video('tok-manager-a', siteA, camBrowser, abort.signal);
    const browserFrame = await browserStream.next();
    assert.equal(browserFrame.done, false);
    assert.equal(browserFrame.value?.sessionId, lease.leaseId);
    abort.abort();
    await browserStream.return(undefined);
    assert.equal(upstreamResponder.calls.length, 0);
  } finally {
    await owned.dispose();
  }
});
