import type { DataSource } from 'typeorm';

/** Projection columns for current ORM readers in an explicitly historical profile.
 * These suites test older upgrades with retained evidence and stop before GateRegistry.
 * Account email columns likewise let current account readers run without installing
 * unrelated outbox workflows or changing the historical migration boundary.
 * Complete Gate/email constraints are exercised on the clean current schema.
 */
export async function installGateSchemaForHistoricalFixture(source: DataSource) {
  await source.transaction(async (manager) => {
    await manager.query(
      'ALTER TABLE app_user ADD COLUMN IF NOT EXISTS email varchar(254), ADD COLUMN IF NOT EXISTS email_verified_at timestamptz',
    );
    const [row] = await manager.query("SELECT to_regclass('gate') AS name");
    if (row.name) return;
    await manager.query(
      'ALTER TABLE camera ADD COLUMN type varchar(4) NOT NULL, ADD COLUMN gate_id uuid',
    );
    await manager.query('ALTER TABLE camera_observation_region ADD COLUMN site_id uuid NOT NULL');
  });
}

/** Remove fixture-only account columns before applying the actual email migration. */
export async function removeAccountEmailProjectionForHistoricalFixture(source: DataSource) {
  await source.query('ALTER TABLE app_user DROP COLUMN email_verified_at, DROP COLUMN email');
}

/**
 * Opt-in, empty ownership projections for pre-worker camera configuration suites.
 * Those suites deliberately retain their historical migration boundary. No worker
 * assignments or browser captures existed in that profile. Current readers still
 * execute real SQL; production missing-table failures remain fail-closed. These
 * views are not a substitute for the current-schema assignment integration tests.
 */
export async function installEmptyCameraOwnershipForHistoricalFixture(source: DataSource) {
  await source.transaction(async (manager) => {
    await manager.query(`CREATE VIEW camera_worker_generation AS
      SELECT NULL::uuid AS id, NULL::uuid AS camera_id, NULL::uuid AS site_id,
        NULL::uuid AS stream_session_id, NULL::boolean AS is_current,
        NULL::timestamptz AS revoked_at, NULL::timestamptz AS superseded_at,
        NULL::timestamptz AS issued_at, NULL::timestamptz AS expires_at
      WHERE false`);
    await manager.query(`CREATE VIEW camera_browser_uplink_frame AS
      SELECT NULL::uuid AS camera_id, NULL::uuid AS site_id, NULL::uuid AS lease_id,
        NULL::uuid AS owner_auth_session_id, NULL::uuid AS owner_user_id,
        NULL::text AS state, NULL::text AS reader_secret_sha256,
        NULL::timestamptz AS lease_expires_at, NULL::timestamptz AS reader_expires_at
      WHERE false`);
  });
}
