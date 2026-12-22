import 'reflect-metadata';
import type { SafetyFrameInboxPage } from '@smartsite/contracts/safety-episodes';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import { EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER } from '@smartsite/contracts/tracked-episode-frames';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { getDataSourceToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { AppModule } from '../../src/app.module.js';
import { configureApplication } from '../../src/configure-app.js';
import { createLoggerParams } from '../../src/observability/logger.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';
import { upgradeTrackedFixtureToV2 } from '../support/tracked-v2-fixture.js';
import { createTestConfig } from '../support/config.js';
import { WorkerEventAdmission1795046400002 } from '../../src/database/migrations/1795046400002-WorkerEventAdmission.js';
import { TrackedSubjectStorage1795046400003 } from '../../src/database/migrations/1795046400003-TrackedSubjectStorage.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { TrackedFramePrototypeStore } from '../../src/integrations/ai/tracked-frame-storage.js';
import { TrackedFrameAdmission } from '../../src/integrations/ai/tracked-frame-admission.js';
import { TrackedPpeEpisodeProjection } from '../../src/modules/safety/alerts/tracked-ppe-episode-projection.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { AuthService, type AuthenticatedRequest } from '../../src/modules/auth/auth.service.js';
import { AuthTokenService } from '../../src/modules/auth/auth-token.service.js';
import { UserAuthGuard } from '../../src/modules/auth/user-auth.guard.js';
import { readMf06FrameMedia } from '../../src/modules/safety/assessments/mf06-frame-media.reader.js';
import { readSealedMf06TrackedFrame } from '../../src/modules/safety/assessments/mf06-event-admission.js';
import { AutomaticSafetyFaceService } from '../../src/modules/safety/identity/automatic-safety-face.service.js';
import { enqueueSafetyFace } from '../../src/modules/safety/identity/enqueue-safety-face.js';
import {
  claimSafetyFaceJob,
  finishSafetyFaceJob,
  ownsSafetyFaceJob,
  readConfirmedSafetyIdentities,
} from '../../src/modules/safety/identity/safety-face-job-store.js';

for (const version of ['v1', 'v2-uppercase', 'v2-disabled-overlap'] as const)
  test(`${version}: tracked finding pages and JPEG reads retain exact original sources and recheck real account/session scope after IO`, async () => {
    const owned = createIsolatedTestDatabase(),
      db = owned.dataSource;
    const root = await mkdtemp(join(tmpdir(), 'smartsite-tracked-frames-'));
    let httpApp: NestExpressApplication | undefined;
    try {
      await owned.initialize();
      await db.transaction((m) => new WorkerEventAdmission1795046400002().up(m.queryRunner!));

      const f = await seedTrackedFrameFixture(db, ['HARD_HAT', 'SAFETY_VEST'], {
        hostId: 'face-host',
        sourceKind: 'LIVE',
        sourceRevision: 1,
        probeReceiptId: randomUUID(),
        activationCommandId: randomUUID(),
      });
      if (version !== 'v1') {
        await upgradeTrackedFixtureToV2(
          db,
          f,
          ['HARD_HAT', 'SAFETY_VEST'],
          version === 'v2-disabled-overlap'
            ? f.ppeRegionIds.filter((id) => id !== f.ppeRegionId)
            : [],
        );
        if (version === 'v2-uppercase') f.ppeRegionId = f.ppeRegionId!.toUpperCase();
      }
      const actor = randomUUID(),
        session = randomUUID(),
        role = randomUUID();
      await db.query(
        "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic reader','synthetic-non-login-hash')",
        [actor],
      );
      await db.query(
        "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SAFETY_OFFICER')",
        [role, actor, f.siteId],
      );
      await db.query(
        `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at)
      VALUES($1,$2,'WEB',$3,clock_timestamp(),clock_timestamp()+interval '1 hour')`,
        [session, actor, 'a'.repeat(64)],
      );
      const tokens = new AuthTokenService(new JwtService(), createTestConfig());
      const { accessToken } = await tokens.issueAccessToken(actor, session);
      const guard = new UserAuthGuard(new AuthService(db, tokens));
      const request = (): AuthenticatedRequest => ({
        headers: { authorization: `Bearer ${accessToken}` },
      });
      const { SafetyEpisodeInboxService } =
        await import('../../src/modules/safety/alerts/safety-episode-inbox.service.js');
      const inbox = new SafetyEpisodeInboxService(db, guard);
      // Existing EVENT_LOCAL-only schema has no candidate columns: list still executes safely.
      assert.equal((await inbox.list(request(), { siteId: f.siteId })).total, 0);
      await db.transaction((m) => new TrackedSubjectStorage1795046400003().up(m.queryRunner!));
      const authenticator = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
        profileSha256: 'a'.repeat(64),
        allowedCameraIds: [f.cameraId],
        clockToleranceMs: 1000,
        routeEpoch: '00000000-0000-4000-8000-000000000001',
      });
      const store = new TrackedFramePrototypeStore(authenticator, {
        pendingTtlMs: 30000,
        maxPendingFrames: 16,
        maxPendingParts: 32,
        maxPendingPayloadBytes: 100000,
      });
      const projection = new TrackedPpeEpisodeProjection(db);
      const admission = new TrackedFrameAdmission(
        authenticator,
        {
          firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
          maxCaptureGapMs: 10000,
          maxSourceSequenceGap: '1',
          maxSegmentRows: 32,
        },
        {
          async project(m, frame) {
            await projection.projectFrame(m, {
              siteId: f.siteId,
              cameraId: f.cameraId,
              scopeSha256: frame.scope.scopeSha256,
              coordinatorEventId: frame.coordinatorEventId,
            });
          },
        },
      );
      const segmentId = randomUUID(),
        otherSegmentId = randomUUID();
      const emit = async (
        sequence: string,
        ppeItem: string,
        trackId: number,
        previousEventId?: string,
      ) => {
        const base = f.event(0, 1, sequence);
        const bytes = await sharp({
          create: {
            width: 120,
            height: 80,
            channels: 3,
            background: previousEventId ? '#dd8822' : '#336699',
          },
        })
          .jpeg()
          .toBuffer();
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const payload = {
          ...base,
          observations: [
            {
              type: 'PERSON',
              trackId,
              boundingBox: {
                x1: 0.1,
                y1: 0.1,
                x2: 0.4,
                y2: 0.9,
                coordinateSpace: 'NORMALIZED_0_1',
              },
            },
            {
              type: 'PPE',
              trackId,
              ppeItem,
              status: 'MISSING',
              regionId: f.ppeRegionId!,
              geometryVersion: 1,
            },
            ...['MASK', 'FULL_BODY_HARNESS', 'LANYARD_HOOK', 'MASK'].map((item) => ({
              type: 'PPE',
              trackId,
              ppeItem: item,
              status: 'PRESENT',
              regionId: f.ppeRegionId!,
              geometryVersion: 1,
            })),
            ...(version === 'v2-disabled-overlap'
              ? [
                  {
                    type: 'PPE',
                    trackId,
                    ppeItem,
                    status: 'MISSING',
                    regionId: f.ppeRegionIds.find((id) => id !== f.ppeRegionId)!,
                    geometryVersion: 1,
                  },
                ]
              : []),
            {
              type: 'PERSON',
              trackId: trackId + 10000,
              boundingBox: {
                x1: 0.5,
                y1: 0.1,
                x2: 0.8,
                y2: 0.9,
                coordinateSpace: 'NORMALIZED_0_1',
              },
            },
            {
              type: 'PPE',
              trackId: trackId + 10000,
              ppeItem: 'GLOVES',
              status: 'PRESENT',
              regionId: f.ppeRegionId!,
              geometryVersion: 1,
            },
          ],
          evidence: [
            {
              kind: 'FRAME',
              uri: `local://evidence/${f.generation.streamSessionId}/${sequence}/${base.eventId}.jpg`,
              sha256,
            },
          ],
          continuity: {
            ...base.continuity,
            subjects: [
              {
                personObservationIndex: 0,
                segmentId,
                link: previousEventId
                  ? { kind: 'CONTINUE', previousEventId, previousPersonObservationIndex: 0 }
                  : { kind: 'START', reason: 'INITIAL' },
              },
              {
                personObservationIndex: version === 'v2-disabled-overlap' ? 7 : 6,
                segmentId: otherSegmentId,
                link: previousEventId
                  ? {
                      kind: 'CONTINUE',
                      previousEventId,
                      previousPersonObservationIndex: version === 'v2-disabled-overlap' ? 7 : 6,
                    }
                  : { kind: 'START', reason: 'INITIAL' },
              },
            ],
          },
        };
        const file = join(root, `${f.generation.streamSessionId}_${sequence}_${base.eventId}.jpg`);
        await writeFile(file, bytes);
        await store.store(db, payload, f.context, f.generation.secret);
        assert.equal(
          (
            await admission.process(
              db,
              {
                cameraId: f.cameraId,
                generationId: f.generation.workerGenerationId,
                streamSessionId: f.generation.streamSessionId,
                frameId: base.framePartition.frameId,
              },
              f.generation.secret,
            )
          ).kind,
          'SEALED',
        );
        return { payload, bytes, file, sha256 };
      };
      const first = await emit('9007199254740993', 'HARD_HAT', 1);
      const later = await emit('9007199254740994', 'SAFETY_VEST', 99, first.payload.eventId);
      const [{ id: episodeId }] = await db.query(
        'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
        [segmentId],
      );

      await db.query(
        'INSERT INTO safety_episode_recipient(id,episode_id,site_id,recipient_user_id) VALUES($1,$2,$3,$4)',
        [randomUUID(), episodeId, f.siteId, actor],
      );

      const inboxPage = await inbox.list(request(), { siteId: f.siteId });
      assert.equal(inboxPage.items.length, 1);
      assert.deepEqual(inboxPage.items[0]!.episode.subject, {
        kind: 'TRACKED',
        segmentId,
        scopeSha256: (
          await db.query('SELECT tracking_scope_sha256 AS scope FROM safety_episode WHERE id=$1', [
            episodeId,
          ])
        )[0].scope,
      });
      const { TrackedEpisodeFrameQuery } =
        await import('../../src/modules/safety/alerts/tracked-episode-frame-query.js');
      const reader = new TrackedEpisodeFrameQuery(db, guard, root);
      const page = await reader.pageObservations(request(), f.siteId, episodeId, { limit: 1 });
      assert.equal(page.total, 2);
      assert.equal(page.hasMore, true);
      assert.equal(page.throughSequence, '9007199254740994');
      assert.equal(page.items[0]!.eventId, later.payload.eventId);
      assert.deepEqual(page.items[0]!.observationIndexes, [1]);
      assert.equal(Object.hasOwn(page.items[0]!, 'observedPpe'), false);
      const enriched = await reader.pageObservations(request(), f.siteId, episodeId, {
        limit: 1,
        includeObservedPpe: true,
      });
      assert.deepEqual(enriched.items[0]!.observedPpe, [
        { ppeItem: 'SAFETY_VEST', status: 'MISSING' },
        { ppeItem: 'MASK', status: 'PRESENT' },
        { ppeItem: 'FULL_BODY_HARNESS', status: 'PRESENT' },
        { ppeItem: 'LANYARD_HOOK', status: 'PRESENT' },
      ]);
      await assert.rejects(
        reader.pageObservations(request(), randomUUID(), episodeId, {
          includeObservedPpe: true,
        }),
      );
      await emit('9007199254740995', 'HARD_HAT', 500, later.payload.eventId);
      const second = await reader.pageObservations(request(), f.siteId, episodeId, {
        offset: 1,
        limit: 1,
        throughSequence: page.throughSequence,
      });
      assert.equal(second.hasMore, false);
      assert.equal(second.total, 2); // Appending frames cannot shift a fenced historical page.
      assert.equal(second.items[0]!.eventId, first.payload.eventId);
      assert.equal(second.items[0]!.sourceSequence, '9007199254740993');
      assert.ok(!JSON.stringify([page, second]).includes('local://'));
      const source = {
        alertId: page.items[0]!.alertId,
        eventId: later.payload.eventId,
        personObservationIndex: 0,
        evidenceIndex: 0,
      };
      // A delayed matcher cannot finalize a later observation as the original PPE subject.
      assert.deepEqual(
        await db.transaction((manager) =>
          reader.automaticFaceSource(manager, f.siteId, episodeId, 'SAFETY_MF05', source),
        ),
        { state: 'UNAVAILABLE' },
      );
      const content = await reader.read(request(), f.siteId, episodeId, source);
      assert.deepEqual(content.bytes, later.bytes);
      assert.equal(content.frameSha256, later.sha256);
      const config = createTestConfig({
        LOG_FORMAT: 'json',
        EVIDENCE_LOCAL_ROOT: root,
        DATABASE_SCHEMA: db.driver.schema,
        SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16',
        SAFETY_TRACKED_HISTORY_READ_ENABLED: 'true',
      });
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(ConfigService)
        .useValue(config)
        .overrideProvider(PARAMS_PROVIDER_TOKEN)
        .useValue(createLoggerParams(config, { write: () => undefined }))
        .overrideProvider(getDataSourceToken())
        .useValue(db)
        .overrideProvider(DataSource)
        .useValue(db)
        .compile();
      httpApp = module.createNestApplication<NestExpressApplication>({
        bufferLogs: true,
        bodyParser: false,
      });
      await configureApplication(httpApp);
      await httpApp.listen(0, '127.0.0.1');
      const endpoint = `${await httpApp.getUrl()}/api/v1/sites/${f.siteId}/safety-episodes/${episodeId}`;
      const headers = { Authorization: `Bearer ${accessToken}` };
      const inboxEndpoint = `${await httpApp.getUrl()}/api/v1/me/safety-episode-inbox`;
      // Exercise the same short page and authenticated route used by the Safety bell.
      const bellUrl = `${inboxEndpoint}/frames?limit=3&siteId=${f.siteId}`;
      const bellCase = async () => {
        const response = await fetch(bellUrl, { headers });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const page: SafetyFrameInboxPage = await response.json();
        const entry = page.items
          .flatMap((frame) => frame.cases)
          .find((item) => item.episodeId === episodeId);
        assert.ok(entry);
        return entry;
      };
      assert.equal((await fetch(bellUrl)).status, 401);
      assert.equal((await fetch(bellUrl.replace(f.siteId, randomUUID()), { headers })).status, 403);
      const inboxHttp = await fetch(`${inboxEndpoint}?siteId=${f.siteId}`, { headers });
      assert.equal(inboxHttp.status, 200);
      const inboxBody = await inboxHttp.json();
      assert.equal(inboxBody.items[0].episode.subject.kind, 'TRACKED');
      const displayedRevision: number = inboxBody.items[0].episode.contentRevision;
      // Exercise the existing human review transaction on a synthetic TRACKED finding.
      const { SafetyAlertReviewService } =
        await import('../../src/modules/safety/alerts/safety-alert-review.service.js');
      const { AlertStatus } = await import('../../src/database/entities/enums.js');
      const reviews = new SafetyAlertReviewService(db);
      const reviewCommand: import('../../src/modules/safety/alerts/safety-alert-review.service.js').ReviewSafetyAlertCommand =
        {
          commandId: randomUUID(),
          expectedRevision: 0,
          targetStatus: AlertStatus.DISMISSED,
          reason: 'Synthetic fixture review, not a real observation judgement',
        };
      assert.equal(
        (await reviews.review(f.siteId, source.alertId, actor, reviewCommand)).replayed,
        false,
      );
      assert.equal(
        (await reviews.review(f.siteId, source.alertId, actor, reviewCommand)).replayed,
        true,
      );
      const readHttp = await fetch(`${inboxEndpoint}/${inboxBody.items[0].id}/read`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ seenRevision: displayedRevision }),
      });
      assert.equal(readHttp.status, 200);
      assert.deepEqual(await readHttp.json(), {
        id: inboxBody.items[0].id,
        contentRevision: displayedRevision + 1,
        seenRevision: displayedRevision,
        unread: true,
      });
      const initialAlertRevisions = await db.query(
        'SELECT revision FROM safety_alert WHERE episode_id=$1',
        [episodeId],
      );
      assert.deepEqual(
        [...new Set(initialAlertRevisions.map((row: { revision: number }) => row.revision))].sort(),
        [0, 1],
      );
      const trackedDetail = await fetch(`${endpoint}/tracked`, { headers });
      assert.equal(trackedDetail.status, 200, await trackedDetail.clone().text());
      assert.match(trackedDetail.headers.get('vary') ?? '', /\bAccept\b/i);
      const trackedBody = await trackedDetail.json();
      assert.equal(trackedBody.episodeId, episodeId);
      assert.equal(trackedBody.siteId, f.siteId);
      assert.equal(trackedBody.subject.kind, 'TRACKED');
      assert.equal(trackedBody.subject.segmentId, segmentId);
      assert.equal(trackedBody.findings.length, 2);
      // Default request without opt-in Accept preserves exact 7-field response for old strict consumers.
      assert.ok(
        trackedBody.findings.every((finding: object) => !Object.hasOwn(finding, 'incidentId')),
      );
      const optInHeaders = { ...headers, Accept: EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER };
      const trackedOptInRes = await fetch(`${endpoint}/tracked`, { headers: optInHeaders });
      assert.equal(trackedOptInRes.status, 200);
      const trackedOptInBody = await trackedOptInRes.json();
      assert.ok(
        trackedOptInBody.findings.every(
          (finding: { incidentId: string | null }) => finding.incidentId === null,
        ),
      );
      const linkedIncidentId = randomUUID();
      await db.query(
        `INSERT INTO incident(id,site_id,title,description,severity,status,occurred_at,reported_by) VALUES($1,$2,'Synthetic tracked link','Synthetic detail test','LOW','OPEN',now(),$3)`,
        [linkedIncidentId, f.siteId, actor],
      );
      await db.query('UPDATE safety_alert SET incident_id=$1 WHERE id=$2', [
        linkedIncidentId,
        source.alertId,
      ]);
      // Even after linking, default Accept still omits incidentId so old strict clients never fail.
      const trackedDefaultAfterLink = await (
        await fetch(`${endpoint}/tracked`, { headers })
      ).json();
      assert.ok(
        trackedDefaultAfterLink.findings.every(
          (finding: object) => !Object.hasOwn(finding, 'incidentId'),
        ),
      );
      const trackedLinkedRes = await fetch(`${endpoint}/tracked`, { headers: optInHeaders });
      assert.equal(trackedLinkedRes.status, 200);
      const trackedLinkedBody = await trackedLinkedRes.json();
      assert.equal(
        trackedLinkedBody.findings.find(
          (finding: { alertId: string; incidentId: string | null }) =>
            finding.alertId === source.alertId,
        )?.incidentId,
        linkedIncidentId,
      );
      assert.equal(
        trackedLinkedBody.findings.find(
          (finding: { alertId: string; incidentId: string | null }) =>
            finding.alertId !== source.alertId,
        )?.incidentId,
        null,
      );
      await db.query('UPDATE safety_alert SET incident_id=NULL WHERE id=$1', [source.alertId]);
      await db.query('DELETE FROM incident WHERE id=$1', [linkedIncidentId]);
      assert.equal(
        trackedBody.findings.reduce(
          (n: number, finding: { observationCount: number }) => n + finding.observationCount,
          0,
        ),
        3,
      );
      assert.equal('identityDecision' in trackedBody, false);
      assert.equal('eventId' in trackedBody.subject, false);
      assert.ok(trackedBody.findings.every((finding: object) => !('evidenceRefs' in finding)));
      assert.equal((await fetch(`${endpoint}/tracked?identity=true`, { headers })).status, 400);
      assert.equal((await fetch(`${endpoint}/tracked`)).status, 401);
      assert.equal(
        (await fetch(`${endpoint.replace(f.siteId, randomUUID())}/tracked`, { headers })).status,
        403,
      );
      const identityUrl = `${endpoint}/findings/${source.alertId}/events/${source.eventId}/identity?personObservationIndex=0&evidenceIndex=0`;
      const noDecisionResponse = await fetch(identityUrl, { headers });
      assert.equal(noDecisionResponse.status, 200);
      const noDecision = await noDecisionResponse.json();
      assert.equal(noDecision.revision, 0);
      assert.equal(noDecision.latestDecision, null);
      assert.equal(noDecision.subjectRef.eventId, later.payload.eventId);
      assert.equal(noDecision.subjectRef.trackId, 99);
      const noDecisionCard = await fetch(identityUrl.replace('/identity?', '/identity-card?'), {
        headers,
      });
      assert.equal(noDecisionCard.status, 200);
      assert.equal((await noDecisionCard.json()).worker, null);
      const firstSource = {
        alertId: second.items[0]!.alertId,
        eventId: first.payload.eventId,
        personObservationIndex: 0,
        evidenceIndex: 0,
      };
      const firstRef = {
        eventId: first.payload.eventId,
        personObservationIndex: 0,
        payloadHash: computeCanonicalPayloadHash(first.payload),
        cameraId: f.cameraId,
        cameraExternalId: first.payload.cameraExternalId,
        streamSessionId: first.payload.streamSessionId,
        capturedAt: first.payload.capturedAt,
        trackId: 1,
        personBoundingBox: first.payload.observations[0]!.boundingBox,
      };
      const suggestionUrl = firstIdentityUrlFor(firstSource);
      function firstIdentityUrlFor(source: typeof firstSource) {
        return `${endpoint}/findings/${source.alertId}/events/${source.eventId}/face-suggestion?personObservationIndex=0&evidenceIndex=0`;
      }
      assert.equal((await fetch(suggestionUrl, { method: 'POST' })).status, 401);
      assert.equal(
        (await fetch(suggestionUrl.replace(f.siteId, randomUUID()), { method: 'POST', headers }))
          .status,
        403,
      );
      assert.deepEqual(await (await fetch(suggestionUrl, { method: 'POST', headers })).json(), {
        state: 'UNAVAILABLE',
      });
      const faceWorkerId = randomUUID(),
        faceProfileId = randomUUID();
      await db.query(
        "INSERT INTO worker(id,site_id,external_id,display_name) VALUES($1,$2,'FACE-SAMPLE','Synthetic suggested worker')",
        [faceWorkerId, f.siteId],
      );
      await db.query(
        `INSERT INTO face_profile(id,worker_id,encrypted_template,profile_reference_hash,model_version,status,consent_version,consented_at,created_by_user_id,consent_method)
        VALUES($1,$2,$3,$4,'synthetic-v1','ACTIVE','enrollment-v1','2024-01-01T00:00:00Z',$5,'SUPERVISED_WORKER_CONFIRMATION')`,
        [faceProfileId, faceWorkerId, 'x'.repeat(128), 'd'.repeat(64), actor],
      );
      const [{ safety_revision: faceRevision }] = await db.query(
        'SELECT safety_revision FROM face_profile WHERE id=$1',
        [faceProfileId],
      );
      await db.query(
        `INSERT INTO safety_face_consent(id,profile_id,profile_revision,purpose,consent_version,consent_method,consented_at,source_record_id,source_record_hash,recorded_by_user_id)
        VALUES($1,$2,$3,'SAFETY_MF05','safety-v1','SUPERVISED_WORKER_CONFIRMATION','2024-01-01T00:00:00Z',$4,$5,$6)`,
        [randomUUID(), faceProfileId, faceRevision, randomUUID(), 'e'.repeat(64), actor],
      );
      let faceCalls = 0;
      const suggestionReader = new TrackedEpisodeFrameQuery(
        db,
        guard,
        root,
        undefined,
        undefined,
        undefined,
        {
          findForReview: async () => ({
            id: faceWorkerId,
            siteId: f.siteId,
            externalId: 'FACE-SAMPLE',
            displayName: 'Synthetic suggested worker',
            isActive: true,
          }),
          listForReview: async () => ({ items: [], total: 0 }),
        },
      );
      const automaticFace = new AutomaticSafetyFaceService(
        db,
        suggestionReader,
        () => [{ id: 'face-host', siteIds: [f.siteId] }],
        {
          modelVersion: 'synthetic-v1',
          matcher: {
            match: async (value) => {
              faceCalls++;
              assert.equal(value.purpose, 'SAFETY_MF05');
              assert.equal(value.siteId, f.siteId);
              return {
                state: 'CANDIDATE_REFERENCE',
                profileReferenceHash: 'd'.repeat(64),
                profileRevision: faceRevision,
                modelVersion: 'synthetic-v1',
                scoreBand: 'HIGH',
              };
            },
          },
        },
      );
      const [beforeSuggestion] = await db.query(
        'SELECT content_revision FROM safety_episode WHERE id=$1',
        [episodeId],
      );
      const drainRequest = { schemaVersion: '1.0.0', siteId: f.siteId, context: f.context };
      assert.equal(
        (
          await suggestionReader.prepareAutomaticFace(
            f.siteId,
            episodeId,
            'SAFETY_MF05',
            AbortSignal.timeout(4000),
          )
        ).state,
        'READY',
      );
      await assert.rejects(() => automaticFace.drain(drainRequest, 'invalid'));
      await assert.rejects(() =>
        automaticFace.drain({ ...drainRequest, siteId: randomUUID() }, f.generation.secret),
      );
      assert.deepEqual(await automaticFace.drain(drainRequest, f.generation.secret), {
        schemaVersion: '1.0.0',
        state: 'PROCESSED',
        processed: 1,
      });
      assert.equal(
        faceCalls,
        1,
        JSON.stringify(
          await db.query('SELECT episode_id,purpose,status,attempts FROM safety_episode_face_job'),
        ),
      );
      assert.equal(
        (
          await db.query('SELECT status FROM safety_episode_face_job WHERE episode_id=$1', [
            episodeId,
          ])
        )[0]?.status,
        'SUGGESTED',
      );
      // The inbox already includes Worker information before any case Face read.
      const automaticInbox = await inbox.listFrames(request(), { siteId: f.siteId });
      assert.equal((await bellCase()).confirmedIdentity, undefined);
      const automaticCase = automaticInbox.items
        .flatMap((frame) => frame.cases)
        .find((item) => item.episodeId === episodeId);
      assert.equal(automaticCase?.faceSuggestions?.[0]?.worker.id, faceWorkerId);
      assert.equal(automaticCase?.ppeFaceSource, undefined);
      const exactCase = await bellCase();
      assert.ok(exactCase.source);
      assert.deepEqual(exactCase.ppeFaceSource, {
        eventId: exactCase.source.eventId,
        personObservationIndex: exactCase.source.personObservationIndex,
        sha256: exactCase.source.sha256,
      });
      assert.equal(faceCalls, 1);
      assert.deepEqual(await automaticFace.drain(drainRequest, f.generation.secret), {
        schemaVersion: '1.0.0',
        state: 'IDLE',
        processed: 0,
      });
      const suggested = await suggestionReader.faceSuggestion(
        request(),
        f.siteId,
        episodeId,
        firstSource,
      );
      assert.equal(suggested.state, 'SUGGESTED');
      if (suggested.state === 'SUGGESTED') {
        assert.equal(suggested.worker.id, faceWorkerId);
        assert.equal(suggested.identityEstablished, false);
        assert.equal(suggested.authorityEstablished, false);
      }
      assert.equal(faceCalls, 1);
      assert.deepEqual(
        (await db.query('SELECT content_revision FROM safety_episode WHERE id=$1', [episodeId]))[0],
        beforeSuggestion,
      );
      await db.query(
        "UPDATE face_profile SET status='REVOKED',revoked_at=clock_timestamp() WHERE id=$1",
        [faceProfileId],
      );
      assert.ok(
        (await inbox.listFrames(request(), { siteId: f.siteId })).items.every((frame) =>
          frame.cases.every((item) => !item.faceSuggestions),
        ),
      );
      // Independent purpose leases survive restart, cannot be finalized by an old owner,
      // and stop retrying after three attempts. Re-enqueue never resets the attempt count.
      await db.transaction((m) => enqueueSafetyFace(m, f.siteId, episodeId, 'SAFETY_MF06'));
      const claims = await Promise.all(
        [0, 1].map(() => db.transaction((m) => claimSafetyFaceJob(m, f.siteId, f.cameraId))),
      );
      assert.equal(claims.filter(Boolean).length, 1);
      const oldLease = claims.find((job) => job !== null)!;
      await db.query(
        "UPDATE safety_episode_face_job SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE episode_id=$1 AND purpose='SAFETY_MF06'",
        [episodeId],
      );
      const newLease = await db.transaction((m) => claimSafetyFaceJob(m, f.siteId, f.cameraId));
      assert.ok(newLease);
      assert.notEqual(newLease.leaseId, oldLease.leaseId);
      assert.equal(newLease.attempts, 2);
      await db.transaction(async (m) => {
        assert.equal(await ownsSafetyFaceJob(m, oldLease), false);
        assert.equal(await finishSafetyFaceJob(m, oldLease, null), false);
        assert.equal(await ownsSafetyFaceJob(m, newLease), true);
        await finishSafetyFaceJob(m, newLease, null);
      });
      await db.query(
        "UPDATE safety_episode_face_job SET available_at=clock_timestamp() WHERE episode_id=$1 AND purpose='SAFETY_MF06'",
        [episodeId],
      );
      const lastLease = await db.transaction((m) => claimSafetyFaceJob(m, f.siteId, f.cameraId));
      assert.ok(lastLease);
      assert.equal(lastLease.attempts, 3);
      await db.transaction((m) => finishSafetyFaceJob(m, lastLease, null));
      await db.transaction((m) => enqueueSafetyFace(m, f.siteId, episodeId, 'SAFETY_MF06'));
      assert.equal(await db.transaction((m) => claimSafetyFaceJob(m, f.siteId, f.cameraId)), null);
      assert.deepEqual(
        await suggestionReader.faceSuggestion(request(), f.siteId, episodeId, firstSource),
        { state: 'UNAVAILABLE' },
      );
      const resolutionId = randomUUID(),
        decisionId = randomUUID();
      await db.query(
        `INSERT INTO observation_identity_resolution(id,event_id,person_observation_index,site_id,payload_hash,subject_ref)
      VALUES($1,$2,0,$3,$4,$5::jsonb)`,
        [
          resolutionId,
          first.payload.eventId,
          f.siteId,
          firstRef.payloadHash,
          JSON.stringify(firstRef),
        ],
      );
      await db.query(
        `INSERT INTO observation_identity_decision(id,resolution_id,site_id,actor_user_id,revision,expected_revision,command_hash,action,reason)
      VALUES($1,$2,$3,$4,1,0,$5,'CLEAR','Synthetic exact observation fixture')`,
        [decisionId, resolutionId, f.siteId, actor, 'b'.repeat(64)],
      );
      await db.query(
        'UPDATE observation_identity_resolution SET revision=1,current_decision_id=$2 WHERE id=$1',
        [resolutionId, decisionId],
      );
      const firstIdentityUrl = `${endpoint}/findings/${firstSource.alertId}/events/${firstSource.eventId}/identity?personObservationIndex=0&evidenceIndex=0`;
      const firstDecision = await fetch(firstIdentityUrl, { headers });
      assert.equal(firstDecision.status, 200);
      const firstDecisionBody = await firstDecision.json();
      assert.equal(firstDecisionBody.revision, 1);
      assert.equal(firstDecisionBody.latestDecision.action, 'CLEAR');
      assert.equal((await bellCase()).confirmedIdentity, undefined);
      const clearedInbox = await new SafetyEpisodeInboxService(db, guard, () => true).listFrames(
        request(),
        { siteId: f.siteId },
      );
      assert.ok(
        clearedInbox.items.flatMap((frame) => frame.cases).every((item) => !item.confirmedIdentity),
      );

      const callsBeforeHumanReview = faceCalls;
      assert.deepEqual(
        await suggestionReader.faceSuggestion(request(), f.siteId, episodeId, firstSource),
        { state: 'HUMAN_REVIEWED' },
      );
      assert.equal(faceCalls, callsBeforeHumanReview);
      assert.equal(firstDecisionBody.latestDecision.workerId, null);
      assert.equal(firstDecisionBody.latestDecision.subjectRef.eventId, first.payload.eventId);
      assert.equal(
        (
          await (
            await fetch(firstIdentityUrl.replace('/identity?', '/identity-card?'), { headers })
          ).json()
        ).worker,
        null,
      );
      assert.equal((await (await fetch(identityUrl, { headers })).json()).latestDecision, null);
      const workerId = randomUUID(),
        resolvedId = randomUUID();
      await db.query(
        "INSERT INTO worker(id,site_id,external_id,display_name) VALUES($1,$2,$1::uuid::text,'Synthetic worker')",
        [workerId, f.siteId],
      );
      await db.query(
        `INSERT INTO observation_identity_decision(id,resolution_id,site_id,actor_user_id,revision,expected_revision,command_hash,action,worker_id,evidence_index,evidence_sha256,reason)
      VALUES($1,$2,$3,$4,2,1,$5,'RESOLVE',$6,0,$7,'Synthetic exact resolution fixture')`,
        [resolvedId, resolutionId, f.siteId, actor, 'c'.repeat(64), workerId, first.sha256],
      );
      await db.query(
        'UPDATE observation_identity_resolution SET revision=2,current_decision_id=$2 WHERE id=$1',
        [resolutionId, resolvedId],
      );
      const resolved = await (await fetch(firstIdentityUrl, { headers })).json();
      assert.equal(resolved.latestDecision.action, 'RESOLVE');
      assert.equal(resolved.latestDecision.workerId, workerId);
      assert.equal(resolved.latestDecision.evidenceSha256, first.sha256);
      assert.equal('worker' in resolved, false); // Old response stays compatible with strict clients.
      const cardUrl = firstIdentityUrl.replace('/identity?', '/identity-card?');
      const cardResponse = await fetch(cardUrl, { headers });
      assert.equal(cardResponse.status, 200);
      const card = await cardResponse.json();
      assert.deepEqual(card.worker, {
        id: workerId,
        siteId: f.siteId,
        externalId: workerId,
        displayName: 'Synthetic worker',
        isActive: true,
      });
      assert.equal(card.latestDecision.id, resolvedId);
      const confirmed = await bellCase();
      assert.equal(confirmed.confirmedIdentity?.worker.displayName, 'Synthetic worker');
      assert.equal(confirmed.confirmedIdentity?.worker.id, workerId);
      assert.equal(confirmed.confirmedIdentity?.source.eventId, first.payload.eventId);
      assert.equal(confirmed.confirmedIdentity?.verificationMethod, 'MANUAL');
      assert.equal(confirmed.faceSuggestions, undefined);
      assert.ok(confirmed.source);
      assert.equal(
        (
          await db.transaction((manager) =>
            readConfirmedSafetyIdentities(manager, randomUUID(), [confirmed]),
          )
        ).size,
        0,
      );
      assert.equal(
        (
          await db.transaction((manager) =>
            readConfirmedSafetyIdentities(manager, f.siteId, [
              { ...confirmed!, source: { ...source, sha256: later.sha256 } },
            ]),
          )
        ).size,
        0,
      );

      assert.equal((await fetch(cardUrl)).status, 401);
      assert.equal((await fetch(cardUrl.replace(f.siteId, randomUUID()), { headers })).status, 403);
      await db.query('UPDATE worker SET is_active=false WHERE id=$1', [workerId]);
      assert.equal((await bellCase())?.confirmedIdentity, undefined);
      assert.equal((await (await fetch(cardUrl, { headers })).json()).worker.isActive, false);
      await db.query('UPDATE worker SET is_active=true WHERE id=$1', [workerId]);
      const unavailableReader = new TrackedEpisodeFrameQuery(
        db,
        guard,
        root,
        undefined,
        undefined,
        undefined,
        {
          findForReview: async () => null,
          listForReview: async () => ({ items: [], total: 0 }),
        },
      );
      assert.equal(
        (await unavailableReader.identityCard(request(), f.siteId, episodeId, firstSource)).worker,
        null,
      );
      assert.equal((await (await fetch(identityUrl, { headers })).json()).latestDecision, null);
      const badDecisionId = randomUUID();
      await db.query(
        `INSERT INTO observation_identity_decision(id,resolution_id,site_id,actor_user_id,revision,expected_revision,command_hash,action,worker_id,evidence_index,evidence_sha256,reason)
      VALUES($1,$2,$3,$4,3,2,$5,'RESOLVE',$6,0,$7,'Synthetic inconsistent evidence fixture')`,
        [badDecisionId, resolutionId, f.siteId, actor, 'd'.repeat(64), workerId, 'f'.repeat(64)],
      );
      await db.query(
        'UPDATE observation_identity_resolution SET revision=3,current_decision_id=$2 WHERE id=$1',
        [resolutionId, badDecisionId],
      );
      assert.equal((await fetch(firstIdentityUrl, { headers })).status, 409);
      assert.equal((await bellCase())?.confirmedIdentity, undefined);
      const staleReader = new TrackedEpisodeFrameQuery(db, guard, root);
      staleReader.identity = async () => resolved; // The first snapshot preceded the revision change above.
      await assert.rejects(
        staleReader.identityCard(request(), f.siteId, episodeId, firstSource),
        /Identity changed/,
      );
      assert.equal((await fetch(`${identityUrl}&representation=SUBJECT`, { headers })).status, 400);
      assert.equal((await fetch(identityUrl)).status, 401);
      assert.equal(
        (await fetch(identityUrl.replace(f.siteId, randomUUID()), { headers })).status,
        403,
      );
      await db.query("UPDATE user_role_assignment SET role='ADMIN',site_id=NULL WHERE id=$1", [
        role,
      ]);
      assert.equal((await fetch(firstIdentityUrl, { headers })).status, 403);
      assert.equal((await fetch(cardUrl, { headers })).status, 403);
      await db.query(
        "UPDATE user_role_assignment SET role='SAFETY_OFFICER',site_id=$2 WHERE id=$1",
        [role, f.siteId],
      );
      const badRef = { ...noDecision.subjectRef, trackId: 1 };
      await db.query(
        `INSERT INTO observation_identity_resolution(id,event_id,person_observation_index,site_id,payload_hash,subject_ref)
      VALUES($1,$2,0,$3,$4,$5::jsonb)`,
        [
          randomUUID(),
          later.payload.eventId,
          f.siteId,
          noDecision.subjectRef.payloadHash,
          JSON.stringify(badRef),
        ],
      );
      assert.equal((await fetch(identityUrl, { headers })).status, 409);
      const httpPage = await fetch(`${endpoint}/observations?limit=1`, { headers });
      assert.equal(httpPage.status, 200);
      assert.equal(httpPage.headers.get('cache-control'), 'no-store');
      assert.equal((await httpPage.json()).throughSequence, '9007199254740995');
      const mediaEndpoint = `${endpoint}/findings/${source.alertId}/events/${source.eventId}/frame?personObservationIndex=0&evidenceIndex=0`;
      const httpFrame = await fetch(mediaEndpoint, { headers });
      assert.equal(httpFrame.status, 200);
      assert.equal(httpFrame.headers.get('content-type'), 'image/jpeg');
      assert.equal(httpFrame.headers.get('cache-control'), 'private, no-store');
      assert.equal(httpFrame.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(httpFrame.headers.get('x-smartsite-frame-sha256'), later.sha256);
      assert.equal(httpFrame.headers.get('x-smartsite-content-sha256'), later.sha256);
      assert.equal(httpFrame.headers.get('x-smartsite-media-representation'), 'FRAME');
      assert.deepEqual(Buffer.from(await httpFrame.arrayBuffer()), later.bytes);
      config.set('SAFETY_TRACKED_HISTORY_READ_ENABLED', false);
      assert.equal((await fetch(`${endpoint}/observations?limit=1`, { headers })).status, 404);
      assert.equal((await fetch(mediaEndpoint, { headers })).status, 404);
      config.set('SAFETY_TRACKED_HISTORY_READ_ENABLED', true);
      const httpCrop = await fetch(`${mediaEndpoint}&representation=SUBJECT`, { headers });
      assert.equal(httpCrop.status, 200);
      const httpCropBytes = Buffer.from(await httpCrop.arrayBuffer());
      assert.notDeepEqual(httpCropBytes, later.bytes);
      assert.equal(httpCrop.headers.get('x-smartsite-frame-sha256'), later.sha256);
      assert.equal(
        httpCrop.headers.get('x-smartsite-content-sha256'),
        createHash('sha256').update(httpCropBytes).digest('hex'),
      );
      assert.equal(httpCrop.headers.get('x-smartsite-media-representation'), 'SUBJECT');
      assert.equal(
        (await fetch(`${endpoint}/observations?limit=1&limit=2`, { headers })).status,
        400,
      );
      assert.equal((await fetch(`${mediaEndpoint}&representation=FACE`, { headers })).status, 400);
      assert.equal((await fetch(`${endpoint}/observations`)).status, 401);
      assert.equal(
        (await fetch(endpoint.replace(f.siteId, randomUUID()) + '/observations', { headers }))
          .status,
        403,
      );
      const crop = await reader.read(request(), f.siteId, episodeId, source, 'SUBJECT');
      assert.equal(crop.frameSha256, later.sha256);
      assert.notEqual(crop.sha256, later.sha256);
      await assert.rejects(
        reader.read(request(), f.siteId, episodeId, { ...source, eventId: first.payload.eventId }),
      );
      await assert.rejects(reader.pageObservations(request(), randomUUID(), episodeId));
      await assert.rejects(reader.pageObservations(request(), f.siteId, episodeId, { limit: 0 }));
      await writeFile(join(root, 'sha-mismatch-fixture.jpg'), first.bytes);
      await writeFile(later.file, first.bytes);
      await assert.rejects(reader.read(request(), f.siteId, episodeId, source));
      await writeFile(later.file, later.bytes);
      const aborted = AbortSignal.abort();
      await assert.rejects(reader.read(request(), f.siteId, episodeId, source, 'FRAME', aborted));
      const disabledReader = new TrackedEpisodeFrameQuery(
        db,
        guard,
        root,
        async (...args: Parameters<typeof readMf06FrameMedia>) => {
          const media = await readMf06FrameMedia(...args);
          await db.query('UPDATE app_user SET is_active=false WHERE id=$1', [actor]);
          return media;
        },
      );
      await assert.rejects(disabledReader.read(request(), f.siteId, episodeId, source));
      assert.equal((await fetch(firstIdentityUrl, { headers })).status, 401);
      await db.query('UPDATE app_user SET is_active=true WHERE id=$1', [actor]);
      const removedMappingReader = new TrackedEpisodeFrameQuery(
        db,
        guard,
        root,
        async (...args: Parameters<typeof readMf06FrameMedia>) => {
          const media = await readMf06FrameMedia(...args);
          await db.query('DELETE FROM alert_detection_mapping WHERE alert_id=$1 AND event_id=$2', [
            source.alertId,
            source.eventId,
          ]);
          return media;
        },
      );
      await assert.rejects(removedMappingReader.read(request(), f.siteId, episodeId, source));
      await db.query(
        'INSERT INTO alert_detection_mapping(alert_id,event_id,person_observation_index) VALUES($1,$2,0)',
        [source.alertId, source.eventId],
      );
      const revokedRoleReader = new TrackedEpisodeFrameQuery(
        db,
        guard,
        root,
        async (...args: Parameters<typeof readMf06FrameMedia>) => {
          const media = await readMf06FrameMedia(...args);
          await db.query('DELETE FROM user_role_assignment WHERE id=$1', [role]);
          return media;
        },
      );
      await assert.rejects(revokedRoleReader.read(request(), f.siteId, episodeId, source));
      // Existing AuthService rejects an account with no role assignments as unauthenticated.
      assert.equal((await fetch(firstIdentityUrl, { headers })).status, 401);
      await db.query(
        "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SAFETY_OFFICER')",
        [role, actor, f.siteId],
      );
      const revokedSessionReader = new TrackedEpisodeFrameQuery(
        db,
        guard,
        root,
        async (...args: Parameters<typeof readMf06FrameMedia>) => {
          const media = await readMf06FrameMedia(...args);
          await db.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [
            session,
          ]);
          return media;
        },
      );
      await assert.rejects(revokedSessionReader.read(request(), f.siteId, episodeId, source));
      assert.equal((await fetch(firstIdentityUrl, { headers })).status, 401);
    } finally {
      await httpApp?.close();
      await owned.dispose();
    }
  });

test('multi-part complete-frame Face ownership: 2-part overlap exhausts to UNAVAILABLE with 0 Face calls, 2-part disjoint and repeated PERSON succeed, and missing-part / prepared-context mismatch fail drain', async () => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const root = await mkdtemp(join(tmpdir(), 'smartsite-multipart-face-'));
  try {
    await owned.initialize();
    await db.transaction((m) => new WorkerEventAdmission1795046400002().up(m.queryRunner!));
    await db.transaction((m) => new TrackedSubjectStorage1795046400003().up(m.queryRunner!));

    const f = await seedTrackedFrameFixture(db, ['HARD_HAT', 'SAFETY_VEST'], {
      hostId: 'face-host',
      sourceKind: 'LIVE',
      sourceRevision: 1,
      probeReceiptId: randomUUID(),
      activationCommandId: randomUUID(),
    });
    assert.equal(f.ppeRegionIds.length >= 2, true);
    const region0 = f.ppeRegionIds[0]!;
    const region1 = f.ppeRegionIds[1]!;

    const actor = randomUUID();
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic multipart reader','synthetic-non-login-hash')",
      [actor],
    );
    const faceWorkerId = randomUUID();
    const faceProfileId = randomUUID();
    await db.query(
      "INSERT INTO worker(id,site_id,external_id,display_name) VALUES($1,$2,'FACE-MULTI','Synthetic multipart worker')",
      [faceWorkerId, f.siteId],
    );
    await db.query(
      `INSERT INTO face_profile(id,worker_id,encrypted_template,profile_reference_hash,model_version,status,consent_version,consented_at,created_by_user_id,consent_method)
       VALUES($1,$2,$3,$4,'synthetic-v1','ACTIVE','enrollment-v1','2024-01-01T00:00:00Z',$5,'SUPERVISED_WORKER_CONFIRMATION')`,
      [faceProfileId, faceWorkerId, 'x'.repeat(128), 'd'.repeat(64), actor],
    );
    const [{ safety_revision: faceRevision }] = await db.query(
      'SELECT safety_revision FROM face_profile WHERE id=$1',
      [faceProfileId],
    );
    await db.query(
      `INSERT INTO safety_face_consent(id,profile_id,profile_revision,purpose,consent_version,consent_method,consented_at,source_record_id,source_record_hash,recorded_by_user_id)
       VALUES($1,$2,$3,'SAFETY_MF05','safety-v1','SUPERVISED_WORKER_CONFIRMATION','2024-01-01T00:00:00Z',$4,$5,$6)`,
      [randomUUID(), faceProfileId, faceRevision, randomUUID(), 'e'.repeat(64), actor],
    );

    const tokens = new AuthTokenService(new JwtService(), createTestConfig());
    const guard = new UserAuthGuard(new AuthService(db, tokens));
    const authenticator = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
      profileSha256: 'a'.repeat(64),
      allowedCameraIds: [f.cameraId],
      clockToleranceMs: 1000,
      routeEpoch: '00000000-0000-4000-8000-000000000001',
    });
    const store = new TrackedFramePrototypeStore(authenticator, {
      pendingTtlMs: 30000,
      maxPendingFrames: 16,
      maxPendingParts: 32,
      maxPendingPayloadBytes: 100000,
    });
    const projection = new TrackedPpeEpisodeProjection(db);
    const admission = new TrackedFrameAdmission(
      authenticator,
      {
        firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
        maxCaptureGapMs: 10000,
        maxSourceSequenceGap: '1',
        maxSegmentRows: 32,
      },
      {
        async project(m, frame) {
          await projection.projectFrame(m, {
            siteId: f.siteId,
            cameraId: f.cameraId,
            scopeSha256: frame.scope.scopeSha256,
            coordinatorEventId: frame.coordinatorEventId,
          });
        },
      },
    );

    const frameReader = new (
      await import('../../src/modules/safety/alerts/tracked-episode-frame-query.js')
    ).TrackedEpisodeFrameQuery(db, guard, root);
    const { SafetyEpisodeInboxService } =
      await import('../../src/modules/safety/alerts/safety-episode-inbox.service.js');
    const inbox = new SafetyEpisodeInboxService(db, guard);
    const session = randomUUID();
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SAFETY_OFFICER')",
      [randomUUID(), actor, f.siteId],
    );
    await db.query(
      `INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at)
       VALUES($1,$2,'WEB',$3,clock_timestamp(),clock_timestamp()+interval '1 hour')`,
      [session, actor, 'f'.repeat(64)],
    );
    const { accessToken } = await tokens.issueAccessToken(actor, session);
    const officerReq = (): AuthenticatedRequest => ({
      headers: { authorization: `Bearer ${accessToken}` },
    });

    const emitTwoPartFrame = async (spec: {
      sequence: string;
      bg: string;
      parts: [
        {
          segmentId: string;
          trackId: number;
          box: { x1: number; y1: number; x2: number; y2: number };
          ppeItem: 'HARD_HAT' | 'SAFETY_VEST';
          regionId: string;
        },
        {
          segmentId: string;
          trackId: number;
          box: { x1: number; y1: number; x2: number; y2: number };
          ppeItem: 'HARD_HAT' | 'SAFETY_VEST';
          regionId: string;
        },
      ];
    }) => {
      const frameId = randomUUID();
      const base0 = f.event(0, 2, spec.sequence, frameId);
      const base1 = { ...f.event(1, 2, spec.sequence, frameId), capturedAt: base0.capturedAt };
      const bytes = await sharp({
        create: { width: 120, height: 80, channels: 3, background: spec.bg },
      })
        .jpeg()
        .toBuffer();
      const sha256 = createHash('sha256').update(bytes).digest('hex');

      const payloads = [base0, base1].map((base, idx) => {
        const part = spec.parts[idx]!;
        return {
          ...base,
          observations: [
            {
              type: 'PERSON' as const,
              trackId: part.trackId,
              boundingBox: { ...part.box, coordinateSpace: 'NORMALIZED_0_1' as const },
            },
            {
              type: 'PPE' as const,
              trackId: part.trackId,
              ppeItem: part.ppeItem,
              status: 'MISSING' as const,
              regionId: part.regionId,
              geometryVersion: 1,
            },
          ],
          evidence: [
            {
              kind: 'FRAME' as const,
              uri: `local://evidence/${f.generation.streamSessionId}/${spec.sequence}/${base.eventId}.jpg`,
              sha256,
            },
          ],
          continuity: {
            ...base.continuity,
            subjects: [
              {
                personObservationIndex: 0,
                segmentId: part.segmentId,
                link: { kind: 'START' as const, reason: 'INITIAL' as const },
              },
            ],
          },
        };
      });

      for (const payload of payloads) {
        const file = join(
          root,
          `${f.generation.streamSessionId}_${spec.sequence}_${payload.eventId}.jpg`,
        );
        await writeFile(file, bytes);
        await store.store(db, payload, f.context, f.generation.secret);
      }
      const sealed = await admission.process(
        db,
        {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
          frameId,
        },
        f.generation.secret,
      );
      assert.equal(sealed.kind, 'SEALED');
      return { frameId, payloads };
    };

    let faceCalls = 0;
    const automaticFace = new AutomaticSafetyFaceService(
      db,
      frameReader,
      () => [{ id: 'face-host', siteIds: [f.siteId] }],
      {
        modelVersion: 'synthetic-v1',
        matcher: {
          match: async () => {
            faceCalls++;
            return {
              state: 'CANDIDATE_REFERENCE',
              profileReferenceHash: 'd'.repeat(64),
              profileRevision: faceRevision,
              modelVersion: 'synthetic-v1',
              scoreBand: 'HIGH',
            };
          },
        },
      },
    );
    const drainRequest = { schemaVersion: '1.0.0', siteId: f.siteId, context: f.context };

    // 1. 2-part overlapping people: PPE projects normally, Face fails closed with 0 matcher calls
    const segOverlapA = randomUUID(),
      segOverlapB = randomUUID();
    await emitTwoPartFrame({
      sequence: '1',
      bg: '#224466',
      parts: [
        {
          segmentId: segOverlapA,
          trackId: 10,
          box: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.9 },
          ppeItem: 'HARD_HAT',
          regionId: region0,
        },
        {
          segmentId: segOverlapB,
          trackId: 20,
          box: { x1: 0.3, y1: 0.1, x2: 0.7, y2: 0.9 },
          ppeItem: 'SAFETY_VEST',
          regionId: region1,
        },
      ],
    });
    const [{ id: epOverlapA }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segOverlapA],
    );
    const [{ id: epOverlapB }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segOverlapB],
    );
    for (const epId of [epOverlapA, epOverlapB]) {
      await db.query(
        'INSERT INTO safety_episode_recipient(id,episode_id,site_id,recipient_user_id) VALUES($1,$2,$3,$4)',
        [randomUUID(), epId, f.siteId, actor],
      );
    }
    assert.equal((await inbox.list(officerReq(), { siteId: f.siteId })).total, 2);
    assert.deepEqual(
      await frameReader.prepareAutomaticFace(
        f.siteId,
        epOverlapA,
        'SAFETY_MF05',
        AbortSignal.timeout(4000),
      ),
      { state: 'UNAVAILABLE' },
    );
    assert.deepEqual(
      await frameReader.prepareAutomaticFace(
        f.siteId,
        epOverlapB,
        'SAFETY_MF05',
        AbortSignal.timeout(4000),
      ),
      { state: 'UNAVAILABLE' },
    );
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt > 1) {
        await db.query(
          "UPDATE safety_episode_face_job SET available_at=clock_timestamp()-interval '1 second' WHERE episode_id IN ($1,$2)",
          [epOverlapA, epOverlapB],
        );
      }
      assert.equal(
        (await automaticFace.drain(drainRequest, f.generation.secret)).state,
        'PROCESSED',
      );
      assert.equal(
        (await automaticFace.drain(drainRequest, f.generation.secret)).state,
        'PROCESSED',
      );
    }
    assert.equal(faceCalls, 0);
    const overlapJobs: Array<{ status: string; attempts: number; worker_id: string | null }> =
      await db.query(
        'SELECT status,attempts,worker_id FROM safety_episode_face_job WHERE episode_id IN ($1,$2)',
        [epOverlapA, epOverlapB],
      );
    assert.equal(overlapJobs.length, 2);
    for (const row of overlapJobs) {
      assert.equal(row.status, 'UNAVAILABLE');
      assert.equal(row.attempts, 3);
      assert.equal(row.worker_id, null);
    }
    assert.deepEqual(await automaticFace.drain(drainRequest, f.generation.secret), {
      schemaVersion: '1.0.0',
      state: 'IDLE',
      processed: 0,
    });
    assert.equal(
      (await db.query("SELECT 1 FROM safety_episode_face_job WHERE status='SUGGESTED'")).length,
      0,
    );

    // 2. 2-part disjoint people: BOTH eligible with exact original event/personIndex & produce SUGGESTED
    const segDisjointA = randomUUID(),
      segDisjointB = randomUUID();
    const disjointFrame = await emitTwoPartFrame({
      sequence: '2',
      bg: '#446622',
      parts: [
        {
          segmentId: segDisjointA,
          trackId: 30,
          box: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.9 },
          ppeItem: 'HARD_HAT',
          regionId: region0,
        },
        {
          segmentId: segDisjointB,
          trackId: 31,
          box: { x1: 0.5, y1: 0.1, x2: 0.8, y2: 0.9 },
          ppeItem: 'SAFETY_VEST',
          regionId: region1,
        },
      ],
    });
    const [{ id: epDisjointA }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segDisjointA],
    );
    const [{ id: epDisjointB }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segDisjointB],
    );
    const prepDisjointA = await frameReader.prepareAutomaticFace(
      f.siteId,
      epDisjointA,
      'SAFETY_MF05',
      AbortSignal.timeout(4000),
    );
    const prepDisjointB = await frameReader.prepareAutomaticFace(
      f.siteId,
      epDisjointB,
      'SAFETY_MF05',
      AbortSignal.timeout(4000),
    );
    if (prepDisjointA.state !== 'READY' || prepDisjointB.state !== 'READY')
      throw new Error('Expected disjoint multi-part subjects to prepare READY');
    assert.equal(prepDisjointA.subject.eventId, disjointFrame.payloads[0]!.eventId);
    assert.equal(prepDisjointB.subject.eventId, disjointFrame.payloads[1]!.eventId);
    assert.equal((await automaticFace.drain(drainRequest, f.generation.secret)).state, 'PROCESSED');
    assert.equal((await automaticFace.drain(drainRequest, f.generation.secret)).state, 'PROCESSED');
    assert.equal(faceCalls, 2);
    assert.equal(
      (
        await db.query(
          "SELECT 1 FROM safety_episode_face_job WHERE episode_id IN ($1,$2) AND status='SUGGESTED'",
          [epDisjointA, epDisjointB],
        )
      ).length,
      2,
    );

    // 3. Repeated identical PERSON across 2 parts: deduplicated and succeeds
    const segRepeated = randomUUID();
    await emitTwoPartFrame({
      sequence: '3',
      bg: '#662244',
      parts: [
        {
          segmentId: segRepeated,
          trackId: 35,
          box: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.9 },
          ppeItem: 'HARD_HAT',
          regionId: region0,
        },
        {
          segmentId: segRepeated,
          trackId: 35,
          box: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.9 },
          ppeItem: 'SAFETY_VEST',
          regionId: region1,
        },
      ],
    });
    const [{ id: epRepeated }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segRepeated],
    );
    assert.equal(
      (
        await frameReader.prepareAutomaticFace(
          f.siteId,
          epRepeated,
          'SAFETY_MF05',
          AbortSignal.timeout(4000),
        )
      ).state,
      'READY',
    );
    assert.equal((await automaticFace.drain(drainRequest, f.generation.secret)).state, 'PROCESSED');
    assert.equal(faceCalls, 3);
    assert.equal(
      (
        await db.query('SELECT status FROM safety_episode_face_job WHERE episode_id=$1', [
          epRepeated,
        ])
      )[0]?.status,
      'SUGGESTED',
    );

    // 4. Prepared-context siblingContextDigest mismatch check: sealed PG raw rows stay immutable;
    // SERIALIZABLE drain rejects suggestion when prepared.siblingContextDigest differs from current PG read.
    const segDriftA = randomUUID(),
      segDriftB = randomUUID();
    const driftFrame = await emitTwoPartFrame({
      sequence: '4',
      bg: '#886633',
      parts: [
        {
          segmentId: segDriftA,
          trackId: 40,
          box: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.9 },
          ppeItem: 'HARD_HAT',
          regionId: region0,
        },
        {
          segmentId: segDriftB,
          trackId: 41,
          box: { x1: 0.5, y1: 0.1, x2: 0.8, y2: 0.9 },
          ppeItem: 'SAFETY_VEST',
          regionId: region1,
        },
      ],
    });
    const [{ id: epDriftA }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segDriftA],
    );
    const [{ id: epDriftB }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segDriftB],
    );
    // Skip epDriftB so drain() claims epDriftA cleanly.
    await db.query("UPDATE safety_episode_face_job SET status='UNAVAILABLE' WHERE episode_id=$1", [
      epDriftB,
    ]);
    const realPrepareAutomaticFace = frameReader.prepareAutomaticFace.bind(frameReader);
    frameReader.prepareAutomaticFace = async (siteId, episodeId, purpose, signal) => {
      const prepared = await realPrepareAutomaticFace(siteId, episodeId, purpose, signal);
      if (episodeId !== epDriftA || prepared.state !== 'READY') return prepared;
      assert.notEqual(prepared.siblingContextDigest, prepDisjointA.siblingContextDigest);
      return { ...prepared, siblingContextDigest: prepDisjointA.siblingContextDigest };
    };
    try {
      assert.equal(
        (await automaticFace.drain(drainRequest, f.generation.secret)).state,
        'PROCESSED',
      );
    } finally {
      frameReader.prepareAutomaticFace = realPrepareAutomaticFace;
    }
    assert.equal(faceCalls, 4);
    const [driftJobRow] = await db.query(
      'SELECT status,attempts,worker_id FROM safety_episode_face_job WHERE episode_id=$1',
      [epDriftA],
    );
    assert.equal(driftJobRow?.status, 'PENDING');
    assert.equal(driftJobRow?.attempts, 1);
    assert.equal(driftJobRow?.worker_id, null);
    assert.equal(
      (
        await db.query(
          "SELECT 1 FROM safety_episode_face_job WHERE episode_id=$1 AND status='SUGGESTED'",
          [epDriftA],
        )
      ).length,
      0,
    );

    // 5. Missing part on real PG: storing only part 0 of 2 stays PENDING_PARTS, never creates an episode,
    // readSealedMf06TrackedFrame returns undefined, and post-seal part deletion is rejected by DB trigger.
    const segMissingPart = randomUUID();
    const missingFrameId = randomUUID();
    const missingPart0Base = f.event(0, 2, '5', missingFrameId);
    const missingPartBytes = await sharp({
      create: { width: 120, height: 80, channels: 3, background: '#335577' },
    })
      .jpeg()
      .toBuffer();
    const missingPartSha = createHash('sha256').update(missingPartBytes).digest('hex');
    const part0Only = {
      ...missingPart0Base,
      observations: [
        {
          type: 'PERSON' as const,
          trackId: 50,
          boundingBox: {
            x1: 0.1,
            y1: 0.1,
            x2: 0.4,
            y2: 0.9,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          type: 'PPE' as const,
          trackId: 50,
          ppeItem: 'HARD_HAT' as const,
          status: 'MISSING' as const,
          regionId: region0,
          geometryVersion: 1,
        },
      ],
      evidence: [
        {
          kind: 'FRAME' as const,
          uri: `local://evidence/${f.generation.streamSessionId}/5/${missingPart0Base.eventId}.jpg`,
          sha256: missingPartSha,
        },
      ],
      continuity: {
        ...missingPart0Base.continuity,
        subjects: [
          {
            personObservationIndex: 0,
            segmentId: segMissingPart,
            link: { kind: 'START' as const, reason: 'INITIAL' as const },
          },
        ],
      },
    };
    await writeFile(
      join(root, `${f.generation.streamSessionId}_5_${part0Only.eventId}.jpg`),
      missingPartBytes,
    );
    await store.store(db, part0Only, f.context, f.generation.secret);
    const pendingOutcome = await admission.process(
      db,
      {
        cameraId: f.cameraId,
        generationId: f.generation.workerGenerationId,
        streamSessionId: f.generation.streamSessionId,
        frameId: missingFrameId,
      },
      f.generation.secret,
    );
    assert.equal(pendingOutcome.kind, 'PENDING_PARTS');
    assert.equal(
      await admission.readSealed(
        db,
        {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
          frameId: missingFrameId,
        },
        f.generation.secret,
      ),
      null,
    );
    assert.equal(
      (
        await db.query('SELECT 1 FROM safety_episode WHERE tracking_segment_id=$1', [
          segMissingPart,
        ])
      ).length,
      0,
    );
    const readMissingPart = await db.transaction((manager) =>
      readSealedMf06TrackedFrame(
        manager,
        {
          eventId: part0Only.eventId,
          payloadHash: computeCanonicalPayloadHash(part0Only),
          resolvedCameraId: f.cameraId,
        },
        f.siteId,
      ),
    );
    assert.equal(readMissingPart, undefined);
    await assert.rejects(
      db.query('DELETE FROM ai_observation_event WHERE event_id=$1', [
        driftFrame.payloads[1]!.eventId,
      ]),
      /Tracked raw history must be retained/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await owned.dispose();
  }
});
