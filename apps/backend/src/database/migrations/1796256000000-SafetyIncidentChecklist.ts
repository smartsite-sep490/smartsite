import type { MigrationInterface, QueryRunner } from 'typeorm';
import { ExpandedPpeNotificationKinds1793145600000 } from './1793145600000-ExpandedPpeNotificationKinds.js';

export class SafetyIncidentChecklist1796256000000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    await r.query(`CREATE UNIQUE INDEX uq_safety_evidence_site ON safety_evidence(id,site_id);
      ALTER TABLE incident ADD COLUMN initial_evidence_id uuid,
        ADD CONSTRAINT fk_incident_initial_evidence FOREIGN KEY(initial_evidence_id,site_id)
          REFERENCES safety_evidence(id,site_id) ON DELETE RESTRICT;
      ALTER TABLE safety_checklist_assignment
        ADD COLUMN kind varchar(16) NOT NULL DEFAULT 'CONTRACTOR',
        ALTER COLUMN contractor_id DROP NOT NULL, ALTER COLUMN team_id DROP NOT NULL,
        ADD CONSTRAINT ck_checklist_kind_scope CHECK (
          (kind='CONTRACTOR' AND contractor_id IS NOT NULL AND team_id IS NOT NULL) OR
          (kind='INTERNAL' AND contractor_id IS NULL AND team_id IS NULL));
      CREATE FUNCTION preserve_checklist_kind() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.kind IS DISTINCT FROM OLD.kind THEN
          RAISE EXCEPTION 'Assigned checklist kind is immutable' USING ERRCODE='23514';
        END IF; RETURN NEW; END $$;
      CREATE TRIGGER immutable_checklist_kind BEFORE UPDATE ON safety_checklist_assignment
        FOR EACH ROW EXECUTE FUNCTION preserve_checklist_kind();
      ALTER TABLE user_notification DROP CONSTRAINT chk_notification_checklist_target;
      ALTER TABLE user_notification ADD CONSTRAINT chk_notification_checklist_target CHECK (
        (request_type<>'CHECKLIST' AND event NOT IN ('CHECKLIST_ASSIGNED','CHECKLIST_SUBMITTED','CHECKLIST_RETURNED','CHECKLIST_RECORDED')) OR
        (request_type='CHECKLIST' AND recipient_role IN ('SAFETY_OFFICER','SITE_MANAGER','CONTRACTOR_REPRESENTATIVE')
          AND event IN ('CHECKLIST_ASSIGNED','CHECKLIST_SUBMITTED','CHECKLIST_RETURNED','CHECKLIST_RECORDED')
          AND COALESCE(content->>'checklistId','') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));`);
    // Preserve the full existing PPE constraint while allowing contractor-free internal notifications.
    const [row] = await r.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid='user_notification'::regclass AND conname='chk_notification_ppe_target'`);
    if (!row) throw new Error('PPE notification constraint is required');
    const definition: string = row.definition.replace(
      '(contractor_id IS NOT NULL)',
      "((contractor_id IS NOT NULL) OR (request_type='CHECKLIST' AND recipient_role IN ('SAFETY_OFFICER','SITE_MANAGER')))",
    );
    if (definition === row.definition) throw new Error('Unexpected PPE notification constraint');
    await r.query(`ALTER TABLE user_notification DROP CONSTRAINT chk_notification_ppe_target;
      ALTER TABLE user_notification ADD CONSTRAINT chk_notification_ppe_target ${definition}`);
  }
  async down(r: QueryRunner): Promise<void> {
    const [row] =
      await r.query(`SELECT EXISTS(SELECT 1 FROM safety_checklist_assignment WHERE kind='INTERNAL')
      OR EXISTS(SELECT 1 FROM incident WHERE initial_evidence_id IS NOT NULL)
      OR EXISTS(SELECT 1 FROM user_notification WHERE request_type='CHECKLIST' AND contractor_id IS NULL) AS occupied`);
    if (row.occupied)
      throw new Error('Preserve internal checklists and initial evidence before rollback');
    await r.query(`DROP TRIGGER immutable_checklist_kind ON safety_checklist_assignment;
      DROP FUNCTION preserve_checklist_kind();
      ALTER TABLE safety_checklist_assignment DROP CONSTRAINT ck_checklist_kind_scope,
        ALTER COLUMN contractor_id SET NOT NULL, ALTER COLUMN team_id SET NOT NULL, DROP COLUMN kind;
      ALTER TABLE incident DROP COLUMN initial_evidence_id;
      DROP INDEX IF EXISTS uq_safety_evidence_site;
      ALTER TABLE user_notification DROP CONSTRAINT chk_notification_checklist_target;
      ALTER TABLE user_notification ADD CONSTRAINT chk_notification_checklist_target CHECK (
        (request_type<>'CHECKLIST' AND event NOT IN ('CHECKLIST_ASSIGNED','CHECKLIST_SUBMITTED','CHECKLIST_RETURNED','CHECKLIST_RECORDED')) OR
        (request_type='CHECKLIST' AND recipient_role IN ('SAFETY_OFFICER','CONTRACTOR_REPRESENTATIVE')
          AND event IN ('CHECKLIST_ASSIGNED','CHECKLIST_SUBMITTED','CHECKLIST_RETURNED','CHECKLIST_RECORDED')
          AND COALESCE(content->>'checklistId','') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));`);
    // Reapply the immutable predecessor's exact PPE constraint; no records are rewritten.
    await new ExpandedPpeNotificationKinds1793145600000().up(r);
  }
}
