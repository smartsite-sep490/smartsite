import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CameraViewSourceDimensions1795950000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Camera view source dimensions migration requires a transaction');
    await runner.query("SET LOCAL lock_timeout='5s'");
    await runner.query(`ALTER TABLE camera_view_revision
      ADD COLUMN source_width integer,
      ADD COLUMN source_height integer,
      ADD CONSTRAINT chk_camera_view_source_dimensions CHECK (
        num_nonnulls(source_width,source_height)=0 OR (
          num_nonnulls(source_width,source_height)=2
          AND source_width BETWEEN 64 AND 8192
          AND source_height BETWEEN 64 AND 8192
          AND source_width::bigint * source_height::bigint <= 16777216
          AND source_width >= width
          AND source_height >= height
        )
      )`);
    await runner.query(`ALTER TABLE camera_configuration_reference
      ADD COLUMN source_width integer,
      ADD COLUMN source_height integer,
      ADD CONSTRAINT chk_camera_reference_source_dimensions CHECK (
        num_nonnulls(source_width,source_height)=0 OR (
          num_nonnulls(source_width,source_height)=2
          AND source_width BETWEEN 64 AND 8192
          AND source_height BETWEEN 64 AND 8192
          AND source_width::bigint * source_height::bigint <= 16777216
          AND source_width >= width
          AND source_height >= height
        )
      )`);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Camera view source dimensions migration requires a transaction');
    await runner.query("SET LOCAL lock_timeout='5s'");
    await runner.query(
      'LOCK TABLE camera_view_revision, camera_configuration_reference IN ACCESS EXCLUSIVE MODE',
    );
    const [used] = await runner.query(
      `SELECT EXISTS(SELECT 1 FROM camera_view_revision WHERE source_width IS NOT NULL)
        OR EXISTS(SELECT 1 FROM camera_configuration_reference WHERE source_width IS NOT NULL) AS present`,
    );
    if (used?.present) throw new Error('Camera view source dimension provenance must be retained');
    await runner.query(`ALTER TABLE camera_configuration_reference
      DROP CONSTRAINT chk_camera_reference_source_dimensions,
      DROP COLUMN source_width,
      DROP COLUMN source_height`);
    await runner.query(`ALTER TABLE camera_view_revision
      DROP CONSTRAINT chk_camera_view_source_dimensions,
      DROP COLUMN source_width,
      DROP COLUMN source_height`);
  }
}
