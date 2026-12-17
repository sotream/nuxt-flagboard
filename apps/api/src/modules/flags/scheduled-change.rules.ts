import type { ScheduledChange } from './entities/scheduled-change.entity.js';

export const MIN_LEAD_MS = 60 * 1000;
export const MAX_LEAD_MS = 365 * 24 * 60 * 60 * 1000;
export const MAX_PENDING_PER_ENVIRONMENT = 20;

/** Why `runAt` is not acceptable, or undefined. The clock is a parameter so tests do not wait. */
export function runAtProblem(runAt: Date, now: Date): string | undefined {
  if (Number.isNaN(runAt.getTime())) {
    return 'runAt is not a valid date';
  }
  const lead = runAt.getTime() - now.getTime();
  if (lead < MIN_LEAD_MS) {
    return 'runAt must be at least one minute from now';
  }
  if (lead > MAX_LEAD_MS) {
    return 'runAt must be within one year from now';
  }
  return undefined;
}

interface StateFacts {
  enabled: boolean;
  rolloutPercentage: number;
  killSwitch: boolean;
}

export type Outcome =
  | { kind: 'apply'; change: { enabled?: boolean; rolloutPercentage?: number } }
  | { kind: 'nothing-to-change' }
  | { kind: 'fail'; reason: string };

/**
 * What a due change should do now. A timer never overrides the kill switch, and an archived flag is left alone:
 * both end the change as failed, with the reason, instead of retrying forever.
 */
export function decide(
  state: StateFacts,
  flag: { archivedAt: Date | null },
  scheduled: Pick<ScheduledChange, 'enabled' | 'rolloutPercentage'>,
): Outcome {
  if (flag.archivedAt) {
    return { kind: 'fail', reason: 'The flag was archived before the change was due' };
  }
  if (state.killSwitch) {
    return { kind: 'fail', reason: 'The kill switch is on; a schedule never overrides it' };
  }
  const change: { enabled?: boolean; rolloutPercentage?: number } = {};
  if (scheduled.enabled !== null && scheduled.enabled !== state.enabled) {
    change.enabled = scheduled.enabled;
  }
  if (
    scheduled.rolloutPercentage !== null &&
    scheduled.rolloutPercentage !== state.rolloutPercentage
  ) {
    change.rolloutPercentage = scheduled.rolloutPercentage;
  }
  return Object.keys(change).length === 0
    ? { kind: 'nothing-to-change' }
    : { kind: 'apply', change };
}
