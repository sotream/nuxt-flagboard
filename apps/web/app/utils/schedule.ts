import type { ScheduledChangeView } from './api-types';

export type ScheduleAction = 'on' | 'off' | 'rollout';

/** The part of a scheduled change that says what it does, in words. Ids never appear. */
export function describeChange(change: {
  enabled: boolean | null;
  rolloutPercentage: number | null;
}): string {
  const parts: string[] = [];
  if (change.enabled !== null) parts.push(change.enabled ? 'Turn on' : 'Turn off');
  if (change.rolloutPercentage !== null) {
    parts.push(`${parts.length > 0 ? 'set' : 'Set'} rollout to ${change.rolloutPercentage}%`);
  }
  return parts.join(' and ') || 'No change';
}

/** What the form sends for the chosen action; undefined fields are left out of the request. */
export function changeBody(
  action: ScheduleAction,
  rollout: number,
): { enabled?: boolean; rolloutPercentage?: number } {
  if (action === 'rollout') return { rolloutPercentage: rollout };
  return { enabled: action === 'on' };
}

const MINUTE_MS = 60 * 1000;
/** Mirrors the API: a change must be at least this far ahead. */
export const MIN_LEAD_MINUTES = 1;

/**
 * Turns the value of a `datetime-local` input (wall-clock time in the viewer's zone, no offset) into the UTC instant
 * the API stores, or says why it cannot. The clock is a parameter so tests do not wait.
 */
export function toRunAt(
  local: string,
  now: Date = new Date(),
): { runAt: string } | { problem: string } {
  const parsed = new Date(local);
  if (local === '' || Number.isNaN(parsed.getTime())) {
    return { problem: 'Pick a date and time.' };
  }
  if (parsed.getTime() - now.getTime() < MIN_LEAD_MINUTES * MINUTE_MS) {
    return { problem: 'Pick a time at least a minute from now.' };
  }
  return { runAt: parsed.toISOString() };
}

/** The value for the input's `min` attribute: now plus the lead time, in the same local format as the input. */
export function minLocalValue(now: Date = new Date()): string {
  const soonest = new Date(now.getTime() + MIN_LEAD_MINUTES * MINUTE_MS);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${soonest.getFullYear()}-${pad(soonest.getMonth() + 1)}-${pad(soonest.getDate())}T${pad(soonest.getHours())}:${pad(soonest.getMinutes())}`;
}

/** "Europe/Kyiv, UTC+02:00": the zone the input is read in, spelled out so nobody has to guess. */
export function zoneLabel(now: Date = new Date()): string {
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = -now.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${name}, UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const local = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});
const utc = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** A scheduled time in the viewer's zone, with the zone named. Empty for a value that is not a date. */
export function formatScheduled(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : local.format(date);
}

/** The same instant in UTC, the same for every viewer: used in the audit log, which many people read. */
export function formatUtc(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : `${utc.format(date).replace(',', '')} UTC`;
}

const STATUS_WORDS: Record<ScheduledChangeView['status'], string> = {
  pending: 'Waiting',
  applied: 'Done',
  cancelled: 'Cancelled',
  failed: 'Did not run',
};

export const statusWord = (status: ScheduledChangeView['status']): string => STATUS_WORDS[status];
