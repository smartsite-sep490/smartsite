import { usePpePersonLabel, visiblePpeLabels, type SummaryCase } from './usePpePersonLabel';
import { useTranslation } from 'react-i18next';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import {
  hasLinkedPpeSuggestion,
  collectConfirmedFrameWorkers,
  MAX_COLLAPSED_WORKERS,
  collectCachedFrameFaceSuggestions,
  selectCachedCaseFaceSuggestion,
  type CachedSafetyFaceSuggestion,
} from './tracked-face-suggestion-catalog';

export interface TrackedFaceSuggestionBadgeProps {
  suggestions?: readonly CachedSafetyFaceSuggestion[];
  siteId: string;
  variant: 'inline' | 'subject' | 'card';
}

/**
 * Pure presentational badge for precomputed cached Face suggestions returned in inbox payloads.
 * Never triggers Face inference or network requests on render or expand.
 */
export function TrackedFaceSuggestionBadge({
  suggestions,
  siteId,
  variant,
}: TrackedFaceSuggestionBadgeProps) {
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const resolved = selectCachedCaseFaceSuggestion(suggestions, siteId);

  if (!resolved) {
    return null;
  }

  const purposesAttr = resolved.purposes.join(',');

  if (variant === 'inline' || variant === 'subject') {
    return (
      <span
        data-testid="tracked-face-suggestion"
        data-suggestion-purpose={resolved.purposes[0]}
        data-suggestion-purposes={purposesAttr}
        data-suggestion-score-band={resolved.scoreBand}
        title={tSafety('trackedFaceSuggestion.unverifiedDisclaimer')}
        className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 [overflow-wrap:anywhere] rounded-md border border-dashed border-amber-300 bg-amber-50/75 px-2 py-0.5 text-xs text-amber-950"
      >
        <span className="font-semibold">{tSafety('trackedFaceSuggestion.label')}:</span>
        <span data-testid="tracked-face-suggestion-worker-name" className="font-semibold">
          {resolved.worker.displayName}
        </span>
        <span
          data-testid="tracked-face-suggestion-worker-code"
          className="font-mono text-amber-900"
        >
          ({resolved.worker.externalId})
        </span>
        {variant === 'inline' && (
          <span className="text-amber-800">
            · {tSafety('trackedFaceSuggestion.unverifiedShort')}
          </span>
        )}
      </span>
    );
  }

  return (
    <div
      role="status"
      data-testid="tracked-face-suggestion"
      data-suggestion-purpose={resolved.purposes[0]}
      data-suggestion-purposes={purposesAttr}
      data-suggestion-score-band={resolved.scoreBand}
      className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-2 [overflow-wrap:anywhere] rounded-lg border border-dashed border-amber-300 bg-amber-50/70 px-3 py-2 text-xs text-amber-950"
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold">{tSafety('trackedFaceSuggestion.label')}:</span>
          <span
            data-testid="tracked-face-suggestion-worker-name"
            className="font-bold text-slate-950"
          >
            {resolved.worker.displayName}
          </span>
          <span
            data-testid="tracked-face-suggestion-worker-code"
            className="inline-flex items-center rounded border border-amber-300/80 bg-white px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-800"
          >
            {resolved.worker.externalId}
          </span>
          <span className="rounded border border-amber-300/80 bg-amber-100/80 px-1.5 py-0.5 text-xs font-medium text-amber-950">
            {tSafety('trackedFaceSuggestion.unverifiedShort')}
          </span>
        </div>
        <p data-testid="tracked-face-suggestion-disclaimer" className="text-xs text-amber-900">
          {tSafety('trackedFaceSuggestion.unverifiedDisclaimer')}
        </p>
      </div>
    </div>
  );
}

export interface FrameCachedFaceSuggestionsSummaryProps {
  cases: readonly SummaryCase[];
  siteId: string;
  testId: string;
  hideUnverifiedNames?: boolean;
}

/**
 * Compact summary for collapsed notification and frame inbox rows showing precomputed
 * scoped names before expanding the row; confirmed names and technical suggestions stay separate.
 */
export function FrameCachedFaceSuggestionsSummary({
  cases,
  siteId,
  testId,
  hideUnverifiedNames = false,
}: FrameCachedFaceSuggestionsSummaryProps) {
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const personLabel = usePpePersonLabel();
  if (hideUnverifiedNames && cases.some((entry) => entry.ppeCandidateSubtypes?.length)) {
    return (
      <span className="mt-1 grid min-w-0 gap-1 text-xs [overflow-wrap:anywhere]">
        {visiblePpeLabels(cases, siteId, personLabel).map((label) => {
          return (
            <span key={label.number} data-testid={testId + '-person-' + label.number}>
              <strong className="block text-slate-950">{label.title}</strong>
              {label.subtitle && (
                <span
                  data-testid={testId + '-status-' + label.number}
                  className={label.confirmed ? 'text-emerald-800' : 'text-amber-900'}
                >
                  {label.subtitle}
                </span>
              )}
            </span>
          );
        })}
        {cases.length > MAX_COLLAPSED_WORKERS && (
          <span>
            {tSafety('trackedFaceSuggestion.moreWorkers', {
              count: cases.length - MAX_COLLAPSED_WORKERS,
            })}
          </span>
        )}
      </span>
    );
  }
  const confirmed = collectConfirmedFrameWorkers(cases, siteId);
  const resolvedList = collectCachedFrameFaceSuggestions(
    cases.filter((entry) => entry.confirmedIdentity === undefined),
    siteId,
  );

  if (resolvedList.length === 0 && confirmed.size === 0) {
    return null;
  }

  // Older servers lack per-person provenance. Keep such previews anonymous.
  const named = hideUnverifiedNames
    ? collectCachedFrameFaceSuggestions(cases.filter(hasLinkedPpeSuggestion), siteId)
    : resolvedList;
  const visible = named.slice(0, MAX_COLLAPSED_WORKERS);
  const overflowCount = named.length - visible.length;

  return (
    <>
      {confirmed.size > 0 && (
        <span
          data-testid={testId + '-confirmed'}
          className="mt-1 flex min-w-0 max-w-full flex-wrap gap-x-1 [overflow-wrap:anywhere] rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-950"
        >
          <span className="font-semibold">{tSafety('trackedFaceSuggestion.confirmed')}:</span>
          {[...confirmed.values()].slice(0, MAX_COLLAPSED_WORKERS).map(({ worker }, index) => (
            <span key={worker.id}>
              {index > 0 ? ', ' : ' '}
              {worker.displayName} ({worker.externalId})
            </span>
          ))}
          {confirmed.size > MAX_COLLAPSED_WORKERS && (
            <span>
              {tSafety('trackedFaceSuggestion.moreWorkers', {
                count: confirmed.size - MAX_COLLAPSED_WORKERS,
              })}
            </span>
          )}
        </span>
      )}
      {visible.length === 0 && resolvedList.length > 0 && hideUnverifiedNames && (
        <span data-testid={testId} className="mt-1 inline-block text-xs font-medium text-amber-900">
          {tSafety('trackedFaceSuggestion.unverifiedShort')}
        </span>
      )}
      {visible.length > 0 && (
        <span
          data-testid={testId}
          title={tSafety('trackedFaceSuggestion.unverifiedDisclaimer')}
          className="mt-1 inline-flex max-w-full flex-wrap items-center gap-x-1 gap-y-0.5 rounded-md border border-dashed border-amber-300 bg-amber-50/75 px-2 py-0.5 text-xs leading-snug text-amber-950"
        >
          <span className="font-semibold">{tSafety('trackedFaceSuggestion.label')}:</span>
          {visible.map((item, index) => (
            <span
              key={item.worker.id}
              data-testid="cached-face-suggestion-worker"
              className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-1 [overflow-wrap:anywhere]"
            >
              {index > 0 && (
                <span aria-hidden="true" className="text-amber-700">
                  ,
                </span>
              )}
              <span className="font-semibold text-slate-950">{item.worker.displayName}</span>
              <span className="font-mono text-amber-900">({item.worker.externalId})</span>
            </span>
          ))}
          {overflowCount > 0 && (
            <span className="font-medium text-amber-900">
              {tSafety('trackedFaceSuggestion.moreWorkers', { count: overflowCount })}
            </span>
          )}
          <span className="text-amber-800">
            · {tSafety('trackedFaceSuggestion.unverifiedShort')}
          </span>
        </span>
      )}
    </>
  );
}
