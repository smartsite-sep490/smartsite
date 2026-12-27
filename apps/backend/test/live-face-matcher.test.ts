import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import { LiveFaceMatcher } from '../src/modules/cameras/live-face-matcher.js';
import { WorkforceConfigurationService } from '../src/modules/workforce/directory/workforce-configuration.service.js';
import { SafetyFaceCandidateReader } from '../src/modules/workforce/safety-face-candidate.reader.js';
import { SafetyFaceProfileMetadataReader } from '../src/modules/workforce/safety-face-profile.reader.js';

const siteId = '11111111-1111-4111-8111-111111111111';
const otherSite = '22222222-2222-4222-8222-222222222222';
const reference = 'synthetic-reference';
const profileReferenceHash = createHash('sha256').update(reference).digest('hex');
const profileRevision = '33333333-3333-4333-8333-333333333333';
const modelVersion = 'synthetic-v1';

function setup(t: TestContext) {
  const db = {
    transaction: async (level: string, read: (m: unknown) => Promise<unknown>) => {
      assert.equal(level, 'REPEATABLE READ');
      const queries: string[] = [];
      const result = await read({
        query: async (sql: string) => {
          queries.push(sql);
        },
      });
      assert.deepEqual(queries, [
        'SET TRANSACTION READ ONLY',
        "SET LOCAL statement_timeout = '650ms'",
      ]);
      return result;
    },
  } as unknown as DataSource;
  const controller = new AbortController();
  const input = { siteId, jpeg: Uint8Array.from([0xff, 0xd8, 0xff]), signal: controller.signal };
  const state = {
    scoreBand: 'HIGH',
    available: true,
    consentId: 'consent',
    active: true,
    workerSite: siteId,
    hasCandidates: true,
    workerName: 'Example',
  };
  const lookup = t.mock.method(SafetyFaceCandidateReader.prototype, 'readForSafety', async () => ({
    status: 'AVAILABLE',
    candidates: state.hasCandidates
      ? [{ profileReferenceHash, profileRevision, encryptedTemplate: 'x'.repeat(128) }]
      : [],
  }));
  const verify = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      status: 'MATCHED',
      modelVersion,
      candidateProfileReference: reference,
      scoreBand: state.scoreBand,
    }),
  );
  const metadata = t.mock.method(
    SafetyFaceProfileMetadataReader.prototype,
    'findCurrentForSafety',
    async () =>
      state.available
        ? {
            state: 'ELIGIBLE_METADATA',
            workerId: 'worker',
            siteId,
            profileId: 'profile',
            profileRevision,
            consentId: state.consentId,
          }
        : { state: 'UNAVAILABLE' },
  );
  const workers = new WorkforceConfigurationService(db);
  t.mock.method(workers, 'findForReview', async () => ({
    id: 'worker',
    siteId: state.workerSite,
    externalId: 'W',
    displayName: state.workerName,
    isActive: state.active,
  }));
  const config = new ConfigService<BackendEnvironment, true>({
    SMARTSITE_AI_IDENTITY_URL: 'https://face.invalid',
    SMARTSITE_AI_SERVICE_TOKEN: 'fake',
    SMARTSITE_AI_IDENTITY_MODEL_VERSION: modelVersion,
  });
  return {
    matcher: new LiveFaceMatcher(db, config, workers),
    controller,
    input,
    state,
    lookup,
    verify,
    metadata,
  };
}

test('live names use only the explicit live MF05 scope, including post-verification and cached rechecks', async (t) => {
  const { matcher, input, state, lookup, metadata } = setup(t);
  const match = await matcher.match(input);
  assert.ok(match);
  assert.deepEqual(match, {
    workerId: 'worker',
    displayName: 'Example',
    profileId: 'profile',
    revision: profileRevision,
  });
  assert.deepEqual(lookup.mock.calls[0]?.arguments, [
    siteId,
    modelVersion,
    input.signal,
    'SAFETY_MF05',
    'mf05-live-v1',
  ]);
  assert.equal(await matcher.recheck(siteId, match), true);
  assert.equal(metadata.mock.callCount(), 2);
  for (const call of metadata.mock.calls) {
    assert.deepEqual(call.arguments.slice(1), [
      siteId,
      { profileReferenceHash, profileRevision, modelVersion },
      false,
      'SAFETY_MF05',
      'mf05-live-v1',
    ]);
  }
  assert.equal(await matcher.recheck(otherSite, match), false);
  assert.equal(await matcher.recheck(siteId, { ...match }), false);
  state.consentId = 'replacement';
  assert.equal(await matcher.recheck(siteId, match), false);
  state.consentId = 'consent';
  state.workerName = 'Changed';
  assert.equal(await matcher.recheck(siteId, match), false);
  state.available = false;
  assert.equal(await matcher.recheck(siteId, match), false);
});

test('live names fail closed for missing opt-in, ambiguous evidence, revoked profiles, inactive or foreign workers and cancellation', async (t) => {
  const { matcher, input, state, verify, metadata, controller } = setup(t);
  const outcomes: string[] = [];
  const observed = { ...input, onMiss: (reason: string) => outcomes.push(reason) };
  state.hasCandidates = false;
  assert.equal(await matcher.match(observed), null);
  assert.equal(verify.mock.callCount(), 0);
  state.hasCandidates = true;
  for (const score of ['LOW', 'MEDIUM']) {
    state.scoreBand = score;
    assert.equal(await matcher.match(observed), null);
  }
  assert.equal(metadata.mock.callCount(), 0);
  state.scoreBand = 'HIGH';
  state.available = false;
  assert.equal(await matcher.match(observed), null);
  state.available = true;
  state.active = false;
  assert.equal(await matcher.match(observed), null);
  state.active = true;
  state.workerSite = otherSite;
  assert.equal(await matcher.match(observed), null);
  state.workerSite = siteId;
  assert.deepEqual(outcomes, [
    'noReference', 'belowLiveBand', 'belowLiveBand',
    'scopeUnavailable', 'scopeUnavailable', 'scopeUnavailable',
  ]);
  controller.abort();
  assert.equal(await matcher.match(input), null);
});

test('second live match revalidates the first consent once within its own sample only', async (t) => {
  const { matcher, input, metadata, state } = setup(t);
  const first = await matcher.match(input);
  assert.ok(first);
  const signal = AbortSignal.timeout(10000);
  const second = await matcher.match({ ...input, signal });
  assert.ok(second);
  assert.equal(await matcher.recheck(siteId, first, signal, second), true);
  assert.equal(metadata.mock.callCount(), 2);
  assert.equal(await matcher.recheck(siteId, first, signal, second), false);
  assert.equal(await matcher.recheck(siteId, first, signal, { ...second }), false);
  const third = await matcher.match({ ...input, signal });
  assert.ok(third);
  assert.equal(await matcher.recheck(siteId, first, input.signal, third), false);
  assert.equal(await matcher.recheck(otherSite, first, signal, third), false);
  state.consentId = 'replacement';
  const fourth = await matcher.match({ ...input, signal });
  assert.ok(fourth);
  assert.equal(await matcher.recheck(siteId, first, signal, fourth), false);
});
