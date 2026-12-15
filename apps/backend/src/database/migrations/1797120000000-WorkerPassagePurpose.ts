import type { MigrationInterface, QueryRunner } from 'typeorm';
export class WorkerPassagePurpose1797120000000 implements MigrationInterface {
  name = 'WorkerPassagePurpose1797120000000';
  async up(q: QueryRunner): Promise<void> {
    // Preserve existing attendance interpretation; never infer purpose from historical notes.
    await q.query(`ALTER TABLE access_attempt ADD COLUMN passage_purpose varchar(8) NOT NULL DEFAULT 'WORK',
      ADD CONSTRAINT ck_attempt_purpose CHECK (passage_purpose IN ('WORK','OTHER'))`);
    await q.query(`ALTER TABLE gate_event ADD COLUMN passage_purpose varchar(8) NOT NULL DEFAULT 'WORK',
      ADD COLUMN entry_event_id uuid,
      ADD CONSTRAINT fk_gate_event_entry FOREIGN KEY(entry_event_id) REFERENCES gate_event(id) ON DELETE RESTRICT,
      ADD CONSTRAINT ck_gate_event_purpose CHECK (passage_purpose IN ('WORK','OTHER') AND (passage_purpose <> 'OTHER' OR worker_id IS NOT NULL)),
      ADD CONSTRAINT ck_gate_event_entry CHECK (entry_event_id IS NULL OR (direction='OUT' AND passage_purpose='OTHER' AND entry_event_id<>id))`);
    await q.query('CREATE UNIQUE INDEX uq_gate_event_entry ON gate_event(entry_event_id)');
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DO $$ BEGIN IF EXISTS(SELECT 1 FROM gate_event WHERE passage_purpose='OTHER') THEN
      RAISE EXCEPTION 'Non-work passage history must be preserved'; END IF; END $$`);
    await q.query('DROP INDEX uq_gate_event_entry');
    await q.query(`ALTER TABLE gate_event DROP CONSTRAINT fk_gate_event_entry, DROP CONSTRAINT ck_gate_event_entry,
      DROP CONSTRAINT ck_gate_event_purpose, DROP COLUMN entry_event_id, DROP COLUMN passage_purpose`);
    await q.query(
      'ALTER TABLE access_attempt DROP CONSTRAINT ck_attempt_purpose, DROP COLUMN passage_purpose',
    );
  }
}
