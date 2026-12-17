import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';
import CreateUserForm from '../../app/components/CreateUserForm.vue';

const mountForm = () =>
  mountSuspended(CreateUserForm, { props: { pending: false }, attachTo: document.body });

describe('CreateUserForm', () => {
  it('labels both fields and submits trimmed email and the password as typed', async () => {
    const wrapper = await mountForm();
    expect(wrapper.get('label[for="user-email"]').text()).toBe('Email');
    expect(wrapper.get('label[for="user-password"]').text()).toBe('Password');
    expect(wrapper.get('#user-password').attributes('type')).toBe('password');

    await wrapper.get('#user-email').setValue('  ada@example.com ');
    await wrapper.get('#user-password').setValue('a-long-password-123');
    await wrapper.get('form').trigger('submit');

    expect(wrapper.emitted('submit')).toEqual([
      [{ email: 'ada@example.com', password: 'a-long-password-123' }],
    ]);
  });

  it.each([
    ['an empty email', '', 'a-long-password-123', 'Enter an email address.'],
    ['a malformed email', 'nope', 'a-long-password-123', 'Enter a valid email address.'],
    ['a short password', 'a@example.com', 'short', 'Use at least 12 characters.'],
    ['a password over 72 bytes', 'a@example.com', 'é'.repeat(40), 'Use at most 72 bytes'],
  ])('rejects %s and ties the message to the field', async (_label, email, password, message) => {
    const wrapper = await mountForm();
    await wrapper.get('#user-email').setValue(email);
    await wrapper.get('#user-password').setValue(password);
    await wrapper.get('form').trigger('submit');

    expect(wrapper.emitted('submit')).toBeUndefined();
    const error = wrapper.get('[id$="-error"]');
    expect(error.text()).toContain(message);
    const field = wrapper.get(
      `[aria-describedby~="${error.attributes('id')}"], #${error.attributes('id')!.replace('-error', '')}`,
    );
    expect(field.attributes('aria-invalid')).toBe('true');
  });
});
