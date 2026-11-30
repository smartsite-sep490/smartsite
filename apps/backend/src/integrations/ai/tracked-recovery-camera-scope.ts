import type { DataSource } from 'typeorm';
import { sourceHostsSchema } from '../../modules/cameras/camera-source-contract.js';

export const MAX_TRACKED_RECOVERY_CAMERAS = 512;

export function validRecoveryCameraScope(ids: readonly string[]): boolean {
  return (
    ids.length > 0 &&
    ids.length <= MAX_TRACKED_RECOVERY_CAMERAS &&
    new Set(ids).size === ids.length &&
    ids.every((id) => /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
  );
}

/** Enumeration selects work, never substitutes for per-frame admission or source ownership checks. */
export async function readRecoveryCameraIds(
  database: DataSource,
  legacyCameraIds: readonly string[],
  configuredHosts: string | undefined,
): Promise<readonly string[]> {
  if (!validRecoveryCameraScope(legacyCameraIds) || legacyCameraIds.length > 256)
    throw new Error('Invalid legacy recovery scope');
  if (configuredHosts === undefined) return [...legacyCameraIds];
  const hosts = sourceHostsSchema.parse(JSON.parse(configuredHosts));
  if (
    new Set(hosts.map((host) => host.id)).size !== hosts.length ||
    hosts.some(
      (host) => new Set(host.siteIds.map((id) => id.toLowerCase())).size !== host.siteIds.length,
    )
  )
    throw new Error('Ambiguous recovery host configuration');
  const scopes = hosts.flatMap((host) =>
    host.siteIds.map((siteId) => ({ host: host.id, site: siteId.toLowerCase() })),
  );
  if (!scopes.length) return [...legacyCameraIds];
  const [uplinkTable] = await database.query<Array<{ installed?: boolean }>>(
    "SELECT to_regclass(format('%I.camera_browser_uplink_frame',current_schema())) IS NOT NULL AS installed",
  );
  const browserRecoverySql =
    uplinkTable?.installed === true
      ? `OR (
          to_jsonb(g)->>'physical_host_id' IS NULL
          AND to_jsonb(g)->>'physical_source_kind' IS NULL
          AND to_jsonb(g)->>'physical_source_revision' IS NULL
          AND to_jsonb(g)->>'physical_probe_receipt_id' IS NULL
          AND to_jsonb(g)->>'physical_activation_command_id' IS NULL
          AND to_jsonb(g)->>'browser_reader_sha256' ~ '^[a-f0-9]{64}$'
          AND EXISTS (SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS h(host text,site text)
            WHERE h.host=to_jsonb(g)->>'browser_host_id' AND (h.site='*' OR h.site=c.site_id::text))
          AND EXISTS (
            SELECT 1
            FROM camera_browser_uplink_frame f
            JOIN auth_session s ON s.id = f.owner_auth_session_id AND s.user_id = f.owner_user_id
            JOIN app_user u ON u.id = s.user_id
            JOIN user_role_assignment r ON r.user_id = u.id AND r.site_id = f.site_id
            WHERE f.camera_id = c.id AND f.site_id = c.site_id
              AND f.lease_id = g.stream_session_id
              AND f.state = 'ACTIVE' AND f.lease_expires_at > clock_timestamp()
              AND f.reader_secret_sha256 = to_jsonb(g)->>'browser_reader_sha256'
              AND f.reader_expires_at > clock_timestamp()
              AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
              AND u.is_active AND NOT u.must_change_password AND r.role = 'SITE_MANAGER'
          )
        )`
      : '';
  const rows = await database.query<Array<{ cameraId: string }>>(
    `SELECT DISTINCT c.id AS "cameraId" FROM camera c
     JOIN camera_worker_generation g ON g.camera_id=c.id AND g.site_id=c.site_id
     WHERE c.status='ACTIVE' AND c.type<>'GATE' AND g.is_current
       AND g.revoked_at IS NULL AND g.superseded_at IS NULL
       AND g.issued_at<=clock_timestamp() AND g.expires_at>clock_timestamp()
       AND to_jsonb(g)->>'observation_route_mode'='EPISODE_TRACKED'
       AND (
         (
           to_jsonb(g)->>'physical_source_kind'='LIVE'
           AND to_jsonb(g)->>'physical_source_revision' IS NOT NULL
           AND to_jsonb(g)->>'physical_probe_receipt_id' IS NOT NULL
           AND to_jsonb(g)->>'physical_activation_command_id' IS NOT NULL
           AND to_jsonb(g)->>'browser_reader_sha256' IS NULL
           AND to_jsonb(g)->>'browser_host_id' IS NULL
           AND EXISTS (SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS h(host text,site text)
             WHERE h.host=to_jsonb(g)->>'physical_host_id' AND (h.site='*' OR h.site=c.site_id::text))
         )
         ${browserRecoverySql}
       )
     ORDER BY c.id LIMIT 257`,
    [JSON.stringify(scopes)],
  );
  if (rows.length > 256) throw new Error('Assigned camera recovery scope exceeds bound');
  const ids = [...new Set([...legacyCameraIds, ...rows.map((row) => row.cameraId)])];
  if (!validRecoveryCameraScope(ids)) throw new Error('Invalid assigned recovery scope');
  return ids;
}
