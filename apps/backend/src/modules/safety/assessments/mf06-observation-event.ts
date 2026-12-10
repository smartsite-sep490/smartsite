import { isStoredTrackedPayloadValid } from '../../../integrations/ai/tracked-part-authentication.js';
import {
  computeCanonicalPayloadHash,
  validateEightFamilyObservationEvent,
  validateObservationEvent,
  validatePartitionedObservationEvent,
  validateTrackedObservationEvent,
} from '@smartsite/contracts';
import type { AiObservationEventEntity } from '../../../database/entities/ai-observation-event.entity.js';
import { parseNormalizedCapturedAt } from '../../../common/parse-normalized-captured-at.js';
import { snapshotMf06Json } from './mf06-json-snapshot.js';

export function isMf06TrackedWireVersion(
  value: unknown,
): value is '1.5.0' | '1.6.0' | '1.7.0' | '1.8.0' {
  return value === '1.5.0' || value === '1.6.0' || value === '1.7.0' || value === '1.8.0';
}

export function isMf06FrameBoundWireVersion(
  value: unknown,
): value is '1.2.0' | '1.3.0' | '1.4.0' | '1.5.0' | '1.6.0' | '1.7.0' | '1.8.0' {
  return (
    value === '1.2.0' || value === '1.3.0' || value === '1.4.0' || isMf06TrackedWireVersion(value)
  );
}

/** Internal callers pass descriptor-safe JSON snapshots, never resolver or browser objects. */
export function validateMf06ObservationEvent(raw: unknown) {
  if (
    raw &&
    typeof raw === 'object' &&
    'schemaVersion' in raw &&
    (raw.schemaVersion === '1.6.0' ||
      raw.schemaVersion === '1.7.0' ||
      raw.schemaVersion === '1.8.0')
  )
    return { isValid: isStoredTrackedPayloadValid(raw) };
  if (raw && typeof raw === 'object' && 'schemaVersion' in raw && raw.schemaVersion === '1.5.0') {
    return validateTrackedObservationEvent(raw);
  }
  if (raw && typeof raw === 'object' && 'schemaVersion' in raw && raw.schemaVersion === '1.4.0') {
    return validatePartitionedObservationEvent(raw);
  }
  return raw && typeof raw === 'object' && 'schemaVersion' in raw && raw.schemaVersion === '1.3.0'
    ? validateEightFamilyObservationEvent(raw)
    : validateObservationEvent(raw);
}

/** MF06's explicit admission does not change the separately owned MF08 evidence reader. */
export function readConsistentMf06RawEvent(
  event: AiObservationEventEntity,
): Record<string, unknown> | null {
  try {
    const field = Object.getOwnPropertyDescriptor(event, 'rawPayload');
    if (!field || !field.enumerable || !('value' in field)) return null;
    const raw = snapshotMf06Json(field.value) as Record<string, unknown>;
    if (
      !validateMf06ObservationEvent(raw).isValid ||
      computeCanonicalPayloadHash(raw) !== event.payloadHash
    )
      return null;
    const captured = parseNormalizedCapturedAt(raw.capturedAt as string);
    if (
      !captured ||
      captured.getTime() !== event.capturedAt.getTime() ||
      (raw.eventId as string).toLowerCase() !== event.eventId.toLowerCase() ||
      raw.cameraExternalId !== event.cameraExternalId ||
      (raw.streamSessionId as string).toLowerCase() !== event.streamSessionId.toLowerCase()
    )
      return null;
    return raw;
  } catch {
    return null;
  }
}
