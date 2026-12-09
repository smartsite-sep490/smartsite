import { useQuery } from '@tanstack/react-query';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import {
  parseTrackedEpisodeMediaSource,
  parseTrackedFaceSuggestion,
  type TrackedEpisodeMediaSource,
  type TrackedFaceSuggestion,
} from '@smartsite/contracts/tracked-episode-frames';
import { useTranslation } from 'react-i18next';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import './tracked-face-suggestion-catalog';

export const TRACKED_FACE_SUGGESTION_STALE_TIME_MS = 60_000;

export interface TrackedFaceSuggestionClient {
  getTrackedFaceSuggestion?: SmartSiteManagementClient['getTrackedFaceSuggestion'];
}

export interface TrackedFaceSuggestionBadgeProps {
  client: TrackedFaceSuggestionClient;
  token: string;
  scopeKey: string;
  apiUrl?: string;
  siteId: string;
  episodeId: string;
  source: TrackedEpisodeMediaSource | null;
  enabled?: boolean;
  variant: 'inline' | 'card';
}

export function TrackedFaceSuggestionBadge({
  client,
  token,
  scopeKey,
  apiUrl = '',
  siteId,
  episodeId,
  source,
  enabled = true,
  variant,
}: TrackedFaceSuggestionBadgeProps) {
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);

  const validSource = source
    ? parseTrackedEpisodeMediaSource({
        alertId: source.alertId,
        eventId: source.eventId,
        personObservationIndex: source.personObservationIndex,
        evidenceIndex: source.evidenceIndex,
      })
    : null;
  const normalizedSiteId = siteId.trim();
  const normalizedEpisodeId = episodeId.trim();
  const normalizedScopeKey = scopeKey.trim();

  const canQuery =
    enabled &&
    Boolean(token.trim()) &&
    Boolean(normalizedScopeKey) &&
    Boolean(normalizedSiteId) &&
    Boolean(normalizedEpisodeId) &&
    validSource !== null &&
    typeof client.getTrackedFaceSuggestion === 'function';

  // Never include the raw token in any query key or DOM text.
  const suggestionQuery = useQuery<TrackedFaceSuggestion>({
    queryKey: [
      'tracked-face-suggestion',
      normalizedScopeKey,
      apiUrl,
      normalizedSiteId.toLowerCase(),
      normalizedEpisodeId.toLowerCase(),
      validSource?.alertId ?? '',
      validSource?.eventId ?? '',
      validSource?.personObservationIndex ?? -1,
      validSource?.evidenceIndex ?? -1,
    ],
    enabled: canQuery,
    staleTime: TRACKED_FACE_SUGGESTION_STALE_TIME_MS,
    gcTime: TRACKED_FACE_SUGGESTION_STALE_TIME_MS,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      if (!validSource || typeof client.getTrackedFaceSuggestion !== 'function') {
        return { state: 'UNAVAILABLE' };
      }
      const response = await client.getTrackedFaceSuggestion(
        token,
        normalizedSiteId,
        normalizedEpisodeId,
        validSource,
        { signal },
      );
      return parseTrackedFaceSuggestion(response, normalizedSiteId) ?? { state: 'UNAVAILABLE' };
    },
  });

  if (!canQuery || !suggestionQuery.isSuccess || suggestionQuery.isError) {
    return null;
  }

  const suggestion = suggestionQuery.data;

  if (suggestion.state === 'HUMAN_REVIEWED') {
    if (variant === 'inline') {
      return (
        <span
          data-testid="tracked-face-suggestion-human-reviewed"
          className="inline-flex items-center rounded-md border border-slate-300 bg-slate-100/90 px-2 py-0.5 text-xs font-medium text-slate-700"
        >
          {tSafety('trackedFaceSuggestion.humanReviewedShort')}
        </span>
      );
    }
    return (
      <div
        role="status"
        data-testid="tracked-face-suggestion-human-reviewed"
        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
      >
        {tSafety('trackedFaceSuggestion.humanReviewedNote')}
      </div>
    );
  }

  if (suggestion.state !== 'SUGGESTED') {
    return null;
  }

  if (variant === 'inline') {
    return (
      <span
        data-testid="tracked-face-suggestion"
        data-suggestion-purpose={suggestion.purpose}
        data-suggestion-score-band={suggestion.scoreBand}
        title={tSafety('trackedFaceSuggestion.unverifiedDisclaimer')}
        className="inline-flex flex-wrap items-center gap-1 rounded-md border border-dashed border-amber-300 bg-amber-50/75 px-2 py-0.5 text-xs text-amber-950"
      >
        <span className="font-semibold">{tSafety('trackedFaceSuggestion.label')}:</span>
        <span data-testid="tracked-face-suggestion-worker-name" className="font-semibold">
          {suggestion.worker.displayName}
        </span>
        <span
          data-testid="tracked-face-suggestion-worker-code"
          className="font-mono text-amber-900"
        >
          ({suggestion.worker.externalId})
        </span>
        <span className="text-amber-800">· {tSafety('trackedFaceSuggestion.unverifiedShort')}</span>
      </span>
    );
  }

  return (
    <div
      role="status"
      data-testid="tracked-face-suggestion"
      data-suggestion-purpose={suggestion.purpose}
      data-suggestion-score-band={suggestion.scoreBand}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-amber-300 bg-amber-50/70 px-3 py-2 text-xs text-amber-950"
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold">{tSafety('trackedFaceSuggestion.label')}:</span>
          <span
            data-testid="tracked-face-suggestion-worker-name"
            className="font-bold text-slate-950"
          >
            {suggestion.worker.displayName}
          </span>
          <span
            data-testid="tracked-face-suggestion-worker-code"
            className="inline-flex items-center rounded border border-amber-300/80 bg-white px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-800"
          >
            {suggestion.worker.externalId}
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
