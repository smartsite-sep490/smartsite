import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PPE_ITEMS, type PpeItem } from '@smartsite/contracts/ppe-items';
import type { CameraPresentationOverlay } from '../cameras/matchedCameraPresentation';
import { formatItemName } from '../cameras/overlayLayoutUtils';

type Seen = Record<string, { first: number; last: number; confirmed: boolean }>;

export function updateSeen(previous: Seen, packet: CameraPresentationOverlay, now: number): Seen {
  const at = Date.parse(packet.capturedAt);
  const next: Seen = {};
  if (packet.overlayStage !== 'TRACKED_ANALYSIS' || !(at <= now + 1000 && now - at < 2000))
    return next;
  for (const person of packet.detections) {
    if (!person.active || person.trackId == null) continue;
    for (const item of PPE_ITEMS) {
      const key = person.trackId + '/' + item;
      const prior = previous[key];
      const old = prior && at >= prior.last && at - prior.last < 1200 ? prior : undefined;
      const status = person.ppeStatus?.[item];
      if (status === 'PRESENT') {
        const first = old?.first ?? at;
        next[key] = { first, last: at, confirmed: at - first >= 300 };
      } else if (
        status !== 'MISSING' &&
        old?.confirmed &&
        !person.confirmedMissingItems?.includes(item)
      )
        next[key] = old;
    }
  }
  return next;
}

export function RecentPpe({ packet }: { packet: CameraPresentationOverlay }) {
  const { i18n } = useTranslation();
  const vi = i18n.language.startsWith('vi');
  const [seen, setSeen] = useState<Seen>({});
  useEffect(() => {
    const now = Date.now();
    setSeen((prev) => updateSeen(prev, packet, now));
  }, [packet]);
  useEffect(() => {
    const deadline = Math.min(...Object.values(seen).map((v) => v.last + 1200));
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () =>
        setSeen((prev) =>
          Object.fromEntries(Object.entries(prev).filter(([, v]) => v.last + 1200 > Date.now())),
        ),
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [seen]);
  return (
    <div className="min-h-8 bg-slate-950 px-4 py-1 text-sm text-sky-200">
      {packet.detections.map((person) => {
        const items = PPE_ITEMS.filter(
          (item: PpeItem) =>
            person.active &&
            person.ppeStatus?.[item] !== 'MISSING' &&
            seen[person.trackId + '/' + item]?.confirmed,
        );
        return items.length ? (
          <span key={person.trackId} className="mr-4">
            #{person.trackId} · {vi ? 'Vừa thấy' : 'Recently seen'}{' '}
            {items.map((item) => formatItemName(item, vi ? 'vi' : 'en')).join(', ')}
          </span>
        ) : null;
      })}
    </div>
  );
}
