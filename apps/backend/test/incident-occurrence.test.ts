import assert from 'node:assert/strict';
import { test } from 'node:test';
import { incidentOccurrence } from '../src/modules/safety/incident-occurrence.js';
const now = new Date('2026-12-03T05:30:45.123Z');
test('manual occurrence preserves UTC instant and seconds across timezone offsets', () => {
  for (const time of ['2026-12-03T05:30:45.123Z', '2026-12-03T12:30:45.123+07:00'])
    assert.equal(incidentOccurrence(time, [], now).occurredAt.toISOString(), now.toISOString());
  assert.equal(incidentOccurrence('2026-12-02T00:00:00Z', [], now).occurredAt.getUTCDate(), 2);
});
test('rejects future instants, including the same day and malformed/missing times', () => {
  for (const time of [
    '2026-12-03T05:30:45.124Z',
    '2026-12-03T13:00:00+07:00',
    '2027-01-01T00:00:00Z',
    '',
    undefined,
  ])
    assert.throws(() => incidentOccurrence(time, [], now));
});
test('alert time uses earliest last detection and only a unanimous Zone', () => {
  const alerts = [
    { lastDetectedAt: new Date('2026-12-03T01:02:03.456Z'), zoneId: 'a' },
    { lastDetectedAt: new Date('2026-12-03T02:03:04Z'), zoneId: 'a' },
  ];
  assert.deepEqual(incidentOccurrence(undefined, alerts, now), {
    occurredAt: alerts[0]!.lastDetectedAt,
    zoneId: 'a',
  });
  assert.equal(
    incidentOccurrence(undefined, [...alerts, { ...alerts[0]!, zoneId: 'b' }], now).zoneId,
    null,
  );
  assert.throws(
    () =>
      incidentOccurrence(
        undefined,
        [...alerts, { lastDetectedAt: new Date(now.getTime() + 1), zoneId: 'a' }],
        now,
      ),
    /Thời điểm xảy ra không được ở tương lai/,
  );
});
