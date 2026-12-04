import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acceptsEpisodeFindingIncidents,
  EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER,
  EPISODE_FINDING_INCIDENTS_ACCEPT_MEDIA_TYPE,
  parseTrackedEpisodeDetail,
} from '../src/tracked-episode-frames.js';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const EPISODE_ID = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const SEGMENT_ID = '44444444-4444-4444-8444-444444444444';
const ALERT_1 = '55555555-5555-4555-8555-555555555555';
const ALERT_2 = '66666666-6666-4666-8666-666666666666';
const INCIDENT_ID = 'a7777777-7777-4777-8777-777777777777';

function baseDetail(findings: unknown[]) {
  return {
    episodeId: EPISODE_ID,
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    subject: {
      kind: 'TRACKED',
      segmentId: SEGMENT_ID,
      scopeSha256: 'a'.repeat(64),
    },
    firstObservedAt: '2026-12-04T00:00:00.000Z',
    lastObservedAt: '2026-12-04T00:00:05.000Z',
    contentRevision: 2,
    collectionState: 'COLLECTING',
    findings,
  };
}

test('Accept opt-in header is CORS-safelisted and acceptsEpisodeFindingIncidents parses safely', () => {
  // Fetch CORS-safelisted Accept header: <= 128 bytes and no CORS-unsafe request-header bytes.
  assert.ok(EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER.length <= 128);
  const corsUnsafeChars = new Set('"():<>?@[\\]{}');
  for (const ch of EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER) {
    const code = ch.charCodeAt(0);
    assert.ok(code >= 0x20 && code !== 0x7f && !corsUnsafeChars.has(ch));
  }
  assert.equal(acceptsEpisodeFindingIncidents(undefined), false);
  assert.equal(acceptsEpisodeFindingIncidents('application/json'), false);
  assert.equal(acceptsEpisodeFindingIncidents('*/*'), false);
  assert.equal(acceptsEpisodeFindingIncidents(EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER), true);
  assert.equal(
    acceptsEpisodeFindingIncidents(EPISODE_FINDING_INCIDENTS_ACCEPT_MEDIA_TYPE.toUpperCase()),
    true,
  );
  assert.equal(
    acceptsEpisodeFindingIncidents([
      'application/json',
      `${EPISODE_FINDING_INCIDENTS_ACCEPT_MEDIA_TYPE};q=0.8`,
    ]),
    true,
  );
  assert.equal(
    acceptsEpisodeFindingIncidents(
      `${EPISODE_FINDING_INCIDENTS_ACCEPT_MEDIA_TYPE};q=0, application/json`,
    ),
    false,
  );
});

test('parseTrackedEpisodeDetail enforces 4-way rolling compatibility (old/new consumer x old/new server)', () => {
  const legacy7KeyPayload = baseDetail([
    {
      alertId: ALERT_1,
      alertType: 'PPE_VIOLATION',
      candidateSubtype: 'NO_HARDHAT',
      status: 'CONFIRMED',
      alertRevision: 2,
      zoneId: null,
      observationCount: 3,
    },
  ]);
  const optIn8KeyPayload = baseDetail([
    {
      alertId: ALERT_1,
      alertType: 'PPE_VIOLATION',
      candidateSubtype: 'NO_HARDHAT',
      status: 'CONFIRMED',
      alertRevision: 2,
      zoneId: null,
      observationCount: 3,
      incidentId: null,
    },
    {
      alertId: ALERT_2,
      alertType: 'PPE_VIOLATION',
      candidateSubtype: 'NO_VEST',
      status: 'CONFIRMED',
      alertRevision: 3,
      zoneId: null,
      observationCount: 2,
      incidentId: INCIDENT_ID,
    },
  ]);

  // 1) Old strict consumer (default options, no opt-in) accepts legacy/default 7-key response
  //    and strictly rejects unsolicited incidentId (no silent shape widening).
  const oldOnDefault = parseTrackedEpisodeDetail(legacy7KeyPayload, SITE_ID, EPISODE_ID);
  assert.ok(oldOnDefault);
  assert.equal(Object.hasOwn(oldOnDefault.findings[0]!, 'incidentId'), false);
  assert.equal(parseTrackedEpisodeDetail(optIn8KeyPayload, SITE_ID, EPISODE_ID), null);

  // 2) New opt-in consumer accepts BOTH old 7-key server response (incidentId omitted, fail-closed)
  //    AND new 8-key opt-in server response (incidentId preserved as null or lowercase UUID).
  const newOnOld = parseTrackedEpisodeDetail(legacy7KeyPayload, SITE_ID, EPISODE_ID, {
    includeFindingIncidentId: true,
  });
  assert.ok(newOnOld);
  assert.equal(Object.hasOwn(newOnOld.findings[0]!, 'incidentId'), false);

  const newOnNew = parseTrackedEpisodeDetail(optIn8KeyPayload, SITE_ID, EPISODE_ID, {
    includeFindingIncidentId: true,
  });
  assert.ok(newOnNew);
  assert.equal(newOnNew.findings[0]?.incidentId, null);
  assert.equal(newOnNew.findings[1]?.incidentId, INCIDENT_ID);

  // 3) Rejects malformed incidentId values and non-boolean option values even when opted in.
  assert.equal(
    parseTrackedEpisodeDetail(optIn8KeyPayload, SITE_ID, EPISODE_ID, {
      includeFindingIncidentId: 'true' as unknown as boolean,
    }),
    null,
  );
  for (const badIncidentId of [INCIDENT_ID.toUpperCase(), 'not-a-uuid', '', 123, {}, undefined]) {
    const parsed = parseTrackedEpisodeDetail(
      baseDetail([
        {
          alertId: ALERT_1,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_HARDHAT',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          observationCount: 1,
          incidentId: badIncidentId,
        },
      ]),
      SITE_ID,
      EPISODE_ID,
      { includeFindingIncidentId: true },
    );
    assert.equal(parsed, null, `must reject incidentId=${String(badIncidentId)}`);
  }
});
