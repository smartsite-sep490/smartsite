import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PPE_ITEMS, type PpeItem } from '@smartsite/contracts/ppe-items';
import type { CameraPresentationOverlay } from '../cameras/matchedCameraPresentation';
import { formatItemName } from '../cameras/overlayLayoutUtils';
import { updateSeen, type Seen } from './recentPpeState';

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
  const { t, i18n } = useTranslation(SAFETY_NAMESPACE);
  const vi = i18n.language.startsWith('vi');
  const [seen, setSeen] = useState<Seen>({});
  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      const now = Date.now();
      setSeen((prev) => updateSeen(prev, packet, now));
    });
    return () => window.cancelAnimationFrame(id);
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
        if (person.trackId == null) return null;
        const names = (missing: boolean) =>
          PPE_ITEMS.filter((item: PpeItem) => {
            const state = seen[person.trackId + '/' + item];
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
            !seen[person.trackId + '/' + item]?.missing,
        )
          .map((item) => formatItemName(item, vi ? 'vi' : 'en'))
          .join(', ');
        return missing || present || pending ? (
          <span key={person.trackId} className="mr-4">
            #{person.trackId}
            {missing && (
              <strong className="text-orange-300">
                {' '}
                · {t('focus.recent.missing')} {missing}
              </strong>
            )}
            {pending && (
              <span>
                {' '}
                · {t('focus.recent.pending')} {pending}
              </span>
            )}
            {present && (
              <span>
                {' '}
                · {t('focus.recent.present')} {present}
              </span>
            )}
          </span>
        ) : null;
      })}
    </div>
  );
}
