import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import type { AuthService } from '../src/modules/auth/auth.service.js';
import { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '11111111-1111-4111-8111-222222222222';
const CAMERA_DYNAMIC = '22222222-2222-4222-8222-222222222221';
const CAMERA_STATIC = '22222222-2222-4222-8222-222222222222';
const LEASE_ID = '33333333-3333-4333-8333-333333333333';
const SECRET = 'R'.repeat(43);
const DIGEST = createHash('sha256').update(SECRET).digest('hex');
const NOW_MS = Date.parse('2026-11-30T11:00:00.000Z');

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x00, 0xff, 0xd9,
]);

function buildHarness(options: {
  sourceApplyEnabled?: boolean;
  sourceHostsRaw?: string | undefined;
  allowedCameraIds?: readonly string[];
  previewSources?: Record<string, string>;
  externalId?: string;
  returnFrame?: boolean;
}) {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    BROWSER_CAMERA_UPLINK_ENABLED: true,
    SMARTSITE_AI_SOURCE_APPLY_ENABLED: options.sourceApplyEnabled ?? true,
    SMARTSITE_AI_SOURCE_HOSTS:
      options.sourceHostsRaw === undefined
        ? JSON.stringify([
            {
              id: 'edge-browser-a',
              label: 'Edge Browser A',
              origin: 'http://127.0.0.1:62041',
              siteIds: [SITE_A],
            },
          ])
        : options.sourceHostsRaw,
    AI_CONFIGURATION_CAMERA_IDS: [...(options.allowedCameraIds ?? [])],
    SMARTSITE_AI_PREVIEW_SOURCES: options.previewSources ?? {},
    SMARTSITE_AI_SERVICE_TOKEN: 'synthetic-token',
  } as unknown as BackendEnvironment);

  const database = {
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql, params });
      if (sql.includes('UPDATE camera_browser_uplink_frame AS target')) {
        return [[{ lease_id: LEASE_ID }], 1];
      }
      if (sql.includes('SELECT f.site_id AS "siteId"')) {
        return [
          {
            siteId: SITE_A,
            cameraId: String(params?.[0] ?? CAMERA_DYNAMIC),
            cameraExternalId: options.externalId ?? 'cam-dynamic-01',
            leaseId: LEASE_ID,
          },
        ];
      }
      if (sql.includes('FROM camera_browser_uplink_frame f')) {
        if (options.returnFrame === false) return [];
        return [
          {
            lease_id: LEASE_ID,
            sequence: '1',
            captured_at: new Date(NOW_MS - 100),
            camera_external_id: options.externalId ?? 'cam-dynamic-01',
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
    database,
    () => NOW_MS,
  );
  return { service, queries };
}

test('findAssignableBrowserLease and claimBrowserFrameReader accept validated configured Site host without static camera env and fail closed otherwise', async () => {
  const ok = buildHarness({ allowedCameraIds: [] });
  assert.deepEqual(
    await ok.service.findAssignableBrowserLease(
      SITE_A.toUpperCase(),
      CAMERA_DYNAMIC,
      'edge-browser-a',
    ),
    {
      siteId: SITE_A.toUpperCase(),
      cameraId: CAMERA_DYNAMIC,
      cameraExternalId: 'cam-dynamic-01',
      leaseId: LEASE_ID,
    },
  );
  assert.equal(
    await ok.service.claimBrowserFrameReader(
      SITE_A,
      CAMERA_DYNAMIC,
      LEASE_ID,
      SECRET,
      true,
      'edge-browser-a',
    ),
    true,
  );
  assert.deepEqual(
    await ok.service.findRenewableBrowserLease(
      SITE_A.toUpperCase(),
      CAMERA_DYNAMIC,
      LEASE_ID,
      SECRET,
      'edge-browser-a',
    ),
    {
      siteId: SITE_A,
      cameraId: CAMERA_DYNAMIC,
      cameraExternalId: 'cam-dynamic-01',
      leaseId: LEASE_ID,
    },
  );
  const renewStaticDenied = buildHarness({
    allowedCameraIds: [],
    previewSources: { 'cam-dynamic-01': 'http://127.0.0.1:62099' },
  });
  assert.equal(
    await renewStaticDenied.service.findRenewableBrowserLease(
      SITE_A,
      CAMERA_DYNAMIC,
      LEASE_ID,
      SECRET,
      'edge-browser-a',
    ),
    null,
  );

  // Without hostId, non-static camera stays denied.
  const withoutHost = buildHarness({ allowedCameraIds: [] });
  assert.equal(await withoutHost.service.findAssignableBrowserLease(SITE_A, CAMERA_DYNAMIC), null);
  assert.equal(
    await withoutHost.service.findRenewableBrowserLease(SITE_A, CAMERA_DYNAMIC, LEASE_ID, SECRET),
    null,
  );
  assert.equal(
    await withoutHost.service.claimBrowserFrameReader(SITE_A, CAMERA_DYNAMIC, LEASE_ID, SECRET),
    false,
  );
  assert.equal(withoutHost.queries.length, 0);

  // Explicit unauthorized hostId must NOT fall back to static allowlist.
  const explicitDenied = buildHarness({ allowedCameraIds: [CAMERA_STATIC] });
  for (const deniedArgs of [
    ['wrong-host', SITE_A, CAMERA_STATIC],
    ['bad host!', SITE_A, CAMERA_STATIC],
    ['edge-browser-a', SITE_B, CAMERA_STATIC],
  ] as const) {
    assert.equal(
      await explicitDenied.service.findAssignableBrowserLease(
        deniedArgs[1],
        deniedArgs[2],
        deniedArgs[0],
      ),
      null,
    );
    assert.equal(
      await explicitDenied.service.findRenewableBrowserLease(
        deniedArgs[1],
        deniedArgs[2],
        LEASE_ID,
        SECRET,
        deniedArgs[0],
      ),
      null,
    );
    assert.equal(
      await explicitDenied.service.claimBrowserFrameReader(
        deniedArgs[1],
        deniedArgs[2],
        LEASE_ID,
        SECRET,
        false,
        deniedArgs[0],
      ),
      false,
    );
  }
  assert.equal(explicitDenied.queries.length, 0);

  // Disabled SMARTSITE_AI_SOURCE_APPLY_ENABLED, malformed JSON, or duplicate hosts fail closed.
  for (const badEnv of [
    { sourceApplyEnabled: false },
    { sourceHostsRaw: '{invalid' },
    {
      sourceHostsRaw: JSON.stringify([
        {
          id: 'edge-browser-a',
          label: 'Dup 1',
          origin: 'http://127.0.0.1:62041',
          siteIds: [SITE_A],
        },
        {
          id: 'edge-browser-a',
          label: 'Dup 2',
          origin: 'http://127.0.0.1:62042',
          siteIds: [SITE_B],
        },
      ]),
    },
  ]) {
    const h = buildHarness({ allowedCameraIds: [], ...badEnv });
    assert.equal(
      await h.service.findAssignableBrowserLease(SITE_A, CAMERA_DYNAMIC, 'edge-browser-a'),
      null,
    );
    assert.equal(h.queries.length, 0);
  }
});

test('readClaimedBrowserFrame enforces active host-bound browser generation authority for non-static cameras while preserving legacy static path', async () => {
  // Non-static camera with configured Site host appends current generation + browser_host_id + non-physical guard.
  const dynamicOk = buildHarness({ allowedCameraIds: [] });
  const frame = await dynamicOk.service.readClaimedBrowserFrame(
    SITE_A,
    CAMERA_DYNAMIC,
    LEASE_ID,
    0,
    SECRET,
  );
  assert.equal(frame?.leaseId, LEASE_ID);
  assert.equal(dynamicOk.queries.length, 1);
  assert.equal(
    dynamicOk.queries[0]!.sql.includes("to_jsonb(g)->>'browser_host_id' = ANY($9::text[])"),
    true,
  );
  assert.equal(
    dynamicOk.queries[0]!.sql.includes("to_jsonb(g)->>'physical_host_id' IS NULL"),
    true,
  );
  assert.deepEqual(dynamicOk.queries[0]!.params, [
    CAMERA_DYNAMIC,
    SITE_A,
    new Date(NOW_MS),
    LEASE_ID,
    0,
    DIGEST,
    null,
    0,
    ['edge-browser-a'],
    false,
  ]);

  // Static preview origin on non-static camera fails closed.
  const staticPreview = buildHarness({
    allowedCameraIds: [],
    previewSources: { 'cam-dynamic-01': 'http://127.0.0.1:62099' },
  });
  assert.equal(
    await staticPreview.service.readClaimedBrowserFrame(
      SITE_A,
      CAMERA_DYNAMIC,
      LEASE_ID,
      0,
      SECRET,
    ),
    null,
  );

  // Foreign site, disabled source-apply, or duplicate hosts fail closed with zero DB queries.
  for (const env of [
    { sourceApplyEnabled: false },
    {
      sourceHostsRaw: JSON.stringify([
        {
          id: 'edge-browser-a',
          label: 'Foreign',
          origin: 'http://127.0.0.1:62041',
          siteIds: [SITE_B],
        },
      ]),
    },
    { sourceHostsRaw: '[]' },
  ]) {
    const denied = buildHarness({ allowedCameraIds: [], ...env });
    assert.equal(
      await denied.service.readClaimedBrowserFrame(SITE_A, CAMERA_DYNAMIC, LEASE_ID, 0, SECRET),
      null,
    );
    assert.equal(denied.queries.length, 0);
  }

  // Static exact-camera allowlist adds only the cache-skip flag, without a generation host join.
  const legacyStatic = buildHarness({
    allowedCameraIds: [CAMERA_STATIC],
    sourceApplyEnabled: false,
    sourceHostsRaw: '[]',
  });
  const staticFrame = await legacyStatic.service.readClaimedBrowserFrame(
    SITE_A,
    CAMERA_STATIC,
    LEASE_ID,
    0,
    SECRET,
  );
  assert.equal(staticFrame?.leaseId, LEASE_ID);
  assert.equal(legacyStatic.queries.length, 1);
  assert.equal(
    legacyStatic.queries[0]!.sql.includes("to_jsonb(g)->>'browser_host_id' = ANY($9::text[])"),
    false,
  );
  assert.equal(legacyStatic.queries[0]!.params?.length, 9);
  assert.equal(legacyStatic.queries[0]!.params?.[8], false);
});
