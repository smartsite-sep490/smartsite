import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { EntityManager } from 'typeorm';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import { TrackedPartAuthenticator } from '../src/integrations/ai/tracked-part-authentication.js';
import type { CameraEventAdmissionService } from '../src/modules/cameras/camera-event-admission.service.js';

const legacySha = 'a'.repeat(64),
  maskSha = 'b'.repeat(64);
const cameraId = randomUUID(),
  maskCameraId = randomUUID(),
  siteId = randomUUID();
const streamSessionId = randomUUID(),
  routeEpoch = randomUUID();
const context = {
  schemaVersion: '1.0.0',
  cameraId,
  workerGenerationId: randomUUID(),
  streamSessionId,
  configurationVersion: 1,
  viewRevision: 1,
  bundleSha256: 'c'.repeat(64),
  receiptCommandId: randomUUID(),
  sourceKind: 'LIVE',
};
const event = (schemaVersion = '1.7.0', profileSha256 = legacySha) => ({
  schemaVersion,
  eventId: randomUUID(),
  cameraExternalId: cameraId,
  streamSessionId,
  capturedAt: new Date().toISOString(),
  frameDimensions: { width: 120, height: 80 },
  framePartition: { frameId: randomUUID(), sequenceNumber: '0', partIndex: 0, partCount: 1 },
  observations: [],
  evidence: [],
  continuity: {
    schemaVersion: '1.0.0',
    profileSha256,
    coverage: { status: 'COMPLETE' },
    subjects: [],
    retiredSegments: [],
  },
});
const policy = () => ({
  wireVersion: '1.7.0' as const,
  routeEpoch,
  profileSha256: legacySha,
  additionalProfiles: { '1.8.0': maskSha },
  allowedCameraIds: [cameraId, maskCameraId],
  clockToleranceMs: 1000,
});
const status = (value: number) => (error: unknown) =>
  error instanceof PublicHttpException && error.getStatus() === value;

function fixture(config = policy()) {
  const calls: { kind: string; args: unknown[] }[] = [];
  const result = {
    camera: { id: cameraId, siteId },
    classification: 'LIVE',
    admittedAt: new Date(),
  };
  const admission = Object.fromEntries(
    ['admit', 'authenticateStoredTracked', 'recheckStoredTracked'].map((kind) => [
      kind,
      async (...args: unknown[]) => {
        calls.push({ kind, args });
        return result;
      },
    ]),
  ) as unknown as CameraEventAdmissionService;
  const manager = {
    queryRunner: { isTransactionActive: true },
    query: async () => [{ width: 120, height: 80, sourceWidth: null, sourceHeight: null }],
  } as unknown as EntityManager;
  return { auth: new TrackedPartAuthenticator(admission, config), manager, calls };
}

test('one trusted authenticator selects exact legacy and Mask profiles without changing shared scope', async () => {
  const { auth, manager, calls } = fixture();
  const old = await auth.authenticate(manager, event(), context, 'synthetic');
  const mask = await auth.authenticate(manager, event('1.8.0', maskSha), context, 'synthetic');
  assert.equal(old.routeEpoch, routeEpoch);
  assert.equal(mask.routeEpoch, routeEpoch);
  assert.notEqual(old.scopeSha256, mask.scopeSha256);
  assert.equal(calls[0]?.args.at(-1), undefined);
  assert.equal(calls[1]?.args.at(-1), '2.1.0');
  await assert.rejects(
    auth.authenticate(manager, event('1.8.0', legacySha), context, 'synthetic'),
    status(503),
  );
  await assert.rejects(
    auth.authenticate(manager, event('1.7.0', maskSha), context, 'synthetic'),
    status(503),
  );
  await assert.rejects(
    auth.authenticate(manager, event('1.9.0'), context, 'synthetic'),
    status(400),
  );
  const withoutOverride = { ...policy(), additionalProfiles: undefined };
  await assert.rejects(
    fixture(withoutOverride as unknown as ReturnType<typeof policy>).auth.authenticate(
      manager,
      event('1.8.0', maskSha),
      context,
      'synthetic',
    ),
    status(400),
  );
});

test('trusted additional profile is detached and old stored recovery retains only its default hash', async () => {
  const configured = policy();
  const { auth, manager, calls } = fixture(configured);
  configured.additionalProfiles['1.8.0'] = 'd'.repeat(64);
  const mask = event('1.8.0', maskSha);
  await auth.recheckStored(manager, mask, context, mask.eventId);
  await auth.authenticateStored(manager, mask, context, mask.eventId, 'synthetic');
  assert.deepEqual(
    calls.map((call) => call.kind),
    ['recheckStoredTracked', 'authenticateStoredTracked'],
  );
  for (const version of ['1.5.0', '1.6.0']) {
    const retained = event(version);
    await auth.recheckStored(manager, retained, context, retained.eventId);
    await assert.rejects(auth.authenticate(manager, retained, context, 'synthetic'), status(400));
    await assert.rejects(
      auth.recheckStored(
        manager,
        { ...retained, continuity: { ...retained.continuity, profileSha256: maskSha } },
        context,
        retained.eventId,
      ),
      status(503),
    );
  }
});

test('direct trusted configuration rejects ambiguous overrides and cannot inject a different scope', () => {
  const invalid = [
    { '1.8.0': 'BAD' },
    { '1.7.0': maskSha },
    { '1.9.0': maskSha },
    { '1.8.0': maskSha, allowedCameraIds: [maskCameraId] },
  ];
  for (const additionalProfiles of invalid)
    assert.throws(
      () => fixture({ ...policy(), additionalProfiles } as ReturnType<typeof policy>),
      /Invalid server tracking profile policy/,
    );
  assert.throws(
    () => fixture({ ...policy(), wireVersion: '1.8.0' } as unknown as ReturnType<typeof policy>),
    /Invalid server tracking profile policy/,
  );
});
