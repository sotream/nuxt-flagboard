<script setup lang="ts">
import { computed, ref } from 'vue';
import { useIsAdmin } from '~/composables/useIsAdmin';
import { useResource } from '~/composables/useResource';
import { useSession } from '~/composables/useSession';
import { ApiError } from '~/utils/api-error';
import type { UsersPage, UserView } from '~/utils/api-types';
import { formatDate } from '~/utils/format';

const PAGE_SIZE = 100;

const session = useSession();
const isAdmin = useIsAdmin();

const first = useResource(() =>
  isAdmin.value
    ? session.request<UsersPage>('/api/v1/users', { query: { limit: PAGE_SIZE } })
    : Promise.resolve<UsersPage>({ items: [], nextCursor: null }),
);
const more = ref<UserView[]>([]);
const cursor = ref<string | null>(null);
const loadingMore = ref(false);
const moreError = ref('');

const users = computed(() => [...(first.data.value?.items ?? []), ...more.value]);
// Before the next page is loaded, the admin count is unknown, so "last admin" is only claimed when all users are here.
const nextCursor = computed(() =>
  more.value.length > 0 ? cursor.value : (first.data.value?.nextCursor ?? null),
);
const onlyAdminId = computed(() => {
  if (nextCursor.value !== null) return null;
  const admins = users.value.filter((user) => user.role === 'admin');
  return admins.length === 1 ? admins[0]!.id : null;
});

async function reload(): Promise<void> {
  more.value = [];
  await first.reload();
}

async function loadMore(): Promise<void> {
  if (!nextCursor.value || loadingMore.value) return;
  loadingMore.value = true;
  moreError.value = '';
  try {
    const page = await session.request<UsersPage>('/api/v1/users', {
      query: { limit: PAGE_SIZE, cursor: nextCursor.value },
    });
    more.value = [...more.value, ...page.items];
    cursor.value = page.nextCursor;
  } catch (problem) {
    moreError.value = problem instanceof ApiError ? problem.message : 'Could not load more users.';
  } finally {
    loadingMore.value = false;
  }
}

/** Why a row's buttons are off, or undefined when they are on. Words, not colour, carry the reason. */
function lockReason(user: UserView): string | undefined {
  if (user.id === session.state.user?.id) {
    return 'This is you. Ask another admin to change your role or remove your account.';
  }
  if (user.id === onlyAdminId.value) {
    return 'The last admin cannot be demoted or removed. Make someone else an admin first.';
  }
  return undefined;
}

const creating = ref(false);
const createPending = ref(false);
const createError = ref('');
const notice = ref('');

async function create(input: { email: string; password: string }): Promise<void> {
  createPending.value = true;
  createError.value = '';
  try {
    const user = await session.request<UserView>('/api/v1/users', { method: 'POST', body: input });
    creating.value = false;
    notice.value = `Created ${user.email}. Tell them the password yourself.`;
    await reload();
  } catch (problem) {
    createError.value =
      problem instanceof ApiError ? problem.message : 'Could not create the user.';
  } finally {
    createPending.value = false;
  }
}

const changing = ref<UserView | null>(null);
const removing = ref<UserView | null>(null);
const typed = ref('');
const actionPending = ref(false);
const actionError = ref('');

const newRole = computed(() => (changing.value?.role === 'admin' ? 'viewer' : 'admin'));

async function changeRole(): Promise<void> {
  const user = changing.value;
  if (!user) return;
  await act(async () => {
    await session.request<UserView>(`/api/v1/users/${encodeURIComponent(user.id)}`, {
      method: 'PATCH',
      body: { role: newRole.value },
    });
    notice.value = `${user.email} is now ${newRole.value === 'admin' ? 'an admin' : 'a viewer'}. It takes effect when their current sign-in expires.`;
    changing.value = null;
  });
}

async function remove(): Promise<void> {
  const user = removing.value;
  if (!user) return;
  await act(async () => {
    await session.request<void>(`/api/v1/users/${encodeURIComponent(user.id)}`, {
      method: 'DELETE',
    });
    notice.value = `Removed ${user.email}.`;
    removing.value = null;
  });
}

async function act(run: () => Promise<void>): Promise<void> {
  actionPending.value = true;
  actionError.value = '';
  try {
    await run();
    await reload();
  } catch (problem) {
    actionError.value = problem instanceof ApiError ? problem.message : 'Something went wrong.';
  } finally {
    actionPending.value = false;
  }
}

function askToChange(user: UserView): void {
  actionError.value = '';
  changing.value = user;
}

function askToRemove(user: UserView): void {
  actionError.value = '';
  typed.value = '';
  removing.value = user;
}
</script>

<template>
  <section aria-labelledby="users-title">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 id="users-title" class="text-section font-semibold">Users</h2>
      <button
        v-if="isAdmin && !creating"
        type="button"
        class="inline-flex h-7 items-center gap-1.5 rounded-sm bg-accent px-3 text-body font-medium text-accent-fg hover:opacity-90"
        @click="
          creating = true;
          notice = '';
        "
      >
        <AppIcon name="plus" />
        New user
      </button>
    </div>

    <p v-if="!isAdmin" class="mt-4 text-body text-muted">Only admins can manage users.</p>
    <template v-else>
      <p class="mt-1 text-small text-muted">
        Admins change things; viewers read. A role change reaches the person when their current
        sign-in expires.
      </p>
      <p v-if="notice" role="status" class="mt-3 text-body font-medium">{{ notice }}</p>

      <div v-if="creating" class="mt-4">
        <CreateUserForm
          :pending="createPending"
          :error="createError"
          @submit="create"
          @cancel="creating = false"
        />
      </div>

      <div class="mt-4">
        <ResourceState
          label="users"
          :status="first.status.value"
          :has-data="first.data.value !== undefined"
          :empty="users.length === 0"
          :error="first.error.value?.message"
          empty-title="No users"
          @retry="reload()"
        >
          <div class="overflow-x-auto rounded-sm border border-line">
            <table class="w-full text-left text-body">
              <caption class="sr-only">
                Users
              </caption>
              <thead class="bg-subtle text-small text-muted">
                <tr>
                  <th scope="col" class="px-3 py-2 font-medium">Email</th>
                  <th scope="col" class="px-3 py-2 font-medium">Role</th>
                  <th scope="col" class="px-3 py-2 font-medium">Created</th>
                  <th scope="col" class="px-3 py-2">
                    <span class="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-line bg-surface">
                <tr v-for="user in users" :key="user.id">
                  <th scope="row" class="px-3 py-2 font-medium wrap-anywhere">
                    {{ user.email }}
                    <span v-if="user.id === session.state.user?.id" class="font-normal text-muted">
                      (you)
                    </span>
                  </th>
                  <td class="px-3 py-2">
                    <span class="rounded-sm border border-line px-1.5 text-small">{{
                      user.role
                    }}</span>
                  </td>
                  <td class="px-3 py-2">
                    <time :datetime="user.createdAt">{{ formatDate(user.createdAt) }}</time>
                  </td>
                  <td class="px-3 py-2">
                    <div class="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        :disabled="lockReason(user) !== undefined"
                        :aria-describedby="lockReason(user) ? `lock-${user.id}` : undefined"
                        class="h-6 rounded-sm border border-edge px-2.5 text-small font-medium hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-60"
                        @click="askToChange(user)"
                      >
                        {{ user.role === 'admin' ? 'Make viewer' : 'Make admin'
                        }}<span class="sr-only"> for {{ user.email }}</span>
                      </button>
                      <button
                        type="button"
                        :disabled="lockReason(user) !== undefined"
                        :aria-describedby="lockReason(user) ? `lock-${user.id}` : undefined"
                        class="h-6 rounded-sm border border-kill/50 px-2.5 text-small font-medium text-danger hover:bg-kill-subtle disabled:cursor-not-allowed disabled:opacity-60"
                        @click="askToRemove(user)"
                      >
                        Remove<span class="sr-only"> {{ user.email }}</span>
                      </button>
                    </div>
                    <p
                      v-if="lockReason(user)"
                      :id="`lock-${user.id}`"
                      class="mt-1 text-right text-small text-muted"
                    >
                      {{ lockReason(user) }}
                    </p>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="mt-3">
            <p
              v-if="moreError"
              role="alert"
              class="mb-2 flex items-center gap-1.5 text-body font-medium text-danger"
            >
              <AppIcon name="warning" :size="12" />
              {{ moreError }}
            </p>
            <button
              v-if="nextCursor"
              type="button"
              :disabled="loadingMore"
              class="h-8 rounded-sm border border-edge bg-surface px-3 font-medium text-ink hover:bg-subtle disabled:opacity-60"
              @click="loadMore"
            >
              {{ loadingMore ? 'Loading…' : 'Load more' }}
            </button>
          </div>
        </ResourceState>
      </div>

      <ConfirmDialog
        :open="changing !== null"
        :title="`Make ${changing?.email ?? ''} ${newRole === 'admin' ? 'an admin' : 'a viewer'}?`"
        :description="
          newRole === 'admin'
            ? 'Admins can change flags, rules, keys and users. The change is written to the account activity.'
            : 'They will only be able to read. The change is written to the account activity.'
        "
        :confirm-label="newRole === 'admin' ? 'Make admin' : 'Make viewer'"
        :pending="actionPending"
        :error="actionError"
        @confirm="changeRole"
        @cancel="changing = null"
      />
      <ConfirmDialog
        :open="removing !== null"
        :title="`Remove ${removing?.email ?? ''}?`"
        description="They are signed out and cannot sign in again. Their past changes stay in the audit log. This cannot be undone."
        confirm-label="Remove user"
        :confirm-disabled="typed !== removing?.email"
        :pending="actionPending"
        :error="actionError"
        @confirm="remove"
        @cancel="removing = null"
      >
        <div>
          <label for="confirm-email" class="block text-body font-medium">
            Type <span class="font-mono wrap-anywhere">{{ removing?.email }}</span> to confirm
          </label>
          <input
            id="confirm-email"
            v-model="typed"
            type="text"
            autocomplete="off"
            class="mt-1 block h-8 w-full rounded-sm border border-edge bg-surface px-2.5"
          />
        </div>
      </ConfirmDialog>
    </template>
  </section>
</template>
