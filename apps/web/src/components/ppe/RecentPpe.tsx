import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PPE_ITEMS, type PpeItem } from '@smartsite/contracts/ppe-items';
import type { CameraPresentationOverlay } from '../cameras/matchedCameraPresentation';
import { formatItemName } from '../cameras/overlayLayoutUtils';
import { zonePolygonsRevisionSignature } from '../cameras/liveOverlayAlignment';
import { recentForPerson, updateSeen, type Seen } from './recentPpeState';

import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
registerFeatureCatalog({
  en: {
    'focus.recent.missing': 'Missing item recorded',
    'focus.recent.pending': 'Checking',
    'focus.recent.present': 'Recently seen',
  },
  vi: {
    'focus.recent.missing': 'Đã ghi nhận thiếu',
    'focus.recent.pending': 'Đang kiểm tra',
    'focus.recent.present': 'Vừa thấy',
  },
});
export function RecentPpe({ packet }: { packet: CameraPresentationOverlay }) {
  // Track numbers can be reused after a view change. Retire badges with
  // their overlay coordinate system before the first paint of the new view.
  const scope = JSON.stringify([
    packet.cameraExternalId,
    packet.sessionId,
    packet.sourceKind,
    packet.width,
    packet.height,
    packet.zoneAnchor,
    zonePolygonsRevisionSignature(packet.zonePolygons),
  ]);
  return <ScopedRecentPpe key={scope} packet={packet} />;
}

function ScopedRecentPpe({ packet }: { packet: CameraPresentationOverlay }) {
  const { t, i18n } = useTranslation(SAFETY_NAMESPACE);
  const at = Date.parse(packet.capturedAt);
  const vi = i18n.language.startsWith('vi');
  const [seen, setSeen] = useState<Seen>({});
  const accumulated = useRef<Seen>({});
  const paint = useRef<number | null>(null);
  // Fold every packet into bounded track state, even when several arrive
  // before the next paint. Only the display update may be coalesced.
  useEffect(() => {
    accumulated.current = updateSeen(accumulated.current, packet, Date.now());
    if (paint.current !== null) return;
    paint.current = window.requestAnimationFrame(() => {
      paint.current = null;
      accumulated.current = unexpired(accumulated.current);
      setSeen(accumulated.current);
    });
  }, [packet]);
  useEffect(
    () => () => {
      if (paint.current !== null) window.cancelAnimationFrame(paint.current);
      paint.current = null;
    },
    [],
  );
  useEffect(() => {
    const deadline = Math.min(...Object.values(seen).map((v) => v.last + 1200));
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () => {
        accumulated.current = unexpired(accumulated.current);
        setSeen(accumulated.current);
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [seen]);
  const hasTrackedPerson =
    packet.overlayStage === 'TRACKED_ANALYSIS' &&
    packet.detections.some((person) => person.trackId != null);
  return (
    <div
      className={
        hasTrackedPerson
          ? 'grid min-h-9 min-w-0 gap-1 bg-slate-950 px-4 py-1 text-sm text-sky-200'
          : 'grid min-h-9 min-w-0 gap-1 bg-slate-950 px-4 py-1 text-sm text-sky-200 empty:hidden'
      }
    >
      {packet.detections.map((person) => {
        if (person.trackId == null) return null;
        const names = (missing: boolean) =>
          PPE_ITEMS.filter((item: PpeItem) => {
            const state = recentForPerson(seen, person, item, at);
            return (
              (missing
                ? person.confirmedMissingItems?.includes(item) || state?.missing
                : state?.confirmed && !state.missing) &&
              person.ppeStatus?.[item] !== (missing ? 'PRESENT' : 'MISSING')
            );
          })
            .map((item) => formatItemName(item, vi ? 'vi' : 'en'))
            .join(', ');
        const missing = names(true);
        const present = names(false);
        const pending = PPE_ITEMS.filter(
          (item) =>
            person.ppeStatus?.[item] === 'MISSING' &&
            !person.confirmedMissingItems?.includes(item) &&
            !recentForPerson(seen, person, item, at)?.missing,
        )
          .map((item) => formatItemName(item, vi ? 'vi' : 'en'))
          .join(', ');
        return missing || present || pending ? (
          <span key={person.trackId} className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="font-medium tabular-nums text-slate-200">#{person.trackId}</span>
            {missing && (
              <strong className="rounded bg-orange-950 px-2 py-1 text-orange-200">
                {t('focus.recent.missing')} {missing}
              </strong>
            )}
            {pending && (
              <span className="rounded bg-slate-800 px-2 py-1 text-slate-200">
                {t('focus.recent.pending')} {pending}
              </span>
            )}
            {present && (
              <span className="rounded bg-sky-950 px-2 py-1 text-sky-200">
                {t('focus.recent.present')} {present}
              </span>
            )}
          </span>
        ) : null;
      })}
    </div>
  );
}

function unexpired(seen: Seen): Seen {
  const now = Date.now();
  return Object.fromEntries(Object.entries(seen).filter(([, v]) => v.last + 1200 > now));
}
