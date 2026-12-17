import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuditAction } from '../audit/audit.types.js';
import type { CreateScheduledChangeDto } from './dto/create-scheduled-change.dto.js';
import { FlagEnvironment } from './entities/flag-environment.entity.js';
import { Flag } from './entities/flag.entity.js';
import { ScheduledChange } from './entities/scheduled-change.entity.js';
import { Environment } from '../projects/entities/environment.entity.js';
import { FlagChangeBus } from './flag-change.bus.js';
import { FlagEnvironmentsService } from './flag-environments.service.js';
import type { Target } from './flag-environments.service.js';
import { decide, MAX_PENDING_PER_ENVIRONMENT, runAtProblem } from './scheduled-change.rules.js';

/** The actor on audit rows written by the scheduler. Fixed, so it is easy to filter and cannot be a real user. */
export const SYSTEM_ACTOR = {
  id: '00000000-0000-0000-0000-000000000000',
  email: 'scheduler@system',
};

const BATCH_SIZE = 50;
const RECENT_FINISHED = 10;

export interface ScheduledChangeView {
  id: string;
  runAt: Date;
  enabled: boolean | null;
  rolloutPercentage: number | null;
  status: ScheduledChange['status'];
  createdByEmail: string;
  createdAt: Date;
  finishedAt: Date | null;
  failureReason: string | null;
}

const toView = (row: ScheduledChange): ScheduledChangeView => ({
  id: row.id,
  runAt: row.runAt,
  enabled: row.enabled,
  rolloutPercentage: row.rolloutPercentage,
  status: row.status,
  createdByEmail: row.createdByEmail,
  createdAt: row.createdAt,
  finishedAt: row.finishedAt,
  failureReason: row.failureReason,
});

/** What the schedule asks for, as it appears in audit rows. */
const requested = (row: ScheduledChange): object => ({
  scheduledChangeId: row.id,
  runAt: row.runAt,
  ...(row.enabled !== null && { enabled: row.enabled }),
  ...(row.rolloutPercentage !== null && { rolloutPercentage: row.rolloutPercentage }),
});

@Injectable()
export class ScheduledChangesService {
  private readonly logger = new Logger(ScheduledChangesService.name);

  constructor(
    @InjectRepository(ScheduledChange) private readonly changes: Repository<ScheduledChange>,
    private readonly environments: FlagEnvironmentsService,
    private readonly audit: AuditService,
    private readonly bus: FlagChangeBus,
    private readonly dataSource: DataSource,
  ) {}

  async create(
    projectKey: string,
    flagKey: string,
    environmentKey: string,
    dto: CreateScheduledChangeDto,
    actor: AuthenticatedUser,
  ): Promise<ScheduledChangeView> {
    if (dto.enabled === undefined && dto.rolloutPercentage === undefined) {
      throw new BadRequestException('Set enabled, rolloutPercentage or both');
    }
    const runAt = new Date(dto.runAt);
    const problem = runAtProblem(runAt, new Date());
    if (problem) {
      throw new BadRequestException(problem);
    }
    const target = await this.environments.findTarget(projectKey, flagKey, environmentKey);
    const saved = await this.dataSource.transaction(async (manager) => {
      const pending = await manager.count(ScheduledChange, {
        where: { flagEnvironmentId: target.state.id, status: 'pending' },
      });
      // ponytail: count then insert can overshoot by a request or two under a race; the cap is a guard, not a quota.
      if (pending >= MAX_PENDING_PER_ENVIRONMENT) {
        throw new ConflictException(
          `At most ${MAX_PENDING_PER_ENVIRONMENT} changes can wait for one environment; cancel one first`,
        );
      }
      const row = await manager.save(ScheduledChange, {
        flagEnvironmentId: target.state.id,
        runAt,
        enabled: dto.enabled ?? null,
        rolloutPercentage: dto.rolloutPercentage ?? null,
        createdBy: actor.id,
        createdByEmail: actor.email,
      });
      await this.record(manager, target, actor, 'flag.change.scheduled', { after: requested(row) });
      return row;
    });
    this.publish(target);
    return toView(saved);
  }

  /** All pending changes, soonest first, then the most recent finished ones. */
  async list(
    projectKey: string,
    flagKey: string,
    environmentKey: string,
  ): Promise<ScheduledChangeView[]> {
    const target = await this.environments.findTarget(projectKey, flagKey, environmentKey, true);
    const where = { flagEnvironmentId: target.state.id };
    const pending = await this.changes.find({
      where: { ...where, status: 'pending' },
      order: { runAt: 'ASC' },
    });
    const finished = await this.changes
      .createQueryBuilder('change')
      .where('change.flag_environment_id = :id AND change.status <> :pending', {
        id: target.state.id,
        pending: 'pending',
      })
      .orderBy('change.created_at', 'DESC')
      .take(RECENT_FINISHED)
      .getMany();
    return [...pending, ...finished].map(toView);
  }

  async cancel(
    projectKey: string,
    flagKey: string,
    environmentKey: string,
    id: string,
    actor: AuthenticatedUser,
  ): Promise<void> {
    const target = await this.environments.findTarget(projectKey, flagKey, environmentKey, true);
    await this.dataSource.transaction(async (manager) => {
      const updated = await manager
        .createQueryBuilder()
        .update(ScheduledChange)
        .set({ status: 'cancelled', finishedAt: () => 'now()' })
        .where('id = :id AND flag_environment_id = :state AND status = :pending', {
          id,
          state: target.state.id,
          pending: 'pending',
        })
        .returning('*')
        .execute();
      const [raw] = updated.raw as { id: string }[];
      if (!raw) {
        const exists = await manager.exists(ScheduledChange, {
          where: { id, flagEnvironmentId: target.state.id },
        });
        throw exists
          ? new ConflictException('This change already ran or was cancelled')
          : new NotFoundException('Scheduled change not found');
      }
      const row = await manager.findOneByOrFail(ScheduledChange, { id });
      await this.record(manager, target, actor, 'flag.change.cancelled', {
        before: requested(row),
      });
    });
    this.publish(target);
  }

  /** Runs every change that is due. Returns how many were handled (applied, failed or found to be a no-op). */
  async runDue(): Promise<number> {
    let handled = 0;
    for (;;) {
      const batch = await this.runBatch();
      handled += batch.handled;
      if (batch.size < BATCH_SIZE || batch.handled === 0) return handled;
    }
  }

  private async runBatch(): Promise<{ size: number; handled: number }> {
    // `now()` is the database's clock: one clock for every instance, and not the Node process's.
    const due = await this.changes
      .createQueryBuilder('change')
      .select('change.id')
      .where("change.status = 'pending' AND change.run_at <= now()")
      .orderBy('change.run_at', 'ASC')
      .take(BATCH_SIZE)
      .getMany();
    let handled = 0;
    for (const { id } of due) {
      if (await this.tryRunOne(id)) handled++;
    }
    return { size: due.length, handled };
  }

  private async tryRunOne(id: string): Promise<boolean> {
    try {
      return await this.runOne(id);
    } catch (error) {
      this.logger.error(
        `Scheduled change ${id} failed to run: ${error instanceof Error ? error.message : error}`,
      );
      return false;
    }
  }

  /** One change in its own transaction, so one bad row never holds up or rolls back another. */
  private async runOne(id: string): Promise<boolean> {
    const published = await this.dataSource.transaction(async (manager) => {
      const row = await manager
        .createQueryBuilder(ScheduledChange, 'change')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .where("change.id = :id AND change.status = 'pending' AND change.run_at <= now()", { id })
        .getOne();
      if (!row) return null; // another instance has it, or it was cancelled a moment ago
      return this.runLocked(manager, row);
    });
    if (published === null) return false;
    if (published) this.bus.publish(published);
    return true;
  }

  private async runLocked(
    manager: EntityManager,
    row: ScheduledChange,
  ): Promise<Parameters<FlagChangeBus['publish']>[0] | undefined> {
    // Locked, so a person editing the same environment waits for this commit and then gets the usual 409.
    const state = await manager.findOneOrFail(FlagEnvironment, {
      where: { id: row.flagEnvironmentId },
      lock: { mode: 'pessimistic_write' },
    });
    const flag = await manager.findOneByOrFail(Flag, { id: state.flagId });
    state.environment = await manager.findOneByOrFail(Environment, { id: state.environmentId });
    const target: Target = { projectId: flag.projectId, flag, state };
    const outcome = decide(state, flag, row);

    if (outcome.kind === 'fail') {
      await this.finish(manager, row, 'failed', outcome.reason);
      await this.record(manager, target, SYSTEM_ACTOR, 'flag.change.failed', {
        after: { scheduledChangeId: row.id, reason: outcome.reason },
      });
      return undefined;
    }
    if (outcome.kind === 'nothing-to-change') {
      await this.finish(manager, row, 'applied', null);
      return undefined;
    }
    const revision = await this.environments.writeChange(
      manager,
      target,
      state.revision,
      outcome.change,
      'flag.environment.updated',
      SYSTEM_ACTOR,
      { scheduledChangeId: row.id, scheduledBy: row.createdByEmail },
    );
    if (revision === undefined) {
      throw new Error('revision changed while the row was locked'); // cannot happen; the row lock rules it out
    }
    await this.finish(manager, row, 'applied', null);
    return {
      projectId: flag.projectId,
      flagKey: flag.key,
      environmentKey: state.environment.key,
      revision,
    };
  }

  private finish(
    manager: EntityManager,
    row: ScheduledChange,
    status: 'applied' | 'failed',
    reason: string | null,
  ): Promise<unknown> {
    return manager
      .createQueryBuilder()
      .update(ScheduledChange)
      .set({ status, failureReason: reason, finishedAt: () => 'now()' })
      .where('id = :id', { id: row.id })
      .execute();
  }

  private record(
    manager: EntityManager,
    target: Target,
    actor: { id: string; email: string },
    action: AuditAction,
    change: { before?: object; after?: object },
  ): Promise<void> {
    return this.audit.record(manager, {
      projectId: target.projectId,
      actor,
      action,
      flagKey: target.flag.key,
      environmentKey: target.state.environment.key,
      ...change,
    });
  }

  /** No revision: the state did not change, only what is planned for it, so clients re-read the schedule. */
  private publish(target: Target): void {
    this.bus.publish({
      projectId: target.projectId,
      flagKey: target.flag.key,
      environmentKey: target.state.environment.key,
    });
  }
}
