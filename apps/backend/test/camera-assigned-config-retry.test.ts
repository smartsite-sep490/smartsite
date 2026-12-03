import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  computeCanonicalPayloadHash,
  type CameraPolicyConfigurationBundle,
} from '@smartsite/contracts';
import { QueryFailedError, type DataSource, type EntityManager } from 'typeorm';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import type { SiteConfigurationService } from '../src/modules/sites/site-configuration.service.js';
import type { ZoneConfigurationService } from '../src/modules/zones/zone-configuration.service.js';

function makePgError(code: string, message: string): QueryFailedError {
  const driverError = Object.assign(new Error(message), { code });
  return new QueryFailedError('SELECT 1', [], driverError);
}

function makeFixture() {
  const siteId = randomUUID();
  const cameraId = randomUUID();
  const generationId = randomUUID();
  const streamSessionId = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  const secretDigest = createHash('sha256').update(secret).digest('hex');
  const externalId = `cam-retry-${cameraId.slice(0, 8)}`;
  const issuedAt = new Date().toISOString();
  const content: Omit<CameraPolicyConfigurationBundle, 'bundleSha256'> = {
    schemaVersion: '2.0.0',
    cameraId,
    cameraExternalId: externalId,
    configurationVersion: 1,
    viewRevision: 1,
    issuedAt,
    cameraPpePolicy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'SAFETY_VEST'] },
    regions: [],
  };
  const bundle: CameraPolicyConfigurationBundle = {
    ...content,
    bundleSha256: computeCanonicalPayloadHash(content),
  };
  const hosts = [{ id: 'test-site-laptop-ai', siteIds: ['*'] }] as const;
  const credential = { siteId, cameraId, generationId, streamSessionId, secret };
  return {
    siteId,
    cameraId,
    generationId,
    streamSessionId,
    secretDigest,
    externalId,
    issuedAt,
    bundle,
    hosts,
    credential,
  };
}

function makeMockManager(f: ReturnType<typeof makeFixture>): EntityManager {
  const manager = {
    queryRunner: { isTransactionActive: true },
    async query(sql: string) {
      if (sql.includes('FOR SHARE OF c,g')) {
        return [
          {
            digest: f.secretDigest,
            physicalHostId: 'test-site-laptop-ai',
            physicalSourceKind: 'LIVE',
            physicalSourceRevision: '1',
            physicalProbeReceiptId: randomUUID(),
            physicalActivationCommandId: randomUUID(),
            browserReaderDigest: null,
            browserHostId: null,
            now: new Date(),
          },
        ];
      }
      if (sql.includes('SELECT view_revision,bundle_sha256')) {
        return [
          { view_revision: '1', bundle_sha256: f.bundle.bundleSha256, schema_version: '2.0.0' },
        ];
      }
      if (sql.includes('FROM camera_configuration_bundle h')) {
        return [
          {
            issued_at: new Date(f.issuedAt),
            wire_schema: '2.0.0',
            camera_policy: f.bundle.cameraPpePolicy,
          },
        ];
      }
      if (sql.includes('FROM camera_configuration_bundle_region b')) {
        return [];
      }
      return [];
    },
    getRepository(entity: { name?: string }) {
      const name = entity?.name ?? '';
      return {
        async findOneBy() {
          if (name.includes('CameraViewRevision')) return { revision: '1', isCurrent: true };
          if (name.includes('Camera')) {
            return {
              id: f.cameraId,
              siteId: f.siteId,
              externalId: f.externalId,
              type: 'ZONE',
              status: 'ACTIVE',
              configurationVersion: 1,
            };
          }
          return null;
        },
        async find() {
          return [];
        },
      };
    },
  };
  return manager as unknown as EntityManager;
}

function makeService(
  txImpl: (isolation: string, cb: (m: EntityManager) => Promise<unknown>) => Promise<unknown>,
) {
  const dataSource = {
    transaction(
      isolationOrCb: string | ((m: EntityManager) => Promise<unknown>),
      maybeCb?: (m: EntityManager) => Promise<unknown>,
    ) {
      const isolation = typeof isolationOrCb === 'string' ? isolationOrCb : 'DEFAULT';
      const cb = typeof isolationOrCb === 'function' ? isolationOrCb : maybeCb!;
      return txImpl(isolation, cb);
    },
  } as unknown as DataSource;
  return new CameraConfigurationService(
    dataSource,
    {} as ZoneConfigurationService,
    {} as SiteConfigurationService,
  );
}

test('readAssignedPolicyConfigurationBundle retries whole REPEATABLE READ transaction on exact 40001 up to 3 attempts', async () => {
  const f = makeFixture();
  let attempts = 0;
  const isolations: string[] = [];
  const authQueriesPerAttempt: number[] = [];

  const service = makeService(async (isolation, cb) => {
    attempts += 1;
    isolations.push(isolation);
    let authCalls = 0;
    const base = makeMockManager(f);
    const wrapped = {
      ...base,
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('FOR SHARE OF c,g')) {
          authCalls += 1;
          if (attempts < 3) {
            throw makePgError('40001', 'could not serialize access due to concurrent update');
          }
        }
        return base.query(sql, params);
      },
    } as unknown as EntityManager;
    try {
      return await cb(wrapped);
    } finally {
      authQueriesPerAttempt.push(authCalls);
    }
  });

  const result = await service.readAssignedPolicyConfigurationBundle(f.credential, f.hosts);
  assert.equal(attempts, 3);
  assert.deepEqual(isolations, ['REPEATABLE READ', 'REPEATABLE READ', 'REPEATABLE READ']);
  assert.deepEqual(authQueriesPerAttempt, [1, 1, 1]);
  assert.equal(result.bundleSha256, f.bundle.bundleSha256);
});

test('readAssignedPolicyConfigurationBundle returns 503 after 3 consecutive exact 40001 serialization failures', async () => {
  const f = makeFixture();
  let attempts = 0;
  const service = makeService(async (_isolation, cb) => {
    attempts += 1;
    const base = makeMockManager(f);
    const wrapped = {
      ...base,
      async query(sql: string) {
        if (sql.includes('FOR SHARE OF c,g')) {
          throw makePgError('40001', 'could not serialize access due to concurrent update');
        }
        return [];
      },
    } as unknown as EntityManager;
    return cb(wrapped);
  });

  await assert.rejects(
    service.readAssignedPolicyConfigurationBundle(f.credential, f.hosts),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 503,
  );
  assert.equal(attempts, 3);
});

test('readAssignedPolicyConfigurationBundle never retries non-40001 errors or authorization failures', async () => {
  const f = makeFixture();
  const nonRetryable: Array<{ label: string; error: Error }> = [
    { label: 'deadlock 40P01', error: makePgError('40P01', 'deadlock detected') },
    {
      label: 'statement timeout 57014',
      error: makePgError('57014', 'canceling statement due to statement timeout'),
    },
    { label: 'pg query read timeout', error: new Error('Query read timeout') },
    {
      label: 'HTTP 401 unauthorized',
      error: new PublicHttpException(401, {
        code: 'UNAUTHORIZED',
        message: 'Worker credential is invalid',
      }),
    },
    {
      label: 'HTTP 403 forbidden',
      error: new PublicHttpException(403, { code: 'FORBIDDEN', message: 'Forbidden' }),
    },
    {
      label: 'HTTP 409 conflict',
      error: new PublicHttpException(409, { code: 'CONFLICT', message: 'Conflict' }),
    },
    {
      label: 'HTTP 503 unavailable',
      error: new PublicHttpException(503, { code: 'SERVICE_UNAVAILABLE', message: 'Unavailable' }),
    },
  ];

  for (const { label, error } of nonRetryable) {
    let attempts = 0;
    const service = makeService(async (_isolation, cb) => {
      attempts += 1;
      const base = makeMockManager(f);
      const wrapped = {
        ...base,
        async query() {
          throw error;
        },
      } as unknown as EntityManager;
      return cb(wrapped);
    });

    await assert.rejects(
      service.readAssignedPolicyConfigurationBundle(f.credential, f.hosts),
      (caught: unknown) => caught === error,
      `Expected ${label} to propagate without retry`,
    );
    assert.equal(attempts, 1, `Expected exactly 1 attempt for ${label}`);
  }
});
