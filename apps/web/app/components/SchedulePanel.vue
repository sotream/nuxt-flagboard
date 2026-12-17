<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useResource } from '~/composables/useResource';
import { useSession } from '~/composables/useSession';
import { ApiError } from '~/utils/api-error';
import type { ScheduledChangeView } from '~/utils/api-types';

import {
  changeBody,
  describeChange,
  formatScheduled,
  minLocalValue,
  statusWord,
  toRunAt,
  zoneLabel,
} from '~/utils/schedule';
import type { ScheduleAction } from '~/utils/schedule';

const props = defineProps<{
  /** `/api/v1/projects/…/flags/…/environments/…/schedule` */
  url: string;
  environment: string;
  /** False for viewers and for archived flags: the list is still shown. */
  canEdit: boolean;
  /** Changes when the live stream says this flag changed; the list is read again. */
  refreshSignal: number;
}>();

const session = useSession();
const changes = useResource(() => session.request<ScheduledChangeView[]>(props.url));
watch(
  () => props.refreshSignal,
  () => void changes.reload(),
);
const list = computed(() => changes.data.value ?? []);

const action = ref<ScheduleAction>('on');
const rollout = ref(50);
const when = ref('');
const formError = ref('');
const pending = ref(false);
const notice = ref('');
const whenInput = ref<HTMLInputElement | null>(null);
const zone = zoneLabel();

async function submit(): Promise<void> {
  notice.value = '';
  const parsed = toRunAt(when.value);
  if ('problem' in parsed) {
    formError.value = parsed.problem;
    whenInput.value?.focus();
    return;
  }
  const percent = Math.round(Number(rollout.value));
  if (action.value === 'rollout' && !(percent >= 0 && percent <= 100)) {
    formError.value = 'Rollout must be between 0 and 100.';
    return;
  }
  pending.value = true;
  formError.value = '';
  try {
    await session.request<ScheduledChangeView>(props.url, {
      method: 'POST',
      body: { runAt: parsed.runAt, ...changeBody(action.value, percent) },
    });
    when.value = '';
    notice.value = 'Scheduled.';
    await changes.reload();
  } catch (problem) {
    formError.value =
      problem instanceof ApiError ? problem.message : 'Could not schedule the change.';
  } finally {
    pending.value = false;
  }
}

const cancelError = ref('');
const cancelling = ref<string | null>(null);

async function cancel(change: ScheduledChangeView): Promise<void> {
  cancelling.value = change.id;
  cancelError.value = '';
  notice.value = '';
  try {
    await session.request<void>(`${props.url}/${encodeURIComponent(change.id)}`, {
      method: 'DELETE',
    });
    notice.value = 'Cancelled.';
  } catch (problem) {
    cancelError.value = problem instanceof ApiError ? problem.message : 'Could not cancel.';
  } finally {
    cancelling.value = null;
    await changes.reload();
  }
}
</script>

<template>
  <section aria-labelledby="schedule-title" class="space-y-3 px-4 py-3.5">
    <h3 id="schedule-title" class="font-semibold">Schedule</h3>
    <p class="text-small text-muted">
      Change this environment later. A change runs at the time you pick or up to 15 seconds after,
      and never overrides the kill switch.
    </p>

    <form
      v-if="canEdit"
      novalidate
      class="flex flex-wrap items-end gap-3"
      aria-labelledby="schedule-title"
      @submit.prevent="submit"
    >
      <div>
        <label for="schedule-action" class="block text-body font-medium">Action</label>
        <select
          id="schedule-action"
          v-model="action"
          class="mt-1 block h-8 rounded-sm border border-edge bg-surface px-2.5 text-body text-ink"
        >
          <option value="on">Turn on</option>
          <option value="off">Turn off</option>
          <option value="rollout">Set rollout</option>
        </select>
      </div>
      <div v-if="action === 'rollout'">
        <label for="schedule-rollout" class="block text-body font-medium">Rollout %</label>
        <input
          id="schedule-rollout"
          v-model.number="rollout"
          type="number"
          min="0"
          max="100"
          step="1"
          inputmode="numeric"
          class="mt-1 block h-8 w-24 rounded-sm border border-edge bg-surface px-2.5 tabular-nums"
        />
      </div>
      <div>
        <label for="schedule-when" class="block text-body font-medium">
          When <span class="font-normal text-muted">({{ zone }})</span>
        </label>
        <input
          id="schedule-when"
          ref="whenInput"
          v-model="when"
          type="datetime-local"
          :min="minLocalValue()"
          :aria-invalid="formError ? 'true' : undefined"
          aria-describedby="schedule-zone"
          class="mt-1 block h-8 rounded-sm border border-edge bg-surface px-2.5"
        />
      </div>
      <button
        type="submit"
        :disabled="pending"
        class="h-8 rounded-sm bg-accent px-3 font-medium text-accent-fg hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {{ pending ? 'Scheduling…' : 'Schedule' }}
      </button>
    </form>
    <p v-if="canEdit" id="schedule-zone" class="text-small text-muted">
      The time is read in your zone ({{ zone }}) and stored as UTC.
    </p>
    <p
      v-if="formError"
      role="alert"
      class="flex items-center gap-1.5 text-body font-medium text-danger"
    >
      <AppIcon name="warning" :size="12" />
      {{ formError }}
    </p>
    <p v-if="notice" role="status" class="text-body font-medium">{{ notice }}</p>

    <ResourceState
      label="the schedule"
      :status="changes.status.value"
      :has-data="changes.data.value !== undefined"
      :empty="list.length === 0"
      :error="changes.error.value?.message"
      empty-title="Nothing scheduled"
      @retry="changes.reload()"
    >
      <p
        v-if="cancelError"
        role="alert"
        class="mb-2 flex items-center gap-1.5 text-body font-medium text-danger"
      >
        <AppIcon name="warning" :size="12" />
        {{ cancelError }}
      </p>
      <ul class="divide-y divide-line rounded-sm border border-line">
        <li
          v-for="change in list"
          :key="change.id"
          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2"
          :class="change.status === 'pending' ? '' : 'text-muted'"
        >
          <div class="min-w-0">
            <p class="font-medium wrap-anywhere">
              {{ describeChange(change) }} in {{ environment }}
            </p>
            <p class="text-small text-muted">
              <span class="font-medium">{{ statusWord(change.status) }}</span> ·
              <time :datetime="change.runAt">{{ formatScheduled(change.runAt) }}</time>
              · by {{ change.createdByEmail }}
              <span v-if="change.failureReason" class="block wrap-anywhere">
                {{ change.failureReason }}
              </span>
            </p>
          </div>
          <button
            v-if="canEdit && change.status === 'pending'"
            type="button"
            :disabled="cancelling === change.id"
            :aria-label="`Cancel: ${describeChange(change)} in ${environment} at ${formatScheduled(change.runAt)}`"
            class="h-6 rounded-sm border border-edge px-2.5 text-small font-medium hover:bg-subtle disabled:opacity-60"
            @click="cancel(change)"
          >
            Cancel
          </button>
        </li>
      </ul>
    </ResourceState>
  </section>
</template>
