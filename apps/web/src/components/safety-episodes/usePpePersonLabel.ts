import type { SafetyFrameInboxPage } from '@smartsite/contracts/safety-episodes';
import { useTranslation } from 'react-i18next';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import {
  MAX_COLLAPSED_WORKERS,
  collectConfirmedFrameWorkers,
  hasLinkedPpeSuggestion,
  selectCachedCaseFaceSuggestion,
} from './tracked-face-suggestion-catalog';

export type SummaryCase = Pick<
  SafetyFrameInboxPage['items'][number]['cases'][number],
  'faceSuggestions' | 'confirmedIdentity' | 'source' | 'ppeFaceSource' | 'ppeCandidateSubtypes'
>;

export function usePpePersonLabel() {
  const { t } = useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  return (entry: SummaryCase, siteId: string, number: number) => {
    const confirmed = Array.from(collectConfirmedFrameWorkers([entry], siteId).values())[0];
    const suggested = hasLinkedPpeSuggestion(entry)
      ? selectCachedCaseFaceSuggestion(entry.faceSuggestions, siteId)
      : null;
    const worker = confirmed?.worker ?? suggested?.worker;
    const name = worker?.displayName ?? t('frameInbox.person', { number });
    const codes = entry.ppeCandidateSubtypes ?? [];
    const items = codes.length
      ? t('frameInbox.possibleMissing', {
          items: codes.map((code) => t('frameInbox.' + code)).join(', '),
        })
      : '';
    const status = confirmed
      ? tSafety('trackedFaceSuggestion.confirmed')
      : suggested
        ? tSafety('trackedFaceSuggestion.unverifiedShort')
        : '';
    return {
      number,
      title: [suggested ? name + ' (' + status + ')' : name, items].filter(Boolean).join(' — '),
      subtitle: worker ? (confirmed ? worker.externalId + ' · ' + status : worker.externalId) : '',
      confirmed: Boolean(confirmed),
      hasItems: Boolean(items),
      named: Boolean(worker),
    };
  };
}

// Keep each person's original number when prioritizing named PPE findings.
export function visiblePpeLabels(
  cases: readonly SummaryCase[],
  siteId: string,
  personLabel: ReturnType<typeof usePpePersonLabel>,
) {
  return cases
    .map((entry, index) => personLabel(entry, siteId, index + 1))
    .filter((label) => label.hasItems || label.named)
    .sort(
      (a, b) =>
        Number(b.hasItems) - Number(a.hasItems) ||
        Number(b.confirmed) - Number(a.confirmed) ||
        Number(b.named) - Number(a.named),
    )
    .slice(0, MAX_COLLAPSED_WORKERS);
}
