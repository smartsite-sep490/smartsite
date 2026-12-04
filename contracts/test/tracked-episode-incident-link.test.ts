import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTrackedEpisodeDetail } from '../src/tracked-episode-frames.js';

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

test('parseTrackedEpisodeDetail parses additive finding incidentId (null, lowercase UUID, legacy omitted) and rejects malformed values', () => {
  const valid = parseTrackedEpisodeDetail(
    baseDetail([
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
    ]),
    SITE_ID,
    EPISODE_ID,
  );
  assert.ok(valid);
  assert.equal(valid.findings[0]?.incidentId, null);
  assert.equal(valid.findings[1]?.incidentId, INCIDENT_ID);

  // Backward compatibility with pre-change 7-key findings without incidentId.
  const legacy = parseTrackedEpisodeDetail(
    baseDetail([
      {
        alertId: ALERT_1,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'NO_HARDHAT',
        status: 'PENDING_REVIEW',
        alertRevision: 1,
        zoneId: null,
        observationCount: 1,
      },
    ]),
    SITE_ID,
    EPISODE_ID,
  );
  assert.ok(legacy);
  assert.equal(legacy.findings[0]?.incidentId, null);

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
    );
    assert.equal(parsed, null, `must reject incidentId=${String(badIncidentId)}`);
  }
});
