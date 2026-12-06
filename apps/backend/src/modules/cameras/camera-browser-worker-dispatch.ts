import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import type { DataSource, QueryRunner } from 'typeorm';
import {
  BROWSER_CAMERA_UPLINK_MAX_FUTURE_SKEW_MS,
  BROWSER_CAMERA_UPLINK_MAX_PAST_AGE_MS,
} from '@smartsite/contracts/browser-camera-uplink';
import type { BackendEnvironment } from '../../config/environment.js';
import type { OwnedWorker } from '../../scripts/camera-worker-supervisor.js';
import { BrowserWorkerOwnershipUncertainError, BrowserWorkerHost } from './browser-worker-host.js';
import {
  hostSupportsSite,
  isWildcardSiteScope,
  sourceHostsSchema,
} from './camera-source-contract.js';
import { CURRENT_BROWSER_CAPTURE_SQL, PHYSICAL_GENERATION_SQL } from './camera-source-ownership.js';
import { revokeCameraWorkerGeneration } from './camera-worker-generations.js';
import { openCameraSessionConnection } from './camera-session-connection.js';

export const BROWSER_DISPATCH_LOCK_SQL =
  "hashtext(current_schema() || ':browser-dispatch'),hashtext($1)";
export const BROWSER_DISPATCH_INTERVAL_MS = 2_000;
export const BROWSER_DISPATCH_GENERATION_TTL_MS = 120_000;
export const BROWSER_DISPATCH_MAX_ACTIVE_CAMERAS = 4;
export const BROWSER_DISPATCH_METADATA_LIMIT = 16;
export const BROWSER_DISPATCH_MAX_STATUS_FAILURES = 3;
export const BROWSER_DISPATCH_FAILURE_COOLDOWN_MS = 30_000;
export const BROWSER_DISPATCH_MAX_COOLDOWN_ENTRIES = 512;

export interface ValidatedBrowserSourceHost {
  readonly id: string;
  readonly origin: string;
  readonly siteIds: readonly string[];
}

export interface BrowserCaptureMetadataCandidate {
  readonly siteId: string;
  readonly cameraId: string;
  readonly cameraExternalId: string;
  readonly leaseId: string;
}

export interface BrowserDispatchLock {
  readonly cameraId: string;
  isAlive?(): Promise<boolean>;
  release(): Promise<void>;
}

export type BrowserWorkerHostPort = Pick<BrowserWorkerHost, 'start' | 'stop' | 'state'>;
export type BrowserWorkerHostFactory = (origin: string, token: string) => BrowserWorkerHostPort;

export interface RemoteOwnedWorker extends OwnedWorker {
  readonly siteId: string;
  readonly cameraId: string;
  readonly hostId: string;
  readonly generationId: string;
  pollStatus(): Promise<'RUNNING' | 'STOPPED' | 'UNKNOWN'>;
  markExited(): void;
  isExited(): boolean;
  isConfirmedStopped(): boolean;
}

/**
 * Parse and validate configured SMARTSITE_AI_SOURCE_HOSTS identically to CameraSourceService:
 * reject duplicate host IDs, credentials, paths, queries, fragments, plain non-loopback HTTP,
 * and loopback HTTP in production.
 */
export function parseValidatedBrowserSourceHosts(
  config: Pick<ConfigService<BackendEnvironment, true>, 'get'>,
): ValidatedBrowserSourceHost[] {
  try {
    const raw = config.get('SMARTSITE_AI_SOURCE_HOSTS', { infer: true });
    if (!raw?.trim()) return [];
    const hosts = sourceHostsSchema.parse(JSON.parse(raw));
    if (new Set(hosts.map((host) => host.id)).size !== hosts.length) return [];
    const production = config.get('NODE_ENV', { infer: true }) === 'production';
    const validated: ValidatedBrowserSourceHost[] = [];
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
      validated.push(
        Object.freeze({
          id: host.id,
          origin: url.origin,
          siteIds: Object.freeze([...new Set(host.siteIds.map((id) => id.toLowerCase()))]),
        }),
      );
    }
    return validated;
  } catch {
    return [];
  }
}

export function hostsForSite(
  hosts: readonly ValidatedBrowserSourceHost[],
  siteId: string,
): ValidatedBrowserSourceHost[] {
  return hosts.filter((host) => hostSupportsSite(host, siteId));
}

/**
 * List metadata-only fresh authorized browser captures for configured sites (never reading jpeg_bytes).
 */
export async function listFreshAuthorizedBrowserCaptures(
  database: Pick<DataSource, 'query'>,
  configuredHosts: readonly ValidatedBrowserSourceHost[],
  now: Date,
  limit = BROWSER_DISPATCH_METADATA_LIMIT,
): Promise<BrowserCaptureMetadataCandidate[]> {
  const validHostSiteScope = (siteIds: readonly string[]): boolean =>
    siteIds.length > 0 &&
    siteIds.length <= 128 &&
    (isWildcardSiteScope(siteIds) || siteIds.every((id) => isUUID(id)));
  if (
    configuredHosts.length === 0 ||
    !configuredHosts.every((host) => validHostSiteScope(host.siteIds))
  ) {
    return [];
  }

  const allowAllSites = configuredHosts.some((host) => isWildcardSiteScope(host.siteIds));
  const siteIds = allowAllSites
    ? []
    : [
        ...new Set(
          configuredHosts
            .flatMap((host) => host.siteIds)
            .map((id) => id.toLowerCase())
            .filter((id) => isUUID(id)),
        ),
      ];
  if (!allowAllSites && siteIds.length === 0) return [];

  const boundedLimit = Math.max(1, Math.min(limit, BROWSER_DISPATCH_METADATA_LIMIT));
  const siteFilterSql = allowAllSites ? '' : 'f.site_id = ANY($1::uuid[]) AND ';
  const nowParam = allowAllSites ? '$1' : '$2';
  const limitParam = allowAllSites ? '$2' : '$3';
  const params = allowAllSites ? [now, boundedLimit] : [siteIds, now, boundedLimit];

  return database.query<BrowserCaptureMetadataCandidate[]>(
    `SELECT f.site_id AS "siteId",
            f.camera_id AS "cameraId",
            c.external_id AS "cameraExternalId",
            f.lease_id AS "leaseId"
     FROM camera_browser_uplink_frame f
     JOIN camera c ON c.id = f.camera_id AND c.site_id = f.site_id
     WHERE ${siteFilterSql}c.status = 'ACTIVE'
       AND c.type <> 'GATE'
       AND f.state = 'ACTIVE'
       AND f.lease_expires_at > ${nowParam}
       AND f.sequence > 0
       AND f.byte_length > 0
       AND f.captured_at > ${nowParam}::timestamptz - INTERVAL '${BROWSER_CAMERA_UPLINK_MAX_PAST_AGE_MS} milliseconds'
       AND f.captured_at <= ${nowParam}::timestamptz + INTERVAL '${BROWSER_CAMERA_UPLINK_MAX_FUTURE_SKEW_MS} milliseconds'
       AND EXISTS (
         SELECT 1
         FROM auth_session s
         JOIN app_user u ON u.id = s.user_id
         JOIN user_role_assignment r ON r.user_id = u.id AND r.site_id = f.site_id
         WHERE s.id = f.owner_auth_session_id AND s.user_id = f.owner_user_id
           AND s.revoked_at IS NULL AND s.expires_at > ${nowParam}
           AND u.is_active AND NOT u.must_change_password AND r.role = 'SITE_MANAGER'
       )
       AND NOT EXISTS (
         SELECT 1
         FROM camera_worker_generation g
         WHERE g.camera_id = f.camera_id
           AND g.site_id = f.site_id
           AND (g.is_current = true OR g.superseded_at IS NULL)
           AND ${PHYSICAL_GENERATION_SQL}
       )
     ORDER BY f.updated_at ASC, f.camera_id ASC
     LIMIT ${limitParam}`,
    params,
  );
}

/**
 * Verify that an already-owned browser capture remains authorized (active lease, active unrevoked
 * SITE_MANAGER owner session, ACTIVE non-GATE camera, and no physical worker owner). No jpeg_bytes.
 */
export async function findAuthorizedActiveBrowserCapture(
  database: Pick<DataSource, 'query'>,
  siteId: string,
  cameraId: string,
  now: Date,
  requireFreshFrame = false,
): Promise<{ cameraExternalId: string; leaseId: string } | null> {
  const [row] = await database.query<Array<{ cameraExternalId: string; leaseId: string }>>(
    `SELECT c.external_id AS "cameraExternalId",
            f.lease_id AS "leaseId"
     ${CURRENT_BROWSER_CAPTURE_SQL}
       ${
         requireFreshFrame
           ? `AND f.sequence > 0 AND f.byte_length > 0 AND f.width > 0 AND f.height > 0
       AND f.captured_at > $3::timestamptz - INTERVAL '${BROWSER_CAMERA_UPLINK_MAX_PAST_AGE_MS} milliseconds'
       AND f.captured_at <= $3::timestamptz + INTERVAL '${BROWSER_CAMERA_UPLINK_MAX_FUTURE_SKEW_MS} milliseconds'`
           : ''
       }
       AND NOT EXISTS (
         SELECT 1
         FROM camera_worker_generation g
         WHERE g.camera_id = f.camera_id
           AND g.site_id = f.site_id
           AND (g.is_current = true OR g.superseded_at IS NULL)
           AND ${PHYSICAL_GENERATION_SQL}
       )
     LIMIT 1`,
    [cameraId.toLowerCase(), siteId.toLowerCase(), now],
  );
  return row ?? null;
}

/**
 * Acquire a per-camera PG session advisory lock on a dedicated QueryRunner outside any transaction
 * so multiple Backend instances never dispatch the same camera simultaneously and no remote call
 * ever runs inside a DB transaction.
 */
export async function tryAcquireBrowserDispatchLock(
  database: DataSource,
  cameraId: string,
): Promise<BrowserDispatchLock | null> {
  const normalizedCameraId = cameraId.toLowerCase();
  const session = await openCameraSessionConnection(database);
  const runner: QueryRunner = session.runner;
  let acquired = false;
  try {
    const [row] = (await runner.query(
      `SELECT pg_try_advisory_lock(${BROWSER_DISPATCH_LOCK_SQL}) AS acquired`,
      [normalizedCameraId],
    )) as Array<{ acquired?: boolean }>;
    acquired = row?.acquired === true;
    if (!acquired) return null;
  } finally {
    if (!acquired) {
      await session.close().catch(() => {});
    }
  }

  let released = false;
  return {
    cameraId: normalizedCameraId,
    isAlive: () => session.isAlive(),
    async release() {
      if (released) return;
      released = true;
      let releaseError: Error | undefined;
      try {
        await runner.query(`SELECT pg_advisory_unlock(${BROWSER_DISPATCH_LOCK_SQL})`, [
          normalizedCameraId,
        ]);
      } catch {
        releaseError = new Error('Camera dispatch lock release failed');
      } finally {
        await session.close(releaseError);
      }
    },
  };
}

export type ReconcileGenerationOwnerResult =
  | {
      readonly status: 'READY';
      readonly host: ValidatedBrowserSourceHost;
      readonly initialRetiredGenerationId?: string;
    }
  | { readonly status: 'FAIL_CLOSED' };

/**
 * Startup fencing for an existing camera_worker_generation row:
 * - Physical or unknown-host or multiple owner rows -> fail closed.
 * - Known configured browser host -> confirm remote stop FIRST, canonically revoke generation,
 *   clear ONLY the matching reader_secret_sha256 on camera_browser_uplink_frame, and seed
 *   host + initialRetiredGenerationId when recovering the same capture lease.
 */
export async function reconcileExistingCameraGenerationOwner(input: {
  database: DataSource;
  siteId: string;
  cameraId: string;
  candidateLeaseId: string;
  siteHosts: readonly ValidatedBrowserSourceHost[];
  preferredHost?: ValidatedBrowserSourceHost;
  serviceToken: string;
  createHost: BrowserWorkerHostFactory;
  logger: Pick<Logger, 'warn'>;
  revokeGeneration?: typeof revokeCameraWorkerGeneration;
}): Promise<ReconcileGenerationOwnerResult> {
  const siteId = input.siteId.toLowerCase();
  const cameraId = input.cameraId.toLowerCase();
  const candidateLeaseId = input.candidateLeaseId.toLowerCase();
  if (input.siteHosts.length === 0) return { status: 'FAIL_CLOSED' };
  const fallbackHost = input.preferredHost ?? input.siteHosts[0]!;

  const owners = await input.database.query<
    Array<{
      id: string;
      streamSessionId: string;
      revoked: boolean;
      readerDigest: string | null;
      browserHostId: string | null;
      physicalHostId: string | null;
    }>
  >(
    `SELECT g.id,
            g.stream_session_id AS "streamSessionId",
            g.revoked_at IS NOT NULL AS revoked,
            to_jsonb(g)->>'browser_reader_sha256' AS "readerDigest",
            to_jsonb(g)->>'browser_host_id' AS "browserHostId",
            to_jsonb(g)->>'physical_host_id' AS "physicalHostId"
     FROM camera_worker_generation g
     WHERE g.camera_id = $1
       AND g.site_id = $2
       AND (g.is_current = true OR g.superseded_at IS NULL)
     LIMIT 2`,
    [cameraId, siteId],
  );

  if (owners.length === 0) {
    return { status: 'READY', host: fallbackHost };
  }
  if (owners.length !== 1) {
    input.logger.warn({
      event: 'browser_dispatch_ambiguous_owner_rows',
      siteId,
      cameraId,
    });
    return { status: 'FAIL_CLOSED' };
  }

  const owner = owners[0]!;
  if (
    !owner.readerDigest ||
    !/^[a-f0-9]{64}$/.test(owner.readerDigest) ||
    owner.physicalHostId !== null
  ) {
    input.logger.warn({
      event: 'browser_dispatch_non_browser_owner_refused',
      siteId,
      cameraId,
    });
    return { status: 'FAIL_CLOSED' };
  }

  const ownerHost = input.siteHosts.find((host) => host.id === owner.browserHostId);
  if (!ownerHost) {
    input.logger.warn({
      event: 'browser_dispatch_unknown_owner_host',
      siteId,
      cameraId,
      generationId: owner.id.toLowerCase(),
    });
    return { status: 'FAIL_CLOSED' };
  }

  try {
    await input.createHost(ownerHost.origin, input.serviceToken).stop(siteId, cameraId, owner.id);
  } catch {
    input.logger.warn({
      event: 'browser_dispatch_recovery_stop_unconfirmed',
      siteId,
      cameraId,
      hostId: ownerHost.id,
      generationId: owner.id.toLowerCase(),
    });
    return { status: 'FAIL_CLOSED' };
  }

  const revoke = input.revokeGeneration ?? revokeCameraWorkerGeneration;
  await revoke(input.database, cameraId, [cameraId], owner.id);
  await input.database.query(
    `UPDATE camera_browser_uplink_frame
     SET reader_secret_sha256 = NULL,
         reader_expires_at = NULL,
         reader_after_sequence = 0
     WHERE camera_id = $1
       AND site_id = $2
       AND lease_id = $3
       AND reader_secret_sha256 = $4`,
    [cameraId, siteId, owner.streamSessionId.toLowerCase(), owner.readerDigest],
  );

  const normalizedOwnerGenId = owner.id.toLowerCase();
  if (owner.streamSessionId.toLowerCase() === candidateLeaseId) {
    return {
      status: 'READY',
      host: ownerHost,
      initialRetiredGenerationId: normalizedOwnerGenId,
    };
  }
  return {
    status: 'READY',
    host: fallbackHost,
  };
}

export function createRemoteOwnedBrowserWorker(input: {
  siteId: string;
  cameraId: string;
  hostId: string;
  generationId: string;
  host: BrowserWorkerHostPort;
  logger: Pick<Logger, 'warn'>;
}): RemoteOwnedWorker {
  const siteId = input.siteId.toLowerCase();
  const cameraId = input.cameraId.toLowerCase();
  const hostId = input.hostId;
  const generationId = input.generationId.toLowerCase();

  let exitedFlag = false;
  let confirmedStopped = false;
  let resolveExited!: (result: { code: number | null; termination: 'EXITED' | 'FORCED' }) => void;
  const exited = new Promise<{ code: number | null; termination: 'EXITED' | 'FORCED' }>(
    (resolve) => {
      resolveExited = resolve;
    },
  );

  const markExited = () => {
    if (exitedFlag) return;
    exitedFlag = true;
    resolveExited({ code: 0, termination: 'EXITED' });
  };

  let inFlightStop: Promise<void> | undefined;

  return {
    siteId,
    cameraId,
    hostId,
    generationId,
    exited,
    markExited,
    isExited: () => exitedFlag,
    isConfirmedStopped: () => confirmedStopped,
    async pollStatus() {
      if (confirmedStopped) return 'STOPPED';
      try {
        const remote = await input.host.state(siteId, cameraId, generationId);
        return remote === 'RUNNING' ? 'RUNNING' : 'STOPPED';
      } catch {
        input.logger.warn({
          event: 'browser_worker_status_poll_failed',
          siteId,
          cameraId,
          hostId,
          generationId,
        });
        return 'UNKNOWN';
      }
    },
    async stop() {
      if (confirmedStopped) return;
      if (inFlightStop) return inFlightStop;
      const attempt = (async () => {
        try {
          await input.host.stop(siteId, cameraId, generationId);
          confirmedStopped = true;
          markExited();
        } catch {
          input.logger.warn({
            event: 'browser_worker_stop_unconfirmed',
            siteId,
            cameraId,
            hostId,
            generationId,
          });
          throw new BrowserWorkerOwnershipUncertainError();
        }
      })();
      inFlightStop = attempt;
      try {
        await attempt;
      } finally {
        if (inFlightStop === attempt) inFlightStop = undefined;
      }
    },
  };
}
