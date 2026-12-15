import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AutomaticSafetyFaceJobs1796774400001 implements MigrationInterface {
  name = 'AutomaticSafetyFaceJobs1796774400001';
  private async scope(runner: QueryRunner) {
    if (!runner.isTransactionActive)
      throw new Error('Automatic Face migration requires a transaction');
    const [row]: { name: string }[] = await runner.query('SELECT current_schema() AS name');
    if (!row?.name || /^(pg_|information_schema$)/i.test(row.name))
      throw new Error('Invalid Safety schema');
    return `"${row.name.replaceAll('"', '""')}"`;
  }
  async up(runner: QueryRunner): Promise<void> {
    const schema = await this.scope(runner);
    await runner.query(`CREATE TABLE ${schema}.safety_episode_face_job(
      episode_id UUID NOT NULL, site_id UUID NOT NULL,
      purpose VARCHAR(32) NOT NULL CHECK(purpose IN ('SAFETY_MF05','SAFETY_MF06')),
      status VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSING','SUGGESTED','UNAVAILABLE','HUMAN_REVIEWED')),
      attempts SMALLINT NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
      available_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      lease_id UUID, lease_expires_at TIMESTAMPTZ,
      source_event_id UUID, person_observation_index SMALLINT CHECK(person_observation_index BETWEEN 0 AND 255),
      frame_sha256 CHAR(64) CHECK(frame_sha256 ~ '^[0-9a-f]{64}$'),
      crop_sha256 CHAR(64) CHECK(crop_sha256 ~ '^[0-9a-f]{64}$'),
      worker_id UUID, profile_id UUID, profile_revision UUID, consent_id UUID,
      model_version VARCHAR(128), score_band VARCHAR(8) CHECK(score_band IN ('LOW','MEDIUM','HIGH')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(episode_id,purpose),
      FOREIGN KEY(episode_id,site_id) REFERENCES ${schema}.safety_episode(id,site_id) ON DELETE CASCADE,
      CHECK((status='PROCESSING' AND lease_id IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (status<>'PROCESSING' AND lease_id IS NULL AND lease_expires_at IS NULL)),
      CHECK((status='SUGGESTED' AND worker_id IS NOT NULL AND profile_id IS NOT NULL
        AND profile_revision IS NOT NULL AND consent_id IS NOT NULL AND model_version IS NOT NULL
        AND score_band IS NOT NULL AND source_event_id IS NOT NULL AND person_observation_index IS NOT NULL
        AND frame_sha256 IS NOT NULL AND crop_sha256 IS NOT NULL)
        OR (status<>'SUGGESTED' AND worker_id IS NULL AND profile_id IS NULL AND profile_revision IS NULL
        AND consent_id IS NULL AND model_version IS NULL AND score_band IS NULL))
    );
    CREATE INDEX idx_safety_face_job_pending ON ${schema}.safety_episode_face_job(site_id,status,available_at,created_at)
      WHERE status IN ('PENDING','PROCESSING');`);
  }
  async down(runner: QueryRunner): Promise<void> {
    const schema = await this.scope(runner);
    await runner.query(`LOCK TABLE ${schema}.safety_episode_face_job IN ACCESS EXCLUSIVE MODE`);
    const [row]: { populated: boolean }[] = await runner.query(
      `SELECT EXISTS(SELECT 1 FROM ${schema}.safety_episode_face_job) AS populated`,
    );
    if (row?.populated) throw new Error('Retained automatic Face jobs prevent rollback');
    await runner.query(`DROP TABLE ${schema}.safety_episode_face_job`);
  }
}
