import { flushPromises } from '@vue/test-utils';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditEventView, AuditPage } from '../../app/utils/api-types';
import { createFakeSession } from './helpers/fake-session';
import type { FakeSession } from './helpers/fake-session';

const holder = vi.hoisted(() => ({ session: undefined as unknown }));
vi.mock('~/composables/useSession', () => ({ useSession: () => holder.session }));

import AccountActivityPage from '../../app/pages/account-activity.vue';

const event = (overrides: Partial<AuditEventView> = {}): AuditEventView => ({
  id: 'e1',
  action: 'user.role_changed',
  actorId: 'user-1',
  actorEmail: 'admin@example.com',
  flagKey: null,
  environmentKey: null,
  before: { userId: 'u2', email: 'ada@example.com', role: 'viewer' },
  after: { userId: 'u2', email: 'ada@example.com', role: 'admin' },
  createdAt: '2026-10-09T10:00:00.000Z',
  ...overrides,
});

let session: FakeSession;
const mountPage = () =>
  mountSuspended(AccountActivityPage, { route: '/account-activity', attachTo: document.body });

beforeEach(() => {
  session = createFakeSession('admin');
  holder.session = session;
});

describe('Account activity page', () => {
  it('reads the global audit feed and describes user events in words', async () => {
    const page: AuditPage = {
      items: [
        event(),
        event({
          id: 'e2',
          action: 'user.deleted',
          before: { email: 'bob@example.com' },
          after: null,
        }),
      ],
      nextCursor: null,
    };
    session.request.mockResolvedValue(page);
    const wrapper = await mountPage();
    await flushPromises();

    expect(session.request).toHaveBeenCalledWith('/api/v1/audit', { query: { limit: 25 } });
    expect(wrapper.text()).toContain('Changed the role of “ada@example.com” from viewer to admin');
    expect(wrapper.text()).toContain('Removed the user “bob@example.com”');
    expect(wrapper.text()).toContain('by admin@example.com');
    expect(wrapper.text()).toContain('That is everything.');
  });

  it('shows the empty state', async () => {
    session.request.mockResolvedValue({ items: [], nextCursor: null });
    const wrapper = await mountPage();
    await flushPromises();
    expect(wrapper.text()).toContain('Nothing has happened yet');
  });

  it('loads more with the cursor', async () => {
    session.request.mockResolvedValueOnce({ items: [event()], nextCursor: 'e1' });
    const wrapper = await mountPage();
    await flushPromises();
    session.request.mockResolvedValueOnce({ items: [event({ id: 'e0' })], nextCursor: null });

    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Load more')!
      .trigger('click');
    await flushPromises();

    expect(session.request).toHaveBeenLastCalledWith('/api/v1/audit', {
      query: { limit: 25, cursor: 'e1' },
    });
    expect(wrapper.findAll('li')).toHaveLength(2);
  });

  it('shows a viewer a notice and sends no request', async () => {
    session = createFakeSession('viewer');
    holder.session = session;
    const wrapper = await mountPage();
    await flushPromises();
    expect(wrapper.text()).toContain('Only admins can see account activity');
    expect(session.request).not.toHaveBeenCalled();
  });
});
