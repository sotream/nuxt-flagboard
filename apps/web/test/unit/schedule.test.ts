import { describe, expect, it } from 'vitest';
import {
  changeBody,
  describeChange,
  formatUtc,
  minLocalValue,
  statusWord,
  toRunAt,
  zoneLabel,
} from '../../app/utils/schedule';

describe('describeChange', () => {
  it.each([
    [{ enabled: true, rolloutPercentage: null }, 'Turn on'],
    [{ enabled: false, rolloutPercentage: null }, 'Turn off'],
    [{ enabled: null, rolloutPercentage: 25 }, 'Set rollout to 25%'],
    [{ enabled: true, rolloutPercentage: 100 }, 'Turn on and set rollout to 100%'],
    [{ enabled: null, rolloutPercentage: null }, 'No change'],
  ])('puts %o into words', (change, words) => {
    expect(describeChange(change)).toBe(words);
  });
});

describe('changeBody', () => {
  it('sends only what the chosen action sets', () => {
    expect(changeBody('on', 50)).toEqual({ enabled: true });
    expect(changeBody('off', 50)).toEqual({ enabled: false });
    expect(changeBody('rollout', 30)).toEqual({ rolloutPercentage: 30 });
  });
});

describe('toRunAt', () => {
  // A wall-clock time without an offset is read in the viewer's zone, so the expected instant is built the same way.
  const now = new Date(2026, 11, 20, 9, 0, 0);

  it('stores the instant as UTC with an explicit Z', () => {
    const result = toRunAt('2026-12-24T09:00', now);
    expect(result).toEqual({ runAt: new Date(2026, 11, 24, 9, 0, 0).toISOString() });
    expect('runAt' in result && result.runAt.endsWith('Z')).toBe(true);
  });

  it.each([
    ['nothing', ''],
    ['text', 'tomorrow'],
  ])('asks for a date when given %s', (_label, value) => {
    expect(toRunAt(value, now)).toEqual({ problem: 'Pick a date and time.' });
  });

  it('refuses a time less than a minute ahead, and accepts exactly a minute', () => {
    expect(toRunAt('2026-12-20T09:00', now)).toHaveProperty('problem');
    expect(toRunAt('2026-12-20T09:00:30', now)).toHaveProperty('problem');
    expect(toRunAt('2026-12-20T09:01', now)).toHaveProperty('runAt');
  });
});

describe('minLocalValue', () => {
  it('is the soonest allowed time in the format of the input', () => {
    expect(minLocalValue(new Date(2026, 11, 20, 9, 0, 0))).toBe('2026-12-20T09:01');
    expect(minLocalValue(new Date(2026, 11, 31, 23, 59, 30))).toBe('2027-01-01T00:00');
  });
});

describe('zoneLabel', () => {
  it('names the zone and its offset from UTC', () => {
    expect(zoneLabel(new Date(2026, 11, 20))).toMatch(/^.+, UTC[+-]\d{2}:\d{2}$/);
  });
});

describe('formatUtc', () => {
  it('is the same for everyone and says UTC', () => {
    expect(formatUtc('2026-12-24T09:05:00.000Z')).toBe('24 Dec 2026 09:05 UTC');
  });

  it('is empty for a value that is not a date', () => {
    expect(formatUtc('nonsense')).toBe('');
  });
});

describe('statusWord', () => {
  it('uses plain words', () => {
    expect(statusWord('pending')).toBe('Waiting');
    expect(statusWord('failed')).toBe('Did not run');
  });
});
