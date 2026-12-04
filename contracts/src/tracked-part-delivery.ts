/**
 * Canonical technical response contract for POST /api/v1/integrations/ai/tracked-parts/deliver.
 * Returns the immutable raw-part receipt alongside the explicit current tracked-frame outcome;
 * never establishes verified worker identity, zone permission, or final violation authority.
 */

export const TRACKED_FRAME_PENDING_REASONS = [
  'PENDING_PARTS',
  'EARLIER_PENDING',
  'SOURCE_TRANSITION_REQUIRED',
  'SOURCE_GAP',
  'MISSING_PREDECESSOR',
] as const;

export type TrackedFramePendingReason = (typeof TRACKED_FRAME_PENDING_REASONS)[number];

export const TRACKED_FRAME_REVIEW_ONLY_REASONS = [
  'INCOMPLETE_COVERAGE',
  'SOURCE_REVIEW_ONLY',
  'PARTS_EXPIRED',
  'PREDECESSOR_EXPIRED',
  'CAPTURE_TIME_UNAVAILABLE',
  'LATE_SOURCE_SEQUENCE',
  'SEGMENT_SCOPE_CONFLICT',
  'SEGMENT_RETIRED',
  'SEGMENT_ALREADY_EXISTS',
  'INVALID_PREDECESSOR',
  'PREDECESSOR_REJECTED',
  'PREDECESSOR_FORK',
  'HEAD_UNAVAILABLE',
  'CAPTURE_REWIND',
  'CAPTURE_GAP_EXCEEDED',
  'TRUSTED_SOURCE_TRANSITION',
  'TERMINAL_REVIEW',
] as const;

export type TrackedFrameReviewOnlyReason = (typeof TRACKED_FRAME_REVIEW_ONLY_REASONS)[number];

export interface TrackedPartDeliveryReceipt {
  readonly kind: 'RAW_STORED';
  readonly eventId: string;
  readonly payloadHash: string;
  readonly bindingHash: string;
}

export interface TrackedFrameSealedSubject {
  readonly segmentId: string;
  readonly eventId: string;
  readonly personObservationIndex: number;
}

export interface TrackedFrameSealedResult {
  readonly kind: 'ADMITTED_TRACKED_FRAME';
  readonly scopeSha256: string;
  readonly sequenceNumber: string;
  readonly subjects: readonly TrackedFrameSealedSubject[];
  readonly retiredSegmentIds: readonly string[];
}

export type TrackedPartDeliveryFrameOutcome =
  | {
      readonly status: 'SEALED';
      readonly result: TrackedFrameSealedResult;
    }
  | {
      readonly status: 'PENDING';
      readonly reason: TrackedFramePendingReason;
    }
  | {
      readonly status: 'REVIEW_ONLY';
      readonly reason: TrackedFrameReviewOnlyReason;
    };

export interface TrackedPartDeliveryResponse {
  readonly schemaVersion: '1.0.0';
  readonly kind: 'TRACKED_PART_DELIVERED';
  readonly receipt: TrackedPartDeliveryReceipt;
  readonly frame: TrackedPartDeliveryFrameOutcome;
}

const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const uint64Decimal = /^(0|[1-9][0-9]{0,19})$/;
const MAX_UINT64 = 18446744073709551615n;

const pendingReasonSet = new Set<string>(TRACKED_FRAME_PENDING_REASONS);
const reviewOnlyReasonSet = new Set<string>(TRACKED_FRAME_REVIEW_ONLY_REASONS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function parseReceipt(value: unknown): TrackedPartDeliveryReceipt | null {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, ['kind', 'eventId', 'payloadHash', 'bindingHash']) ||
    value.kind !== 'RAW_STORED' ||
    typeof value.eventId !== 'string' ||
    !uuid.test(value.eventId) ||
    typeof value.payloadHash !== 'string' ||
    !sha256.test(value.payloadHash) ||
    typeof value.bindingHash !== 'string' ||
    !sha256.test(value.bindingHash)
  )
    return null;
  return {
    kind: 'RAW_STORED',
    eventId: value.eventId,
    payloadHash: value.payloadHash,
    bindingHash: value.bindingHash,
  };
}

function parseSealedResult(value: unknown): TrackedFrameSealedResult | null {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, [
      'kind',
      'scopeSha256',
      'sequenceNumber',
      'subjects',
      'retiredSegmentIds',
    ]) ||
    value.kind !== 'ADMITTED_TRACKED_FRAME' ||
    typeof value.scopeSha256 !== 'string' ||
    !sha256.test(value.scopeSha256) ||
    typeof value.sequenceNumber !== 'string' ||
    !uint64Decimal.test(value.sequenceNumber) ||
    BigInt(value.sequenceNumber) > MAX_UINT64 ||
    !Array.isArray(value.subjects) ||
    !Array.isArray(value.retiredSegmentIds)
  )
    return null;

  const subjects: TrackedFrameSealedSubject[] = [];
  for (const item of value.subjects) {
    if (
      !isPlainObject(item) ||
      !hasExactKeys(item, ['segmentId', 'eventId', 'personObservationIndex']) ||
      typeof item.segmentId !== 'string' ||
      !uuid.test(item.segmentId) ||
      typeof item.eventId !== 'string' ||
      !uuid.test(item.eventId) ||
      typeof item.personObservationIndex !== 'number' ||
      !Number.isSafeInteger(item.personObservationIndex) ||
      item.personObservationIndex < 0
    )
      return null;
    subjects.push({
      segmentId: item.segmentId,
      eventId: item.eventId,
      personObservationIndex: item.personObservationIndex,
    });
  }

  const retiredSegmentIds: string[] = [];
  for (const segmentId of value.retiredSegmentIds) {
    if (typeof segmentId !== 'string' || !uuid.test(segmentId)) return null;
    retiredSegmentIds.push(segmentId);
  }

  return {
    kind: 'ADMITTED_TRACKED_FRAME',
    scopeSha256: value.scopeSha256,
    sequenceNumber: value.sequenceNumber,
    subjects,
    retiredSegmentIds,
  };
}

function parseFrameOutcome(value: unknown): TrackedPartDeliveryFrameOutcome | null {
  if (!isPlainObject(value) || typeof value.status !== 'string') return null;
  if (value.status === 'SEALED') {
    if (!hasExactKeys(value, ['status', 'result'])) return null;
    const result = parseSealedResult(value.result);
    return result ? { status: 'SEALED', result } : null;
  }
  if (value.status === 'PENDING') {
    if (
      !hasExactKeys(value, ['status', 'reason']) ||
      typeof value.reason !== 'string' ||
      !pendingReasonSet.has(value.reason)
    )
      return null;
    return { status: 'PENDING', reason: value.reason as TrackedFramePendingReason };
  }
  if (value.status === 'REVIEW_ONLY') {
    if (
      !hasExactKeys(value, ['status', 'reason']) ||
      typeof value.reason !== 'string' ||
      !reviewOnlyReasonSet.has(value.reason)
    )
      return null;
    return { status: 'REVIEW_ONLY', reason: value.reason as TrackedFrameReviewOnlyReason };
  }
  return null;
}

export function parseTrackedPartDeliveryResponse(
  value: unknown,
): TrackedPartDeliveryResponse | null {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, ['schemaVersion', 'kind', 'receipt', 'frame']) ||
    value.schemaVersion !== '1.0.0' ||
    value.kind !== 'TRACKED_PART_DELIVERED'
  )
    return null;
  const receipt = parseReceipt(value.receipt);
  const frame = parseFrameOutcome(value.frame);
  if (!receipt || !frame) return null;
  return {
    schemaVersion: '1.0.0',
    kind: 'TRACKED_PART_DELIVERED',
    receipt,
    frame,
  };
}
