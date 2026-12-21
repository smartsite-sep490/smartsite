import { resolveIssuedPpeLocation } from '../../cameras/camera-ppe-location.js';
import { isStoredTrackedPayloadValid } from '../../../integrations/ai/tracked-part-authentication.js';
import { createHash } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import type {
  TrackedEpisodeDetail,
  TrackedEpisodeOriginalObservation,
  TrackedObservationIdentity,
  TrackedObservationIdentityCard,
  TrackedFaceSuggestion,
  TrackedEpisodeObservationOptions,
  TrackedEpisodeObservationPage,
  TrackedEpisodeMediaSource,
  TrackedEpisodeMediaRepresentation,
} from '@smartsite/contracts/tracked-episode-frames';
import {
  parseTrackedEpisodeDetail,
  parseTrackedObservationIdentityCard,
} from '@smartsite/contracts/tracked-episode-frames';
import type { WorkerReferenceReader } from '../identity/worker-reference.port.js';
import {
  computeCanonicalPayloadHash,
  computeWorkerEventBindingHash,
  parseWorkerEventDeliveryContext,
  type ObservationFramePartition,
} from '@smartsite/contracts';
import { PublicHttpException } from '../../../common/http/public-http-exception.js';
import { uuid, invalid, missing, conflict } from '../../../common/configuration/commands.js';
import type { AuthenticatedRequest } from '../../auth/auth.service.js';
import type { UserAuthGuard } from '../../auth/user-auth.guard.js';
import { readHistoricalIssuedCameraBundleInTransaction } from '../../cameras/camera-configuration-bundle-reader.js';
import { readStoredCameraPolicyBundle } from '../../cameras/camera-policy-bundle-reader.js';
import {
  ObservationContextResolverService,
  type ResolvedObservationContext,
} from '../../zones/observation-context-resolver.service.js';
import { AlertCandidateEvaluator, type Observation } from './alert-candidate-evaluator.js';
import { readTrackedZoneFindingIndexes } from './tracked-zone-finding-evidence.js';
import {
  readMf06FrameMedia,
  readMf06SubjectMedia,
} from '../assessments/mf06-frame-media.reader.js';
import type { Mf06FrameReference } from '../assessments/mf06-frame-reference.js';
import { projectObservationSubjectRef } from '../identity/observation-identity-subject-ref.js';
import { selectObservationSubject } from '../identity/observation-identity-subject.js';
import { selectFaceEligibleFromCompleteFrameRoster } from '../identity/face-subject-ownership.js';
import { readSealedMf06TrackedFrame } from '../assessments/mf06-event-admission.js';
import { identityDecisionPageResponse } from '../identity/observation-identity-response.dto.js';
import { ObservationIdentityResolutionEntity } from '../../../database/entities/observation-identity-resolution.entity.js';
import { ObservationIdentityDecisionEntity } from '../../../database/entities/observation-identity-decision.entity.js';
import { parseNormalizedCapturedAt } from '../../../common/parse-normalized-captured-at.js';
import type { SafetyFacePurpose } from '@smartsite/contracts';
import {
  episodeHasHumanIdentity,
  readCachedSafetyFace,
} from '../identity/safety-face-job-store.js';

interface Scope {
  id: string;
  siteId: string;
  cameraId: string;
  segmentId: string;
  scopeSha256: string;
  contentRevision: number;
  firstObservedAt: string;
  lastObservedAt: string;
  collectionState: 'COLLECTING' | 'SEALED';
}
interface Mapping {
  alertId: string;
  alertType: string;
  eventId: string;
  personIndex: number;
  subtype: string;
  zoneId: string | null;
  payloadHash: string;
  rawPayload: unknown;
  cameraId: string | null;
  sessionId: string;
  capturedAt: Date;
  partIndex: number;
  partCount: number;
  frameId: string;
  sequence: string;
  state: string;
  scopeSha256: string;
  generationId: string;
  routeMode: string | null;
  routeEpoch: string | null;
  admission: { context: unknown; classification: string; bindingHash: string } | null;
}
interface Payload {
  schemaVersion: string;
  eventId: string;
  cameraExternalId: string;
  streamSessionId: string;
  capturedAt: string;
  frameDimensions: { width: number; height: number };
  framePartition: ObservationFramePartition;
  observations: Observation[];
  evidence: Array<{ kind: string; uri: string; sha256: string }>;
  continuity: { subjects: Array<{ personObservationIndex: number; segmentId: string }> };
}
type Source = TrackedEpisodeMediaSource;
const sequence = (value: string) =>
  typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,19})$/.test(value) &&
  BigInt(value) <= 18446744073709551615n;
function denied(): never {
  throw new PublicHttpException(403, { code: 'FORBIDDEN', message: 'Forbidden' });
}
const mappingColumns = `a.id AS "alertId",a.alert_type AS "alertType",a.candidate_subtype AS subtype,a.zone_id AS "zoneId",m.event_id AS "eventId",m.person_observation_index AS "personIndex",
  r.payload_hash AS "payloadHash",r.raw_payload AS "rawPayload",r.resolved_camera_id AS "cameraId",r.stream_session_id AS "sessionId",r.captured_at AS "capturedAt",
  r.tracking_part_index AS "partIndex",r.tracking_part_count AS "partCount",r.tracking_frame_id AS "frameId",r.tracking_source_sequence::text AS sequence,
  r.tracking_frame_state AS state,r.tracking_scope_sha256 AS "scopeSha256",r.tracking_generation_id AS "generationId",
  r.safety_route_mode AS "routeMode",r.safety_route_epoch AS "routeEpoch",r.admission_context AS admission`;

/** Tracked episode reader with separate Site authorization.
 * Original FRAME media can also produce a mechanical PERSON crop; neither identifies a Worker.
 */
export class TrackedEpisodeFrameQuery {
  constructor(
    private readonly db: DataSource,
    private readonly auth: UserAuthGuard,
    private readonly root: string,
    private readonly frameReader: typeof readMf06FrameMedia = readMf06FrameMedia,
    private readonly subjectReader: typeof readMf06SubjectMedia = readMf06SubjectMedia,
    private readonly enabled: () => boolean = () => true,
    private readonly workers?: WorkerReferenceReader,
  ) {}

  private async authorize(manager: EntityManager, request: AuthenticatedRequest, siteId: string) {
    if (!this.enabled()) missing();
    await this.auth.authenticateRequest(request, manager);
    if (!request.user)
      throw new PublicHttpException(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });
    if (request.user.mustChangePassword)
      throw new PublicHttpException(403, {
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Password change required',
      });
    const roles = await manager.query<Array<{ role: string; site_id: string | null }>>(
      'SELECT role,site_id FROM user_role_assignment WHERE user_id=$1 ORDER BY id FOR SHARE',
      [request.user.id],
    );
    if (!roles.some((r) => r.role === 'SAFETY_OFFICER' && r.site_id === siteId)) denied();
    return {
      userId: request.user.id,
      sessionId: request.sessionId,
      canReadIdentity: roles.some((r) => r.role === 'SAFETY_OFFICER' && r.site_id === siteId),
    };
  }
  private async episode(manager: EntityManager, siteId: string, id: string): Promise<Scope> {
    // Tracked episode scope/retention are trigger-immutable; avoid FOR SHARE row locks under
    // REPEATABLE READ so concurrent frame projection updates do not abort readers with 40001.
    const [e] = await manager.query<Scope[]>(
      `SELECT id,site_id AS "siteId",camera_id AS "cameraId",tracking_segment_id AS "segmentId",
      tracking_scope_sha256 AS "scopeSha256",content_revision AS "contentRevision",
      to_char(first_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "firstObservedAt",
      to_char(last_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastObservedAt",
      collection_state AS "collectionState" FROM safety_episode
      WHERE id=$1 AND site_id=$2 AND subject_kind='TRACKED'`,
      [id, siteId],
    );
    if (!e) missing();
    return e;
  }
  async detail(
    request: AuthenticatedRequest,
    rawSite: string,
    rawEpisode: string,
    options?: { includeFindingIncidentId?: boolean },
  ): Promise<TrackedEpisodeDetail> {
    const includeFindingIncidentId = options?.includeFindingIncidentId === true;
    const site = uuid(rawSite).toLowerCase(),
      id = uuid(rawEpisode).toLowerCase();
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await this.authorize(manager, request, site);
      const e = await this.episode(manager, site, id);
      const [segment] = await manager.query(
        'SELECT 1 FROM ai_subject_segment WHERE segment_id=$1 AND scope_sha256=$2 AND site_id=$3 AND camera_id=$4',
        [e.segmentId, e.scopeSha256, site, e.cameraId],
      );
      if (!segment) conflict('Tracked subject provenance is inconsistent');
      const rawFindings: Array<{
        alertId: string;
        alertType: string;
        candidateSubtype: string;
        status: string;
        alertRevision: number;
        zoneId: string | null;
        incidentId: string | null;
        observationCount: number;
      }> = await manager.query(
        `SELECT a.id AS "alertId",a.alert_type AS "alertType",a.candidate_subtype AS "candidateSubtype",
        a.status,a.revision AS "alertRevision",a.zone_id AS "zoneId",a.incident_id AS "incidentId",
        (SELECT count(*)::int FROM alert_detection_mapping m WHERE m.alert_id=a.id) AS "observationCount"
        FROM safety_alert a WHERE a.episode_id=$1 AND a.site_id=$2 ORDER BY a.id LIMIT 257`,
        [id, site],
      );
      const findings = rawFindings.map(({ incidentId, ...rest }) =>
        includeFindingIncidentId ? { ...rest, incidentId: incidentId ?? null } : rest,
      );
      const result = parseTrackedEpisodeDetail(
        {
          episodeId: id,
          siteId: site,
          cameraId: e.cameraId,
          subject: { kind: 'TRACKED', segmentId: e.segmentId, scopeSha256: e.scopeSha256 },
          firstObservedAt: e.firstObservedAt,
          lastObservedAt: e.lastObservedAt,
          contentRevision: e.contentRevision,
          collectionState: e.collectionState,
          findings,
        },
        site,
        id,
        { includeFindingIncidentId },
      );
      if (!result) conflict('Tracked episode metadata is inconsistent');
      return result;
    });
  }
  private async qualify(
    manager: EntityManager,
    e: Scope,
    row: Mapping,
    includeObservedPpe = false,
  ) {
    if (
      !isStoredTrackedPayloadValid(row.rawPayload) ||
      computeCanonicalPayloadHash(row.rawPayload) !== row.payloadHash ||
      row.cameraId !== e.cameraId ||
      row.scopeSha256 !== e.scopeSha256 ||
      row.routeMode !== 'EPISODE_TRACKED' ||
      !row.routeEpoch ||
      !Number.isSafeInteger(row.personIndex) ||
      row.personIndex < 0 ||
      !sequence(row.sequence) ||
      row.admission?.classification !== 'LIVE'
    )
      conflict('Tracked evidence provenance is inconsistent');
    const raw = row.rawPayload as Payload,
      ctx = parseWorkerEventDeliveryContext(row.admission.context);
    const captured = parseNormalizedCapturedAt(raw.capturedAt);
    if (
      !ctx ||
      ctx.cameraId !== e.cameraId ||
      ctx.workerGenerationId !== row.generationId ||
      ctx.streamSessionId !== row.sessionId ||
      raw.eventId.toLowerCase() !== row.eventId ||
      raw.streamSessionId.toLowerCase() !== row.sessionId ||
      raw.framePartition.frameId !== row.frameId ||
      raw.framePartition.sequenceNumber !== row.sequence ||
      raw.framePartition.partIndex !== row.partIndex ||
      raw.framePartition.partCount !== row.partCount ||
      !captured ||
      captured.getTime() !== row.capturedAt.getTime() ||
      computeWorkerEventBindingHash(row.payloadHash, ctx) !== row.admission.bindingHash
    )
      conflict('Tracked evidence binding is inconsistent');
    const [coordinator] = await manager.query<Array<{ epoch: string }>>(
      `SELECT c.safety_route_epoch AS epoch FROM ai_observation_event c
      WHERE c.resolved_camera_id=$1 AND c.tracking_generation_id=$2 AND c.stream_session_id=$3 AND c.tracking_frame_id=$4
      AND c.tracking_scope_sha256=$5 AND c.tracking_site_id=$6 AND c.tracking_source_sequence=$7 AND c.tracking_part_count=$8
      AND c.tracking_part_index=0 AND c.tracking_frame_state='SEALED' AND c.safety_route_mode='EPISODE_TRACKED'`,
      [
        e.cameraId,
        row.generationId,
        row.sessionId,
        row.frameId,
        e.scopeSha256,
        e.siteId,
        row.sequence,
        row.partCount,
      ],
    );
    if (
      !coordinator ||
      coordinator.epoch !== row.routeEpoch ||
      (row.partIndex === 0 ? row.state !== 'SEALED' : row.state !== 'PART_STAGED')
    )
      conflict('Tracked evidence frame is not admitted');
    const person = raw.observations[row.personIndex];
    const claims = raw.continuity.subjects.filter(
      (s) => s.personObservationIndex === row.personIndex,
    );
    if (
      !person ||
      person.type !== 'PERSON' ||
      claims.length !== 1 ||
      claims[0]!.segmentId !== e.segmentId
    )
      conflict('Tracked evidence subject is inconsistent');
    const [cross] = await manager.query<Array<{ bad: boolean }>>(
      `SELECT EXISTS(SELECT 1 FROM alert_detection_mapping m JOIN safety_alert a ON a.id=m.alert_id
      WHERE m.event_id=$1 AND a.site_id<>$2) AS bad`,
      [row.eventId, e.siteId],
    );
    if (cross?.bad) conflict('Tracked evidence Site is inconsistent');
    const bundleKey = { ...ctx, siteId: e.siteId, cameraExternalId: raw.cameraExternalId };
    const bundle =
      raw.schemaVersion === '1.8.0'
        ? await readStoredCameraPolicyBundle(manager, bundleKey, '2.1.0')
        : await readHistoricalIssuedCameraBundleInTransaction(manager, bundleKey);
    if (!bundle) conflict('Tracked evidence configuration is unavailable');
    let observationIndexes: number[];
    let observedPpe: TrackedEpisodeOriginalObservation['observedPpe'];
    if (row.alertType === 'RESTRICTED_ZONE_INTRUSION') {
      observationIndexes = await readTrackedZoneFindingIndexes(this.db, manager, {
        siteId: e.siteId,
        cameraId: e.cameraId,
        eventId: row.eventId,
        payloadHash: row.payloadHash,
        personIndex: row.personIndex,
        zoneId: row.zoneId,
        subtype: row.subtype,
        bundle,
      });
    } else if (bundle.schemaVersion === '2.1.0') {
      const candidate = new AlertCandidateEvaluator()
        .evaluateTrackedPpeV18(raw, bundle)
        .find(
          (item) =>
            item.trackId === person.trackId &&
            item.candidateSubtype === row.subtype &&
            (item.zoneId ?? null) === row.zoneId,
        );
      if (!candidate) conflict('Tracked evidence finding does not match the original observation');
      observationIndexes = candidate.observationIndexes;
    } else {
      const contexts = new Map<string, ResolvedObservationContext>(),
        resolver = new ObservationContextResolverService();
      let cameraPpe: Parameters<AlertCandidateEvaluator['evaluate']>[3];
      for (const o of raw.observations) {
        if (o.type !== 'PPE' || o.trackId !== person.trackId) continue;
        if (o.scope === 'CAMERA') {
          if (bundle.schemaVersion !== '2.0.0')
            conflict('Tracked evidence camera policy is unavailable');
          const location = resolveIssuedPpeLocation(bundle, person.boundingBox);
          if (location?.policy.scope !== 'CAMERA')
            conflict('Tracked evidence camera scope is invalid');
          cameraPpe = { cameraId: e.cameraId, requiredPpe: location.policy.requiredPpe };
          continue;
        }
        const key = `${o.regionId}:${o.geometryVersion}`;
        if (bundle.schemaVersion === '2.0.0') {
          const location = resolveIssuedPpeLocation(bundle, person.boundingBox);
          if (
            !location?.regions.some(
              (region) =>
                region.regionId === o.regionId.toLowerCase() &&
                region.geometryVersion === o.geometryVersion,
            )
          )
            conflict('Tracked evidence region scope is invalid');
        }
        if (!contexts.has(key)) {
          const context = await resolver.resolveIssuedRegion(
            manager,
            e.siteId,
            bundle,
            o.regionId,
            o.geometryVersion,
          );
          if (!context) conflict('Tracked evidence region is unavailable');
          contexts.set(key, context);
        }
      }
      const candidate = new AlertCandidateEvaluator()
        .evaluate(
          {
            streamSessionId: raw.streamSessionId,
            cameraExternalId: raw.cameraExternalId,
            observations: raw.observations.filter((o) => o.type !== 'ZONE_ENTRY'),
          },
          contexts,
          undefined,
          cameraPpe,
        )
        .find(
          (c) =>
            c.trackId === person.trackId &&
            c.candidateSubtype === row.subtype &&
            (c.zoneId ?? null) === row.zoneId,
        );
      if (!candidate) conflict('Tracked evidence finding does not match the original observation');
      observationIndexes = raw.observations.flatMap((o, i) => {
        if (
          o.type !== 'PPE' ||
          o.trackId !== person.trackId ||
          o.status !== 'MISSING' ||
          o.ppeItem !== candidate.details.ppeItem
        )
          return [];
        if (o.scope === 'CAMERA')
          return row.zoneId === null && cameraPpe?.requiredPpe.includes(o.ppeItem) ? [i] : [];
        const regionContext = contexts.get(`${o.regionId}:${o.geometryVersion}`);
        return regionContext?.zoneId === row.zoneId &&
          regionContext.zone.requiredPpe.includes(o.ppeItem)
          ? [i]
          : [];
      });
    }
    if (includeObservedPpe && row.alertType !== 'RESTRICTED_ZONE_INTRUSION') {
      const seen = new Set<string>();
      observedPpe = raw.observations.flatMap((o) => {
        if (o.type !== 'PPE' || o.trackId !== person.trackId) return [];
        const key = `${o.ppeItem}:${o.status}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ ppeItem: o.ppeItem, status: o.status }];
      });
    }
    const frames = raw.evidence.flatMap((item, i) =>
      item.kind === 'FRAME' ? [{ evidenceIndex: i, sha256: item.sha256 }] : [],
    );
    return {
      raw,
      frames,
      person,
      item: {
        alertId: row.alertId,
        eventId: row.eventId,
        personObservationIndex: row.personIndex,
        payloadHash: row.payloadHash,
        sourceSequence: row.sequence,
        capturedAt: raw.capturedAt,
        observationIndexes,
        frames,
        ...(observedPpe === undefined ? {} : { observedPpe }),
      },
    };
  }
  async pageObservations(
    request: AuthenticatedRequest,
    rawSite: string,
    rawEpisode: string,
    options: TrackedEpisodeObservationOptions = {},
  ): Promise<TrackedEpisodeObservationPage> {
    const site = uuid(rawSite).toLowerCase(),
      id = uuid(rawEpisode).toLowerCase(),
      offset = options.offset ?? 0,
      limit = options.limit ?? 20;
    if (
      Object.keys(options).some(
        (k) => !['offset', 'limit', 'throughSequence', 'alertId', 'includeObservedPpe'].includes(k),
      ) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 20 ||
      (options.throughSequence !== undefined && !sequence(options.throughSequence)) ||
      (options.includeObservedPpe !== undefined && options.includeObservedPpe !== true)
    )
      invalid();
    const alert = options.alertId === undefined ? null : uuid(options.alertId).toLowerCase(),
      requested = options.throughSequence;
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await this.authorize(manager, request, site);
      const e = await this.episode(manager, site, id);
      if (alert) {
        const allowed = await manager.query(
          'SELECT 1 FROM safety_alert WHERE id=$1 AND episode_id=$2 AND site_id=$3',
          [alert, id, site],
        );
        if (!allowed.length) missing();
      }
      const joined =
        'FROM safety_alert a JOIN alert_detection_mapping m ON m.alert_id=a.id JOIN ai_observation_event r ON r.event_id=m.event_id';
      const eligible = 'a.episode_id=$1 AND a.site_id=$2 AND ($3::uuid IS NULL OR a.id=$3)';
      const [last] = await manager.query<Array<{ value: string | null }>>(
        `SELECT max(r.tracking_source_sequence)::text AS value ${joined} WHERE ${eligible}`,
        [id, site, alert],
      );
      if (!last?.value || !sequence(last.value))
        conflict('Tracked observation history is unavailable');
      const through = requested ?? last.value;
      if (BigInt(through) > BigInt(last.value)) invalid();
      const params = [id, site, alert, through];
      const [count] = await manager.query<Array<{ total: number }>>(
        `SELECT count(*)::int AS total ${joined} WHERE ${eligible} AND r.tracking_source_sequence<=$4::numeric`,
        params,
      );
      const rows = await manager.query<Mapping[]>(
        `SELECT ${mappingColumns} ${joined} WHERE ${eligible} AND r.tracking_source_sequence<=$4::numeric
        ORDER BY r.tracking_source_sequence DESC,r.tracking_part_index,r.event_id,a.id OFFSET $5 LIMIT $6`,
        [...params, offset, limit],
      );
      const items = [];
      for (const row of rows)
        items.push((await this.qualify(manager, e, row, options.includeObservedPpe === true)).item);
      return {
        episodeId: id,
        contentRevision: e.contentRevision,
        throughSequence: through,
        offset,
        limit,
        total: count?.total ?? 0,
        hasMore: offset + items.length < (count?.total ?? 0),
        items,
      };
    });
  }
  private async load(
    manager: EntityManager,
    request: AuthenticatedRequest,
    site: string,
    id: string,
    source: Source,
    identityOnly = false,
  ) {
    const actor = await this.authorize(manager, request, site);
    if (identityOnly && !actor.canReadIdentity) denied();
    const e = await this.episode(manager, site, id);
    const [row] = await manager.query<Mapping[]>(
      `SELECT ${mappingColumns} FROM safety_alert a JOIN alert_detection_mapping m ON m.alert_id=a.id
      JOIN ai_observation_event r ON r.event_id=m.event_id WHERE a.id=$1 AND a.episode_id=$2 AND a.site_id=$3 AND m.event_id=$4`,
      [source.alertId, id, site, source.eventId],
    );
    if (!row || row.personIndex !== source.personObservationIndex) missing();
    const selected = await this.qualify(manager, e, row);
    const descriptor = selected.frames.find((f) => f.evidenceIndex === source.evidenceIndex);
    if (!descriptor) missing();
    const item = selected.raw.evidence[source.evidenceIndex]!;
    const reference: Mf06FrameReference = {
      eventId: row.eventId,
      streamSessionId: row.sessionId,
      payloadHash: row.payloadHash,
      sequenceNumber: row.sequence,
      framePartition: { ...selected.raw.framePartition },
      frameDimensions: { ...selected.raw.frameDimensions },
      uri: item.uri,
      sha256: item.sha256,
    };
    const subject = projectObservationSubjectRef({
      eventId: row.eventId,
      personObservationIndex: row.personIndex,
      payloadHash: row.payloadHash,
      cameraId: e.cameraId,
      cameraExternalId: selected.raw.cameraExternalId,
      streamSessionId: row.sessionId,
      capturedAt: selected.raw.capturedAt,
      trackId: selected.person.trackId,
      personBoundingBox: 'boundingBox' in selected.person ? selected.person.boundingBox : undefined,
    });
    if (
      identityOnly &&
      (!subject || !selectObservationSubject(selected.raw, source.personObservationIndex).eligible)
    )
      conflict('Original identity subject is unavailable');
    return { actor, reference, subject, raw: selected.raw, alertType: row.alertType };
  }
  async identity(
    request: AuthenticatedRequest,
    rawSite: string,
    rawEpisode: string,
    input: Source,
  ): Promise<TrackedObservationIdentity> {
    const site = uuid(rawSite).toLowerCase(),
      id = uuid(rawEpisode).toLowerCase();
    if (
      !input ||
      Object.keys(input).sort().join(',') !==
        'alertId,eventId,evidenceIndex,personObservationIndex' ||
      !Number.isSafeInteger(input.personObservationIndex) ||
      input.personObservationIndex < 0 ||
      input.personObservationIndex > 255 ||
      !Number.isSafeInteger(input.evidenceIndex) ||
      input.evidenceIndex < 0 ||
      input.evidenceIndex > 255
    )
      invalid();
    const source = {
      ...input,
      alertId: uuid(input.alertId).toLowerCase(),
      eventId: uuid(input.eventId).toLowerCase(),
    };
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const snapshot = await this.load(manager, request, site, id, source, true);
      const subjectRef = snapshot.subject!;
      const head = await manager.getRepository(ObservationIdentityResolutionEntity).findOneBy({
        eventId: source.eventId,
        personObservationIndex: source.personObservationIndex,
        siteId: site,
      });
      let latestDecision: TrackedObservationIdentity['latestDecision'] = null;
      if (head) {
        if (
          head.payloadHash !== snapshot.reference.payloadHash ||
          computeCanonicalPayloadHash(head.subjectRef) !== computeCanonicalPayloadHash(subjectRef)
        )
          conflict('Original identity scope is inconsistent');
        if (head.currentDecisionId) {
          const d = await manager.getRepository(ObservationIdentityDecisionEntity).findOneBy({
            id: head.currentDecisionId,
            resolutionId: head.id,
            revision: head.revision,
            siteId: site,
          });
          if (!d) conflict('Original identity decision is inconsistent');
          if (d.action === 'RESOLVE') {
            const evidence =
              d.evidenceIndex === null ? undefined : snapshot.raw.evidence[d.evidenceIndex];
            if (!evidence || evidence.kind !== 'FRAME' || evidence.sha256 !== d.evidenceSha256)
              conflict('Original identity evidence is inconsistent');
          }
          latestDecision = identityDecisionPageResponse({ items: [d], total: 1 }, subjectRef)
            .items[0]!;
        } else if (head.revision !== 0) conflict('Original identity revision is inconsistent');
      }
      return {
        episodeId: id,
        siteId: site,
        source,
        subjectRef,
        revision: head?.revision ?? 0,
        latestDecision,
      };
    });
  }
  async identityCard(
    request: AuthenticatedRequest,
    rawSite: string,
    rawEpisode: string,
    input: Source,
  ): Promise<TrackedObservationIdentityCard> {
    const identity = await this.identity(request, rawSite, rawEpisode, input);
    if (identity.latestDecision?.action !== 'RESOLVE') return { ...identity, worker: null };
    const decision = identity.latestDecision;
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const actor = await this.authorize(manager, request, identity.siteId);
      if (!actor.canReadIdentity) denied();
      // The directory read must not label a decision superseded after the first snapshot.
      const head = await manager.getRepository(ObservationIdentityResolutionEntity).findOneBy({
        siteId: identity.siteId,
        eventId: identity.source.eventId,
        personObservationIndex: identity.source.personObservationIndex,
      });
      if (
        !head ||
        head.revision !== identity.revision ||
        head.currentDecisionId !== decision.id ||
        head.payloadHash !== identity.subjectRef.payloadHash ||
        computeCanonicalPayloadHash(head.subjectRef) !==
          computeCanonicalPayloadHash(identity.subjectRef)
      )
        conflict('Identity changed; refresh the original observation');
      if (!this.workers)
        throw new PublicHttpException(503, {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Worker reference reader is unavailable',
        });
      const worker = decision.workerId
        ? await this.workers.findForReview(manager, identity.siteId, decision.workerId, false)
        : null;
      const result = parseTrackedObservationIdentityCard(
        { ...identity, worker },
        identity.siteId,
        identity.episodeId,
        identity.source,
        identity.subjectRef.payloadHash,
      );
      if (!result) conflict('Worker directory metadata is inconsistent');
      return result;
    });
  }
  async faceSuggestion(
    request: AuthenticatedRequest,
    rawSite: string,
    rawEpisode: string,
    input: Source,
  ): Promise<TrackedFaceSuggestion> {
    const identity = await this.identity(request, rawSite, rawEpisode, input);
    if (identity.latestDecision) return { state: 'HUMAN_REVIEWED' };
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const current = await this.load(
        manager,
        request,
        identity.siteId,
        identity.episodeId,
        identity.source,
        true,
      );
      if (await episodeHasHumanIdentity(manager, identity.siteId, identity.episodeId))
        return { state: 'HUMAN_REVIEWED' };
      const purpose =
        current.alertType === 'PPE_VIOLATION'
          ? 'SAFETY_MF05'
          : current.alertType === 'RESTRICTED_ZONE_INTRUSION'
            ? 'SAFETY_MF06'
            : null;
      if (!purpose) return { state: 'UNAVAILABLE' };
      const values = await readCachedSafetyFace(manager, identity.siteId, [identity.episodeId]);
      return (
        values.get(identity.episodeId)?.find((v) => v.purpose === purpose) ?? {
          state: 'UNAVAILABLE',
        }
      );
    });
  }

  /** Internal worker boundary: caller authenticates the current camera generation before use. */
  async automaticFaceSource(
    manager: EntityManager,
    siteId: string,
    episodeId: string,
    purpose: SafetyFacePurpose,
    expected?: Source,
    options?: { lockForFinalization?: boolean },
  ) {
    const e = await this.episode(manager, siteId, episodeId);
    if (await episodeHasHumanIdentity(manager, siteId, episodeId))
      return { state: 'HUMAN_REVIEWED' as const };
    const [row] = await manager.query<Mapping[]>(
      `SELECT ${mappingColumns} FROM safety_alert a
      JOIN alert_detection_mapping m ON m.alert_id=a.id JOIN ai_observation_event r ON r.event_id=m.event_id
      WHERE a.episode_id=$1 AND a.site_id=$2 AND a.alert_type=$3
        AND ($4::uuid IS NULL OR (a.id=$4 AND r.event_id=$5 AND m.person_observation_index=$6))
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(r.raw_payload->'evidence') item WHERE item->>'kind'='FRAME')
      -- The PPE inbox shows the original observation. A later face on a reused
      -- track cannot identify that person. Preserve the Zone selection order.
      ORDER BY CASE WHEN $3='PPE_VIOLATION' AND EXISTS (
        SELECT 1 FROM safety_episode origin
        WHERE origin.id=a.episode_id AND origin.site_id=a.site_id
          AND origin.event_id=r.event_id AND origin.person_observation_index=m.person_observation_index
      ) THEN 0 ELSE 1 END,
      r.tracking_source_sequence DESC,r.tracking_part_index,r.event_id,a.id LIMIT 1`,
      [
        episodeId,
        siteId,
        purpose === 'SAFETY_MF05' ? 'PPE_VIOLATION' : 'RESTRICTED_ZONE_INTRUSION',
        expected?.alertId ?? null,
        expected?.eventId ?? null,
        expected?.personObservationIndex ?? null,
      ],
    );
    if (!row) return { state: 'UNAVAILABLE' as const };
    const selected = await this.qualify(manager, e, row);
    const descriptor = expected
      ? selected.frames.find((f) => f.evidenceIndex === expected.evidenceIndex)
      : selected.frames[0];
    if (!descriptor) return { state: 'UNAVAILABLE' as const };
    const item = selected.raw.evidence[descriptor.evidenceIndex]!;
    const subject = projectObservationSubjectRef({
      eventId: row.eventId,
      personObservationIndex: row.personIndex,
      payloadHash: row.payloadHash,
      cameraId: e.cameraId,
      cameraExternalId: selected.raw.cameraExternalId,
      streamSessionId: row.sessionId,
      capturedAt: selected.raw.capturedAt,
      trackId: selected.person.trackId,
      personBoundingBox: 'boundingBox' in selected.person ? selected.person.boundingBox : undefined,
    });
    if (!subject || !selectObservationSubject(selected.raw, row.personIndex).eligible)
      return { state: 'UNAVAILABLE' as const };
    const sealedFrame = await readSealedMf06TrackedFrame(
      manager,
      { eventId: row.eventId, payloadHash: row.payloadHash, resolvedCameraId: e.cameraId },
      siteId,
      { lockForFinalization: Boolean(options?.lockForFinalization) },
    );
    if (
      !sealedFrame ||
      !selectFaceEligibleFromCompleteFrameRoster(
        sealedFrame.personRoster,
        row.eventId,
        row.personIndex,
      ).eligible
    )
      return { state: 'UNAVAILABLE' as const };
    const reference: Mf06FrameReference = {
      eventId: row.eventId,
      streamSessionId: row.sessionId,
      payloadHash: row.payloadHash,
      sequenceNumber: row.sequence,
      framePartition: { ...selected.raw.framePartition },
      frameDimensions: { ...selected.raw.frameDimensions },
      uri: item.uri,
      sha256: item.sha256,
    };
    return {
      state: 'READY' as const,
      subject,
      reference,
      siblingContextDigest: sealedFrame.siblingContextDigest,
      source: {
        alertId: row.alertId,
        eventId: row.eventId,
        personObservationIndex: row.personIndex,
        evidenceIndex: descriptor.evidenceIndex,
      },
    };
  }
  async prepareAutomaticFace(
    siteId: string,
    episodeId: string,
    purpose: SafetyFacePurpose,
    signal: AbortSignal,
  ) {
    const selected = await this.db.transaction('REPEATABLE READ', (manager) =>
      this.automaticFaceSource(manager, siteId, episodeId, purpose),
    );
    if (selected.state !== 'READY') return selected;
    const crop = await this.subjectReader(this.root, selected.reference, selected.subject, signal);
    if (!crop || signal.aborted || crop.frameSha256 !== selected.reference.sha256)
      return { state: 'UNAVAILABLE' as const };
    return { ...selected, crop };
  }
  async read(
    request: AuthenticatedRequest,
    rawSite: string,
    rawEpisode: string,
    input: Source,
    representation: TrackedEpisodeMediaRepresentation = 'FRAME',
    signal?: AbortSignal,
  ) {
    const site = uuid(rawSite).toLowerCase(),
      id = uuid(rawEpisode).toLowerCase();
    if (
      !input ||
      Object.keys(input).sort().join(',') !==
        'alertId,eventId,evidenceIndex,personObservationIndex' ||
      !Number.isSafeInteger(input.personObservationIndex) ||
      input.personObservationIndex < 0 ||
      input.personObservationIndex > 255 ||
      !Number.isSafeInteger(input.evidenceIndex) ||
      input.evidenceIndex < 0 ||
      input.evidenceIndex > 255 ||
      !['FRAME', 'SUBJECT'].includes(representation)
    )
      invalid();
    const source = {
      ...input,
      alertId: uuid(input.alertId).toLowerCase(),
      eventId: uuid(input.eventId).toLowerCase(),
    };
    const snapshot = await this.db.transaction('REPEATABLE READ', (m) =>
      this.load(m, request, site, id, source),
    );
    let media: { bytes: Buffer; sha256: string; frameSha256: string } | null = null;
    try {
      if (representation === 'FRAME') {
        const frame = await this.frameReader(this.root, snapshot.reference, signal);
        if (frame) media = { bytes: frame.bytes, sha256: frame.sha256, frameSha256: frame.sha256 };
      } else if (snapshot.subject) {
        const crop = await this.subjectReader(
          this.root,
          snapshot.reference,
          snapshot.subject,
          signal,
        );
        if (crop)
          media = { bytes: crop.bytes, sha256: crop.cropSha256, frameSha256: crop.frameSha256 };
      }
    } catch {
      media = null;
    }
    signal?.throwIfAborted();
    const current = await this.db.transaction((m) => this.load(m, request, site, id, source));
    if (
      current.actor.userId !== snapshot.actor.userId ||
      current.actor.sessionId !== snapshot.actor.sessionId
    )
      denied();
    if (
      current.reference.payloadHash !== snapshot.reference.payloadHash ||
      current.reference.sha256 !== snapshot.reference.sha256
    )
      conflict('Tracked evidence changed');
    if (
      !media ||
      media.bytes.length > 1048576 ||
      media.frameSha256 !== snapshot.reference.sha256 ||
      createHash('sha256').update(media.bytes).digest('hex') !== media.sha256
    )
      conflict('Tracked evidence is unavailable or inconsistent');
    return {
      ...media,
      representation,
      fileName: `${source.eventId}-${source.personObservationIndex}-${representation.toLowerCase()}.jpg`,
    };
  }
}
