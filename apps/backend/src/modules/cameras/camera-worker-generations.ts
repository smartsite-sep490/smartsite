import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { IsNull, type DataSource, type EntityManager } from 'typeorm';
import { conflict, invalid, missing, uuid } from '../../common/configuration/commands.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { CameraEntity } from '../../database/entities/camera.entity.js';
import { CameraStatus } from '../../database/entities/enums.js';
import { CameraWorkerGenerationEntity } from '../../database/entities/camera-worker-generation.entity.js';
import { sealRetiredTrackedEpisodes } from '../safety/alerts/tracked-ppe-episode-projection.js';
import {
  CURRENT_BROWSER_CAPTURE_SQL,
  hasActiveBrowserUplinkLease,
} from './camera-source-ownership.js';

export const BROWSER_SESSION_GENERATION_MAX_MS = 8 * 60 * 60 * 1000;

/** Audit binding only; the trusted caller must validate host, Site and tested receipt. */
export interface PhysicalSourceAssignment {
  readonly hostId: string;
  readonly sourceKind: 'LIVE';
  readonly sourceRevision: number;
  readonly probeReceiptId: string;
  readonly activationCommandId: string;
}

function physicalAssignment(value: PhysicalSourceAssignment): PhysicalSourceAssignment {
  if (
    !value ||
    typeof value.hostId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(value.hostId) ||
    value.sourceKind !== 'LIVE' ||
    !Number.isSafeInteger(value.sourceRevision) ||
    value.sourceRevision < 1
  )
    invalid('Invalid physical source assignment');
  return Object.freeze({
    hostId: value.hostId,
    sourceKind: value.sourceKind,
    sourceRevision: value.sourceRevision,
    probeReceiptId: uuid(value.probeReceiptId).toLowerCase(),
    activationCommandId: uuid(value.activationCommandId).toLowerCase(),
  });
}

export interface AcceptedWorkerConfiguration {
  readonly configurationVersion: number;
  readonly viewRevision: number;
  readonly bundleSha256: string;
  readonly streamSessionId: string;
}

function acceptedConfiguration(value: unknown): AcceptedWorkerConfiguration {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid('Invalid accepted camera configuration');
  const fields = Object.getOwnPropertyDescriptors(value);
  const keys = ['configurationVersion', 'viewRevision', 'bundleSha256', 'streamSessionId'];
  if (
    Reflect.ownKeys(value).length !== keys.length ||
    keys.some((key) => !fields[key] || !Object.hasOwn(fields[key], 'value'))
  )
    invalid('Invalid accepted camera configuration');
  const configurationVersion = fields.configurationVersion!.value;
  const viewRevision = fields.viewRevision!.value;
  const bundleSha256 = fields.bundleSha256!.value;
  if (
    !Number.isSafeInteger(configurationVersion) ||
    configurationVersion < 1 ||
    !Number.isSafeInteger(viewRevision) ||
    viewRevision < 1 ||
    typeof bundleSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(bundleSha256)
  )
    invalid('Invalid accepted camera configuration');
  return Object.freeze({
    configurationVersion,
    viewRevision,
    bundleSha256,
    streamSessionId: uuid(fields.streamSessionId!.value).toLowerCase(),
  });
}

function allowedCamera(cameraId: string, allowedCameraIds: readonly string[]): string {
  const normalized = uuid(cameraId).toLowerCase();
  if (!allowedCameraIds.some((id) => id.toLowerCase() === normalized)) missing();
  return normalized;
}

async function lockCamera(manager: EntityManager, cameraId: string): Promise<CameraEntity> {
  const camera = await manager.getRepository(CameraEntity).findOne({
    where: { id: cameraId },
    lock: { mode: 'pessimistic_write' },
  });
  if (!camera) missing();
  return camera;
}

async function databaseTime(manager: EntityManager): Promise<Date> {
  // Transaction-start NOW can predate a lock wait and falsely extend an expired lease.
  const [{ now }] = await manager.query('SELECT clock_timestamp() AS now');
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new PublicHttpException(503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Worker generation time is unavailable',
    });
  return now;
}

export interface TrustedTrackedTransition {
  commandId: string;
  expectedGenerationId: string;
  reason:
    | 'CONFIGURATION_CHANGED'
    | 'VIEW_CHANGED'
    | 'PROFILE_CHANGED'
    | 'SOURCE_RESTART'
    | 'LEASE_RENEWED';
}

function transitionInput(input: TrustedTrackedTransition | undefined) {
  if (input === undefined) return undefined;
  if (
    !input ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== 3 ||
    !Object.hasOwn(input, 'commandId') ||
    !Object.hasOwn(input, 'expectedGenerationId') ||
    !Object.hasOwn(input, 'reason')
  )
    invalid('Invalid tracked source transition');
  const fields = Object.getOwnPropertyDescriptors(input);
  if (Object.values(fields).some((field) => !Object.hasOwn(field, 'value')))
    invalid('Invalid tracked source transition');
  const { commandId, expectedGenerationId, reason } = {
    commandId: fields.commandId!.value,
    expectedGenerationId: fields.expectedGenerationId!.value,
    reason: fields.reason!.value,
  };
  if (
    typeof reason !== 'string' ||
    ![
      'CONFIGURATION_CHANGED',
      'VIEW_CHANGED',
      'PROFILE_CHANGED',
      'SOURCE_RESTART',
      'LEASE_RENEWED',
    ].includes(reason)
  )
    invalid('Invalid tracked source transition');
  return {
    commandId: uuid(commandId).toLowerCase(),
    expectedGenerationId: uuid(expectedGenerationId).toLowerCase(),
    reason: reason as TrustedTrackedTransition['reason'],
  };
}

/** Camera lock is held. A server decision terminates continuity, never a business finding. */
async function transitionTrackedSource(
  manager: EntityManager,
  camera: CameraEntity,
  input: TrustedTrackedTransition,
  next: CameraWorkerGenerationEntity,
  now: Date,
) {
  const expected = await manager.query<
    Array<{ id: string; route: string | null; eligible: boolean }>
  >(
    `SELECT g.id,g.observation_route_mode AS route,
       (g.superseded_at IS NULL AND (g.is_current OR g.revoked_at IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM camera_worker_generation c
          WHERE c.camera_id=g.camera_id AND c.site_id=g.site_id AND c.is_current AND c.id<>g.id)) AS eligible
     FROM camera_worker_generation g WHERE g.id=$3 AND g.camera_id=$1 AND g.site_id=$2 FOR UPDATE OF g`,
    [camera.id, camera.siteId, input.expectedGenerationId],
  );
  if (expected.length !== 1 || !expected[0]!.eligible || expected[0]!.route !== 'EPISODE_TRACKED')
    conflict('Tracked source generation changed');
  const provenance = {
    schemaVersion: '1.0.0',
    kind: 'TRUSTED_GENERATION_TRANSITION',
    commandId: input.commandId,
    fromCurrentGenerationId: input.expectedGenerationId,
    supersedingGenerationId: next.id,
    supersedingStreamSessionId: next.streamSessionId,
    reason: input.reason,
    decidedAt: now.toISOString(),
  };
  // Classify all unfinished old scopes, including parts without a coordinator. Keep raw bytes,
  // original credentials/receipts, sealed results, source watermarks and business cases intact.
  await manager.query(
    `UPDATE ai_observation_event p SET tracking_frame_state=CASE
       WHEN p.tracking_frame_state='PART_STAGED' THEN 'PART_EXPIRED' ELSE 'REVIEW_ONLY' END,
       tracking_frame_result=CASE WHEN p.tracking_part_index=0 THEN
         jsonb_build_object('reason','TRUSTED_SOURCE_TRANSITION',
           'terminalizedAt',$3::text,'transition',$4::jsonb) ELSE NULL END
     WHERE p.resolved_camera_id=$1 AND p.tracking_site_id=$2
       AND p.tracking_frame_state IN ('PART_STAGED','PENDING_PARTS','PENDING_PREDECESSOR')
       AND NOT EXISTS (SELECT 1 FROM ai_observation_event c
         WHERE c.resolved_camera_id=p.resolved_camera_id
           AND c.tracking_generation_id=p.tracking_generation_id
           AND c.stream_session_id=p.stream_session_id AND c.tracking_frame_id=p.tracking_frame_id
           AND c.tracking_part_index=0 AND c.tracking_frame_state IN ('SEALED','REVIEW_ONLY'))`,
    [camera.id, camera.siteId, now.toISOString(), JSON.stringify(provenance)],
  );
  const retired = await manager.query<Array<{ segment_id: string }>>(
    `WITH retired AS (UPDATE ai_subject_segment SET state='RETIRED',retired_at=$3,
       retirement_reason='SOURCE_TRANSITION',retirement_event_id=NULL,
       retirement_provenance=$4::jsonb || jsonb_build_object('terminatedGenerationId',generation_id)
     WHERE camera_id=$1 AND site_id=$2 AND state='ACTIVE' RETURNING segment_id)
     SELECT segment_id FROM retired ORDER BY segment_id`,
    [camera.id, camera.siteId, now, JSON.stringify(provenance)],
  );
  await sealRetiredTrackedEpisodes(
    manager,
    camera.siteId,
    camera.id,
    retired.map((row) => row.segment_id),
  );
  await manager
    .getRepository(CameraWorkerGenerationEntity)
    .update(
      { id: input.expectedGenerationId, cameraId: camera.id, siteId: camera.siteId },
      { isCurrent: false, supersededAt: now },
    );
}

async function requireOrdinaryIssuance(manager: EntityManager, camera: CameraEntity) {
  // Legacy profiles do not install tracked storage. Do not query optional columns there.
  const [storage] = await manager.query<Array<{ installed: boolean }>>(
    "SELECT to_regclass(format('%I.ai_subject_segment',current_schema())) IS NOT NULL AS installed",
  );
  if (!storage)
    throw new PublicHttpException(503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Tracked source state is unavailable',
    });
  if (!storage.installed) return;
  const [state] = await manager.query<Array<{ fenced: boolean }>>(
    `SELECT EXISTS(SELECT 1 FROM camera_worker_generation WHERE camera_id=$1 AND site_id=$2
        AND observation_route_mode='EPISODE_TRACKED' AND superseded_at IS NULL)
      OR EXISTS(SELECT 1 FROM ai_subject_segment WHERE camera_id=$1 AND site_id=$2 AND state='ACTIVE')
      OR EXISTS(SELECT 1 FROM ai_observation_event p WHERE resolved_camera_id=$1 AND tracking_site_id=$2
        AND tracking_frame_state IN ('PART_STAGED','PENDING_PARTS','PENDING_PREDECESSOR')
        AND NOT EXISTS(SELECT 1 FROM ai_observation_event c
          WHERE c.resolved_camera_id=p.resolved_camera_id AND c.tracking_generation_id=p.tracking_generation_id
            AND c.stream_session_id=p.stream_session_id AND c.tracking_frame_id=p.tracking_frame_id
            AND c.tracking_part_index=0 AND c.tracking_frame_state IN ('SEALED','REVIEW_ONLY'))) AS fenced`,
    [camera.id, camera.siteId],
  );
  if (!state)
    throw new PublicHttpException(503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Tracked source state is unavailable',
    });
  if (state.fenced) conflict('Tracked source transition is required');
}

type GenerationDelivery = (
  credential: Readonly<{
    workerGenerationId: string;
    streamSessionId: string;
    secret: string;
    expiresAt: string;
  }>,
) => Promise<void>;

/** Internal operator command; never expose through shared-token or business-user enrollment. */
export async function provisionCameraWorkerGeneration(
  source: DataSource,
  cameraId: string,
  allowedCameraIds: readonly string[],
  leaseMs: number,
  deliver?: GenerationDelivery,
  requestedTransition?: TrustedTrackedTransition,
  expectedCurrentGenerationId?: string,
) {
  const transition = transitionInput(requestedTransition);
  const expectedCurrent =
    expectedCurrentGenerationId === undefined
      ? undefined
      : uuid(expectedCurrentGenerationId).toLowerCase();
  if (transition && expectedCurrent && transition.expectedGenerationId !== expectedCurrent)
    invalid('Generation owner conditions disagree');
  return issueGeneration(source, cameraId, allowedCameraIds, leaseMs, deliver, {
    transition,
    expectedCurrent,
  });
}

interface CaptureExpectation {
  configurationVersion: number;
  viewRevision: number | null;
  streamSessionId: string;
}
/** Trusted supervisor only: select the renewal lane under the same Camera lock as ownership. */
export async function renewCameraWorkerGeneration(
  source: DataSource,
  cameraId: string,
  allowedCameraIds: readonly string[],
  leaseMs: number,
  deliver: GenerationDelivery | undefined,
  expectedGenerationId: string,
  commandId: string,
  configuration?: AcceptedWorkerConfiguration,
  assignment?: PhysicalSourceAssignment,
  capture?: CaptureExpectation,
) {
  // Snapshot caller-owned conditions before transaction/lock acquisition awaits I/O.
  const expectedConfiguration =
    configuration === undefined ? undefined : acceptedConfiguration(configuration);
  return issueGeneration(source, cameraId, allowedCameraIds, leaseMs, deliver, {
    expectedCurrent: uuid(expectedGenerationId).toLowerCase(),
    renewalCommandId: uuid(commandId).toLowerCase(),
    expectedConfiguration,
    capture: capture ? { ...capture } : undefined,
    physicalSource: assignment === undefined ? undefined : physicalAssignment(assignment),
  });
}

/** A new supervisor cannot silently displace or recover an existing owner. */
export async function bootstrapCameraWorkerGeneration(
  source: DataSource,
  cameraId: string,
  allowedCameraIds: readonly string[],
  leaseMs: number,
  deliver?: GenerationDelivery,
  assignment?: PhysicalSourceAssignment,
) {
  return issueGeneration(source, cameraId, allowedCameraIds, leaseMs, deliver, {
    physicalSource: assignment === undefined ? undefined : physicalAssignment(assignment),
    requireUnowned: true,
  });
}

/** Audit binding only; when hostId is set, the trusted caller must validate host and Site scope. */
export interface BrowserGenerationGrant {
  readonly siteId: string;
  readonly leaseId: string;
  readonly readerSecret: string;
  readonly previousGenerationId?: string;
  readonly hostId?: string;
}

/** Trusted supervisor bootstrap or source transition to a new browser lease. */
export async function bootstrapBrowserWorkerGeneration(
  source: DataSource,
  cameraId: string,
  allowedCameraIds: readonly string[],
  leaseMs: number,
  grant: BrowserGenerationGrant,
  deliver?: GenerationDelivery,
) {
  if (!grant || typeof grant !== 'object' || Array.isArray(grant))
    invalid('Invalid browser reader grant');
  const fields = Object.getOwnPropertyDescriptors(grant);
  for (const key of [
    'siteId',
    'leaseId',
    'readerSecret',
    'previousGenerationId',
    'hostId',
  ] as const) {
    const descriptor = fields[key];
    if (descriptor && !Object.hasOwn(descriptor, 'value')) invalid('Invalid browser reader grant');
  }
  const siteIdInput = fields.siteId?.value;
  const leaseIdInput = fields.leaseId?.value;
  const readerSecret = fields.readerSecret?.value;
  const previousGenerationInput = fields.previousGenerationId?.value;
  const hostIdInput = fields.hostId?.value;
  if (typeof readerSecret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(readerSecret))
    invalid('Invalid browser reader grant');
  if (
    hostIdInput !== undefined &&
    (typeof hostIdInput !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(hostIdInput))
  )
    invalid('Invalid browser reader grant');
  return issueGeneration(source, cameraId, allowedCameraIds, leaseMs, deliver, {
    requireUnowned: true,
    browserGrant: {
      siteId: uuid(siteIdInput as string).toLowerCase(),
      leaseId: uuid(leaseIdInput as string).toLowerCase(),
      readerDigest: createHash('sha256').update(readerSecret).digest('hex'),
      previousGenerationId:
        previousGenerationInput === undefined
          ? undefined
          : uuid(previousGenerationInput as string).toLowerCase(),
      ...(hostIdInput !== undefined ? { hostId: hostIdInput } : {}),
    },
  });
}

async function issueGeneration(
  source: DataSource,
  cameraId: string,
  allowedCameraIds: readonly string[],
  leaseMs: number,
  deliver: GenerationDelivery | undefined,
  condition: {
    transition?: TrustedTrackedTransition;
    expectedCurrent?: string;
    renewalCommandId?: string;
    requireUnowned?: true;
    expectedConfiguration?: AcceptedWorkerConfiguration;
    capture?: CaptureExpectation;
    browserGrant?: {
      siteId: string;
      leaseId: string;
      readerDigest: string;
      previousGenerationId?: string;
      hostId?: string;
    };
    physicalSource?: PhysicalSourceAssignment;
  },
) {
  let { transition } = condition;
  const { expectedCurrent, renewalCommandId, requireUnowned, expectedConfiguration, browserGrant } =
    condition;
  if (browserGrant && condition.physicalSource) invalid('Ambiguous worker source assignment');
  cameraId = allowedCamera(cameraId, allowedCameraIds);
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 86400000) invalid();
  return source.transaction(async (manager) => {
    const camera = await lockCamera(manager, cameraId);
    if (camera.type === 'GATE') conflict('Gate Cameras cannot run monitoring workers');
    if (camera.status !== CameraStatus.ACTIVE) conflict('Camera is inactive');
    if (!browserGrant && (await hasActiveBrowserUplinkLease(manager, camera.siteId, camera.id))) {
      conflict('Camera has an active browser uplink session');
    }
    if (condition.capture) {
      const pin = condition.capture;
      const source = condition.physicalSource;
      if (
        !source ||
        !expectedCurrent ||
        expectedConfiguration ||
        camera.configurationVersion !== pin.configurationVersion
      )
        return conflict('Capture source changed');
      const matches = await manager.query(
        `SELECT 1 FROM camera_worker_generation g
 LEFT JOIN camera_view_revision v ON v.camera_id=g.camera_id AND v.site_id=g.site_id AND v.is_current
 WHERE g.id=$1 AND g.camera_id=$2 AND g.site_id=$3 AND g.stream_session_id=$4
 AND g.is_current AND g.revoked_at IS NULL AND g.superseded_at IS NULL
 AND g.issued_at<=clock_timestamp() AND g.expires_at>clock_timestamp()
 AND g.observation_route_mode IS NULL AND g.physical_host_id=$5 AND g.physical_source_kind='LIVE'
 AND g.physical_source_revision=$6 AND g.physical_probe_receipt_id=$7
 AND g.physical_activation_command_id IS NOT NULL AND g.browser_reader_sha256 IS NULL AND g.browser_host_id IS NULL
 AND v.revision IS NOT DISTINCT FROM $8 AND (v.revision IS NULL OR v.source_kind='LIVE')
 AND NOT EXISTS(SELECT 1 FROM camera_configuration_bundle b WHERE b.camera_id=g.camera_id AND b.view_revision=v.revision)
 FOR UPDATE OF g`,
        [
          expectedCurrent,
          cameraId,
          camera.siteId,
          pin.streamSessionId,
          source.hostId,
          source.sourceRevision,
          source.probeReceiptId,
          pin.viewRevision,
        ],
      );
      if (matches.length !== 1) conflict('Camera capture owner changed');
    }
    if (expectedConfiguration) {
      if (camera.configurationVersion !== expectedConfiguration.configurationVersion)
        conflict('Accepted camera configuration changed');
      const [bundle] = await manager.query<Array<{ matches: boolean }>>(
        `SELECT EXISTS(SELECT 1 FROM camera_configuration_bundle b
         JOIN camera_view_revision v ON v.camera_id=b.camera_id AND v.site_id=b.site_id
           AND v.revision=b.view_revision AND v.is_current
         WHERE b.camera_id=$1 AND b.site_id=$2 AND b.configuration_version=$3
           AND b.view_revision=$4 AND b.bundle_sha256=$5) AS matches`,
        [
          camera.id,
          camera.siteId,
          expectedConfiguration.configurationVersion,
          expectedConfiguration.viewRevision,
          expectedConfiguration.bundleSha256,
        ],
      );
      if (bundle?.matches !== true) conflict('Accepted camera configuration changed');
    }
    let previousBrowserGenerationId: string | undefined;
    if (requireUnowned && browserGrant) {
      const owners = await manager.query<
        Array<{
          id: string;
          streamSessionId: string;
          readerDigest: string | null;
          browserHostId: string | null;
          revoked: boolean;
          route: string | null;
        }>
      >(
        `SELECT g.id, g.stream_session_id AS "streamSessionId",
           g.browser_reader_sha256 AS "readerDigest",
           to_jsonb(g)->>'browser_host_id' AS "browserHostId",
           g.revoked_at IS NOT NULL AS revoked,
           to_jsonb(g)->>'observation_route_mode' AS route
         FROM camera_worker_generation g
         WHERE g.camera_id=$1 AND g.site_id=$2
           AND (g.is_current OR g.superseded_at IS NULL)
         LIMIT 2 FOR UPDATE OF g`,
        [cameraId, camera.siteId],
      );
      const owner = owners[0];
      if (browserGrant.previousGenerationId !== undefined) {
        if (
          owners.length !== 1 ||
          owner?.id !== browserGrant.previousGenerationId ||
          !owner.readerDigest ||
          (owner.browserHostId ?? null) !== (browserGrant.hostId ?? null) ||
          owner.readerDigest === browserGrant.readerDigest ||
          owner.streamSessionId !== browserGrant.leaseId ||
          !owner.revoked
        )
          conflict('Browser worker recovery owner is not retired');
      } else if (
        owner &&
        (owners.length !== 1 ||
          !owner.readerDigest ||
          owner.streamSessionId === browserGrant.leaseId)
      ) {
        conflict('Worker ownership requires operator reconciliation');
      }
      if (owner) {
        if (owner.route === 'EPISODE_TRACKED') {
          transition = {
            commandId: randomUUID(),
            expectedGenerationId: owner.id,
            reason: 'SOURCE_RESTART',
          };
        } else {
          if (owner.route !== null && owner.route !== 'LEGACY')
            conflict('Worker generation route is unavailable');
          previousBrowserGenerationId = owner.id;
        }
      }
    } else if (requireUnowned) {
      const existing = await manager.getRepository(CameraWorkerGenerationEntity).findOne({
        where: [
          { cameraId, siteId: camera.siteId, isCurrent: true },
          { cameraId, siteId: camera.siteId, supersededAt: IsNull() },
        ],
        lock: { mode: 'pessimistic_write' },
      });
      if (existing) conflict('Worker ownership requires operator reconciliation');
    }
    if (expectedCurrent) {
      const current = await manager.getRepository(CameraWorkerGenerationEntity).findOne({
        where: { id: expectedCurrent, cameraId, siteId: camera.siteId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current?.isCurrent || current.revokedAt || current.supersededAt)
        conflict('Worker generation is no longer current');
      if (
        expectedConfiguration &&
        current.streamSessionId !== expectedConfiguration.streamSessionId
      )
        conflict('Worker session changed');
    }
    if (renewalCommandId) {
      const [physical] = await manager.query<Array<{ assigned: boolean }>>(
        "SELECT (to_jsonb(g)->>'physical_host_id') IS NOT NULL AS assigned FROM camera_worker_generation g WHERE g.id=$1 AND g.camera_id=$2 AND g.site_id=$3",
        [expectedCurrent, camera.id, camera.siteId],
      );
      if (physical?.assigned && !condition.physicalSource)
        conflict('Physical assignment must be explicitly renewed');
      if (
        condition.physicalSource &&
        condition.physicalSource.activationCommandId !== renewalCommandId
      )
        conflict('Physical assignment activation command changed');
      const [owner] = await manager.query<Array<{ route: string | null }>>(
        "SELECT to_jsonb(g)->>'observation_route_mode' AS route FROM camera_worker_generation g WHERE g.id=$1 AND g.camera_id=$2 AND g.site_id=$3",
        [expectedCurrent, camera.id, camera.siteId],
      );
      if (!owner || (owner.route !== null && !['LEGACY', 'EPISODE_TRACKED'].includes(owner.route)))
        conflict('Worker generation route is unavailable');
      if (owner.route === 'EPISODE_TRACKED')
        transition = {
          commandId: renewalCommandId,
          expectedGenerationId: expectedCurrent!,
          reason: expectedConfiguration ? 'CONFIGURATION_CHANGED' : 'SOURCE_RESTART',
        };
    }
    if (!transition) await requireOrdinaryIssuance(manager, camera);
    const now = await databaseTime(manager);
    let expiresAt = new Date(now.getTime() + leaseMs);
    if (browserGrant) {
      if (camera.siteId !== browserGrant.siteId) missing();
      const [claim] = await manager.query<Array<{ leaseId: string; ownerExpiresAt: Date }>>(
        `SELECT f.lease_id AS "leaseId",
           (SELECT s.expires_at FROM auth_session s
            WHERE s.id=f.owner_auth_session_id AND s.user_id=f.owner_user_id
              AND s.revoked_at IS NULL AND s.expires_at>$3) AS "ownerExpiresAt"
         ${CURRENT_BROWSER_CAPTURE_SQL}
         AND f.lease_id = $4 AND f.reader_secret_sha256 = $5 AND f.reader_expires_at > $3
         AND (NOT $6::boolean OR f.reader_after_sequence > 0)
         FOR UPDATE OF f`,
        [
          camera.id,
          camera.siteId,
          now,
          browserGrant.leaseId,
          browserGrant.readerDigest,
          browserGrant.previousGenerationId !== undefined,
        ],
      );
      if (!claim) conflict('Browser reader grant is not current');
      if (
        !(claim.ownerExpiresAt instanceof Date) ||
        !Number.isFinite(claim.ownerExpiresAt.getTime())
      )
        conflict('Browser owner session deadline is unavailable');
      expiresAt = new Date(
        Math.min(
          expiresAt.getTime(),
          now.getTime() + BROWSER_SESSION_GENERATION_MAX_MS,
          claim.ownerExpiresAt.getTime(),
        ),
      );
      if (expiresAt.getTime() - now.getTime() < 1000) conflict('Browser owner session is expiring');
    }
    const generations = manager.getRepository(CameraWorkerGenerationEntity);
    const secret = randomBytes(32).toString('base64url');
    const generation = generations.create({
      id: randomUUID(),
      cameraId,
      siteId: camera.siteId,
      streamSessionId: browserGrant?.leaseId ?? randomUUID(),
      credentialSha256: createHash('sha256').update(secret).digest('hex'),
      isCurrent: true,
      issuedAt: now,
      expiresAt,
      supersededAt: null,
      revokedAt: null,
    });
    if (transition) await transitionTrackedSource(manager, camera, transition, generation, now);
    if (previousBrowserGenerationId)
      await generations.update(
        { id: previousBrowserGenerationId, cameraId, siteId: camera.siteId },
        { isCurrent: false, supersededAt: now },
      );
    await generations.update(
      { cameraId, isCurrent: true },
      { isCurrent: false, supersededAt: now },
    );
    if (browserGrant) {
      if (browserGrant.hostId !== undefined) {
        await manager.query(
          `INSERT INTO camera_worker_generation
            (id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,
             superseded_at,revoked_at,browser_reader_sha256,browser_host_id)
           VALUES ($1,$2,$3,$4,$5,true,$6,$7,NULL,NULL,$8,$9)`,
          [
            generation.id,
            cameraId,
            generation.siteId,
            generation.streamSessionId,
            generation.credentialSha256,
            generation.issuedAt,
            generation.expiresAt,
            browserGrant.readerDigest,
            browserGrant.hostId,
          ],
        );
      } else {
        await manager.query(
          `INSERT INTO camera_worker_generation
            (id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,
             superseded_at,revoked_at,browser_reader_sha256)
           VALUES ($1,$2,$3,$4,$5,true,$6,$7,NULL,NULL,$8)`,
          [
            generation.id,
            cameraId,
            generation.siteId,
            generation.streamSessionId,
            generation.credentialSha256,
            generation.issuedAt,
            generation.expiresAt,
            browserGrant.readerDigest,
          ],
        );
      }
    } else if (condition.physicalSource) {
      const assignment = condition.physicalSource;
      await manager.query(
        `INSERT INTO camera_worker_generation(id,camera_id,site_id,stream_session_id,credential_sha256,
          is_current,issued_at,expires_at,superseded_at,revoked_at,physical_host_id,physical_source_kind,
          physical_source_revision,physical_probe_receipt_id,physical_activation_command_id)
         VALUES($1,$2,$3,$4,$5,true,$6,$7,NULL,NULL,$8,$9,$10,$11,$12)`,
        [
          generation.id,
          cameraId,
          camera.siteId,
          generation.streamSessionId,
          generation.credentialSha256,
          now,
          generation.expiresAt,
          assignment.hostId,
          assignment.sourceKind,
          assignment.sourceRevision,
          assignment.probeReceiptId,
          assignment.activationCommandId,
        ],
      );
    } else await generations.insert(generation);
    const credential = {
      workerGenerationId: generation.id,
      streamSessionId: generation.streamSessionId,
      secret,
      expiresAt: generation.expiresAt.toISOString(),
    };
    // Bounded local delivery must finish before commit; failure preserves the previous generation.
    await deliver?.(credential);
    return credential;
  });
}

/** A repeated revocation preserves its original timestamp and never reactivates a generation. */
export async function revokeCameraWorkerGeneration(
  source: DataSource,
  cameraId: string,
  allowedCameraIds: readonly string[],
  generationId: string,
): Promise<void> {
  cameraId = allowedCamera(cameraId, allowedCameraIds);
  generationId = uuid(generationId).toLowerCase();
  await source.transaction(async (manager) => {
    const camera = await lockCamera(manager, cameraId);
    const generations = manager.getRepository(CameraWorkerGenerationEntity);
    const generation = await generations.findOneBy({
      id: generationId,
      cameraId,
      siteId: camera.siteId,
    });
    if (!generation) missing();
    if (generation.revokedAt) return;
    const now = await databaseTime(manager);
    await generations.update({ id: generationId }, { isCurrent: false, revokedAt: now });
  });
}
