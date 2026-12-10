import { selectObservationSubject } from './observation-identity-subject.js';
import type {
  ObservationPersonBoundingBox,
  ObservationSubjectUnavailableReason,
} from './observation-identity.types.js';

export type FaceSubjectOwnershipUnavailableReason =
  | ObservationSubjectUnavailableReason
  | 'FRAME_PARTITION_INVALID'
  | 'MULTI_PART_FRAME_UNVERIFIED'
  | 'SIBLING_PERSON_INVALID'
  | 'OVERLAPPING_PERSON_BOX';

export type FaceSubjectOwnershipSelection =
  | {
      eligible: true;
      personObservationIndex: number;
      trackId: number;
      personBoundingBox: ObservationPersonBoundingBox;
    }
  | {
      eligible: false;
      personObservationIndex: number;
      trackId?: number;
      unavailableReason: FaceSubjectOwnershipUnavailableReason;
    };

export interface CompleteFramePersonContributor {
  readonly eventId: string;
  readonly personObservationIndex: number;
}

export interface CompleteFramePersonEntry {
  readonly segmentId: string;
  readonly trackId: number;
  readonly boundingBox: Readonly<ObservationPersonBoundingBox>;
  readonly contributors: readonly CompleteFramePersonContributor[];
}

export type CompleteFramePersonRoster =
  | Readonly<{
      eligibleForInspection: true;
      siblingContextDigest: string;
      subjects: readonly CompleteFramePersonEntry[];
    }>
  | Readonly<{
      eligibleForInspection: false;
      siblingContextDigest: string;
      unavailableReason: 'SIBLING_PERSON_INVALID';
    }>;

const UNPARTITIONED_SCHEMA_VERSIONS = new Set(['1.0.0', '1.1.0', '1.2.0', '1.3.0']);
const LOWER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const UINT64_TEXT_RE = /^(0|[1-9][0-9]{0,19})$/;
const PARTITION_KEYS = ['frameId', 'sequenceNumber', 'partIndex', 'partCount'] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => descriptor.enumerable === true && 'value' in descriptor,
  );
}

function validatedNormalizedPersonBox(value: unknown): ObservationPersonBoundingBox | null {
  if (!isPlainRecord(value) || value.coordinateSpace !== 'NORMALIZED_0_1') return null;
  const { x1, y1, x2, y2 } = value;
  if (
    typeof x1 !== 'number' ||
    typeof y1 !== 'number' ||
    typeof x2 !== 'number' ||
    typeof y2 !== 'number' ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null;
  }
  if (x1 < 0 || y1 < 0 || x2 > 1 || y2 > 1 || x1 >= x2 || y1 >= y2) return null;
  return { x1, y1, x2, y2, coordinateSpace: 'NORMALIZED_0_1' };
}

function validateSinglePartFrame(
  rawPayload: unknown,
): 'FRAME_PARTITION_INVALID' | 'MULTI_PART_FRAME_UNVERIFIED' | null {
  if (!isPlainRecord(rawPayload)) return 'FRAME_PARTITION_INVALID';
  const partition = rawPayload.framePartition;
  if (partition === undefined) {
    if (!Object.hasOwn(rawPayload, 'schemaVersion')) return null;
    return typeof rawPayload.schemaVersion === 'string' &&
      UNPARTITIONED_SCHEMA_VERSIONS.has(rawPayload.schemaVersion)
      ? null
      : 'FRAME_PARTITION_INVALID';
  }
  if (!isPlainRecord(partition)) return 'FRAME_PARTITION_INVALID';
  const keys = Object.keys(partition);
  if (
    keys.length !== PARTITION_KEYS.length ||
    !PARTITION_KEYS.every((key) => Object.hasOwn(partition, key))
  ) {
    return 'FRAME_PARTITION_INVALID';
  }
  const { frameId, sequenceNumber, partIndex, partCount } = partition;
  if (
    typeof frameId !== 'string' ||
    !LOWER_UUID_RE.test(frameId) ||
    typeof sequenceNumber !== 'string' ||
    !UINT64_TEXT_RE.test(sequenceNumber) ||
    BigInt(sequenceNumber) > UINT64_MAX ||
    typeof partIndex !== 'number' ||
    !Number.isSafeInteger(partIndex) ||
    partIndex < 0 ||
    partIndex > 1023 ||
    typeof partCount !== 'number' ||
    !Number.isSafeInteger(partCount) ||
    partCount < 1 ||
    partCount > 1024 ||
    partIndex >= partCount
  ) {
    return 'FRAME_PARTITION_INVALID';
  }
  return partCount === 1 ? null : 'MULTI_PART_FRAME_UNVERIFIED';
}

/**
 * Positive-area overlap only; touching box edges (min === max) does not overlap.
 * Conservative geometric ambiguity check, not proof of face ownership.
 */
export function boxesOverlapPositiveArea(
  first: ObservationPersonBoundingBox,
  second: ObservationPersonBoundingBox,
): boolean {
  return (
    Math.min(first.x2, second.x2) > Math.max(first.x1, second.x1) &&
    Math.min(first.y2, second.y2) > Math.max(first.y1, second.y1)
  );
}

/**
 * Private complete-frame roster assembled strictly after part-seal and inspectTrackedFrameParts(COMPLETE).
 * Deduplicates repeated subjects across parts while verifying every PERSON box in every part.
 */
export function buildCompleteFramePersonRoster(
  parts: readonly { readonly eventId: string; readonly rawPayload: unknown }[],
  assembledSubjects: readonly {
    readonly segmentId: string;
    readonly contributors: readonly {
      readonly eventId: string;
      readonly personObservationIndex: number;
    }[];
  }[],
  siblingContextDigest: string,
): CompleteFramePersonRoster {
  const invalid = (): CompleteFramePersonRoster =>
    Object.freeze({
      eligibleForInspection: false,
      siblingContextDigest,
      unavailableReason: 'SIBLING_PERSON_INVALID' as const,
    });

  if (!Array.isArray(parts) || !parts.length || !Array.isArray(assembledSubjects)) return invalid();

  const observationsByEventId = new Map<string, readonly unknown[]>();
  for (const part of parts) {
    if (typeof part?.eventId !== 'string') return invalid();
    const eventId = part.eventId.toLowerCase();
    if (observationsByEventId.has(eventId) || !isPlainRecord(part.rawPayload)) return invalid();
    const observations = part.rawPayload.observations;
    if (!Array.isArray(observations)) return invalid();
    observationsByEventId.set(eventId, observations);
  }

  const seenSegments = new Set<string>();
  const seenTrackIds = new Set<number>();
  const claimedKeys = new Set<string>();
  const entries: CompleteFramePersonEntry[] = [];

  for (const subject of assembledSubjects) {
    if (typeof subject?.segmentId !== 'string' || !subject.segmentId) return invalid();
    const segmentId = subject.segmentId.toLowerCase();
    if (seenSegments.has(segmentId)) return invalid();
    seenSegments.add(segmentId);

    if (!Array.isArray(subject.contributors) || subject.contributors.length === 0) return invalid();
    const sortedContributors = [...subject.contributors]
      .map((contributor) => ({
        eventId: typeof contributor?.eventId === 'string' ? contributor.eventId.toLowerCase() : '',
        personObservationIndex: contributor?.personObservationIndex,
      }))
      .sort(
        (left, right) =>
          left.eventId.localeCompare(right.eventId) ||
          left.personObservationIndex - right.personObservationIndex,
      );

    let canonicalTrackId: number | undefined;
    let canonicalBox: ObservationPersonBoundingBox | undefined;
    const contributors: CompleteFramePersonContributor[] = [];

    for (const contributor of sortedContributors) {
      const { eventId, personObservationIndex } = contributor;
      if (
        !eventId ||
        typeof personObservationIndex !== 'number' ||
        !Number.isSafeInteger(personObservationIndex) ||
        personObservationIndex < 0
      ) {
        return invalid();
      }
      const key = `${eventId}:${personObservationIndex}`;
      if (claimedKeys.has(key)) return invalid();
      claimedKeys.add(key);

      const observations = observationsByEventId.get(eventId);
      if (
        !observations ||
        personObservationIndex >= observations.length ||
        !Object.hasOwn(observations, personObservationIndex)
      ) {
        return invalid();
      }
      const entry = observations[personObservationIndex];
      if (!isPlainRecord(entry) || entry.type !== 'PERSON') return invalid();

      const trackId = entry.trackId;
      if (typeof trackId !== 'number' || !Number.isSafeInteger(trackId) || trackId < 0) {
        return invalid();
      }
      const box = validatedNormalizedPersonBox(entry.boundingBox);
      if (!box) return invalid();

      if (canonicalTrackId === undefined || canonicalBox === undefined) {
        canonicalTrackId = trackId;
        canonicalBox = box;
      } else if (
        trackId !== canonicalTrackId ||
        box.x1 !== canonicalBox.x1 ||
        box.y1 !== canonicalBox.y1 ||
        box.x2 !== canonicalBox.x2 ||
        box.y2 !== canonicalBox.y2
      ) {
        return invalid();
      }
      contributors.push(Object.freeze({ eventId, personObservationIndex }));
    }

    if (
      canonicalTrackId === undefined ||
      canonicalBox === undefined ||
      seenTrackIds.has(canonicalTrackId)
    ) {
      return invalid();
    }
    seenTrackIds.add(canonicalTrackId);

    entries.push(
      Object.freeze({
        segmentId,
        trackId: canonicalTrackId,
        boundingBox: Object.freeze({ ...canonicalBox }),
        contributors: Object.freeze(contributors),
      }),
    );
  }

  for (const [eventId, observations] of observationsByEventId.entries()) {
    for (let index = 0; index < observations.length; index++) {
      if (!Object.hasOwn(observations, index)) return invalid();
      const entry = observations[index];
      if (!isPlainRecord(entry)) return invalid();
      if (entry.type === 'PERSON' && !claimedKeys.has(`${eventId}:${index}`)) {
        return invalid();
      }
    }
  }

  entries.sort((left, right) => left.segmentId.localeCompare(right.segmentId));
  return Object.freeze({
    eligibleForInspection: true,
    siblingContextDigest,
    subjects: Object.freeze(entries),
  });
}

/**
 * Checks Face eligibility for an original (eventId, personObservationIndex) inside a
 * verified complete multi-part tracked frame roster without renumbering observations.
 */
export function selectFaceEligibleFromCompleteFrameRoster(
  roster: CompleteFramePersonRoster | null | undefined,
  rawEventId: string,
  personObservationIndex: number,
): FaceSubjectOwnershipSelection {
  const fail = (
    unavailableReason: FaceSubjectOwnershipUnavailableReason,
    trackId?: number,
  ): FaceSubjectOwnershipSelection => ({
    eligible: false,
    personObservationIndex,
    ...(trackId !== undefined ? { trackId } : {}),
    unavailableReason,
  });

  if (
    typeof rawEventId !== 'string' ||
    !rawEventId ||
    !Number.isSafeInteger(personObservationIndex) ||
    personObservationIndex < 0
  ) {
    return fail('INVALID_SUBJECT_INDEX');
  }
  if (!roster || roster.eligibleForInspection !== true) {
    return fail('SIBLING_PERSON_INVALID');
  }

  const eventId = rawEventId.toLowerCase();
  const matching = roster.subjects.filter((entry) =>
    entry.contributors.some(
      (contributor) =>
        contributor.eventId === eventId &&
        contributor.personObservationIndex === personObservationIndex,
    ),
  );
  if (matching.length !== 1) return fail('SUBJECT_NOT_FOUND');

  const target = matching[0]!;
  for (const sibling of roster.subjects) {
    if (sibling === target) continue;
    if (boxesOverlapPositiveArea(target.boundingBox, sibling.boundingBox)) {
      return fail('OVERLAPPING_PERSON_BOX', target.trackId);
    }
  }

  return {
    eligible: true,
    personObservationIndex,
    trackId: target.trackId,
    personBoundingBox: target.boundingBox,
  };
}

/**
 * Face-only subject ownership guard at the original single-event raw observation boundary.
 * Fails closed whenever a partitioned frame is unverified (partCount > 1 / malformed partition)
 * or any sibling PERSON in the same frame has invalid/duplicate geometry or overlaps the target.
 */
export function selectFaceEligibleObservationSubject(
  rawPayload: unknown,
  personObservationIndex: number,
): FaceSubjectOwnershipSelection {
  const selected = selectObservationSubject(rawPayload, personObservationIndex);
  if (!selected.eligible) {
    return {
      eligible: false,
      personObservationIndex,
      ...(selected.trackId !== undefined ? { trackId: selected.trackId } : {}),
      unavailableReason: selected.unavailableReason,
    };
  }
  const observations = (rawPayload as { observations?: unknown } | null)?.observations;
  if (!Array.isArray(observations)) {
    return {
      eligible: false,
      personObservationIndex,
      trackId: selected.trackId,
      unavailableReason: 'OBSERVATIONS_UNAVAILABLE',
    };
  }
  const fail = (
    unavailableReason: FaceSubjectOwnershipUnavailableReason,
  ): FaceSubjectOwnershipSelection => ({
    eligible: false,
    personObservationIndex,
    trackId: selected.trackId,
    unavailableReason,
  });

  const partitionFailure = validateSinglePartFrame(rawPayload);
  if (partitionFailure) return fail(partitionFailure);

  const seenTrackIds = new Set<number>([selected.trackId]);
  for (let index = 0; index < observations.length; index++) {
    if (index === personObservationIndex) continue;
    if (!Object.hasOwn(observations, index)) return fail('SIBLING_PERSON_INVALID');
    const sibling: unknown = observations[index];
    if (!isPlainRecord(sibling)) return fail('SIBLING_PERSON_INVALID');
    if (sibling.type !== 'PERSON') continue;

    const trackId = sibling.trackId;
    if (typeof trackId !== 'number' || !Number.isSafeInteger(trackId) || trackId < 0) {
      return fail('SIBLING_PERSON_INVALID');
    }
    if (seenTrackIds.has(trackId)) return fail('SIBLING_PERSON_INVALID');
    seenTrackIds.add(trackId);

    const siblingBox = validatedNormalizedPersonBox(sibling.boundingBox);
    if (!siblingBox) return fail('SIBLING_PERSON_INVALID');
    if (boxesOverlapPositiveArea(selected.personBoundingBox, siblingBox)) {
      return fail('OVERLAPPING_PERSON_BOX');
    }
  }

  return {
    eligible: true,
    personObservationIndex: selected.personObservationIndex,
    trackId: selected.trackId,
    personBoundingBox: selected.personBoundingBox,
  };
}
