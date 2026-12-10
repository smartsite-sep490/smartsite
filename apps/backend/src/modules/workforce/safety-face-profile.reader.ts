import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import {
  getSafetyFaceTables,
  isSafetyFacePurpose,
  isValidSafetyConsentVersion,
  type SafetyFacePurpose,
} from './safety-face-query-scope.js';

export interface SafetyFaceProfileReference {
  profileReferenceHash: string;
  profileRevision: string;
  modelVersion: string;
}
export type SafetyFaceProfileLookup =
  | { state: 'UNAVAILABLE' }
  | {
      state: 'ELIGIBLE_METADATA';
      workerId: string;
      siteId: string;
      profileId: string;
      profileRevision: string;
      consentId: string;
    };

/** Workforce-owned metadata projection; neither a template reader nor a Face verifier. */
export class SafetyFaceProfileMetadataReader {
  async findCurrentForSafety(
    manager: EntityManager,
    siteId: string,
    reference: SafetyFaceProfileReference,
    lockForFinalization = false,
    purpose: SafetyFacePurpose = 'SAFETY_MF06',
    requiredConsentVersion?: string,
  ): Promise<SafetyFaceProfileLookup> {
    const unavailable: SafetyFaceProfileLookup = { state: 'UNAVAILABLE' };
    if (
      !z.uuid().safeParse(siteId).success ||
      !referenceSchema.safeParse(reference).success ||
      !isSafetyFacePurpose(purpose) ||
      (requiredConsentVersion !== undefined &&
        !isValidSafetyConsentVersion(requiredConsentVersion)) ||
      (lockForFinalization && !manager.queryRunner?.isTransactionActive)
    )
      return unavailable;
    const tables = getSafetyFaceTables(manager?.connection?.driver);
    if (!tables) return unavailable;
    if (lockForFinalization) {
      const [settings]: { transaction_isolation: string }[] = await manager.query(
        'SHOW transaction_isolation',
      );
      if (settings?.transaction_isolation !== 'serializable') return unavailable;
    }
    const { profileTable, workerTable, consentTable, revocationTable } = tables;
    try {
      const rows: {
        workerId: string;
        siteId: string;
        profileId: string;
        profileRevision: string;
        consentId: string;
      }[] = await manager.query(
        `
        SELECT w.id AS "workerId", w.site_id AS "siteId", p.id AS "profileId",
          p.safety_revision AS "profileRevision", c.id AS "consentId"
        FROM ${profileTable} p JOIN ${workerTable} w ON w.id=p.worker_id
        JOIN ${consentTable} c ON c.profile_id=p.id AND c.profile_revision=p.safety_revision
          AND c.id=(SELECT latest.id FROM ${consentTable} latest
            WHERE latest.profile_id=p.id AND latest.profile_revision=p.safety_revision
              AND latest.purpose=$5
            ORDER BY latest.consented_at DESC,latest.recorded_at DESC,latest.id DESC LIMIT 1)
        WHERE w.site_id=$1 AND w.is_active=true AND p.profile_reference_hash=$2
          AND p.safety_revision=$3 AND p.model_version=$4
          AND p.status='ACTIVE' AND p.revoked_at IS NULL AND p.deleted_at IS NULL
          AND p.consent_method='SUPERVISED_WORKER_CONFIRMATION' AND p.consented_at <= statement_timestamp()
          AND c.purpose=$5 AND c.consent_method='SUPERVISED_WORKER_CONFIRMATION'
          AND c.consented_at <= statement_timestamp() AND c.recorded_at <= statement_timestamp()
          ${requiredConsentVersion !== undefined ? 'AND c.consent_version=$6' : ''}
          AND NOT EXISTS (SELECT 1 FROM ${revocationTable} r WHERE r.consent_id=c.id)
        LIMIT 1
        ${lockForFinalization ? 'FOR UPDATE OF p,w,c' : ''}
      `,
        requiredConsentVersion !== undefined
          ? [
              siteId,
              reference.profileReferenceHash,
              reference.profileRevision,
              reference.modelVersion,
              purpose,
              requiredConsentVersion,
            ]
          : [
              siteId,
              reference.profileReferenceHash,
              reference.profileRevision,
              reference.modelVersion,
              purpose,
            ],
      );
      if (!rows[0]) return unavailable;
      return { state: 'ELIGIBLE_METADATA', ...rows[0] };
    } catch (error) {
      // Mixed-version databases without purpose metadata fail closed.
      // Unavailable metadata is distinct from transient database failures, which remain errors.
      const code = (error as { code?: string }).code;
      if (code === '42P01' || code === '42703') return unavailable;
      throw error;
    }
  }
}

const referenceSchema = z.strictObject({
  profileReferenceHash: z.string().regex(/^[0-9a-f]{64}$/),
  profileRevision: z.uuid(),
  modelVersion: z
    .string()
    .min(1)
    .max(128)
    .refine((value) => value.trim() === value),
});
