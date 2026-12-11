import type { EntityManager } from 'typeorm';

/** A credential renewal may retain a view only across the same accepted physical source. */
export async function hasPhysicalViewContinuity(
  manager: EntityManager,
  cameraId: string,
  siteId: string,
  viewSessionId: string,
  captureSessionId: string,
): Promise<boolean> {
  const [schema] = await manager.query(
    "SELECT to_regclass('camera_worker_generation') AS relation",
  );
  if (!schema?.relation) return false;
  const rows = await manager.query(
    `SELECT current.id
     FROM camera_worker_generation previous
     JOIN camera_worker_generation current
       ON current.camera_id=previous.camera_id AND current.site_id=previous.site_id
     WHERE previous.camera_id=$1 AND previous.site_id=$2
       AND previous.stream_session_id=$3 AND current.stream_session_id=$4
       AND previous.superseded_at IS NOT NULL AND previous.revoked_at IS NULL
       AND current.is_current AND current.revoked_at IS NULL AND current.superseded_at IS NULL
       AND current.issued_at<=clock_timestamp() AND current.expires_at>clock_timestamp()
       AND previous.issued_at<current.issued_at
       AND to_jsonb(previous)->>'physical_host_id' IS NOT NULL
       AND to_jsonb(previous)->>'physical_source_kind'='LIVE'
       AND to_jsonb(previous)->>'physical_source_revision' IS NOT NULL
       AND to_jsonb(previous)->>'physical_probe_receipt_id' IS NOT NULL
       AND to_jsonb(current)->>'physical_host_id'=to_jsonb(previous)->>'physical_host_id'
       AND to_jsonb(current)->>'physical_source_kind'=to_jsonb(previous)->>'physical_source_kind'
       AND to_jsonb(current)->>'physical_source_revision'=to_jsonb(previous)->>'physical_source_revision'
       AND to_jsonb(current)->>'physical_probe_receipt_id'=to_jsonb(previous)->>'physical_probe_receipt_id'
       AND NOT EXISTS (
         SELECT 1 FROM camera_worker_generation intervening
         WHERE intervening.camera_id=previous.camera_id AND intervening.site_id=previous.site_id
           AND intervening.issued_at>=previous.issued_at AND intervening.issued_at<=current.issued_at
           AND (intervening.revoked_at IS NOT NULL
             OR (to_jsonb(intervening)->>'physical_host_id') IS DISTINCT FROM (to_jsonb(previous)->>'physical_host_id')
             OR (to_jsonb(intervening)->>'physical_source_kind') IS DISTINCT FROM (to_jsonb(previous)->>'physical_source_kind')
             OR (to_jsonb(intervening)->>'physical_source_revision') IS DISTINCT FROM (to_jsonb(previous)->>'physical_source_revision')
             OR (to_jsonb(intervening)->>'physical_probe_receipt_id') IS DISTINCT FROM (to_jsonb(previous)->>'physical_probe_receipt_id'))
       )`,
    [cameraId, siteId, viewSessionId, captureSessionId],
  );
  return rows.length === 1;
}
