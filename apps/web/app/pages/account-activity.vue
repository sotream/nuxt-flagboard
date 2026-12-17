<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useIsAdmin } from '~/composables/useIsAdmin';
import { useNow } from '~/composables/useNow';
import { useResource } from '~/composables/useResource';
import { useSession } from '~/composables/useSession';
import { ApiError } from '~/utils/api-error';
import type { AuditEventView, AuditPage } from '~/utils/api-types';
import { describeEvent, groupByDay } from '~/utils/audit-sentence';
import { formatTime } from '~/utils/format';

const PAGE_SIZE = 25;

const session = useSession();
const isAdmin = useIsAdmin();

const first = useResource(() =>
  isAdmin.value
    ? session.request<AuditPage>('/api/v1/audit', { query: { limit: PAGE_SIZE } })
    : Promise.resolve<AuditPage>({ items: [], nextCursor: null }),
);
const more = ref<AuditEventView[]>([]);
const cursor = ref<string | null>(null);
const loadingMore = ref(false);
const moreError = ref('');

watch(
  () => first.data.value,
  (page) => {
    more.value = [];
    cursor.value = page?.nextCursor ?? null;
  },
);

const events = computed(() => [...(first.data.value?.items ?? []), ...more.value]);
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const now = useNow(timeZone);
const groups = computed(() =>
  groupByDay(events.value, now.value, timeZone).map((group) => ({
    ...group,
    items: group.events.map((event) => ({ event, description: describeEvent(event) })),
  })),
);

async function loadMore(): Promise<void> {
  if (!cursor.value || loadingMore.value) return;
  loadingMore.value = true;
  moreError.value = '';
  try {
    const page = await session.request<AuditPage>('/api/v1/audit', {
      query: { limit: PAGE_SIZE, cursor: cursor.value },
    });
    more.value = [...more.value, ...page.items];
    cursor.value = page.nextCursor;
  } catch (problem) {
    moreError.value = problem instanceof ApiError ? problem.message : 'Could not load more events.';
  } finally {
    loadingMore.value = false;
  }
}
</script>

<template>
  <section aria-labelledby="activity-title">
    <h2 id="activity-title" class="text-section font-semibold">Account activity</h2>
    <p v-if="!isAdmin" class="mt-4 text-body text-muted">Only admins can see account activity.</p>
    <template v-else>
      <p class="mt-1 text-body text-muted">
        Who made, changed or removed user accounts, newest first. Entries cannot be edited or
        deleted. Changes to flags are in each project’s audit log.
      </p>

      <div class="mt-4">
        <ResourceState
          label="account activity"
          :status="first.status.value"
          :has-data="first.data.value !== undefined"
          :empty="events.length === 0"
          :error="first.error.value?.message"
          empty-title="Nothing has happened yet"
          empty-hint="Creating, re-roling and removing users will appear here."
          @retry="first.reload()"
        >
          <div class="space-y-6">
            <section
              v-for="group in groups"
              :key="group.key"
              :aria-labelledby="`activity-day-${group.key}`"
            >
              <h3
                :id="`activity-day-${group.key}`"
                class="mb-1.5 text-body font-semibold text-muted"
              >
                {{ group.label }}
              </h3>
              <ol
                class="divide-y divide-line overflow-hidden rounded-md border border-line bg-surface"
              >
                <li
                  v-for="{ event, description } in group.items"
                  :key="event.id"
                  class="grid grid-cols-[4.5rem_1.5rem_minmax(0,1fr)] gap-x-3 px-3 py-2.5"
                >
                  <time
                    :datetime="event.createdAt"
                    class="pt-0.5 font-mono text-small whitespace-nowrap tabular-nums text-faint"
                    >{{ formatTime(event.createdAt) }}</time
                  >
                  <span
                    class="grid size-6 place-items-center rounded-sm border border-line bg-surface text-muted"
                  >
                    <AppIcon :name="description.icon" />
                  </span>
                  <div class="min-w-0">
                    <p
                      v-for="sentence in description.sentences"
                      :key="sentence"
                      class="font-semibold wrap-anywhere"
                    >
                      {{ sentence }}
                    </p>
                    <p class="mt-0.5 text-small text-muted wrap-anywhere">
                      by {{ event.actorEmail }}
                    </p>
                  </div>
                </li>
              </ol>
            </section>
          </div>

          <div class="mt-4">
            <p
              v-if="moreError"
              role="alert"
              class="mb-2 flex items-center gap-1.5 text-body font-medium text-danger"
            >
              <AppIcon name="warning" :size="12" />
              {{ moreError }}
            </p>
            <button
              v-if="cursor"
              type="button"
              :disabled="loadingMore"
              class="h-8 rounded-sm border border-edge bg-surface px-3 font-medium text-ink hover:bg-subtle disabled:opacity-60"
              @click="loadMore"
            >
              {{ loadingMore ? 'Loading…' : 'Load more' }}
            </button>
            <p v-else-if="events.length > 0" class="text-body text-faint">That is everything.</p>
          </div>
        </ResourceState>
      </div>
    </template>
  </section>
</template>
