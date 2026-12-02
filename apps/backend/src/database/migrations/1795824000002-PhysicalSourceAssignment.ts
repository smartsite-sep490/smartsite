import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PhysicalSourceAssignment1795824000002 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Physical assignment requires a transaction');
    await runner.query("SET LOCAL lock_timeout='5s'");
    await runner.query(`ALTER TABLE camera_worker_generation
      ADD COLUMN physical_host_id varchar(128),
      ADD COLUMN physical_source_kind varchar(8),
      ADD COLUMN physical_source_revision bigint,
      ADD COLUMN physical_probe_receipt_id uuid,
      ADD COLUMN physical_activation_command_id uuid,
      ADD CONSTRAINT chk_generation_physical_assignment CHECK (
        num_nonnulls(physical_host_id,physical_source_kind,physical_source_revision,
          physical_probe_receipt_id,physical_activation_command_id)=0 OR (
        num_nonnulls(physical_host_id,physical_source_kind,physical_source_revision,
          physical_probe_receipt_id,physical_activation_command_id)=5
        AND physical_host_id ~ '^[a-zA-Z0-9_-]{1,128}$'
        AND physical_source_kind='LIVE'
        AND physical_source_revision BETWEEN 1 AND 9007199254740991))`);
    await runner.query(`CREATE FUNCTION protect_physical_source_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF ROW(NEW.physical_host_id,NEW.physical_source_kind,NEW.physical_source_revision,
            NEW.physical_probe_receipt_id,NEW.physical_activation_command_id)
          IS DISTINCT FROM ROW(OLD.physical_host_id,OLD.physical_source_kind,OLD.physical_source_revision,
            OLD.physical_probe_receipt_id,OLD.physical_activation_command_id)
        THEN RAISE EXCEPTION 'Physical assignment is immutable' USING ERRCODE='23514'; END IF;
        RETURN NEW;
      END $$`);
    await runner.query(`CREATE TRIGGER generation_physical_assignment_immutable BEFORE UPDATE ON camera_worker_generation
      FOR EACH ROW EXECUTE FUNCTION protect_physical_source_assignment()`);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Physical assignment requires a transaction');
    await runner.query("SET LOCAL lock_timeout='5s'");
    await runner.query('LOCK TABLE camera_worker_generation IN ACCESS EXCLUSIVE MODE');
    const [row] = await runner.query(
      'SELECT EXISTS(SELECT 1 FROM camera_worker_generation WHERE physical_host_id IS NOT NULL) AS used',
    );
    if (row?.used) throw new Error('Physical assignment history must be preserved');
    await runner.query(
      'DROP TRIGGER generation_physical_assignment_immutable ON camera_worker_generation',
    );
    await runner.query('DROP FUNCTION protect_physical_source_assignment()');
    await runner.query(`ALTER TABLE camera_worker_generation DROP CONSTRAINT chk_generation_physical_assignment,
      DROP COLUMN physical_host_id,DROP COLUMN physical_source_kind,DROP COLUMN physical_source_revision,
      DROP COLUMN physical_probe_receipt_id,DROP COLUMN physical_activation_command_id`);
  }
}
