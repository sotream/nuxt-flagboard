import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EnvironmentVariables } from '../../infrastructure/config/env.validation.js';
import { ScheduledChangesService } from './scheduled-changes.service.js';

/**
 * Looks for due scheduled changes on a timer inside the API (a single instance, ADR 0011). The durable part is the
 * table: if the process is down at the due time, the change runs on the first tick after it starts again.
 */
@Injectable()
export class ScheduledChangesRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ScheduledChangesRunner.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly changes: ScheduledChangesService,
    private readonly env: EnvironmentVariables,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), this.env.SCHEDULER_INTERVAL_SECONDS * 1000);
    this.timer.unref(); // never keeps the process alive on its own
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** One pass. A pass that is still running makes the next tick a no-op instead of overlapping with it. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const handled = await this.changes.runDue();
      if (handled > 0) this.logger.log(`Handled ${handled} scheduled changes`);
    } catch (error) {
      this.logger.error(`Scheduler pass failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.running = false;
    }
  }
}
