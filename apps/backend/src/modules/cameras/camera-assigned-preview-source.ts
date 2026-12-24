import type { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../config/environment.js';
import { hostSupportsSite, sourceHostsSchema } from './camera-source-contract.js';
import { CURRENT_BROWSER_CAPTURE_SQL } from './camera-source-ownership.js';

export interface AssignedPhysicalPreviewSource {
  readonly hostId: string;
  readonly origin: string;
  readonly generationId: string;
  readonly streamSessionId: string;
}

export type AssignedPhysicalPreviewSourceLookup =
  | { readonly status: 'NONE' }
  | { readonly status: 'UNAVAILABLE' }
  | { readonly status: 'ASSIGNED'; readonly assignment: AssignedPhysicalPreviewSource };

export type ResolvedCameraUpstreamSource =
  | { readonly kind: 'ASSIGNED'; readonly assignment: AssignedPhysicalPreviewSource }
  | { readonly kind: 'ASSIGNED_UNAVAILABLE' }
  | { readonly kind: 'STATIC'; readonly origin: string }
  | { readonly kind: 'NONE' };

export type ActiveCameraUpstreamSource = Extract<
  ResolvedCameraUpstreamSource,
  { readonly kind: 'ASSIGNED' | 'STATIC' }
>;

export function configuredSiteSourceHosts(
  config: ConfigService<BackendEnvironment, true>,
  siteId: string,
): Array<{ id: string; origin: string }> {
  try {
    const configured = config.get('SMARTSITE_AI_SOURCE_HOSTS', { infer: true });
    const hosts = sourceHostsSchema.parse(configured ? JSON.parse(configured) : []);
    if (new Set(hosts.map((host) => host.id)).size !== hosts.length) return [];
    const production = config.get('NODE_ENV', { infer: true }) === 'production';
    for (const host of hosts) {
      const url = new URL(host.origin);
      const local = ['127.0.0.1', '[::1]'].includes(url.hostname);
      if (
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && local && !production))
      ) {
        return [];
      }
    }
    return hosts
      .filter((host) => hostSupportsSite(host, siteId))
      .map((host) => ({ id: host.id, origin: host.origin }));
  } catch {
    return [];
  }
}

export function sameAssignedPhysicalPreviewSource(
  a: AssignedPhysicalPreviewSource | null,
  b: AssignedPhysicalPreviewSource | null,
): boolean {
  if (a === null || b === null) return false;
  return (
    a.hostId === b.hostId &&
    a.origin === b.origin &&
    a.generationId === b.generationId &&
    a.streamSessionId === b.streamSessionId
  );
}

export function hasMatchingWorkerGenerationHeader(
  response: Pick<Response, 'ok' | 'headers'>,
  expectedGenerationId: string,
): boolean {
  return (
    response.ok &&
    response.headers.get('x-smartsite-worker-generation')?.trim().toLowerCase() ===
      expectedGenerationId
  );
}

/**
 * Inspect physical worker assignment ownership for a camera without conflating
 * "no assignment" ('NONE') with "assigned but unavailable" ('UNAVAILABLE').
 * Queries ownership before checking configured hosts so an assigned camera with
 * revoked/expired generation or missing/invalid host fails closed instead of falling
 * back to a stale static URL.
 */
export async function resolveAssignedPhysicalPreviewSourceState(
  config: ConfigService<BackendEnvironment, true>,
  database: Pick<DataSource, 'query'> | undefined,
  siteId: string,
  cameraId: string,
  cameraExternalId: string,
): Promise<AssignedPhysicalPreviewSourceLookup> {
  if (!database) return { status: 'NONE' };
  const normalizedSiteId = siteId.toLowerCase();
  const normalizedCameraId = cameraId.toLowerCase();
  if (!cameraExternalId || !isUUID(normalizedSiteId) || !isUUID(normalizedCameraId)) {
    return { status: 'UNAVAILABLE' };
  }

  let rows: Array<{
    generationId: string | null;
    streamSessionId: string | null;
    hostId: string | null;
    active: boolean | null;
  }>;
  try {
    rows = await database.query(
      `SELECT g.id AS "generationId",
              g.stream_session_id AS "streamSessionId",
              COALESCE(to_jsonb(g)->>'physical_host_id',to_jsonb(g)->>'browser_host_id') AS "hostId",
              (
                c.external_id = $3
                AND c.status = 'ACTIVE'
                AND c.type <> 'GATE'
                AND g.is_current = true
                AND g.revoked_at IS NULL
                AND g.superseded_at IS NULL
                AND g.issued_at <= clock_timestamp()
                AND g.expires_at > clock_timestamp()
                AND (
                  (to_jsonb(g)->>'physical_source_kind' = 'LIVE'
                   AND to_jsonb(g)->>'physical_source_revision' IS NOT NULL
                   AND to_jsonb(g)->>'physical_probe_receipt_id' IS NOT NULL
                   AND to_jsonb(g)->>'physical_activation_command_id' IS NOT NULL
                   AND to_jsonb(g)->>'browser_reader_sha256' IS NULL
                   AND to_jsonb(g)->>'browser_host_id' IS NULL)
                  OR
                  (to_jsonb(g)->>'browser_host_id' IS NOT NULL
                   AND to_jsonb(g)->>'browser_reader_sha256' IS NOT NULL
                   AND to_jsonb(g)->>'physical_host_id' IS NULL
                   AND to_jsonb(g)->>'physical_source_kind' IS NULL
                   AND to_jsonb(g)->>'physical_source_revision' IS NULL
                   AND to_jsonb(g)->>'physical_probe_receipt_id' IS NULL
                   AND to_jsonb(g)->>'physical_activation_command_id' IS NULL
                   AND EXISTS (SELECT 1 ${CURRENT_BROWSER_CAPTURE_SQL.replaceAll('$3', '$4')}
                     AND f.lease_id=g.stream_session_id
                     AND f.reader_secret_sha256=to_jsonb(g)->>'browser_reader_sha256'
                     AND f.reader_expires_at>clock_timestamp()))
                )
              ) AS "active"
       FROM camera c
       JOIN camera_worker_generation g ON g.camera_id = c.id AND g.site_id = c.site_id
       WHERE c.id = $1
         AND c.site_id = $2
         AND (g.is_current = true OR g.superseded_at IS NULL)
         AND (to_jsonb(g)->>'physical_host_id' IS NOT NULL OR to_jsonb(g)->>'browser_host_id' IS NOT NULL)
       LIMIT 2`,
      [normalizedCameraId, normalizedSiteId, cameraExternalId, new Date()],
    );
  } catch {
    return { status: 'UNAVAILABLE' };
  }

  if (rows.length === 0) return { status: 'NONE' };
  if (rows.length !== 1) return { status: 'UNAVAILABLE' };

  const row = rows[0]!;
  if (
    row.active !== true ||
    typeof row.hostId !== 'string' ||
    typeof row.generationId !== 'string' ||
    typeof row.streamSessionId !== 'string' ||
    !isUUID(row.generationId) ||
    !isUUID(row.streamSessionId)
  ) {
    return { status: 'UNAVAILABLE' };
  }

  const matchedHost = configuredSiteSourceHosts(config, normalizedSiteId).find(
    (host) => host.id === row.hostId,
  );
  if (!matchedHost) return { status: 'UNAVAILABLE' };

  return {
    status: 'ASSIGNED',
    assignment: Object.freeze({
      hostId: matchedHost.id,
      origin: matchedHost.origin,
      generationId: row.generationId.toLowerCase(),
      streamSessionId: row.streamSessionId.toLowerCase(),
    }),
  };
}

/**
 * Upstream source precedence:
 * 1. Current/unsuperseded immutable physical assignment (active -> ASSIGNED;
 *    revoked/expired/unmapped/invalid host -> ASSIGNED_UNAVAILABLE fail-closed).
 * 2. Static legacy SMARTSITE_AI_PREVIEW_SOURCES ONLY when no physical assignment exists.
 * 3. NONE when unassigned, allowing browser uplink to serve as first path.
 */
export async function resolveCameraUpstreamSource(
  config: ConfigService<BackendEnvironment, true>,
  database: Pick<DataSource, 'query'> | undefined,
  siteId: string,
  cameraId: string,
  cameraExternalId: string,
): Promise<ResolvedCameraUpstreamSource> {
  const physical = await resolveAssignedPhysicalPreviewSourceState(
    config,
    database,
    siteId,
    cameraId,
    cameraExternalId,
  );
  if (physical.status === 'ASSIGNED') {
    return { kind: 'ASSIGNED', assignment: physical.assignment };
  }
  if (physical.status === 'UNAVAILABLE') {
    return { kind: 'ASSIGNED_UNAVAILABLE' };
  }

  const sources = config.get('SMARTSITE_AI_PREVIEW_SOURCES', { infer: true }) ?? {};
  if (Object.hasOwn(sources, cameraExternalId)) {
    return { kind: 'STATIC', origin: sources[cameraExternalId]! };
  }
  return { kind: 'NONE' };
}

/** Verify post-fetch or mid-stream that the resolved upstream source remains active and unchanged. */
export async function isCameraUpstreamSourceCurrent(
  config: ConfigService<BackendEnvironment, true>,
  database: Pick<DataSource, 'query'> | undefined,
  siteId: string,
  cameraId: string,
  cameraExternalId: string,
  expected: ActiveCameraUpstreamSource,
): Promise<boolean> {
  const current = await resolveCameraUpstreamSource(
    config,
    database,
    siteId,
    cameraId,
    cameraExternalId,
  );
  if (expected.kind === 'STATIC') {
    return current.kind === 'STATIC' && current.origin === expected.origin;
  }
  return (
    current.kind === 'ASSIGNED' &&
    sameAssignedPhysicalPreviewSource(expected.assignment, current.assignment)
  );
}

export type ContinuousIngestCameraSnapshotStatus =
  | { readonly status: 'OK' }
  | { readonly status: 'CAMERA_UNAVAILABLE' }
  | { readonly status: 'CAMERA_EXTERNAL_ID_CHANGED' }
  | { readonly status: 'LEASE_EXPIRED' }
  | { readonly status: 'SOURCE_UNAVAILABLE' }
  | { readonly status: 'UNAVAILABLE' };

export interface ContinuousIngestCameraSnapshotInput {
  readonly siteId: string;
  readonly cameraId: string;
  readonly expectedCameraExternalId: string;
  readonly leaseId: string;
  readonly ownerUserId: string;
  readonly ownerSessionId: string;
  readonly nowMs: number;
  readonly expectedSource: ActiveCameraUpstreamSource;
}

/**
 * Verify current camera scope/status/externalId, active owner browser capture lease,
 * and single active assigned worker generation/reader TTL in one read-only SQL statement.
 *
 * Preserves exact continuous-ingest Phase 1 / FIFO recheck error precedence without
 * caching permissions or duplicating AuthModule JWT/session authorization.
 */
export async function verifyContinuousIngestCameraSnapshot(
  config: ConfigService<BackendEnvironment, true>,
  database: Pick<DataSource, 'query'> | undefined,
  input: ContinuousIngestCameraSnapshotInput,
): Promise<ContinuousIngestCameraSnapshotStatus> {
  if (!database) return { status: 'UNAVAILABLE' };
  const normalizedSiteId = input.siteId.toLowerCase();
  const normalizedCameraId = input.cameraId.toLowerCase();
  const normalizedLeaseId = input.leaseId.toLowerCase();
  const normalizedOwnerUserId = input.ownerUserId.toLowerCase();
  const normalizedOwnerSessionId = input.ownerSessionId.toLowerCase();
  const leaseNow = new Date(input.nowMs);
  if (
    !input.expectedCameraExternalId ||
    !Number.isFinite(input.nowMs) ||
    Number.isNaN(leaseNow.getTime()) ||
    !isUUID(normalizedSiteId) ||
    !isUUID(normalizedCameraId) ||
    !isUUID(normalizedLeaseId) ||
    !isUUID(normalizedOwnerUserId) ||
    !isUUID(normalizedOwnerSessionId)
  ) {
    return { status: 'UNAVAILABLE' };
  }

  let rawRows: unknown;
  try {
    rawRows = await database.query(
      `SELECT c.external_id AS "externalId",
              c.status::text AS "status",
              c.type AS "type",
              EXISTS (
                SELECT 1 ${CURRENT_BROWSER_CAPTURE_SQL}
                  AND f.lease_id = $4
                  AND f.owner_user_id = $5
                  AND f.owner_auth_session_id = $6
              ) AS "leaseActive",
              COALESCE(gen.generations, '[]'::jsonb) AS "generations"
       FROM camera c
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(
                  jsonb_build_object(
                    'generationId', g_sub."generationId",
                    'streamSessionId', g_sub."streamSessionId",
                    'hostId', g_sub."hostId",
                    'active', g_sub."active"
                  )
                ) AS generations
         FROM (
           SELECT g.id AS "generationId",
                  g.stream_session_id AS "streamSessionId",
                  COALESCE(to_jsonb(g)->>'physical_host_id',to_jsonb(g)->>'browser_host_id') AS "hostId",
                  (
                    c.external_id = $7
                    AND c.status = 'ACTIVE'
                    AND c.type <> 'GATE'
                    AND g.is_current = true
                    AND g.revoked_at IS NULL
                    AND g.superseded_at IS NULL
                    AND g.issued_at <= clock_timestamp()
                    AND g.expires_at > clock_timestamp()
                    AND (
                      (to_jsonb(g)->>'physical_source_kind' = 'LIVE'
                       AND to_jsonb(g)->>'physical_source_revision' IS NOT NULL
                       AND to_jsonb(g)->>'physical_probe_receipt_id' IS NOT NULL
                       AND to_jsonb(g)->>'physical_activation_command_id' IS NOT NULL
                       AND to_jsonb(g)->>'browser_reader_sha256' IS NULL
                       AND to_jsonb(g)->>'browser_host_id' IS NULL)
                      OR
                      (to_jsonb(g)->>'browser_host_id' IS NOT NULL
                       AND to_jsonb(g)->>'browser_reader_sha256' IS NOT NULL
                       AND to_jsonb(g)->>'physical_host_id' IS NULL
                       AND to_jsonb(g)->>'physical_source_kind' IS NULL
                       AND to_jsonb(g)->>'physical_source_revision' IS NULL
                       AND to_jsonb(g)->>'physical_probe_receipt_id' IS NULL
                       AND to_jsonb(g)->>'physical_activation_command_id' IS NULL
                       AND EXISTS (SELECT 1 ${CURRENT_BROWSER_CAPTURE_SQL.replaceAll('$3', '$8')}
                         AND f.lease_id=g.stream_session_id
                         AND f.reader_secret_sha256=to_jsonb(g)->>'browser_reader_sha256'
                         AND f.reader_expires_at>clock_timestamp()))
                    )
                  ) AS "active"
           FROM camera_worker_generation g
           WHERE g.camera_id = c.id
             AND g.site_id = c.site_id
             AND (g.is_current = true OR g.superseded_at IS NULL)
             AND (to_jsonb(g)->>'physical_host_id' IS NOT NULL OR to_jsonb(g)->>'browser_host_id' IS NOT NULL)
           LIMIT 2
         ) g_sub
       ) gen ON true
       WHERE c.id = $1
         AND c.site_id = $2`,
      [
        normalizedCameraId,
        normalizedSiteId,
        leaseNow,
        normalizedLeaseId,
        normalizedOwnerUserId,
        normalizedOwnerSessionId,
        input.expectedCameraExternalId,
        new Date(),
      ],
    );
  } catch {
    return { status: 'UNAVAILABLE' };
  }

  if (!Array.isArray(rawRows)) return { status: 'UNAVAILABLE' };
  const rows = rawRows as Array<{
    externalId: unknown;
    status: unknown;
    type: unknown;
    leaseActive: unknown;
    generations: unknown;
  }>;

  if (rows.length !== 1) return { status: 'CAMERA_UNAVAILABLE' };
  const row = rows[0];
  if (!row || typeof row !== 'object') return { status: 'UNAVAILABLE' };
  if (row.status !== 'ACTIVE' || typeof row.type !== 'string' || row.type === 'GATE') {
    return { status: 'CAMERA_UNAVAILABLE' };
  }
  if (row.externalId !== input.expectedCameraExternalId) {
    return { status: 'CAMERA_EXTERNAL_ID_CHANGED' };
  }
  if (row.leaseActive !== true) {
    return { status: 'LEASE_EXPIRED' };
  }
  if (input.expectedSource.kind !== 'ASSIGNED') {
    return { status: 'SOURCE_UNAVAILABLE' };
  }
  if (!Array.isArray(row.generations) || row.generations.length !== 1) {
    return { status: 'SOURCE_UNAVAILABLE' };
  }

  const gen = row.generations[0] as {
    generationId?: unknown;
    streamSessionId?: unknown;
    hostId?: unknown;
    active?: unknown;
  } | null;
  if (
    !gen ||
    typeof gen !== 'object' ||
    gen.active !== true ||
    typeof gen.hostId !== 'string' ||
    typeof gen.generationId !== 'string' ||
    typeof gen.streamSessionId !== 'string' ||
    !isUUID(gen.generationId) ||
    !isUUID(gen.streamSessionId)
  ) {
    return { status: 'SOURCE_UNAVAILABLE' };
  }

  const matchedHost = configuredSiteSourceHosts(config, normalizedSiteId).find(
    (host) => host.id === gen.hostId,
  );
  if (!matchedHost) return { status: 'SOURCE_UNAVAILABLE' };

  const currentAssignment: AssignedPhysicalPreviewSource = {
    hostId: matchedHost.id,
    origin: matchedHost.origin,
    generationId: gen.generationId.toLowerCase(),
    streamSessionId: gen.streamSessionId.toLowerCase(),
  };
  if (!sameAssignedPhysicalPreviewSource(input.expectedSource.assignment, currentAssignment)) {
    return { status: 'SOURCE_UNAVAILABLE' };
  }

  return { status: 'OK' };
}

// Activation command IDs change on renewal. The verified probe and source
// revision, together with host and camera scope, identify the physical input.
export async function isPhysicalPreviewRenewal(
  database: Pick<DataSource, 'query'> | undefined,
  siteId: string,
  cameraId: string,
  previous: AssignedPhysicalPreviewSource,
  next: AssignedPhysicalPreviewSource,
): Promise<boolean> {
  if (
    !database ||
    previous.hostId !== next.hostId ||
    previous.origin !== next.origin ||
    previous.generationId === next.generationId ||
    previous.streamSessionId === next.streamSessionId
  )
    return false;
  const rows = await database.query<Array<{ renewed: boolean }>>(
    `SELECT true AS renewed
       FROM camera_worker_generation p
       JOIN camera_worker_generation n
         ON n.site_id=p.site_id AND n.camera_id=p.camera_id
        AND n.physical_host_id=p.physical_host_id
        AND n.physical_source_revision=p.physical_source_revision
        AND n.physical_probe_receipt_id=p.physical_probe_receipt_id
      WHERE p.site_id=$1 AND p.camera_id=$2 AND p.id=$3 AND n.id=$4
        AND p.physical_source_kind='LIVE' AND n.physical_source_kind='LIVE'
        AND NOT p.is_current AND p.superseded_at IS NOT NULL AND p.revoked_at IS NULL
        AND n.is_current AND n.superseded_at IS NULL AND n.revoked_at IS NULL
        AND n.issued_at <= clock_timestamp() AND n.expires_at > clock_timestamp()`,
    [siteId, cameraId, previous.generationId, next.generationId],
  );
  return rows[0]?.renewed === true;
}
