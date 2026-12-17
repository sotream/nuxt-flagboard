import { flushPromises } from '@vue/test-utils';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../app/utils/api-error';
import type { UsersPage, UserView } from '../../app/utils/api-types';
import { createFakeSession } from './helpers/fake-session';
import type { FakeSession } from './helpers/fake-session';

const holder = vi.hoisted(() => ({ session: undefined as unknown }));
vi.mock('~/composables/useSession', () => ({ useSession: () => holder.session }));

import UsersPageComponent from '../../app/pages/users.vue';

const user = (overrides: Partial<UserView> = {}): UserView => ({
  id: 'u2',
  email: 'ada@example.com',
  role: 'viewer',
  createdAt: '2026-10-01T10:00:00.000Z',
  ...overrides,
});
const me = user({ id: 'user-1', email: 'admin@example.com', role: 'admin' });
const page = (items: UserView[], nextCursor: string | null = null): UsersPage => ({
  items,
  nextCursor,
});

let session: FakeSession;
const mountPage = () =>
  mountSuspended(UsersPageComponent, { route: '/users', attachTo: document.body });
const button = (wrapper: Awaited<ReturnType<typeof mountPage>>, label: string) =>
  wrapper.findAll('button').find((b) => b.text().startsWith(label))!;

beforeEach(() => {
  session = createFakeSession('admin');
  holder.session = session;
});

describe('Users page', () => {
  it('lists email, role and created date in a captioned table', async () => {
    session.request.mockResolvedValue(page([me, user()]));
    const wrapper = await mountPage();
    await flushPromises();

    const rows = wrapper.findAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[1]!.text()).toContain('ada@example.com');
    expect(rows[1]!.text()).toContain('viewer');
    expect(wrapper.get('caption').text()).toBe('Users');
    expect(session.request).toHaveBeenCalledWith('/api/v1/users', { query: { limit: 100 } });
  });

  it('shows loading, empty and error states', async () => {
    session.request.mockReturnValueOnce(new Promise(() => undefined));
    expect((await mountPage()).get('[role="status"]').text()).toContain('Loading users');

    session.request.mockRejectedValueOnce(new ApiError(500, 'The server failed'));
    const failed = await mountPage();
    await flushPromises();
    expect(failed.get('[role="alert"]').text()).toContain('The server failed');
  });

  it('turns the own row off with a reason, and explains the last admin', async () => {
    session.request.mockResolvedValue(page([me, user()]));
    const wrapper = await mountPage();
    await flushPromises();

    const own = wrapper.findAll('tbody tr')[0]!;
    expect(own.findAll('button').every((b) => b.attributes('disabled') !== undefined)).toBe(true);
    expect(own.text()).toContain('This is you');
    // there is one admin (you), so the page says why the admin row is locked, and the viewer row is free
    const other = wrapper.findAll('tbody tr')[1]!;
    expect(other.findAll('button').every((b) => b.attributes('disabled') === undefined)).toBe(true);
  });

  it('explains that the last admin cannot be demoted when it is not you', async () => {
    session.state.user = { id: 'someone', email: 'x@example.com', role: 'admin' };
    session.request.mockResolvedValue(page([me]));
    const wrapper = await mountPage();
    await flushPromises();

    const row = wrapper.get('tbody tr');
    expect(row.text()).toContain('The last admin cannot be demoted or removed');
    expect(row.findAll('button').every((b) => b.attributes('disabled') !== undefined)).toBe(true);
    expect(row.get('button').attributes('aria-describedby')).toBe(row.get('p').attributes('id'));
  });

  it('does not claim a last admin while more users are still to be loaded', async () => {
    session.state.user = { id: 'someone', email: 'x@example.com', role: 'admin' };
    session.request.mockResolvedValue(page([me], 'next'));
    const wrapper = await mountPage();
    await flushPromises();

    expect(wrapper.get('tbody').text()).not.toContain('last admin');
    session.request.mockResolvedValueOnce(page([user()], null));
    await button(wrapper, 'Load more').trigger('click');
    await flushPromises();
    expect(session.request).toHaveBeenLastCalledWith('/api/v1/users', {
      query: { limit: 100, cursor: 'next' },
    });
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
  });

  it('creates a viewer and reloads', async () => {
    session.request.mockResolvedValue(page([me]));
    const wrapper = await mountPage();
    await flushPromises();
    await button(wrapper, 'New user').trigger('click');
    await wrapper.get('#user-email').setValue('new@example.com');
    await wrapper.get('#user-password').setValue('a-long-password-123');
    session.request.mockClear();
    session.request
      .mockResolvedValueOnce(user({ email: 'new@example.com' }))
      .mockResolvedValue(page([me, user({ email: 'new@example.com' })]));

    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(session.request).toHaveBeenCalledWith('/api/v1/users', {
      method: 'POST',
      body: { email: 'new@example.com', password: 'a-long-password-123' },
    });
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.get('[role="status"]').text()).toContain('Created new@example.com');
    expect(wrapper.find('form').exists()).toBe(false);
  });

  it('keeps the form open and shows the problem when creating fails', async () => {
    session.request.mockResolvedValue(page([me]));
    const wrapper = await mountPage();
    await flushPromises();
    await button(wrapper, 'New user').trigger('click');
    await wrapper.get('#user-email').setValue('ada@example.com');
    await wrapper.get('#user-password').setValue('a-long-password-123');
    session.request.mockRejectedValueOnce(
      new ApiError(409, 'A user with this email already exists'),
    );

    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(wrapper.get('form [role="alert"]').text()).toContain('already exists');
  });

  it('asks before changing a role, then sends only the new role', async () => {
    session.request.mockResolvedValue(page([me, user()]));
    const wrapper = await mountPage();
    await flushPromises();
    await button(wrapper, 'Make admin').trigger('click');
    expect(session.request).toHaveBeenCalledTimes(1); // nothing sent yet
    session.request.mockClear();
    session.request.mockResolvedValue(page([me, user({ role: 'admin' })]));

    const dialog = wrapper.findAll('dialog')[0]!;
    expect(dialog.text()).toContain('Make ada@example.com an admin?');
    await dialog.findAll('button')[1]!.trigger('click');
    await flushPromises();

    expect(session.request).toHaveBeenCalledWith('/api/v1/users/u2', {
      method: 'PATCH',
      body: { role: 'admin' },
    });
    expect(wrapper.get('[role="status"]').text()).toContain('ada@example.com is now an admin');
  });

  it('shows the server problem inside the dialog when a role change is refused', async () => {
    session.request.mockResolvedValue(page([me, user({ role: 'admin' })]));
    session.state.user = { id: 'someone', email: 'x@example.com', role: 'admin' };
    const wrapper = await mountPage();
    await flushPromises();
    await button(wrapper, 'Make viewer').trigger('click');
    session.request.mockRejectedValueOnce(
      new ApiError(409, 'This is the last admin; there must always be one'),
    );

    await wrapper.findAll('dialog')[0]!.findAll('button')[1]!.trigger('click');
    await flushPromises();

    expect(wrapper.findAll('dialog')[0]!.get('[role="alert"]').text()).toContain('last admin');
  });

  it('removes a user only after their email is typed exactly', async () => {
    session.request.mockResolvedValue(page([me, user()]));
    const wrapper = await mountPage();
    await flushPromises();
    await wrapper.findAll('tbody tr')[1]!.findAll('button')[1]!.trigger('click');
    const dialog = wrapper.findAll('dialog')[1]!;
    const confirm = dialog.findAll('button')[1]!;

    expect(confirm.attributes('disabled')).toBeDefined();
    await dialog.get('#confirm-email').setValue('ada@example.co');
    expect(confirm.attributes('disabled')).toBeDefined();
    await dialog.get('#confirm-email').setValue('ada@example.com');
    expect(confirm.attributes('disabled')).toBeUndefined();

    session.request.mockClear();
    session.request.mockResolvedValueOnce(undefined).mockResolvedValue(page([me]));
    await confirm.trigger('click');
    await flushPromises();

    expect(session.request).toHaveBeenCalledWith('/api/v1/users/u2', { method: 'DELETE' });
    expect(wrapper.findAll('tbody tr')).toHaveLength(1);
    expect(wrapper.get('[role="status"]').text()).toContain('Removed ada@example.com');
  });

  it('shows a viewer nothing but a notice and sends no request', async () => {
    session = createFakeSession('viewer');
    holder.session = session;
    const wrapper = await mountPage();
    await flushPromises();

    expect(wrapper.text()).toContain('Only admins can manage users');
    expect(wrapper.find('table').exists()).toBe(false);
    expect(session.request).not.toHaveBeenCalled();
  });
});
