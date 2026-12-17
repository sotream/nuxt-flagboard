import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Audit events that belong to no project (user management) get `project_id` NULL, the "global" scope. The foreign
 * key to projects stays, so a project with history still cannot be deleted. Grants are untouched: the application
 * role keeps INSERT and SELECT only.
 */
export class AuditGlobalScope1792127000000 implements MigrationInterface {
  name = 'AuditGlobalScope1792127000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE audit_events ALTER COLUMN project_id DROP NOT NULL');
    await queryRunner.query(
      'CREATE INDEX ix_audit_events_global_created ON audit_events (created_at DESC, id DESC) WHERE project_id IS NULL',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // A rollback is an operator action run as the migrator. Global rows cannot exist under the old schema, so they
    // are removed first; take a copy of the table before rolling back if they matter.
    await queryRunner.query('DROP INDEX ix_audit_events_global_created');
    await queryRunner.query('DELETE FROM audit_events WHERE project_id IS NULL');
    await queryRunner.query('ALTER TABLE audit_events ALTER COLUMN project_id SET NOT NULL');
  }
}
