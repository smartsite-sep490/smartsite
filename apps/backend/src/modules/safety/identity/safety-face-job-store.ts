import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { SafetyFacePurpose } from '@smartsite/contracts';
import type { TrackedFaceSuggestion } from '@smartsite/contracts/tracked-episode-frames';
import { getSafetyFaceTables } from '../../workforce/safety-face-query-scope.js';

export interface SafetyFaceJob {
  episodeId: string;
  siteId: string;
  purpose: SafetyFacePurpose;
  leaseId: string;
  attempts: number;
}
function tables(manager: EntityManager) {
  const face = getSafetyFaceTables(manager.connection.driver);
  if (!face) throw new Error('Safety Face storage unavailable');
  const prefix = `"${manager.connection.driver.schema!.replaceAll('"', '""')}"`;
  return {
    ...face,
    job: `${prefix}.safety_episode_face_job`,
    episode: `${prefix}.safety_episode`,
    alert: `${prefix}.safety_alert`,
    mapping: `${prefix}.alert_detection_mapping`,
    identity: `${prefix}.observation_identity_resolution`,
  };
}
export async function claimSafetyFaceJob(
  manager: EntityManager,
  siteId: string,
  cameraId: string,
): Promise<SafetyFaceJob | null> {
  const t = tables(manager),
    leaseId = randomUUID();
  await manager.query(
    `WITH expired AS (SELECT j.episode_id,j.purpose FROM ${t.job} j JOIN ${t.episode} e
      ON e.id=j.episode_id AND e.site_id=j.site_id WHERE e.camera_id=$1 AND j.site_id=$2
      AND j.status='PROCESSING' AND j.lease_expires_at<=clock_timestamp() AND j.attempts>=3
      ORDER BY j.episode_id,j.purpose FOR UPDATE OF j SKIP LOCKED LIMIT 16)
    UPDATE ${t.job} j SET status='UNAVAILABLE',lease_id=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
    FROM expired x WHERE x.episode_id=j.episode_id AND x.purpose=j.purpose`,
    [cameraId, siteId],
  );
  const [row]: {
    episodeId: string;
    siteId: string;
    purpose: SafetyFacePurpose;
    attempts: number;
  }[] = await manager.query(
    `WITH candidate AS (
    SELECT j.episode_id,j.purpose FROM ${t.job} j JOIN ${t.episode} e ON e.id=j.episode_id AND e.site_id=j.site_id
    WHERE j.site_id=$1 AND e.camera_id=$2 AND j.attempts<3
      AND ((j.status='PENDING' AND j.available_at<=clock_timestamp()) OR
        (j.status='PROCESSING' AND j.lease_expires_at<=clock_timestamp()))
    ORDER BY j.created_at,j.episode_id,j.purpose FOR UPDATE OF j SKIP LOCKED LIMIT 1), claimed AS (
    UPDATE ${t.job} j SET status='PROCESSING',attempts=j.attempts+1,lease_id=$3,
      lease_expires_at=clock_timestamp()+interval '15 seconds',updated_at=clock_timestamp()
    FROM candidate c WHERE j.episode_id=c.episode_id AND j.purpose=c.purpose
    RETURNING j.episode_id AS "episodeId",j.site_id AS "siteId",j.purpose,j.attempts)
    SELECT * FROM claimed`,
    [siteId, cameraId, leaseId],
  );
  return row ? { ...row, leaseId } : null;
}
export async function ownsSafetyFaceJob(
  manager: EntityManager,
  job: SafetyFaceJob,
): Promise<boolean> {
  const t = tables(manager);
  const rows = await manager.query(
    `SELECT 1 FROM ${t.job} WHERE episode_id=$1 AND site_id=$2 AND purpose=$3
    AND status='PROCESSING' AND lease_id=$4 AND lease_expires_at>clock_timestamp() FOR UPDATE`,
    [job.episodeId, job.siteId, job.purpose, job.leaseId],
  );
  return rows.length === 1;
}
export interface SafetyFaceJobMatch {
  workerId: string;
  profileId: string;
  profileRevision: string;
  consentId: string;
  modelVersion: string;
  scoreBand: 'LOW' | 'MEDIUM' | 'HIGH';
  eventId: string;
  personObservationIndex: number;
  frameSha256: string;
  cropSha256: string;
}
export async function finishSafetyFaceJob(
  manager: EntityManager,
  job: SafetyFaceJob,
  result: SafetyFaceJobMatch | 'HUMAN_REVIEWED' | null,
): Promise<boolean> {
  const t = tables(manager);
  const matched = typeof result === 'object' && result !== null ? result : null;
  const status = matched
    ? 'SUGGESTED'
    : result === 'HUMAN_REVIEWED'
      ? 'HUMAN_REVIEWED'
      : job.attempts >= 3
        ? 'UNAVAILABLE'
        : 'PENDING';
  const rows = await manager.query(
    `WITH updated AS (UPDATE ${t.job} SET status=$5,lease_id=NULL,lease_expires_at=NULL,
    available_at=clock_timestamp()+interval '2 seconds',updated_at=clock_timestamp(),
    worker_id=$6,profile_id=$7,profile_revision=$8,consent_id=$9,model_version=$10,score_band=$11,
    source_event_id=$12,person_observation_index=$13,frame_sha256=$14,crop_sha256=$15
    WHERE episode_id=$1 AND site_id=$2 AND purpose=$3 AND status='PROCESSING' AND lease_id=$4 AND lease_expires_at>clock_timestamp()
    RETURNING episode_id) SELECT episode_id FROM updated`,
    [
      job.episodeId,
      job.siteId,
      job.purpose,
      job.leaseId,
      status,
      matched?.workerId ?? null,
      matched?.profileId ?? null,
      matched?.profileRevision ?? null,
      matched?.consentId ?? null,
      matched?.modelVersion ?? null,
      matched?.scoreBand ?? null,
      matched?.eventId ?? null,
      matched?.personObservationIndex ?? null,
      matched?.frameSha256 ?? null,
      matched?.cropSha256 ?? null,
    ],
  );
  return rows.length === 1;
}
export async function episodeHasHumanIdentity(
  manager: EntityManager,
  siteId: string,
  episodeId: string,
): Promise<boolean> {
  const t = tables(manager);
  const rows = await manager.query(
    `SELECT 1 FROM ${t.alert} a JOIN ${t.mapping} m ON m.alert_id=a.id
    JOIN ${t.identity} i ON i.site_id=a.site_id AND i.event_id=m.event_id AND i.person_observation_index=m.person_observation_index
    WHERE a.episode_id=$1 AND a.site_id=$2 AND i.current_decision_id IS NOT NULL LIMIT 1`,
    [episodeId, siteId],
  );
  return rows.length > 0;
}
export async function readCachedSafetyFace(
  manager: EntityManager,
  siteId: string,
  episodeIds: readonly string[],
): Promise<Map<string, Extract<TrackedFaceSuggestion, { state: 'SUGGESTED' }>[]>> {
  const result = new Map<string, Extract<TrackedFaceSuggestion, { state: 'SUGGESTED' }>[]>();
  if (!episodeIds.length) return result;
  const t = tables(manager);
  const rows: {
    episodeId: string;
    purpose: SafetyFacePurpose;
    workerId: string;
    externalId: string;
    displayName: string;
    scoreBand: 'LOW' | 'MEDIUM' | 'HIGH';
  }[] = await manager.query(
    `
    SELECT j.episode_id AS "episodeId",j.purpose,w.id AS "workerId",w.external_id AS "externalId",w.display_name AS "displayName",j.score_band AS "scoreBand"
    FROM ${t.job} j JOIN ${t.profileTable} p ON p.id=j.profile_id AND p.safety_revision=j.profile_revision
      AND p.model_version=j.model_version AND p.status='ACTIVE' AND p.revoked_at IS NULL AND p.deleted_at IS NULL
    JOIN ${t.workerTable} w ON w.id=p.worker_id AND w.id=j.worker_id AND w.site_id=j.site_id AND w.is_active=true
    JOIN ${t.consentTable} c ON c.id=j.consent_id AND c.profile_id=p.id AND c.profile_revision=p.safety_revision AND c.purpose=j.purpose
    WHERE j.site_id=$1 AND j.episode_id=ANY($2::uuid[]) AND j.status='SUGGESTED'
      AND c.id=(SELECT latest.id FROM ${t.consentTable} latest WHERE latest.profile_id=p.id AND latest.profile_revision=p.safety_revision AND latest.purpose=j.purpose
        ORDER BY latest.consented_at DESC,latest.recorded_at DESC,latest.id DESC LIMIT 1)
      AND p.consent_method='SUPERVISED_WORKER_CONFIRMATION' AND p.consented_at<=statement_timestamp()
      AND c.consent_method='SUPERVISED_WORKER_CONFIRMATION' AND c.consented_at<=statement_timestamp() AND c.recorded_at<=statement_timestamp()
      AND EXISTS(SELECT 1 FROM ${t.alert} a WHERE a.episode_id=j.episode_id AND a.site_id=j.site_id
        AND a.alert_type::text=CASE j.purpose WHEN 'SAFETY_MF05' THEN 'PPE_VIOLATION' ELSE 'RESTRICTED_ZONE_INTRUSION' END)
      AND NOT EXISTS(SELECT 1 FROM ${t.revocationTable} revoked WHERE revoked.consent_id=c.id)
      AND NOT EXISTS(SELECT 1 FROM ${t.alert} a JOIN ${t.mapping} m ON m.alert_id=a.id
        JOIN ${t.identity} i ON i.site_id=a.site_id AND i.event_id=m.event_id AND i.person_observation_index=m.person_observation_index
        WHERE a.episode_id=j.episode_id AND a.site_id=j.site_id AND i.current_decision_id IS NOT NULL)
    ORDER BY j.episode_id,j.purpose`,
    [siteId, [...episodeIds]],
  );
  for (const row of rows) {
    const values = result.get(row.episodeId) ?? [];
    values.push({
      state: 'SUGGESTED',
      purpose: row.purpose,
      worker: {
        id: row.workerId,
        siteId,
        externalId: row.externalId,
        displayName: row.displayName,
        isActive: true,
      },
      scoreBand: row.scoreBand,
      identityEstablished: false,
      authorityEstablished: false,
    });
    result.set(row.episodeId, values);
  }
  // Conflicting per-purpose matches never label a single tracked person as two Workers.
  for (const [id, values] of result)
    if (new Set(values.map((v) => v.worker.id)).size > 1) result.delete(id);
  return result;
}
