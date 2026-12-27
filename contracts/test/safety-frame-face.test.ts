import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSafetyFrameInboxPage } from '../src/safety-episode-api.js';

const id = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const suggestion = {
  state: 'SUGGESTED',
  purpose: 'SAFETY_MF05',
  worker: {
    id: id('1'),
    siteId: id('2'),
    externalId: 'W-001',
    displayName: 'Synthetic worker',
    isActive: true,
  },
  scoreBand: 'HIGH',
  identityEstablished: false,
  authorityEstablished: false,
};
function page(faceSuggestions?: unknown) {
  return {
    total: 1,
    unreadCount: 1,
    items: [
      {
        siteId: id('2'),
        cameraId: id('3'),
        frameKey: 'frame-1',
        siteName: 'Synthetic site',
        cameraName: 'Synthetic camera',
        capturedAt: '2026-12-09T00:00:00Z',
        unread: true,
        findingCount: 2,
        cases: [
          {
            recipientId: id('4'),
            episodeId: id('5'),
            contentRevision: 1,
            unread: true,
            findingCount: 2,
            source: null,
            zoneEntries: [],
            ...(faceSuggestions === undefined ? {} : { faceSuggestions }),
          },
        ],
      },
    ],
  };
}
test('frame inbox remains compatible without Face and carries cached suggested Worker before opening a case', () => {
  assert.ok(parseSafetyFrameInboxPage(page()));
  assert.ok(parseSafetyFrameInboxPage(page([suggestion])));
  assert.ok(
    parseSafetyFrameInboxPage(page([suggestion, { ...suggestion, purpose: 'SAFETY_MF06' }])),
  );
});
test('frame identity parser rejects cross-site, final authority, duplicate purposes and conflicting workers', () => {
  for (const value of [
    null,
    [suggestion, suggestion],
    [{ ...suggestion, worker: { ...suggestion.worker, siteId: id('9') } }],
    [{ ...suggestion, authorityEstablished: true }],
    [
      suggestion,
      { ...suggestion, purpose: 'SAFETY_MF06', worker: { ...suggestion.worker, id: id('9') } },
    ],
  ])
    assert.equal(parseSafetyFrameInboxPage(page(value)), null);
});

test('frame inbox accepts optional area names but rejects malformed supplied names', () => {
  function withName(zoneName: unknown) {
    const value = page();
    const frame = value.items[0]!;
    return {
      ...value,
      items: [
        {
          ...frame,
          cases: [
            {
              ...frame.cases[0],
              zoneEntries: [
                {
                  requestId: id('6'),
                  zoneId: id('7'),
                  status: 'ALLOWED',
                  reasonCode: 'POLICY_NONE',
                  provenance: 'TRUSTED_SERVICE',
                  ...(zoneName === undefined ? {} : { zoneName }),
                },
              ],
            },
          ],
        },
      ],
    };
  }
  for (const name of [undefined, null, 'Khu kiểm tra PPE M01']) {
    assert.ok(parseSafetyFrameInboxPage(withName(name)));
  }
  for (const name of ['', '   ', 123, false, { name: 'Other area' }, ['Other area']]) {
    assert.equal(parseSafetyFrameInboxPage(withName(name)), null);
  }
});

test('confirmed inbox identity is exact-source, active and separate from suggestions', () => {
  const source = {
    alertId: id('6'),
    eventId: id('7'),
    personObservationIndex: 0,
    evidenceIndex: 0,
  };
  const identity = { source, worker: suggestion.worker, verificationMethod: 'MANUAL' };
  const input = (
    confirmedIdentity: unknown,
    sourceValue: unknown = { ...source, sha256: 'a'.repeat(64) },
    faceSuggestions?: unknown,
  ) => {
    const value = page(faceSuggestions);
    return {
      ...value,
      items: [
        {
          ...value.items[0]!,
          cases: [{ ...value.items[0]!.cases[0]!, source: sourceValue, confirmedIdentity }],
        },
      ],
    };
  };
  assert.ok(parseSafetyFrameInboxPage(input(identity)));
  for (const bad of [
    { ...identity, worker: { ...suggestion.worker, siteId: id('9') } },
    { ...identity, worker: { ...suggestion.worker, isActive: false } },
    { ...identity, verificationMethod: 'AUTOMATIC' },
    { ...identity, source: { ...source, eventId: id('8') } },
    { ...identity, source: { ...source, personObservationIndex: 1 } },
    { ...identity, source: { ...source, evidenceIndex: 1 } },
    { ...identity, permission: 'ALLOWED' },
  ])
    assert.equal(parseSafetyFrameInboxPage(input(bad)), null);
  assert.equal(parseSafetyFrameInboxPage(input(identity, null)), null);
  assert.equal(
    parseSafetyFrameInboxPage(input(identity, { ...source, sha256: 'a'.repeat(64) }, [suggestion])),
    null,
  );
});

test('PPE preview requires HIGH MF05 evidence from the exact inbox subject', () => {
  const link = { eventId: id('6'), personObservationIndex: 0, sha256: 'a'.repeat(64) };
  const check = (ppeFaceSource: unknown, candidate = suggestion, findingCount = 2) => {
    const value = page([candidate]);
    const frame = value.items[0]!;
    frame.findingCount = findingCount;
    Object.assign(frame.cases[0]!, {
      findingCount,
      source: { ...link, alertId: id('7'), evidenceIndex: 0 },
      ppeFaceSource,
    });
    return parseSafetyFrameInboxPage(value);
  };
  assert.ok(check(link));
  for (const change of [
    { eventId: id('9') },
    { personObservationIndex: 1 },
    { sha256: 'b'.repeat(64) },
    { extra: true },
  ])
    assert.equal(check({ ...link, ...change }), null);
  assert.equal(check(link, { ...suggestion, scoreBand: 'MEDIUM' }), null);
  assert.equal(check(link, { ...suggestion, purpose: 'SAFETY_MF06' }), null);
  assert.equal(check(link, suggestion, 0), null);
});

test('PPE summary accepts only distinct item codes within this subject count', () => {
  const parse = (ppeCandidateSubtypes: unknown) => {
    const value = page();
    Object.assign(value.items[0]!.cases[0]!, { ppeCandidateSubtypes });
    return parseSafetyFrameInboxPage(value);
  };
  assert.ok(parse(['PPE_HARD_HAT_MISSING', 'PPE_MASK_MISSING']));
  assert.ok(parse([]));
  for (const invalid of [
    null,
    'PPE_MASK_MISSING',
    ['RESTRICTED_ZONE_INTRUSION'],
    ['PPE_MASK_MISSING', 'PPE_MASK_MISSING'],
    ['PPE_HARD_HAT_MISSING', 'PPE_MASK_MISSING', 'PPE_GLOVES_MISSING'],
  ])
    assert.equal(parse(invalid), null);
});
