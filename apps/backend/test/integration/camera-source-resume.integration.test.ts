import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import type { CameraPolicyConfigurationBundleV21 } from '@smartsite/contracts/camera-policy-configuration-bundle-v21';
import 'reflect-metadata';
import type { PhysicalSourceAssignment } from '../../src/modules/cameras/camera-worker-generations.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import {
  computeCanonicalPayloadHash,
  type CameraPolicyConfigurationBundle,
} from '@smartsite/contracts';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../src/config/environment.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../../src/modules/cameras/camera-configuration.service.js';
import { CameraSourceService } from '../../src/modules/cameras/camera-source.service.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import { WorkerEventAdmission1795046400002 } from '../../src/database/migrations/1795046400002-WorkerEventAdmission.js';
import { TrackedSubjectStorage1795046400003 } from '../../src/database/migrations/1795046400003-TrackedSubjectStorage.js';
import { TrackedPendingRecoveryIndex1795046400004 } from '../../src/database/migrations/1795046400004-TrackedPendingRecoveryIndex.js';
import { TrackedWireGenerationFence1795046400008 } from '../../src/database/migrations/1795046400008-TrackedWireGenerationFence.js';
import { CameraPpePolicyStorage1795046400010 } from '../../src/database/migrations/1795046400010-CameraPpePolicyStorage.js';
import { readHistoricalIssuedCameraBundleInTransaction } from '../../src/modules/cameras/camera-configuration-bundle-reader.js';
import { insertCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-write.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { TrackedFramePrototypeStore } from '../../src/integrations/ai/tracked-frame-storage.js';
import { TrackedFrameAdmission } from '../../src/integrations/ai/tracked-frame-admission.js';
import { TrackedSourceGapResume } from '../../src/integrations/ai/tracked-source-gap-resume.js';
import { TrackedFrameRecovery } from '../../src/integrations/ai/tracked-frame-recovery.js';
import { TrackedPpeInboxProjection } from '../../src/modules/safety/alerts/tracked-ppe-inbox-projection.js';
import { createLoggerParams } from '../../src/observability/logger.js';
import { createTestConfig } from '../support/config.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

test('source resume coordinates an accepted configuration without replacing source/view', async (t) => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  db.setOptions(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: 'tracked-v17-identification-ppe', schema: db.driver.schema!, runtime: true },
    ),
  );
  try {
    await owned.initialize();
    await db.transaction(async (tx) => {
      await new MaskPolicyStorage1795046400017().up(tx.queryRunner!);
    });
    async function setup(
      mode:
        | 'success'
        | 'capture'
        | 'unsupported'
        | 'revoked'
        | 'changed'
        | 'lost'
        | 'legacy404'
        | 'gate'
        | 'ownerMismatch'
        | 'scope404'
        | 'guardStopped' = 'success',
      assignment?: PhysicalSourceAssignment,
      allowCamera = true,
      prepareRunning = false,
      generationLeaseMs = 120000,
      knownRunning = false,
      wireVersion: '2.0.0' | '2.1.0' = '2.0.0',
      physicalRecovery = false,
      running = false,
    ) {
      const f = await seedTrackedFrameFixture(
        db,
        ['HARD_HAT'],
        assignment,
        undefined,
        generationLeaseMs,
      );
      await issueV2PolicyFixture(db, f, wireVersion);
      let permitted = true;
      const calls: string[] = [];
      let activeCommand: string | undefined;
      let activeBinding = {
        cameraId: f.cameraId,
        workerGenerationId: f.generation.workerGenerationId,
        streamSessionId: f.generation.streamSessionId,
      };
      let preparedBinding = { ...activeBinding };
      const completed = new Map<string, Record<string, unknown>>();
      const config = new ConfigService<BackendEnvironment, true>({
        NODE_ENV: 'test',
        SMARTSITE_AI_SERVICE_TOKEN: 'synthetic-service-token',
        SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
        SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED: physicalRecovery,
        SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND: physicalRecovery,
        AI_TRACKED_FRAME_RUNTIME_ENABLED: physicalRecovery,
        AI_CONFIGURATION_CAMERA_IDS: allowCamera ? [f.cameraId] : [],
        SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
          {
            id: 'edge',
            label: 'Synthetic host',
            siteIds: [f.siteId],
            origin: 'http://127.0.0.1:62035',
          },
        ]),
      });
      const auth = {
        authenticate: async () => {
          if (!permitted)
            throw new PublicHttpException(403, { code: 'FORBIDDEN', message: 'Forbidden' });
          return {
            user: {
              mustChangePassword: false,
              roleAssignments: [{ role: 'SITE_MANAGER', siteId: f.siteId }],
            },
          };
        },
      } as unknown as AuthService;
      const cameras = {
        get: async (siteId: string, cameraId: string) => {
          assert.equal(siteId, f.siteId);
          assert.equal(cameraId, f.cameraId);
          return {
            id: f.cameraId,
            siteId: f.siteId,
            externalId: f.cameraId,
            type: mode === 'gate' ? 'GATE' : 'ZONE',
          };
        },
      } as unknown as CameraConfigurationService;
      const command = {
        commandId: randomUUID(),
        expectedRevision: 4,
        expectedConfigurationVersion: f.context.configurationVersion,
      };
      const fetcher = (async (url, init) => {
        const path = new URL(String(url)).pathname;
        calls.push(path.split('/').at(-1)!);
        assert.equal(
          new Headers(init?.headers).get('Authorization'),
          'Bearer synthetic-service-token',
        );
        if (path.endsWith('/capabilities'))
          return Response.json({
            schemaVersion: '1.0.0',
            hostId: 'edge',
            label: 'Synthetic host',
            sourceKinds: ['WEBCAM'],
            webcams: [{ id: 'usb0', label: 'USB' }],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            configurationResumeSupported: mode !== 'unsupported',
            ...(physicalRecovery
              ? { runtimeStatusSupported: true, captureResumeSupported: true }
              : {}),
            sourceRevision: 4,
          });
        const body = JSON.parse(String(init?.body));
        if (path.endsWith('/runtime-status')) {
          assert.deepEqual(body.generationBinding, activeBinding);
          assert.equal(body.expectedRevision, 4);
          assert.equal(new Headers(init?.headers).get('X-SmartSite-Camera-Id'), f.cameraId);
          return Response.json({
            schemaVersion: '1.0.0',
            sourceRevision: 4,
            generationBinding: activeBinding,
            state: running ? 'RUNNING' : 'EXITED',
            admissionConfigured: true,
            resourcesReady: !running,
            resourceReason: running ? 'NOT_CHECKED' : 'READY',
          });
        }
        if (path.endsWith('/resume-status')) {
          if (knownRunning)
            return Response.json({
              schemaVersion: '1.0.0',
              state: 'RUNNING',
              commandId: body.commandId,
              sourceRevision: 4,
              sourceKind: 'LIVE',
              generationBinding: {
                ...activeBinding,
                workerGenerationId: randomUUID(),
                streamSessionId: randomUUID(),
              },
              newGenerationBinding: activeBinding,
              configuration: {
                configurationVersion: f.context.configurationVersion,
                viewRevision: 1,
                bundleSha256: f.context.bundleSha256,
              },
            });
          if (mode === 'legacy404') return Response.json({ detail: 'Not Found' }, { status: 404 });
          if (mode === 'scope404')
            return Response.json({ code: 'SOURCE_SCOPE_NOT_FOUND' }, { status: 404 });
          if (!completed.has(body.commandId))
            return Response.json({ code: 'SOURCE_RESUME_NOT_FOUND' }, { status: 404 });
          if (activeCommand !== body.commandId)
            return Response.json({ code: 'SOURCE_RECONCILIATION_REQUIRED' }, { status: 409 });
          return Response.json(completed.get(body.commandId));
        }
        if (path.endsWith('/prepare-resume')) {
          if (physicalRecovery)
            assert.equal(body.expectedRuntimeState, running ? 'RUNNING' : 'EXITED');
          if (running) assert.equal(body.purpose, 'LEASE_RENEWAL');
          if (mode === 'guardStopped')
            return Response.json({ code: 'SOURCE_RUNTIME_CHANGED' }, { status: 409 });
          assert.deepEqual(body.generationBinding, activeBinding);
          preparedBinding = { ...activeBinding };
          assert.deepEqual(
            body.configuration,
            mode === 'capture'
              ? { mode: 'CAPTURE_ONLY' }
              : {
                  configurationVersion: f.context.configurationVersion,
                  viewRevision: 1,
                  bundleSha256: f.context.bundleSha256,
                },
          );
          if (mode === 'revoked') permitted = false;
          if (mode === 'changed')
            await db.query('UPDATE camera SET configuration_version=$2 WHERE id=$1', [
              f.cameraId,
              f.context.configurationVersion + 1,
            ]);
          return Response.json({
            schemaVersion: '1.0.0',
            state: prepareRunning ? 'RUNNING' : 'PREPARED',
            commandId: body.commandId,
            sourceRevision: 4,
            sourceKind: 'LIVE',
            currentGenerationId:
              mode === 'ownerMismatch' ? randomUUID() : activeBinding.workerGenerationId,
          });
        }
        assert.ok(path.endsWith('/commit-resume'));
        assert.ok(body.generation.secret);
        assert.notEqual(body.generation.workerGenerationId, f.generation.workerGenerationId);
        activeBinding = {
          cameraId: f.cameraId,
          workerGenerationId: body.generation.workerGenerationId,
          streamSessionId: body.generation.streamSessionId,
        };
        activeCommand = body.commandId;
        completed.set(body.commandId, {
          schemaVersion: '1.0.0',
          state: 'RUNNING',
          commandId: body.commandId,
          sourceRevision: 4,
          sourceKind: 'LIVE',
          generationBinding: preparedBinding,
          configuration: {
            configurationVersion: f.context.configurationVersion,
            viewRevision: 1,
            bundleSha256: f.context.bundleSha256,
          },
          newGenerationBinding: activeBinding,
        });
        if (mode === 'lost') return Response.json({ code: 'GATEWAY_TIMEOUT' }, { status: 504 });
        return Response.json({
          schemaVersion: '1.0.0',
          state: 'RUNNING',
          commandId: body.commandId,
          sourceRevision: 4,
          sourceKind: 'LIVE',
          currentGenerationId: body.generation.workerGenerationId,
        });
      }) as typeof fetch;
      return {
        ...f,
        calls,
        command,
        service: new CameraSourceService(config, auth, cameras, fetcher, db),
      };
    }
    await t.test('rotate only expiring active physical leases, even without a viewer', async () => {
      for (const mode of ['success', 'capture'] as const) {
        const f = await setup(
          mode,
          {
            hostId: 'edge',
            sourceKind: 'LIVE',
            sourceRevision: 4,
            probeReceiptId: randomUUID(),
            activationCommandId: randomUUID(),
          },
          false,
          false,
          240000,
          false,
          '2.1.0',
          true,
          true,
        );
        if (mode === 'capture')
          await db.query(
            'UPDATE camera_view_revision SET is_current=false,retired_at=clock_timestamp() WHERE camera_id=$1',
            [f.cameraId],
          );
        const renew = () => f.service.renewPhysicalLease(f.siteId, f.cameraId, () => true);
        const target = (await f.service.backgroundRecoveryTargetsWithOrigin()).find(
          (row) => row.cameraId === f.cameraId,
        );
        assert.equal(target?.renewalDue, true);
        assert.equal(await f.service.renewPhysicalLease(f.siteId, f.cameraId, () => false), false);
        assert.equal(
          await f.service.renewPhysicalLease(randomUUID(), f.cameraId, () => true),
          false,
        );
        let checks = 0;
        await assert.rejects(
          f.service.renewPhysicalLease(f.siteId, f.cameraId, () => ++checks < 3),
        );
        assert.ok(!f.calls.includes('prepare-resume'));
        const seen = new Set([f.generation.workerGenerationId]);
        for (let cycle = 1; cycle <= 3; cycle++) {
          // In this isolated schema only, shorten two leases at issuance. Issued
          // credentials remain immutable, and the final lease uses the real TTL.
          if (cycle === 1) {
            await db.query(`
              CREATE OR REPLACE FUNCTION short_test_lease() RETURNS trigger LANGUAGE plpgsql AS $$
              BEGIN
                NEW.expires_at := NEW.issued_at + interval '4 minutes';
                RETURN NEW;
              END $$;
              CREATE TRIGGER short_test_lease BEFORE INSERT ON camera_worker_generation
              FOR EACH ROW EXECUTE FUNCTION short_test_lease();
            `);
          }
          if (cycle === 3)
            await db.query('DROP TRIGGER short_test_lease ON camera_worker_generation');
          assert.equal(await renew(), true);
          const rows = await db.query(
            "SELECT id,expires_at>clock_timestamp()+interval '11 hours' AS fresh FROM camera_worker_generation WHERE camera_id=$1 AND is_current",
            [f.cameraId],
          );
          assert.equal(rows.length, 1);
          assert.equal(rows[0].fresh, cycle === 3);
          if (cycle === 3) assert.equal(await renew(), false);
          seen.add(rows[0].id);
          assert.equal(seen.size, cycle + 1);
          assert.equal(f.calls.filter((v) => v === 'commit-resume').length, cycle);
        }
        await db.query("UPDATE camera SET status='INACTIVE' WHERE id=$1", [f.cameraId]);
      }
    });
    await t.test(
      'background recovery rotates the capture owner without a current view or policy',
      async () => {
        const assignment: PhysicalSourceAssignment = {
          hostId: 'edge',
          sourceKind: 'LIVE',
          sourceRevision: 4,
          probeReceiptId: randomUUID(),
          activationCommandId: randomUUID(),
        };
        const f = await setup('capture', assignment, false, false, 120000, false, '2.1.0', true);
        await db.query(
          'UPDATE camera_view_revision SET is_current=false, retired_at=clock_timestamp() WHERE camera_id=$1',
          [f.cameraId],
        );
        assert.deepEqual(await f.service.backgroundRecoveryTargets(), [
          { siteId: f.siteId, cameraId: f.cameraId },
        ]);
        const candidate = await f.service.physicalRuntimeCandidate(f.siteId, f.cameraId);
        assert.equal(candidate?.viewRevision, null);
        const source = {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
        };
        await assert.rejects(f.service.resumeAfterRuntimeExit(source, async () => false));
        assert.ok(!f.calls.includes('prepare-resume'));
        const resumed = await f.service.resumeAfterRuntimeExit(source, async () => {
          // A concurrent sweep cannot issue a second generation under the same camera lock.
          await assert.rejects(
            f.service.resumeAfterRuntimeExit(source, async () => true),
            (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 409,
          );
          return true;
        });
        assert.ok('mode' in resumed && resumed.mode === 'CAPTURE_ONLY');
        assert.ok(!('bundleSha256' in resumed));
        assert.notEqual(resumed.currentGenerationId, source.generationId);
        assert.equal(resumed.sourceRevision, 4);
        assert.equal(f.calls.filter((v) => v === 'commit-resume').length, 1);
        await assert.rejects(f.service.resumeAfterRuntimeExit(source, async () => true));
        await db.query("UPDATE camera SET status='INACTIVE' WHERE id=$1", [f.cameraId]);
      },
    );
    await t.test(
      'request-driven owned-exit recovery uses exact status pins and guarded fresh generation',
      async () => {
        const assignment: PhysicalSourceAssignment = {
          hostId: 'edge',
          sourceKind: 'LIVE',
          sourceRevision: 4,
          probeReceiptId: randomUUID(),
          activationCommandId: randomUUID(),
        };
        const f = await setup('success', assignment, false, false, 120000, false, '2.1.0', true);
        assert.deepEqual(await f.service.backgroundRecoveryTargets(), [
          { siteId: f.siteId, cameraId: f.cameraId },
        ]);
        const candidate = await f.service.physicalRuntimeCandidate(f.siteId, f.cameraId);
        assert.equal(candidate?.status.state, 'EXITED');
        assert.equal(candidate?.status.resourcesReady, true);
        assert.equal(
          candidate?.status.generationBinding.workerGenerationId,
          f.generation.workerGenerationId,
        );
        assert.equal(await f.service.physicalRuntimeCandidate(randomUUID(), f.cameraId), null);
        assert.equal(f.calls.filter((value) => value === 'runtime-status').length, 1);
        const source = {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
        };
        await assert.rejects(f.service.resumeAfterRuntimeExit(source, async () => false));
        assert.equal(f.calls.filter((value) => value === 'prepare-resume').length, 0);
        const resumed = await f.service.resumeAfterRuntimeExit(source, async () => true);
        assert.notEqual(resumed.currentGenerationId, f.generation.workerGenerationId);
        assert.equal(f.calls.filter((value) => value === 'prepare-resume').length, 1);
        assert.equal(f.calls.filter((value) => value === 'commit-resume').length, 1);
        const rows = await db.query(
          'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
          [f.cameraId],
        );
        assert.deepEqual(
          rows.map((row: { id: string }) => row.id),
          [resumed.currentGenerationId],
        );
        await db.query("UPDATE camera SET status='INACTIVE' WHERE id=$1", [f.cameraId]);
        assert.deepEqual(await f.service.backgroundRecoveryTargets(), []);
        assert.equal(await f.service.physicalRuntimeCandidate(f.siteId, f.cameraId), null);
      },
    );

    await t.test(
      'manual stop racing before guarded preparation cannot issue a generation',
      async () => {
        const assignment: PhysicalSourceAssignment = {
          hostId: 'edge',
          sourceKind: 'LIVE',
          sourceRevision: 4,
          probeReceiptId: randomUUID(),
          activationCommandId: randomUUID(),
        };
        const f = await setup(
          'guardStopped',
          assignment,
          false,
          false,
          120000,
          false,
          '2.1.0',
          true,
        );
        await assert.rejects(
          f.service.resumeAfterRuntimeExit(
            {
              cameraId: f.cameraId,
              generationId: f.generation.workerGenerationId,
              streamSessionId: f.generation.streamSessionId,
            },
            async () => true,
          ),
          (error) => error instanceof PublicHttpException && error.getStatus() === 409,
        );
        assert.equal(f.calls.filter((value) => value === 'prepare-resume').length, 1);
        assert.equal(f.calls.filter((value) => value === 'commit-resume').length, 0);
        const rows = await db.query(
          'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
          [f.cameraId],
        );
        assert.deepEqual(
          rows.map((row: { id: string }) => row.id),
          [f.generation.workerGenerationId],
        );
      },
    );

    await t.test('resume accepts retained policy v2.1', async () => {
      const f = await setup('success', undefined, true, false, 120000, false, '2.1.0');
      const result = await f.service.resume(
        'synthetic-user-token',
        f.siteId,
        f.cameraId,
        'edge',
        f.command,
      );
      assert.equal(result.state, 'STARTED');
    });
    await t.test(
      'expired current owner is renewed after stopped proof without replacing view',
      async () => {
        const f = await setup('success', undefined, true, false, 5000);
        await setTimeout(5000);
        const before = await db.query(
          'SELECT to_jsonb(v) AS view FROM camera_view_revision v WHERE camera_id=$1',
          [f.cameraId],
        );
        const result = await f.service.resume(
          'synthetic-user-token',
          f.siteId,
          f.cameraId,
          'edge',
          f.command,
        );
        assert.equal(result.state, 'STARTED');
        assert.notEqual(result.currentGenerationId, f.generation.workerGenerationId);
        assert.deepEqual(
          await db.query(
            'SELECT to_jsonb(v) AS view FROM camera_view_revision v WHERE camera_id=$1',
            [f.cameraId],
          ),
          before,
        );
        const [owner] = await db.query(
          'SELECT expires_at>clock_timestamp() AS valid FROM camera_worker_generation WHERE id=$1 AND is_current',
          [result.currentGenerationId],
        );
        assert.equal(owner.valid, true);
        assert.equal(f.calls.filter((p) => p === 'commit-resume').length, 1);
      },
    );
    await t.test(
      'expired owner reported RUNNING cannot be reused or renewed without stopped proof',
      async () => {
        const f = await setup('success', undefined, true, true, 5000);
        await setTimeout(5000);
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!f.calls.includes('commit-resume'));
        const [count] = await db.query(
          'SELECT count(*) AS count FROM camera_worker_generation WHERE camera_id=$1',
          [f.cameraId],
        );
        assert.equal(count.count, '1');
      },
    );
    await t.test('known RUNNING retry cannot report an expired owner as started', async () => {
      const f = await setup('success', undefined, true, false, 5000, true);
      await setTimeout(5000);
      await assert.rejects(
        f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
        (e) => e instanceof PublicHttpException && e.getStatus() === 409,
      );
      assert.deepEqual(f.calls, ['capabilities', 'resume-status']);
      const [count] = await db.query(
        'SELECT count(*) AS count FROM camera_worker_generation WHERE camera_id=$1',
        [f.cameraId],
      );
      assert.equal(count.count, '1');
    });
    for (const terminal of ['revoked', 'superseded'] as const)
      await t.test(terminal + ' owner is not eligible for manual resume', async () => {
        const f = await setup();
        await db.query(
          terminal === 'revoked'
            ? 'UPDATE camera_worker_generation SET revoked_at=clock_timestamp(),is_current=false WHERE id=$1'
            : 'UPDATE camera_worker_generation SET superseded_at=clock_timestamp(),is_current=false WHERE id=$1',
          [f.generation.workerGenerationId],
        );
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!f.calls.includes('prepare-resume'));
      });
    await t.test(
      'new owner is committed, existing region geometry/view survive and response has no credential',
      async () => {
        const f = await setup();
        const before = await db.query(
          'SELECT to_jsonb(v) AS view FROM camera_view_revision v WHERE camera_id=$1',
          [f.cameraId],
        );
        const result = await f.service.resume(
          'synthetic-user-token',
          f.siteId,
          f.cameraId,
          'edge',
          f.command,
        );
        assert.equal(result.state, 'STARTED');
        assert.equal(result.configurationVersion, f.context.configurationVersion);
        assert.equal(result.viewRevision, 1);
        assert.equal(result.sourceRevision, 4);
        assert.equal(result.bundleSha256, f.context.bundleSha256);
        assert.deepEqual(f.calls, [
          'capabilities',
          'resume-status',
          'prepare-resume',
          'commit-resume',
        ]);
        assert.doesNotMatch(JSON.stringify(result), /secret|token/);
        assert.deepEqual(
          await db.query(
            'SELECT to_jsonb(v) AS view FROM camera_view_revision v WHERE camera_id=$1',
            [f.cameraId],
          ),
          before,
        );
        const [owner] = await db.query(
          'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
          [f.cameraId],
        );
        assert.equal(owner.id, result.currentGenerationId);
        const beforeRetry = await db.query(
          'SELECT id,is_current FROM camera_worker_generation WHERE camera_id=$1 ORDER BY id',
          [f.cameraId],
        );
        assert.deepEqual(
          await f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          result,
        );
        assert.deepEqual(
          await db.query(
            'SELECT id,is_current FROM camera_worker_generation WHERE camera_id=$1 ORDER BY id',
            [f.cameraId],
          ),
          beforeRetry,
        );
        assert.equal(f.calls.filter((p) => p === 'commit-resume').length, 1);
      },
    );
    await t.test(
      'assigned resume preserves tested receipt and source revision with new activation command',
      async () => {
        const assignment: PhysicalSourceAssignment = {
          hostId: 'edge',
          sourceKind: 'LIVE',
          sourceRevision: 4,
          probeReceiptId: randomUUID(),
          activationCommandId: randomUUID(),
        };
        const f = await setup('success', assignment, false);
        const result = await f.service.resume(
          'synthetic-user-token',
          f.siteId,
          f.cameraId,
          'edge',
          f.command,
        );
        const [row] = await db.query(
          'SELECT physical_host_id,physical_source_kind,physical_source_revision,physical_probe_receipt_id,physical_activation_command_id FROM camera_worker_generation WHERE id=$1',
          [result.currentGenerationId],
        );
        assert.deepEqual(row, {
          physical_host_id: 'edge',
          physical_source_kind: 'LIVE',
          physical_source_revision: '4',
          physical_probe_receipt_id: assignment.probeReceiptId,
          physical_activation_command_id: f.command.commandId,
        });
        assert.deepEqual(
          await f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          result,
        );
      },
    );
    await t.test(
      'nonstatic legacy-null generation cannot enroll through manual resume',
      async () => {
        const f = await setup('success', undefined, false);
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          /Physical source assignment is required/,
        );
        assert.ok(!f.calls.includes('prepare-resume'));
      },
    );
    for (const mismatch of ['host', 'revision'] as const)
      await t.test('assigned resume rejects changed ' + mismatch, async () => {
        const assignment: PhysicalSourceAssignment = {
          hostId: mismatch === 'host' ? 'other-edge' : 'edge',
          sourceKind: 'LIVE',
          sourceRevision: mismatch === 'revision' ? 3 : 4,
          probeReceiptId: randomUUID(),
          activationCommandId: randomUUID(),
        };
        const f = await setup('success', assignment, false);
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          /Physical source assignment changed/,
        );
        assert.ok(!f.calls.includes('prepare-resume'));
        const [row] = await db.query(
          'SELECT count(*) AS count FROM camera_worker_generation WHERE camera_id=$1',
          [f.cameraId],
        );
        assert.equal(row.count, '1');
      });
    await t.test(
      'lost response replays committed status and superseded command never rotates again',
      async () => {
        const f = await setup('lost');
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          (e) => e instanceof PublicHttpException && e.getStatus() === 504,
        );
        const first = await f.service.resume(
          'synthetic-user-token',
          f.siteId,
          f.cameraId,
          'edge',
          f.command,
        );
        assert.equal(first.state, 'STARTED');
        assert.equal(f.calls.filter((p) => p === 'commit-resume').length, 1);
        const next = { ...f.command, commandId: randomUUID() };
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', next),
          (e) => e instanceof PublicHttpException && e.getStatus() === 504,
        );
        const beforeOldRetry = await db.query(
          'SELECT id,is_current FROM camera_worker_generation WHERE camera_id=$1 ORDER BY id',
          [f.cameraId],
        );
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.deepEqual(
          await db.query(
            'SELECT id,is_current FROM camera_worker_generation WHERE camera_id=$1 ORDER BY id',
            [f.cameraId],
          ),
          beforeOldRetry,
        );
        assert.equal(f.calls.filter((p) => p === 'commit-resume').length, 2);
      },
    );
    for (const [mode, status] of [
      ['unsupported', 503],
      ['gate', 409],
      ['revoked', 403],
      ['changed', 409],
      ['legacy404', 503],
      ['scope404', 503],
      ['ownerMismatch', 503],
    ] as const)
      await t.test(mode + ' fails before remote commit without a new owner', async () => {
        const f = await setup(mode);
        await assert.rejects(
          f.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', f.command),
          (e) => e instanceof PublicHttpException && e.getStatus() === status,
        );
        assert.ok(!f.calls.includes('commit-resume'));
        assert.deepEqual(
          (
            await db.query(
              'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
              [f.cameraId],
            )
          ).map((r: { id: string }) => r.id),
          [f.generation.workerGenerationId],
        );
      });
  } finally {
    await owned.dispose();
  }
});

test('resumeAfterSourceGap transitions active heads/pending via canonical renewal and enforces route/config invariants on PostgreSQL', async (t) => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  try {
    await owned.initialize();
    await db.transaction(async (manager) => {
      for (const migration of [
        new WorkerEventAdmission1795046400002(),
        new TrackedSubjectStorage1795046400003(),
        new TrackedPendingRecoveryIndex1795046400004(),
        new TrackedWireGenerationFence1795046400008(),
        new CameraPpePolicyStorage1795046400010(),
      ])
        await migration.up(manager.queryRunner!);
    });

    async function setupScenario(
      options: {
        claimTracked?: boolean;
        assignment?: PhysicalSourceAssignment;
        dynamic?: boolean;
        removeHostAtPrepare?: boolean;
        routeOverride?: 'LEGACY' | null;
        hostIdForSite?: string;
        changeConfigAtPrepare?: boolean;
        capabilitiesMode?:
          | 'valid'
          | 'wrong-host'
          | 'unsupported'
          | 'missing-revision'
          | 'network-error'
          | 'invalid-payload';
        afterIssueHook?: (context: {
          cameraId: string;
          envStore: Map<string, unknown>;
          issued: { workerGenerationId: string; streamSessionId: string };
        }) => Promise<void>;
      } = {},
    ) {
      const f = await seedTrackedFrameFixture(db, ['HARD_HAT'], options.assignment);
      await issueV2PolicyFixture(db, f);
      const routeEpoch = '00000000-0000-4000-8000-000000000001';
      const officer = randomUUID();
      await db.query(
        "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$1::uuid::text,'Synthetic officer','synthetic-non-login-hash',true,false)",
        [officer],
      );
      await db.query(
        "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SAFETY_OFFICER')",
        [randomUUID(), officer, f.siteId],
      );

      const authService = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
        profileSha256: 'a'.repeat(64),
        allowedCameraIds: [f.cameraId],
        clockToleranceMs: 5000,
        routeEpoch,
      });
      const store = new TrackedFramePrototypeStore(authService, {
        pendingTtlMs: 30000,
        maxPendingFrames: 16,
        maxPendingParts: 32,
        maxPendingPayloadBytes: 100000,
      });
      const inbox = new TrackedPpeInboxProjection(db, { maxRecipients: 8 });
      const admission = new TrackedFrameAdmission(
        authService,
        {
          firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
          maxCaptureGapMs: 10000,
          maxSourceSequenceGap: '1',
          maxSegmentRows: 32,
        },
        {
          async project(manager, frame) {
            await inbox.projectFrame(manager, {
              siteId: frame.scope.siteId,
              cameraId: frame.scope.cameraId,
              scopeSha256: frame.scope.scopeSha256,
              coordinatorEventId: frame.coordinatorEventId,
            });
          },
        },
      );

      const segmentId = randomUUID();
      let sealedEventId: string | undefined;
      let stagedPartEventId: string | undefined;
      let gapCoordinatorEventId: string | undefined;
      let gapFrameId: string | undefined;

      if (options.claimTracked !== false) {
        const base = f.event();
        const firstPart1 = {
          ...base,
          framePartition: { ...base.framePartition, partIndex: 1, partCount: 2 },
          observations: [
            {
              type: 'PERSON',
              trackId: 1,
              boundingBox: {
                coordinateSpace: 'NORMALIZED_0_1',
                x1: 0.3,
                y1: 0.2,
                x2: 0.6,
                y2: 0.7,
              },
            },
            {
              type: 'PPE',
              trackId: 1,
              ppeItem: 'HARD_HAT',
              status: 'MISSING',
              regionId: f.ppeRegionId!,
              geometryVersion: 1,
            },
          ],
          continuity: {
            ...base.continuity,
            subjects: [
              {
                personObservationIndex: 0,
                segmentId,
                link: { kind: 'START', reason: 'INITIAL' },
              },
            ],
          },
        };
        const firstPart0 = {
          ...firstPart1,
          eventId: randomUUID(),
          observations: [],
          framePartition: { ...firstPart1.framePartition, partIndex: 0 },
          continuity: { ...firstPart1.continuity, subjects: [] },
        };
        sealedEventId = firstPart0.eventId;
        await store.store(db, firstPart1, f.context, f.generation.secret);
        await store.store(db, firstPart0, f.context, f.generation.secret);
        assert.equal(
          (
            await admission.process(
              db,
              {
                cameraId: f.cameraId,
                generationId: f.generation.workerGenerationId,
                streamSessionId: f.generation.streamSessionId,
                frameId: firstPart1.framePartition.frameId,
              },
              f.generation.secret,
            )
          ).kind,
          'SEALED',
        );

        const gapCoord = f.event(0, 1, '2');
        const staged = f.event(1, 2, '3');
        gapCoordinatorEventId = gapCoord.eventId;
        gapFrameId = gapCoord.framePartition.frameId;
        stagedPartEventId = staged.eventId;
        await store.store(db, gapCoord, f.context, f.generation.secret);
        await store.store(db, staged, f.context, f.generation.secret);

        const recovery = await admission.recoverCurrent(db, f.cameraId, 8);
        assert.ok(
          recovery.some(
            (r) =>
              r.frameId === gapFrameId &&
              r.kind === 'PENDING_PREDECESSOR' &&
              r.reason === 'SOURCE_GAP',
          ),
        );
      } else if (options.routeOverride === 'LEGACY') {
        await db.query(
          "UPDATE camera_worker_generation SET observation_route_mode='LEGACY' WHERE id=$1",
          [f.generation.workerGenerationId],
        );
      }

      const policy = {
        profile: {
          wireVersion: '1.7.0',
          routeEpoch,
          profileSha256: 'a'.repeat(64),
          allowedCameraIds: options.dynamic ? [] : [f.cameraId],
          clockToleranceMs: 5000,
        },
        pending: {
          pendingTtlMs: 30000,
          maxPendingFrames: 8,
          maxPendingParts: 16,
          maxPendingPayloadBytes: 100000,
        },
        heads: {
          firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
          maxCaptureGapMs: 10000,
          maxSourceSequenceGap: '1',
          maxSegmentRows: 32,
        },
        recovery: {
          intervalMs: 50,
          maxFramesPerCamera: 8,
          automaticResume: { hostId: 'local-ai', minPersistentMs: 2000, maxStarts: 3 },
        },
        maxRecipients: 8,
      };
      const envStore = new Map<string, unknown>([
        ['NODE_ENV', 'test'],
        ['SMARTSITE_AI_SERVICE_TOKEN', 'a'.repeat(32)],
        ['AI_TRACKED_FRAME_RUNTIME_ENABLED', true],
        ['SMARTSITE_AI_SOURCE_APPLY_ENABLED', true],
        ['AI_CONFIGURATION_CAMERA_IDS', options.dynamic ? [] : [f.cameraId]],
        ['AI_TRACKED_FRAME_RUNTIME_POLICY', policy],
        [
          'SMARTSITE_AI_SOURCE_HOSTS',
          JSON.stringify([
            {
              id: options.assignment?.hostId ?? 'local-ai',
              label: 'Local host',
              siteIds: [options.hostIdForSite ?? f.siteId],
              origin: 'http://127.0.0.1:62035',
            },
          ]),
        ],
      ]);
      const config = {
        get(key: string) {
          return envStore.get(key);
        },
      } as unknown as ConfigService<BackendEnvironment, true>;
      const auth = {
        authenticate: async () => {
          throw new Error('internal recovery must not call user token auth');
        },
      } as unknown as AuthService;
      const cameras = {
        get: async (siteId: string, cameraId: string) => {
          assert.equal(siteId, f.siteId);
          assert.equal(cameraId, f.cameraId);
          return { id: f.cameraId, siteId: f.siteId, externalId: f.cameraId, type: 'ZONE' };
        },
      } as unknown as CameraConfigurationService;

      const calls: string[] = [];
      let routeSeenAtCommit: string | null | undefined;
      let commitBodyGeneration: { workerGenerationId: string; streamSessionId: string } | undefined;
      const fetcher = (async (url, init) => {
        const path = new URL(String(url)).pathname;
        calls.push(path.split('/').at(-1)!);
        if (path.endsWith('/capabilities')) {
          const mode = options.capabilitiesMode ?? 'valid';
          if (mode === 'network-error') throw new Error('ECONNREFUSED synthetic');
          if (mode === 'invalid-payload') return Response.json({ bad: true });
          return Response.json({
            schemaVersion: '1.0.0',
            hostId:
              mode === 'wrong-host' ? 'other-host' : (options.assignment?.hostId ?? 'local-ai'),
            label: 'Local host',
            sourceKinds: ['WEBCAM'],
            webcams: [{ id: 'usb0', label: 'USB' }],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            ...(mode === 'unsupported'
              ? { configurationResumeSupported: false }
              : { configurationResumeSupported: true }),
            ...(mode === 'missing-revision' ? {} : { sourceRevision: 4 }),
          });
        }
        const body = JSON.parse(String(init?.body));
        if (path.endsWith('/resume-status'))
          return Response.json({ code: 'SOURCE_RESUME_NOT_FOUND' }, { status: 404 });
        if (path.endsWith('/prepare-resume')) {
          assert.deepEqual(body.generationBinding, {
            cameraId: f.cameraId,
            workerGenerationId: f.generation.workerGenerationId,
            streamSessionId: f.generation.streamSessionId,
          });
          assert.deepEqual(body.configuration, {
            configurationVersion: f.context.configurationVersion,
            viewRevision: 1,
            bundleSha256: f.context.bundleSha256,
          });
          if (options.removeHostAtPrepare) envStore.set('SMARTSITE_AI_SOURCE_HOSTS', '[]');
          if (options.changeConfigAtPrepare)
            await db.query('UPDATE camera SET configuration_version=$2 WHERE id=$1', [
              f.cameraId,
              f.context.configurationVersion + 1,
            ]);
          return Response.json({
            schemaVersion: '1.0.0',
            state: 'PREPARED',
            commandId: body.commandId,
            sourceRevision: 4,
            sourceKind: 'LIVE',
            currentGenerationId: f.generation.workerGenerationId,
          });
        }
        assert.ok(path.endsWith('/commit-resume'));
        commitBodyGeneration = body.generation;
        const [issuedRow] = await db.query<
          Array<{
            id: string;
            stream_session_id: string;
            is_current: boolean;
            observation_route_mode: string | null;
          }>
        >(
          'SELECT id,stream_session_id,is_current,observation_route_mode FROM camera_worker_generation WHERE id=$1',
          [body.generation.workerGenerationId],
        );
        assert.ok(issuedRow);
        assert.equal(issuedRow.is_current, true);
        assert.equal(issuedRow.stream_session_id, body.generation.streamSessionId);
        routeSeenAtCommit = issuedRow.observation_route_mode;
        return Response.json({
          schemaVersion: '1.0.0',
          state: 'RUNNING',
          commandId: body.commandId,
          sourceRevision: 4,
          sourceKind: 'LIVE',
          currentGenerationId: body.generation.workerGenerationId,
        });
      }) as typeof fetch;

      let interceptedDb = db;
      if (options.afterIssueHook) {
        const hook = options.afterIssueHook;
        interceptedDb = Object.create(db, {
          transaction: {
            async value(...args: unknown[]) {
              const result = await (
                db.transaction as (...txArgs: unknown[]) => Promise<unknown>
              ).apply(db, args);
              if (
                result &&
                typeof result === 'object' &&
                'workerGenerationId' in result &&
                'streamSessionId' in result
              ) {
                await hook({
                  cameraId: f.cameraId,
                  envStore,
                  issued: result as { workerGenerationId: string; streamSessionId: string },
                });
              }
              return result;
            },
          },
        });
      }

      return {
        ...f,
        admission,
        segmentId,
        sealedEventId,
        stagedPartEventId,
        gapCoordinatorEventId,
        gapFrameId,
        calls,
        envStore,
        routeSeenAtCommit: () => routeSeenAtCommit,
        commitBodyGeneration: () => commitBodyGeneration,
        service: new CameraSourceService(config, auth, cameras, fetcher, interceptedDb),
      };
    }

    await t.test(
      'assigned dynamic camera resumes on persisted host rather than global fallback',
      async () => {
        const assignment: PhysicalSourceAssignment = {
          hostId: 'assigned-edge',
          sourceKind: 'LIVE',
          sourceRevision: 4,
          probeReceiptId: randomUUID(),
          activationCommandId: randomUUID(),
        };
        const f = await setupScenario({ assignment, dynamic: true });
        const result = await f.service.resumeAfterSourceGap(
          {
            cameraId: f.cameraId,
            generationId: f.generation.workerGenerationId,
            streamSessionId: f.generation.streamSessionId,
          },
          async () => true,
        );
        assert.equal(result.state, 'STARTED');
        const [row] = await db.query(
          'SELECT physical_host_id,physical_probe_receipt_id FROM camera_worker_generation WHERE id=$1',
          [result.currentGenerationId],
        );
        assert.deepEqual(row, {
          physical_host_id: 'assigned-edge',
          physical_probe_receipt_id: assignment.probeReceiptId,
        });
        assert.deepEqual(f.envStore.get('AI_CONFIGURATION_CAMERA_IDS'), []);
      },
    );
    await t.test(
      'assigned recovery denies removed/cross-Site host, stale owner/revision and changed preparation',
      async () => {
        for (const mode of ['removed', 'cross-site', 'owner', 'revision', 'prepare'] as const) {
          const assignment: PhysicalSourceAssignment = {
            hostId: 'assigned-edge',
            sourceKind: 'LIVE',
            sourceRevision: mode === 'revision' ? 3 : 4,
            probeReceiptId: randomUUID(),
            activationCommandId: randomUUID(),
          };
          const f = await setupScenario({
            assignment,
            dynamic: true,
            hostIdForSite: mode === 'cross-site' ? randomUUID() : undefined,
            removeHostAtPrepare: mode === 'prepare',
          });
          if (mode === 'removed') f.envStore.set('SMARTSITE_AI_SOURCE_HOSTS', '[]');
          await assert.rejects(
            f.service.resumeAfterSourceGap(
              {
                cameraId: f.cameraId,
                generationId: mode === 'owner' ? randomUUID() : f.generation.workerGenerationId,
                streamSessionId: f.generation.streamSessionId,
              },
              async () => true,
            ),
          );
          assert.ok(!f.calls.includes('commit-resume'));
          const [row] = await db.query(
            'SELECT count(*) AS count FROM camera_worker_generation WHERE camera_id=$1',
            [f.cameraId],
          );
          assert.equal(row.count, '1');
        }
      },
    );
    await t.test('legacy null nonstatic owner cannot use global fallback', async () => {
      const f = await setupScenario({ dynamic: true });
      await assert.rejects(
        f.service.resumeAfterSourceGap(
          {
            cameraId: f.cameraId,
            generationId: f.generation.workerGenerationId,
            streamSessionId: f.generation.streamSessionId,
          },
          async () => true,
        ),
      );
      assert.deepEqual(f.calls, []);
    });
    await t.test(
      'canonical renewal transitions active heads/pending, accepts fresh NULL route before commit, and preserves evidence',
      async () => {
        const f = await setupScenario();
        const gapKey = {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
          frameId: f.gapFrameId!,
        };
        let recheckCalls = 0;
        const result = await f.service.resumeAfterSourceGap(gapKey, async () => {
          recheckCalls++;
          return f.admission.recheckSourceGap(db, gapKey);
        });

        assert.equal(result.state, 'STARTED');
        assert.equal(result.sourceRevision, 4);
        assert.equal(result.configurationVersion, f.context.configurationVersion);
        assert.equal(result.viewRevision, 1);
        assert.equal(result.bundleSha256, f.context.bundleSha256);
        assert.notEqual(result.currentGenerationId, f.generation.workerGenerationId);
        assert.deepEqual(f.calls, [
          'capabilities',
          'capabilities',
          'resume-status',
          'prepare-resume',
          'commit-resume',
        ]);
        // Must accept the newly issued generation with observation_route_mode=NULL before commit.
        assert.equal(f.routeSeenAtCommit(), null);
        assert.equal(f.commitBodyGeneration()?.workerGenerationId, result.currentGenerationId);
        // Must only invoke gapStillCurrent before issuance (initial + resumeWithAuthority + 2 pre-issue checks).
        assert.equal(recheckCalls, 4);
        assert.doesNotMatch(JSON.stringify(result), /secret|token/);

        const [oldGen] = await db.query(
          'SELECT is_current,superseded_at FROM camera_worker_generation WHERE id=$1',
          [f.generation.workerGenerationId],
        );
        assert.equal(oldGen.is_current, false);
        assert.ok(oldGen.superseded_at instanceof Date);

        const [retiredSegment] = await db.query(
          'SELECT state,retirement_reason,retirement_provenance FROM ai_subject_segment WHERE segment_id=$1',
          [f.segmentId],
        );
        assert.equal(retiredSegment.state, 'RETIRED');
        assert.equal(retiredSegment.retirement_reason, 'SOURCE_TRANSITION');
        assert.equal(
          retiredSegment.retirement_provenance.supersedingGenerationId,
          result.currentGenerationId,
        );

        const [episode] = await db.query(
          'SELECT collection_state FROM safety_episode WHERE camera_id=$1',
          [f.cameraId],
        );
        assert.equal(episode.collection_state, 'SEALED');

        const [staged] = await db.query(
          'SELECT tracking_frame_state AS state FROM ai_observation_event WHERE event_id=$1',
          [f.stagedPartEventId!],
        );
        assert.equal(staged.state, 'PART_EXPIRED');

        const [gapCoord] = await db.query(
          'SELECT tracking_frame_state AS state,tracking_frame_result AS result FROM ai_observation_event WHERE event_id=$1',
          [f.gapCoordinatorEventId!],
        );
        assert.equal(gapCoord.state, 'REVIEW_ONLY');
        assert.equal(gapCoord.result.reason, 'TRUSTED_SOURCE_TRANSITION');

        const [sealed] = await db.query(
          'SELECT tracking_frame_state AS state FROM ai_observation_event WHERE event_id=$1',
          [f.sealedEventId!],
        );
        assert.equal(sealed.state, 'SEALED');
      },
    );

    await t.test('old NULL and LEGACY generations are denied on initial owner query', async () => {
      for (const routeOverride of [null, 'LEGACY'] as const) {
        const f = await setupScenario({ claimTracked: false, routeOverride });
        await assert.rejects(
          f.service.resumeAfterSourceGap(
            {
              cameraId: f.cameraId,
              generationId: f.generation.workerGenerationId,
              streamSessionId: f.generation.streamSessionId,
            },
            async () => true,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.deepEqual(f.calls, []);
        const [current] = await db.query(
          'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
          [f.cameraId],
        );
        assert.equal(current.id, f.generation.workerGenerationId);
      }
    });

    await t.test(
      'missing site host, stale gap, and config change before prepare deny without commit',
      async () => {
        const noHost = await setupScenario({ hostIdForSite: randomUUID() });
        await assert.rejects(
          noHost.service.resumeAfterSourceGap(
            {
              cameraId: noHost.cameraId,
              generationId: noHost.generation.workerGenerationId,
              streamSessionId: noHost.generation.streamSessionId,
            },
            async () => true,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 503,
        );
        assert.deepEqual(noHost.calls, []);

        const staleGap = await setupScenario();
        await assert.rejects(
          staleGap.service.resumeAfterSourceGap(
            {
              cameraId: staleGap.cameraId,
              generationId: staleGap.generation.workerGenerationId,
              streamSessionId: staleGap.generation.streamSessionId,
            },
            async () => false,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.deepEqual(staleGap.calls, []);

        const changedPrepare = await setupScenario({ changeConfigAtPrepare: true });
        await assert.rejects(
          changedPrepare.service.resumeAfterSourceGap(
            {
              cameraId: changedPrepare.cameraId,
              generationId: changedPrepare.generation.workerGenerationId,
              streamSessionId: changedPrepare.generation.streamSessionId,
            },
            async () => true,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!changedPrepare.calls.includes('commit-resume'));
        const [unchangedOwner] = await db.query(
          'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
          [changedPrepare.cameraId],
        );
        assert.equal(unchangedOwner.id, changedPrepare.generation.workerGenerationId);

        for (const capabilitiesMode of [
          'wrong-host',
          'unsupported',
          'missing-revision',
          'network-error',
          'invalid-payload',
        ] as const) {
          const capScenario = await setupScenario({ capabilitiesMode });
          await assert.rejects(
            capScenario.service.resumeAfterSourceGap(
              {
                cameraId: capScenario.cameraId,
                generationId: capScenario.generation.workerGenerationId,
                streamSessionId: capScenario.generation.streamSessionId,
              },
              async () => true,
            ),
            (e) => e instanceof PublicHttpException && e.getStatus() === 503,
          );
          assert.deepEqual(capScenario.calls, ['capabilities']);
          const [sameOwner] = await db.query(
            'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
            [capScenario.cameraId],
          );
          assert.equal(sameOwner.id, capScenario.generation.workerGenerationId);
        }
      },
    );

    await t.test(
      'configuration or route change between renewal and commit denies before remote commit',
      async () => {
        const configChanged = await setupScenario({
          afterIssueHook: async ({ cameraId }) => {
            await db.query('UPDATE camera SET configuration_version=3 WHERE id=$1', [cameraId]);
          },
        });
        await assert.rejects(
          configChanged.service.resumeAfterSourceGap(
            {
              cameraId: configChanged.cameraId,
              generationId: configChanged.generation.workerGenerationId,
              streamSessionId: configChanged.generation.streamSessionId,
            },
            async () => true,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!configChanged.calls.includes('commit-resume'));

        const routeTampered = await setupScenario({
          afterIssueHook: async ({ issued }) => {
            await db.query(
              "UPDATE camera_worker_generation SET observation_route_mode='LEGACY' WHERE id=$1",
              [issued.workerGenerationId],
            );
          },
        });
        await assert.rejects(
          routeTampered.service.resumeAfterSourceGap(
            {
              cameraId: routeTampered.cameraId,
              generationId: routeTampered.generation.workerGenerationId,
              streamSessionId: routeTampered.generation.streamSessionId,
            },
            async () => true,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!routeTampered.calls.includes('commit-resume'));

        const disabledBeforeCommit = await setupScenario({
          afterIssueHook: async ({ envStore }) => {
            envStore.set('SMARTSITE_AI_SOURCE_APPLY_ENABLED', false);
          },
        });
        await assert.rejects(
          disabledBeforeCommit.service.resumeAfterSourceGap(
            {
              cameraId: disabledBeforeCommit.cameraId,
              generationId: disabledBeforeCommit.generation.workerGenerationId,
              streamSessionId: disabledBeforeCommit.generation.streamSessionId,
            },
            async () => true,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 503,
        );
        assert.ok(!disabledBeforeCommit.calls.includes('commit-resume'));
      },
    );

    await t.test(
      'AppModule wires TrackedSourceGapResume into TrackedFrameRuntimeModule only when automaticResume is configured',
      async () => {
        const f = await setupScenario({ claimTracked: false });
        const saved = new Map<string, string | undefined>();
        const baseEnv = {
          NODE_ENV: 'test',
          SMARTSITE_AI_SERVICE_TOKEN: 'b'.repeat(32),
          AI_CONFIGURATION_CAMERA_IDS: f.cameraId,
          DATABASE_URL: resolveTestDatabaseUrl(),
          DATABASE_SCHEMA: db.driver.schema!,
          SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16',
          AI_TRACKED_FRAME_RUNTIME_ENABLED: 'true',
          AI_TRACKED_FRAME_RUNTIME_POLICY: JSON.stringify({
            profile: {
              wireVersion: '1.6.0',
              routeEpoch: '00000000-0000-4000-8000-000000000001',
              profileSha256: 'a'.repeat(64),
              allowedCameraIds: [f.cameraId],
              clockToleranceMs: 5000,
            },
            pending: {
              pendingTtlMs: 30000,
              maxPendingFrames: 8,
              maxPendingParts: 16,
              maxPendingPayloadBytes: 100000,
            },
            heads: {
              firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
              maxCaptureGapMs: 10000,
              maxSourceSequenceGap: '1',
              maxSegmentRows: 32,
            },
            recovery: {
              intervalMs: 50,
              maxFramesPerCamera: 8,
              automaticResume: { hostId: 'local-ai', minPersistentMs: 2000, maxStarts: 3 },
            },
            maxRecipients: 8,
          }),
        };
        try {
          for (const [k, v] of Object.entries(baseEnv)) {
            saved.set(k, process.env[k]);
            process.env[k] = v;
          }
          const { AppModule } = await import(
            new URL('../../src/app.module.js?gap-resume-enabled', import.meta.url).href
          );
          const cfg = createTestConfig(baseEnv);
          const mod = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(ConfigService)
            .useValue(cfg)
            .overrideProvider(PARAMS_PROVIDER_TOKEN)
            .useValue(createLoggerParams(cfg, { write: () => undefined }))
            .compile();
          try {
            assert.ok(mod.get(TrackedSourceGapResume) instanceof TrackedSourceGapResume);
            assert.ok(mod.get(TrackedFrameRecovery) instanceof TrackedFrameRecovery);
            assert.ok(mod.get(CameraSourceService) instanceof CameraSourceService);
          } finally {
            await mod.close();
          }

          const omittedEnv = {
            ...baseEnv,
            AI_TRACKED_FRAME_RUNTIME_POLICY: JSON.stringify({
              ...JSON.parse(baseEnv.AI_TRACKED_FRAME_RUNTIME_POLICY),
              recovery: { intervalMs: 50, maxFramesPerCamera: 8 },
            }),
          };
          for (const [k, v] of Object.entries(omittedEnv)) process.env[k] = v;
          const { AppModule: AppModuleDisabled } = await import(
            new URL('../../src/app.module.js?gap-resume-disabled', import.meta.url).href
          );
          const cfg2 = createTestConfig(omittedEnv);
          const mod2 = await Test.createTestingModule({ imports: [AppModuleDisabled] })
            .overrideProvider(ConfigService)
            .useValue(cfg2)
            .overrideProvider(PARAMS_PROVIDER_TOKEN)
            .useValue(createLoggerParams(cfg2, { write: () => undefined }))
            .compile();
          try {
            assert.throws(() => mod2.get(TrackedSourceGapResume));
            assert.ok(mod2.get(TrackedFrameRecovery) instanceof TrackedFrameRecovery);
          } finally {
            await mod2.close();
          }
        } finally {
          for (const [k, v] of saved.entries()) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        }
      },
    );
  } finally {
    await owned.dispose();
  }
});

async function issueV2PolicyFixture(
  db: DataSource,
  fixture: Awaited<ReturnType<typeof seedTrackedFrameFixture>>,
  wireVersion: '2.0.0' | '2.1.0' = '2.0.0',
) {
  const base = await db.transaction((tx) =>
    readHistoricalIssuedCameraBundleInTransaction(tx, {
      ...fixture.context,
      siteId: fixture.siteId,
      cameraExternalId: fixture.cameraId,
    }),
  );
  if (!base || base.schemaVersion !== '1.0.0') throw new Error('Legacy fixture missing');
  const nextVersion = base.configurationVersion + 1;
  const content: Omit<
    CameraPolicyConfigurationBundle | CameraPolicyConfigurationBundleV21,
    'bundleSha256'
  > = {
    schemaVersion: wireVersion,
    cameraId: fixture.cameraId,
    cameraExternalId: fixture.cameraId,
    configurationVersion: nextVersion,
    viewRevision: base.viewRevision,
    issuedAt: new Date().toISOString(),
    cameraPpePolicy: { mode: 'DISABLED', reason: 'Synthetic Region policy fixture' },
    regions: base.regions.map((region) => ({
      regionId: region.regionId,
      geometryVersion: region.geometryVersion,
      coordinateSpace: region.coordinateSpace,
      polygon: region.polygon,
      zoneId: region.zoneId,
      policyRevision: region.policyRevision,
      ppePolicy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
    })),
  };
  const bundle = {
    ...content,
    bundleSha256: computeCanonicalPayloadHash(content),
  } as CameraPolicyConfigurationBundle | CameraPolicyConfigurationBundleV21;
  await db.transaction(async (tx) => {
    await tx.query('SELECT id FROM camera WHERE id=$1 FOR UPDATE', [fixture.cameraId]);
    await tx.query('UPDATE camera SET configuration_version=$2 WHERE id=$1', [
      fixture.cameraId,
      nextVersion,
    ]);
    await insertCameraPolicyBundle(tx, fixture.siteId, bundle);
  });
  const receiptCommandId = randomUUID();
  await recordCameraConfigurationAcknowledgement(db, fixture.cameraId, fixture.generation.secret, {
    commandId: receiptCommandId,
    workerGenerationId: fixture.generation.workerGenerationId,
    streamSessionId: fixture.generation.streamSessionId,
    configurationVersion: nextVersion,
    bundleSha256: bundle.bundleSha256,
    viewRevision: bundle.viewRevision,
    outcome: 'LOADED',
  });
  Object.assign(fixture.context, {
    configurationVersion: nextVersion,
    bundleSha256: bundle.bundleSha256,
    receiptCommandId,
  });
  return bundle;
}

test('resumeWithAuthority enforces v2 PPE policy eligibility before prepare or renewal while preserving legacy apply and exact retries', async (t) => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  try {
    await owned.initialize();

    function createGuardHarness(
      f: Awaited<ReturnType<typeof seedTrackedFrameFixture>>,
      options: {
        commitStatus?: number;
        authorizedSites?: string[];
        automaticResume?: boolean;
      } = {},
    ) {
      const calls: string[] = [];
      let activeBinding = {
        cameraId: f.cameraId,
        workerGenerationId: f.generation.workerGenerationId,
        streamSessionId: f.generation.streamSessionId,
      };
      let preparedBinding = { ...activeBinding };
      let activeCommand: string | undefined;
      const completed = new Map<string, Record<string, unknown>>();
      const sites = options.authorizedSites ?? [f.siteId];
      const runtimePolicy = options.automaticResume
        ? {
            profile: {
              wireVersion: '1.7.0',
              routeEpoch: '00000000-0000-4000-8000-000000000001',
              profileSha256: 'a'.repeat(64),
              allowedCameraIds: [f.cameraId],
              clockToleranceMs: 5000,
            },
            pending: {
              pendingTtlMs: 30000,
              maxPendingFrames: 8,
              maxPendingParts: 16,
              maxPendingPayloadBytes: 100000,
            },
            heads: {
              firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
              maxCaptureGapMs: 10000,
              maxSourceSequenceGap: '1',
              maxSegmentRows: 32,
            },
            recovery: {
              intervalMs: 50,
              maxFramesPerCamera: 8,
              automaticResume: { hostId: 'edge', minPersistentMs: 2000, maxStarts: 3 },
            },
            maxRecipients: 8,
          }
        : undefined;
      const config = new ConfigService<BackendEnvironment, true>({
        NODE_ENV: 'test',
        SMARTSITE_AI_SERVICE_TOKEN: 'a'.repeat(32),
        SMARTSITE_AI_SOURCE_APPLY_ENABLED: true,
        AI_TRACKED_FRAME_RUNTIME_ENABLED: Boolean(options.automaticResume),
        ...(runtimePolicy ? { AI_TRACKED_FRAME_RUNTIME_POLICY: runtimePolicy } : {}),
        AI_CONFIGURATION_CAMERA_IDS: [f.cameraId],
        SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify([
          {
            id: 'edge',
            label: 'Synthetic host',
            siteIds: sites,
            origin: 'http://127.0.0.1:62035',
          },
        ]),
      });
      const auth = {
        authenticate: async () => ({
          user: {
            mustChangePassword: false,
            roleAssignments: sites.map((siteId) => ({ role: 'SITE_MANAGER', siteId })),
          },
        }),
      } as unknown as AuthService;
      const cameras = {
        get: async (_siteId: string, cameraId: string) => {
          assert.equal(cameraId, f.cameraId);
          return {
            id: f.cameraId,
            siteId: f.siteId,
            externalId: f.cameraId,
            type: 'ZONE',
          };
        },
      } as unknown as CameraConfigurationService;
      const fetcher = (async (url, init) => {
        const path = new URL(String(url)).pathname;
        const suffix = path.split('/').at(-1)!;
        calls.push(suffix);
        if (suffix === 'capabilities') {
          return Response.json({
            schemaVersion: '1.0.0',
            hostId: 'edge',
            label: 'Synthetic host',
            sourceKinds: ['WEBCAM'],
            webcams: [{ id: 'usb0', label: 'USB' }],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            configurationResumeSupported: true,
            sourceRevision: 4,
          });
        }
        const body = JSON.parse(String(init?.body));
        if (suffix === 'resume-status') {
          if (!completed.has(body.commandId)) {
            return Response.json({ code: 'SOURCE_RESUME_NOT_FOUND' }, { status: 404 });
          }
          if (activeCommand !== body.commandId) {
            return Response.json({ code: 'SOURCE_RECONCILIATION_REQUIRED' }, { status: 409 });
          }
          return Response.json(completed.get(body.commandId));
        }
        if (suffix === 'prepare-resume') {
          preparedBinding = { ...activeBinding };
          return Response.json({
            schemaVersion: '1.0.0',
            state: 'PREPARED',
            commandId: body.commandId,
            sourceRevision: 4,
            sourceKind: 'LIVE',
            currentGenerationId: activeBinding.workerGenerationId,
          });
        }
        if (suffix === 'commit-resume') {
          activeBinding = {
            cameraId: f.cameraId,
            workerGenerationId: body.generation.workerGenerationId,
            streamSessionId: body.generation.streamSessionId,
          };
          activeCommand = body.commandId;
          completed.set(body.commandId, {
            schemaVersion: '1.0.0',
            state: 'RUNNING',
            commandId: body.commandId,
            sourceRevision: 4,
            sourceKind: 'LIVE',
            generationBinding: preparedBinding,
            configuration: {
              configurationVersion: f.context.configurationVersion,
              viewRevision: f.context.viewRevision,
              bundleSha256: f.context.bundleSha256,
            },
            newGenerationBinding: activeBinding,
          });
          if (options.commitStatus) {
            return Response.json({ code: 'GATEWAY_TIMEOUT' }, { status: options.commitStatus });
          }
          return Response.json({
            schemaVersion: '1.0.0',
            state: 'RUNNING',
            commandId: body.commandId,
            sourceRevision: 4,
            sourceKind: 'LIVE',
            currentGenerationId: body.generation.workerGenerationId,
          });
        }
        if (suffix === 'prepare') {
          return Response.json({
            schemaVersion: '1.0.0',
            state: 'PREPARED',
            commandId: body.commandId,
            sourceRevision: 4,
            sourceKind: 'LIVE',
            currentGenerationId: activeBinding.workerGenerationId,
          });
        }
        assert.equal(suffix, 'commit');
        return Response.json({
          schemaVersion: '1.0.0',
          state: 'RUNNING',
          commandId: body.commandId,
          sourceRevision: 5,
          sourceKind: 'LIVE',
          currentGenerationId: body.generation.workerGenerationId,
        });
      }) as typeof fetch;

      return {
        calls,
        service: new CameraSourceService(config, auth, cameras, fetcher, db),
        currentGenerations: () =>
          db.query<Array<{ id: string }>>(
            'SELECT id FROM camera_worker_generation WHERE camera_id=$1 AND is_current',
            [f.cameraId],
          ),
      };
    }

    await t.test(
      'pre-v2-migration legacy 1.0.0 bundle denies resume with 409 before prepare/renewal while legacy apply remains allowed',
      async () => {
        const f = await seedTrackedFrameFixture(db, ['HARD_HAT']);
        const h = createGuardHarness(f);
        const cmd = {
          commandId: randomUUID(),
          expectedRevision: 4,
          expectedConfigurationVersion: 1,
        };
        for (let attempt = 0; attempt < 2; attempt++) {
          await assert.rejects(
            h.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', cmd),
            (e) => e instanceof PublicHttpException && e.getStatus() === 409,
          );
        }
        assert.ok(!h.calls.includes('prepare-resume'));
        assert.ok(!h.calls.includes('commit-resume'));
        assert.ok(!h.calls.includes('resume-status'));
        assert.deepEqual(
          (await h.currentGenerations()).map((r) => r.id),
          [f.generation.workerGenerationId],
        );

        const applied = await h.service.apply(
          'synthetic-user-token',
          f.siteId,
          f.cameraId,
          'edge',
          {
            commandId: randomUUID(),
            receiptId: randomUUID(),
            expectedRevision: 4,
          },
        );
        assert.equal(applied.state, 'RUNNING');
        assert.equal(applied.sourceRevision, 5);
        assert.notEqual(applied.currentGenerationId, f.generation.workerGenerationId);
      },
    );

    await db.transaction(async (tx) => {
      for (const migration of [
        new WorkerEventAdmission1795046400002(),
        new TrackedSubjectStorage1795046400003(),
        new TrackedPendingRecoveryIndex1795046400004(),
        new TrackedWireGenerationFence1795046400008(),
        new CameraPpePolicyStorage1795046400010(),
      ]) {
        await migration.up(tx.queryRunner!);
      }
    });

    await t.test(
      'post-migration legacy 1.0.0 bundle denies both resume and resumeAfterSourceGap with 409 before prepare/renewal',
      async () => {
        const f = await seedTrackedFrameFixture(db, ['HARD_HAT']);
        const h = createGuardHarness(f, { automaticResume: true });
        await assert.rejects(
          h.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', {
            commandId: randomUUID(),
            expectedRevision: 4,
            expectedConfigurationVersion: 1,
          }),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!h.calls.includes('prepare-resume'));
        assert.ok(!h.calls.includes('commit-resume'));
        assert.deepEqual(
          (await h.currentGenerations()).map((r) => r.id),
          [f.generation.workerGenerationId],
        );

        await db.query(
          "UPDATE camera_worker_generation SET observation_route_mode='EPISODE_TRACKED',tracking_route_epoch='00000000-0000-4000-8000-000000000001' WHERE id=$1",
          [f.generation.workerGenerationId],
        );
        await assert.rejects(
          h.service.resumeAfterSourceGap(
            {
              cameraId: f.cameraId,
              generationId: f.generation.workerGenerationId,
              streamSessionId: f.generation.streamSessionId,
            },
            async () => true,
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!h.calls.includes('prepare-resume'));
        assert.ok(!h.calls.includes('commit-resume'));
        assert.deepEqual(
          (await h.currentGenerations()).map((r) => r.id),
          [f.generation.workerGenerationId],
        );
      },
    );

    await t.test(
      'stale view, unconfirmed configuration, and inconsistent active region reject before prepare or renewal',
      async () => {
        const staleViewFixture = await seedTrackedFrameFixture(db, ['HARD_HAT']);
        await issueV2PolicyFixture(db, staleViewFixture);
        await db.query(
          'UPDATE camera_view_revision SET is_current=false,retired_at=clock_timestamp() WHERE camera_id=$1 AND is_current=true',
          [staleViewFixture.cameraId],
        );
        await db.query(
          `INSERT INTO camera_view_revision(camera_id,revision,site_id,session_id,source_kind,width,height,view_validity,is_current,created_at)
           VALUES($1,2,$2,$3,'LIVE',120,80,'UNCONFIRMED',true,clock_timestamp())`,
          [
            staleViewFixture.cameraId,
            staleViewFixture.siteId,
            staleViewFixture.generation.streamSessionId,
          ],
        );
        const hView = createGuardHarness(staleViewFixture);
        await assert.rejects(
          hView.service.resume(
            'synthetic-user-token',
            staleViewFixture.siteId,
            staleViewFixture.cameraId,
            'edge',
            {
              commandId: randomUUID(),
              expectedRevision: 4,
              expectedConfigurationVersion: 2,
            },
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!hView.calls.includes('prepare-resume'));
        assert.ok(!hView.calls.includes('commit-resume'));

        const unconfirmedConfigFixture = await seedTrackedFrameFixture(db, ['HARD_HAT']);
        await issueV2PolicyFixture(db, unconfirmedConfigFixture);
        await db.query('UPDATE camera SET configuration_version=3 WHERE id=$1', [
          unconfirmedConfigFixture.cameraId,
        ]);
        const hUnconfirmed = createGuardHarness(unconfirmedConfigFixture);
        await assert.rejects(
          hUnconfirmed.service.resume(
            'synthetic-user-token',
            unconfirmedConfigFixture.siteId,
            unconfirmedConfigFixture.cameraId,
            'edge',
            {
              commandId: randomUUID(),
              expectedRevision: 4,
              expectedConfigurationVersion: 3,
            },
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!hUnconfirmed.calls.includes('prepare-resume'));
        assert.ok(!hUnconfirmed.calls.includes('commit-resume'));

        const tamperedRegionFixture = await seedTrackedFrameFixture(db, ['HARD_HAT']);
        await issueV2PolicyFixture(db, tamperedRegionFixture);
        await db.query('UPDATE camera_observation_region SET is_active=false WHERE id=$1', [
          tamperedRegionFixture.ppeRegionId,
        ]);
        const hRegion = createGuardHarness(tamperedRegionFixture);
        await assert.rejects(
          hRegion.service.resume(
            'synthetic-user-token',
            tamperedRegionFixture.siteId,
            tamperedRegionFixture.cameraId,
            'edge',
            {
              commandId: randomUUID(),
              expectedRevision: 4,
              expectedConfigurationVersion: 2,
            },
          ),
          (e) => e instanceof PublicHttpException && e.getStatus() === 503,
        );
        assert.ok(!hRegion.calls.includes('prepare-resume'));
        assert.ok(!hRegion.calls.includes('commit-resume'));
        assert.deepEqual(
          (await hRegion.currentGenerations()).map((r) => r.id),
          [tamperedRegionFixture.generation.workerGenerationId],
        );
      },
    );

    await t.test(
      'valid v2 policy resumes, replays lost commit idempotently, and preserves cross-scope and stale version 409/404',
      async () => {
        const f = await seedTrackedFrameFixture(db, ['HARD_HAT']);
        const bundle = await issueV2PolicyFixture(db, f);
        const foreignSite = randomUUID();
        const h = createGuardHarness(f, {
          commitStatus: 504,
          authorizedSites: [f.siteId, foreignSite],
        });

        await assert.rejects(
          h.service.resume('synthetic-user-token', foreignSite, f.cameraId, 'edge', {
            commandId: randomUUID(),
            expectedRevision: 4,
            expectedConfigurationVersion: bundle.configurationVersion,
          }),
          (e) => e instanceof PublicHttpException && e.getStatus() === 404,
        );
        await assert.rejects(
          h.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', {
            commandId: randomUUID(),
            expectedRevision: 4,
            expectedConfigurationVersion: bundle.configurationVersion - 1,
          }),
          (e) => e instanceof PublicHttpException && e.getStatus() === 409,
        );
        assert.ok(!h.calls.includes('prepare-resume'));

        const command = {
          commandId: randomUUID(),
          expectedRevision: 4,
          expectedConfigurationVersion: bundle.configurationVersion,
        };
        await assert.rejects(
          h.service.resume('synthetic-user-token', f.siteId, f.cameraId, 'edge', command),
          (e) => e instanceof PublicHttpException && e.getStatus() === 504,
        );
        const replayed = await h.service.resume(
          'synthetic-user-token',
          f.siteId,
          f.cameraId,
          'edge',
          command,
        );
        assert.equal(replayed.state, 'STARTED');
        assert.equal(replayed.configurationVersion, bundle.configurationVersion);
        assert.equal(replayed.viewRevision, bundle.viewRevision);
        assert.equal(replayed.bundleSha256, bundle.bundleSha256);
        assert.equal(h.calls.filter((c) => c === 'prepare-resume').length, 1);
        assert.equal(h.calls.filter((c) => c === 'commit-resume').length, 1);
      },
    );
  } finally {
    await owned.dispose();
  }
});
