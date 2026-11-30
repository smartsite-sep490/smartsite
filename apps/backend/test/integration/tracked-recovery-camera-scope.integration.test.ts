import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { WorkerEventAdmission1795046400002 } from '../../src/database/migrations/1795046400002-WorkerEventAdmission.js';
import { TrackedSubjectStorage1795046400003 } from '../../src/database/migrations/1795046400003-TrackedSubjectStorage.js';
import { PhysicalSourceAssignment1795824000002 } from '../../src/database/migrations/1795824000002-PhysicalSourceAssignment.js';
import { readRecoveryCameraIds } from '../../src/integrations/ai/tracked-recovery-camera-scope.js';

test('recovery enumerates only current physical assignments in configured host/Site scope', async () => {
  const owned = createIsolatedTestDatabase();
  try {
    await owned.initialize();
    const db = owned.dataSource;
    await db.transaction(async (manager) => {
      await new WorkerEventAdmission1795046400002().up(manager.queryRunner!);
      await new TrackedSubjectStorage1795046400003().up(manager.queryRunner!);
      await new PhysicalSourceAssignment1795824000002().up(manager.queryRunner!);
    });
    const legacy = randomUUID(),
      site = randomUUID(),
      otherSite = randomUUID();
    for (const id of [site, otherSite])
      await db.query(
        "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Recovery fixture')",
        [id],
      );
    async function seed(
      kind:
        | 'eligible'
        | 'other-site'
        | 'revoked'
        | 'superseded'
        | 'expired'
        | 'inactive'
        | 'legacy-route'
        | 'unassigned'
        | 'browser'
        | 'gate'
        | 'future',
    ) {
      const camera = randomUUID(),
        generation = randomUUID();
      const gateId = kind === 'gate' ? randomUUID() : null;
      if (gateId)
        await db.query(
          "INSERT INTO gate(id,site_id,code,name) VALUES($1,$2,$1::uuid::text,'Recovery gate')",
          [gateId, site],
        );
      await db.query(
        "INSERT INTO camera(id,site_id,type,status,external_id,code,name,gate_id) VALUES($1,$2,$4,$3,$1::uuid::text,$1::uuid::text,'Recovery fixture',$5)",
        [
          camera,
          kind === 'other-site' ? otherSite : site,
          kind === 'inactive' ? 'INACTIVE' : 'ACTIVE',
          kind === 'gate' ? 'GATE' : 'ZONE',
          gateId,
        ],
      );
      await db.query(
        `INSERT INTO camera_worker_generation(
        id,camera_id,site_id,stream_session_id,credential_sha256,is_current,issued_at,expires_at,superseded_at,revoked_at,
        physical_host_id,physical_source_kind,physical_source_revision,physical_probe_receipt_id,physical_activation_command_id,
        observation_route_mode,tracking_route_epoch,browser_reader_sha256)
        VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+CASE WHEN $18 THEN interval '10 seconds' ELSE interval '-2 seconds' END,
          clock_timestamp()+ CASE WHEN $7 THEN interval '-1 second' ELSE interval '1 minute' END,
          CASE WHEN $8 THEN clock_timestamp() ELSE NULL END, CASE WHEN $9 THEN clock_timestamp() ELSE NULL END,
          $10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          generation,
          camera,
          kind === 'other-site' ? otherSite : site,
          randomUUID(),
          'a'.repeat(64),
          !['revoked', 'superseded'].includes(kind),
          kind === 'expired',
          kind === 'superseded',
          kind === 'revoked',
          kind === 'unassigned' ? null : 'edge-a',
          kind === 'unassigned' ? null : 'LIVE',
          kind === 'unassigned' ? null : 1,
          kind === 'unassigned' ? null : randomUUID(),
          kind === 'unassigned' ? null : randomUUID(),
          kind === 'legacy-route' ? 'LEGACY' : 'EPISODE_TRACKED',
          kind === 'legacy-route' ? null : randomUUID(),
          kind === 'browser' ? 'b'.repeat(64) : null,
          kind === 'future',
        ],
      );
      return camera;
    }
    const expected = await seed('eligible');
    for (const kind of [
      'other-site',
      'revoked',
      'superseded',
      'expired',
      'inactive',
      'legacy-route',
      'unassigned',
      'browser',
      'gate',
      'future',
    ] as const)
      await seed(kind);
    const host = {
      id: 'edge-a',
      label: 'Local test',
      origin: 'http://127.0.0.1:8000',
      siteIds: [site],
    };
    assert.deepEqual(
      new Set(await readRecoveryCameraIds(db, [legacy], JSON.stringify([host]))),
      new Set([legacy, expected]),
    );
    assert.deepEqual(
      await readRecoveryCameraIds(db, [legacy], JSON.stringify([{ ...host, id: 'removed' }])),
      [legacy],
    );
    assert.deepEqual(
      await readRecoveryCameraIds(
        db,
        [legacy],
        JSON.stringify([{ ...host, siteIds: [randomUUID()] }]),
      ),
      [legacy],
    );
    assert.deepEqual(await readRecoveryCameraIds(db, [legacy], undefined), [legacy]);
    await assert.rejects(readRecoveryCameraIds(db, [legacy], JSON.stringify([host, host])));
    await assert.rejects(readRecoveryCameraIds(db, [legacy], '{invalid'));
    await assert.rejects(
      readRecoveryCameraIds(db, [legacy], JSON.stringify([{ ...host, siteIds: [site, site] }])),
    );
    await db.query(
      'UPDATE camera_worker_generation SET is_current=false,revoked_at=clock_timestamp() WHERE camera_id=$1',
      [expected],
    );
    assert.deepEqual(await readRecoveryCameraIds(db, [legacy], JSON.stringify([host])), [legacy]);
  } finally {
    await owned.dispose();
  }
});
