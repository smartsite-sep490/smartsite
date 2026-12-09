import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Explicit enrollment purposes only; never infer Safety consent from existing profiles. */
export class SafetyFacePurposeConsent1796774400000 implements MigrationInterface {
  name = 'SafetyFacePurposeConsent1796774400000';

  private async scope(runner: QueryRunner) {
    if (!runner.isTransactionActive) throw new Error('Safety Face upgrade requires a transaction');
    const [row]: { name: string }[] = await runner.query('SELECT current_schema() AS name');
    if (!row?.name || /^(pg_|information_schema$)/i.test(row.name))
      throw new Error('Invalid Safety Face schema');
    return `"${row.name.replaceAll('"', '""')}"`;
  }

  async up(runner: QueryRunner): Promise<void> {
    const target = await this.scope(runner);
    const checks: { name: string }[] = await runner.query(`SELECT c.conname AS name
      FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class r ON r.oid=c.conrelid
      JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND a.attnum=ANY(c.conkey)
      WHERE r.relnamespace=current_schema()::regnamespace AND r.relname='safety_face_consent'
      AND c.contype='c' AND c.conislocal AND cardinality(c.conkey)=1 AND a.attname='purpose'`);
    if (checks.length !== 1)
      throw new Error('Expected one reviewed Safety Face purpose constraint');
    const oldName = `"${checks[0]!.name.replaceAll('"', '""')}"`;
    await runner.query(`ALTER TABLE ${target}.safety_face_consent DROP CONSTRAINT ${oldName};
      ALTER TABLE ${target}.safety_face_consent ADD CONSTRAINT chk_safety_face_consent_purpose
        CHECK (purpose IN ('SAFETY_MF05','SAFETY_MF06'));
      ALTER TABLE ${target}.face_enrollment_session
        ADD COLUMN safety_purposes VARCHAR(32)[] NOT NULL DEFAULT '{}',
        ADD COLUMN safety_consent_version VARCHAR(64),
        ADD CONSTRAINT chk_face_session_safety_purposes CHECK (
          safety_purposes='{}'::varchar(32)[] OR
          safety_purposes=ARRAY['SAFETY_MF05']::varchar(32)[] OR
          safety_purposes=ARRAY['SAFETY_MF06']::varchar(32)[] OR
          safety_purposes=ARRAY['SAFETY_MF05','SAFETY_MF06']::varchar(32)[]),
        ADD CONSTRAINT chk_face_session_safety_version CHECK (
          (cardinality(safety_purposes)=0 AND safety_consent_version IS NULL) OR
          (cardinality(safety_purposes)>0 AND safety_consent_version IS NOT NULL
            AND char_length(btrim(safety_consent_version)) BETWEEN 1 AND 64)),
        ADD CONSTRAINT chk_face_session_safety_confirmation CHECK (
          consented_at IS NOT NULL OR
          (cardinality(safety_purposes)=0 AND safety_consent_version IS NULL));`);
  }

  async down(runner: QueryRunner): Promise<void> {
    const target = await this.scope(runner);
    await runner.query(
      `LOCK TABLE ${target}.safety_face_consent, ${target}.face_enrollment_session IN ACCESS EXCLUSIVE MODE`,
    );
    const [row]: { populated: boolean }[] = await runner.query(`SELECT
      EXISTS(SELECT 1 FROM ${target}.safety_face_consent WHERE purpose='SAFETY_MF05') OR
      EXISTS(SELECT 1 FROM ${target}.face_enrollment_session WHERE cardinality(safety_purposes)>0)
      AS populated`);
    if (row?.populated) throw new Error('Retained Safety Face consent prevents rollback');
    await runner.query(`ALTER TABLE ${target}.face_enrollment_session
      DROP CONSTRAINT chk_face_session_safety_confirmation,
      DROP CONSTRAINT chk_face_session_safety_version,
      DROP CONSTRAINT chk_face_session_safety_purposes,
      DROP COLUMN safety_consent_version, DROP COLUMN safety_purposes;
      ALTER TABLE ${target}.safety_face_consent DROP CONSTRAINT chk_safety_face_consent_purpose;
      ALTER TABLE ${target}.safety_face_consent ADD CONSTRAINT chk_safety_face_consent_purpose
        CHECK (purpose='SAFETY_MF06');`);
  }
}
