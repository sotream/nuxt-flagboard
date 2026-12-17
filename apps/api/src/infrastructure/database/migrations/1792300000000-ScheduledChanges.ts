import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Changes a person asked to apply later. The row is the single source of truth (a restart loses nothing). It ends
 * in a status instead of being deleted, so the application role gets no DELETE or TRUNCATE on it. `created_by` has
 * no foreign key, like `audit_events.actor_id`: removing a user must not touch what they scheduled.
 */
export class ScheduledChanges1792300000000 implements MigrationInterface {
  name = 'ScheduledChanges1792300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE scheduled_changes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        flag_environment_id uuid NOT NULL REFERENCES flag_environments (id) ON DELETE CASCADE,
        run_at timestamptz NOT NULL,
        enabled boolean,
        rollout_percentage integer CHECK (rollout_percentage BETWEEN 0 AND 100),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'cancelled', 'failed')),
        created_by uuid NOT NULL,
        created_by_email text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz,
        failure_reason text,
        CONSTRAINT ck_scheduled_changes_sets_something
          CHECK (enabled IS NOT NULL OR rollout_percentage IS NOT NULL)
      )`);
    await queryRunner.query(
      "CREATE INDEX ix_scheduled_changes_due ON scheduled_changes (run_at) WHERE status = 'pending'",
    );
    await queryRunner.query(
      'CREATE INDEX ix_scheduled_changes_environment ON scheduled_changes (flag_environment_id, created_at DESC)',
    );
    await queryRunner.query('REVOKE DELETE, TRUNCATE ON scheduled_changes FROM flagboard_app');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE scheduled_changes');
  }
}
