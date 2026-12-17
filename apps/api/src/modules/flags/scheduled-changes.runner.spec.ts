import { afterEach, beforeEach, vi } from 'vitest';
import type { EnvironmentVariables } from '../../infrastructure/config/env.validation.js';
import { ScheduledChangesRunner } from './scheduled-changes.runner.js';
import type { ScheduledChangesService } from './scheduled-changes.service.js';

const env = { SCHEDULER_INTERVAL_SECONDS: 15 } as EnvironmentVariables;

function setup(runDue: () => Promise<number>) {
  const service = { runDue: vi.fn(runDue) } as unknown as ScheduledChangesService;
  return { service, runner: new ScheduledChangesRunner(service, env) };
}

describe('ScheduledChangesRunner', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('looks for due changes every interval, and stops when the module is destroyed', async () => {
    const { service, runner } = setup(async () => 0);
    runner.onModuleInit();

    await vi.advanceTimersByTimeAsync(14_999);
    expect(service.runDue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(service.runDue).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(service.runDue).toHaveBeenCalledTimes(2);

    runner.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.runDue).toHaveBeenCalledTimes(2);
  });

  it('does not start a pass while the previous one is still running', async () => {
    let finish: () => void = () => undefined;
    let calls = 0;
    const { service, runner } = setup(() =>
      calls++ === 0
        ? new Promise<number>((resolve) => (finish = () => resolve(0)))
        : Promise.resolve(0),
    );

    const first = runner.tick();
    await runner.tick();
    expect(service.runDue).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await runner.tick();
    expect(service.runDue).toHaveBeenCalledTimes(2);
  });

  it('survives a failing pass and runs the next one', async () => {
    const calls = [new Error('database down'), 0];
    const { service, runner } = setup(async () => {
      const next = calls.shift();
      if (next instanceof Error) throw next;
      return 0;
    });

    await expect(runner.tick()).resolves.toBeUndefined();
    await runner.tick();
    expect(service.runDue).toHaveBeenCalledTimes(2);
  });
});
