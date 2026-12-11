import { PPE_ITEMS } from '@smartsite/contracts/ppe-items';
import type { CameraPresentationOverlay } from '../cameras/matchedCameraPresentation';

export type Seen = Record<
  string,
  { first: number; last: number; confirmed: boolean; missing?: boolean }
>;

export function updateSeen(previous: Seen, packet: CameraPresentationOverlay, now: number): Seen {
  const at = Date.parse(packet.capturedAt);
  const next: Seen = {};
  if (packet.overlayStage !== 'TRACKED_ANALYSIS' || !(at <= now + 1000 && now - at < 2000))
    return next;
  for (const person of packet.detections) {
    // active flags a confirmed alert, not whether the person is tracked.
    if (person.trackId == null) continue;
    for (const item of PPE_ITEMS) {
      const key = person.trackId + '/' + item;
      const prior = previous[key];
      const old = prior && at >= prior.last && at - prior.last < 1200 ? prior : undefined;
      const status = person.ppeStatus?.[item];
      if (status === 'PRESENT') {
        const first = old && !old.missing ? old.first : at;
        next[key] = { first, last: at, confirmed: at - first >= 300 };
      } else if (status === 'MISSING' && person.confirmedMissingItems?.includes(item)) {
        next[key] = { first: at, last: at, confirmed: true, missing: true };
      } else if (
        old?.confirmed &&
        (old.missing || (status !== 'MISSING' && !person.confirmedMissingItems?.includes(item)))
      ) {
        next[key] = old;
      }
    }
  }
  return next;
}
