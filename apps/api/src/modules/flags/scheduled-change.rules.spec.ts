import { decide, MAX_LEAD_MS, MIN_LEAD_MS, runAtProblem } from './scheduled-change.rules.js';

const NOW = new Date('2026-12-20T09:00:00.000Z');
const after = (ms: number) => new Date(NOW.getTime() + ms);

describe('runAtProblem', () => {
  it('accepts a time between one minute and one year ahead, edges included', () => {
    expect(runAtProblem(after(MIN_LEAD_MS), NOW)).toBeUndefined();
    expect(runAtProblem(after(MAX_LEAD_MS), NOW)).toBeUndefined();
  });

  it.each([
    ['the past', -1000],
    ['now', 0],
    ['59 seconds ahead', MIN_LEAD_MS - 1000],
    ['more than a year ahead', MAX_LEAD_MS + 1000],
  ])('rejects %s', (_label, offset) => {
    expect(runAtProblem(after(offset), NOW)).toEqual(expect.any(String));
  });

  it('rejects a date that is not a date', () => {
    expect(runAtProblem(new Date('nonsense'), NOW)).toMatch(/not a valid date/);
  });
});

describe('decide', () => {
  const live = { enabled: false, rolloutPercentage: 10, killSwitch: false };
  const flag = { archivedAt: null };

  it('applies only the fields that differ', () => {
    expect(decide(live, flag, { enabled: true, rolloutPercentage: 10 })).toEqual({
      kind: 'apply',
      change: { enabled: true },
    });
    expect(decide(live, flag, { enabled: null, rolloutPercentage: 50 })).toEqual({
      kind: 'apply',
      change: { rolloutPercentage: 50 },
    });
  });

  it('does nothing when the environment is already as planned', () => {
    expect(decide(live, flag, { enabled: false, rolloutPercentage: null })).toEqual({
      kind: 'nothing-to-change',
    });
  });

  it('never overrides the kill switch', () => {
    const outcome = decide({ ...live, killSwitch: true }, flag, {
      enabled: true,
      rolloutPercentage: null,
    });
    expect(outcome).toMatchObject({ kind: 'fail', reason: expect.stringMatching(/kill switch/) });
  });

  it('fails for an archived flag, and says so before the kill switch', () => {
    const outcome = decide(
      { ...live, killSwitch: true },
      { archivedAt: NOW },
      { enabled: true, rolloutPercentage: null },
    );
    expect(outcome).toMatchObject({ kind: 'fail', reason: expect.stringMatching(/archived/) });
  });
});
