import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { TrackedEpisodeFrameQuery } from '../../src/modules/safety/alerts/tracked-episode-frame-query.js';
import { test } from 'node:test';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import { JwtService } from '@nestjs/jwt';
import { Module, UnauthorizedException, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { TrackedFrameRuntimeModule } from '../../src/integrations/ai/tracked-frame-runtime.module.js';
import { AuthClientType } from '../../src/database/entities/auth-session.entity.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { AuthTokenService } from '../../src/modules/auth/auth-token.service.js';
import { UserAuthGuard } from '../../src/modules/auth/user-auth.guard.js';
import { hashPassword } from '../../src/modules/auth/password.js';
import { SafetyEpisodeInboxService } from '../../src/modules/safety/alerts/safety-episode-inbox.service.js';
import { createTestConfig } from '../support/config.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { TrackedFrameAdmission } from '../../src/integrations/ai/tracked-frame-admission.js';
import { TrackedFramePrototypeStore } from '../../src/integrations/ai/tracked-frame-storage.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { TrackedPpeInboxProjection } from '../../src/modules/safety/alerts/tracked-ppe-inbox-projection.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

@Module({})
class RuntimeDependencies {}

for (const requiredPpe of [
  ['HARD_HAT', 'MASK'],
  ['HARD_HAT', 'MASK', 'SAFETY_VEST', 'GLOVES', 'BOOTS', 'GOGGLES'],
]) {
  test(`v1.8 worker HTTP intake keeps ${requiredPpe.length} PPE findings in one continuing Officer episode`, async () => {
    const owned = createIsolatedTestDatabase();
    const db = owned.dataSource;
    let app: INestApplication | undefined;
    db.setOptions(
      buildMigrationOptions(
        { DATABASE_URL: resolveTestDatabaseUrl() },
        { profile: 'tracked-v17-identification-ppe', schema: db.driver.schema!, runtime: true },
      ),
    );
    try {
      await owned.initialize();
      await db.transaction((manager) =>
        new MaskPolicyStorage1795046400017().up(manager.queryRunner!),
      );
      const f = await seedTrackedFrameFixture(db);
      const content = {
        schemaVersion: '2.1.0',
        cameraId: f.cameraId,
        cameraExternalId: f.cameraId,
        configurationVersion: 2,
        viewRevision: 1,
        issuedAt: new Date().toISOString(),
        cameraPpePolicy: { mode: 'EXPLICIT', requiredPpe },
        regions: [],
      };
      const bundleSha256 = computeCanonicalPayloadHash(content);
      await db.transaction(async (manager) => {
        await manager.query('UPDATE camera SET configuration_version=2 WHERE id=$1', [f.cameraId]);
        await manager.query(
          `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,
          view_revision,issued_at,bundle_sha256,schema_version,camera_ppe_policy)
         VALUES($1,2,$2,$1::uuid::text,1,$3,$4,'2.1.0',$5)`,
          [f.cameraId, f.siteId, content.issuedAt, bundleSha256, content.cameraPpePolicy],
        );
      });
      const { generation } = f;
      const receiptCommandId = randomUUID();
      const context = { ...f.context, receiptCommandId, configurationVersion: 2, bundleSha256 };
      await recordCameraConfigurationAcknowledgement(db, f.cameraId, generation.secret, {
        commandId: receiptCommandId,
        workerGenerationId: generation.workerGenerationId,
        streamSessionId: generation.streamSessionId,
        configurationVersion: 2,
        bundleSha256,
        viewRevision: 1,
        outcome: 'LOADED',
      });
      const officerId = randomUUID();
      const password = 'Synthetic_mask_officer_123';
      await db.query(
        "INSERT INTO app_user(id,username,display_name,password_hash) VALUES($1,$1::uuid::text,'Synthetic Officer',$2)",
        [officerId, await hashPassword(password)],
      );
      await db.query(
        "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SAFETY_OFFICER')",
        [randomUUID(), officerId, f.siteId],
      );
      const profile = {
        profileSha256: 'a'.repeat(64),
        allowedCameraIds: [f.cameraId],
        clockToleranceMs: 1000,
        routeEpoch: randomUUID(),
        wireVersion: '1.8.0' as const,
      };
      const authenticator = new TrackedPartAuthenticator(
        new CameraEventAdmissionService(),
        profile,
      );
      const projection = new TrackedPpeInboxProjection(db, { maxRecipients: 4 });
      const store = new TrackedFramePrototypeStore(authenticator, {
        pendingTtlMs: 30000,
        maxPendingFrames: 16,
        maxPendingParts: 32,
        maxPendingPayloadBytes: 100000,
      });
      const admission = new TrackedFrameAdmission(
        authenticator,
        {
          firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
          maxCaptureGapMs: 10000,
          maxSourceSequenceGap: '1',
          maxSegmentRows: 32,
        },
        {
          async project(manager, frame) {
            await projection.projectFrame(manager, {
              siteId: frame.scope.siteId,
              cameraId: frame.scope.cameraId,
              scopeSha256: frame.scope.scopeSha256,
              coordinatorEventId: frame.coordinatorEventId,
            });
          },
        },
      );
      const jpeg = await sharp({
        create: { width: 120, height: 80, channels: 3, background: '#336699' },
      })
        .jpeg()
        .toBuffer();
      const sha256 = createHash('sha256').update(jpeg).digest('hex');
      const original = f.event();
      const segmentId = randomUUID();
      const event = {
        ...original,
        schemaVersion: '1.8.0',
        evidence: [
          {
            kind: 'FRAME',
            uri: `local://evidence/${original.streamSessionId}/0/${original.eventId}.jpg`,
            sha256,
          },
        ],
        observations: [
          {
            type: 'PERSON',
            trackId: 8,
            boundingBox: { coordinateSpace: 'NORMALIZED_0_1', x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.8 },
          },
          ...requiredPpe.map((ppeItem) => ({
            type: 'PPE',
            trackId: 8,
            ppeItem,
            scope: 'CAMERA',
            status: 'MISSING',
          })),
        ],
        continuity: {
          ...original.continuity,
          subjects: [
            {
              personObservationIndex: 0,
              segmentId,
              link: { kind: 'START', reason: 'INITIAL' },
            },
          ],
        },
      };
      const locator = {
        cameraId: f.cameraId,
        generationId: generation.workerGenerationId,
        streamSessionId: generation.streamSessionId,
        frameId: event.framePartition.frameId,
      };
      const legacyAuthenticator = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
        ...profile,
        wireVersion: '1.7.0',
      });
      const rejectsWith = (status: number) => (error: unknown) =>
        error instanceof PublicHttpException && error.getStatus() === status;
      await assert.rejects(
        db.transaction((manager) =>
          legacyAuthenticator.authenticate(manager, event, context, generation.secret),
        ),
        rejectsWith(400),
      );
      await assert.rejects(store.store(db, event, f.context, generation.secret), rejectsWith(503));
      await assert.rejects(store.store(db, event, context, 'x'.repeat(43)), rejectsWith(401));
      const serviceToken = 'synthetic-mask-integration-service-token';
      const runtime = await Test.createTestingModule({
        imports: [
          {
            module: RuntimeDependencies,
            global: true,
            providers: [
              { provide: DataSource, useValue: db },
              {
                provide: ConfigService,
                useValue: createTestConfig({ SMARTSITE_AI_SERVICE_TOKEN: serviceToken }),
              },
            ],
            exports: [DataSource, ConfigService],
          },
          TrackedFrameRuntimeModule.register({
            profile,
            pending: {
              pendingTtlMs: 30_000,
              maxPendingFrames: 16,
              maxPendingParts: 32,
              maxPendingPayloadBytes: 100_000,
            },
            heads: {
              firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
              maxCaptureGapMs: 10_000,
              maxSourceSequenceGap: '1',
              maxSegmentRows: 32,
            },
            recovery: { intervalMs: 30_000, maxFramesPerCamera: 4 },
            maxRecipients: 4,
          }),
        ],
      }).compile();
      app = runtime.createNestApplication({ logger: false });
      await app.listen(0, '127.0.0.1');
      const origin = await app.getUrl();
      const headers = {
        authorization: 'Bearer ' + serviceToken,
        'x-worker-generation-secret': generation.secret,
        'content-type': 'application/json',
      };
      const upload = (requestHeaders: typeof headers) =>
        fetch(origin + '/integrations/ai/tracked-parts', {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify({ schemaVersion: '1.0.0', event, context }),
        });
      assert.equal((await upload({ ...headers, authorization: 'Bearer wrong' })).status, 401);
      const received = await upload(headers);
      assert.equal(received.status, 200);
      assert.equal(((await received.json()) as { kind: string }).kind, 'RAW_STORED');
      await admission.process(db, locator, generation.secret);
      await admission.process(db, locator, generation.secret);

      const resultPath = `/integrations/ai/cameras/${locator.cameraId}/generations/${locator.generationId}/sessions/${locator.streamSessionId}/tracked-frames/${locator.frameId}/result`;
      const result = await fetch(origin + resultPath, { headers });
      assert.equal(result.status, 200);
      const repeat = {
        ...event,
        ...f.event(0, 1, '1'),
        schemaVersion: '1.8.0',
        observations: event.observations.map((observation) => ({ ...observation, trackId: 9 })),
        continuity: {
          ...event.continuity,
          subjects: [
            {
              personObservationIndex: 0,
              segmentId,
              link: {
                kind: 'CONTINUE',
                previousEventId: event.eventId,
                previousPersonObservationIndex: 0,
              },
            },
          ],
        },
      };
      await store.store(db, repeat, context, generation.secret);
      await admission.process(
        db,
        { ...locator, frameId: repeat.framePartition.frameId },
        generation.secret,
      );
      const episodes = await db.query(
        'SELECT id, content_revision FROM safety_episode WHERE site_id=$1',
        [f.siteId],
      );
      assert.equal(episodes.length, 1);
      assert.equal(episodes[0].content_revision, 1);
      assert.deepEqual(
        await db.query(
          'SELECT candidate_subtype FROM safety_alert WHERE episode_id=$1 ORDER BY candidate_subtype',
          [episodes[0].id],
        ),
        requiredPpe
          .map((item) => ({ candidate_subtype: `PPE_${item}_MISSING` }))
          .sort((a, b) => a.candidate_subtype.localeCompare(b.candidate_subtype)),
      );
      assert.deepEqual(
        await db.query(
          'SELECT recipient_user_id FROM safety_episode_recipient WHERE episode_id=$1',
          [episodes[0].id],
        ),
        [{ recipient_user_id: officerId }],
      );
      const accounts = new AuthService(
        db,
        new AuthTokenService(new JwtService(), createTestConfig()),
      );
      const inbox = new SafetyEpisodeInboxService(db, new UserAuthGuard(accounts));
      const login = await accounts.login(officerId, password, AuthClientType.WEB);
      const page = await inbox.list(
        { headers: { authorization: 'Bearer ' + login.accessToken } },
        { siteId: f.siteId },
      );
      assert.equal(page.total, 1);
      assert.equal(page.unreadCount, 1);
      assert.equal(page.items[0]?.episode.id, episodes[0].id);
      assert.equal(page.items[0]?.episode.findingCount, requiredPpe.length);
      assert.equal(page.items[0]?.episode.subject.kind, 'TRACKED');
      const frames = new SafetyEpisodeInboxService(db, new UserAuthGuard(accounts), () => true);
      const framePage = await frames.listFrames(
        { headers: { authorization: 'Bearer ' + login.accessToken } },
        { siteId: f.siteId, cameraId: f.cameraId },
      );
      assert.equal(framePage.total, 1);
      assert.equal(framePage.unreadCount, 1);
      assert.equal(framePage.items[0]?.findingCount, requiredPpe.length);
      assert.equal(framePage.items[0]?.cases.length, 1);
      assert.equal(framePage.items[0]?.cases[0]?.episodeId, episodes[0].id);
      assert.equal(
        (
          await frames.listFrames(
            { headers: { authorization: 'Bearer ' + login.accessToken } },
            { siteId: f.siteId, cameraId: randomUUID() },
          )
        ).total,
        0,
      );
      const absent = {
        ...f.event(0, 1, '2'),
        schemaVersion: '1.8.0',
        observations: [{ ...event.observations[0]!, trackId: 10 }],
        continuity: {
          ...event.continuity,
          subjects: [
            {
              personObservationIndex: 0,
              segmentId,
              link: {
                kind: 'CONTINUE',
                previousEventId: repeat.eventId,
                previousPersonObservationIndex: 0,
              },
            },
          ],
        },
      };
      const invalidUnknown = {
        ...absent,
        observations: [
          ...absent.observations,
          {
            type: 'PPE',
            trackId: 10,
            scope: 'CAMERA',
            ppeItem: 'MASK',
            status: 'UNKNOWN',
          },
        ],
      };
      await assert.rejects(
        store.store(db, invalidUnknown, context, generation.secret),
        rejectsWith(400),
      );
      await store.store(db, absent, context, generation.secret);
      await admission.process(
        db,
        { ...locator, frameId: absent.framePartition.frameId },
        generation.secret,
      );
      const afterAbsent = await frames.listFrames(
        { headers: { authorization: 'Bearer ' + login.accessToken } },
        { siteId: f.siteId, cameraId: f.cameraId },
      );
      assert.equal(afterAbsent.total, 1);
      assert.equal(afterAbsent.unreadCount, 1);
      assert.equal(afterAbsent.items[0]?.findingCount, requiredPpe.length);
      assert.equal(afterAbsent.items[0]?.cases.length, 1);
      assert.equal(
        (
          await db.query('SELECT id FROM safety_episode_recipient WHERE episode_id=$1', [
            episodes[0].id,
          ])
        ).length,
        1,
      );
      const episodeId = episodes[0].id;
      const request = () => ({ headers: { authorization: 'Bearer ' + login.accessToken } });
      const root = await mkdtemp(join(tmpdir(), 'smartsite-mask-evidence-'));
      const file = join(root, `${original.streamSessionId}_0_${original.eventId}.jpg`);
      try {
        await writeFile(file, jpeg);
        const reader = new TrackedEpisodeFrameQuery(db, new UserAuthGuard(accounts), root);
        const observed = await reader.pageObservations(request(), f.siteId, episodeId, {
          includeObservedPpe: true,
        });
        const mask = observed.items.find(
          (item) => item.eventId === event.eventId && item.observationIndexes.includes(2),
        );
        assert.ok(mask);
        assert.equal(mask.personObservationIndex, 0);
        assert.deepEqual(mask.observationIndexes, [2]);
        const source = {
          alertId: mask.alertId,
          eventId: mask.eventId,
          personObservationIndex: 0,
          evidenceIndex: 0,
        };
        assert.deepEqual((await reader.read(request(), f.siteId, episodeId, source)).bytes, jpeg);
        await assert.rejects(
          reader.read(request(), f.siteId, episodeId, { ...source, personObservationIndex: 1 }),
        );
        await assert.rejects(
          reader.read(request(), randomUUID(), episodeId, source),
          rejectsWith(403),
        );
        await writeFile(file, Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]));
        await assert.rejects(reader.read(request(), f.siteId, episodeId, source), rejectsWith(409));
        await assert.rejects(
          frames.listFrames(request(), { siteId: randomUUID() }),
          rejectsWith(403),
        );
        await db.query('DELETE FROM user_role_assignment WHERE user_id=$1', [officerId]);
        await assert.rejects(
          frames.listFrames(request(), { siteId: f.siteId }),
          UnauthorizedException,
        );
      } finally {
        await unlink(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        await rmdir(root);
      }
    } finally {
      if (app) await app.close();
      await owned.dispose();
    }
  });
}
