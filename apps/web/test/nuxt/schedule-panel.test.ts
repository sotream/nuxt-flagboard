import { flushPromises } from '@vue/test-utils';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../app/utils/api-error';
import type { ScheduledChangeView } from '../../app/utils/api-types';
import { createFakeSession } from './helpers/fake-session';
import type { FakeSession } from './helpers/fake-session';

const holder = vi.hoisted(() => ({ session: undefined as unknown }));
vi.mock('~/composables/useSession', () => ({ useSession: () => holder.session }));

import SchedulePanel from '../../app/components/SchedulePanel.vue';

const URL = '/api/v1/projects/demo/flags/checkout/environments/prod/schedule';
const change = (overrides: Partial<ScheduledChangeView> = {}): ScheduledChangeView => ({
  id: 'c1',
  runAt: '2099-12-24T09:00:00.000Z',
  enabled: true,
  rolloutPercentage: null,
  status: 'pending',
  createdByEmail: 'admin@example.com',
  createdAt: '2026-12-17T10:00:00.000Z',
  finishedAt: null,
  failureReason: null,
  ...overrides,
});

let session: FakeSession;
const mountPanel = (props: Record<string, unknown> = {}) =>
  mountSuspended(SchedulePanel, {
    props: { url: URL, environment: 'prod', canEdit: true, refreshSignal: 0, ...props },
    attachTo: document.body,
  });
const future = (days: number): string => {
  const date = new Date(Date.now() + days * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T10:00`;
};

beforeEach(() => {
  session = createFakeSession('admin');
  holder.session = session;
});

describe('SchedulePanel', () => {
  it('lists waiting and finished changes in words, with who and why', async () => {
    session.request.mockResolvedValue([
      change(),
      change({ id: 'c2', status: 'applied', enabled: null, rolloutPercentage: 30 }),
      change({ id: 'c3', status: 'failed', failureReason: 'The kill switch is on' }),
      change({ id: 'c4', status: 'cancelled', enabled: false }),
    ]);
    const wrapper = await mountPanel();
    await flushPromises();

    const rows = wrapper.findAll('li');
    expect(rows).toHaveLength(4);
    expect(rows[0]!.text()).toContain('Turn on in prod');
    expect(rows[0]!.text()).toContain('Waiting');
    expect(rows[0]!.text()).toContain('by admin@example.com');
    expect(rows[1]!.text()).toContain('Set rollout to 30% in prod');
    expect(rows[1]!.text()).toContain('Done');
    expect(rows[2]!.text()).toContain('Did not run');
    expect(rows[2]!.text()).toContain('The kill switch is on');
    expect(rows[3]!.text()).toContain('Cancelled');
    expect(wrapper.findAll('button').filter((b) => b.text() === 'Cancel')).toHaveLength(1);
    expect(session.request).toHaveBeenCalledWith(URL);
  });

  it('shows loading, empty and error states', async () => {
    session.request.mockReturnValueOnce(new Promise(() => undefined));
    expect((await mountPanel()).get('[role="status"]').text()).toContain('Loading the schedule');

    session.request.mockResolvedValueOnce([]);
    const empty = await mountPanel();
    await flushPromises();
    expect(empty.text()).toContain('Nothing scheduled');

    session.request.mockRejectedValueOnce(new ApiError(500, 'The server failed'));
    const failed = await mountPanel();
    await flushPromises();
    expect(failed.get('[role="alert"]').text()).toContain('The server failed');
  });

  it('names the zone the time is read in, and labels every field', async () => {
    session.request.mockResolvedValue([]);
    const wrapper = await mountPanel();
    await flushPromises();

    expect(wrapper.get('label[for="schedule-when"]').text()).toMatch(
      /When \(.+, UTC[+-]\d{2}:\d{2}\)/,
    );
    expect(wrapper.get('#schedule-zone').text()).toContain('stored as UTC');
    expect(wrapper.get('label[for="schedule-action"]').text()).toBe('Action');
    expect(wrapper.get('#schedule-when').attributes('type')).toBe('datetime-local');
  });

  it('sends a UTC time and the chosen action, then reads the list again', async () => {
    session.request.mockResolvedValue([]);
    const wrapper = await mountPanel();
    await flushPromises();
    await wrapper.get('#schedule-action').setValue('off');
    await wrapper.get('#schedule-when').setValue(future(3));
    session.request.mockClear();
    session.request
      .mockResolvedValueOnce(change({ enabled: false }))
      .mockResolvedValue([change({ enabled: false })]);

    await wrapper.get('form').trigger('submit');
    await flushPromises();

    const [, post] = session.request.mock.calls[0]!;
    expect(post).toMatchObject({ method: 'POST', body: { enabled: false } });
    expect((post as { body: { runAt: string } }).body.runAt).toMatch(/Z$/);
    expect(wrapper.findAll('li')).toHaveLength(1);
    expect(wrapper.get('[role="status"]').text()).toBe('Scheduled.');
  });

  it('sends a rollout percentage for the rollout action', async () => {
    session.request.mockResolvedValue([]);
    const wrapper = await mountPanel();
    await flushPromises();
    await wrapper.get('#schedule-action').setValue('rollout');
    await wrapper.get('#schedule-rollout').setValue('35');
    await wrapper.get('#schedule-when').setValue(future(3));
    session.request.mockClear();
    session.request.mockResolvedValue([]);

    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(session.request.mock.calls[0]![1]).toMatchObject({ body: { rolloutPercentage: 35 } });
  });

  it.each([
    ['no time', '', 'Pick a date and time.'],
    ['a time in the past', '2020-01-01T10:00', 'Pick a time at least a minute from now.'],
  ])('refuses %s without sending anything', async (_label, value, message) => {
    session.request.mockResolvedValue([]);
    const wrapper = await mountPanel();
    await flushPromises();
    await wrapper.get('#schedule-when').setValue(value);
    session.request.mockClear();

    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toContain(message);
    expect(session.request).not.toHaveBeenCalled();
    expect(wrapper.get('#schedule-when').attributes('aria-invalid')).toBe('true');
  });

  it('shows the problem from the server and keeps what was typed', async () => {
    session.request.mockResolvedValue([]);
    const wrapper = await mountPanel();
    await flushPromises();
    await wrapper.get('#schedule-when').setValue(future(3));
    session.request.mockRejectedValueOnce(new ApiError(409, 'At most 20 changes can wait'));

    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toContain('At most 20 changes can wait');
    expect((wrapper.get('#schedule-when').element as HTMLInputElement).value).not.toBe('');
  });

  it('cancels a waiting change and reads the list again', async () => {
    session.request.mockResolvedValue([change()]);
    const wrapper = await mountPanel();
    await flushPromises();
    session.request.mockClear();
    session.request
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue([change({ status: 'cancelled' })]);

    const cancel = wrapper.findAll('button').find((b) => b.text() === 'Cancel')!;
    expect(cancel.attributes('aria-label')).toContain('Cancel: Turn on in prod');
    await cancel.trigger('click');
    await flushPromises();

    expect(session.request).toHaveBeenCalledWith(`${URL}/c1`, { method: 'DELETE' });
    expect(wrapper.findAll('button').filter((b) => b.text() === 'Cancel')).toHaveLength(0);
    expect(wrapper.get('[role="status"]').text()).toBe('Cancelled.');
  });

  it('shows why a cancel failed, and reads the list again anyway', async () => {
    session.request.mockResolvedValue([change()]);
    const wrapper = await mountPanel();
    await flushPromises();
    session.request.mockClear();
    session.request
      .mockRejectedValueOnce(new ApiError(409, 'This change already ran or was cancelled'))
      .mockResolvedValue([change({ status: 'applied' })]);

    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Cancel')!
      .trigger('click');
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toContain('already ran');
    expect(session.request).toHaveBeenCalledTimes(2);
  });

  it('reads the list again when the live signal changes', async () => {
    session.request.mockResolvedValue([]);
    const wrapper = await mountPanel();
    await flushPromises();
    session.request.mockClear();
    session.request.mockResolvedValue([change()]);

    await wrapper.setProps({ refreshSignal: 1 });
    await flushPromises();

    expect(session.request).toHaveBeenCalledWith(URL);
    expect(wrapper.findAll('li')).toHaveLength(1);
  });

  it('is read-only when editing is off: the list shows, the form and Cancel do not', async () => {
    session.request.mockResolvedValue([change()]);
    const wrapper = await mountPanel({ canEdit: false });
    await flushPromises();

    expect(wrapper.findAll('li')).toHaveLength(1);
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.findAll('button')).toHaveLength(0);
  });
});
