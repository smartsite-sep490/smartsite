import type { DataSource } from 'typeorm';
import { CURRENT_BROWSER_CAPTURE_SQL, PHYSICAL_GENERATION_SQL } from './camera-source-ownership.js';

/** Called only after scoped Manager/camera/capture authorization and JPEG validation. */
export async function retireMismatchedBrowserView(
  database: Pick<DataSource, 'query'>,
  input: {
    siteId: string;
    cameraId: string;
    leaseId: string;
    ownerUserId: string;
    ownerSessionId: string;
    width: number;
    height: number;
    nowMs: number;
  },
): Promise<boolean> {
  // One atomic, scoped write; a replaced/expired capture cannot retire another owner's view.
  // No current view is the normal reference-authoring state, not an error.
  const result: unknown = await database.query(
    `UPDATE camera_view_revision v
     SET is_current=false, retired_at=GREATEST(v.created_at,clock_timestamp())
     WHERE v.camera_id=$1 AND v.site_id=$2 AND v.is_current=true
       AND (COALESCE((to_jsonb(v)->>'source_width')::integer,v.width)<>$4
         OR COALESCE((to_jsonb(v)->>'source_height')::integer,v.height)<>$5)
       AND EXISTS (
         SELECT 1 ${CURRENT_BROWSER_CAPTURE_SQL}
           AND f.site_id=v.site_id AND f.camera_id=v.camera_id
           AND f.lease_id=$6 AND f.owner_user_id=$7 AND f.owner_auth_session_id=$8
       )
       AND NOT EXISTS (
         SELECT 1 FROM camera_worker_generation g
         WHERE g.camera_id=v.camera_id AND g.site_id=v.site_id
           AND (g.is_current=true OR g.superseded_at IS NULL)
           AND ${PHYSICAL_GENERATION_SQL}
       )
     RETURNING v.revision`,
    [
      input.cameraId,
      input.siteId,
      new Date(input.nowMs),
      input.width,
      input.height,
      input.leaseId,
      input.ownerUserId,
      input.ownerSessionId,
    ],
  );
  const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  if (
    !Array.isArray(rows) ||
    rows.some((row) => !row || typeof row !== 'object' || !('revision' in row))
  )
    throw new Error('Camera view retirement result is unavailable');
  return rows.length > 0;
}
