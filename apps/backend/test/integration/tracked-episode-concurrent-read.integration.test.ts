import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { JwtService } from '@nestjs/jwt';
import type { EntityManager } from 'typeorm';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';
import { createTestConfig } from '../support/config.js';
import { WorkerEventAdmission1795046400002 } from '../../src/database/migrations/1795046400002-WorkerEventAdmission.js';
import { TrackedSubjectStorage1795046400003 } from '../../src/database/migrations/1795046400003-TrackedSubjectStorage.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { TrackedFramePrototypeStore } from '../../src/integrations/ai/tracked-frame-storage.js';
import { TrackedFrameAdmission } from '../../src/integrations/ai/tracked-frame-admission.js';
import { TrackedPpeEpisodeProjection } from '../../src/modules/safety/alerts/tracked-ppe-episode-projection.js';
import { TrackedEpisodeFrameQuery } from '../../src/modules/safety/alerts/tracked-episode-frame-query.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { AuthService, type AuthenticatedRequest } from '../../src/modules/auth/auth.service.js';
import { AuthTokenService } from '../../src/modules/auth/auth-token.service.js';
import { UserAuthGuard } from '../../src/modules/auth/user-auth.guard.js';

function createBarrierGuard(
  realGuard: UserAuthGuard,
  onAfterFirstAuth: () => Promise<void>,
): UserAuthGuard {
  let fired = false;
  return {
    async authenticateRequest(request: AuthenticatedRequest, manager?: EntityManager) {
      const result = await realGuard.authenticateRequest(request, manager);
      if (!fired) {
        fired = true;
        await onAfterFirstAuth();
      }
      return result;
    },
  } as unknown as UserAuthGuard;
}

test('tracked episode concurrent read isolation and revocation boundaries', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const root = await mkdtemp(join(tmpdir(), 'smartsite-tracked-concurrent-'));
  try {
    await owned.initialize();
    await db.transaction((m) => new WorkerEventAdmission1795046400002().up(m.queryRunner!));
    await db.transaction((m) => new TrackedSubjectStorage1795046400003().up(m.queryRunner!));

    const f = await seedTrackedFrameFixture(db, ['HARD_HAT', 'SAFETY_VEST']);
    const actor = randomUUID();
    const session = randomUUID();
    const role = randomUUID();
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic Safety Reader','synthetic-non-login-hash')",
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
    const makeRequest = (): AuthenticatedRequest => ({
      headers: { authorization: `Bearer ${accessToken}` },
    });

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

    const segmentId = randomUUID();
    const emit = async (
      sequence: string,
      missingPpeItem: string | null,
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
      const observations: Array<Record<string, unknown>> = [
        {
          type: 'PERSON',
          trackId: 1,
          boundingBox: {
            x1: 0.1,
            y1: 0.1,
            x2: 0.8,
            y2: 0.9,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
      ];
      if (missingPpeItem) {
        observations.push({
          type: 'PPE',
          trackId: 1,
          ppeItem: missingPpeItem,
          status: 'MISSING',
          regionId: f.ppeRegionId!,
          geometryVersion: 1,
        });
      }
      const payload = {
        ...base,
        observations,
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
          ],
        },
      };
      const file = join(root, `${f.generation.streamSessionId}_${sequence}_${base.eventId}.jpg`);
      await writeFile(file, bytes);
      await store.store(db, payload, f.context, f.generation.secret);
      const admitted = await admission.process(
        db,
        {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
          frameId: base.framePartition.frameId,
        },
        f.generation.secret,
      );
      assert.equal(admitted.kind, 'SEALED');
      return { payload, bytes, sha256 };
    };

    const f1 = await emit('100', 'HARD_HAT');
    const [{ id: episodeId }] = await db.query(
      'SELECT id FROM safety_episode WHERE tracking_segment_id=$1',
      [segmentId],
    );
    const baselineReader = new TrackedEpisodeFrameQuery(db, guard, root);
    const baselineDetail = await baselineReader.detail(makeRequest(), f.siteId, episodeId, {
      includeFindingIncidentId: true,
    });
    assert.equal(baselineDetail.findings.length, 1);
    const alertId = baselineDetail.findings[0]!.alertId;
    let lastEventId = f1.payload.eventId;

    await t.test(
      'detail() survives concurrent ai_subject_segment head update without 40001',
      async () => {
        const segmentAdvanceGuard = createBarrierGuard(guard, async () => {
          const f2 = await emit('101', null, lastEventId);
          lastEventId = f2.payload.eventId;
        });
        const detail = await new TrackedEpisodeFrameQuery(db, segmentAdvanceGuard, root).detail(
          makeRequest(),
          f.siteId,
          episodeId,
          { includeFindingIncidentId: true },
        );
        assert.equal(detail.episodeId, episodeId);
        assert.equal(detail.subject.segmentId, segmentId);
        assert.equal(detail.findings.length, 1);
        assert.equal(detail.contentRevision, baselineDetail.contentRevision);
      },
    );

    await t.test(
      'detail() survives concurrent safety_episode + ai_subject_segment update and preserves REPEATABLE READ snapshot',
      async () => {
        const episodeAdvanceGuard = createBarrierGuard(guard, async () => {
          const f3 = await emit('102', 'SAFETY_VEST', lastEventId);
          lastEventId = f3.payload.eventId;
        });
        const detail = await new TrackedEpisodeFrameQuery(db, episodeAdvanceGuard, root).detail(
          makeRequest(),
          f.siteId,
          episodeId,
          { includeFindingIncidentId: true },
        );
        // Must see exact snapshot T0 (1 finding at baseline revision), never mixed T0/T1 state.
        assert.equal(detail.findings.length, 1);
        assert.equal(detail.contentRevision, baselineDetail.contentRevision);
        // Next fresh read sees committed T1 (2 findings).
        const after = await baselineReader.detail(makeRequest(), f.siteId, episodeId, {
          includeFindingIncidentId: true,
        });
        assert.equal(after.findings.length, 2);
      },
    );

    await t.test(
      'pageObservations() and read() (FRAME & SUBJECT) survive concurrent safety_episode update without 40001',
      async () => {
        const obsGuard = createBarrierGuard(guard, async () => {
          const f4 = await emit('103', 'HARD_HAT', lastEventId);
          lastEventId = f4.payload.eventId;
        });
        const obs = await new TrackedEpisodeFrameQuery(db, obsGuard, root).pageObservations(
          makeRequest(),
          f.siteId,
          episodeId,
          { limit: 10 },
        );
        assert.equal(obs.total, 2);
        assert.equal(obs.throughSequence, '102');

        const frameGuard = createBarrierGuard(guard, async () => {
          const f5 = await emit('104', 'SAFETY_VEST', lastEventId);
          lastEventId = f5.payload.eventId;
        });
        const frame = await new TrackedEpisodeFrameQuery(db, frameGuard, root).read(
          makeRequest(),
          f.siteId,
          episodeId,
          {
            alertId,
            eventId: f1.payload.eventId,
            personObservationIndex: 0,
            evidenceIndex: 0,
          },
          'FRAME',
        );
        assert.equal(frame.frameSha256, f1.sha256);
        assert.deepEqual(frame.bytes, f1.bytes);

        const subjectGuard = createBarrierGuard(guard, async () => {
          const f6 = await emit('105', 'HARD_HAT', lastEventId);
          lastEventId = f6.payload.eventId;
        });
        const subject = await new TrackedEpisodeFrameQuery(db, subjectGuard, root).read(
          makeRequest(),
          f.siteId,
          episodeId,
          {
            alertId,
            eventId: f1.payload.eventId,
            personObservationIndex: 0,
            evidenceIndex: 0,
          },
          'SUBJECT',
        );
        assert.equal(subject.frameSha256, f1.sha256);
        assert.ok(subject.bytes.length > 0);
      },
    );

    await t.test(
      'concurrent role revocation (barrier) and revoked session / deactivated user fail closed',
      async () => {
        const isExpectedAuthRejection = (err: {
          getStatus?: () => number;
          status?: number;
          driverError?: { code?: string };
          code?: string;
        }) => {
          const httpStatus = typeof err?.getStatus === 'function' ? err.getStatus() : err?.status;
          const pgCode = err?.driverError?.code ?? err?.code;
          return httpStatus === 401 || httpStatus === 403 || pgCode === '40001';
        };
        const isUnauthorized = (err: { getStatus?: () => number; status?: number }) => {
          const httpStatus = typeof err?.getStatus === 'function' ? err.getStatus() : err?.status;
          return httpStatus === 401;
        };

        const roleRevokeGuard = createBarrierGuard(guard, async () => {
          await db.query('DELETE FROM user_role_assignment WHERE id=$1', [role]);
        });
        await assert.rejects(
          new TrackedEpisodeFrameQuery(db, roleRevokeGuard, root).detail(
            makeRequest(),
            f.siteId,
            episodeId,
          ),
          isExpectedAuthRejection,
        );
        await db.query(
          "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SAFETY_OFFICER')",
          [role, actor, f.siteId],
        );

        await db.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [
          session,
        ]);
        await assert.rejects(
          baselineReader.detail(makeRequest(), f.siteId, episodeId),
          isUnauthorized,
        );
        await db.query('UPDATE auth_session SET revoked_at=NULL WHERE id=$1', [session]);

        await db.query('UPDATE app_user SET is_active=false WHERE id=$1', [actor]);
        await assert.rejects(
          baselineReader.detail(makeRequest(), f.siteId, episodeId),
          isUnauthorized,
        );
        await db.query('UPDATE app_user SET is_active=true WHERE id=$1', [actor]);
      },
    );

    await t.test(
      'database triggers enforce retention and immutable scope on ai_subject_segment and safety_episode',
      async () => {
        for (const forbidden of [
          ['DELETE FROM ai_subject_segment WHERE segment_id=$1', [segmentId]],
          ['DELETE FROM safety_episode WHERE id=$1', [episodeId]],
          [
            'UPDATE ai_subject_segment SET site_id=$2 WHERE segment_id=$1',
            [segmentId, randomUUID()],
          ],
          [
            'UPDATE safety_episode SET tracking_segment_id=$2 WHERE id=$1',
            [episodeId, randomUUID()],
          ],
        ] as const) {
          await assert.rejects(
            db.query(forbidden[0], [...forbidden[1]]),
            (err: { driverError?: { code?: string }; code?: string }) =>
              (err?.driverError?.code ?? err?.code) === '23514',
          );
        }
      },
    );
  } finally {
    await owned.dispose();
  }
});
