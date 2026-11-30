import { createHash, timingSafeEqual } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { isUUID } from 'class-validator';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { CURRENT_BROWSER_CAPTURE_SQL } from './camera-source-ownership.js';

export interface AssignedConfigurationCredential {
  siteId: string;
  cameraId: string;
  generationId: string;
  streamSessionId: string;
  secret: string;
}

function deny(): never {
  throw new PublicHttpException(401, {
    code: 'UNAUTHORIZED',
    message: 'Assigned configuration is unavailable',
  });
}

function hostAuthorizedForSite(
  hosts: readonly { id: string; siteIds: readonly string[] }[],
  hostId: string | null | undefined,
  siteId: string,
): boolean {
  if (typeof hostId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(hostId)) return false;
  if (new Set(hosts.map((host) => host.id)).size !== hosts.length) return false;
  return hosts.some(
    (host) =>
      host.id === hostId &&
      host.siteIds.some((id) => typeof id === 'string' && id.toLowerCase() === siteId),
  );
}

/** Eligibility only: caller must separately authenticate a secret or a persisted producer receipt. */
export async function requireAssignedGenerationScope(
  manager: EntityManager,
  credential: Omit<AssignedConfigurationCredential, 'secret'>,
  hosts: readonly { id: string; siteIds: readonly string[] }[],
): Promise<string> {
  if (!manager.queryRunner?.isTransactionActive)
    throw new Error('Assigned configuration requires a transaction');
  const { siteId, cameraId, generationId, streamSessionId } = credential;
  if (![siteId, cameraId, generationId, streamSessionId].every((id) => isUUID(id))) deny();
  const normalizedCameraId = cameraId.toLowerCase();
  const normalizedSiteId = siteId.toLowerCase();
  const normalizedGenerationId = generationId.toLowerCase();
  const normalizedStreamSessionId = streamSessionId.toLowerCase();
  const [row] = await manager.query<
    Array<{
      digest: string;
      physicalHostId: string | null;
      physicalSourceKind: string | null;
      physicalSourceRevision: string | null;
      physicalProbeReceiptId: string | null;
      physicalActivationCommandId: string | null;
      browserReaderDigest: string | null;
      browserHostId: string | null;
      now: Date;
    }>
  >(
    `SELECT g.credential_sha256 AS digest,
            to_jsonb(g)->>'physical_host_id' AS "physicalHostId",
            to_jsonb(g)->>'physical_source_kind' AS "physicalSourceKind",
            to_jsonb(g)->>'physical_source_revision' AS "physicalSourceRevision",
            to_jsonb(g)->>'physical_probe_receipt_id' AS "physicalProbeReceiptId",
            to_jsonb(g)->>'physical_activation_command_id' AS "physicalActivationCommandId",
            to_jsonb(g)->>'browser_reader_sha256' AS "browserReaderDigest",
            to_jsonb(g)->>'browser_host_id' AS "browserHostId",
            clock_timestamp() AS now
     FROM camera c JOIN camera_worker_generation g ON g.camera_id=c.id AND g.site_id=c.site_id
     WHERE c.id=$1 AND c.site_id=$2 AND c.status='ACTIVE' AND c.type<>'GATE'
       AND g.id=$3 AND g.stream_session_id=$4 AND g.is_current
       AND g.revoked_at IS NULL AND g.superseded_at IS NULL
       AND g.issued_at<=clock_timestamp() AND g.expires_at>clock_timestamp()
     FOR SHARE OF c,g`,
    [normalizedCameraId, normalizedSiteId, normalizedGenerationId, normalizedStreamSessionId],
  );
  if (!row || !/^[a-f0-9]{64}$/.test(row.digest)) deny();

  const hasAnyPhysical =
    row.physicalHostId != null ||
    row.physicalSourceKind != null ||
    row.physicalSourceRevision != null ||
    row.physicalProbeReceiptId != null ||
    row.physicalActivationCommandId != null;
  const hasCompletePhysical =
    row.physicalHostId != null &&
    row.physicalSourceKind === 'LIVE' &&
    row.physicalSourceRevision != null &&
    row.physicalProbeReceiptId != null &&
    row.physicalActivationCommandId != null;
  const hasAnyBrowser = row.browserReaderDigest != null || row.browserHostId != null;
  const hasCompleteBrowser =
    typeof row.browserReaderDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(row.browserReaderDigest) &&
    typeof row.browserHostId === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(row.browserHostId);

  if (hasAnyPhysical && hasAnyBrowser) deny();

  if (hasCompletePhysical && !hasAnyBrowser) {
    if (!hostAuthorizedForSite(hosts, row.physicalHostId, normalizedSiteId)) deny();
    return row.digest;
  }

  if (hasCompleteBrowser && !hasAnyPhysical) {
    if (!hostAuthorizedForSite(hosts, row.browserHostId, normalizedSiteId)) deny();
    if (!(row.now instanceof Date) || !Number.isFinite(row.now.getTime())) deny();
    const [capture] = await manager.query<Array<{ leaseId: string }>>(
      `SELECT f.lease_id AS "leaseId" ${CURRENT_BROWSER_CAPTURE_SQL}
        AND f.lease_id = $4
        AND f.reader_secret_sha256 = $5
        AND f.reader_expires_at > $3
        AND f.lease_expires_at > clock_timestamp()
        AND f.reader_expires_at > clock_timestamp()
       FOR SHARE OF f`,
      [
        normalizedCameraId,
        normalizedSiteId,
        row.now,
        normalizedStreamSessionId,
        row.browserReaderDigest,
      ],
    );
    if (
      !capture ||
      typeof capture.leaseId !== 'string' ||
      capture.leaseId.toLowerCase() !== normalizedStreamSessionId
    )
      deny();
    return row.digest;
  }

  deny();
}

/** Caller retains this transaction while reading or acknowledging issued configuration. */
export async function requireAssignedConfigurationAuthority(
  manager: EntityManager,
  credential: AssignedConfigurationCredential,
  hosts: readonly { id: string; siteIds: readonly string[] }[],
): Promise<void> {
  const { secret } = credential;
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret)) deny();
  const digest = await requireAssignedGenerationScope(manager, credential, hosts);
  if (!timingSafeEqual(Buffer.from(digest, 'hex'), createHash('sha256').update(secret).digest()))
    deny();
}
