import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { parseCameraPreviewResponse } from '@smartsite/contracts';
import { parseCameraConfigurationImageResponse } from '@smartsite/contracts/camera-configuration-image';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import type { AuthService, AuthenticatedUser } from '../src/modules/auth/auth.service.js';
import {
  resolveAssignedPhysicalPreviewSourceState,
  resolveCameraUpstreamSource,
} from '../src/modules/cameras/camera-assigned-preview-source.js';
import { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraConfigurationImageService } from '../src/modules/cameras/camera-configuration-image.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraPreviewService } from '../src/modules/cameras/camera-preview.service.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const EXT_ID = 'assigned-cam-new-1';
const GEN_1 = '44444444-4444-4444-8444-444444444441';
const SESSION_1 = '55555555-5555-4555-8555-555555555551';
const GEN_2 = '44444444-4444-4444-8444-444444444442';
const SESSION_2 = '55555555-5555-4555-8555-555555555552';
const BROWSER_LEASE = '66666666-6666-4666-8666-666666666661';
const SERVICE_TOKEN = 'assigned-preview-service-token-1234567890';

const JPEG = Buffer.from([
  255, 216, 255, 192, 0, 17, 8, 0, 80, 0, 120, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0, 255, 217,
]);
const JPEG_SHA256 = createHash('sha256').update(JPEG).digest('hex');
const JPEG_DATA_URL = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

const isHttpStatus = (code: number) => (error: unknown) =>
  error instanceof PublicHttpException && error.getStatus() === code;

function assertSafeHttpError(code: number, forbiddenFragments: readonly string[]) {
  return (error: unknown) => {
    if (!(error instanceof PublicHttpException) || error.getStatus() !== code) return false;
    const serialized = `${error.message}\n${JSON.stringify(error.getResponse())}`;
    for (const fragment of forbiddenFragments) {
      assert.equal(
        serialized.includes(fragment),
        false,
        `HTTP ${code} error must not leak "${fragment}"`,
      );
    }
    return true;
  };
}

function createAssignedRoutingHarness() {
  const nowMs = Date.now();
  const state = {
    now: nowMs,
    nodeEnv: 'development' as 'development' | 'test' | 'production',
    previewSources: {} as Record<string, string>,
    sourceHostsRaw: JSON.stringify([
      {
        id: 'edge-a',
        label: 'Site A Host',
        siteIds: [SITE_A],
        origin: 'http://127.0.0.1:62035',
      },
    ]) as string | undefined,
    serviceToken: SERVICE_TOKEN as string | undefined,
    browserUplinkEnabled: false,
    revokedTokens: new Set<string>(),
    revoked: false,
    userActive: true,
    mustChangePassword: false,
    roleAssignments: [
      { role: UserRole.SITE_MANAGER, siteId: SITE_A },
    ] as AuthenticatedUser['roleAssignments'],
    camera: {
      id: CAMERA_ID,
      siteId: SITE_A,
      externalId: EXT_ID,
      type: 'ZONE' as 'ZONE' | 'GATE',
      status: CameraStatus.ACTIVE,
      code: 'CAM-NEW-1',
      name: 'New Assigned Camera',
      configurationVersion: 3,
      createdAt: new Date('2026-11-30T00:00:00.000Z'),
    },
    generationRow: {
      generationId: GEN_1,
      streamSessionId: SESSION_1,
      hostId: 'edge-a',
      active: true,
    } as {
      generationId: string;
      streamSessionId: string;
      hostId: string;
      active?: boolean;
    } | null,
    multipleGenerationRows: false,
    dbQueryThrows: false,
    browserFrameActive: false,
    browserFrameCapturedAtMs: nowMs,
    authCalls: 0,
    cameraReads: 0,
    onAuthenticate: undefined as ((authCallNumber: number) => Promise<void> | void) | undefined,
    onCameraGet: undefined as ((cameraReadNumber: number) => Promise<void> | void) | undefined,
    onGenerationQuery: undefined as (() => Promise<void> | void) | undefined,
    dbQueries: [] as Array<{ sql: string; params: unknown[] }>,
    fetchCalls: [] as Array<{ url: string; headers: Record<string, string> }>,
  };

  let fetcherImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    state.fetchCalls.push({ url, headers });
    const parsed = new URL(url);
    if (parsed.pathname === '/v1/realtime/configuration-image') {
      return Response.json(
        {
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          frame: {
            cameraExternalId: state.camera.externalId,
            sessionId: SESSION_1,
            sequenceNumber: '11',
            capturedAt: new Date(state.now - 300).toISOString(),
            width: 120,
            height: 80,
            imageDataUrl: JPEG_DATA_URL,
            imageSha256: JPEG_SHA256,
          },
        },
        { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } },
      );
    }
    if (parsed.pathname === '/v1/realtime/preview/latest') {
      return Response.json(
        {
          sourceKind: 'LIVE',
          frame: {
            type: 'frame',
            previewVersion: 1,
            cameraExternalId: state.camera.externalId,
            sessionId: SESSION_1,
            sequenceNumber: '12',
            capturedAt: new Date(Date.now() - 200).toISOString(),
            width: 120,
            height: 80,
            imageDataUrl: JPEG_DATA_URL,
            detections: [],
            zoneDetections: [],
            zonePolygons: [],
          },
        },
        { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } },
      );
    }
    if (parsed.pathname === '/v1/realtime/video-stream') {
      const encoder = new TextEncoder();
      const lines = [1, 2].map(
        (seq) =>
          JSON.stringify({
            type: 'media-frame',
            mediaVersion: 1,
            cameraExternalId: state.camera.externalId,
            sessionId: SESSION_1,
            sequenceNumber: String(seq),
            capturedAt: new Date(Date.now() - 100).toISOString(),
            width: 120,
            height: 80,
            imageDataUrl: JPEG_DATA_URL,
          }) + '\n',
      );
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(line));
            controller.close();
          },
        }),
        {
          headers: {
            'Content-Type': 'application/x-ndjson',
            'X-SmartSite-Worker-Generation': GEN_1,
          },
        },
      );
    }
    return new Response(null, { status: 404 });
  };

  const config = {
    get(key: keyof BackendEnvironment) {
      if (key === 'NODE_ENV') return state.nodeEnv;
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return state.previewSources;
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') return state.sourceHostsRaw;
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return state.serviceToken;
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.browserUplinkEnabled;
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  const auth = {
    async authenticate(token: string) {
      state.authCalls++;
      const hook = state.onAuthenticate?.(state.authCalls);
      if (hook) await hook;
      if (state.revoked || state.revokedTokens.has(token)) throw new UnauthorizedException();
      return {
        sessionId: '77777777-7777-4777-8777-777777777777',
        clientType: 'WEB',
        user: {
          id: '88888888-8888-4888-8888-888888888888',
          username: 'manager',
          displayName: 'Site Manager',
          isActive: state.userActive,
          mustChangePassword: state.mustChangePassword,
          roleAssignments: state.roleAssignments,
        },
      };
    },
  } as unknown as AuthService;

  const cameras = {
    async get() {
      state.cameraReads++;
      const hook = state.onCameraGet?.(state.cameraReads);
      if (hook) await hook;
      return { ...state.camera };
    },
  } as unknown as CameraConfigurationService;

  const database = {
    async query(sql: string, params: unknown[] = []) {
      state.dbQueries.push({ sql, params });
      if (
        sql.includes('FROM camera_browser_uplink_frame') &&
        !sql.includes('JOIN camera_worker_generation')
      ) {
        if (!state.browserFrameActive) return [];
        // Mirror readFreshFrame's NOT EXISTS physical-owner guard. Raw browser
        // pixels cannot exist as a fallback for a retained physical assignment.
        if (state.dbQueryThrows) throw new Error('simulated browser frame query failure');
        if (sql.includes('NOT EXISTS') && state.generationRow) return [];
        const [camId, sId] = [String(params[0] ?? ''), String(params[1] ?? '')];
        if (camId !== state.camera.id || sId !== state.camera.siteId) return [];
        return [
          {
            lease_id: BROWSER_LEASE,
            sequence: 5,
            width: 120,
            height: 80,
            captured_at: new Date(state.browserFrameCapturedAtMs),
            jpeg_bytes: JPEG,
            camera_external_id: state.camera.externalId,
          },
        ];
      }
      if (sql.includes('FROM camera ') && sql.includes('camera_worker_generation')) {
        assert.equal(sql.includes('credential_sha256'), false);
        assert.equal(/\bto_jsonb\(g\)\s*(,|FROM|AS\b)/i.test(sql), false);
        assert.equal(sql.includes("to_jsonb(g)->>'physical_host_id' IS NOT NULL"), true);
        const hook = state.onGenerationQuery?.();
        if (hook) await hook;
        if (state.dbQueryThrows) {
          throw new Error('simulated db failure with secret-row-payload');
        }
        if (!state.generationRow) return [];
        if (params[0] !== state.camera.id || params[1] !== state.camera.siteId) {
          return [];
        }
        const active =
          (state.generationRow.active ?? true) &&
          params[2] === state.camera.externalId &&
          state.camera.status === CameraStatus.ACTIVE &&
          state.camera.type !== 'GATE';
        return state.multipleGenerationRows
          ? [
              { ...state.generationRow, active },
              { ...state.generationRow, generationId: GEN_2, active },
            ]
          : [{ ...state.generationRow, active }];
      }
      return [];
    },
  } as unknown as DataSource;

  const browserUplink = new CameraBrowserUplinkService(
    config,
    auth,
    cameras,
    database,
    () => state.now,
  );
  let lastUpstreamSignal: AbortSignal | null | undefined;
  const fetcher: typeof fetch = (input, init) => {
    lastUpstreamSignal = init?.signal;
    return fetcherImpl(input, init);
  };
  const imageService = new CameraConfigurationImageService(
    config,
    auth,
    cameras,
    fetcher,
    () => state.now,
    browserUplink,
    database,
  );
  const previewService = new CameraPreviewService(
    config,
    auth,
    cameras,
    fetcher,
    browserUplink,
    database,
  );

  return {
    state,
    config,
    database,
    imageService,
    previewService,
    upstreamAborted: () => lastUpstreamSignal?.aborted === true,
    setFetch(next: typeof fetch) {
      fetcherImpl = next;
    },
  };
}

test('assigned physical camera not in SMARTSITE_AI_PREVIEW_SOURCES serves configuration-image via configured Site host', async () => {
  const h = createAssignedRoutingHarness();
  const image = await h.imageService.read('token', SITE_A, CAMERA_ID);
  assert.deepEqual(parseCameraConfigurationImageResponse(image), image);
  assert.equal(image.siteId, SITE_A);
  assert.equal(image.cameraId, CAMERA_ID);
  assert.equal(image.sourceKind, 'LIVE');
  assert.equal(image.frame.cameraExternalId, EXT_ID);
  assert.equal(image.frame.sessionId, SESSION_1);
  assert.equal(image.frame.imageSha256, JPEG_SHA256);
  assert.equal(h.state.fetchCalls.length, 1);
  assert.equal(
    h.state.fetchCalls[0]?.url,
    `http://127.0.0.1:62035/v1/realtime/configuration-image?cameraExternalId=${EXT_ID}`,
  );
  assert.equal(h.state.fetchCalls[0]?.headers.authorization, `Bearer ${SERVICE_TOKEN}`);
  assert.equal(h.state.fetchCalls[0]?.headers['x-smartsite-camera-id'], CAMERA_ID);
});

test('assigned physical camera not in SMARTSITE_AI_PREVIEW_SOURCES serves video-stream and preview/latest via configured Site host', async () => {
  const h = createAssignedRoutingHarness();
  const frames = [];
  for await (const frame of h.previewService.video('token', SITE_A, CAMERA_ID)) {
    frames.push(frame);
  }
  assert.equal(frames.length, 2);
  assert.equal(frames[0]?.sessionId, SESSION_1);
  assert.equal(frames[1]?.sequenceNumber, '2');
  assert.equal(
    h.state.fetchCalls[0]?.url,
    `http://127.0.0.1:62035/v1/realtime/video-stream?cameraExternalId=${EXT_ID}`,
  );
  assert.equal(h.state.fetchCalls[0]?.headers['x-smartsite-camera-id'], CAMERA_ID);

  const preview = await h.previewService.read('token', SITE_A, CAMERA_ID);
  assert.deepEqual(parseCameraPreviewResponse(preview), preview);
  assert.equal(preview.sourceKind, 'LIVE');
  assert.equal(preview.frame.sessionId, SESSION_1);
  assert.equal(
    h.state.fetchCalls[1]?.url,
    `http://127.0.0.1:62035/v1/realtime/preview/latest?cameraExternalId=${EXT_ID}`,
  );
  assert.equal(h.state.fetchCalls[1]?.headers['x-smartsite-camera-id'], CAMERA_ID);
});

test('assigned physical camera routing denies cross-site users before querying generation or fetching', async () => {
  const h = createAssignedRoutingHarness();
  h.state.roleAssignments = [{ role: UserRole.SITE_MANAGER, siteId: SITE_B }];
  await assert.rejects(h.imageService.read('token', SITE_A, CAMERA_ID), isHttpStatus(403));
  await assert.rejects(h.previewService.read('token', SITE_A, CAMERA_ID), isHttpStatus(403));
  await assert.rejects(
    h.previewService.video('token', SITE_A, CAMERA_ID).next(),
    isHttpStatus(403),
  );
  assert.equal(h.state.dbQueries.length, 0);
  assert.equal(h.state.fetchCalls.length, 0);
});

test('assigned physical camera routing fails closed (503, zero fetches, no row leakage) on cross-site host, missing/invalid host, SSRF origin, missing token, revoked/expired, DB error, or ambiguous generation', async () => {
  const failureConfigs: Array<
    (s: ReturnType<typeof createAssignedRoutingHarness>['state']) => void
  > = [
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'edge-a', label: 'Foreign host', siteIds: [SITE_B], origin: 'https://ai.example' },
      ]);
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'other-host', label: 'Other host', siteIds: [SITE_A], origin: 'https://ai.example' },
      ]);
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'edge-a', label: 'Host 1', siteIds: [SITE_A], origin: 'https://a.example' },
        { id: 'edge-a', label: 'Dup ID', siteIds: [SITE_A], origin: 'https://b.example' },
      ]);
    },
    (s) => {
      s.nodeEnv = 'production';
      // http://127.0.0.1 must be refused in production (HTTPS-only)
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        {
          id: 'edge-a',
          label: 'Plain LAN HTTP',
          siteIds: [SITE_A],
          origin: 'http://10.0.0.5:8000',
        },
      ]);
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        {
          id: 'edge-a',
          label: 'Origin with path/userinfo',
          siteIds: [SITE_A],
          origin: 'https://user@ai.example/subpath',
        },
      ]);
    },
    (s) => {
      s.serviceToken = '';
    },
    (s) => {
      s.generationRow = null;
    },
    (s) => {
      s.generationRow = {
        generationId: GEN_1,
        streamSessionId: SESSION_1,
        hostId: 'edge-a',
        active: false,
      };
    },
    (s) => {
      s.dbQueryThrows = true;
    },
    (s) => {
      s.multipleGenerationRows = true;
    },
  ];

  const forbiddenSecrets = [
    'secret-row-payload',
    EXT_ID,
    GEN_1,
    GEN_2,
    SESSION_1,
    SESSION_2,
    'edge-a',
    'other-host',
    'https://ai.example',
    'http://127.0.0.1',
  ];

  for (const mutate of failureConfigs) {
    const h = createAssignedRoutingHarness();
    mutate(h.state);
    await assert.rejects(
      h.imageService.read('token', SITE_A, CAMERA_ID),
      assertSafeHttpError(503, forbiddenSecrets),
    );
    await assert.rejects(
      h.previewService.read('token', SITE_A, CAMERA_ID),
      assertSafeHttpError(503, forbiddenSecrets),
    );
    await assert.rejects(
      h.previewService.video('token', SITE_A, CAMERA_ID).next(),
      assertSafeHttpError(503, forbiddenSecrets),
    );
    assert.equal(h.state.fetchCalls.length, 0);
  }
});

test('assigned physical camera routing fails closed on missing or mismatched generation header, wrong sessionId, REPLAY sourceKind, or stale capturedAt', async () => {
  // Missing / mismatched generation header
  for (const headerValue of [undefined, GEN_2]) {
    const h = createAssignedRoutingHarness();
    const extraHeaders: Record<string, string> =
      headerValue === undefined ? {} : { 'X-SmartSite-Worker-Generation': headerValue };
    h.setFetch(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/configuration-image')) {
        return Response.json(
          {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            frame: {
              cameraExternalId: EXT_ID,
              sessionId: SESSION_1,
              sequenceNumber: '1',
              capturedAt: new Date(h.state.now - 200).toISOString(),
              width: 120,
              height: 80,
              imageDataUrl: JPEG_DATA_URL,
              imageSha256: JPEG_SHA256,
            },
          },
          { headers: extraHeaders },
        );
      }
      if (path.endsWith('/preview/latest')) {
        return Response.json(
          {
            sourceKind: 'LIVE',
            frame: {
              type: 'frame',
              previewVersion: 1,
              cameraExternalId: EXT_ID,
              sessionId: SESSION_1,
              sequenceNumber: '1',
              capturedAt: new Date(Date.now() - 200).toISOString(),
              width: 120,
              height: 80,
              imageDataUrl: JPEG_DATA_URL,
              detections: [],
              zoneDetections: [],
              zonePolygons: [],
            },
          },
          { headers: extraHeaders },
        );
      }
      const chunk =
        JSON.stringify({
          type: 'media-frame',
          mediaVersion: 1,
          cameraExternalId: EXT_ID,
          sessionId: SESSION_1,
          sequenceNumber: '1',
          capturedAt: new Date(Date.now() - 100).toISOString(),
          width: 120,
          height: 80,
          imageDataUrl: JPEG_DATA_URL,
        }) + '\n';
      return new Response(chunk, {
        headers: { 'Content-Type': 'application/x-ndjson', ...extraHeaders },
      });
    });

    await assert.rejects(h.imageService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
    await assert.rejects(h.previewService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
    await assert.rejects(
      h.previewService.video('token', SITE_A, CAMERA_ID).next(),
      isHttpStatus(503),
    );
  }

  // Mismatched sessionId, REPLAY sourceKind, and stale timestamp
  for (const scenario of ['wrong_session', 'replay_kind', 'stale'] as const) {
    const h = createAssignedRoutingHarness();
    const session = scenario === 'wrong_session' ? SESSION_2 : SESSION_1;
    const sourceKind = scenario === 'replay_kind' ? 'REPLAY' : 'LIVE';
    const capturedAtImage = new Date(
      scenario === 'stale' ? h.state.now - 10_000 : h.state.now - 200,
    ).toISOString();
    const capturedAtNow = new Date(
      scenario === 'stale' ? Date.now() - 10_000 : Date.now() - 200,
    ).toISOString();

    h.setFetch(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/configuration-image')) {
        return Response.json(
          {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind,
            frame: {
              cameraExternalId: EXT_ID,
              sessionId: session,
              sequenceNumber: '1',
              capturedAt: capturedAtImage,
              width: 120,
              height: 80,
              imageDataUrl: JPEG_DATA_URL,
              imageSha256: JPEG_SHA256,
            },
          },
          { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } },
        );
      }
      if (path.endsWith('/preview/latest')) {
        return Response.json(
          {
            sourceKind,
            frame: {
              type: 'frame',
              previewVersion: 1,
              cameraExternalId: EXT_ID,
              sessionId: session,
              sequenceNumber: '1',
              capturedAt: capturedAtNow,
              width: 120,
              height: 80,
              imageDataUrl: JPEG_DATA_URL,
              detections: [],
              zoneDetections: [],
              zonePolygons: [],
            },
          },
          { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } },
        );
      }
      const chunk =
        JSON.stringify({
          type: 'media-frame',
          mediaVersion: 1,
          cameraExternalId: EXT_ID,
          sessionId: scenario === 'replay_kind' ? SESSION_2 : session,
          sequenceNumber: '1',
          capturedAt: capturedAtNow,
          width: 120,
          height: 80,
          imageDataUrl: JPEG_DATA_URL,
        }) + '\n';
      return new Response(chunk, {
        headers: {
          'Content-Type': 'application/x-ndjson',
          'X-SmartSite-Worker-Generation': GEN_1,
        },
      });
    });

    await assert.rejects(h.imageService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
    await assert.rejects(h.previewService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
    await assert.rejects(
      h.previewService.video('token', SITE_A, CAMERA_ID).next(),
      isHttpStatus(503),
    );
  }
});

test('assigned physical camera routing revalidates post-fetch auth revocation (401) and generation/host changes (503) including mid-stream', async () => {
  // Post-fetch auth revocation -> 401
  {
    const h = createAssignedRoutingHarness();
    h.setFetch(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const body = path.endsWith('/configuration-image')
        ? {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            frame: {
              cameraExternalId: EXT_ID,
              sessionId: SESSION_1,
              sequenceNumber: '1',
              capturedAt: new Date(h.state.now - 200).toISOString(),
              width: 120,
              height: 80,
              imageDataUrl: JPEG_DATA_URL,
              imageSha256: JPEG_SHA256,
            },
          }
        : {
            sourceKind: 'LIVE',
            frame: {
              type: 'frame',
              previewVersion: 1,
              cameraExternalId: EXT_ID,
              sessionId: SESSION_1,
              sequenceNumber: '1',
              capturedAt: new Date(Date.now() - 200).toISOString(),
              width: 120,
              height: 80,
              imageDataUrl: JPEG_DATA_URL,
              detections: [],
              zoneDetections: [],
              zonePolygons: [],
            },
          };
      void init;
      h.state.revoked = true;
      return Response.json(body, { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } });
    });
    await assert.rejects(
      h.imageService.read('token', SITE_A, CAMERA_ID),
      (err: unknown) => err instanceof UnauthorizedException,
    );
    h.state.revoked = false;
    await assert.rejects(
      h.previewService.read('token', SITE_A, CAMERA_ID),
      (err: unknown) => err instanceof UnauthorizedException,
    );
  }

  // Mid-flight generation replacement -> 503 for config image and preview read
  {
    const h = createAssignedRoutingHarness();
    const baseFetch = h.setFetch.bind(h);
    let flipped = false;
    void baseFetch;
    const h2 = createAssignedRoutingHarness();
    h2.setFetch(async (input) => {
      const path = new URL(String(input)).pathname;
      if (!flipped) {
        flipped = true;
        h2.state.generationRow = {
          generationId: GEN_2,
          streamSessionId: SESSION_2,
          hostId: 'edge-a',
        };
      }
      if (path.endsWith('/configuration-image')) {
        return Response.json(
          {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            frame: {
              cameraExternalId: EXT_ID,
              sessionId: SESSION_1,
              sequenceNumber: '1',
              capturedAt: new Date(h2.state.now - 200).toISOString(),
              width: 120,
              height: 80,
              imageDataUrl: JPEG_DATA_URL,
              imageSha256: JPEG_SHA256,
            },
          },
          { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } },
        );
      }
      return Response.json(
        {
          sourceKind: 'LIVE',
          frame: {
            type: 'frame',
            previewVersion: 1,
            cameraExternalId: EXT_ID,
            sessionId: SESSION_1,
            sequenceNumber: '1',
            capturedAt: new Date(Date.now() - 200).toISOString(),
            width: 120,
            height: 80,
            imageDataUrl: JPEG_DATA_URL,
            detections: [],
            zoneDetections: [],
            zonePolygons: [],
          },
        },
        { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } },
      );
    });
    await assert.rejects(h2.imageService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
    flipped = false;
    h2.state.generationRow = { generationId: GEN_1, streamSessionId: SESSION_1, hostId: 'edge-a' };
    await assert.rejects(h2.previewService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
  }

  // Mid-stream generation revocation after frame #1 stops video-stream cleanly with 503
  {
    const h = createAssignedRoutingHarness();
    const stream = h.previewService.video('token', SITE_A, CAMERA_ID);
    const first = await stream.next();
    assert.equal(first.done, false);
    assert.equal(first.value?.sequenceNumber, '1');
    h.state.generationRow = null;
    await assert.rejects(stream.next(), isHttpStatus(503));
  }
});

test('staticMap oldOrigin + current immutable physical assignment otherHost routes via otherHost, revalidates header/session, and never falls back to oldOrigin', async () => {
  const h = createAssignedRoutingHarness();
  const oldOrigin = 'http://127.0.0.1:8001';
  const assignedOrigin = 'http://127.0.0.1:62036';
  h.state.previewSources = { [EXT_ID]: oldOrigin };
  h.state.sourceHostsRaw = JSON.stringify([
    { id: 'edge-a', label: 'Legacy Edge A', siteIds: [SITE_A], origin: 'http://127.0.0.1:62035' },
    { id: 'other-host', label: 'Current Physical Host', siteIds: [SITE_A], origin: assignedOrigin },
  ]);
  h.state.generationRow = {
    generationId: GEN_1,
    streamSessionId: SESSION_1,
    hostId: 'other-host',
    active: true,
  };

  assert.deepEqual(
    await resolveAssignedPhysicalPreviewSourceState(
      h.config,
      h.database,
      SITE_A,
      CAMERA_ID,
      EXT_ID,
    ),
    {
      status: 'ASSIGNED',
      assignment: {
        hostId: 'other-host',
        origin: assignedOrigin,
        generationId: GEN_1,
        streamSessionId: SESSION_1,
      },
    },
  );
  assert.deepEqual(
    await resolveCameraUpstreamSource(h.config, h.database, SITE_A, CAMERA_ID, EXT_ID),
    {
      kind: 'ASSIGNED',
      assignment: {
        hostId: 'other-host',
        origin: assignedOrigin,
        generationId: GEN_1,
        streamSessionId: SESSION_1,
      },
    },
  );

  const image = await h.imageService.read('token', SITE_A, CAMERA_ID);
  assert.equal(image.frame.sessionId, SESSION_1);
  const preview = await h.previewService.read('token', SITE_A, CAMERA_ID);
  assert.equal(preview.frame.sessionId, SESSION_1);
  const frames = [];
  for await (const frame of h.previewService.video('token', SITE_A, CAMERA_ID)) {
    frames.push(frame);
  }
  assert.equal(frames.length, 2);

  assert.equal(h.state.fetchCalls.length, 3);
  for (const call of h.state.fetchCalls) {
    assert.equal(new URL(call.url).origin, assignedOrigin);
    assert.equal(call.headers['x-smartsite-camera-id'], CAMERA_ID);
  }

  // Wrong generation header on otherHost must fail closed 503 and NEVER fall back to oldOrigin
  h.state.fetchCalls.length = 0;
  h.setFetch(async (input, init) => {
    h.state.fetchCalls.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/video-stream')) {
      return new Response('{"type":"media-frame"}\n', {
        headers: {
          'Content-Type': 'application/x-ndjson',
          'X-SmartSite-Worker-Generation': GEN_2,
        },
      });
    }
    return Response.json(
      {
        schemaVersion: 1,
        purpose: 'REGION_CONFIGURATION',
        sourceKind: 'LIVE',
        frame: {
          type: 'frame',
          previewVersion: 1,
          cameraExternalId: EXT_ID,
          sessionId: SESSION_1,
          sequenceNumber: '1',
          capturedAt: new Date(h.state.now - 100).toISOString(),
          width: 120,
          height: 80,
          imageDataUrl: JPEG_DATA_URL,
          imageSha256: JPEG_SHA256,
          detections: [],
          zoneDetections: [],
          zonePolygons: [],
        },
      },
      { headers: { 'X-SmartSite-Worker-Generation': GEN_2 } },
    );
  });
  await assert.rejects(h.imageService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
  await assert.rejects(h.previewService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
  await assert.rejects(
    h.previewService.video('token', SITE_A, CAMERA_ID).next(),
    isHttpStatus(503),
  );
  await assert.rejects(
    h.previewService.recordedVideo('token', SITE_A, CAMERA_ID),
    isHttpStatus(503),
  );
  assert.equal(
    h.state.fetchCalls.some((call) => new URL(call.url).origin === oldOrigin),
    false,
  );
});

test('staticMap oldOrigin + assigned-but-unavailable (revoked/expired, cross-site/missing/SSRF host, ambiguous, or DB error) fails closed 503 with zero fetches and no fallback to static or browser', async () => {
  const unavailableMutations: Array<
    (s: ReturnType<typeof createAssignedRoutingHarness>['state']) => void
  > = [
    (s) => {
      s.generationRow = {
        generationId: GEN_1,
        streamSessionId: SESSION_1,
        hostId: 'edge-a',
        active: false,
      };
    },
    (s) => {
      s.generationRow = {
        generationId: GEN_1,
        streamSessionId: SESSION_1,
        hostId: 'missing-host',
        active: true,
      };
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'edge-a', label: 'Foreign', siteIds: [SITE_B], origin: 'https://ai.example' },
      ]);
    },
    (s) => {
      s.sourceHostsRaw = '[]';
    },
    (s) => {
      s.sourceHostsRaw = JSON.stringify([
        { id: 'edge-a', label: 'Bad', siteIds: [SITE_A], origin: 'http://10.0.0.5:8000' },
      ]);
    },
    (s) => {
      s.multipleGenerationRows = true;
    },
    (s) => {
      s.dbQueryThrows = true;
    },
  ];

  const forbiddenSecrets = [
    'secret-row-payload',
    EXT_ID,
    GEN_1,
    GEN_2,
    SESSION_1,
    'http://127.0.0.1:8001',
    'missing-host',
  ];

  for (const mutate of unavailableMutations) {
    const h = createAssignedRoutingHarness();
    h.state.previewSources = { [EXT_ID]: 'http://127.0.0.1:8001' };
    h.state.browserUplinkEnabled = true;
    h.state.browserFrameActive = true;
    mutate(h.state);

    assert.deepEqual(
      await resolveAssignedPhysicalPreviewSourceState(
        h.config,
        h.database,
        SITE_A,
        CAMERA_ID,
        EXT_ID,
      ),
      { status: 'UNAVAILABLE' },
    );
    assert.deepEqual(
      await resolveCameraUpstreamSource(h.config, h.database, SITE_A, CAMERA_ID, EXT_ID),
      { kind: 'ASSIGNED_UNAVAILABLE' },
    );

    await assert.rejects(
      h.imageService.read('token', SITE_A, CAMERA_ID),
      assertSafeHttpError(503, forbiddenSecrets),
    );
    await assert.rejects(
      h.previewService.read('token', SITE_A, CAMERA_ID),
      assertSafeHttpError(503, forbiddenSecrets),
    );
    await assert.rejects(
      h.previewService.video('token', SITE_A, CAMERA_ID).next(),
      assertSafeHttpError(503, forbiddenSecrets),
    );
    await assert.rejects(
      h.previewService.recordedVideo('token', SITE_A, CAMERA_ID),
      assertSafeHttpError(503, forbiddenSecrets),
    );
    assert.equal(h.state.fetchCalls.length, 0);
  }
});

test('legacy STATIC applies only when no physical assignment ownership exists, fails closed on takeover, and browser remains first path', async () => {
  // Legacy static works when generationRow === null (NONE physical assignment)
  {
    const h = createAssignedRoutingHarness();
    h.state.generationRow = null;
    h.state.previewSources = { [EXT_ID]: 'http://127.0.0.1:8001' };
    assert.deepEqual(
      await resolveAssignedPhysicalPreviewSourceState(
        h.config,
        h.database,
        SITE_A,
        CAMERA_ID,
        EXT_ID,
      ),
      { status: 'NONE' },
    );
    assert.deepEqual(
      await resolveCameraUpstreamSource(h.config, h.database, SITE_A, CAMERA_ID, EXT_ID),
      { kind: 'STATIC', origin: 'http://127.0.0.1:8001' },
    );

    h.setFetch(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/realtime/configuration-image') {
        return Response.json({
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          frame: {
            cameraExternalId: EXT_ID,
            sessionId: SESSION_2,
            sequenceNumber: '1',
            capturedAt: new Date(h.state.now - 200).toISOString(),
            width: 120,
            height: 80,
            imageDataUrl: JPEG_DATA_URL,
            imageSha256: JPEG_SHA256,
          },
        });
      }
      return Response.json({
        sourceKind: 'LIVE',
        frame: {
          type: 'frame',
          previewVersion: 1,
          cameraExternalId: EXT_ID,
          sessionId: SESSION_2,
          sequenceNumber: '1',
          capturedAt: new Date(Date.now() - 200).toISOString(),
          width: 120,
          height: 80,
          imageDataUrl: JPEG_DATA_URL,
          detections: [],
          zoneDetections: [],
          zonePolygons: [],
        },
      });
    });

    const image = await h.imageService.read('token', SITE_A, CAMERA_ID);
    const preview = await h.previewService.read('token', SITE_A, CAMERA_ID);
    assert.equal(image.frame.sessionId, SESSION_2);
    assert.equal(preview.frame.sessionId, SESSION_2);

    // Mid-flight physical assignment takeover invalidates in-flight static read with 503
    h.setFetch(async () => {
      h.state.generationRow = {
        generationId: GEN_1,
        streamSessionId: SESSION_1,
        hostId: 'edge-a',
        active: true,
      };
      return Response.json({
        schemaVersion: 1,
        purpose: 'REGION_CONFIGURATION',
        sourceKind: 'LIVE',
        frame: {
          cameraExternalId: EXT_ID,
          sessionId: SESSION_2,
          sequenceNumber: '2',
          capturedAt: new Date(h.state.now - 200).toISOString(),
          width: 120,
          height: 80,
          imageDataUrl: JPEG_DATA_URL,
          imageSha256: JPEG_SHA256,
        },
      });
    });
    await assert.rejects(h.imageService.read('token', SITE_A, CAMERA_ID), isHttpStatus(503));
  }

  // Browser uplink remains first path when unassigned (NONE) and non-static
  {
    const h = createAssignedRoutingHarness();
    h.state.browserUplinkEnabled = true;
    h.state.generationRow = null;
    h.state.browserFrameActive = true;
    assert.deepEqual(
      await resolveCameraUpstreamSource(h.config, h.database, SITE_A, CAMERA_ID, EXT_ID),
      { kind: 'NONE' },
    );

    const image = await h.imageService.read('token', SITE_A, CAMERA_ID);
    const preview = await h.previewService.read('token', SITE_A, CAMERA_ID);
    assert.equal(image.frame.sessionId, BROWSER_LEASE);
    assert.equal(preview.frame.sessionId, BROWSER_LEASE);
    assert.equal(h.state.fetchCalls.length, 0);

    const abort = new AbortController();
    const stream = h.previewService.video('token', SITE_A, CAMERA_ID, abort.signal);
    const f1 = await stream.next();
    assert.equal(f1.done, false);
    assert.equal(f1.value?.sessionId, BROWSER_LEASE);
    abort.abort();
    await stream.return(undefined);
  }
});

function assignedOverlayPacket(
  overrides: Partial<{
    sourceKind: string;
    overlayVersion: number;
    cameraExternalId: string;
    sessionId: string;
    sequenceNumber: string;
    capturedAt: string;
    detections: unknown[];
  }> = {},
) {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: EXT_ID,
    sessionId: SESSION_1,
    sequenceNumber: '1',
    capturedAt: new Date(Date.now() - 100).toISOString(),
    width: 120,
    height: 80,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
    ...overrides,
  };
}

function assignedMediaPacket(
  overrides: Partial<{
    cameraExternalId: string;
    sessionId: string;
    sequenceNumber: string;
    capturedAt: string;
  }> = {},
) {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: EXT_ID,
    sessionId: SESSION_1,
    sequenceNumber: '1',
    capturedAt: new Date(Date.now() - 100).toISOString(),
    width: 120,
    height: 80,
    imageDataUrl: JPEG_DATA_URL,
    ...overrides,
  };
}

test('assigned source video-stream with metadataVersion=1 preserves X-SmartSite-Camera-Id, X-SmartSite-Worker-Generation, and session pinning for media + overlay', async () => {
  const h = createAssignedRoutingHarness();
  const m1 = assignedMediaPacket({ sequenceNumber: '1' });
  const o1 = assignedOverlayPacket({ sessionId: SESSION_1.toUpperCase(), sequenceNumber: '1' });
  const m2 = assignedMediaPacket({ sequenceNumber: '2' });
  const o2 = assignedOverlayPacket({ sequenceNumber: '2' });
  const encoder = new TextEncoder();

  h.setFetch(async (input, init) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    h.state.fetchCalls.push({ url: String(input), headers });
    const lines = [m1, o1, m2, o2].map((p) => encoder.encode(JSON.stringify(p) + '\n'));
    let i = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(ctrl) {
          if (i < lines.length) {
            ctrl.enqueue(lines[i++]!);
            return;
          }
          ctrl.close();
        },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/x-ndjson',
          'X-SmartSite-Worker-Generation': GEN_1,
        },
      },
    );
  });

  const packets = [];
  for await (const packet of h.previewService.video('token', SITE_A, CAMERA_ID, undefined, {
    overlayVersion: 1,
  })) {
    packets.push(packet);
  }
  assert.ok(packets.length >= 2 && packets.length <= 4);
  assert.equal(packets[0]?.type, 'media-frame');
  assert.ok(
    packets.some((packet) => packet.type === 'media-frame' && packet.sequenceNumber === '2'),
  );
  assert.equal(packets.at(-1)?.type, 'overlay-metadata');
  assert.equal(packets.at(-1)?.sequenceNumber, '2');
  assert.equal(h.state.fetchCalls.length, 1);
  assert.equal(
    h.state.fetchCalls[0]?.url,
    `http://127.0.0.1:62035/v1/realtime/video-stream?cameraExternalId=${EXT_ID}&metadataVersion=1`,
  );
  assert.equal(h.state.fetchCalls[0]?.headers['x-smartsite-camera-id'], CAMERA_ID);
});

test('assigned source video-stream fails closed on wrong/stale/ahead/oversized/REPLAY overlay, wrong generation header, and mid-stream generation/source changes', async () => {
  const encoder = new TextEncoder();

  // Wrong generation header on opted-in assigned stream -> 503 before yielding
  {
    const h = createAssignedRoutingHarness();
    h.setFetch(
      async () =>
        new Response(`${JSON.stringify(assignedMediaPacket())}\n`, {
          headers: {
            'Content-Type': 'application/x-ndjson',
            'X-SmartSite-Worker-Generation': GEN_2,
          },
        }),
    );
    await assert.rejects(
      h.previewService.video('token', SITE_A, CAMERA_ID, undefined, { overlayVersion: 1 }).next(),
      isHttpStatus(503),
    );
  }

  // Bad overlay packets on assigned opted-in stream fail closed 503
  const bigLabel = 'X'.repeat(120);
  const oversizedOverlay = assignedOverlayPacket({
    sequenceNumber: '1',
    detections: Array.from({ length: 120 }, (_, i) => ({
      trackId: i + 1,
      confidence: 0.9,
      active: true,
      label: bigLabel,
      boundingBox: { x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.4, coordinateSpace: 'NORMALIZED_0_1' },
      ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
      alertState: 'COMPLIANT',
    })),
  });

  for (const scenario of [
    [assignedMediaPacket({ sequenceNumber: '1' }), assignedOverlayPacket({ sessionId: SESSION_2 })],
    [assignedOverlayPacket({ sequenceNumber: '1' })],
    [assignedMediaPacket({ sequenceNumber: '1' }), assignedOverlayPacket({ sequenceNumber: '2' })],
    [assignedMediaPacket({ sequenceNumber: '1' }), assignedOverlayPacket({ sourceKind: 'REPLAY' })],
    [
      assignedMediaPacket({ sequenceNumber: '1' }),
      assignedOverlayPacket({ capturedAt: new Date(Date.now() - 2500).toISOString() }),
    ],
    [assignedMediaPacket({ sequenceNumber: '1' }), oversizedOverlay],
  ]) {
    const h = createAssignedRoutingHarness();
    let cancelled = false;
    h.setFetch(async () => {
      const encoded = scenario.map((pkt) => encoder.encode(JSON.stringify(pkt) + '\n'));
      let idx = 0;
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(ctrl) {
              if (idx < encoded.length) {
                ctrl.enqueue(encoded[idx++]!);
                return;
              }
              ctrl.close();
            },
            cancel() {
              cancelled = true;
            },
          },
          { highWaterMark: 0 },
        ),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/x-ndjson',
            'X-SmartSite-Worker-Generation': GEN_1,
          },
        },
      );
    });
    const stream = h.previewService.video('token', SITE_A, CAMERA_ID, undefined, {
      overlayVersion: 1,
    });
    const received: Array<{ type: string }> = [];
    await assert.rejects(async () => {
      for await (const pkt of stream) received.push(pkt);
    }, isHttpStatus(503));
    assert.ok(received.length <= (scenario.length === 1 ? 0 : 1));
    assert.ok(received.every((packet) => packet.type === 'media-frame'));
    assert.equal(cancelled, true);
  }

  // Legacy assigned call (omitting options) rejects unnegotiated overlay-metadata with 503
  {
    const h = createAssignedRoutingHarness();
    h.setFetch(async () => {
      const encoded = [
        encoder.encode(`${JSON.stringify(assignedMediaPacket({ sequenceNumber: '1' }))}\n`),
        encoder.encode(`${JSON.stringify(assignedOverlayPacket({ sequenceNumber: '1' }))}\n`),
      ];
      let idx = 0;
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(ctrl) {
              if (idx < encoded.length) {
                ctrl.enqueue(encoded[idx++]!);
                return;
              }
              ctrl.close();
            },
          },
          { highWaterMark: 0 },
        ),
        {
          headers: {
            'Content-Type': 'application/x-ndjson',
            'X-SmartSite-Worker-Generation': GEN_1,
          },
        },
      );
    });
    const legacyStream = h.previewService.video('token', SITE_A, CAMERA_ID);
    await assert.rejects(async () => {
      for await (const packet of legacyStream) assert.equal(packet.type, 'media-frame');
    }, isHttpStatus(503));
  }

  // Mid-stream generation revocation, replacement, host switch, and auth revocation before overlay packet
  for (const mutation of [
    'gen_revoked',
    'gen_replaced',
    'host_switched',
    'auth_revoked',
  ] as const) {
    const h = createAssignedRoutingHarness();
    h.setFetch(
      async () =>
        new Response(
          `${JSON.stringify(assignedMediaPacket({ sequenceNumber: '1' }))}\n${JSON.stringify(assignedOverlayPacket({ sequenceNumber: '1' }))}\n`,
          {
            headers: {
              'Content-Type': 'application/x-ndjson',
              'X-SmartSite-Worker-Generation': GEN_1,
            },
          },
        ),
    );
    const stream = h.previewService.video('token', SITE_A, CAMERA_ID, undefined, {
      overlayVersion: 1,
    });
    const first = await stream.next();
    assert.equal(first.done, false);
    assert.equal(first.value?.type, 'media-frame');

    if (mutation === 'gen_revoked') {
      h.state.generationRow = null;
    } else if (mutation === 'gen_replaced') {
      h.state.generationRow = {
        generationId: GEN_2,
        streamSessionId: SESSION_2,
        hostId: 'edge-a',
        active: true,
      };
    } else if (mutation === 'host_switched') {
      h.state.generationRow = {
        generationId: GEN_1,
        streamSessionId: SESSION_1,
        hostId: 'edge-b',
        active: true,
      };
    } else if (mutation === 'auth_revoked') {
      h.state.revoked = true;
    }

    await assert.rejects(stream.next(), (error: unknown) => {
      if (mutation === 'auth_revoked') return error instanceof UnauthorizedException;
      return error instanceof PublicHttpException && error.getStatus() === 503;
    });
  }

  // Static stream with metadataVersion=1 fails closed 503 if physical assignment takes over mid-stream before overlay
  {
    const h = createAssignedRoutingHarness();
    h.state.generationRow = null;
    h.state.previewSources = { [EXT_ID]: 'http://127.0.0.1:8001' };
    h.setFetch(
      async () =>
        new Response(
          `${JSON.stringify(assignedMediaPacket({ sessionId: SESSION_2, sequenceNumber: '1' }))}\n${JSON.stringify(assignedOverlayPacket({ sessionId: SESSION_2, sequenceNumber: '1' }))}\n`,
          { headers: { 'Content-Type': 'application/x-ndjson' } },
        ),
    );
    const stream = h.previewService.video('token', SITE_A, CAMERA_ID, undefined, {
      overlayVersion: 1,
    });
    const first = await stream.next();
    assert.equal(first.done, false);
    h.state.generationRow = {
      generationId: GEN_1,
      streamSessionId: SESSION_1,
      hostId: 'edge-a',
      active: true,
    };
    await assert.rejects(stream.next(), isHttpStatus(503));
  }

  // Unassigned browser-uplink fallback with metadataVersion=1 yields raw media-frame only, rejects invalid options with 400
  {
    const h = createAssignedRoutingHarness();
    h.state.browserUplinkEnabled = true;
    h.state.generationRow = null;
    h.state.browserFrameActive = true;

    await assert.rejects(
      h.previewService.video('token', SITE_A, CAMERA_ID, undefined, { overlayVersion: 2 }).next(),
      isHttpStatus(400),
    );

    const abort = new AbortController();
    const stream = h.previewService.video('token', SITE_A, CAMERA_ID, abort.signal, {
      overlayVersion: 1,
    });
    const f1 = await stream.next();
    assert.equal(f1.done, false);
    assert.equal(f1.value?.type, 'media-frame');
    assert.equal(f1.value?.sessionId, BROWSER_LEASE);
    assert.equal(h.state.fetchCalls.length, 0);
    abort.abort();
    await stream.return(undefined);
  }
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pullNdjsonStreamResponse(
  chunks: readonly unknown[],
  options: { headers?: Record<string, string>; onCancel?: () => void } = {},
): Response {
  const encoder = new TextEncoder();
  const encoded = chunks.map((chunk) => encoder.encode(`${JSON.stringify(chunk)}\n`));
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(ctrl) {
          if (index < encoded.length) {
            ctrl.enqueue(encoded[index++]!);
            return;
          }
          ctrl.close();
        },
        cancel() {
          options.onCancel?.();
        },
      },
      { highWaterMark: 0 },
    ),
    {
      headers: {
        'Content-Type': 'application/x-ndjson',
        ...options.headers,
      },
    },
  );
}

test('assigned source per-packet recheck overlaps independent DB/auth lookups and cuts packet latency without caching', async () => {
  const h = createAssignedRoutingHarness();
  let inFlight = 0;
  let maxConcurrent = 0;
  let measureLoop = false;
  let loopStartedAt = 0;
  let authCallsAtFetch = 0;
  let cameraReadsAtFetch = 0;

  const trackIo = async () => {
    if (!measureLoop) return;
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    try {
      await delay(80);
    } finally {
      inFlight -= 1;
    }
  };

  h.state.onAuthenticate = trackIo;
  h.state.onCameraGet = trackIo;
  h.state.onGenerationQuery = trackIo;

  h.setFetch(async () => {
    measureLoop = true;
    authCallsAtFetch = h.state.authCalls;
    cameraReadsAtFetch = h.state.cameraReads;
    loopStartedAt = Date.now();
    return pullNdjsonStreamResponse(
      [
        assignedMediaPacket({ sequenceNumber: '1' }),
        assignedOverlayPacket({ sequenceNumber: '1' }),
      ],
      { headers: { 'X-SmartSite-Worker-Generation': GEN_1 } },
    );
  });

  const stream = h.previewService.video('token', SITE_A, CAMERA_ID, undefined, {
    overlayVersion: 1,
  });
  try {
    const p1 = await stream.next();
    const p2 = await stream.next();
    const elapsedMs = Date.now() - loopStartedAt;

    assert.equal(p1.done, false);
    assert.equal(p1.value?.type, 'media-frame');
    assert.equal(p2.done, false);
    assert.equal(p2.value?.type, 'overlay-metadata');
    assert.equal(maxConcurrent, 3);
    assert.ok(
      elapsedMs < 420,
      `expected 2 overlapped 2-phase rechecks (<420ms), took ${elapsedMs}ms`,
    );
    assert.equal(h.state.authCalls - authCallsAtFetch, 4);
    assert.equal(h.state.cameraReads - cameraReadsAtFetch, 2);
  } finally {
    await stream.return(undefined);
  }
});

test('assigned source concurrent packet recheck fails closed on revocation/role-downgrade during I/O and prioritizes auth errors over camera failure', async () => {
  // Revocation triggered during concurrent cameras.get() or camera_worker_generation lookup must fail closed before yielding
  for (const triggerSource of ['camera', 'generation', 'role_downgrade'] as const) {
    const h = createAssignedRoutingHarness();
    let canceled = false;
    h.setFetch(async () =>
      pullNdjsonStreamResponse(
        [
          assignedMediaPacket({ sequenceNumber: '1' }),
          assignedOverlayPacket({ sequenceNumber: '1' }),
          assignedMediaPacket({ sequenceNumber: '2' }),
        ],
        {
          headers: { 'X-SmartSite-Worker-Generation': GEN_1 },
          onCancel: () => {
            canceled = true;
          },
        },
      ),
    );

    const stream = h.previewService.video('token', SITE_A, CAMERA_ID, undefined, {
      overlayVersion: 1,
    });
    try {
      const first = await stream.next();
      assert.equal(first.done, false);
      assert.equal(first.value?.type, 'media-frame');

      if (triggerSource === 'camera') {
        h.state.onCameraGet = async () => {
          await delay(15);
          h.state.revoked = true;
        };
      } else if (triggerSource === 'generation') {
        h.state.onGenerationQuery = async () => {
          await delay(15);
          h.state.revoked = true;
        };
      } else {
        h.state.onCameraGet = async () => {
          await delay(15);
          h.state.roleAssignments = [{ role: UserRole.WORKER, siteId: SITE_A }];
        };
      }

      await assert.rejects(stream.next(), (error: unknown) => {
        if (triggerSource === 'role_downgrade') return isHttpStatus(403)(error);
        return error instanceof UnauthorizedException;
      });
      assert.ok(canceled || h.upstreamAborted());
    } finally {
      await stream.return(undefined);
    }
  }

  // Error precedence: slower 401/403 in initialAuth still beats a faster 503 camera failure
  {
    const h = createAssignedRoutingHarness();
    let canceled = false;
    h.setFetch(async () =>
      pullNdjsonStreamResponse(
        [
          assignedMediaPacket({ sequenceNumber: '1' }),
          assignedOverlayPacket({ sequenceNumber: '1' }),
          assignedMediaPacket({ sequenceNumber: '2' }),
        ],
        {
          headers: { 'X-SmartSite-Worker-Generation': GEN_1 },
          onCancel: () => {
            canceled = true;
          },
        },
      ),
    );

    const stream = h.previewService.video('token', SITE_A, CAMERA_ID, undefined, {
      overlayVersion: 1,
    });
    try {
      const first = await stream.next();
      assert.equal(first.done, false);

      h.state.revoked = true;
      h.state.onAuthenticate = async () => {
        await delay(25);
      };
      h.state.onCameraGet = () => {
        h.state.camera.status = CameraStatus.INACTIVE;
      };

      await assert.rejects(stream.next(), UnauthorizedException);
      assert.ok(canceled || h.upstreamAborted());
    } finally {
      await stream.return(undefined);
    }
  }
});

test('assigned v2 viewers share one upstream, join on a line boundary and disconnect independently', async () => {
  const h = createAssignedRoutingHarness();
  let streams = 0;
  let source!: ReadableStreamDefaultController<Uint8Array>;
  h.setFetch(async () => {
    streams++;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          source = c;
        },
      }),
      {
        headers: { 'Content-Type': 'application/x-ndjson', 'X-SmartSite-Worker-Generation': GEN_1 },
      },
    );
  });
  const line = (n: number) =>
    Buffer.from(
      JSON.stringify({
        type: 'media-frame',
        mediaVersion: 1,
        cameraExternalId: EXT_ID,
        sessionId: SESSION_1,
        sequenceNumber: String(n),
        capturedAt: new Date().toISOString(),
        width: 120,
        height: 80,
        imageDataUrl: JPEG_DATA_URL,
      }) + '\n',
    );
  const views = Array.from({ length: 8 }, (_, i) =>
    h.previewService.videoV2Emissions('token' + i, SITE_A, CAMERA_ID),
  );
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    const first = views[0]!.next();
    await tick();
    const partial = line(1);
    source.enqueue(partial.subarray(0, 10));
    await tick();
    const others = Promise.allSettled(views.slice(1).map((v) => v.next()));
    await tick();
    assert.equal(streams, 1);
    await assert.rejects(
      h.previewService.videoV2Emissions('extra', SITE_A, CAMERA_ID).next(),
      isHttpStatus(429),
    );
    source.enqueue(partial.subarray(10));
    assert.equal((await first).value?.[0].sequenceNumber, '1');
    await views[0]!.return(undefined);
    assert.equal(h.upstreamAborted(), false);
    const oldOverlay = Buffer.from(
      JSON.stringify({
        type: 'overlay-metadata',
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
        sourceKind: 'LIVE',
        cameraExternalId: EXT_ID,
        sessionId: SESSION_1,
        sequenceNumber: '1',
        capturedAt: new Date().toISOString(),
        width: 120,
        height: 80,
        zoneAnchor: 'BOX_CENTER',
        zonePolygons: [],
        detections: [],
        zoneDetections: [],
      }) + '\n',
    );
    source.enqueue(Buffer.concat([oldOverlay, line(2), oldOverlay]));
    for (const reply of await others) {
      assert.equal(reply.status, 'fulfilled');
      assert.equal(reply.value.value?.[0].sequenceNumber, '2');
    }
    h.state.revokedTokens.add('token1');
    const revoked = assert.rejects(views[1]!.next(), UnauthorizedException);
    const authorized = views[2]!.next();
    source.enqueue(line(3));
    await revoked;
    assert.equal((await authorized).value?.[0].sequenceNumber, '3');
    assert.equal(streams, 1);
    assert.equal(h.upstreamAborted(), false);
  } finally {
    h.previewService.onModuleDestroy();
    await Promise.allSettled(views.map((v) => v.return(undefined)));
  }
  assert.equal(h.upstreamAborted(), true);
});
