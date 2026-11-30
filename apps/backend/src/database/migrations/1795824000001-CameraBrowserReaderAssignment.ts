import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CameraBrowserReaderAssignment1795824000001 implements MigrationInterface {
  name = 'CameraBrowserReaderAssignment1795824000001';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE camera_worker_generation ADD COLUMN browser_reader_sha256 char(64)
        CHECK (browser_reader_sha256 IS NULL OR browser_reader_sha256 ~ '^[a-f0-9]{64}$')
    `);
    await queryRunner.query(`
      CREATE FUNCTION protect_browser_reader_binding() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.browser_reader_sha256 IS DISTINCT FROM OLD.browser_reader_sha256 THEN
          RAISE EXCEPTION 'Browser reader binding is immutable' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER camera_generation_browser_reader_immutable
      BEFORE UPDATE ON camera_worker_generation
      FOR EACH ROW EXECUTE FUNCTION protect_browser_reader_binding()
    `);
    await queryRunner.query(`
      ALTER TABLE camera_browser_uplink_frame
        ADD COLUMN reader_secret_sha256 char(64),
        ADD COLUMN reader_expires_at timestamptz,
        ADD COLUMN reader_after_sequence bigint NOT NULL DEFAULT 0
          CHECK (reader_after_sequence BETWEEN 0 AND sequence),
        ADD CONSTRAINT camera_browser_uplink_reader_assignment_check CHECK (
          (reader_secret_sha256 IS NULL AND reader_expires_at IS NULL AND reader_after_sequence = 0)
          OR (reader_secret_sha256 IS NOT NULL AND reader_secret_sha256 ~ '^[a-f0-9]{64}$'
              AND reader_expires_at IS NOT NULL)
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('LOCK TABLE camera_worker_generation IN ACCESS EXCLUSIVE MODE');
    const [used] = await queryRunner.query(
      'SELECT EXISTS (SELECT 1 FROM camera_worker_generation WHERE browser_reader_sha256 IS NOT NULL) AS used',
    );
    if (used?.used) throw new Error('Browser capture generation history must be preserved');
    await queryRunner.query(`
      ALTER TABLE camera_browser_uplink_frame
        DROP CONSTRAINT camera_browser_uplink_reader_assignment_check,
        DROP COLUMN reader_after_sequence,
        DROP COLUMN reader_expires_at,
        DROP COLUMN reader_secret_sha256
    `);
    await queryRunner.query(
      'DROP TRIGGER camera_generation_browser_reader_immutable ON camera_worker_generation',
    );
    await queryRunner.query('DROP FUNCTION protect_browser_reader_binding()');
    await queryRunner.query(
      'ALTER TABLE camera_worker_generation DROP COLUMN browser_reader_sha256',
    );
  }
}
