import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import source from '../support/test-data-source.js';
import { ChecklistInspectionTiming1795900000000 } from '../../src/database/migrations/1795900000000-ChecklistInspectionTiming.js';

test('checklist timing migration preserves legacy windows without inventing deadlines and refuses lossy rollback', async () => {
  await source.initialize();
  const runner = source.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  const schema = `checklist_timing_${randomUUID().replaceAll('-', '')}`;
  try {
    await runner.query(`CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}";
      CREATE TABLE safety_checklist_assignment(id integer PRIMARY KEY,site_id uuid,team_id uuid,
        starts_at timestamptz NOT NULL,ends_at timestamptz NOT NULL,
        CONSTRAINT ck_checklist_interval CHECK(ends_at>starts_at));
      INSERT INTO safety_checklist_assignment(id,starts_at,ends_at) VALUES(1,'2026-11-28T18:00:00Z','2026-11-28T20:00:00Z');`);
    const migration = new ChecklistInspectionTiming1795900000000();
    await migration.up(runner);
    const [legacy] = await runner.query(
      'SELECT inspection_date::text,report_due_at,starts_at FROM safety_checklist_assignment WHERE id=1',
    );
    assert.equal(legacy.inspection_date, '2026-11-29');
    assert.equal(legacy.report_due_at, null);
    assert.equal(legacy.starts_at.toISOString(), '2026-11-28T18:00:00.000Z');
    await runner.query(
      "INSERT INTO safety_checklist_assignment(id,inspection_date,report_due_at) VALUES(2,'2026-11-29','2026-11-29T10:00:00Z')",
    );
    await assert.rejects(migration.down(runner), /rollback requires preserving/);
    await runner.query('SAVEPOINT invalid_window');
    await assert.rejects(
      runner.query(
        "INSERT INTO safety_checklist_assignment(id,inspection_date,starts_at) VALUES(3,'2026-11-29','2026-11-29T01:00:00Z')",
      ),
      /ck_checklist_interval/,
    );
    await runner.query('ROLLBACK TO SAVEPOINT invalid_window');
    await runner.query('DELETE FROM safety_checklist_assignment WHERE id=2');
    await runner.query(
      "UPDATE safety_checklist_assignment SET timezone='UTC',inspection_date='2026-11-28'",
    );
    await assert.rejects(migration.down(runner), /rollback requires preserving/);
    await runner.query(
      "UPDATE safety_checklist_assignment SET timezone='Asia/Ho_Chi_Minh',inspection_date='2026-11-29'",
    );
    await migration.down(runner);
    await migration.up(runner);
    const [row] = await runner.query(
      'SELECT count(*)::int AS count FROM safety_checklist_assignment',
    );
    assert.equal(row.count, 1);
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
    await source.destroy();
  }
});
