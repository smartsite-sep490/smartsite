import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { computeCanonicalPayloadHash, type WorkerEventDeliveryContext } from '@smartsite/contracts';
import type { DataSource, EntityManager } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { CameraEntity } from '../src/database/entities/camera.entity.js';
import { CameraConfigurationBundleEntity } from '../src/database/entities/camera-configuration-bundle.entity.js';
import { CameraViewRevisionEntity } from '../src/database/entities/camera-configuration-reference.entity.js';
import {
  CameraConfigurationApplicationReceiptEntity,
  CameraWorkerGenerationEntity,
} from '../src/database/entities/camera-worker-generation.entity.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import {
  requireAssignedConfigurationAuthority,
  requireAssignedGenerationScope,
} from '../src/modules/cameras/camera-assigned-configuration-authority.js';
import { CameraEventAdmissionService } from '../src/modules/cameras/camera-event-admission.service.js';
import { bootstrapBrowserWorkerGeneration } from '../src/modules/cameras/camera-worker-generations.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '11111111-1111-4111-8111-222222222222';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const GEN_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const RECEIPT_ID = '77777777-7777-4777-8777-777777777777';
const PROBE_RECEIPT_ID = '88888888-8888-4888-8888-888888888888';
const ACTIVATION_CMD_ID = '99999999-9999-4999-8999-999999999999';
const SECRET = 'B'.repeat(43);
const CREDENTIAL_SHA256 = createHash('sha256').update(SECRET).digest('hex');
const READER_SECRET = 'R'.repeat(43);
const READER_SHA256 = createHash('sha256').update(READER_SECRET).digest('hex');
const CAMERA_EXTERNAL_ID = 'cam-browser-assigned-01';
const BASE_TIME = Date.parse('2026-11-30T10:00:00.000Z');
const ISSUED_AT = new Date(BASE_TIME - 5_000);

const BUNDLE_SHA256 = computeCanonicalPayloadHash({
  schemaVersion: '1.0.0',
  cameraId: CAMERA_ID,
  cameraExternalId: CAMERA_EXTERNAL_ID,
  configurationVersion: 1,
  viewRevision: 1,
  issuedAt: ISSUED_AT.toISOString(),
  regions: [],
});

interface ScopeRow {
  digest: string;
  physicalHostId: string | null;
  physicalSourceKind: string | null;
  physicalSourceRevision: string | null;
  physicalProbeReceiptId: string | null;
  physicalActivationCommandId: string | null;
  browserReaderDigest: string | null;
  browserHostId: string | null;
  now: Date;
}

function createScopeManager(options: {
  row?: Partial<ScopeRow> | null;
  captureLeaseId?: string | null;
  onQuery?: (sql: string, params?: unknown[]) => void;
}) {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const defaultRow: ScopeRow = {
    digest: CREDENTIAL_SHA256,
    physicalHostId: null,
    physicalSourceKind: null,
    physicalSourceRevision: null,
    physicalProbeReceiptId: null,
    physicalActivationCommandId: null,
    browserReaderDigest: READER_SHA256,
    browserHostId: 'browser-host-a',
    now: new Date(BASE_TIME),
  };
  const manager = {
    queryRunner: { isTransactionActive: true },
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql, params });
      options.onQuery?.(sql, params);
      if (sql.includes('FROM camera c JOIN camera_worker_generation g')) {
        if (options.row === null) return [];
        return [{ ...defaultRow, ...options.row }];
      }
      if (sql.includes('FROM camera_browser_uplink_frame')) {
        const leaseId = options.captureLeaseId === undefined ? SESSION_ID : options.captureLeaseId;
        return leaseId ? [{ leaseId }] : [];
      }
      throw new Error(`Unexpected SQL in scope test: ${sql}`);
    },
  } as unknown as EntityManager;
  return { manager, queries };
}

function createAdmissionManager(options: {
  scopeRow?: Partial<ScopeRow> | null;
  captureLeaseId?: string | null;
  browserAuthorityActive?: boolean;
}) {
  const now = new Date(BASE_TIME + 5_000);
  const scopeRow: ScopeRow | null =
    options.scopeRow === null
      ? null
      : {
          digest: CREDENTIAL_SHA256,
          physicalHostId: null,
          physicalSourceKind: null,
          physicalSourceRevision: null,
          physicalProbeReceiptId: null,
          physicalActivationCommandId: null,
          browserReaderDigest: READER_SHA256,
          browserHostId: 'browser-host-a',
          now,
          ...options.scopeRow,
        };
  const context: WorkerEventDeliveryContext = {
    schemaVersion: '1.0.0',
    cameraId: CAMERA_ID,
    workerGenerationId: GEN_ID,
    streamSessionId: SESSION_ID,
    configurationVersion: 1,
    bundleSha256: BUNDLE_SHA256,
    viewRevision: 1,
    receiptCommandId: RECEIPT_ID,
    sourceKind: 'LIVE',
  };
  const manager = {
    queryRunner: { isTransactionActive: true },
    getRepository(entity: unknown) {
      if (entity === CameraEntity) {
        return {
          async findOne() {
            return {
              id: CAMERA_ID,
              siteId: SITE_A,
              externalId: CAMERA_EXTERNAL_ID,
              type: 'ZONE',
              status: CameraStatus.ACTIVE,
              configurationVersion: 1,
            };
          },
        };
      }
      if (entity === CameraWorkerGenerationEntity) {
        return {
          createQueryBuilder() {
            return {
              addSelect() {
                return this;
              },
              where() {
                return this;
              },
              async getOne() {
                return {
                  id: GEN_ID,
                  cameraId: CAMERA_ID,
                  siteId: SITE_A,
                  streamSessionId: SESSION_ID,
                  credentialSha256: CREDENTIAL_SHA256,
                  isCurrent: true,
                  issuedAt: ISSUED_AT,
                  expiresAt: new Date(BASE_TIME + 60_000),
                  supersededAt: null,
                  revokedAt: null,
                };
              },
            };
          },
        };
      }
      if (entity === CameraConfigurationApplicationReceiptEntity) {
        const receipt = {
          commandId: RECEIPT_ID,
          cameraId: CAMERA_ID,
          siteId: SITE_A,
          workerGenerationId: GEN_ID,
          streamSessionId: SESSION_ID,
          configurationVersion: '1',
          viewRevision: '1',
          bundleSha256: BUNDLE_SHA256,
          outcome: 'LOADED',
          receivedAt: new Date(BASE_TIME),
          receiptOrder: '1',
        };
        return {
          async findOneBy() {
            return receipt;
          },
          async findOne() {
            return receipt;
          },
        };
      }
      if (entity === CameraConfigurationBundleEntity) {
        return {
          async findOneBy() {
            return {
              cameraId: CAMERA_ID,
              siteId: SITE_A,
              cameraExternalId: CAMERA_EXTERNAL_ID,
              configurationVersion: '1',
              viewRevision: '1',
              bundleSha256: BUNDLE_SHA256,
              issuedAt: ISSUED_AT,
            };
          },
        };
      }
      if (entity === CameraViewRevisionEntity) {
        return {
          async findOneBy() {
            return {
              cameraId: CAMERA_ID,
              siteId: SITE_A,
              revision: '1',
              sourceKind: 'LIVE',
              isCurrent: true,
            };
          },
        };
      }
      throw new Error(`Unexpected entity lookup: ${String(entity)}`);
    },
    async query(sql: string) {
      if (sql.includes('FROM camera c JOIN camera_worker_generation g')) {
        return scopeRow ? [scopeRow] : [];
      }
      if (sql.includes('SELECT clock_timestamp() AS now')) {
        return [{ now, browserReaderDigest: scopeRow?.browserReaderDigest ?? READER_SHA256 }];
      }
      if (sql.includes('SELECT EXISTS (SELECT 1')) {
        return [{ active: options.browserAuthorityActive ?? true }];
      }
      if (sql.includes('FROM camera_browser_uplink_frame')) {
        const leaseId = options.captureLeaseId === undefined ? SESSION_ID : options.captureLeaseId;
        return leaseId ? [{ leaseId }] : [];
      }
      if (sql.includes('FROM camera_configuration_bundle h')) {
        return [{ version: '1.0.0' }];
      }
      if (sql.includes('FROM camera_configuration_bundle_region')) {
        return [];
      }
      throw new Error(`Unexpected SQL in admission test: ${sql}`);
    },
  } as unknown as EntityManager;

  return { manager, context, now };
}

test('requireAssignedConfigurationAuthority accepts browser generation bound to matching Site host and active capture lease', async () => {
  const { manager, queries } = createScopeManager({});
  const hosts = [
    { id: 'browser-host-a', siteIds: [SITE_A.toUpperCase()] },
    { id: 'other-host', siteIds: [SITE_B] },
  ];
  await requireAssignedConfigurationAuthority(
    manager,
    {
      siteId: SITE_A,
      cameraId: CAMERA_ID,
      generationId: GEN_ID,
      streamSessionId: SESSION_ID,
      secret: SECRET,
    },
    hosts,
  );
  assert.equal(queries.length, 2);
  assert.equal(queries[1]!.sql.includes('FROM camera_browser_uplink_frame'), true);
});

test('requireAssignedGenerationScope denies hostless browser, wrong/cross-site/duplicate hosts, expired capture/reader, wrong lease, or hybrid physical+browser rows', async () => {
  const credential = {
    siteId: SITE_A,
    cameraId: CAMERA_ID,
    generationId: GEN_ID,
    streamSessionId: SESSION_ID,
  };
  const hosts = [{ id: 'browser-host-a', siteIds: [SITE_A] }];
  const expectUnauthorized = async (promise: Promise<unknown>, label: string) => {
    await assert.rejects(
      promise,
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 401,
      `expected 401 for ${label}`,
    );
  };

  await expectUnauthorized(
    requireAssignedGenerationScope(
      createScopeManager({ row: { browserHostId: null } }).manager,
      credential,
      hosts,
    ),
    'legacy hostless browser generation',
  );
  await expectUnauthorized(
    requireAssignedGenerationScope(createScopeManager({}).manager, credential, [
      { id: 'browser-host-b', siteIds: [SITE_A] },
    ]),
    'mismatched configured hostId',
  );
  await expectUnauthorized(
    requireAssignedGenerationScope(createScopeManager({}).manager, credential, [
      { id: 'browser-host-a', siteIds: [SITE_B] },
    ]),
    'cross-site host scope',
  );
  await expectUnauthorized(
    requireAssignedGenerationScope(createScopeManager({}).manager, credential, [
      { id: 'browser-host-a', siteIds: [SITE_A] },
      { id: 'browser-host-a', siteIds: [SITE_B] },
    ]),
    'duplicate host id in SMARTSITE_AI_SOURCE_HOSTS',
  );
  await expectUnauthorized(
    requireAssignedGenerationScope(
      createScopeManager({ captureLeaseId: null }).manager,
      credential,
      hosts,
    ),
    'expired or inactive browser capture lease / reader digest',
  );
  await expectUnauthorized(
    requireAssignedGenerationScope(
      createScopeManager({ captureLeaseId: randomUUID() }).manager,
      credential,
      hosts,
    ),
    'mismatched active capture leaseId',
  );
  await expectUnauthorized(
    requireAssignedGenerationScope(
      createScopeManager({
        row: {
          physicalHostId: 'edge-1',
          physicalSourceKind: 'LIVE',
          physicalSourceRevision: '1',
          physicalProbeReceiptId: PROBE_RECEIPT_ID,
          physicalActivationCommandId: ACTIVATION_CMD_ID,
        },
      }).manager,
      credential,
      [...hosts, { id: 'edge-1', siteIds: [SITE_A] }],
    ),
    'hybrid physical + browser generation row',
  );
  await expectUnauthorized(
    requireAssignedGenerationScope(
      createScopeManager({
        row: {
          physicalHostId: 'edge-1',
          physicalSourceKind: null,
          physicalSourceRevision: null,
          physicalProbeReceiptId: null,
          physicalActivationCommandId: null,
          browserReaderDigest: READER_SHA256,
          browserHostId: 'browser-host-a',
        },
      }).manager,
      credential,
      hosts,
    ),
    'partial physical field combined with browser generation',
  );
});

test('requireAssignedGenerationScope keeps physical assigned path working without touching browser uplink table', async () => {
  const { manager, queries } = createScopeManager({
    row: {
      physicalHostId: 'edge-physical-1',
      physicalSourceKind: 'LIVE',
      physicalSourceRevision: '1',
      physicalProbeReceiptId: PROBE_RECEIPT_ID,
      physicalActivationCommandId: ACTIVATION_CMD_ID,
      browserReaderDigest: null,
      browserHostId: null,
    },
  });
  const digest = await requireAssignedGenerationScope(
    manager,
    {
      siteId: SITE_A,
      cameraId: CAMERA_ID,
      generationId: GEN_ID,
      streamSessionId: SESSION_ID,
    },
    [{ id: 'edge-physical-1', siteIds: [SITE_A] }],
  );
  assert.equal(digest, CREDENTIAL_SHA256);
  assert.equal(queries.length, 1);
});

test('CameraEventAdmissionService.admit supports non-static assigned browser camera and fails closed on expiry/cross-site/replay', async () => {
  const validHostsConfig = new ConfigService<BackendEnvironment, true>({
    SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
      {
        id: 'browser-host-a',
        label: 'Browser Host A',
        origin: 'http://127.0.0.1:62040',
        siteIds: [SITE_A],
      },
    ]),
  });

  const liveFixture = createAdmissionManager({});
  const admitted = await new CameraEventAdmissionService(validHostsConfig).admit(
    liveFixture.manager,
    liveFixture.context,
    SECRET,
    CAMERA_EXTERNAL_ID,
    [],
    liveFixture.now,
    1000,
  );
  assert.equal(admitted.classification, 'LIVE');

  // If browser reader grant expires before browserAuthority check, non-static camera must reject 401 (never REVIEW_ONLY).
  const expiredReaderFixture = createAdmissionManager({ browserAuthorityActive: false });
  await assert.rejects(
    new CameraEventAdmissionService(validHostsConfig).admit(
      expiredReaderFixture.manager,
      expiredReaderFixture.context,
      SECRET,
      CAMERA_EXTERNAL_ID,
      [],
      expiredReaderFixture.now,
      1000,
    ),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 401,
  );

  // REPLAY context is always denied 401 on non-static camera.
  await assert.rejects(
    new CameraEventAdmissionService(validHostsConfig).admit(
      liveFixture.manager,
      { ...liveFixture.context, sourceKind: 'REPLAY' },
      SECRET,
      CAMERA_EXTERNAL_ID,
      [],
      liveFixture.now,
      1000,
    ),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 401,
  );

  // Static exact-camera allowlist retains legacy REVIEW_ONLY downgrade when reader becomes inactive.
  const staticResult = await new CameraEventAdmissionService().admit(
    expiredReaderFixture.manager,
    expiredReaderFixture.context,
    SECRET,
    CAMERA_EXTERNAL_ID,
    [CAMERA_ID],
    expiredReaderFixture.now,
    1000,
  );
  assert.equal(staticResult.classification, 'REVIEW_ONLY');
});

test('bootstrapBrowserWorkerGeneration validates optional hostId and preserves legacy compatibility when omitted', async () => {
  const mockInserts: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const createMockSource = (ownerExpiresAt: unknown = new Date(BASE_TIME + 86_400_000)) =>
    ({
      async transaction<T>(fn: (manager: EntityManager) => Promise<T>): Promise<T> {
        const manager = {
          getRepository(entity: unknown) {
            if (entity === CameraEntity) {
              return {
                async findOne() {
                  return {
                    id: CAMERA_ID,
                    siteId: SITE_A,
                    type: 'ZONE',
                    status: CameraStatus.ACTIVE,
                  };
                },
              };
            }
            if (entity === CameraWorkerGenerationEntity) {
              return {
                create(input: Record<string, unknown>) {
                  return input;
                },
                async update() {
                  return { affected: 0 };
                },
              };
            }
            throw new Error(`Unexpected repo in bootstrap mock: ${String(entity)}`);
          },
          async query(sql: string, params?: unknown[]) {
            if (sql.includes('to_regclass')) return [{ installed: false }];
            if (sql.includes('FROM camera_worker_generation g')) return [];
            if (sql.includes('SELECT clock_timestamp() AS now'))
              return [{ now: new Date(BASE_TIME) }];
            if (sql.includes('FROM camera_browser_uplink_frame'))
              return [{ leaseId: SESSION_ID, ownerExpiresAt }];
            if (
              sql.startsWith('\n        INSERT INTO camera_worker_generation') ||
              sql.includes('INSERT INTO camera_worker_generation')
            ) {
              mockInserts.push({ sql, params });
              return [];
            }
            throw new Error(`Unexpected SQL in bootstrap mock: ${sql}`);
          },
        } as unknown as EntityManager;
        return fn(manager);
      },
    }) as unknown as DataSource;

  for (const badHostId of ['', '   ', 'bad host!', 'h'.repeat(129), 123 as unknown as string]) {
    await assert.rejects(
      () =>
        bootstrapBrowserWorkerGeneration(createMockSource(), CAMERA_ID, [CAMERA_ID], 60_000, {
          siteId: SITE_A,
          leaseId: SESSION_ID,
          readerSecret: READER_SECRET,
          hostId: badHostId,
        }),
      (error: unknown) =>
        error instanceof PublicHttpException &&
        error.getStatus() === 400 &&
        error.publicPayload.message === 'Invalid browser reader grant',
    );
  }
  assert.equal(mockInserts.length, 0);

  await bootstrapBrowserWorkerGeneration(createMockSource(), CAMERA_ID, [CAMERA_ID], 60_000, {
    siteId: SITE_A,
    leaseId: SESSION_ID,
    readerSecret: READER_SECRET,
    hostId: 'edge-browser_01',
  });
  assert.equal(mockInserts.length, 1);
  assert.equal(mockInserts[0]!.sql.includes('browser_host_id'), true);
  assert.equal(mockInserts[0]!.params?.at(-1), 'edge-browser_01');

  await bootstrapBrowserWorkerGeneration(createMockSource(), CAMERA_ID, [CAMERA_ID], 60_000, {
    siteId: SITE_A,
    leaseId: SESSION_ID,
    readerSecret: READER_SECRET,
  });
  assert.equal(mockInserts.length, 2);
  assert.equal(mockInserts[1]!.sql.includes('browser_host_id'), false);
  assert.equal(mockInserts[1]!.params?.length, 8);

  for (const deadline of [
    null,
    new Date(Number.NaN),
    '2026-11-30T11:00:00Z',
    new Date(BASE_TIME + 999),
  ]) {
    await assert.rejects(
      bootstrapBrowserWorkerGeneration(createMockSource(deadline), CAMERA_ID, [CAMERA_ID], 60_000, {
        siteId: SITE_A,
        leaseId: SESSION_ID,
        readerSecret: READER_SECRET,
      }),
      (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 409,
    );
  }
  assert.equal(
    mockInserts.length,
    2,
    'invalid or expiring owner deadlines cannot issue generations',
  );
});
