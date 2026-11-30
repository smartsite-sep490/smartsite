import { createHash, timingSafeEqual } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { isUUID } from 'class-validator';
import { PublicHttpException } from '../../common/http/public-http-exception.js';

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
  const [row] = await manager.query<Array<{ digest: string; host: string | null }>>(
    `SELECT g.credential_sha256 AS digest,to_jsonb(g)->>'physical_host_id' AS host
     FROM camera c JOIN camera_worker_generation g ON g.camera_id=c.id AND g.site_id=c.site_id
     WHERE c.id=$1 AND c.site_id=$2 AND c.status='ACTIVE' AND c.type<>'GATE'
       AND g.id=$3 AND g.stream_session_id=$4 AND g.is_current
       AND g.revoked_at IS NULL AND g.superseded_at IS NULL
       AND g.issued_at<=clock_timestamp() AND g.expires_at>clock_timestamp()
       AND to_jsonb(g)->>'physical_source_kind'='LIVE'
       AND to_jsonb(g)->>'physical_source_revision' IS NOT NULL
       AND to_jsonb(g)->>'physical_probe_receipt_id' IS NOT NULL
       AND to_jsonb(g)->>'physical_activation_command_id' IS NOT NULL
       AND to_jsonb(g)->>'browser_reader_sha256' IS NULL
     FOR SHARE OF c,g`,
    [
      cameraId.toLowerCase(),
      siteId.toLowerCase(),
      generationId.toLowerCase(),
      streamSessionId.toLowerCase(),
    ],
  );
  if (
    !row ||
    !/^[a-f0-9]{64}$/.test(row.digest) ||
    !hosts.some(
      (host) =>
        host.id === row.host &&
        host.siteIds.some((id) => id.toLowerCase() === siteId.toLowerCase()),
    )
  )
    deny();
  return row.digest;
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
