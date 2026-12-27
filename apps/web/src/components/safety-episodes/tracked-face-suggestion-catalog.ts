import { parseSafetyFrameConfirmedIdentity, type SafetyFrameInboxPage } from '@smartsite/contracts/safety-episodes';
import {
  parseTrackedFaceSuggestion,
  type TrackedFaceSuggestion,
} from '@smartsite/contracts/tracked-episode-frames';
import {
  hasRegisteredFeatureKey,
  registerFeatureCatalog,
} from '../../i18n/feature-catalog-registry';

export type CachedSafetyFaceSuggestion = Extract<TrackedFaceSuggestion, { state: 'SUGGESTED' }>;

export interface ResolvedCachedFaceSuggestion {
  worker: CachedSafetyFaceSuggestion['worker'];
  purposes: readonly CachedSafetyFaceSuggestion['purpose'][];
  scoreBand: CachedSafetyFaceSuggestion['scoreBand'];
}

const en = {
  'trackedFaceSuggestion.confirmed': 'Manually verified',
  'trackedFaceSuggestion.label': 'Suggested identity',
  'trackedFaceSuggestion.unverifiedShort': 'Unverified',
  'trackedFaceSuggestion.unverifiedDisclaimer':
    'Face match suggestion only; human review is required. Never a confirmed identity or access decision.',
  'trackedFaceSuggestion.moreWorkers': '+{{count}} more',
} as const;

const vi: Record<keyof typeof en, string> = {
  'trackedFaceSuggestion.confirmed': 'Đã xác minh thủ công',
  'trackedFaceSuggestion.label': 'Gợi ý danh tính',
  'trackedFaceSuggestion.unverifiedShort': 'Chưa xác minh',
  'trackedFaceSuggestion.unverifiedDisclaimer':
    'Chỉ là gợi ý từ nhận diện khuôn mặt, chưa xác minh; cần nhân sự kiểm tra lại và không phải kết luận danh tính hay quyền ra vào.',
  'trackedFaceSuggestion.moreWorkers': '+{{count}} khác',
};

if (!hasRegisteredFeatureKey('trackedFaceSuggestion.label')) {
  registerFeatureCatalog({ en, vi });
}

/**
 * Validate and collapse 0..2 cached SUGGESTED entries for a single case.
 * Fails closed to null on any cross-site, inactive, conflicting-worker, duplicate-purpose,
 * or non-SUGGESTED entry so malformed data never renders as a worker suggestion.
 */
export function selectCachedCaseFaceSuggestion(
  suggestions: readonly CachedSafetyFaceSuggestion[] | undefined,
  siteId: string,
): ResolvedCachedFaceSuggestion | null {
  const normalizedSiteId = siteId.trim().toLowerCase();
  if (!normalizedSiteId || !Array.isArray(suggestions) || suggestions.length === 0) {
    return null;
  }
  if (suggestions.length > 2) {
    return null;
  }

  const purposes: CachedSafetyFaceSuggestion['purpose'][] = [];
  const seenPurposes = new Set<string>();
  let worker: CachedSafetyFaceSuggestion['worker'] | null = null;
  let scoreBand: CachedSafetyFaceSuggestion['scoreBand'] = 'MEDIUM';

  for (const raw of suggestions) {
    const parsed = parseTrackedFaceSuggestion(raw, normalizedSiteId);
    if (
      !parsed ||
      parsed.state !== 'SUGGESTED' ||
      parsed.worker.siteId.toLowerCase() !== normalizedSiteId ||
      !parsed.worker.isActive ||
      parsed.identityEstablished !== false ||
      parsed.authorityEstablished !== false ||
      seenPurposes.has(parsed.purpose)
    ) {
      return null;
    }
    if (worker === null) {
      worker = parsed.worker;
    } else if (worker.id !== parsed.worker.id) {
      return null;
    }
    seenPurposes.add(parsed.purpose);
    purposes.push(parsed.purpose);
    if (parsed.scoreBand === 'HIGH') {
      scoreBand = 'HIGH';
    }
  }

  if (!worker) {
    return null;
  }
  return { worker, purposes, scoreBand };
}

/**
 * Collect distinct validated cached worker suggestions across all cases in a frame row
 * for immediate display in collapsed notification and frame rows without starting Face inference.
 */
export function collectCachedFrameFaceSuggestions(
  cases: ReadonlyArray<{ faceSuggestions?: readonly CachedSafetyFaceSuggestion[] }>,
  siteId: string,
): ResolvedCachedFaceSuggestion[] {
  const uniqueByWorkerId = new Map<string, ResolvedCachedFaceSuggestion>();
  for (const entry of cases) {
    const resolved = selectCachedCaseFaceSuggestion(entry.faceSuggestions, siteId);
    if (!resolved) {
      continue;
    }
    if (!uniqueByWorkerId.has(resolved.worker.id)) {
      uniqueByWorkerId.set(resolved.worker.id, resolved);
    }
  }
  return [...uniqueByWorkerId.values()];
}

export function hasLinkedPpeSuggestion(
  entry: Pick<
    SafetyFrameInboxPage['items'][number]['cases'][number],
    'confirmedIdentity' | 'faceSuggestions' | 'source' | 'ppeFaceSource'
  >,
): boolean {
  const link = entry.ppeFaceSource;
  return (
    entry.confirmedIdentity === undefined &&
    link !== undefined &&
    entry.source !== undefined &&
    entry.source !== null &&
    link.eventId === entry.source.eventId &&
    link.personObservationIndex === entry.source.personObservationIndex &&
    link.sha256 === entry.source.sha256 &&
    !!entry.faceSuggestions?.some((s) => s.purpose === 'SAFETY_MF05' && s.scoreBand === 'HIGH')
  );
}

export const MAX_COLLAPSED_WORKERS = 2;

export function collectConfirmedFrameWorkers(
  cases: ReadonlyArray<
    Pick<SafetyFrameInboxPage['items'][number]['cases'][number], 'faceSuggestions' | 'confirmedIdentity' | 'source'>
  >,
  siteId: string,
) {
  const confirmed = new Map<
    string,
    NonNullable<SafetyFrameInboxPage['items'][number]['cases'][number]['confirmedIdentity']>
  >();
  for (const entry of cases) {
    if (entry.faceSuggestions?.length) continue;
    const identity = parseSafetyFrameConfirmedIdentity(
      entry.confirmedIdentity,
      siteId,
      entry.source,
    );
    if (identity) confirmed.set(identity.worker.id, identity);
  }
  return confirmed;
}
