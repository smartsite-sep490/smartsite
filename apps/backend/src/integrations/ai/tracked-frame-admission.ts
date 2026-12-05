import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { parseAuthorityInstantNanoseconds } from '../../modules/zones/main-authority-capture-time.js';
import { inspectTrackedFrameParts } from './tracked-frame-parts.js';
import { lockTrackedFrameAfterCamera } from './tracked-frame-storage.js';
import {
  isStoredTrackedPayloadValid,
  TrackedPartAuthenticator,
} from './tracked-part-authentication.js';
import {
  planTrackedHeads,
  type TrackedHeadPlan,
  type TrackedHeadPolicy,
  type TrackedHeadSnapshot,
  type TrackedPredecessorSnapshot,
} from './tracked-head-plan.js';

export interface TrackedFrameKey {
  cameraId: string;
  generationId: string;
  streamSessionId: string;
  frameId: string;
}
export interface StoredTrackedPartReceipt {
  readonly kind: 'RAW_STORED';
  readonly eventId: string;
  readonly payloadHash: string;
  readonly bindingHash: string;
}
export type TrackedRecoveryScope = Omit<TrackedFrameKey, 'frameId'>;
type Bound = Awaited<ReturnType<TrackedPartAuthenticator['authenticate']>>;
type Ready = Extract<TrackedHeadPlan, { kind: 'READY' }>;
export interface TrackedProjectionFrame {
  scope: Bound;
  parts: readonly Bound[];
  plan: Ready;
  coordinatorEventId: string;
}
const activeProjections = new WeakMap<TrackedProjectionFrame, EntityManager>();

/** Only the actual admission callback owns this transaction-bound projection capability. */
export function isTrackedProjectionTransaction(
  manager: EntityManager,
  frame: TrackedProjectionFrame,
) {
  return activeProjections.get(frame) === manager;
}
export interface TrackedProjectionPort {
  /** Must use this transaction manager. Required even for a healthy/empty frame; never defaults to legacy delivery. */
  project(manager: EntityManager, frame: TrackedProjectionFrame): Promise<void>;
}
interface RawRow {
  routeMode: string | null;
  routeEpoch: string | null;
  eventId: string;
  payloadHash: string;
  rawPayload: unknown;
  scopeSha256: string;
  frameState: string;
  partIndex: number;
  pendingUntil: Date;
  frameResult: Record<string, unknown> | null;
  admissionContext: { context: unknown; bindingHash: string; classification: string } | null;
}
interface Payload {
  eventId: string;
  capturedAt: string;
  observations: Array<{ type: string }>;
  continuity: {
    profileSha256: string;
    subjects: Array<{ personObservationIndex: number; segmentId: string }>;
    retiredSegments: Array<{ segmentId: string; reason: string }>;
  };
}
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
function unavailable(): never {
  throw new PublicHttpException(503, {
    code: 'AI_INGESTION_UNAVAILABLE',
    message: 'Tracked frame admission is unavailable',
  });
}
function instant(raw: string): bigint | null {
  return parseAuthorityInstantNanoseconds(raw.replace('t', 'T').replace('z', 'Z'));
}

/** Unregistered prototype. No public intake/scheduler/profile qualification is installed by this class. */
export class TrackedFrameAdmission {
  private readonly policy: TrackedHeadPolicy & { readonly maxSegmentRows: number };
  constructor(
    private readonly authenticator: TrackedPartAuthenticator,
    policy: TrackedHeadPolicy & { readonly maxSegmentRows: number },
    private readonly projector: TrackedProjectionPort,
  ) {
    if (
      !projector ||
      typeof projector.project !== 'function' ||
      !Number.isSafeInteger(policy.maxSegmentRows) ||
      policy.maxSegmentRows < 1 ||
      policy.firstFramePolicy !== 'FIRST_COMMITTED_CAPTURE' ||
      !Number.isSafeInteger(policy.maxCaptureGapMs) ||
      policy.maxCaptureGapMs < 0 ||
      !/^[1-9][0-9]{0,19}$/.test(policy.maxSourceSequenceGap) ||
      BigInt(policy.maxSourceSequenceGap) > 18446744073709551615n
    )
      throw new Error('Explicit server projection and tracking policy required');
    this.policy = Object.freeze({ ...policy });
  }

  process(source: DataSource, key: TrackedFrameKey, secret: string) {
    if (!Object.values(key).every((value) => uuid.test(value)))
      throw new Error('Invalid stored frame key');
    return source.transaction((manager) => this.processInTransaction(manager, key, { secret }));
  }

  /** Existing admission, bounded for a producer command while request CPU is allocated. */
  processRequest(source: DataSource, key: TrackedFrameKey, secret: string) {
    if (!Object.values(key).every((value) => uuid.test(value)))
      throw new Error('Invalid stored frame key');
    return source.transaction(async (manager) => {
      await manager.query("SET LOCAL lock_timeout='1500ms'");
      await manager.query("SET LOCAL statement_timeout='1800ms'");
      return this.processInTransaction(manager, key, { secret, allowMissing: true });
    });
  }

  /**
   * Resolve the frame key exclusively from an authenticated persisted raw-part receipt and run
   * bounded request admission under the standard camera -> frame lock order and repeated auth.
   */
  processStoredReceipt(source: DataSource, receipt: StoredTrackedPartReceipt, secret: string) {
    if (
      receipt.kind !== 'RAW_STORED' ||
      !uuid.test(receipt.eventId) ||
      !sha256.test(receipt.payloadHash) ||
      !sha256.test(receipt.bindingHash)
    )
      throw new Error('Invalid stored raw-part receipt');
    return source.transaction(async (manager) => {
      await manager.query("SET LOCAL lock_timeout='1500ms'");
      await manager.query("SET LOCAL statement_timeout='1800ms'");
      // Read-only PK lookup before acquiring camera lock so the camera -> frame lock hierarchy holds.
      const [row] = await manager.query<
        Array<{
          cameraId: string;
          generationId: string;
          streamSessionId: string;
          frameId: string;
          payloadHash: string;
          bindingHash: string | null;
          routeMode: string | null;
        }>
      >(
        `SELECT resolved_camera_id AS "cameraId",tracking_generation_id AS "generationId",
          stream_session_id AS "streamSessionId",tracking_frame_id AS "frameId",
          payload_hash AS "payloadHash",admission_context->>'bindingHash' AS "bindingHash",
          safety_route_mode AS "routeMode"
        FROM ai_observation_event
        WHERE event_id=$1 AND tracking_scope_sha256 IS NOT NULL`,
        [receipt.eventId],
      );
      if (
        !row ||
        row.routeMode !== 'EPISODE_TRACKED' ||
        row.payloadHash !== receipt.payloadHash ||
        row.bindingHash !== receipt.bindingHash
      )
        unavailable();
      const key: TrackedFrameKey = {
        cameraId: row.cameraId.toLowerCase(),
        generationId: row.generationId.toLowerCase(),
        streamSessionId: row.streamSessionId.toLowerCase(),
        frameId: row.frameId.toLowerCase(),
      };
      if (!Object.values(key).every((value) => uuid.test(value))) unavailable();
      const outcome = await this.processInTransaction(manager, key, { secret, allowMissing: true });
      return { key, outcome };
    });
  }

  /** Read the persisted seal for a live producer without advancing frame state. */
  async readSealed(source: DataSource, key: TrackedFrameKey, secret: string) {
    if (!Object.values(key).every((value) => uuid.test(value)))
      throw new Error('Invalid stored frame key');
    try {
      const outcome = await source.transaction((manager) =>
        this.processInTransaction(manager, key, { secret, readOnly: true }),
      );
      return outcome.kind === 'SEALED' ? outcome.result : null;
    } catch (error) {
      // Keep missing and unauthorized frames indistinguishable to callers.
      if (error instanceof PublicHttpException && error.getStatus() === 401) return null;
      throw error;
    }
  }

  /** Resolve the active tracked source from durable state, for a server-selected camera. */
  async readCurrentScope(
    source: DataSource,
    cameraId: string,
  ): Promise<TrackedRecoveryScope | undefined> {
    if (!uuid.test(cameraId)) throw new Error('Invalid tracked frame recovery scope');
    const [scope] = await source.query<TrackedRecoveryScope[]>(
      `SELECT g.camera_id AS "cameraId",g.id AS "generationId",g.stream_session_id AS "streamSessionId"
      FROM camera_worker_generation g
      JOIN camera c ON c.id=g.camera_id AND c.site_id=g.site_id
      WHERE g.camera_id=$1 AND g.is_current AND g.revoked_at IS NULL AND g.superseded_at IS NULL
        AND g.issued_at<=statement_timestamp() AND g.expires_at>statement_timestamp()
        AND g.observation_route_mode='EPISODE_TRACKED' AND c.status='ACTIVE'`,
      [cameraId],
    );
    return scope;
  }

  async recoverCurrent(
    source: DataSource,
    cameraId: string,
    limit: number,
    signal?: AbortSignal,
    requestBound = false,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('Invalid tracked frame recovery scope');
    const scope = await this.readCurrentScope(source, cameraId);
    return scope && !signal?.aborted
      ? this.recoverPending(source, scope, limit, signal, requestBound)
      : [];
  }

  /** Server-owned batch for an issued generation/session, including after restart. */
  async recoverPending(
    source: DataSource,
    scope: TrackedRecoveryScope,
    limit: number,
    signal?: AbortSignal,
    requestBound = false,
  ) {
    const { cameraId, generationId, streamSessionId } = scope;
    const sourceKey = [cameraId, generationId, streamSessionId];
    if (sourceKey.some((id) => !uuid.test(id)) || !Number.isSafeInteger(limit) || limit < 1)
      throw new Error('Invalid tracked frame recovery scope');

    const candidates = await source.query<Array<{ frameId: string }>>(
      `SELECT tracking_frame_id AS "frameId" FROM ai_observation_event
      WHERE resolved_camera_id=$1 AND tracking_generation_id=$2 AND stream_session_id=$3
        AND tracking_part_index=0 AND tracking_frame_state IN ('PENDING_PARTS','PENDING_PREDECESSOR')
      ORDER BY tracking_source_sequence,event_id LIMIT $4`,
      [...sourceKey, limit],
    );
    const recovered = [];
    for (const { frameId } of candidates) {
      if (signal?.aborted) break;
      // Admission rechecks every candidate under its original camera/frame locks.
      const key = { cameraId, generationId, streamSessionId, frameId };
      const result = await source.transaction(async (manager) => {
        if (requestBound) {
          await manager.query("SET LOCAL lock_timeout='1500ms'");
          await manager.query("SET LOCAL statement_timeout='1800ms'");
        }
        return this.processInTransaction(manager, key, 'stored');
      });
      recovered.push(
        result.kind === 'PENDING_PREDECESSOR'
          ? { frameId, kind: result.kind, reason: result.reason }
          : { frameId, kind: result.kind },
      );
    }
    return recovered;
  }

  /** Re-evaluate only the candidate using the usual camera and frame transaction locks. */
  async recheckSourceGap(source: DataSource, key: TrackedFrameKey): Promise<boolean> {
    if (!Object.values(key).every((value) => uuid.test(value)))
      throw new Error('Invalid stored frame key');
    const result = await source.transaction((manager) =>
      this.processInTransaction(manager, key, 'stored'),
    );
    return result.kind === 'PENDING_PREDECESSOR' && result.reason === 'SOURCE_GAP';
  }

  private async processInTransaction(
    manager: EntityManager,
    key: TrackedFrameKey,
    authentication: { secret: string; readOnly?: true; allowMissing?: true } | 'stored',
  ) {
    const cameras = await manager.query('SELECT id FROM camera WHERE id=$1 FOR UPDATE', [
      key.cameraId,
    ]);
    const readOnly = authentication !== 'stored' && authentication.readOnly === true;
    if (!cameras.length) {
      if (readOnly || (authentication !== 'stored' && authentication.allowMissing))
        return { kind: 'NOT_FOUND' as const };
      unavailable();
    }
    const sourceKey = [key.cameraId, key.generationId, key.streamSessionId];
    const [header] = await manager.query<Array<{ sequence: string }>>(
      `SELECT tracking_source_sequence::text AS sequence FROM ai_observation_event
      WHERE resolved_camera_id=$1 AND tracking_generation_id=$2 AND stream_session_id=$3
        AND tracking_scope_sha256 IS NOT NULL AND tracking_frame_id=$4 ORDER BY tracking_part_index LIMIT 1`,
      [...sourceKey, key.frameId],
    );
    if (!header) return { kind: 'NOT_FOUND' as const };
    await lockTrackedFrameAfterCamera(manager, sourceKey, key.frameId, header.sequence);
    const rows = await manager.query<RawRow[]>(
      `SELECT event_id AS "eventId",payload_hash AS "payloadHash",raw_payload AS "rawPayload",
      admission_context AS "admissionContext",tracking_scope_sha256 AS "scopeSha256",tracking_frame_state AS "frameState",
      tracking_part_index AS "partIndex",tracking_pending_until AS "pendingUntil",tracking_frame_result AS "frameResult",
      safety_route_mode AS "routeMode",safety_route_epoch AS "routeEpoch"
      FROM ai_observation_event
      WHERE resolved_camera_id=$1 AND tracking_generation_id=$2 AND stream_session_id=$3
        AND tracking_scope_sha256 IS NOT NULL AND tracking_frame_id=$4
      ORDER BY tracking_part_index LIMIT 1025 FOR UPDATE`,
      [...sourceKey, key.frameId],
    );
    if (!rows.length || rows.length > 1024) unavailable();
    const parts: Bound[] = [];
    for (const row of rows) {
      if (!row.admissionContext) unavailable();
      const context = row.admissionContext.context;
      const bound =
        authentication === 'stored'
          ? await this.authenticator.recheckStored(manager, row.rawPayload, context, row.eventId)
          : await this.authenticator.authenticateStored(
              manager,
              row.rawPayload,
              context,
              row.eventId,
              authentication.secret,
            );
      if (
        bound.payloadHash !== row.payloadHash ||
        row.routeMode !== 'EPISODE_TRACKED' ||
        row.routeEpoch !== bound.routeEpoch ||
        bound.bindingHash !== row.admissionContext.bindingHash ||
        bound.scopeSha256 !== row.scopeSha256 ||
        bound.cameraId !== key.cameraId ||
        bound.context.workerGenerationId !== key.generationId ||
        bound.context.streamSessionId !== key.streamSessionId
      )
        unavailable();
      parts.push(bound);
    }
    const coordinator = rows.find((row) => row.partIndex === 0);
    if (
      readOnly &&
      (coordinator?.frameState !== 'SEALED' ||
        parts.some((part) => part.classification !== 'LIVE') ||
        rows.some((row) => row.admissionContext?.classification !== 'LIVE'))
    )
      return { kind: 'NOT_FOUND' as const };
    if (coordinator?.frameState === 'SEALED') {
      if (coordinator.frameResult?.kind !== 'ADMITTED_TRACKED_FRAME') unavailable();
      return { kind: 'SEALED' as const, result: coordinator.frameResult };
    }
    if (coordinator?.frameState === 'REVIEW_ONLY')
      return {
        kind: 'REVIEW_ONLY' as const,
        reason: String(coordinator.frameResult?.reason ?? 'TERMINAL_REVIEW'),
      };
    const [clock] = await manager.query<Array<{ now: Date }>>('SELECT clock_timestamp() AS now');
    if (!clock || !(clock.now instanceof Date) || !Number.isFinite(clock.now.getTime()))
      unavailable();
    const now = clock.now;
    const review = async (reason: string) => {
      if (coordinator)
        await manager.query(
          `UPDATE ai_observation_event SET tracking_frame_state='REVIEW_ONLY',tracking_frame_result=$2 WHERE event_id=$1`,
          [coordinator.eventId, { reason, terminalizedAt: now.toISOString() }],
        );
      await manager.query(
        `UPDATE ai_observation_event SET tracking_frame_state='PART_EXPIRED' WHERE resolved_camera_id=$1 AND tracking_generation_id=$2
        AND stream_session_id=$3 AND tracking_frame_id=$4 AND tracking_frame_state='PART_STAGED'`,
        [...sourceKey, key.frameId],
      );
      return { kind: 'REVIEW_ONLY' as const, reason };
    };
    if (
      parts.some((part) => part.classification !== 'LIVE') ||
      rows.some((row) => row.admissionContext?.classification !== 'LIVE')
    )
      return review('SOURCE_REVIEW_ONLY');
    if (rows.some((row) => row.frameState === 'PART_EXPIRED' || row.pendingUntil <= now))
      return review(
        coordinator?.frameState === 'PENDING_PREDECESSOR' ? 'PREDECESSOR_EXPIRED' : 'PARTS_EXPIRED',
      );
    const frame = inspectTrackedFrameParts(rows);
    if (frame.kind === 'REVIEW_ONLY') return review(frame.reason);
    if (frame.kind === 'PENDING_PARTS' || !coordinator) return { kind: 'PENDING_PARTS' as const };
    const scope = parts[rows.indexOf(coordinator)]!,
      payload = scope.payload as Payload;
    const capturedAtNs = instant(payload.capturedAt);
    if (capturedAtNs === null) return review('CAPTURE_TIME_UNAVAILABLE');
    const ids = [
      ...new Set([
        ...frame.subjects.map((subject) => subject.segmentId),
        ...frame.retiredSegments.map((retired) => retired.segmentId),
      ]),
    ].sort();
    if (ids.length > this.policy.maxSegmentRows) unavailable();
    for (const id of ids)
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`tracked-segment:${id}`]);
    const heads = ids.length
      ? await manager.query<Array<TrackedHeadSnapshot & { rawCapturedAt: string | null }>>(
          `SELECT s.segment_id AS "segmentId",s.scope_sha256 AS "scopeSha256",s.state,
      s.head_event_id AS "eventId",s.head_person_observation_index AS "personObservationIndex",s.head_source_sequence::text AS "sequenceNumber",
      r.raw_payload->>'capturedAt' AS "rawCapturedAt" FROM ai_subject_segment s LEFT JOIN ai_observation_event r ON r.event_id=s.head_event_id
      WHERE s.segment_id=ANY($1::uuid[]) ORDER BY s.segment_id FOR UPDATE OF s`,
          [ids],
        )
      : [];
    const pendingSql = `SELECT 1 FROM ai_observation_event p WHERE p.resolved_camera_id=$1
      AND p.tracking_frame_state IN ('PART_STAGED','PENDING_PARTS','PENDING_PREDECESSOR')
      AND NOT EXISTS(SELECT 1 FROM ai_observation_event c WHERE c.resolved_camera_id=p.resolved_camera_id AND c.tracking_generation_id=p.tracking_generation_id
        AND c.stream_session_id=p.stream_session_id AND c.tracking_frame_id=p.tracking_frame_id AND c.tracking_part_index=0 AND c.tracking_frame_state IN ('SEALED','REVIEW_ONLY'))`;
    // Keep the planning reads in one statement snapshot after the camera/segment locks.
    const [planning] = await manager.query<
      Array<{ watermark: string | null; earlierPending: boolean; scopeTransitionPending: boolean }>
    >(
      `SELECT
      (SELECT tracking_source_sequence::text AS sequence FROM ai_observation_event
        WHERE resolved_camera_id=$1 AND tracking_generation_id=$2 AND stream_session_id=$3 AND tracking_part_index=0 AND tracking_frame_state='SEALED'
        ORDER BY ai_observation_event.tracking_source_sequence DESC,event_id DESC LIMIT 1) AS watermark,
      EXISTS(${pendingSql} AND p.tracking_generation_id=$2 AND p.stream_session_id=$3 AND p.tracking_source_sequence<$4) AS "earlierPending",
      (EXISTS(${pendingSql} AND p.tracking_scope_sha256<>$5)
        OR EXISTS(SELECT 1 FROM ai_subject_segment WHERE camera_id=$1 AND state='ACTIVE' AND scope_sha256<>$5)) AS "scopeTransitionPending"`,
      [...sourceKey, frame.sequenceNumber, scope.scopeSha256],
    );
    const predecessors = await this.readPredecessors(manager, frame);
    const plan = planTrackedHeads(
      frame,
      scope.scopeSha256,
      capturedAtNs,
      {
        heads: heads.map((head) => ({
          ...head,
          capturedAtNs: head.rawCapturedAt === null ? null : instant(head.rawCapturedAt),
        })),
        predecessors,
        watermark: planning!.watermark ?? undefined,
        earlierPending: planning!.earlierPending,
        scopeTransitionPending: planning!.scopeTransitionPending,
      },
      this.policy,
    );
    if (plan.kind === 'REVIEW_ONLY') return review(plan.reason);
    if (plan.kind === 'PENDING_PREDECESSOR') {
      if (coordinator.frameState === 'PENDING_PARTS')
        await manager.query(
          "UPDATE ai_observation_event SET tracking_frame_state='PENDING_PREDECESSOR' WHERE event_id=$1",
          [coordinator.eventId],
        );
      return plan;
    }
    // Immutable outcome is deterministic before writes. It contains no not-yet-created business IDs.
    // Other transactions see this seal only if heads AND the required projection port commit.
    const result = {
      kind: 'ADMITTED_TRACKED_FRAME',
      scopeSha256: scope.scopeSha256,
      sequenceNumber: frame.sequenceNumber,
      subjects: frame.subjects.map(({ segmentId, eventId, personObservationIndex }) => ({
        segmentId,
        eventId,
        personObservationIndex,
      })),
      retiredSegmentIds: plan.retirements.map((item) => item.segmentId),
    };
    await manager.query(
      "UPDATE ai_observation_event SET tracking_frame_state='SEALED',tracking_frame_result=$2 WHERE event_id=$1",
      [coordinator.eventId, result],
    );
    for (const action of plan.subjects) {
      const subject = action.subject;
      if (action.kind === 'START')
        await manager.query(
          `INSERT INTO ai_subject_segment(segment_id,scope_sha256,site_id,camera_id,generation_id,stream_session_id,
        configuration_version,view_revision,bundle_sha256,profile_sha256,source_kind,first_event_id,first_person_observation_index,
        head_event_id,head_person_observation_index,head_source_sequence,head_captured_at,state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$12,$13,$14,(SELECT captured_at FROM ai_observation_event WHERE event_id=$12),'ACTIVE')`,
          [
            subject.segmentId,
            scope.scopeSha256,
            scope.siteId,
            scope.cameraId,
            scope.context.workerGenerationId,
            scope.context.streamSessionId,
            scope.context.configurationVersion,
            scope.context.viewRevision,
            scope.context.bundleSha256,
            payload.continuity.profileSha256,
            scope.context.sourceKind,
            subject.eventId,
            subject.personObservationIndex,
            frame.sequenceNumber,
          ],
        );
      else
        await manager.query(
          `UPDATE ai_subject_segment SET head_event_id=$2,head_person_observation_index=$3,head_source_sequence=$4,
        head_captured_at=(SELECT captured_at FROM ai_observation_event WHERE event_id=$2) WHERE segment_id=$1`,
          [
            subject.segmentId,
            subject.eventId,
            subject.personObservationIndex,
            frame.sequenceNumber,
          ],
        );
    }
    for (const retired of plan.retirements) {
      // Parts are authenticated and ordered by original part index before assembly.
      const original = parts.find((part) =>
        (part.payload as Payload).continuity.retiredSegments.some(
          (item) => item.segmentId.toLowerCase() === retired.segmentId,
        ),
      );
      if (!original) unavailable();
      const originalPayload = original.payload as Payload;
      const provenance = {
        kind: 'CAPTURED_RETIREMENT',
        eventId: originalPayload.eventId,
        payloadHash: original.payloadHash,
        retirementIndex: originalPayload.continuity.retiredSegments.findIndex(
          (item) => item.segmentId.toLowerCase() === retired.segmentId,
        ),
        reason: retired.reason,
      };
      if (retired.tombstone)
        await manager.query(
          `INSERT INTO ai_subject_segment(segment_id,scope_sha256,site_id,camera_id,generation_id,stream_session_id,
        configuration_version,view_revision,bundle_sha256,profile_sha256,source_kind,state,retired_at,retirement_reason,retirement_event_id,retirement_provenance)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'RETIRED',(SELECT captured_at FROM ai_observation_event WHERE event_id=$12),$13,$12,$14)`,
          [
            retired.segmentId,
            scope.scopeSha256,
            scope.siteId,
            scope.cameraId,
            scope.context.workerGenerationId,
            scope.context.streamSessionId,
            scope.context.configurationVersion,
            scope.context.viewRevision,
            scope.context.bundleSha256,
            payload.continuity.profileSha256,
            scope.context.sourceKind,
            originalPayload.eventId,
            retired.reason,
            provenance,
          ],
        );
      else
        await manager.query(
          `UPDATE ai_subject_segment SET state='RETIRED',retired_at=(SELECT captured_at FROM ai_observation_event WHERE event_id=$2),
        retirement_reason=$3,retirement_event_id=$2,retirement_provenance=$4 WHERE segment_id=$1`,
          [retired.segmentId, originalPayload.eventId, retired.reason, provenance],
        );
    }
    const projection = Object.freeze({
      scope,
      parts: Object.freeze(parts),
      plan,
      coordinatorEventId: coordinator.eventId,
    });
    activeProjections.set(projection, manager);
    try {
      await this.projector.project(manager, projection);
    } finally {
      activeProjections.delete(projection);
    }
    return { kind: 'SEALED' as const, result };
  }

  private async readPredecessors(
    manager: EntityManager,
    frame: Parameters<typeof planTrackedHeads>[0],
  ): Promise<TrackedPredecessorSnapshot[]> {
    const links = frame.subjects.flatMap((subject) =>
      subject.link.kind === 'CONTINUE' ? [{ ...subject.link, segmentId: subject.segmentId }] : [],
    );
    if (!links.length) return [];
    const rows = await manager.query<
      Array<{
        eventId: string;
        payloadHash: string;
        rawPayload: unknown;
        scope: string | null;
        sequence: string | null;
        state: string;
        coordinatorState: string | null;
      }>
    >(
      `SELECT p.event_id AS "eventId",p.payload_hash AS "payloadHash",p.raw_payload AS "rawPayload",p.tracking_scope_sha256 AS scope,
        p.tracking_source_sequence::text AS sequence,p.tracking_frame_state AS state,c.tracking_frame_state AS "coordinatorState"
        FROM ai_observation_event p LEFT JOIN ai_observation_event c ON c.resolved_camera_id=p.resolved_camera_id AND c.tracking_generation_id=p.tracking_generation_id
        AND c.stream_session_id=p.stream_session_id AND c.tracking_frame_id=p.tracking_frame_id AND c.tracking_part_index=0 WHERE p.event_id=ANY($1::uuid[])`,
      [[...new Set(links.map((link) => link.previousEventId))]],
    );
    return links.flatMap((link) => {
      const row = rows.find((item) => item.eventId === link.previousEventId);
      if (!row) return [];
      if (
        row.scope &&
        (!isStoredTrackedPayloadValid(row.rawPayload) ||
          computeCanonicalPayloadHash(row.rawPayload) !== row.payloadHash)
      )
        unavailable();
      const payload = row.rawPayload as Payload;
      const claim = payload.continuity?.subjects.find(
        (item) => item.personObservationIndex === link.previousPersonObservationIndex,
      );
      return [
        {
          eventId: row.eventId,
          personObservationIndex: link.previousPersonObservationIndex,
          segmentId:
            payload.observations?.[link.previousPersonObservationIndex]?.type === 'PERSON'
              ? (claim?.segmentId ?? '')
              : '',
          scopeSha256: row.scope ?? '',
          sequenceNumber: row.sequence ?? '0',
          state:
            row.state === 'PART_EXPIRED' || row.coordinatorState === 'REVIEW_ONLY'
              ? ('REJECTED' as const)
              : row.coordinatorState === 'SEALED'
                ? ('SEALED' as const)
                : ('PENDING' as const),
        },
      ];
    });
  }
}
