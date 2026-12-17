import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

export const SCHEDULED_STATUSES = ['pending', 'applied', 'cancelled', 'failed'] as const;
export type ScheduledStatus = (typeof SCHEDULED_STATUSES)[number];

/** A change to one flag environment that should be applied at `runAt` or soon after. See ADR 0015. */
@Entity('scheduled_changes')
export class ScheduledChange {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'flag_environment_id', type: 'uuid' })
  flagEnvironmentId!: string;

  @Column({ name: 'run_at', type: 'timestamptz' })
  runAt!: Date;

  @Column({ type: 'boolean', nullable: true })
  enabled!: boolean | null;

  @Column({ name: 'rollout_percentage', type: 'integer', nullable: true })
  rolloutPercentage!: number | null;

  @Column({ type: 'text', default: 'pending' })
  status!: ScheduledStatus;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_by_email', type: 'text' })
  createdByEmail!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt!: Date | null;

  @Column({ name: 'failure_reason', type: 'text', nullable: true })
  failureReason!: string | null;
}
