import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { WorkerEventDeliveryContext } from '@smartsite/contracts';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { PhysicalSourceAssignment1795824000002 } from '../../src/database/migrations/1795824000002-PhysicalSourceAssignment.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import {
  renewCameraWorkerGeneration,
  revokeCameraWorkerGeneration,
} from '../../src/modules/cameras/camera-worker-generations.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';

test('assigned physical ACK and LIVE admission need active immutable ownership and configured Site host', async (t) => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    const db = owned.dataSource;
    await db.transaction((tx) => new PhysicalSourceAssignment1795824000002().up(tx.queryRunner!));
    const assignment = {
      hostId: 'edge',
      sourceKind: 'LIVE' as const,
      sourceRevision: 1,
      probeReceiptId: randomUUID(),
      activationCommandId: randomUUID(),
    };
    const seed = () => seedTrackedFrameFixture(db, [], assignment);
    const f = await seed();
    const hosts = [
      { id: 'edge', label: 'Test edge', origin: 'http://127.0.0.1:62035', siteIds: [f.siteId] },
    ];
    const serviceFor = (entries = hosts) =>
      new CameraEventAdmissionService(
        new ConfigService<BackendEnvironment, true>({
          SMARTSITE_AI_SOURCE_HOSTS: JSON.stringify(entries),
        }),
      );
    const credential = {
      cameraId: f.cameraId,
      siteId: f.siteId,
      generationId: f.generation.workerGenerationId,
      streamSessionId: f.generation.streamSessionId,
      secret: f.generation.secret,
    };
    const ack = {
      commandId: randomUUID(),
      workerGenerationId: f.generation.workerGenerationId,
      streamSessionId: f.generation.streamSessionId,
      configurationVersion: 1,
      bundleSha256: f.context.bundleSha256,
      viewRevision: 1,
      outcome: 'LOADED',
    };
    await t.test(
      'ACK checks assigned scope in the same receipt transaction and retries idempotently',
      async () => {
        const first = await recordCameraConfigurationAcknowledgement(
          db,
          f.cameraId,
          f.generation.secret,
          ack,
          { credential, hosts },
        );
        assert.equal(first.replayed, false);
        assert.equal(
          (
            await recordCameraConfigurationAcknowledgement(
              db,
              f.cameraId,
              f.generation.secret,
              ack,
              { credential, hosts },
            )
          ).replayed,
          true,
        );
        for (const patch of [
          { siteId: randomUUID() },
          { generationId: randomUUID() },
          { streamSessionId: randomUUID() },
          { secret: 'x'.repeat(43) },
        ])
          await assert.rejects(
            recordCameraConfigurationAcknowledgement(
              db,
              f.cameraId,
              f.generation.secret,
              { ...ack, commandId: randomUUID() },
              { credential: { ...credential, ...patch }, hosts },
            ),
          );
        await assert.rejects(
          recordCameraConfigurationAcknowledgement(
            db,
            f.cameraId,
            f.generation.secret,
            { ...ack, commandId: randomUUID() },
            { credential, hosts: [] },
          ),
        );
      },
    );
    const admit = (service = serviceFor(), context = f.context, secret = f.generation.secret) =>
      db.transaction((tx) =>
        service.admit(
          tx,
          context as WorkerEventDeliveryContext,
          secret,
          f.cameraId,
          [],
          new Date(),
          1000,
        ),
      );
    await t.test('non-static camera with valid assigned secret yields LIVE', async () =>
      assert.equal((await admit()).classification, 'LIVE'),
    );
    await t.test('wrong secret, session, camera and configured Site fail closed', async () => {
      await assert.rejects(admit(serviceFor(), f.context, 'x'.repeat(43)));
      await assert.rejects(admit(serviceFor(), { ...f.context, streamSessionId: randomUUID() }));
      await assert.rejects(admit(serviceFor(), { ...f.context, cameraId: randomUUID() }));
      await assert.rejects(admit(serviceFor([{ ...hosts[0]!, siteIds: [randomUUID()] }])));
      await assert.rejects(admit(serviceFor([])));
      await assert.rejects(admit(new CameraEventAdmissionService()));
    });
    await t.test('legacy generation alone never authorizes a new non-static camera', async () => {
      const old = await seedTrackedFrameFixture(db);
      await assert.rejects(
        db.transaction((tx) =>
          serviceFor([{ ...hosts[0]!, siteIds: [old.siteId] }]).admit(
            tx,
            old.context as WorkerEventDeliveryContext,
            old.generation.secret,
            old.cameraId,
            [],
            new Date(),
            1000,
          ),
        ),
      );
    });
    for (const state of ['revoked', 'superseded', 'expired'] as const)
      await t.test(state + ' assigned generation cannot ACK or gain LIVE', async () => {
        const v = await seed();
        const boundHosts = [{ ...hosts[0]!, siteIds: [v.siteId] }];
        const vservice = serviceFor(boundHosts);
        if (state === 'revoked')
          await revokeCameraWorkerGeneration(
            db,
            v.cameraId,
            [v.cameraId],
            v.generation.workerGenerationId,
          );
        if (state === 'superseded') {
          const command = randomUUID();
          await renewCameraWorkerGeneration(
            db,
            v.cameraId,
            [v.cameraId],
            60000,
            undefined,
            v.generation.workerGenerationId,
            command,
            undefined,
            { ...assignment, activationCommandId: command },
          );
        }
        if (state === 'expired') {
          // A separately issued short lease gives a real elapsed expiry without editing immutable history.
          const command = randomUUID();
          const short = await renewCameraWorkerGeneration(
            db,
            v.cameraId,
            [v.cameraId],
            1000,
            undefined,
            v.generation.workerGenerationId,
            command,
            undefined,
            { ...assignment, activationCommandId: command },
          );
          v.generation = short;
          v.context = {
            ...v.context,
            workerGenerationId: short.workerGenerationId,
            streamSessionId: short.streamSessionId,
          };
          await new Promise((resolve) => setTimeout(resolve, 1100));
        }
        const vcredential = {
          siteId: v.siteId,
          cameraId: v.cameraId,
          generationId: v.generation.workerGenerationId,
          streamSessionId: v.generation.streamSessionId,
          secret: v.generation.secret,
        };
        await assert.rejects(
          recordCameraConfigurationAcknowledgement(
            db,
            v.cameraId,
            v.generation.secret,
            {
              ...ack,
              commandId: randomUUID(),
              workerGenerationId: v.generation.workerGenerationId,
              streamSessionId: v.generation.streamSessionId,
            },
            { credential: vcredential, hosts: boundHosts },
          ),
        );
        await assert.rejects(
          db.transaction((tx) =>
            vservice.admit(
              tx,
              v.context as WorkerEventDeliveryContext,
              v.generation.secret,
              v.cameraId,
              [],
              new Date(),
              1000,
            ),
          ),
        );
      });
  } finally {
    await owned.dispose();
  }
});
