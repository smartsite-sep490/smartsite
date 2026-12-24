import { randomUUID } from 'node:crypto';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import {
  parseSafetyFrameConfirmedIdentity,
  type SafetyFrameInboxPage,
} from '@smartsite/contracts/safety-episodes';
import { isStoredTrackedPayloadValid } from '../../../integrations/ai/tracked-part-authentication.js';
import { projectObservationSubjectRef } from './observation-identity-subject-ref.js';
import { selectObservationSubject } from './observation-identity-subject.js';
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
    decision: `${prefix}.observation_identity_decision`,
    event: `${prefix}.ai_observation_event`,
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
  return (await readCachedSafetyFaceBatch(manager, siteId, episodeIds)).suggestions;
}

type FaceSource = NonNullable<
  SafetyFrameInboxPage['items'][number]['cases'][number]['ppeFaceSource']
>;
export async function readCachedSafetyFaceBatch(
  manager: EntityManager,
  siteId: string,
  episodeIds: readonly string[],
) {
  const sources = new Map<string, FaceSource>();
  const result = new Map<string, Extract<TrackedFaceSuggestion, { state: 'SUGGESTED' }>[]>();
  if (!episodeIds.length) return { suggestions: result, sources };
  const t = tables(manager);
  const rows: {
    episodeId: string;
    purpose: SafetyFacePurpose;
    workerId: string;
    externalId: string;
    displayName: string;
    scoreBand: 'LOW' | 'MEDIUM' | 'HIGH';
    eventId: string;
    personObservationIndex: number;
    sha256: string;
  }[] = await manager.query(
    `
    SELECT j.episode_id AS "episodeId",j.purpose,w.id AS "workerId",w.external_id AS "externalId",w.display_name AS "displayName",j.score_band AS "scoreBand",j.source_event_id AS "eventId",j.person_observation_index AS "personObservationIndex",j.frame_sha256 AS "sha256"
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
    if (row.purpose === 'SAFETY_MF05' && row.scoreBand === 'HIGH') {
      sources.set(row.episodeId, {
        eventId: row.eventId,
        personObservationIndex: row.personObservationIndex,
        sha256: row.sha256,
      });
    }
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
    if (new Set(values.map((v) => v.worker.id)).size > 1) {
      result.delete(id);
      sources.delete(id);
    }
  return { suggestions: result, sources };
}
/** Batch display metadata only; the inbox has already authorized recipients in this Site. */
export async function readConfirmedSafetyIdentities(
  manager: EntityManager,
  siteId: string,
  cases: SafetyFrameInboxPage['items'][number]['cases'],
): Promise<
  Map<
    string,
    NonNullable<SafetyFrameInboxPage['items'][number]['cases'][number]['confirmedIdentity']>
  >
> {
  const result = new Map<
    string,
    NonNullable<SafetyFrameInboxPage['items'][number]['cases'][number]['confirmedIdentity']>
  >();
  const sources = cases.flatMap((c) => (c.source ? [{ episodeId: c.episodeId, ...c.source }] : []));
  if (!sources.length) return result;
  const t = tables(manager);
  const rows = await manager.query<
    Array<{
      episodeId: string;
      source: (typeof sources)[number];
      subjectRef: unknown;
      raw: {
        eventId: string;
        cameraExternalId: string;
        streamSessionId: string;
        capturedAt: string;
        observations: unknown[];
      };
      payloadHash: string;
      cameraId: string;
      capturedAt: Date;
      worker: unknown;
    }>
  >(
    `SELECT x."episodeId",to_jsonb(x) AS source,i.subject_ref AS "subjectRef",o.raw_payload AS raw,
      o.payload_hash AS "payloadHash",e.camera_id AS "cameraId",o.captured_at AS "capturedAt",
      jsonb_build_object('id',w.id,'siteId',w.site_id,'externalId',w.external_id,'displayName',w.display_name,'isActive',w.is_active) AS worker
    FROM jsonb_to_recordset($2::jsonb) AS x("episodeId" uuid,"alertId" uuid,"eventId" uuid,"personObservationIndex" int,"evidenceIndex" int,sha256 text)
    JOIN ${t.episode} e ON e.id=x."episodeId" AND e.site_id=$1 AND e.subject_kind='TRACKED'
    JOIN ${t.alert} a ON a.id=x."alertId" AND a.episode_id=e.id AND a.site_id=e.site_id
    JOIN ${t.mapping} m ON m.alert_id=a.id AND m.event_id=x."eventId" AND m.person_observation_index=x."personObservationIndex"
    JOIN ${t.event} o ON o.event_id=m.event_id AND o.resolved_camera_id=e.camera_id AND o.tracking_site_id=e.site_id
      AND o.tracking_scope_sha256=e.tracking_scope_sha256 AND o.safety_route_mode='EPISODE_TRACKED'
      AND o.admission_context->>'classification'='LIVE'
    JOIN ${t.identity} i ON i.event_id=o.event_id AND i.person_observation_index=m.person_observation_index AND i.site_id=e.site_id AND i.payload_hash=o.payload_hash
    JOIN ${t.decision} d ON d.id=i.current_decision_id AND d.resolution_id=i.id AND d.revision=i.revision AND d.site_id=i.site_id
      AND d.action='RESOLVE' AND d.scope='EXACT_OBSERVATION' AND d.verification_method='MANUAL'
    JOIN ${t.workerTable} w ON w.id=d.worker_id AND w.site_id=i.site_id AND w.is_active=true
    WHERE o.raw_payload->'evidence'->x."evidenceIndex"->>'kind'='FRAME'
      AND o.raw_payload->'evidence'->x."evidenceIndex"->>'sha256'=x.sha256
      AND o.raw_payload->'evidence'->d.evidence_index->>'kind'='FRAME'
      AND o.raw_payload->'evidence'->d.evidence_index->>'sha256'=d.evidence_sha256
      AND o.raw_payload->>'eventId'=o.event_id::text AND o.raw_payload->>'cameraExternalId'=o.camera_external_id
      AND o.raw_payload->>'streamSessionId'=o.stream_session_id::text
      AND ((o.tracking_part_index=0 AND o.tracking_frame_state='SEALED') OR (o.tracking_part_index>0 AND o.tracking_frame_state='PART_STAGED'))
      AND EXISTS(SELECT 1 FROM ${t.event} c WHERE c.resolved_camera_id=o.resolved_camera_id
        AND c.tracking_generation_id=o.tracking_generation_id AND c.stream_session_id=o.stream_session_id
        AND c.tracking_frame_id=o.tracking_frame_id AND c.tracking_scope_sha256=o.tracking_scope_sha256
        AND c.tracking_site_id=o.tracking_site_id AND c.tracking_source_sequence=o.tracking_source_sequence
        AND c.tracking_part_count=o.tracking_part_count AND c.tracking_part_index=0 AND c.tracking_frame_state='SEALED'
        AND c.safety_route_mode=o.safety_route_mode AND c.safety_route_epoch=o.safety_route_epoch)`,
    [siteId, JSON.stringify(sources)],
  );
  for (const row of rows) {
    if (
      !isStoredTrackedPayloadValid(row.raw) ||
      computeCanonicalPayloadHash(row.raw) !== row.payloadHash ||
      Date.parse(row.raw.capturedAt) !== row.capturedAt.getTime()
    )
      continue;
    const selected = selectObservationSubject(row.raw, row.source.personObservationIndex);
    if (!selected.eligible) continue;
    const expected = projectObservationSubjectRef({
      eventId: row.raw.eventId,
      cameraId: row.cameraId,
      cameraExternalId: row.raw.cameraExternalId,
      streamSessionId: row.raw.streamSessionId,
      capturedAt: row.raw.capturedAt,
      payloadHash: row.payloadHash,
      personObservationIndex: row.source.personObservationIndex,
      trackId: selected.trackId,
      personBoundingBox: selected.personBoundingBox,
    });
    const persisted = projectObservationSubjectRef(row.subjectRef);
    if (
      !expected ||
      !persisted ||
      computeCanonicalPayloadHash(expected) !== computeCanonicalPayloadHash(persisted)
    )
      continue;
    const source = {
      alertId: row.source.alertId,
      eventId: row.source.eventId,
      personObservationIndex: row.source.personObservationIndex,
      evidenceIndex: row.source.evidenceIndex,
    };
    const value = parseSafetyFrameConfirmedIdentity(
      { source, worker: row.worker, verificationMethod: 'MANUAL' },
      siteId,
      source,
    );
    if (value) result.set(row.episodeId, value);
  }
  return result;
}
