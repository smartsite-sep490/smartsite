import type { DataSource } from 'typeorm';

import type { SafetyFacePurpose } from '@smartsite/contracts';
export type { SafetyFacePurpose } from '@smartsite/contracts';

export const ENROLLMENT_CONSENT_VERSION_V2 = 'v2.0-2026' as const;
export const SAFETY_FACE_CONSENT_VERSION_V1 = 'safety-face-ppe-zone-v1' as const;
export const SAFETY_FACE_CONSENT_VERSION_V2 = 'safety-face-ppe-zone-v2' as const;
export const SAFETY_FACE_LIVE_CONSENT_VERSION = 'mf05-live-v1' as const;
export const MF06_ZONE_AUTHORIZATION_CONSENT_VERSION = SAFETY_FACE_CONSENT_VERSION_V2;

export function expectedSafetyFaceConsentVersion(enrollmentConsentVersion: string): string {
  return enrollmentConsentVersion === ENROLLMENT_CONSENT_VERSION_V2
    ? SAFETY_FACE_CONSENT_VERSION_V2
    : SAFETY_FACE_CONSENT_VERSION_V1;
}

export function isValidSafetyConsentVersion(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length >= 1 && value.length <= 64 && value.trim() === value
  );
}

export function isSafetyFacePurpose(value: unknown): value is SafetyFacePurpose {
  return value === 'SAFETY_MF05' || value === 'SAFETY_MF06';
}

/** Use the configured schema for both selection and final lookup, never pooled search_path. */
export function getSafetyFaceTables(driver: DataSource['driver'] | undefined) {
  const schema = driver?.schema;
  if (
    driver?.options?.type !== 'postgres' ||
    typeof schema !== 'string' ||
    !schema ||
    Buffer.byteLength(schema, 'utf8') > 63 ||
    schema.includes('\0') ||
    /^(pg_|information_schema$)/i.test(schema)
  )
    return null;
  const prefix = `"${schema.replaceAll('"', '""')}"`;
  return {
    profileTable: `${prefix}."face_profile"`,
    workerTable: `${prefix}."worker"`,
    consentTable: `${prefix}."safety_face_consent"`,
    revocationTable: `${prefix}."safety_face_consent_revocation"`,
  };
}
