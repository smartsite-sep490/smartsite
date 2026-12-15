import { installGateSchemaForHistoricalFixture } from '../support/historical-gate-schema.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { EntityManager } from 'typeorm';
import {
  CameraEntity,
  CameraStatus,
  SiteEntity,
  UserEntity,
} from '../../src/database/entities/index.js';
import { CameraConfigurationReferenceService } from '../../src/modules/cameras/camera-configuration-reference.service.js';
import type { CameraConfigurationImageService } from '../../src/modules/cameras/camera-configuration-image.service.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { CameraViewSourceDimensions1795950000000 } from '../../src/database/migrations/1795950000000-CameraViewSourceDimensions.js';

test('reference issuance retains unconfirmed history and refuses stale context in isolated PostgreSQL', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const migrations = db.options.migrations;
  assert(Array.isArray(migrations));
  const referenceIndex = migrations.findIndex(
    (migration) =>
      typeof migration === 'function' &&
      migration.name === 'CameraConfigurationReferences1793491200000',
  );
  assert(referenceIndex >= 0, 'Named camera reference migration must be registered');
  // TypeORM orders by timestamp, not this array's declaration position.
  db.setOptions({
    migrations: migrations.filter(
      (migration) =>
        typeof migration === 'function' &&
        Number(migration.name.match(/\d{13}$/)?.[0]) <= 1793491200000,
    ),
  });
  try {
    await owned.initialize();
    await t.test(
      'empty retained tables permit Main parent cleanup without relaxing mutation guards',
      async () => {
        await db.query('TRUNCATE auth_session, user_role_assignment, app_user CASCADE');
        await db.query('TRUNCATE camera_view_revision CASCADE');
        await db.query('TRUNCATE camera_configuration_reference');
        await assert.rejects(db.query('DELETE FROM camera_configuration_reference'), /provenance/);
        await assert.rejects(
          db.query('UPDATE camera_configuration_reference SET width=64'),
          /provenance/,
        );
        await assert.rejects(db.query('DELETE FROM camera_view_revision'), /provenance/);
      },
    );
    const [last] = await db.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1');
    assert.equal(last.name, 'CameraConfigurationReferences1793491200000');
    await db.undoLastMigration();
    await installGateSchemaForHistoricalFixture(db); // Empty rollback, then upgrade with existing baseline rows.
    const siteId = randomUUID(),
      cameraId = randomUUID(),
      actorId = randomUUID();
    const externalId = `SYNTH-REFERENCE-${randomUUID()}`;
    await db
      .getRepository(SiteEntity)
      .insert({ id: siteId, code: siteId, name: 'Synthetic reference Site' });
    await db.getRepository(UserEntity).insert({
      id: actorId,
      username: actorId,
      displayName: 'Synthetic reader',
      passwordHash: 'synthetic-unused-hash',
    });
    await db.getRepository(CameraEntity).insert({
      type: 'ZONE' as const,
      gateId: null,
      id: cameraId,
      siteId,
      externalId,
      code: cameraId,
      name: 'Synthetic reference Camera',
    });
    await db.runMigrations();
    assert.equal(
      (await db.getRepository(CameraEntity).findOneByOrFail({ id: cameraId })).configurationVersion,
      1,
    );
    let sessionId = randomUUID(),
      revoked = false,
      imageAgeMs = 0;
    let nativeDimensions = false;
    let beforeReturn: (() => Promise<void>) | undefined;
    const images = {
      async read() {
        const capturedAt = new Date(Date.now() - imageAgeMs);
        const image = {
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          siteId,
          cameraId,
          configurationVersion: 1,
          referenceExpiresAt: new Date(capturedAt.getTime() + 300000).toISOString(),
          frame: {
            cameraExternalId: externalId,
            sessionId,
            sequenceNumber: '1',
            capturedAt: capturedAt.toISOString(),
            width: nativeDimensions ? 1280 : 120,
            height: nativeDimensions ? 720 : 80,
            ...(nativeDimensions ? { sourceWidth: 1920, sourceHeight: 1080 } : {}),
            imageSha256: 'a'.repeat(64),
            imageDataUrl: 'SYNTHETIC_IMAGE_ADAPTER_NO_CAMERA',
          },
        };
        await beforeReturn?.();
        return image;
      },
      async authorize(_token: string, requestedSite: string, manager?: EntityManager) {
        assert.equal(requestedSite, siteId);
        if (manager) assert.equal(manager.queryRunner?.isTransactionActive, true);
        if (revoked) throw new Error('Synthetic account revoked');
        return actorId;
      },
    } as unknown as CameraConfigurationImageService;
    const service = new CameraConfigurationReferenceService(db, images);

    await t.test(
      'concurrent reads share one unconfirmed view and preserve camera/geometry',
      async () => {
        const results = await Promise.all(
          Array.from({ length: 3 }, () => service.read('fixture-token', siteId, cameraId)),
        );
        assert.equal(new Set(results.map((r) => r.reference.referenceId)).size, 3);
        assert.ok(
          results.every((r) => r.viewValidity === 'UNCONFIRMED' && r.reference.viewRevision === 1),
        );
        assert.ok(
          results.every(
            (r) =>
              r.reference.sessionId === sessionId && r.reference.imageSha256 === 'a'.repeat(64),
          ),
        );
        const [counts] = await db.query(
          'SELECT (SELECT count(*)::int FROM camera_view_revision) AS views, (SELECT count(*)::int FROM camera_configuration_reference) AS refs',
        );
        assert.deepEqual(counts, { views: 1, refs: 3 });
        assert.equal(
          (await db.getRepository(CameraEntity).findOneByOrFail({ id: cameraId }))
            .configurationVersion,
          1,
        );
        assert.deepEqual(await db.query('SELECT id FROM camera_observation_region'), []);
      },
    );

    await t.test(
      'new session creates unconfirmed context without moving old references',
      async () => {
        sessionId = randomUUID();
        const result = await service.read('fixture-token', siteId, cameraId);
        assert.equal(result.reference.viewRevision, 2);
        assert.equal(result.viewValidity, 'UNCONFIRMED');
        const history = await db.query(
          'SELECT revision::int, is_current FROM camera_view_revision ORDER BY revision',
        );
        assert.deepEqual(history, [
          { revision: 1, is_current: false },
          { revision: 2, is_current: true },
        ]);
        const old = await db.query(
          'SELECT id FROM camera_configuration_reference WHERE view_revision=1',
        );
        assert.equal(old.length, 3);
      },
    );

    await t.test(
      'late logout, revision change, cancellation and disabled camera leave no new reference',
      async () => {
        revoked = true;
        await assert.rejects(service.read('fixture-token', siteId, cameraId), /revoked/);
        revoked = false;
        beforeReturn = async () => {
          await db.getRepository(CameraEntity).update(cameraId, { configurationVersion: 2 });
        };
        await assert.rejects(service.read('fixture-token', siteId, cameraId));
        beforeReturn = undefined;
        await db.getRepository(CameraEntity).update(cameraId, { configurationVersion: 1 });
        const previousSession = sessionId;
        sessionId = randomUUID();
        imageAgeMs = 3500;
        await assert.rejects(service.read('fixture-token', siteId, cameraId));
        imageAgeMs = 0;
        sessionId = previousSession;
        const [currentView] = await db.query(
          'SELECT revision::int FROM camera_view_revision WHERE is_current',
        );
        assert.equal(currentView.revision, 2, 'stale image must roll back a proposed new view');
        const abort = new AbortController();
        abort.abort();
        await assert.rejects(service.read('fixture-token', siteId, cameraId, abort.signal));
        await db.getRepository(CameraEntity).update(cameraId, { status: CameraStatus.INACTIVE });
        await assert.rejects(service.read('fixture-token', siteId, cameraId));
        const [count] = await db.query(
          'SELECT count(*)::int AS count FROM camera_configuration_reference',
        );
        assert.equal(count.count, 4);
      },
    );

    await t.test('database constraints and populated downgrade preserve provenance', async () => {
      for (const sql of [
        "UPDATE camera_configuration_reference SET image_sha256='" + 'b'.repeat(64) + "'",
        'DELETE FROM camera_configuration_reference',
        'TRUNCATE camera_configuration_reference',
        'UPDATE camera_view_revision SET width=64',
        'DELETE FROM camera_view_revision',
        'TRUNCATE camera_view_revision CASCADE',
        'TRUNCATE app_user CASCADE',
        'TRUNCATE camera CASCADE',
      ])
        await assert.rejects(db.query(sql), /provenance/);
      const insertCopy = `INSERT INTO camera_configuration_reference SELECT $1,camera_id,view_revision,site_id,session_id,source_kind,width,height,image_sha256,configuration_version,captured_at,$2,expires_at,issued_by_user_id FROM camera_configuration_reference LIMIT 1`;
      await assert.rejects(
        db.query(insertCopy, [randomUUID(), new Date(Date.now() + 10000)]),
        /chk_camera_reference_times/,
      );
      await assert.rejects(db.undoLastMigration(), /reference provenance must be retained/);
      const [count] = await db.query(
        'SELECT count(*)::int AS count FROM camera_configuration_reference',
      );
      assert.equal(count.count, 4);
    });
    await t.test(
      'reading an accepted physical handover retains the view and actual frame session',
      async () => {
        await db.transaction(async (manager) => {
          await new CameraViewSourceDimensions1795950000000().up(manager.queryRunner!);
        });
        await db.query(`CREATE TABLE camera_worker_generation (
        id uuid PRIMARY KEY, camera_id uuid, site_id uuid, stream_session_id uuid,
        is_current boolean, issued_at timestamptz, expires_at timestamptz,
        superseded_at timestamptz, revoked_at timestamptz,
        physical_host_id text, physical_source_kind text, physical_source_revision text,
        physical_probe_receipt_id uuid
      )`);
        await db.getRepository(CameraEntity).update(cameraId, { status: CameraStatus.ACTIVE });
        nativeDimensions = true;
        const before = await service.read('fixture-token', siteId, cameraId);
        const previous = sessionId;
        sessionId = randomUUID();
        await db.query(
          `INSERT INTO camera_worker_generation VALUES
        ($1,$2,$3,$4,false,now()-interval '2 minute',now()+interval '1 hour',now()-interval '1 minute',NULL,'fixture-host','LIVE','2',$7),
        ($5,$2,$3,$6,true,now()-interval '1 minute',now()+interval '1 hour',NULL,NULL,'fixture-host','LIVE','2',$7)`,
          [randomUUID(), cameraId, siteId, previous, randomUUID(), sessionId, randomUUID()],
        );
        const after = await service.read('fixture-token', siteId, cameraId);
        assert.equal(after.reference.viewRevision, before.reference.viewRevision);
        assert.equal(after.reference.sessionId, sessionId);
        const [view] = await db.query(
          'SELECT session_id FROM camera_view_revision WHERE camera_id=$1 AND is_current',
          [cameraId],
        );
        assert.equal(view.session_id, previous, 'retained history is immutable');
      },
    );
  } finally {
    await owned.dispose();
  }
});

test('fresh full registered profile has no reference metadata drift', async () => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    const changes = await owned.dataSource.driver.createSchemaBuilder().log();
    assert.deepEqual(
      changes.upQueries.map((query) => query.query),
      [],
    );
  } finally {
    await owned.dispose();
  }
});

test('delayed older source image cannot replace a newer committed current view', async () => {
  const owned = createIsolatedTestDatabase(),
    db = owned.dataSource;
  try {
    await owned.initialize();
    const siteId = randomUUID(),
      cameraId = randomUUID(),
      actorId = randomUUID();
    const older = randomUUID(),
      newer = randomUUID();
    await db
      .getRepository(SiteEntity)
      .insert({ id: siteId, code: siteId, name: 'Synthetic race Site' });
    await db.getRepository(UserEntity).insert({
      id: actorId,
      username: actorId,
      displayName: 'Synthetic issuer',
      passwordHash: 'SYNTHETIC_NOT_USABLE',
    });
    await db.getRepository(CameraEntity).insert({
      type: 'ZONE' as const,
      gateId: null,
      id: cameraId,
      siteId,
      externalId: cameraId,
      code: cameraId,
      name: 'Synthetic race Camera',
    });
    let releaseOld!: () => void, markReady!: () => void;
    const oldWaiting = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    const images = {
      async authorize() {
        return actorId;
      },
      async read(token: string) {
        const capturedAt = new Date();
        if (token === 'older') {
          markReady();
          await release;
        }
        return {
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          siteId,
          cameraId,
          configurationVersion: 1,
          referenceExpiresAt: new Date(capturedAt.getTime() + 300000).toISOString(),
          frame: {
            cameraExternalId: cameraId,
            sessionId: token === 'older' ? older : newer,
            sequenceNumber: '1',
            capturedAt: capturedAt.toISOString(),
            width: 120,
            height: 80,
            imageSha256: 'a'.repeat(64),
            imageDataUrl: 'SYNTHETIC_NO_CAMERA',
          },
        };
      },
    } as unknown as CameraConfigurationImageService;
    const service = new CameraConfigurationReferenceService(db, images);
    const pending = service.read('older', siteId, cameraId);
    const rejected = assert.rejects(
      pending,
      (error: unknown) =>
        typeof (error as { getStatus?: () => number }).getStatus === 'function' &&
        (error as { getStatus(): number }).getStatus() === 409,
    );
    await oldWaiting;
    let current;
    try {
      current = await service.read('newer', siteId, cameraId);
    } finally {
      releaseOld();
    }
    await rejected;
    const [view] = await db.query(
      'SELECT session_id FROM camera_view_revision WHERE camera_id=$1 AND is_current',
      [cameraId],
    );
    assert.equal(view.session_id, newer);
    assert.equal(current.reference.sessionId, newer);
    assert.equal((await db.query('SELECT id FROM camera_configuration_reference')).length, 1);
  } finally {
    await owned.dispose();
  }
});
