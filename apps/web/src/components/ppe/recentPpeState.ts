import { PPE_ITEMS } from '@smartsite/contracts/ppe-items';
import type { CameraPresentationOverlay } from '../cameras/matchedCameraPresentation';

type Person = CameraPresentationOverlay['detections'][number];
type Box = Person['boundingBox'];

export type Seen = Record<
  string,
  { first: number; last: number; confirmed: boolean; missing?: boolean; box: Box }
>;

// A recycled ID alone cannot carry PPE evidence across disjoint people.
// Also guard the render before the coalesced animation frame commits.
export function recentForPerson(previous: Seen, person: Person, item: string, at: number) {
  const prior = previous[person.trackId + '/' + item];
  if (!prior || !(at >= prior.last && at - prior.last < 1200)) return undefined;
  const a = prior.box;
  const b = person.boundingBox;
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1 ? prior : undefined;
}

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
      const old = recentForPerson(previous, person, item, at);
      const box = person.boundingBox;
      const status = person.ppeStatus?.[item];
      if (status === 'PRESENT') {
        const first = old && !old.missing ? old.first : at;
        next[key] = { box, first, last: at, confirmed: at - first >= 300 };
      } else if (status === 'MISSING' && person.confirmedMissingItems?.includes(item)) {
        next[key] = { box, first: at, last: at, confirmed: true, missing: true };
      } else if (
        old?.confirmed &&
        (old.missing || (status !== 'MISSING' && !person.confirmedMissingItems?.includes(item)))
      ) {
        // Follow gradual motion without extending the original evidence lifetime.
        next[key] = { ...old, box };
      }
    }
  }
  return next;
}
