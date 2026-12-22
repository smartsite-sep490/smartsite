import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import {
  FaceEnrollmentService,
  ConfirmFaceConsentCommand,
} from '../src/modules/workforce/identity/face-enrollment.service.js';
import { command } from '../src/common/configuration/commands.js';
import { FaceProfileStatus } from '../src/database/entities/face-profile.entity.js';

const actor = {
  id: '00000000-0000-4000-8000-000000000001',
  mustChangePassword: false,
  roleAssignments: [],
};
const sessionId = '00000000-0000-4000-8000-000000000002';

test('worker may explicitly select separate PPE and Zone Face purposes', () => {
  const value = command(ConfirmFaceConsentCommand, {
    consentToken: 'a'.repeat(64),
    workerConfirmed: true,
    safetyPurposes: ['SAFETY_MF06', 'SAFETY_MF05'],
  });
  assert.deepEqual(Reflect.get(value, 'safetyPurposes'), ['SAFETY_MF06', 'SAFETY_MF05']);
});

test('Face purposes reject duplicates, null, unsupported values and untrusted text versions', () => {
  const base = { consentToken: 'a'.repeat(64), workerConfirmed: true };
  for (const safetyPurposes of [
    null,
    'SAFETY_MF05',
    ['GATE'],
    ['SAFETY_MF05', 'SAFETY_MF05'],
    ['SAFETY_MF05', null],
  ]) {
    assert.throws(() => command(ConfirmFaceConsentCommand, { ...base, safetyPurposes }));
  }
  assert.throws(() =>
    command(ConfirmFaceConsentCommand, {
      ...base,
      safetyPurposes: [],
      safetyConsentVersion: 'untrusted',
    }),
  );
  assert.doesNotThrow(() => command(ConfirmFaceConsentCommand, base));
});

function service() {
  return new FaceEnrollmentService(undefined as never, undefined as never);
}

test('FaceEnrollmentService rejects missing or malformed face samples before any adapter call', async () => {
  await assert.rejects(
    service().submitSample(actor, sessionId, undefined),
    (error: unknown) =>
      error instanceof PublicHttpException && error.publicPayload.code === 'VALIDATION_FAILED',
  );
  await assert.rejects(
    service().submitSample(actor, sessionId, {
      mimetype: 'image/png',
      size: 3,
      buffer: Buffer.from([1, 2, 3]),
    }),
    (error: unknown) =>
      error instanceof PublicHttpException && error.publicPayload.code === 'UNSUPPORTED_MEDIA_TYPE',
  );
  await assert.rejects(
    service().submitSample(actor, sessionId, {
      mimetype: 'image/jpeg',
      size: 4,
      buffer: Buffer.from([1, 2, 3]),
    }),
    (error: unknown) =>
      error instanceof PublicHttpException && error.publicPayload.code === 'VALIDATION_FAILED',
  );
});

test('profile revocation waits for worker enrollment before selecting the latest profile', async () => {
  const calls: string[] = [];
  const workerId = '00000000-0000-4000-8000-000000000003';
  const profile = { status: FaceProfileStatus.REVOKED };
  const builder = {
    setLock() {
      return this;
    },
    where() {
      return this;
    },
    orderBy() {
      return this;
    },
    addOrderBy() {
      return this;
    },
    async getOne() {
      calls.push('select-latest-profile');
      return profile;
    },
  };
  const manager = {
    async query(sql: string, params: unknown[]) {
      assert.match(sql, /pg_advisory_xact_lock/);
      assert.deepEqual(params, [`face-enrollment:${workerId}`]);
      calls.push('lock-worker-enrollment');
      return [];
    },
    getRepository() {
      return { createQueryBuilder: () => builder };
    },
  };
  const dataSource = { transaction: async (run: (value: unknown) => unknown) => run(manager) };
  const workforce = {
    async requireWorkerEnrollmentAccess() {
      calls.push('authorize-worker');
      return { id: workerId };
    },
  };
  const enrollment = new FaceEnrollmentService(dataSource as never, workforce as never);
  assert.equal(await enrollment.revokeProfile(actor, workerId), profile);
  assert.deepEqual(calls, ['authorize-worker', 'lock-worker-enrollment', 'select-latest-profile']);
});

test('live Face display requires an explicit supported version', () => {
  const base = {
    consentToken: 'b'.repeat(64),
    workerConfirmed: true,
    safetyPurposes: ['SAFETY_MF05'],
  };
  assert.equal(
    command(ConfirmFaceConsentCommand, { ...base, liveConsentVersion: 'mf05-live-v1' })
      .liveConsentVersion,
    'mf05-live-v1',
  );
  for (const liveConsentVersion of [null, true, 'other'])
    assert.throws(() => command(ConfirmFaceConsentCommand, { ...base, liveConsentVersion }));
});
