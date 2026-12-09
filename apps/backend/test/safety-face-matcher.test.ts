import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { SafetyFaceMatcher } from '../src/modules/workforce/identity/safety-face-matcher.js';

const reference = 'synthetic-reference';
const hash = createHash('sha256').update(reference).digest('hex');
const revision = '22222222-2222-4222-8222-222222222222';
const input = {
  siteId: '11111111-1111-4111-8111-111111111111',
  purpose: 'SAFETY_MF05' as const,
  modelVersion: 'synthetic-v1',
  jpeg: Buffer.from([0xff, 0xd8, 0xff]),
  signal: new AbortController().signal,
};

test('Safety Face matcher checks model and exact consent-scoped candidate set', async () => {
  let result: unknown = {
    status: 'MATCHED',
    candidateProfileReference: reference,
    modelVersion: 'synthetic-v1',
    scoreBand: 'HIGH',
  };
  let readPurpose: string | undefined;
  const matcher = new SafetyFaceMatcher(
    {
      readForSafety: async (_site, _model, _signal, purpose) => {
        readPurpose = purpose;
        return {
          status: 'AVAILABLE',
          candidates: [
            {
              profileReferenceHash: hash,
              profileRevision: revision,
              encryptedTemplate: 'x'.repeat(128),
            },
          ],
        };
      },
    },
    { verify: async () => result as never },
  );
  assert.deepEqual(await matcher.match(input), {
    state: 'CANDIDATE_REFERENCE',
    profileReferenceHash: hash,
    profileRevision: revision,
    modelVersion: 'synthetic-v1',
    scoreBand: 'HIGH',
  });
  assert.equal(readPurpose, 'SAFETY_MF05');
  for (const invalid of [
    {
      status: 'MATCHED',
      candidateProfileReference: 'foreign',
      modelVersion: 'synthetic-v1',
      scoreBand: 'HIGH',
    },
    {
      status: 'MATCHED',
      candidateProfileReference: reference,
      modelVersion: 'other',
      scoreBand: 'HIGH',
    },
    {
      status: 'MATCHED',
      candidateProfileReference: reference,
      modelVersion: 'synthetic-v1',
      scoreBand: 'INVALID',
    },
    { status: 'UNKNOWN' },
  ]) {
    result = invalid;
    assert.deepEqual(await matcher.match(input), { state: 'UNAVAILABLE' });
  }
});

test('missing consent, invalid input, abort and Face outage produce no Worker suggestion', async () => {
  let calls = 0;
  const matcher = new SafetyFaceMatcher(
    { readForSafety: async () => ({ status: 'AVAILABLE', candidates: [] }) },
    {
      verify: async () => {
        calls++;
        throw new Error('synthetic outage');
      },
    },
  );
  assert.deepEqual(await matcher.match(input), { state: 'UNAVAILABLE' });
  assert.deepEqual(await matcher.match({ ...input, signal: AbortSignal.abort() }), {
    state: 'UNAVAILABLE',
  });
  assert.deepEqual(await matcher.match({ ...input, jpeg: Buffer.from([1, 2, 3]) }), {
    state: 'UNAVAILABLE',
  });
  assert.equal(calls, 0);
});

test('cancellation and service failure after candidate selection cannot produce a suggestion', async () => {
  const controller = new AbortController();
  const candidates = {
    readForSafety: async () => ({
      status: 'AVAILABLE' as const,
      candidates: [
        {
          profileReferenceHash: hash,
          profileRevision: revision,
          encryptedTemplate: 'x'.repeat(128),
        },
      ],
    }),
  };
  const aborted = new SafetyFaceMatcher(candidates, {
    verify: async (value) => {
      assert.equal(value.signal, controller.signal);
      controller.abort();
      return {
        status: 'MATCHED',
        candidateProfileReference: reference,
        modelVersion: 'synthetic-v1',
        scoreBand: 'HIGH',
      };
    },
  });
  assert.deepEqual(await aborted.match({ ...input, signal: controller.signal }), {
    state: 'UNAVAILABLE',
  });
  const outage = new SafetyFaceMatcher(candidates, {
    verify: async () => {
      throw new Error('synthetic Face unavailable');
    },
  });
  assert.deepEqual(await outage.match(input), { state: 'UNAVAILABLE' });
});

test('caller mutation during verification cannot change the matching model or purpose', async () => {
  const mutable = { ...input };
  const matcher = new SafetyFaceMatcher(
    {
      readForSafety: async () => ({
        status: 'AVAILABLE',
        candidates: [
          {
            profileReferenceHash: hash,
            profileRevision: revision,
            encryptedTemplate: 'x'.repeat(128),
          },
        ],
      }),
    },
    {
      verify: async () => {
        mutable.modelVersion = 'other-model';
        return {
          status: 'MATCHED',
          modelVersion: 'other-model',
          candidateProfileReference: reference,
          scoreBand: 'HIGH',
        };
      },
    },
  );
  assert.deepEqual(await matcher.match(mutable), { state: 'UNAVAILABLE' });
});
