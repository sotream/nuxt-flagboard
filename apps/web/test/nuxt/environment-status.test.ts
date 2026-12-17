import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';
import EnvironmentStatus from '../../app/components/EnvironmentStatus.vue';
import { environment } from '../unit/flag-editor.test';

const mountStatus = (scheduled?: { environment: 'prod'; count: number; nextRunAt: string }) =>
  mountSuspended(EnvironmentStatus, {
    props: { environment: environment({ environment: 'prod' }), scheduled },
  });

describe('EnvironmentStatus', () => {
  it('says nothing about schedules when none are waiting', async () => {
    expect((await mountStatus()).text()).not.toContain('scheduled');
  });

  it('shows how many changes wait, and tells a screen reader when the next one runs', async () => {
    const wrapper = await mountStatus({
      environment: 'prod',
      count: 2,
      nextRunAt: '2099-12-24T09:00:00.000Z',
    });

    expect(wrapper.text()).toContain('2 scheduled');
    expect(wrapper.get('.sr-only').text()).toMatch(/^, next .*2099/);
  });
});
