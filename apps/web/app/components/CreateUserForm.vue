<script setup lang="ts">
import { nextTick, ref } from 'vue';

defineProps<{ pending: boolean; error?: string }>();
const emit = defineEmits<{ submit: [user: { email: string; password: string }]; cancel: [] }>();

// Mirrors the API (CreateUserDto): at least 12 characters, at most 72 bytes (a bcrypt limit).
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_BYTES = 72;

const email = ref('');
const password = ref('');
const emailError = ref('');
const passwordError = ref('');
const emailInput = ref<HTMLInputElement | null>(null);
const passwordInput = ref<HTMLInputElement | null>(null);

async function onSubmit(): Promise<void> {
  const trimmed = email.value.trim();
  emailError.value =
    trimmed === ''
      ? 'Enter an email address.'
      : !/^[^\s@]+@[^\s@]+$/.test(trimmed) || trimmed.length > 254
        ? 'Enter a valid email address.'
        : '';
  passwordError.value =
    password.value.length < MIN_PASSWORD_LENGTH
      ? `Use at least ${MIN_PASSWORD_LENGTH} characters.`
      : new TextEncoder().encode(password.value).length > MAX_PASSWORD_BYTES
        ? `Use at most ${MAX_PASSWORD_BYTES} bytes (fewer characters if some are not plain letters).`
        : '';
  if (emailError.value || passwordError.value) {
    await nextTick();
    (emailError.value ? emailInput : passwordInput).value?.focus();
    return;
  }
  emit('submit', { email: trimmed, password: password.value });
}
</script>

<template>
  <form
    novalidate
    class="space-y-4 rounded-md border border-line bg-surface p-4"
    aria-labelledby="new-user-title"
    @submit.prevent="onSubmit"
  >
    <h2 id="new-user-title" class="text-section font-semibold">New viewer</h2>
    <p class="text-small text-muted">
      New users can read everything and change nothing. Admin accounts are made by the seed script,
      not here.
    </p>

    <p
      v-if="error"
      role="alert"
      class="flex items-start gap-2 rounded-sm border border-kill/40 bg-kill-subtle px-3 py-2 text-body text-ink"
    >
      <AppIcon name="warning" class="mt-0.5 shrink-0 text-danger" />
      <span>{{ error }}</span>
    </p>

    <div>
      <label for="user-email" class="block text-body font-medium">Email</label>
      <input
        id="user-email"
        ref="emailInput"
        v-model="email"
        type="email"
        autocomplete="off"
        :aria-invalid="emailError ? 'true' : undefined"
        :aria-describedby="emailError ? 'user-email-error' : undefined"
        class="mt-1 block w-full rounded-sm border border-edge bg-surface h-8 px-2.5"
      />
      <p
        v-if="emailError"
        id="user-email-error"
        class="mt-1 flex items-center gap-1.5 text-small font-medium text-danger"
      >
        <AppIcon name="warning" :size="12" />
        {{ emailError }}
      </p>
    </div>

    <div>
      <label for="user-password" class="block text-body font-medium">Password</label>
      <input
        id="user-password"
        ref="passwordInput"
        v-model="password"
        type="password"
        autocomplete="new-password"
        aria-describedby="user-password-hint user-password-error"
        :aria-invalid="passwordError ? 'true' : undefined"
        class="mt-1 block w-full rounded-sm border border-edge bg-surface h-8 px-2.5"
      />
      <p id="user-password-hint" class="mt-1 text-small text-muted">
        At least 12 characters. Tell the person yourself; it is not shown again and cannot be reset
        yet.
      </p>
      <p
        v-if="passwordError"
        id="user-password-error"
        class="mt-1 flex items-center gap-1.5 text-small font-medium text-danger"
      >
        <AppIcon name="warning" :size="12" />
        {{ passwordError }}
      </p>
    </div>

    <div class="flex gap-3">
      <button
        type="submit"
        :disabled="pending"
        class="rounded-sm bg-accent h-8 px-3 font-medium text-accent-fg hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {{ pending ? 'Creating…' : 'Create user' }}
      </button>
      <button
        type="button"
        class="rounded-sm border border-edge h-8 px-3 font-medium hover:bg-subtle"
        @click="emit('cancel')"
      >
        Cancel
      </button>
    </div>
  </form>
</template>
