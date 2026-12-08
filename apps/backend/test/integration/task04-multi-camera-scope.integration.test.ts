import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import {
  parseCameraPreviewResponse,
  parseCameraConfigurationImageResponse,
  parseSafetyFrameInboxPage,
  type CameraRegionConfiguration,
} from '@smartsite/contracts';
import { parseCameraMediaFrame } from '@smartsite/contracts/camera-preview';
import { AuthClientType } from '../../src/database/entities/auth-session.entity.js';
import { CameraEntity } from '../../src/database/entities/camera.entity.js';
import { ZoneRestrictionPolicy, ZoneType } from '../../src/database/entities/enums.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { configureApplication } from '../../src/configure-app.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { hashPassword } from '../../src/modules/auth/password.js';
import { CameraBrowserUplinkService } from '../../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraBrowserWorkerRuntime } from '../../src/modules/cameras/camera-browser-worker-runtime.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { recordCameraConfigurationBundle } from '../../src/modules/cameras/camera-configuration-bundles.js';
import {
  bootstrapBrowserWorkerGeneration,
  bootstrapCameraWorkerGeneration,
  revokeCameraWorkerGeneration,
  type PhysicalSourceAssignment,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { createLoggerParams } from '../../src/observability/logger.js';
import { createTestConfig } from '../support/config.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

const FIVE_PPE = ['HARD_HAT', 'SAFETY_VEST', 'GLOVES', 'BOOTS', 'GOGGLES'] as const;
const PROFILE_HASH = 'a'.repeat(64);
const ROUTE_EPOCH = '00000000-0000-4000-8000-000000000001';
const TEST_PASSWORD = 'Synthetic_multi_cam_pw_123';

interface SyntheticFrameImage {
  bytes: Buffer;
  sha256: string;
  dataUrl: string;
}

async function createDistinctSyntheticJpeg(
  primaryColor: string,
  accentColor: string,
): Promise<SyntheticFrameImage> {
  const bytes = await sharp({
    create: { width: 120, height: 80, channels: 3, background: '#1e293b' },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="26" height="46"><rect width="26" height="46" fill="${primaryColor}"/></svg>`,
        ),
        left: 16,
        top: 16,
      },
      {
        input: Buffer.from(
          `<svg width="26" height="46"><rect width="26" height="46" fill="${accentColor}"/></svg>`,
        ),
        left: 70,
        top: 16,
      },
    ])
    .jpeg()
    .toBuffer();
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`,
  };
}

async function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const settle = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500);
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}

interface LoopbackAiHost {
  origin: string;
  calls: Array<{
    pathname: string;
    cameraIdHeader: string | null;
    cameraExternalId: string | null;
  }>;
  close: () => Promise<void>;
}

async function startLoopbackSyntheticAiHost(params: {
  serviceToken: string;
  expectedCameraId: { value: string };
  expectedExternalId: { value: string };
  expectedGenerationId: { value: string };
  expectedSessionId: { value: string };
  image: SyntheticFrameImage;
}): Promise<LoopbackAiHost> {
  const calls: LoopbackAiHost['calls'] = [];
  let seq = 1;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const authHeader = req.headers.authorization;
    const cameraIdHeader =
      typeof req.headers['x-smartsite-camera-id'] === 'string'
        ? req.headers['x-smartsite-camera-id']
        : null;
    const cameraExternalId = url.searchParams.get('cameraExternalId');
    calls.push({ pathname: url.pathname, cameraIdHeader, cameraExternalId });
    if (
      authHeader !== `Bearer ${params.serviceToken}` ||
      cameraIdHeader !== params.expectedCameraId.value ||
      cameraExternalId !== params.expectedExternalId.value
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    const capturedAt = new Date(Date.now() - 40).toISOString();
    const currentSeq = String(seq++);
    if (url.pathname === '/v1/realtime/configuration-image') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-smartsite-worker-generation': params.expectedGenerationId.value,
      });
      res.end(
        JSON.stringify({
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          frame: {
            cameraExternalId: params.expectedExternalId.value,
            sessionId: params.expectedSessionId.value,
            sequenceNumber: currentSeq,
            capturedAt,
            width: 120,
            height: 80,
            imageDataUrl: params.image.dataUrl,
            imageSha256: params.image.sha256,
          },
        }),
      );
      return;
    }
    if (url.pathname === '/v1/realtime/preview/latest') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-smartsite-worker-generation': params.expectedGenerationId.value,
      });
      res.end(
        JSON.stringify({
          sourceKind: 'LIVE',
          frame: {
            type: 'frame',
            previewVersion: 1,
            cameraExternalId: params.expectedExternalId.value,
            sessionId: params.expectedSessionId.value,
            sequenceNumber: currentSeq,
            capturedAt,
            width: 120,
            height: 80,
            imageDataUrl: params.image.dataUrl,
            detections: [],
            zoneDetections: [],
            zonePolygons: [],
          },
        }),
      );
      return;
    }
    if (url.pathname === '/v1/realtime/video-stream') {
      res.writeHead(200, {
        'content-type': 'application/x-ndjson',
        'x-smartsite-worker-generation': params.expectedGenerationId.value,
      });
      res.end(
        JSON.stringify({
          type: 'media-frame',
          mediaVersion: 1,
          cameraExternalId: params.expectedExternalId.value,
          sessionId: params.expectedSessionId.value,
          sequenceNumber: currentSeq,
          capturedAt,
          width: 120,
          height: 80,
          imageDataUrl: params.image.dataUrl,
        }) + '\n',
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface RealCameraFixture {
  siteId: string;
  cameraId: string;
  externalId: string;
  generationId: string;
  streamSessionId: string;
  secret: string;
  regionId: string;
  bundleSha256: string;
  receiptCommandId: string;
}

async function applyTrackedV17Profile(schema: string) {
  const ds = new DataSource(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl(), DATABASE_TIMEOUT_MS: 2000 },
      { profile: 'tracked-v17-identification-ppe', schema },
    ),
  );
  await ds.initialize();
  try {
    await ds.runMigrations();
  } finally {
    await ds.destroy();
  }
}

async function seedCameraAndRegion(params: {
  db: DataSource;
  siteId: string;
  issuerId: string;
  externalId: string;
  code: string;
  name: string;
}) {
  const cameraId = randomUUID();
  const zones = new ZoneConfigurationService(params.db, new SiteConfigurationService(params.db));
  await params.db.query(
    "INSERT INTO camera(type,status,id,site_id,external_id,code,name) VALUES('ZONE','ACTIVE',$1,$2,$3,$4,$5)",
    [cameraId, params.siteId, params.externalId, params.code, params.name],
  );
  const zone = await zones.create(params.siteId, {
    name: `Zone ${params.code}`,
    type: ZoneType.STANDARD,
    restrictionPolicy: ZoneRestrictionPolicy.NONE,
    requiredPpe: [...FIVE_PPE],
  });
  const regionId = randomUUID();
  const polygon: CameraRegionConfiguration['regions'][number]['polygon'] = {
    coordinates: [
      [0.05, 0.05],
      [0.95, 0.05],
      [0.95, 0.95],
      [0.05, 0.95],
    ],
  };
  await params.db.query(
    'INSERT INTO camera_observation_region(site_id,id,camera_id,zone_id,polygon) VALUES($1,$2,$3,$4,$5::jsonb)',
    [params.siteId, regionId, cameraId, zone.id, JSON.stringify(polygon)],
  );
  await params.db.transaction(async (tx) =>
    zones.markLinked(tx, await zones.lockForRegion(tx, params.siteId, zone.id)),
  );
  return { cameraId, zoneId: zone.id, regionId, polygon, zones };
}

async function finalizeCameraV2Fixture(params: {
  baseUrl: string;
  db: DataSource;
  siteId: string;
  cameraId: string;
  externalId: string;
  issuerId: string;
  managerToken: string;
  regionId: string;
  zoneId: string;
  polygon: CameraRegionConfiguration['regions'][number]['polygon'];
  zones: ZoneConfigurationService;
  generation: { workerGenerationId: string; streamSessionId: string; secret: string };
  assigned?: { hosts: readonly { id: string; siteIds: readonly string[] }[] };
}): Promise<RealCameraFixture> {
  await params.db.query(
    `INSERT INTO camera_view_revision(camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
     VALUES($1,1,$2,$3,'LIVE',120,80,'UNCONFIRMED',true,clock_timestamp())`,
    [params.cameraId, params.siteId, params.generation.streamSessionId],
  );
  const referenceId = randomUUID();
  await params.db.query(
    `WITH moment AS (SELECT clock_timestamp() AS at)
     INSERT INTO camera_configuration_reference(id,camera_id,view_revision,site_id,session_id,source_kind,width,height,image_sha256,configuration_version,captured_at,issued_at,expires_at,issued_by_user_id)
     SELECT $1,$2,1,$3,$4,'LIVE',120,80,$5,1,at,at,at+INTERVAL '1 minute',$6 FROM moment`,
    [
      referenceId,
      params.cameraId,
      params.siteId,
      params.generation.streamSessionId,
      PROFILE_HASH,
      params.issuerId,
    ],
  );
  await params.db.query(
    `INSERT INTO camera_region_geometry_revision(region_id,geometry_version,camera_id,zone_id,configuration_version,coordinate_space,polygon,is_active,is_cutover_baseline,reference_id,view_revision,confirmed_by_user_id,confirmed_at,recorded_at)
     VALUES($1,1,$2,$3,1,'NORMALIZED_0_1',$4::jsonb,true,false,$5,1,$6,clock_timestamp(),clock_timestamp())`,
    [
      params.regionId,
      params.cameraId,
      params.zoneId,
      JSON.stringify(params.polygon),
      referenceId,
      params.issuerId,
    ],
  );
  const regionsPayload: CameraRegionConfiguration['regions'] = [
    {
      regionId: params.regionId,
      geometryVersion: 1,
      coordinateSpace: 'NORMALIZED_0_1',
      polygon: params.polygon,
    },
  ];
  await params.db.transaction(async (tx) => {
    await recordCameraConfigurationBundle(
      tx,
      await tx.getRepository(CameraEntity).findOneByOrFail({ id: params.cameraId }),
      {
        schemaVersion: '1.0.0',
        configurationVersion: 1,
        cameraExternalId: params.externalId,
        regions: regionsPayload,
      },
      params.zones,
    );
  });
  const [bundleV1] = await params.db.query<Array<{ bundle_sha256: string }>>(
    'SELECT bundle_sha256 FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=1',
    [params.cameraId],
  );
  assert.ok(bundleV1);
  const assignedAck = params.assigned
    ? {
        credential: {
          siteId: params.siteId,
          cameraId: params.cameraId,
          generationId: params.generation.workerGenerationId,
          streamSessionId: params.generation.streamSessionId,
          secret: params.generation.secret,
        },
        hosts: params.assigned.hosts,
      }
    : undefined;
  await recordCameraConfigurationAcknowledgement(
    params.db,
    params.cameraId,
    params.generation.secret,
    {
      commandId: randomUUID(),
      workerGenerationId: params.generation.workerGenerationId,
      streamSessionId: params.generation.streamSessionId,
      configurationVersion: 1,
      bundleSha256: bundleV1.bundle_sha256,
      viewRevision: 1,
      outcome: 'LOADED',
    },
    assignedAck,
  );
  const initRes = await fetch(
    `${params.baseUrl}/api/v1/sites/${params.siteId}/cameras/${params.cameraId}/ppe-policy/initialize`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${params.managerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        commandId: randomUUID(),
        expectedConfigurationVersion: 1,
        policy: { mode: 'EXPLICIT', requiredPpe: [...FIVE_PPE] },
        regionPolicies: [{ regionId: params.regionId, policy: { mode: 'INHERIT' } }],
      }),
    },
  );
  assert.equal(initRes.status, 201, await initRes.clone().text());
  const [bundleV2] = await params.db.query<Array<{ bundle_sha256: string }>>(
    'SELECT bundle_sha256 FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=2',
    [params.cameraId],
  );
  assert.ok(bundleV2);
  const receiptCommandId = randomUUID();
  await recordCameraConfigurationAcknowledgement(
    params.db,
    params.cameraId,
    params.generation.secret,
    {
      commandId: receiptCommandId,
      workerGenerationId: params.generation.workerGenerationId,
      streamSessionId: params.generation.streamSessionId,
      configurationVersion: 2,
      bundleSha256: bundleV2.bundle_sha256,
      viewRevision: 1,
      outcome: 'LOADED',
    },
    assignedAck,
  );
  return {
    siteId: params.siteId,
    cameraId: params.cameraId,
    externalId: params.externalId,
    generationId: params.generation.workerGenerationId,
    streamSessionId: params.generation.streamSessionId,
    secret: params.generation.secret,
    regionId: params.regionId,
    bundleSha256: bundleV2.bundle_sha256,
    receiptCommandId,
  };
}

async function submitAndSealSinglePersonViolation(params: {
  baseUrl: string;
  serviceToken: string;
  fixture: RealCameraFixture;
  image: SyntheticFrameImage;
}) {
  const aiBase = `${params.baseUrl}/api/v1/integrations/ai`;
  const frameId = randomUUID();
  const eventId = randomUUID();
  const segmentId = randomUUID();
  const event = {
    schemaVersion: '1.7.0',
    eventId,
    cameraExternalId: params.fixture.externalId,
    streamSessionId: params.fixture.streamSessionId,
    capturedAt: new Date(Date.now() - 50).toISOString(),
    frameDimensions: { width: 120, height: 80 },
    framePartition: { frameId, sequenceNumber: '0', partIndex: 0, partCount: 1 },
    observations: [
      {
        type: 'PERSON',
        trackId: 1,
        boundingBox: { coordinateSpace: 'NORMALIZED_0_1', x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.9 },
      },
      {
        type: 'PPE',
        trackId: 1,
        ppeItem: 'HARD_HAT',
        status: 'MISSING',
        regionId: params.fixture.regionId,
        geometryVersion: 1,
      },
    ],
    evidence: [
      {
        kind: 'FRAME',
        uri: `local://evidence/${params.fixture.streamSessionId}/0/${eventId}.jpg`,
        sha256: params.image.sha256,
      },
    ],
    continuity: {
      schemaVersion: '1.0.0',
      profileSha256: PROFILE_HASH,
      coverage: { status: 'COMPLETE' },
      subjects: [
        {
          personObservationIndex: 0,
          segmentId,
          link: { kind: 'START', reason: 'INITIAL' },
        },
      ],
      retiredSegments: [],
    },
  };
  const context = {
    schemaVersion: '1.0.0',
    cameraId: params.fixture.cameraId,
    workerGenerationId: params.fixture.generationId,
    streamSessionId: params.fixture.streamSessionId,
    configurationVersion: 2,
    bundleSha256: params.fixture.bundleSha256,
    viewRevision: 1,
    receiptCommandId: params.fixture.receiptCommandId,
    sourceKind: 'LIVE' as const,
  };
  const form = new FormData();
  form.append('schemaVersion', '1.0.0');
  form.append('event', JSON.stringify(event));
  form.append('context', JSON.stringify(context));
  form.append(
    'frame',
    new Blob([new Uint8Array(params.image.bytes)], { type: 'image/jpeg' }),
    'f.jpg',
  );
  const uploaded = await fetch(`${aiBase}/tracked-parts/evidence`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.serviceToken}`,
      'x-worker-generation-secret': params.fixture.secret,
    },
    body: form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());

  const submitted = await fetch(`${aiBase}/tracked-parts`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.serviceToken}`,
      'x-worker-generation-secret': params.fixture.secret,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ schemaVersion: '1.0.0', event, context }),
  });
  assert.equal(submitted.status, 200, await submitted.clone().text());

  const resultUrl =
    `${aiBase}/cameras/${params.fixture.cameraId}` +
    `/generations/${params.fixture.generationId}` +
    `/sessions/${params.fixture.streamSessionId}` +
    `/tracked-frames/${frameId}/result`;
  for (let attempt = 0; attempt < 80; attempt++) {
    const res = await fetch(resultUrl, {
      headers: {
        authorization: `Bearer ${params.serviceToken}`,
        'x-worker-generation-secret': params.fixture.secret,
      },
    });
    if (res.status === 200) {
      const body = (await res.json()) as { kind: string };
      assert.equal(body.kind, 'ADMITTED_TRACKED_FRAME');
      return { frameId, eventId, segmentId };
    }
    assert.equal(res.status, 404, await res.clone().text());
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`Timed out sealing tracked frame for camera ${params.fixture.cameraId}`);
}

test('Real PostgreSQL 5433 multi-camera scope (two browser camera IDs + one RTSP assigned LIVE camera): preview/routing, no webcam substitution, grouped notification camera filters, and cross-site/revocation denials', async (t) => {
  if (!process.env.TEST_DATABASE_URL || !(await isPortListening(5433))) {
    t.skip('PostgreSQL 5433 unavailable or TEST_DATABASE_URL unset — real PG integration skipped');
    return;
  }

  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const storageRoot = await mkdtemp(join(tmpdir(), 'smartsite-task04-multicam-'));
  const serviceToken = 'synthetic-task04-multi-cam-service-token-32b';

  const imgBrowser1 = await createDistinctSyntheticJpeg('#e11d48', '#facc15');
  const imgBrowser2 = await createDistinctSyntheticJpeg('#2563eb', '#22c55e');
  const imgRtsp = await createDistinctSyntheticJpeg('#16a34a', '#f97316');
  const imgSiteB = await createDistinctSyntheticJpeg('#9333ea', '#38bdf8');

  // Pre-allocate identities so loopback synthetic AI hosts validate exact camera IDs & secrets.
  const camBrowser2IdRef = { value: '' };
  const camBrowser2ExtRef = { value: '' };
  const camBrowser2GenRef = { value: '' };
  const camBrowser2SessRef = { value: '' };
  const camRtspIdRef = { value: '' };
  const camRtspExtRef = { value: '' };
  const camRtspGenRef = { value: '' };
  const camRtspSessRef = { value: '' };

  let hostBrowser2: LoopbackAiHost | undefined;
  let hostRtsp: LoopbackAiHost | undefined;
  let app: NestExpressApplication | undefined;
  const savedEnv = new Map<string, string | undefined>();

  try {
    await owned.initialize();
    await applyTrackedV17Profile(db.driver.schema!);

    const siteA = randomUUID();
    const siteB = randomUUID();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Task04 MultiCam Site A'),($2,$2::uuid::text,'Task04 MultiCam Site B')",
      [siteA, siteB],
    );
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const seedUser = async (role: 'SITE_MANAGER' | 'SAFETY_OFFICER', siteId: string) => {
      const id = randomUUID();
      const username = `${role.toLowerCase()}-${id.slice(0, 8)}`;
      await db.query(
        'INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$2,$3,$4,true,false)',
        [id, username, `Synthetic ${role}`, passwordHash],
      );
      await db.query(
        'INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,$4)',
        [randomUUID(), id, siteId, role],
      );
      return { id, username };
    };
    const managerA = await seedUser('SITE_MANAGER', siteA);
    const officerA = await seedUser('SAFETY_OFFICER', siteA);
    const managerB = await seedUser('SITE_MANAGER', siteB);
    const officerB = await seedUser('SAFETY_OFFICER', siteB);

    const extBrowser1 = `browser-direct-${randomUUID().slice(0, 8)}`;
    const extBrowser2 = `browser-host-${randomUUID().slice(0, 8)}`;
    const extRtsp = `rtsp-assigned-${randomUUID().slice(0, 8)}`;
    const extSiteB = `rtsp-siteb-${randomUUID().slice(0, 8)}`;

    const cam1Seed = await seedCameraAndRegion({
      db,
      siteId: siteA,
      issuerId: managerA.id,
      externalId: extBrowser1,
      code: 'CAM-BR-1',
      name: 'Direct Browser Camera 1',
    });
    const cam2Seed = await seedCameraAndRegion({
      db,
      siteId: siteA,
      issuerId: managerA.id,
      externalId: extBrowser2,
      code: 'CAM-BR-2',
      name: 'Assigned Browser Camera 2',
    });
    const camRtspSeed = await seedCameraAndRegion({
      db,
      siteId: siteA,
      issuerId: managerA.id,
      externalId: extRtsp,
      code: 'CAM-RTSP-1',
      name: 'Assigned RTSP Camera 1',
    });
    const camSiteBSeed = await seedCameraAndRegion({
      db,
      siteId: siteB,
      issuerId: managerB.id,
      externalId: extSiteB,
      code: 'CAM-B-1',
      name: 'Site B RTSP Camera',
    });

    camBrowser2IdRef.value = cam2Seed.cameraId;
    camBrowser2ExtRef.value = extBrowser2;
    camRtspIdRef.value = camRtspSeed.cameraId;
    camRtspExtRef.value = extRtsp;

    // Spin up two isolated loopback servers acting ONLY for their respective assigned host IDs.
    const serverBrowser2 = await startLoopbackSyntheticAiHost({
      serviceToken,
      expectedCameraId: camBrowser2IdRef,
      expectedExternalId: camBrowser2ExtRef,
      expectedGenerationId: camBrowser2GenRef,
      expectedSessionId: camBrowser2SessRef,
      image: imgBrowser2,
    });
    hostBrowser2 = serverBrowser2;

    const serverRtsp = await startLoopbackSyntheticAiHost({
      serviceToken,
      expectedCameraId: camRtspIdRef,
      expectedExternalId: camRtspExtRef,
      expectedGenerationId: camRtspGenRef,
      expectedSessionId: camRtspSessRef,
      image: imgRtsp,
    });
    hostRtsp = serverRtsp;

    const hostsConfig = [
      {
        id: 'edge-browser-a',
        label: 'Site A Browser Host',
        siteIds: [siteA],
        origin: serverBrowser2.origin,
      },
      { id: 'edge-rtsp-a', label: 'Site A RTSP Host', siteIds: [siteA], origin: serverRtsp.origin },
      {
        id: 'edge-rtsp-b',
        label: 'Site B RTSP Host',
        siteIds: [siteB],
        origin: 'http://127.0.0.1:62199',
      },
    ];
    const env: Record<string, string> = {
      LOG_FORMAT: 'json',
      EVIDENCE_LOCAL_ROOT: storageRoot,
      STORAGE_LOCAL_ROOT: storageRoot,
      SAFETY_IDENTIFICATION_ENABLED: 'true',
      SMARTSITE_AI_SERVICE_TOKEN: serviceToken,
      // Only direct browser camera 1 uses static AI_CONFIGURATION_CAMERA_IDS; camBrowser2, camRtsp, and camSiteB authenticate strictly by assigned host scope.
      AI_CONFIGURATION_CAMERA_IDS: cam1Seed.cameraId,
      BROWSER_CAMERA_UPLINK_ENABLED: 'true',
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: 'true',
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify(hostsConfig),
      SMARTSITE_AI_PREVIEW_SOURCES: JSON.stringify({
        [extRtsp]: 'http://127.0.0.1:8099',
      }),
      DATABASE_URL: resolveTestDatabaseUrl(),
      DATABASE_SCHEMA: db.driver.schema!,
      SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v17-identification-ppe',
      AI_TRACKED_FRAME_RUNTIME_ENABLED: 'true',
      AI_EVIDENCE_OBJECT_STORAGE_ENABLED: 'true',
      AI_TRACKED_FRAME_RUNTIME_POLICY: JSON.stringify({
        profile: {
          wireVersion: '1.7.0',
          routeEpoch: ROUTE_EPOCH,
          profileSha256: PROFILE_HASH,
          allowedCameraIds: [cam1Seed.cameraId],
          clockToleranceMs: 10000,
        },
        pending: {
          pendingTtlMs: 30000,
          maxPendingFrames: 16,
          maxPendingParts: 32,
          maxPendingPayloadBytes: 250000,
        },
        heads: {
          firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
          maxCaptureGapMs: 10000,
          maxSourceSequenceGap: '2',
          maxSegmentRows: 32,
        },
        recovery: { intervalMs: 25, maxFramesPerCamera: 8 },
        maxRecipients: 8,
      }),
    };
    for (const [k, v] of Object.entries(env)) {
      savedEnv.set(k, process.env[k]);
      process.env[k] = v;
    }

    const { AppModule } = await import(
      new URL(`../../src/app.module.js?task04-multicam=${Date.now()}`, import.meta.url).href
    );
    const config = createTestConfig(env);
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(PARAMS_PROVIDER_TOKEN)
      .useValue(createLoggerParams(config, { write: () => undefined }))
      // This routing fixture owns its generations; dispatch has separate lifecycle tests.
      .overrideProvider(CameraBrowserWorkerRuntime)
      .useValue({
        async progressCamera() {},
        async settleStoppedCamera() {},
      } satisfies Pick<CameraBrowserWorkerRuntime, 'progressCamera' | 'settleStoppedCamera'>)
      .compile();
    app = mod.createNestApplication<NestExpressApplication>({
      bufferLogs: true,
      bodyParser: false,
    });
    await configureApplication(app);
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();
    const runtimeDb = mod.get(DataSource);
    const authSvc = mod.get(AuthService);
    const uplinkSvc = mod.get(CameraBrowserUplinkService);

    // Distinct WEB sessions for managerA (session 1 -> camBrowser1, session 2 -> camBrowser2), plus Site Officers & managerB.
    const mA1 = await authSvc.login(managerA.username, TEST_PASSWORD, AuthClientType.WEB);
    const mA2 = await authSvc.login(managerA.username, TEST_PASSWORD, AuthClientType.WEB);
    const oA = await authSvc.login(officerA.username, TEST_PASSWORD, AuthClientType.WEB);
    const mB = await authSvc.login(managerB.username, TEST_PASSWORD, AuthClientType.WEB);
    const oB = await authSvc.login(officerB.username, TEST_PASSWORD, AuthClientType.WEB);
    const oAHeaders = { authorization: `Bearer ${oA.accessToken}` };
    const oBHeaders = { authorization: `Bearer ${oB.accessToken}` };

    const startAndUploadBrowser = async (
      siteId: string,
      cameraId: string,
      token: string,
      clientSessionId: string,
      img: SyntheticFrameImage,
    ) => {
      const startRes = await fetch(
        `${baseUrl}/api/v1/sites/${siteId}/cameras/${cameraId}/browser-uplink/start`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ clientSessionId }),
        },
      );
      assert.equal(startRes.status, 200, await startRes.clone().text());
      const { leaseId } = (await startRes.json()) as { leaseId: string };
      const upRes = await fetch(
        `${baseUrl}/api/v1/sites/${siteId}/cameras/${cameraId}/browser-uplink/frames`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'image/jpeg',
            'x-uplink-lease-id': leaseId,
            'x-uplink-sequence': '1',
            'x-uplink-captured-at': new Date().toISOString(),
            'x-uplink-width': '120',
            'x-uplink-height': '80',
          },
          body: new Uint8Array(img.bytes),
        },
      );
      assert.equal(upRes.status, 200, await upRes.clone().text());
      return leaseId;
    };

    const uploadBrowserSeq2 = async (
      siteId: string,
      cameraId: string,
      token: string,
      leaseId: string,
      img: SyntheticFrameImage,
    ) => {
      const res = await fetch(
        `${baseUrl}/api/v1/sites/${siteId}/cameras/${cameraId}/browser-uplink/frames`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'image/jpeg',
            'x-uplink-lease-id': leaseId,
            'x-uplink-sequence': '2',
            'x-uplink-captured-at': new Date().toISOString(),
            'x-uplink-width': '120',
            'x-uplink-height': '80',
          },
          body: new Uint8Array(img.bytes),
        },
      );
      assert.equal(res.status, 200, await res.clone().text());
    };

    // Provision camBrowser1 (direct browser uplink) & camBrowser2 (browser host 'edge-browser-a').
    const lease1 = await startAndUploadBrowser(
      siteA,
      cam1Seed.cameraId,
      mA1.accessToken,
      'tab-br-1',
      imgBrowser1,
    );
    const readerSecret1 = randomBytes(32).toString('base64url');
    assert.equal(
      await uplinkSvc.claimBrowserFrameReader(siteA, cam1Seed.cameraId, lease1, readerSecret1),
      true,
    );
    const genBrowser1 = await bootstrapBrowserWorkerGeneration(
      runtimeDb,
      cam1Seed.cameraId,
      [cam1Seed.cameraId],
      120_000,
      {
        siteId: siteA,
        leaseId: lease1,
        readerSecret: readerSecret1,
      },
    );

    const lease2 = await startAndUploadBrowser(
      siteA,
      cam2Seed.cameraId,
      mA2.accessToken,
      'tab-br-2',
      imgBrowser2,
    );
    const readerSecret2 = randomBytes(32).toString('base64url');
    assert.equal(
      await uplinkSvc.claimBrowserFrameReader(
        siteA,
        cam2Seed.cameraId,
        lease2,
        readerSecret2,
        false,
        'edge-browser-a',
      ),
      true,
    );
    const genBrowser2 = await bootstrapBrowserWorkerGeneration(
      runtimeDb,
      cam2Seed.cameraId,
      [cam2Seed.cameraId],
      120_000,
      {
        siteId: siteA,
        leaseId: lease2,
        readerSecret: readerSecret2,
        hostId: 'edge-browser-a',
      },
    );
    camBrowser2GenRef.value = genBrowser2.workerGenerationId;
    camBrowser2SessRef.value = lease2;

    // Provision camRtsp (physical RTSP sourceKind='LIVE') and camSiteB.
    const rtspAssignment: PhysicalSourceAssignment = {
      hostId: 'edge-rtsp-a',
      sourceKind: 'LIVE',
      sourceRevision: 1,
      probeReceiptId: randomUUID(),
      activationCommandId: randomUUID(),
    };
    const genRtsp = await bootstrapCameraWorkerGeneration(
      runtimeDb,
      camRtspSeed.cameraId,
      [camRtspSeed.cameraId],
      120_000,
      undefined,
      rtspAssignment,
    );
    camRtspGenRef.value = genRtsp.workerGenerationId;
    camRtspSessRef.value = genRtsp.streamSessionId;

    const genSiteB = await bootstrapCameraWorkerGeneration(
      runtimeDb,
      camSiteBSeed.cameraId,
      [camSiteBSeed.cameraId],
      120_000,
      undefined,
      {
        hostId: 'edge-rtsp-b',
        sourceKind: 'LIVE',
        sourceRevision: 1,
        probeReceiptId: randomUUID(),
        activationCommandId: randomUUID(),
      },
    );

    const fxBrowser1 = await finalizeCameraV2Fixture({
      baseUrl,
      db: runtimeDb,
      siteId: siteA,
      cameraId: cam1Seed.cameraId,
      externalId: extBrowser1,
      issuerId: managerA.id,
      managerToken: mA1.accessToken,
      regionId: cam1Seed.regionId,
      zoneId: cam1Seed.zoneId,
      polygon: cam1Seed.polygon,
      zones: cam1Seed.zones,
      generation: genBrowser1,
    });
    const fxBrowser2 = await finalizeCameraV2Fixture({
      baseUrl,
      db: runtimeDb,
      siteId: siteA,
      cameraId: cam2Seed.cameraId,
      externalId: extBrowser2,
      issuerId: managerA.id,
      managerToken: mA1.accessToken,
      regionId: cam2Seed.regionId,
      zoneId: cam2Seed.zoneId,
      polygon: cam2Seed.polygon,
      zones: cam2Seed.zones,
      generation: genBrowser2,
      assigned: { hosts: hostsConfig },
    });
    const fxRtsp = await finalizeCameraV2Fixture({
      baseUrl,
      db: runtimeDb,
      siteId: siteA,
      cameraId: camRtspSeed.cameraId,
      externalId: extRtsp,
      issuerId: managerA.id,
      managerToken: mA1.accessToken,
      regionId: camRtspSeed.regionId,
      zoneId: camRtspSeed.zoneId,
      polygon: camRtspSeed.polygon,
      zones: camRtspSeed.zones,
      generation: genRtsp,
      assigned: { hosts: hostsConfig },
    });
    const fxSiteB = await finalizeCameraV2Fixture({
      baseUrl,
      db: runtimeDb,
      siteId: siteB,
      cameraId: camSiteBSeed.cameraId,
      externalId: extSiteB,
      issuerId: managerB.id,
      managerToken: mB.accessToken,
      regionId: camSiteBSeed.regionId,
      zoneId: camSiteBSeed.zoneId,
      polygon: camSiteBSeed.polygon,
      zones: camSiteBSeed.zones,
      generation: genSiteB,
      assigned: { hosts: hostsConfig },
    });

    // Verify PostgreSQL camera_worker_generation reflects actual sourceKind / host bindings.
    const genRows = await runtimeDb.query<
      Array<{
        cameraId: string;
        physicalHostId: string | null;
        physicalSourceKind: string | null;
        browserHostId: string | null;
      }>
    >(
      `SELECT camera_id AS "cameraId",
              to_jsonb(g)->>'physical_host_id' AS "physicalHostId",
              to_jsonb(g)->>'physical_source_kind' AS "physicalSourceKind",
              to_jsonb(g)->>'browser_host_id' AS "browserHostId"
       FROM camera_worker_generation g WHERE is_current = true`,
    );
    const byCam = new Map(genRows.map((r) => [r.cameraId, r]));
    assert.deepEqual(byCam.get(fxRtsp.cameraId), {
      cameraId: fxRtsp.cameraId,
      physicalHostId: 'edge-rtsp-a',
      physicalSourceKind: 'LIVE',
      browserHostId: null,
    });
    assert.deepEqual(byCam.get(fxBrowser2.cameraId), {
      cameraId: fxBrowser2.cameraId,
      physicalHostId: null,
      physicalSourceKind: null,
      browserHostId: 'edge-browser-a',
    });
    assert.deepEqual(byCam.get(fxBrowser1.cameraId), {
      cameraId: fxBrowser1.cameraId,
      physicalHostId: null,
      physicalSourceKind: null,
      browserHostId: null,
    });

    // Refresh browser frames + reader grants right before live preview/reader assertions.
    await uploadBrowserSeq2(siteA, fxBrowser1.cameraId, mA1.accessToken, lease1, imgBrowser1);
    await uploadBrowserSeq2(siteA, fxBrowser2.cameraId, mA2.accessToken, lease2, imgBrowser2);
    assert.equal(
      await uplinkSvc.claimBrowserFrameReader(siteA, fxBrowser1.cameraId, lease1, readerSecret1),
      true,
    );
    assert.equal(
      await uplinkSvc.claimBrowserFrameReader(
        siteA,
        fxBrowser2.cameraId,
        lease2,
        readerSecret2,
        false,
        'edge-browser-a',
      ),
      true,
    );

    // Confirm browser-frame-reader endpoint serves ONLY the addressed browser camera + secret without cross-camera leakage.
    const reader2Res = await fetch(
      `${baseUrl}/api/v1/integrations/ai/sites/${siteA}/cameras/${fxBrowser2.cameraId}/browser-uplink/${lease2}/frame?afterSequence=0`,
      {
        headers: {
          authorization: `Bearer ${serviceToken}`,
          'x-browser-frame-reader-secret': readerSecret2,
        },
      },
    );
    assert.equal(reader2Res.status, 200);
    const reader2Frame = parseCameraMediaFrame(await reader2Res.json());
    assert.equal(reader2Frame.cameraExternalId, extBrowser2);
    assert.equal(reader2Frame.sessionId, lease2);
    assert.equal(reader2Frame.imageDataUrl, imgBrowser2.dataUrl);

    // No webcam substitution on physical RTSP camera & no officer uplink write.
    const rtspStatusRes = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxRtsp.cameraId}/browser-uplink/status`,
      {
        headers: { authorization: `Bearer ${mA1.accessToken}` },
      },
    );
    assert.equal(rtspStatusRes.status, 200);
    assert.equal(((await rtspStatusRes.json()) as { supported: boolean }).supported, false);

    const rtspStartRes = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxRtsp.cameraId}/browser-uplink/start`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${mA1.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ clientSessionId: 'hijack-rtsp' }),
      },
    );
    assert.equal(rtspStartRes.status, 409);

    const officerStartRes = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser1.cameraId}/browser-uplink/start`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${oA.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ clientSessionId: 'officer-attempt' }),
      },
    );
    assert.equal(officerStartRes.status, 403);

    // The actual Nest configuration-image service must use the assigned RTSP
    // host, rather than the obsolete static origin or another browser webcam.
    const rtspConfigImage = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxRtsp.cameraId}/configuration-image`,
      { headers: { authorization: `Bearer ${mA1.accessToken}` } },
    );
    assert.equal(rtspConfigImage.status, 200, await rtspConfigImage.clone().text());
    const setupImage = parseCameraConfigurationImageResponse(await rtspConfigImage.json());
    assert.equal(setupImage.cameraId, fxRtsp.cameraId);
    assert.equal(setupImage.sourceKind, 'LIVE');
    assert.equal(setupImage.frame.sessionId, fxRtsp.streamSessionId);
    assert.equal(setupImage.frame.imageSha256, imgRtsp.sha256);

    // SafetyOfficer A lists preview-cameras + reads preview & video-stream for all 3 Site A cameras.
    const previewListRes = await fetch(`${baseUrl}/api/v1/sites/${siteA}/preview-cameras`, {
      headers: oAHeaders,
    });
    assert.equal(previewListRes.status, 200);
    const previewListBody = (await previewListRes.json()) as {
      total: number;
      items: Array<{ id: string; externalId: string; siteId: string }>;
    };
    assert.equal(previewListBody.total, 3);
    assert.deepEqual(
      previewListBody.items.map((c) => c.id).sort(),
      [fxBrowser1.cameraId, fxBrowser2.cameraId, fxRtsp.cameraId].sort(),
    );

    const readHttpVideoFirstFrame = async (url: string, headers: Record<string, string>) => {
      const controller = new AbortController();
      const res = await fetch(url, { headers, signal: controller.signal });
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (!buf.includes('\n')) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += decoder.decode(chunk.value, { stream: true });
        }
        const firstLine = buf.split('\n', 1)[0]!;
        return parseCameraMediaFrame(JSON.parse(firstLine));
      } finally {
        controller.abort();
        await reader.cancel().catch(() => {});
      }
    };

    serverBrowser2.calls.length = 0;
    serverRtsp.calls.length = 0;

    // 1) Browser camera 1 (direct PG uplink, zero upstream host HTTP calls).
    const prev1Res = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser1.cameraId}/preview`,
      { headers: oAHeaders },
    );
    assert.equal(prev1Res.status, 200, await prev1Res.clone().text());
    const httpPrev1 = parseCameraPreviewResponse(await prev1Res.json());
    assert.equal(httpPrev1.cameraId, fxBrowser1.cameraId);
    assert.equal(httpPrev1.cameraExternalId, extBrowser1);
    assert.equal(httpPrev1.frame.sessionId, lease1);
    assert.equal(httpPrev1.frame.imageDataUrl, imgBrowser1.dataUrl);
    const httpStream1 = await readHttpVideoFirstFrame(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser1.cameraId}/video-stream`,
      oAHeaders,
    );
    assert.equal(httpStream1.cameraExternalId, extBrowser1);
    assert.equal(httpStream1.sessionId, lease1);
    assert.equal(httpStream1.imageDataUrl, imgBrowser1.dataUrl);
    assert.equal(serverBrowser2.calls.length, 0);
    assert.equal(serverRtsp.calls.length, 0);

    // 2) Browser camera 2 (routed exclusively to edge-browser-a, never static 8098 or rtsp host).
    const prev2Res = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser2.cameraId}/preview`,
      { headers: oAHeaders },
    );
    assert.equal(prev2Res.status, 200, await prev2Res.clone().text());
    const httpPrev2 = parseCameraPreviewResponse(await prev2Res.json());
    assert.equal(httpPrev2.cameraId, fxBrowser2.cameraId);
    assert.equal(httpPrev2.cameraExternalId, extBrowser2);
    assert.equal(httpPrev2.frame.sessionId, lease2);
    assert.equal(httpPrev2.frame.imageDataUrl, imgBrowser2.dataUrl);
    const httpStream2 = await readHttpVideoFirstFrame(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser2.cameraId}/video-stream`,
      oAHeaders,
    );
    assert.equal(httpStream2.cameraExternalId, extBrowser2);
    assert.equal(httpStream2.imageDataUrl, imgBrowser2.dataUrl);
    assert.equal(serverBrowser2.calls.length, 2);
    assert.equal(serverRtsp.calls.length, 0);

    // 3) RTSP camera 1 (routed exclusively to edge-rtsp-a, never stale static 8099 or browser host).
    const prevRtspRes = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxRtsp.cameraId}/preview`,
      { headers: oAHeaders },
    );
    assert.equal(prevRtspRes.status, 200, await prevRtspRes.clone().text());
    const httpPrevRtsp = parseCameraPreviewResponse(await prevRtspRes.json());
    assert.equal(httpPrevRtsp.cameraId, fxRtsp.cameraId);
    assert.equal(httpPrevRtsp.cameraExternalId, extRtsp);
    assert.equal(httpPrevRtsp.frame.sessionId, fxRtsp.streamSessionId);
    assert.equal(httpPrevRtsp.frame.imageDataUrl, imgRtsp.dataUrl);
    const httpStreamRtsp = await readHttpVideoFirstFrame(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxRtsp.cameraId}/video-stream`,
      oAHeaders,
    );
    assert.equal(httpStreamRtsp.cameraExternalId, extRtsp);
    assert.equal(httpStreamRtsp.imageDataUrl, imgRtsp.dataUrl);
    assert.equal(serverRtsp.calls.length, 2);

    // Tracked PPE violation ingestion across all 3 Site A cameras + Site B camera -> grouped inbox camera filters.
    await submitAndSealSinglePersonViolation({
      baseUrl,
      serviceToken,
      fixture: fxBrowser1,
      image: imgBrowser1,
    });
    await submitAndSealSinglePersonViolation({
      baseUrl,
      serviceToken,
      fixture: fxBrowser2,
      image: imgBrowser2,
    });
    await submitAndSealSinglePersonViolation({
      baseUrl,
      serviceToken,
      fixture: fxRtsp,
      image: imgRtsp,
    });
    await submitAndSealSinglePersonViolation({
      baseUrl,
      serviceToken,
      fixture: fxSiteB,
      image: imgSiteB,
    });

    const allSiteAInbox = parseSafetyFrameInboxPage(
      await (
        await fetch(`${baseUrl}/api/v1/me/safety-episode-inbox/frames?siteId=${siteA}&limit=20`, {
          headers: oAHeaders,
        })
      ).json(),
    );
    assert.ok(allSiteAInbox);
    assert.equal(allSiteAInbox.total, 3);
    assert.equal(allSiteAInbox.unreadCount, 3);
    assert.deepEqual(
      allSiteAInbox.items.map((item) => item.cameraId).sort(),
      [fxBrowser1.cameraId, fxBrowser2.cameraId, fxRtsp.cameraId].sort(),
    );

    for (const [fx, expectedSha] of [
      [fxBrowser1, imgBrowser1.sha256],
      [fxBrowser2, imgBrowser2.sha256],
      [fxRtsp, imgRtsp.sha256],
    ] as const) {
      const filteredRes = await fetch(
        `${baseUrl}/api/v1/me/safety-episode-inbox/frames?siteId=${siteA}&cameraId=${fx.cameraId}`,
        { headers: oAHeaders },
      );
      assert.equal(filteredRes.status, 200);
      const filtered = parseSafetyFrameInboxPage(await filteredRes.json());
      assert.ok(filtered);
      assert.equal(filtered.total, 1);
      assert.equal(filtered.items[0]!.cameraId, fx.cameraId);
      assert.equal(filtered.items[0]!.cases[0]!.source?.sha256, expectedSha);

      const alertsByCamRes = await fetch(
        `${baseUrl}/api/v1/sites/${siteA}/safety-alerts?cameraExternalId=${encodeURIComponent(fx.externalId)}`,
        { headers: oAHeaders },
      );
      assert.equal(alertsByCamRes.status, 200);
      const alertsByCam = (await alertsByCamRes.json()) as {
        total: number;
        items: Array<{ id: string; siteId: string }>;
      };
      assert.equal(alertsByCam.total, 1);
      const expectedAlerts = await runtimeDb.query<Array<{ id: string }>>(
        `SELECT DISTINCT a.id FROM safety_alert a
         JOIN alert_detection_mapping m ON m.alert_id=a.id
         JOIN ai_observation_event e ON e.event_id=m.event_id
         WHERE a.site_id=$1 AND e.camera_external_id=$2`,
        [siteA, fx.externalId],
      );
      assert.equal(expectedAlerts.length, 1);
      assert.equal(alertsByCam.items[0]!.id, expectedAlerts[0]!.id);
      assert.equal(alertsByCam.items[0]!.siteId, siteA);
    }

    // Foreign Site B camera filter inside Site A returns 0; direct Site B inbox query returns 403.
    const foreignCamFilter = parseSafetyFrameInboxPage(
      await (
        await fetch(
          `${baseUrl}/api/v1/me/safety-episode-inbox/frames?siteId=${siteA}&cameraId=${fxSiteB.cameraId}`,
          {
            headers: oAHeaders,
          },
        )
      ).json(),
    );
    assert.ok(foreignCamFilter);
    assert.equal(foreignCamFilter.total, 0);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/me/safety-episode-inbox/frames?siteId=${siteB}`, {
          headers: oAHeaders,
        })
      ).status,
      403,
    );

    // Cross-site SafetyOfficer B denied (403) across preview-cameras, preview, video-stream, safety-alerts, and grouped inbox with 0 host calls.
    serverBrowser2.calls.length = 0;
    serverRtsp.calls.length = 0;
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/sites/${siteA}/preview-cameras`, { headers: oBHeaders }))
        .status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/me/safety-episode-inbox/frames?siteId=${siteA}`, {
          headers: oBHeaders,
        })
      ).status,
      403,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/sites/${siteA}/safety-alerts`, { headers: oBHeaders }))
        .status,
      403,
    );
    for (const fx of [fxBrowser1, fxBrowser2, fxRtsp]) {
      assert.equal(
        (
          await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fx.cameraId}/preview`, {
            headers: oBHeaders,
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fx.cameraId}/video-stream`, {
            headers: oBHeaders,
          })
        ).status,
        403,
      );
    }
    assert.equal(serverBrowser2.calls.length, 0);
    assert.equal(serverRtsp.calls.length, 0);

    // Revocation checks:
    // 1) Revoking RTSP generation denies camRtsp (503, 0 upstream calls) while both browser cameras stay live.
    await revokeCameraWorkerGeneration(
      runtimeDb,
      fxRtsp.cameraId,
      [fxRtsp.cameraId],
      fxRtsp.generationId,
    );
    serverRtsp.calls.length = 0;
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fxRtsp.cameraId}/preview`, {
          headers: oAHeaders,
        })
      ).status,
      503,
    );
    assert.equal(serverRtsp.calls.length, 0);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser1.cameraId}/preview`, {
          headers: oAHeaders,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser2.cameraId}/preview`, {
          headers: oAHeaders,
        })
      ).status,
      200,
    );

    // 2) Revoking managerA session 2 denies camBrowser2 (503) while camBrowser1 (session 1) keeps serving 200.
    const mA2Auth = await authSvc.authenticate(mA2.accessToken);
    await runtimeDb.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [
      mA2Auth.sessionId,
    ]);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser2.cameraId}/preview`, {
          headers: oAHeaders,
        })
      ).status,
      503,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser1.cameraId}/preview`, {
          headers: oAHeaders,
        })
      ).status,
      200,
    );

    // 3) Stopping camBrowser1 uplink lease fails closed (503).
    const stop1Res = await fetch(
      `${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser1.cameraId}/browser-uplink/stop`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${mA1.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ leaseId: lease1 }),
      },
    );
    assert.equal(stop1Res.status, 200);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/sites/${siteA}/cameras/${fxBrowser1.cameraId}/preview`, {
          headers: oAHeaders,
        })
      ).status,
      503,
    );

    // 4) Revoking officerA auth session returns 401 across preview and grouped notification inbox.
    const oAAuth = await authSvc.authenticate(oA.accessToken);
    await runtimeDb.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [
      oAAuth.sessionId,
    ]);
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/sites/${siteA}/preview-cameras`, { headers: oAHeaders }))
        .status,
      401,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/me/safety-episode-inbox/frames?siteId=${siteA}`, {
          headers: oAHeaders,
        })
      ).status,
      401,
    );

    // 5) Removing officerB's sole role invalidates authentication (401), so it
    // cannot read Site B's grouped inbox with the previously issued token.
    await runtimeDb.query(
      "DELETE FROM user_role_assignment WHERE user_id=$1 AND site_id=$2 AND role='SAFETY_OFFICER'",
      [officerB.id, siteB],
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/me/safety-episode-inbox/frames?siteId=${siteB}`, {
          headers: oBHeaders,
        })
      ).status,
      401,
    );
  } finally {
    if (app) await app.close();
    if (hostBrowser2) await hostBrowser2.close();
    if (hostRtsp) await hostRtsp.close();
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(storageRoot, { recursive: true, force: true });
    await owned.dispose();
  }
});
