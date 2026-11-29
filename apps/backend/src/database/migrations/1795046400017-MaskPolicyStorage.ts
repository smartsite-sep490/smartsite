import { createHash } from 'node:crypto';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const wireV17 = "'1.7.0'::text]";
const wireV18 = "'1.7.0'::text, '1.8.0'::text]";
const policyV20 = "((schema_version)::text = '2.0.0'::text)";
const policyV21 = "((schema_version)::text = ANY (ARRAY['2.0.0'::text, '2.1.0'::text]))";

const checks = [
  {
    table: 'ai_observation_event',
    name: 'chk_ai_event_tracking_fields',
    previousSha: '6f578c9510650ce74e507049f73fca5631d56d1821df7de612eb1f217b8b6fac',
    before: wireV17,
    after: wireV18,
  },
  {
    table: 'camera_worker_generation',
    name: 'chk_generation_tracked_wire_version',
    previousSha: '132aec098458b30551465815ae6b20ff866e7ca9f0a56d7b02a6f21ff8168549',
    before: wireV17,
    after: wireV18,
  },
  {
    table: 'camera_configuration_bundle',
    name: 'chk_camera_bundle_schema_version',
    previousSha: '1d27b3606d36f59751328eb4533292f4da23ec026dd3e111c5ee75a351feb2bc',
    restoreSql: "CHECK (schema_version IN ('1.0.0','2.0.0'))",
    // PostgreSQL deparses an expanded varchar array as per-element text casts.
    before: "((ARRAY['1.0.0'::character varying, '2.0.0'::character varying])::text[])",
    after:
      "(ARRAY[('1.0.0'::character varying)::text, ('2.0.0'::character varying)::text, ('2.1.0'::character varying)::text])",
  },
  {
    table: 'camera_configuration_bundle',
    name: 'chk_camera_bundle_ppe_mode',
    previousSha: 'ad2e0866da46c958b5f0fb3af0027644c8c8058f08352a2a378935f2cb033ebf',
    before: policyV20,
    after: policyV21,
  },
  {
    table: 'camera_configuration_bundle',
    name: 'chk_camera_bundle_command_context',
    previousSha: 'bf2d619071652b7ae10f66d9412a1f6f8f6cc425827042042b5b6e64c4dd36a9',
    before: policyV20,
    after: policyV21,
  },
] as const;

async function migrate(runner: QueryRunner, forward: boolean): Promise<void> {
  if (!runner.isTransactionActive) throw new Error('Mask storage migration requires a transaction');
  const [{ schema }] = await runner.query('SELECT current_schema() AS schema');
  if (
    typeof schema !== 'string' ||
    !/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
    /^(pg_|information_schema$)/.test(schema) ||
    runner.connection.driver.schema !== schema
  )
    throw new Error('Mask storage requires the selected schema');

  const raw = `"${schema}".ai_observation_event`;
  const generation = `"${schema}".camera_worker_generation`;
  const bundle = `"${schema}".camera_configuration_bundle`;
  await runner.query("SET LOCAL lock_timeout='3s'");
  await runner.query("SET LOCAL statement_timeout='15s'");
  await runner.query(`LOCK TABLE ${raw},${generation},${bundle} IN ACCESS EXCLUSIVE MODE`);

  if (!forward) {
    const [{ retained }] = await runner.query(`SELECT
      EXISTS(SELECT 1 FROM ${raw} WHERE raw_payload->>'schemaVersion'='1.8.0') OR
      EXISTS(SELECT 1 FROM ${generation} WHERE tracked_wire_version='1.8.0') OR
      EXISTS(SELECT 1 FROM ${bundle} WHERE schema_version='2.1.0') AS retained`);
    if (retained) throw new Error('Mask history must be retained before rollback');
  }

  for (const check of checks) {
    const table = `"${schema}".${check.table}`;
    const [row] = await runner.query(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2 AND contype='c' AND convalidated",
      [table, check.name],
    );
    const definition: unknown = row?.definition;
    if (typeof definition !== 'string') throw new Error('Mask storage constraint is missing');
    const predecessor = forward ? definition : definition.replace(check.after, check.before);
    if (createHash('sha256').update(predecessor).digest('hex') !== check.previousSha)
      throw new Error('Mask storage constraint source pin changed');
    const next = forward
      ? predecessor.replace(check.before, check.after)
      : 'restoreSql' in check
        ? check.restoreSql
        : predecessor;
    if (next === definition) throw new Error('Mask storage constraint could not be updated');
    await runner.query(
      `ALTER TABLE ${table} DROP CONSTRAINT ${check.name}, ADD CONSTRAINT ${check.name} ${next}`,
    );
  }
  await runner.query(
    forward
      ? `ALTER TABLE ${raw} ADD CONSTRAINT chk_v18_requires_tracked_route
         CHECK (raw_payload->>'schemaVersion' IS DISTINCT FROM '1.8.0' OR tracking_scope_sha256 IS NOT NULL)`
      : `ALTER TABLE ${raw} DROP CONSTRAINT chk_v18_requires_tracked_route`,
  );
}

/** Unregistered storage rehearsal. Validating these checks does not enable Mask ingestion. */
export class MaskPolicyStorage1795046400017 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await migrate(runner, true);
  }

  async down(runner: QueryRunner): Promise<void> {
    await migrate(runner, false);
  }
}
