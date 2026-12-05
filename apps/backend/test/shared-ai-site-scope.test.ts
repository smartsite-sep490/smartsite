import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager, QueryRunner } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import type { AuthService } from '../src/modules/auth/auth.service.js';
import {
  ALL_SITES_WILDCARD,
  hostSupportsSite,
  isWildcardSiteScope,
  sourceHostSiteIdsSchema,
  sourceHostsSchema,
} from '../src/modules/cameras/camera-source-contract.js';
import {
  requireAssignedConfigurationAuthority,
  requireAssignedGenerationScope,
} from '../src/modules/cameras/camera-assigned-configuration-authority.js';
import {
  configuredSiteSourceHosts,
  resolveCameraUpstreamSource,
} from '../src/modules/cameras/camera-assigned-preview-source.js';
import { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import {
  BROWSER_DISPATCH_LOCK_SQL,
  BROWSER_DISPATCH_METADATA_LIMIT,
  hostsForSite,
  listFreshAuthorizedBrowserCaptures,
  parseValidatedBrowserSourceHosts,
} from '../src/modules/cameras/camera-browser-worker-dispatch.js';
import {
  CameraBrowserWorkerRuntime,
  type BrowserWorkerHostFactory,
  type BrowserWorkerSupervisorFactory,
} from '../src/modules/cameras/camera-browser-worker-runtime.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraSourceService } from '../src/modules/cameras/camera-source.service.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_NEW = '99999999-9999-4999-8999-999999999999';
const CAM_NEW = '22222222-2222-4222-8222-222222222299';
const GEN_1 = '33333333-3333-4333-8333-333333333301';
const SESSION_1 = '44444444-4444-4444-8444-444444444401';
const PROBE_RECEIPT_1 = '55555555-5555-4555-8555-555555555501';
const ACTIVATION_CMD_1 = '66666666-6666-4666-8666-666666666601';
const SECRET = 'S'.repeat(43);
const SECRET_SHA256 = createHash('sha256').update(SECRET).digest('hex');
const READER_SECRET = 'R'.repeat(43);
const READER_SHA256 = createHash('sha256').update(READER_SECRET).digest('hex');
const SERVICE_TOKEN = 'shared-ai-site-scope-service-token-123456';
const NOW_MS = Date.parse('2026-11-30T12:00:00.000Z');

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x00, 0xff, 0xd9,
]);

test('sourceHostsSchema and hostSupportsSite accept explicit ["*"] or UUID lists and reject mixed or malformed wildcards', () => {
  assert.equal(ALL_SITES_WILDCARD, '*');
  assert.deepEqual(sourceHostsSchema.parse([]), []);

  const parsedUuid = sourceHostsSchema.parse([
    {
      id: 'edge-a',
      label: 'Edge A',
      siteIds: [SITE_A.toUpperCase()],
      origin: 'https://edge-a.example',
    },
  ]);
  assert.equal(parsedUuid.length, 1);
  assert.equal(isWildcardSiteScope(parsedUuid[0]!.siteIds), false);
  assert.equal(hostSupportsSite(parsedUuid[0]!, SITE_A), true);
  assert.equal(hostSupportsSite(parsedUuid[0]!, SITE_NEW), false);

  const parsedWild = sourceHostsSchema.parse([
    {
      id: 'shared-host',
      label: 'Shared Host',
      siteIds: ['*'],
      origin: 'https://shared-ai.example',
    },
  ]);
  assert.equal(parsedWild.length, 1);
  assert.equal(isWildcardSiteScope(parsedWild[0]!.siteIds), true);
  assert.equal(hostSupportsSite(parsedWild[0]!, SITE_A), true);
  assert.equal(hostSupportsSite(parsedWild[0]!, SITE_NEW), true);
  assert.equal(hostSupportsSite(parsedWild[0]!, SITE_NEW.toUpperCase()), true);
  assert.equal(hostSupportsSite(parsedWild[0]!, '*'), false);
  assert.equal(hostSupportsSite(parsedWild[0]!, 'not-a-uuid'), false);

  // Unparsed mixed/invalid siteIds passed directly to helper fail closed.
  assert.equal(isWildcardSiteScope(['*', SITE_A]), false);
  assert.equal(hostSupportsSite({ siteIds: [] }, SITE_NEW), false);
  assert.equal(hostSupportsSite({ siteIds: ['*', SITE_A] }, SITE_NEW), false);
  assert.equal(hostSupportsSite({ siteIds: [SITE_A, '*'] }, SITE_A), false);
  assert.equal(hostSupportsSite({ siteIds: ['*', '*'] }, SITE_NEW), false);

  for (const badSiteIds of [
    [],
    ['*', SITE_A],
    [SITE_A, '*'],
    ['*', '*'],
    [' * '],
    ['**'],
    ['all'],
    ['not-a-uuid'],
  ]) {
    assert.equal(
      sourceHostSiteIdsSchema.safeParse(badSiteIds).success,
      false,
      `siteIds=${JSON.stringify(badSiteIds)} must be rejected`,
    );
    assert.equal(
      sourceHostsSchema.safeParse([
        { id: 'bad-host', label: 'Bad', siteIds: badSiteIds, origin: 'https://edge.example' },
      ]).success,
      false,
      `sourceHostsSchema must reject siteIds=${JSON.stringify(badSiteIds)}`,
    );
  }
});

test('CameraSourceService.list supports wildcard host on a new Site while preserving user role and camera ownership checks', async () => {
  const buildService = (
    hostsValue: unknown,
    roleSiteId: string = SITE_NEW,
    cameraSiteId: string = SITE_NEW,
  ) => {
    let fetchCalls = 0;
    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'test',
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify(hostsValue),
    });
    const auth = {
      authenticate: async () => ({
        user: {
          mustChangePassword: false,
          roleAssignments: [{ role: UserRole.SITE_MANAGER, siteId: roleSiteId }],
        },
      }),
    } as unknown as AuthService;
    const cameras = {
      get: async () => ({
        id: CAM_NEW,
        siteId: cameraSiteId,
        externalId: 'cam-new-1',
      }),
    } as unknown as CameraConfigurationService;
    const fetcher = (async (url: string | URL) => {
      fetchCalls += 1;
      assert.equal(new URL(String(url)).origin, 'http://127.0.0.1:62035');
      return Response.json({
        schemaVersion: '1.0.0',
        hostId: 'shared-edge',
        label: 'Shared Edge',
        sourceKinds: ['WEBCAM'],
        webcams: [],
        videos: [],
        browserCameraSupported: false,
        applySupported: true,
      });
    }) as typeof fetch;
    return {
      service: new CameraSourceService(config, auth, cameras, fetcher),
      fetchCalls: () => fetchCalls,
    };
  };

  // Exact SITE_A host still denies SITE_NEW (default deny preserved).
  const exact = buildService([
    {
      id: 'shared-edge',
      label: 'Exact Host',
      siteIds: [SITE_A],
      origin: 'http://127.0.0.1:62035',
    },
  ]);
  const exactResult = await exact.service.list('tok', SITE_NEW, CAM_NEW);
  assert.deepEqual(exactResult.hosts, []);
  assert.equal(exact.fetchCalls(), 0);

  // Wildcard host serves brand-new SITE_NEW + CAM_NEW for authorized SITE_MANAGER.
  const wild = buildService([
    {
      id: 'shared-edge',
      label: 'Shared Edge',
      siteIds: ['*'],
      origin: 'http://127.0.0.1:62035',
    },
  ]);
  const wildResult = await wild.service.list('tok', SITE_NEW, CAM_NEW);
  assert.equal(wildResult.hosts.length, 1);
  assert.equal(wildResult.hosts[0]?.id, 'shared-edge');
  assert.equal(wildResult.hosts[0]?.available, true);
  assert.equal(wild.fetchCalls(), 1);

  // Wildcard host grants NO user access: SITE_MANAGER on SITE_A is STILL denied 403 for SITE_NEW.
  const crossRole = buildService(
    [
      {
        id: 'shared-edge',
        label: 'Shared Edge',
        siteIds: ['*'],
        origin: 'http://127.0.0.1:62035',
      },
    ],
    SITE_A,
    SITE_NEW,
  );
  await assert.rejects(
    crossRole.service.list('tok', SITE_NEW, CAM_NEW),
    (e) => e instanceof PublicHttpException && e.getStatus() === 403,
  );
  assert.equal(crossRole.fetchCalls(), 0);

  // Wildcard host preserves camera-site ownership: SITE_MANAGER on SITE_NEW cannot read SITE_A camera.
  const crossCam = buildService(
    [
      {
        id: 'shared-edge',
        label: 'Shared Edge',
        siteIds: ['*'],
        origin: 'http://127.0.0.1:62035',
      },
    ],
    SITE_NEW,
    SITE_A,
  );
  await assert.rejects(
    crossCam.service.list('tok', SITE_NEW, CAM_NEW),
    (e) => e instanceof PublicHttpException && e.getStatus() === 404,
  );
  assert.equal(crossCam.fetchCalls(), 0);

  // Invalid mixed wildcard fails closed with 503 SERVICE_UNAVAILABLE.
  const mixed = buildService([
    {
      id: 'shared-edge',
      label: 'Bad Mixed',
      siteIds: ['*', SITE_A],
      origin: 'http://127.0.0.1:62035',
    },
  ]);
  await assert.rejects(
    mixed.service.list('tok', SITE_NEW, CAM_NEW),
    (e) => e instanceof PublicHttpException && e.getStatus() === 503,
  );
  assert.equal(mixed.fetchCalls(), 0);
});

test('requireAssignedGenerationScope and Authority honor wildcard host while enforcing secret and rejecting mixed wildcards', async () => {
  const buildManager = (mode: 'physical' | 'browser') =>
    ({
      queryRunner: { isTransactionActive: true },
      async query(sql: string) {
        if (sql.includes('FROM camera c JOIN camera_worker_generation g')) {
          return [
            {
              digest: SECRET_SHA256,
              physicalHostId: mode === 'physical' ? 'shared-edge' : null,
              physicalSourceKind: mode === 'physical' ? 'LIVE' : null,
              physicalSourceRevision: mode === 'physical' ? '1' : null,
              physicalProbeReceiptId: mode === 'physical' ? PROBE_RECEIPT_1 : null,
              physicalActivationCommandId: mode === 'physical' ? ACTIVATION_CMD_1 : null,
              browserReaderDigest: mode === 'browser' ? READER_SHA256 : null,
              browserHostId: mode === 'browser' ? 'shared-edge' : null,
              now: new Date(NOW_MS),
            },
          ];
        }
        if (sql.includes('FROM camera_browser_uplink_frame')) {
          return [{ leaseId: SESSION_1 }];
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    }) as unknown as EntityManager;

  const credential = {
    siteId: SITE_NEW,
    cameraId: CAM_NEW,
    generationId: GEN_1,
    streamSessionId: SESSION_1,
    secret: SECRET,
  };

  for (const mode of ['physical', 'browser'] as const) {
    const manager = buildManager(mode);
    // Exact SITE_A host denies SITE_NEW.
    await assert.rejects(
      requireAssignedGenerationScope(manager, credential, [
        { id: 'shared-edge', siteIds: [SITE_A] },
      ]),
      (e) => e instanceof PublicHttpException && e.getStatus() === 401,
    );
    // Unparsed mixed wildcard denies fail-closed.
    await assert.rejects(
      requireAssignedGenerationScope(manager, credential, [
        { id: 'shared-edge', siteIds: ['*', SITE_A] },
      ]),
      (e) => e instanceof PublicHttpException && e.getStatus() === 401,
    );
    // Explicit ['*'] authorizes both scope and full credential check on SITE_NEW.
    const digest = await requireAssignedGenerationScope(manager, credential, [
      { id: 'shared-edge', siteIds: ['*'] },
    ]);
    assert.equal(digest, SECRET_SHA256);
    await requireAssignedConfigurationAuthority(manager, credential, [
      { id: 'shared-edge', siteIds: ['*'] },
    ]);
    // Wrong secret STILL fails 401 even when host is ['*'].
    await assert.rejects(
      requireAssignedConfigurationAuthority(manager, { ...credential, secret: 'X'.repeat(43) }, [
        { id: 'shared-edge', siteIds: ['*'] },
      ]),
      (e) => e instanceof PublicHttpException && e.getStatus() === 401,
    );
  }
});

test('configuredSiteSourceHosts and resolveCameraUpstreamSource honor wildcard host and fail closed on invalid/SSRF configs', async () => {
  const wildcardConfig = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
      { id: 'shared-edge', label: 'Shared', siteIds: ['*'], origin: 'http://127.0.0.1:62035' },
    ]),
  });
  const exactOtherConfig = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
      { id: 'shared-edge', label: 'Exact A', siteIds: [SITE_A], origin: 'http://127.0.0.1:62035' },
    ]),
  });
  const badMixedConfig = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
      {
        id: 'shared-edge',
        label: 'Bad Mix',
        siteIds: ['*', SITE_A],
        origin: 'http://127.0.0.1:62035',
      },
    ]),
  });
  const ssrfConfig = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
      { id: 'shared-edge', label: 'SSRF', siteIds: ['*'], origin: 'http://10.0.0.5:8000' },
    ]),
  });

  assert.deepEqual(configuredSiteSourceHosts(wildcardConfig, SITE_NEW), [
    { id: 'shared-edge', origin: 'http://127.0.0.1:62035' },
  ]);
  assert.deepEqual(configuredSiteSourceHosts(exactOtherConfig, SITE_NEW), []);
  assert.deepEqual(configuredSiteSourceHosts(badMixedConfig, SITE_NEW), []);
  assert.deepEqual(configuredSiteSourceHosts(ssrfConfig, SITE_NEW), []);

  const db = {
    async query() {
      return [
        {
          generationId: GEN_1,
          streamSessionId: SESSION_1,
          hostId: 'shared-edge',
          active: true,
        },
      ];
    },
  } as unknown as DataSource;

  const resolved = await resolveCameraUpstreamSource(
    wildcardConfig,
    db,
    SITE_NEW,
    CAM_NEW,
    'cam-new-1',
  );
  assert.equal(resolved.kind, 'ASSIGNED');
  if (resolved.kind === 'ASSIGNED') {
    assert.equal(resolved.assignment.hostId, 'shared-edge');
    assert.equal(resolved.assignment.origin, 'http://127.0.0.1:62035');
  }

  for (const badConfig of [exactOtherConfig, badMixedConfig, ssrfConfig]) {
    const failResolved = await resolveCameraUpstreamSource(
      badConfig,
      db,
      SITE_NEW,
      CAM_NEW,
      'cam-new-1',
    );
    assert.equal(failResolved.kind, 'ASSIGNED_UNAVAILABLE');
  }
});

test('CameraBrowserUplinkService honors wildcard host dynamically while preserving disabled flag and mixed wildcard fail-closed guards', async () => {
  const buildUplink = (options: {
    uplinkEnabled?: boolean;
    applyEnabled?: boolean;
    sourceHosts?: unknown;
  }) => {
    const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const config = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'test',
      BROWSER_CAMERA_UPLINK_ENABLED: options.uplinkEnabled ?? true,
      SMARTSITE_AI_SOURCE_APPLY_ENABLED: options.applyEnabled ?? true,
      SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify(options.sourceHosts ?? []),
      AI_CONFIGURATION_CAMERA_IDS: [],
      SMARTSITE_AI_PREVIEW_SOURCES: {},
      SMARTSITE_AI_SERVICE_TOKEN: SERVICE_TOKEN,
    } as unknown as BackendEnvironment);

    const db = {
      async query(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        if (sql.includes('UPDATE camera_browser_uplink_frame AS target')) {
          return [[{ lease_id: SESSION_1 }], 1];
        }
        if (sql.includes('SELECT f.site_id AS "siteId"')) {
          return [
            {
              siteId: SITE_NEW,
              cameraId: CAM_NEW,
              cameraExternalId: 'cam-new-browser',
              leaseId: SESSION_1,
            },
          ];
        }
        if (sql.includes('FROM camera_browser_uplink_frame f')) {
          return [
            {
              lease_id: SESSION_1,
              sequence: '1',
              captured_at: new Date(NOW_MS - 100),
              camera_external_id: 'cam-new-browser',
              width: 640,
              height: 480,
              jpeg_bytes: VALID_JPEG,
            },
          ];
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    } as unknown as DataSource;

    const service = new CameraBrowserUplinkService(
      config,
      {} as AuthService,
      {} as CameraConfigurationService,
      db,
      () => NOW_MS,
    );
    return { service, queries };
  };

  // Disabled flags with wildcard host must fail closed with ZERO DB queries.
  for (const disabled of [
    { uplinkEnabled: false, applyEnabled: true },
    { uplinkEnabled: true, applyEnabled: false },
  ]) {
    const off = buildUplink({
      ...disabled,
      sourceHosts: [
        { id: 'shared-edge', label: 'Shared', siteIds: ['*'], origin: 'http://127.0.0.1:62041' },
      ],
    });
    assert.equal(
      await off.service.findAssignableBrowserLease(SITE_NEW, CAM_NEW, 'shared-edge'),
      null,
    );
    assert.equal(off.queries.length, 0);
    if (!disabled.uplinkEnabled) {
      assert.equal(
        await off.service.readClaimedBrowserFrame(SITE_NEW, CAM_NEW, SESSION_1, 0, READER_SECRET),
        null,
      );
      assert.equal(off.queries.length, 0);
    }
  }

  // Invalid mixed wildcard and foreign exact host fail closed with zero DB queries.
  for (const deniedHosts of [
    [{ id: 'shared-edge', label: 'Exact A', siteIds: [SITE_A], origin: 'http://127.0.0.1:62041' }],
    [
      {
        id: 'shared-edge',
        label: 'Bad Mix',
        siteIds: ['*', SITE_A],
        origin: 'http://127.0.0.1:62041',
      },
    ],
  ]) {
    const denied = buildUplink({ sourceHosts: deniedHosts });
    assert.equal(
      await denied.service.findAssignableBrowserLease(SITE_NEW, CAM_NEW, 'shared-edge'),
      null,
    );
    assert.equal(
      await denied.service.claimBrowserFrameReader(
        SITE_NEW,
        CAM_NEW,
        SESSION_1,
        READER_SECRET,
        false,
        'shared-edge',
      ),
      false,
    );
    assert.equal(
      await denied.service.readClaimedBrowserFrame(SITE_NEW, CAM_NEW, SESSION_1, 0, READER_SECRET),
      null,
    );
    assert.equal(denied.queries.length, 0);
  }

  // Valid wildcard host allows dynamic lookup, claim, and claimed frame read for SITE_NEW.
  const wild = buildUplink({
    sourceHosts: [
      { id: 'shared-edge', label: 'Shared', siteIds: ['*'], origin: 'http://127.0.0.1:62041' },
    ],
  });
  const found = await wild.service.findAssignableBrowserLease(SITE_NEW, CAM_NEW, 'shared-edge');
  assert.equal(found?.siteId, SITE_NEW);
  assert.equal(found?.cameraId, CAM_NEW);
  const claimed = await wild.service.claimBrowserFrameReader(
    SITE_NEW,
    CAM_NEW,
    SESSION_1,
    READER_SECRET,
    false,
    'shared-edge',
  );
  assert.equal(claimed, true);
  const frame = await wild.service.readClaimedBrowserFrame(
    SITE_NEW,
    CAM_NEW,
    SESSION_1,
    0,
    READER_SECRET,
  );
  assert.equal(frame?.cameraExternalId, 'cam-new-browser');
  assert.deepEqual(frame?.jpegBytes, VALID_JPEG);
});

test('CameraBrowserWorkerRuntime supports wildcard all-sites discovery, keeps renewing across ticks via hostSupportsSite, and stops cleanly when narrowed', async () => {
  const state = {
    uplinkEnabled: true,
    applyEnabled: true,
    hosts: [
      {
        id: 'host-exact',
        label: 'Host Exact A',
        siteIds: [SITE_A],
        origin: 'https://host-exact.example',
      },
      { id: 'host-wild', label: 'Host Wild', siteIds: ['*'], origin: 'https://host-wild.example' },
    ] as Array<{ id: string; label: string; siteIds: string[]; origin: string }>,
    candidates: [
      { siteId: SITE_NEW, cameraId: CAM_NEW, cameraExternalId: 'cam-new', leaseId: SESSION_1 },
    ],
    queries: [] as Array<{ sql: string; params: unknown[] }>,
    stops: [] as string[],
    starts: [] as Array<{ origin: string; siteId: string; cameraId: string }>,
    locksHeld: new Set<string>(),
  };

  const config = {
    get(key: keyof BackendEnvironment) {
      if (key === 'NODE_ENV') return 'test';
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.uplinkEnabled;
      if (key === 'SMARTSITE_AI_SOURCE_APPLY_ENABLED') return state.applyEnabled;
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return SERVICE_TOKEN;
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return {};
      if (key === 'SMARTSITE_AI_SOURCE_HOSTS') return JSON.stringify(state.hosts);
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  assert.equal(
    parseValidatedBrowserSourceHosts({
      get: (key: keyof BackendEnvironment) =>
        key === 'SMARTSITE_AI_SOURCE_HOSTS'
          ? JSON.stringify([
              { id: 'bad', label: 'Bad', siteIds: ['*', SITE_A], origin: 'https://bad.example' },
            ])
          : 'test',
    }).length,
    0,
  );

  const parsedHosts = parseValidatedBrowserSourceHosts(config);
  assert.equal(parsedHosts.length, 2);
  assert.deepEqual(
    hostsForSite(parsedHosts, SITE_NEW).map((h) => h.id),
    ['host-wild'],
  );
  assert.deepEqual(
    hostsForSite(parsedHosts, SITE_A).map((h) => h.id),
    ['host-exact', 'host-wild'],
  );

  const database = {
    createQueryRunner(): QueryRunner {
      const client = Object.assign(new EventEmitter(), { processID: 42 });
      return {
        databaseConnection: client,
        async connect() {},
        async query(sql: string, params: unknown[] = []) {
          if (sql.includes('pg_backend_pid()')) return [{ pid: 42 }];
          state.queries.push({ sql, params });
          if (sql.includes('pg_try_advisory_lock')) {
            assert.equal(sql.includes(BROWSER_DISPATCH_LOCK_SQL), true);
            const cam = String(params[0]);
            if (state.locksHeld.has(cam)) return [{ acquired: false }];
            state.locksHeld.add(cam);
            return [{ acquired: true }];
          }
          if (sql.includes('pg_advisory_unlock')) {
            state.locksHeld.delete(String(params[0]));
            return [{ pg_advisory_unlock: true }];
          }
          return [];
        },
        async release() {},
      } as unknown as QueryRunner;
    },
    async query(sql: string, params: unknown[] = []) {
      state.queries.push({ sql, params });
      if (
        sql.includes('FROM camera_browser_uplink_frame f') &&
        sql.includes('ORDER BY f.updated_at ASC')
      ) {
        assert.equal(sql.includes('jpeg_bytes'), false);
        assert.equal(sql.includes('ANY($1::uuid[])'), false);
        assert.equal(params[1], BROWSER_DISPATCH_METADATA_LIMIT);
        return state.candidates;
      }
      if (sql.includes('FROM camera_browser_uplink_frame f') && sql.includes('f.camera_id = $1')) {
        return [{ cameraExternalId: 'cam-new', leaseId: SESSION_1 }];
      }
      if (sql.includes('FROM camera_worker_generation g')) {
        return [];
      }
      return [];
    },
  } as unknown as DataSource;

  // Also test exact-only SQL shape uses ANY($1::uuid[]) directly via helper.
  const exactOnlyQueries: Array<{ sql: string; params: unknown[] }> = [];
  await listFreshAuthorizedBrowserCaptures(
    {
      async query(sql: string, params: unknown[] = []) {
        exactOnlyQueries.push({ sql, params });
        return [];
      },
    } as unknown as DataSource,
    [{ id: 'exact', origin: 'https://exact.example', siteIds: [SITE_A] }],
    new Date(NOW_MS),
  );
  assert.equal(exactOnlyQueries.length, 1);
  assert.equal(exactOnlyQueries[0]!.sql.includes('f.site_id = ANY($1::uuid[])'), true);
  assert.deepEqual(exactOnlyQueries[0]!.params[0], [SITE_A]);
  assert.equal(exactOnlyQueries[0]!.params[2], BROWSER_DISPATCH_METADATA_LIMIT);

  let reconcileCalls = 0;
  let closedCount = 0;
  const createHost: BrowserWorkerHostFactory = (origin) => ({
    async start(cmd) {
      state.starts.push({ origin, siteId: cmd.siteId, cameraId: cmd.cameraId });
    },
    async stop(_siteId, _cameraId, generationId) {
      state.stops.push(`${origin}:${generationId}`);
    },
    async state() {
      return 'RUNNING';
    },
  });
  let activeWorker: { stop(): Promise<void> } | undefined;
  const createSupervisor: BrowserWorkerSupervisorFactory = (_camera, _capture, _db, launch) =>
    ({
      async reconcile() {
        reconcileCalls += 1;
        if (reconcileCalls === 1) {
          activeWorker = await launch(
            { leaseId: SESSION_1, readerSecret: READER_SECRET },
            {
              workerGenerationId: GEN_1,
              streamSessionId: SESSION_1,
              secret: SECRET,
              expiresAt: new Date(NOW_MS + 60_000).toISOString(),
            },
          );
        }
        return undefined;
      },
      async close() {
        closedCount += 1;
        if (activeWorker) {
          await activeWorker.stop();
          activeWorker = undefined;
        }
      },
    }) as unknown as ReturnType<BrowserWorkerSupervisorFactory>;

  const logger = { warn() {}, error() {} } as unknown as Logger;
  const runtime = new CameraBrowserWorkerRuntime(
    config,
    database,
    {} as CameraBrowserUplinkService,
    {
      isConfigurationReady: async () => true,
      clock: () => NOW_MS,
      createHost,
      createSupervisor,
      logger,
    },
  );

  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 1);
  assert.equal(state.starts.length, 1);
  assert.equal(state.starts[0]!.origin, 'https://host-wild.example');
  assert.equal(state.starts[0]!.siteId, SITE_NEW);
  assert.equal(closedCount, 0);

  // Tick 2: reconcileOwned must see wildcard host is STILL valid via hostSupportsSite (no close!).
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 1);
  assert.equal(reconcileCalls, 2);
  assert.equal(closedCount, 0);
  assert.equal(state.stops.length, 0);

  // Disabled flag with wildcard active closes owner cleanly; invalid mixed wildcard closes owner cleanly too.
  state.hosts = [
    {
      id: 'host-exact',
      label: 'Exact Only',
      siteIds: [SITE_A],
      origin: 'https://host-exact.example',
    },
  ];
  await runtime.tick();
  await runtime.waitForIdle();
  assert.equal(runtime.activeCount(), 0);
  assert.equal(closedCount, 1);
  assert.equal(state.locksHeld.size, 0);

  // When disabled with zero owners, tick does zero DB queries even with wildcard config.
  state.hosts = [
    { id: 'host-wild', label: 'Wild', siteIds: ['*'], origin: 'https://host-wild.example' },
  ];
  state.uplinkEnabled = false;
  const queriesBeforeDisabled = state.queries.length;
  assert.equal(await runtime.tick(), false);
  assert.equal(state.queries.length, queriesBeforeDisabled);

  // Re-enable with invalid mixed wildcard -> zero DB queries.
  state.uplinkEnabled = true;
  state.hosts = [
    {
      id: 'host-wild',
      label: 'Mixed',
      siteIds: ['*', SITE_A],
      origin: 'https://host-wild.example',
    },
  ];
  assert.equal(await runtime.tick(), false);
  assert.equal(state.queries.length, queriesBeforeDisabled);
});
