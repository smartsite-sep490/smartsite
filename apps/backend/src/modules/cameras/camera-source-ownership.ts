import type { DataSource } from 'typeorm';

export type OwnershipQueryExecutor = Pick<DataSource, 'query'>;

export const CAMERA_SOURCE_OWNERSHIP_LOCK_SQL =
  "hashtext(current_schema() || ':source-apply'),hashtext($1)";
export const BROWSER_READER_TTL_MS = 10_000;

// Older deployments may not have installed the browser capture migration yet.
export const PHYSICAL_GENERATION_SQL = "(to_jsonb(g)->>'browser_reader_sha256') IS NULL";

export const CURRENT_BROWSER_CAPTURE_SQL = `
  FROM camera_browser_uplink_frame f
  JOIN camera c ON c.id = f.camera_id AND c.site_id = f.site_id
  WHERE f.camera_id = $1 AND f.site_id = $2
    AND c.status = 'ACTIVE' AND c.type <> 'GATE'
    AND f.state = 'ACTIVE' AND f.lease_expires_at > $3
    AND EXISTS (
      SELECT 1
      FROM auth_session s
      JOIN app_user u ON u.id = s.user_id
      JOIN user_role_assignment r ON r.user_id = u.id AND r.site_id = f.site_id
      WHERE s.id = f.owner_auth_session_id AND s.user_id = f.owner_user_id
        AND s.revoked_at IS NULL AND s.expires_at > $3
        AND u.is_active AND NOT u.must_change_password AND r.role = 'SITE_MANAGER'
    )`;

/**
 * True when a camera already owns an active or unsuperseded physical worker generation.
 * Matches the ownership boundary used by bootstrapCameraWorkerGeneration().
 */
export async function hasPhysicalWorkerBinding(
  executor: OwnershipQueryExecutor,
  siteId: string,
  cameraId: string,
): Promise<boolean> {
  const rows = (await executor.query(
    `SELECT EXISTS (
       SELECT 1
       FROM camera_worker_generation g
       WHERE g.camera_id = $1
         AND g.site_id = $2
         AND (g.is_current = true OR g.superseded_at IS NULL)
         AND ${PHYSICAL_GENERATION_SQL}
     ) AS bound`,
    [cameraId, siteId],
  )) as Array<{ bound?: boolean }>;
  return rows[0]?.bound === true;
}

/**
 * True when a camera currently holds an active, unexpired browser uplink lease.
 * Tolerates legacy schemas where camera_browser_uplink_frame is not yet installed.
 */
export async function hasActiveBrowserUplinkLease(
  executor: OwnershipQueryExecutor,
  siteId: string,
  cameraId: string,
): Promise<boolean> {
  const [table] = (await executor.query(
    "SELECT to_regclass(format('%I.camera_browser_uplink_frame',current_schema())) IS NOT NULL AS installed",
  )) as Array<{ installed?: boolean }>;
  if (table?.installed !== true) return false;
  const rows = (await executor.query(
    `SELECT EXISTS (
       SELECT 1
       FROM camera_browser_uplink_frame
       WHERE camera_id = $1
         AND site_id = $2
         AND state = 'ACTIVE'
         AND lease_expires_at > clock_timestamp()
     ) AS active`,
    [cameraId, siteId],
  )) as Array<{ active?: boolean }>;
  return rows[0]?.active === true;
}
