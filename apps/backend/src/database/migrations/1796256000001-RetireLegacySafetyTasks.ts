import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Retires Manager-to-Safety tasks; shared evidence and immutable audits remain. */
export class RetireLegacySafetyTasks1796256000001 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    // No CASCADE: unexpected dependencies must block retirement rather than lose unrelated data.
    await r.query('DROP TABLE safety_task');
  }

  async down(r: QueryRunner): Promise<void> {
    // Restores the predecessor schema, not deleted task rows. Export legacy data before applying up.
    await r.query(`CREATE TABLE safety_task (
      id uuid PRIMARY KEY, site_id uuid NOT NULL REFERENCES site(id), zone_id uuid REFERENCES zone(id),
      kind varchar(32) NOT NULL CHECK(kind IN ('ZONE_INSPECTION','ALERT_VERIFICATION','SAFETY_FOLLOW_UP','SAFETY_PATROL')),
      source_alert_id uuid REFERENCES safety_alert(id), source_incident_id uuid REFERENCES incident(id),
      assigned_to uuid NOT NULL REFERENCES app_user(id), assigned_by uuid NOT NULL REFERENCES app_user(id),
      description text NOT NULL CHECK(length(trim(description))>0), due_at timestamptz,
      status varchar(16) NOT NULL CHECK(status IN ('ASSIGNED','IN_PROGRESS','COMPLETED','VERIFIED','CANCELLED')),
      result_summary text, result_evidence_id uuid REFERENCES safety_evidence(id), completed_at timestamptz,
      verified_by uuid REFERENCES app_user(id), verified_at timestamptz,
      version integer NOT NULL DEFAULT 1 CHECK(version>=1),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT chk_task_completed CHECK (
        status NOT IN ('COMPLETED','VERIFIED') OR (completed_at IS NOT NULL AND result_summary IS NOT NULL AND length(trim(result_summary))>0)),
      CONSTRAINT chk_task_verification CHECK (
        (status='VERIFIED' AND verified_by IS NOT NULL AND verified_by<>assigned_to AND verified_at IS NOT NULL) OR
        (status<>'VERIFIED' AND verified_by IS NULL AND verified_at IS NULL))
    );
    CREATE INDEX idx_task_site_order ON safety_task(site_id,created_at DESC,id DESC);
    CREATE INDEX idx_task_assignee ON safety_task(site_id,assigned_to,status);`);
  }
}
