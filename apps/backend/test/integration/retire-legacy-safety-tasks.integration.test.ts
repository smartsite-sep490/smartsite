import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import source from '../support/test-data-source.js';
import { RetireLegacySafetyTasks1796256000001 } from '../../src/database/migrations/1796256000001-RetireLegacySafetyTasks.js';

before(async () => {
  await source.initialize();
});
after(async () => {
  if (source.isInitialized) await source.destroy();
});

test('latest test schema retires the task table while retaining incident/checklist storage', async () => {
  const [row] = await source.query(`SELECT to_regclass('safety_task') AS task,
    to_regclass('incident') AS incident, to_regclass('safety_checklist_assignment') AS checklist,
    to_regclass('safety_evidence') AS evidence, to_regclass('safety_workflow_audit') AS audit`);
  assert.equal(row.task, null);
  for (const key of ['incident', 'checklist', 'evidence', 'audit']) assert.ok(row[key]);
});

test('task retirement removes only legacy tasks, retains shared data, and restores an empty schema on rollback', async () => {
  const runner = source.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  const schema = 'retire_tasks_' + randomUUID().replaceAll('-', '');
  try {
    await runner.query(`CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}"`);
    await runner.query(`CREATE TABLE site(id uuid PRIMARY KEY);
      CREATE TABLE zone(id uuid PRIMARY KEY);
      CREATE TABLE app_user(id uuid PRIMARY KEY);
      CREATE TABLE safety_alert(id uuid PRIMARY KEY);
      CREATE TABLE incident(id uuid PRIMARY KEY);
      CREATE TABLE safety_evidence(id uuid PRIMARY KEY);
      CREATE TABLE safety_checklist_assignment(id uuid PRIMARY KEY);
      CREATE TABLE safety_workflow_audit(id uuid PRIMARY KEY, resource_type text);`);
    const id = randomUUID(),
      manager = randomUUID(),
      safety = randomUUID();
    for (const table of [
      'site',
      'zone',
      'safety_alert',
      'incident',
      'safety_evidence',
      'safety_checklist_assignment',
    ])
      await runner.query(`INSERT INTO ${table}(id) VALUES($1)`, [id]);
    await runner.query('INSERT INTO app_user(id) VALUES($1),($2)', [manager, safety]);
    for (const kind of ['INCIDENT', 'CHECKLIST', 'SAFETY_TASK'])
      await runner.query('INSERT INTO safety_workflow_audit(id,resource_type) VALUES($1,$2)', [
        randomUUID(),
        kind,
      ]);
    const migration = new RetireLegacySafetyTasks1796256000001();
    await migration.down(runner);
    await runner.query(
      `INSERT INTO safety_task(id,site_id,zone_id,kind,source_alert_id,source_incident_id,
      assigned_to,assigned_by,description,status,result_evidence_id)
      VALUES($1,$1,$1,'ZONE_INSPECTION',$1,$1,$2,$3,'Synthetic legacy task','ASSIGNED',$1)`,
      [id, safety, manager],
    );
    await migration.up(runner);
    const [removed] = await runner.query("SELECT to_regclass('safety_task') AS task");
    assert.equal(removed.task, null);
    for (const table of [
      'site',
      'zone',
      'safety_alert',
      'incident',
      'safety_evidence',
      'safety_checklist_assignment',
    ])
      assert.deepEqual(await runner.query(`SELECT id FROM ${table}`), [{ id }]);
    const audit = await runner.query(
      'SELECT resource_type FROM safety_workflow_audit ORDER BY resource_type',
    );
    assert.deepEqual(
      audit,
      ['CHECKLIST', 'INCIDENT', 'SAFETY_TASK'].map((resource_type) => ({ resource_type })),
    );
    await migration.down(runner);
    assert.deepEqual(await runner.query('SELECT count(*)::int AS count FROM safety_task'), [
      { count: 0 },
    ]);
    const indexes = await runner.query(
      "SELECT indexname FROM pg_indexes WHERE schemaname=$1 AND tablename='safety_task'",
      [schema],
    );
    assert.ok(indexes.some((row: { indexname: string }) => row.indexname === 'idx_task_assignee'));
    assert.ok(
      indexes.some((row: { indexname: string }) => row.indexname === 'idx_task_site_order'),
    );
    await migration.up(runner);
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
  }
});
