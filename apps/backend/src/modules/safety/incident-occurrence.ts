import { invalid } from '../../common/configuration/commands.js';

/** A creation-time snapshot; never recompute when adding more sources later. */
export function incidentOccurrence(
  manual: string | undefined,
  alerts: { lastDetectedAt: Date; zoneId: string | null }[],
  now: Date = new Date(),
) {
  const times = alerts.length
    ? alerts.map((a) => (a.lastDetectedAt instanceof Date ? a.lastDetectedAt.getTime() : NaN))
    : [Date.parse(manual ?? '')];
  if (times.some((time) => !Number.isFinite(time))) invalid('Invalid occurrence time');
  // Validate every source, even when the earliest source itself is in the past.
  if (times.some((time) => time > now.getTime()))
    invalid('Thời điểm xảy ra không được ở tương lai.', [
      {
        code: 'FUTURE_OCCURRENCE',
        path: '/occurredAt',
        message: 'Thời điểm xảy ra không được ở tương lai.',
      },
    ]);
  const zones = new Set(alerts.map((a) => a.zoneId));
  return {
    occurredAt: new Date(Math.min(...times)),
    zoneId: zones.size === 1 ? alerts[0]!.zoneId : null,
  };
}
