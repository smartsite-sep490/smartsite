import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ChecklistInspectionTiming1795900000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE safety_checklist_assignment
      ADD COLUMN inspection_date date,
      ADD COLUMN timezone varchar(64) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
      ADD COLUMN report_due_at timestamptz;
      UPDATE safety_checklist_assignment SET inspection_date=(starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
      ALTER TABLE safety_checklist_assignment
        ALTER COLUMN inspection_date SET NOT NULL,
        ALTER COLUMN starts_at DROP NOT NULL,
        ALTER COLUMN ends_at DROP NOT NULL,
        DROP CONSTRAINT ck_checklist_interval,
        ADD CONSTRAINT ck_checklist_interval CHECK (
          (starts_at IS NULL AND ends_at IS NULL) OR
          (starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at>starts_at));
      CREATE INDEX idx_checklist_site_inspection ON safety_checklist_assignment(site_id,inspection_date,team_id);`);
  }

  async down(runner: QueryRunner): Promise<void> {
    // Refuse to invent work windows or discard reporting deadlines during rollback.
    const [row] = await runner.query(`SELECT EXISTS(SELECT 1 FROM safety_checklist_assignment
      WHERE starts_at IS NULL OR ends_at IS NULL OR report_due_at IS NOT NULL
        OR timezone<>'Asia/Ho_Chi_Minh'
        OR inspection_date<>(starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS incompatible`);
    if (row.incompatible)
      throw new Error('Checklist timing rollback requires preserving new inspection records first');
    await runner.query(`DROP INDEX idx_checklist_site_inspection;
      ALTER TABLE safety_checklist_assignment
        DROP CONSTRAINT ck_checklist_interval,
        ALTER COLUMN starts_at SET NOT NULL,
        ALTER COLUMN ends_at SET NOT NULL,
        ADD CONSTRAINT ck_checklist_interval CHECK(ends_at>starts_at),
        DROP COLUMN inspection_date, DROP COLUMN timezone, DROP COLUMN report_due_at;`);
  }
}
