import { HttpStatus, Injectable } from '@nestjs/common';
import { IsIn, IsOptional, IsUUID, IsString, Length } from 'class-validator';
import { DataSource, type EntityManager } from 'typeorm';
import {
  parseSafetyEpisodeReadCommand,
  safetyInboxAlertStatuses,
} from '@smartsite/contracts/safety-episodes';
import type { SafetyEpisodeInboxPage, SafetyEpisodeReadResponse } from '@smartsite/contracts';
import {
  readCachedSafetyFaceBatch,
  readConfirmedSafetyIdentities,
} from '../identity/safety-face-job-store.js';
import type {
  SafetyEpisodeInboxSummary,
  SafetyEpisodeInboxOptions,
  SafetyAlertInboxPage,
  SafetyFrameInboxPage,
} from '@smartsite/contracts/safety-episodes';
import {
  command,
  conflict,
  invalid,
  missing,
  uuid,
} from '../../../common/configuration/commands.js';
import { pagination } from '../../../common/http/pagination.js';
import { PublicHttpException } from '../../../common/http/public-http-exception.js';
import type { AuthenticatedRequest } from '../../auth/auth.service.js';
import { UserAuthGuard } from '../../auth/user-auth.guard.js';

class ExactFrameInboxFilter {
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsUUID() cameraId?: string;
  @IsOptional() @IsIn(['ALL', 'UNREAD']) readStatus?: 'ALL' | 'UNREAD';
  @IsOptional()
  @IsIn(safetyInboxAlertStatuses)
  alertStatus?: SafetyEpisodeInboxOptions['alertStatus'];
  @IsOptional() @IsIn(['PPE_VIOLATION', 'RESTRICTED_ZONE_INTRUSION']) alertType?: string;
  @IsOptional() @IsIn(['true']) includeUngrouped?: 'true';
  @IsOptional() @IsString() @Length(1, 200) frameKey?: string;
}

class InboxFilter {
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsUUID() recipientId?: string;
  @IsOptional() @IsIn(['ALL', 'UNREAD']) readStatus?: 'ALL' | 'UNREAD';
  @IsOptional()
  @IsIn(safetyInboxAlertStatuses)
  alertStatus?: SafetyEpisodeInboxOptions['alertStatus'];
}
interface InboxRow {
  id: string;
  episode_id: string;
  site_id: string;
  camera_id: string;
  event_id: string;
  person_observation_index: number;
  content_revision: number;
  seen_revision: number;
  collection_state: 'COLLECTING' | 'SEALED';
  finding_count: number;
  first_observed_at: Date;
  last_observed_at: Date;
  first_delivered_at: Date;
  updated_at: Date;
  subject_metadata: { kind: unknown; segmentId: unknown; scopeSha256: unknown };
}

function inboxSubject(row: InboxRow): SafetyEpisodeInboxSummary['subject'] {
  const subject = row.subject_metadata;
  if (subject.kind === 'EVENT_LOCAL' && subject.segmentId === null && subject.scopeSha256 === null)
    return {
      kind: 'EVENT_LOCAL',
      eventId: row.event_id,
      personObservationIndex: row.person_observation_index,
    };
  if (
    subject.kind === 'TRACKED' &&
    typeof subject.segmentId === 'string' &&
    /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(subject.segmentId) &&
    typeof subject.scopeSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(subject.scopeSha256)
  )
    return { kind: 'TRACKED', segmentId: subject.segmentId, scopeSha256: subject.scopeSha256 };
  conflict('Episode inbox subject is inconsistent');
}

@Injectable()
export class SafetyEpisodeInboxService {
  constructor(
    private readonly db: DataSource,
    private readonly auth: UserAuthGuard,
    private readonly trackedEvidenceEnabled: () => boolean = () => false,
  ) {}

  private schema(): string {
    const schema = this.db.driver.schema;
    if (
      typeof schema !== 'string' ||
      !schema ||
      schema.includes('\0') ||
      Buffer.byteLength(schema) > 63 ||
      /^(pg_|information_schema$)/i.test(schema)
    )
      throw new Error('SAFETY_EPISODE_SCHEMA_UNAVAILABLE');
    return '"' + schema.replaceAll('"', '""') + '"';
  }

  private async scope(manager: EntityManager, request: AuthenticatedRequest) {
    // Hold current account/session locks until the query/read transaction commits.
    await this.auth.authenticateRequest(request, manager);
    if (!request.user) this.forbidden();
    if (request.user.mustChangePassword)
      throw new PublicHttpException(HttpStatus.FORBIDDEN, {
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Password change required',
      });
    const userId = request.user.id;
    const schema = this.schema();
    const roles: { site_id: string }[] = await manager.query(
      `SELECT site_id FROM ${schema}.user_role_assignment
      WHERE user_id=$1 AND role='SAFETY_OFFICER' AND site_id IS NOT NULL ORDER BY site_id,id FOR SHARE`,
      [userId],
    );
    if (!roles.length) this.forbidden();
    return { userId, siteIds: roles.map((role) => role.site_id) };
  }

  private forbidden(): never {
    throw new PublicHttpException(HttpStatus.FORBIDDEN, {
      code: 'FORBIDDEN',
      message: 'Forbidden',
    });
  }

  async list(
    request: AuthenticatedRequest,
    query: Record<string, unknown> = {},
  ): Promise<SafetyEpisodeInboxPage> {
    const { offset, limit, ...filter } = query;
    for (const key of ['siteId', 'recipientId', 'readStatus', 'alertStatus'] as const)
      if (query[key] !== undefined && typeof query[key] !== 'string') invalid();
    if (
      (offset !== undefined && typeof offset !== 'string') ||
      (limit !== undefined && typeof limit !== 'string')
    )
      invalid();
    const options = command(InboxFilter, filter),
      page = pagination(offset, limit);
    const siteId = options.siteId?.toLowerCase() ?? null,
      unreadOnly = options.readStatus === 'UNREAD';
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const actor = await this.scope(manager, request),
        schema = this.schema();
      if (siteId !== null && !actor.siteIds.includes(siteId)) this.forbidden();
      const params = [
        actor.userId,
        actor.siteIds,
        siteId,
        unreadOnly,
        options.recipientId ?? null,
        options.alertStatus ?? null,
      ];
      const eligible = `r.recipient_user_id=$1 AND r.site_id=ANY($2::uuid[]) AND ($3::uuid IS NULL OR r.site_id=$3)
        AND ($5::uuid IS NULL OR r.id=$5)
        AND EXISTS(SELECT 1 FROM ${schema}.safety_alert a WHERE a.episode_id=e.id AND a.site_id=e.site_id
          AND ($6::text IS NULL OR a.status::text=$6))`;
      const [counts]: { total: number; unread_count: number }[] = await manager.query(
        `SELECT
        count(*) FILTER(WHERE NOT $4::boolean OR r.seen_revision<e.content_revision)::int AS total,
        count(*) FILTER(WHERE r.seen_revision<e.content_revision)::int AS unread_count
        FROM ${schema}.safety_episode_recipient r JOIN ${schema}.safety_episode e ON e.id=r.episode_id AND e.site_id=r.site_id
        WHERE ${eligible}`,
        params,
      );
      const rows: InboxRow[] = await manager.query(
        `SELECT r.id,r.episode_id,r.seen_revision,r.first_delivered_at,r.updated_at,
        e.site_id,e.camera_id,e.event_id,e.person_observation_index,e.first_observed_at,e.last_observed_at,
        e.content_revision,e.collection_state,(SELECT count(*)::int FROM ${schema}.safety_alert a WHERE a.episode_id=e.id AND a.site_id=e.site_id) AS finding_count,
        jsonb_build_object('kind',CASE WHEN to_jsonb(e) ? 'subject_kind' THEN to_jsonb(e)->>'subject_kind' ELSE 'EVENT_LOCAL' END,
          'segmentId',to_jsonb(e)->>'tracking_segment_id','scopeSha256',to_jsonb(e)->>'tracking_scope_sha256') AS subject_metadata
        FROM ${schema}.safety_episode_recipient r JOIN ${schema}.safety_episode e ON e.id=r.episode_id AND e.site_id=r.site_id
        WHERE ${eligible} AND (NOT $4::boolean OR r.seen_revision<e.content_revision)
        ORDER BY r.first_delivered_at DESC,r.id DESC OFFSET $7 LIMIT $8`,
        [...params, page.offset, page.limit],
      );
      return {
        items: rows.map((row) => ({
          id: row.id,
          episode: {
            id: row.episode_id,
            siteId: row.site_id,
            cameraId: row.camera_id,
            subject: inboxSubject(row),
            configurationBundleId: null,
            firstObservedAt: row.first_observed_at.toISOString(),
            lastObservedAt: row.last_observed_at.toISOString(),
            contentRevision: row.content_revision,
            collectionState: row.collection_state,
            findingCount: row.finding_count,
          },
          seenRevision: row.seen_revision,
          unread: row.seen_revision < row.content_revision,
          firstDeliveredAt: row.first_delivered_at.toISOString(),
          updatedAt: row.updated_at.toISOString(),
        })),
        total: counts?.total ?? 0,
        unreadCount: counts?.unread_count ?? 0,
      };
    });
  }

  listFrames(
    request: AuthenticatedRequest,
    query: Record<string, unknown> & { includeUngrouped: 'true' },
  ): Promise<SafetyAlertInboxPage>;
  listFrames(
    request: AuthenticatedRequest,
    query?: Record<string, unknown>,
  ): Promise<SafetyFrameInboxPage>;
  async listFrames(
    request: AuthenticatedRequest,
    query: Record<string, unknown> = {},
  ): Promise<SafetyAlertInboxPage> {
    const { offset, limit, ...filter } = query;
    for (const key of [
      'siteId',
      'cameraId',
      'frameKey',
      'readStatus',
      'alertStatus',
      'alertType',
      'includeUngrouped',
    ] as const)
      if (query[key] !== undefined && typeof query[key] !== 'string') invalid();
    if (
      (offset !== undefined && typeof offset !== 'string') ||
      (limit !== undefined && typeof limit !== 'string')
    )
      invalid();
    const options = command(ExactFrameInboxFilter, filter);
    const page = pagination(offset, limit);
    const siteId = options.siteId?.toLowerCase() ?? null;
    const cameraId = options.cameraId?.toLowerCase() ?? null;

    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const actor = await this.scope(manager, request);
      const schema = this.schema();
      if (siteId !== null && !actor.siteIds.includes(siteId)) this.forbidden();
      // Episode anchors identify where a case first arose. Tracked partitions share
      // the frame ID within a generation scope. Older events retain their event ID.
      const [result]: SafetyAlertInboxPage[] = await manager.query(
        `WITH recipient_cases AS (
          SELECT r.id AS recipient_id, e.id AS episode_id, e.site_id, e.camera_id,
            CASE WHEN to_jsonb(o)->>'tracking_scope_sha256' IS NOT NULL
                       AND to_jsonb(o)->>'tracking_frame_id' IS NOT NULL
                 THEN 'tracked:' || (to_jsonb(o)->>'tracking_scope_sha256') || ':' || (to_jsonb(o)->>'tracking_frame_id')
                 ELSE 'event:' || e.event_id::text END AS frame_key,
            e.person_observation_index AS person_index, e.first_observed_at AS captured_at, e.content_revision,
            GREATEST(r.first_delivered_at, (SELECT max(a.created_at) FROM ${schema}.safety_alert a
              WHERE a.episode_id=e.id AND a.site_id=e.site_id)) AS latest_delivery_at,
            r.seen_revision < e.content_revision AS unread,
            (SELECT count(*)::int FROM ${schema}.safety_alert a
             WHERE a.episode_id=e.id AND a.site_id=e.site_id
               AND ($10::text IS NULL OR a.status::text=$10)
               AND ($12::text IS NULL OR a.alert_type::text=$12)) AS matched_alert_count,
            (SELECT count(*)::int FROM ${schema}.safety_alert a
             WHERE a.episode_id=e.id AND a.site_id=e.site_id AND a.alert_type='PPE_VIOLATION') AS finding_count,
            EXISTS(SELECT 1 FROM ${schema}.safety_alert a
             WHERE a.episode_id=e.id AND a.site_id=e.site_id
               AND a.alert_type='RESTRICTED_ZONE_INTRUSION') AS has_zone_finding
          FROM ${schema}.safety_episode_recipient r
          JOIN ${schema}.safety_episode e ON e.id=r.episode_id AND e.site_id=r.site_id
          LEFT JOIN ${schema}.ai_observation_event o
            ON o.event_id=e.event_id AND o.resolved_camera_id=e.camera_id
          WHERE r.recipient_user_id=$1 AND r.site_id=ANY($2::uuid[])
            AND ($3::uuid IS NULL OR r.site_id=$3)
            AND ($9::uuid IS NULL OR e.camera_id=$9)
        ), frames AS (
          SELECT site_id, camera_id, frame_key, min(captured_at) AS captured_at,
            max(latest_delivery_at) AS delivered_at, bool_or(unread) AS unread,
            sum(finding_count)::int AS finding_count,
            sum(matched_alert_count)::int AS matched_alert_count
          FROM recipient_cases WHERE finding_count > 0 OR has_zone_finding
          GROUP BY site_id, camera_id, frame_key
          HAVING ($7::text IS NULL OR frame_key=$7) AND sum(matched_alert_count)>0
        ), queue AS (
          SELECT site_id, camera_id, frame_key AS row_key, delivered_at, unread,
            jsonb_build_object('siteId', site_id, 'cameraId', camera_id, 'frameKey', frame_key,
              'siteName', (SELECT name FROM ${schema}.site WHERE id=frames.site_id),
              'cameraName', (SELECT name FROM ${schema}.camera WHERE id=frames.camera_id),
              'capturedAt', captured_at, 'unread', unread, 'findingCount', finding_count) || CASE WHEN $11::boolean
                THEN jsonb_build_object('matchedAlertCount', matched_alert_count)
                ELSE '{}'::jsonb END AS item
          FROM frames
          UNION ALL
          SELECT a.site_id, NULL::uuid, 'alert:' || a.id::text, a.last_detected_at, false,
            jsonb_build_object('alertId', a.id, 'siteId', a.site_id, 'siteName', s.name,
              'status', a.status, 'alertType', a.alert_type, 'candidateSubtype', a.candidate_subtype,
              'lastDetectedAt', a.last_detected_at)
          FROM ${schema}.safety_alert a JOIN ${schema}.site s ON s.id=a.site_id
          WHERE $11::boolean AND $7::text IS NULL AND $9::uuid IS NULL
            AND a.site_id=ANY($2::uuid[]) AND ($3::uuid IS NULL OR a.site_id=$3)
            AND ($10::text IS NULL OR a.status::text=$10)
            AND ($12::text IS NULL OR a.alert_type::text=$12)
            AND NOT EXISTS (SELECT 1 FROM recipient_cases r
              WHERE r.site_id=a.site_id AND r.episode_id=a.episode_id)
        ), visible AS MATERIALIZED (
          SELECT * FROM queue WHERE NOT $4::boolean OR unread
          ORDER BY delivered_at DESC, site_id, camera_id, row_key OFFSET $5 LIMIT $6
        )
        SELECT
          (SELECT count(*)::int FROM queue WHERE NOT $4::boolean OR unread) AS total,
          (SELECT count(*)::int FROM frames WHERE unread) AS "unreadCount",
          coalesce((SELECT jsonb_agg(
            CASE WHEN v.camera_id IS NULL THEN v.item
              ELSE v.item || jsonb_build_object('cases', (
                SELECT jsonb_agg(jsonb_build_object('recipientId', recipient_id, 'episodeId', episode_id,
                  'findingCount', finding_count, 'unread', unread, 'contentRevision', content_revision, 'zoneEntries', zone_entries, 'source', source)
                  || CASE WHEN finding_count > 0 THEN jsonb_build_object('ppeCandidateSubtypes', ppe_codes) ELSE '{}'::jsonb END
                  || CASE WHEN $11::boolean AND has_zone_finding THEN '{"hasZoneFinding":true}'::jsonb ELSE '{}'::jsonb END
                  || CASE WHEN frame_evidence IS NOT NULL THEN jsonb_build_object('frameEvidence', frame_evidence) ELSE '{}'::jsonb END
                  ORDER BY person_index, recipient_id)
                FROM (
                  SELECT c.*,
                    ARRAY(SELECT DISTINCT pa.candidate_subtype FROM ${schema}.safety_alert pa
                      WHERE pa.site_id=c.site_id AND pa.episode_id=c.episode_id
                        AND pa.alert_type='PPE_VIOLATION' AND pa.status NOT IN ('DISMISSED','CLOSED')
                        AND pa.candidate_subtype IN ('PPE_HARD_HAT_MISSING','PPE_SAFETY_VEST_MISSING',
                          'PPE_GLOVES_MISSING','PPE_BOOTS_MISSING','PPE_GOGGLES_MISSING','PPE_MASK_MISSING')
                      ORDER BY pa.candidate_subtype) AS ppe_codes,
                    (SELECT jsonb_build_object('alertId', a.id, 'eventId', e.event_id,
                      'personObservationIndex', e.person_observation_index,
                      'evidenceIndex', media.ordinality - 1, 'sha256', media.value->>'sha256')
                     FROM ${schema}.safety_alert a
                     JOIN ${schema}.alert_detection_mapping m ON m.alert_id=a.id
                     CROSS JOIN LATERAL jsonb_array_elements(o.raw_payload->'evidence') WITH ORDINALITY media
                     WHERE a.episode_id=e.id AND a.site_id=e.site_id AND m.event_id=e.event_id
                       AND m.person_observation_index=e.person_observation_index
                       AND to_jsonb(e)->>'subject_kind'='TRACKED'
                       AND $8::boolean
                       AND media.value->>'kind'='FRAME'
                     ORDER BY a.id, media.ordinality LIMIT 1) AS source,
                    (SELECT jsonb_build_object('alertId', a.id, 'eventId', e.event_id,
                        'evidenceIndex', media.ordinality - 1)
                     FROM ${schema}.safety_alert a
                     JOIN ${schema}.alert_detection_mapping m ON m.alert_id=a.id
                     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.raw_payload->'evidence')='array'
                       THEN o.raw_payload->'evidence' ELSE '[]'::jsonb END) WITH ORDINALITY media
                     WHERE $11::boolean AND coalesce(to_jsonb(e)->>'subject_kind','EVENT_LOCAL')='EVENT_LOCAL'
                       AND a.episode_id=e.id AND a.site_id=e.site_id AND m.event_id=e.event_id
                       AND m.person_observation_index=e.person_observation_index
                       AND media.value->>'kind'='FRAME' AND media.ordinality<=256
                     ORDER BY media.ordinality, a.id LIMIT 1) AS frame_evidence,
                    coalesce((SELECT jsonb_agg(jsonb_build_object(
                      'requestId', q.request_id, 'zoneId', q.zone_id, 'zoneName', qz.name,
                      'status', CASE WHEN a.provenance='SYNTHETIC_TEST' THEN 'UNAVAILABLE'
                        ELSE coalesce(a.outcome, 'PENDING') END,
                      'reasonCode', CASE WHEN a.provenance='SYNTHETIC_TEST' THEN 'AUTHORITY_UNAVAILABLE'
                        ELSE a.reason_code END,
                      'provenance', CASE WHEN a.provenance='SYNTHETIC_TEST' THEN 'UNAVAILABLE'
                        ELSE a.provenance END,
                      'laterFrame', q.event_id<>e.event_id AND NOT coalesce(
                        to_jsonb(qo)->>'tracking_frame_id'=to_jsonb(o)->>'tracking_frame_id'
                        AND to_jsonb(qo)->>'tracking_scope_sha256'=to_jsonb(o)->>'tracking_scope_sha256', false)
                    ) ORDER BY q.captured_at, q.zone_observation_index, q.request_id)
                    FROM ${schema}.zone_entry_assessment_request q
                    LEFT JOIN ${schema}.zone qz ON qz.id=q.zone_id AND qz.site_id=q.site_id
                    JOIN ${schema}.ai_observation_event qo ON qo.event_id=q.event_id
                      AND qo.resolved_camera_id=q.camera_id AND qo.payload_hash=q.payload_hash
                    LEFT JOIN ${schema}.zone_entry_assessment a
                      ON a.request_id=q.request_id AND a.site_id=q.site_id
                        AND a.event_id=q.event_id AND a.binding_hash=q.binding_hash
                    WHERE q.site_id=e.site_id AND q.camera_id=e.camera_id
                      AND ((q.event_id=e.event_id AND q.person_observation_index=e.person_observation_index)
                        OR ((a.outcome='DENIED' OR (a.outcome='UNAVAILABLE' AND a.reason_code='IDENTITY_UNAVAILABLE'))
                          AND a.provenance='TRUSTED_SERVICE' AND EXISTS(
                          SELECT 1 FROM ${schema}.safety_alert z
                          JOIN ${schema}.alert_detection_mapping m ON m.alert_id=z.id
                          WHERE z.episode_id=e.id AND z.site_id=e.site_id AND z.zone_id=q.zone_id
                            AND z.alert_type='RESTRICTED_ZONE_INTRUSION'
                            AND z.candidate_subtype=CASE a.reason_code
                              WHEN 'POLICY_PROHIBITED' THEN 'ZONE_ENTRY_PROHIBITED'
                              WHEN 'UNAUTHORIZED' THEN 'ZONE_ENTRY_UNAUTHORIZED'
                              WHEN 'IDENTITY_UNAVAILABLE' THEN 'ZONE_ENTRY_AUTHORIZATION_UNAVAILABLE' END
                            AND m.event_id=q.event_id AND m.person_observation_index=q.person_observation_index)))
                      AND q.requested_purpose='INITIAL_OBSERVATION_ASSESSMENT'),
                    '[]'::jsonb) AS zone_entries
                  FROM recipient_cases c
                  JOIN ${schema}.safety_episode e ON e.id=c.episode_id AND e.site_id=c.site_id
                  LEFT JOIN ${schema}.ai_observation_event o
                    ON o.event_id=e.event_id AND o.resolved_camera_id=e.camera_id
                  WHERE c.site_id=v.site_id AND c.camera_id=v.camera_id AND c.frame_key=v.row_key
                    AND (c.finding_count > 0 OR c.has_zone_finding)
                ) details
              )) END ORDER BY v.delivered_at DESC, v.site_id, v.camera_id, v.row_key)
          FROM visible v), '[]'::jsonb) AS items`,
        [
          actor.userId,
          actor.siteIds,
          siteId,
          options.readStatus === 'UNREAD',
          page.offset,
          page.limit,
          options.frameKey ?? null,
          this.trackedEvidenceEnabled(),
          cameraId,
          options.alertStatus ?? null,
          options.includeUngrouped === 'true',
          options.alertType ?? null,
        ],
      );
      if (!result) throw new Error('SAFETY_FRAME_INBOX_UNAVAILABLE');
      const frames = result.items.filter(
        (item): item is SafetyFrameInboxPage['items'][number] => 'cases' in item,
      );
      for (const site of new Set(frames.map((frame) => frame.siteId))) {
        const siteFrames = frames.filter((frame) => frame.siteId === site);
        const { suggestions: cached, sources } = await readCachedSafetyFaceBatch(
          manager,
          site,
          siteFrames.flatMap((frame) => frame.cases.map((item) => item.episodeId)),
        );
        const confirmed = await readConfirmedSafetyIdentities(
          manager,
          site,
          siteFrames.flatMap((frame) => frame.cases),
        );
        for (const frame of siteFrames)
          for (const item of frame.cases) {
            const suggestions = cached.get(item.episodeId);
            const identity = confirmed.get(item.episodeId);
            if (identity) item.confirmedIdentity = identity;
            else if (suggestions?.length) {
              item.faceSuggestions = suggestions;
              const link = sources.get(item.episodeId);
              if (
                item.findingCount > 0 &&
                link &&
                item.source &&
                link.eventId === item.source.eventId &&
                link.personObservationIndex === item.source.personObservationIndex &&
                link.sha256 === item.source.sha256
              ) {
                item.ppeFaceSource = link;
              }
            }
          }
      }
      return result;
    });
  }

  async read(
    request: AuthenticatedRequest,
    id: string,
    input: unknown,
  ): Promise<SafetyEpisodeReadResponse> {
    id = uuid(id).toLowerCase();
    const body = parseSafetyEpisodeReadCommand(input);
    if (!body) invalid('Expected a positive safe integer seenRevision and no other fields');
    const seenRevision = body.seenRevision;
    return this.db.transaction(async (manager) => {
      const actor = await this.scope(manager, request),
        schema = this.schema();
      // Episode first: material revisions and acknowledgement serialize on the same row.
      const [episode]: { id: string; content_revision: number }[] = await manager.query(
        `SELECT e.id,e.content_revision
        FROM ${schema}.safety_episode_recipient r JOIN ${schema}.safety_episode e ON e.id=r.episode_id AND e.site_id=r.site_id
        WHERE r.id=$1 AND r.recipient_user_id=$2 AND r.site_id=ANY($3::uuid[])
          AND EXISTS(SELECT 1 FROM ${schema}.safety_alert a WHERE a.episode_id=e.id AND a.site_id=e.site_id)
        FOR UPDATE OF e`,
        [id, actor.userId, actor.siteIds],
      );
      if (!episode) missing();
      if (seenRevision > episode.content_revision)
        conflict('Seen revision exceeds the current episode revision');
      const [updated]: { seen_revision: number }[] = await manager.query(
        `WITH updated AS (
        UPDATE ${schema}.safety_episode_recipient SET seen_revision=GREATEST(seen_revision,$2),
          updated_at=CASE WHEN seen_revision<$2 THEN clock_timestamp() ELSE updated_at END
        WHERE id=$1 AND recipient_user_id=$3 RETURNING seen_revision)
        SELECT seen_revision FROM updated`,
        [id, seenRevision, actor.userId],
      );
      if (!updated) missing();
      return {
        id,
        contentRevision: episode.content_revision,
        seenRevision: updated.seen_revision,
        unread: updated.seen_revision < episode.content_revision,
      };
    });
  }
}
