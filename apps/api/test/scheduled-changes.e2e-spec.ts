import { FlagChangeBus } from '../src/modules/flags/flag-change.bus.js';
import type { FlagChange } from '../src/modules/flags/flag-change.bus.js';
import { ScheduledChangesService } from '../src/modules/flags/scheduled-changes.service.js';
import { connectAsApp, unique } from './helpers/app-role.js';
import { startSession } from './helpers/api-session.js';
import type { ApiSession } from './helpers/api-session.js';

let s: ApiSession;
let projectKey: string;
let flagKey: string;
let events: FlagChange[];

beforeAll(async () => {
  // A long interval: the background timer never races the ticks these tests run by hand.
  s = await startSession({ SCHEDULER_INTERVAL_SECONDS: '3600' });
  s.t.app.get(FlagChangeBus).changes$.subscribe((change) => events.push(change));
});

beforeEach(async () => {
  events = [];
  ({ key: projectKey } = await s.newProject());
  flagKey = `flag-${unique()}`;
  await s.t.http
    .post(`/api/v1/projects/${projectKey}/flags`)
    .set(s.as(s.adminToken))
    .send({ key: flagKey, name: 'Test flag', type: 'boolean' })
    .expect(201);
  events = [];
});

afterAll(async () => {
  await s.t.close();
});

const base = (environment = 'dev') =>
  `/api/v1/projects/${projectKey}/flags/${flagKey}/environments/${environment}`;
const inFuture = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const schedule = (body: object, token = s.adminToken, environment = 'dev') =>
  s.t.http
    .post(`${base(environment)}/schedule`)
    .set(s.as(token))
    .send(body);
const list = (token = s.adminToken) => s.t.http.get(`${base()}/schedule`).set(s.as(token));
/** The dev state straight from the database: revision, enabled, rollout, kill switch. */
async function devState() {
  const [row] = await s.t.dataSource.query(
    `SELECT fe.revision, fe.enabled, fe.rollout_percentage AS rollout, fe.kill_switch AS kill
     FROM flag_environments fe
     JOIN flags f ON f.id = fe.flag_id
     JOIN projects p ON p.id = f.project_id
     JOIN environments e ON e.id = fe.environment_id
     WHERE p.key = $1 AND f.key = $2 AND e.key = 'dev'`,
    [projectKey, flagKey],
  );
  return row as { revision: number; enabled: boolean; rollout: number; kill: boolean };
}

async function auditActions(): Promise<
  {
    action: string;
    actor_email: string;
    after: Record<string, unknown> | null;
    before: Record<string, unknown> | null;
  }[]
> {
  return s.t.dataSource.query(
    `SELECT a.action, a.actor_email, a.after, a.before FROM audit_events a
     JOIN projects p ON p.id = a.project_id WHERE p.key = $1 AND a.flag_key = $2
     ORDER BY a.created_at, a.id`,
    [projectKey, flagKey],
  );
}

/** Moves a planned change into the past without waiting. The application role may update this table. */
const makeDue = (id: string, ago = '1 second') =>
  s.t.dataSource.query(`UPDATE scheduled_changes SET run_at = now() - $2::interval WHERE id = $1`, [
    id,
    ago,
  ]);
const runDue = () => s.t.app.get(ScheduledChangesService).runDue();
const rowOf = async (id: string) =>
  (await s.t.dataSource.query('SELECT * FROM scheduled_changes WHERE id = $1', [id]))[0] as {
    status: string;
    failure_reason: string | null;
    finished_at: Date | null;
  };

describe('POST .../schedule', () => {
  it('plans a change, audits it and announces it without a revision', async () => {
    const runAt = inFuture(120);
    const response = await schedule({ runAt, enabled: true, rolloutPercentage: 25 }).expect(201);

    expect(response.body).toMatchObject({
      status: 'pending',
      enabled: true,
      rolloutPercentage: 25,
      createdByEmail: s.admin.email,
      failureReason: null,
    });
    expect(new Date(response.body.runAt).toISOString()).toBe(runAt);
    expect(await devState()).toMatchObject({ revision: 1, enabled: false }); // nothing applied yet
    const [event] = (await auditActions()).slice(-1);
    expect(event).toMatchObject({ action: 'flag.change.scheduled', actor_email: s.admin.email });
    expect(event!.after).toMatchObject({ scheduledChangeId: response.body.id, enabled: true });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ flagKey, environmentKey: 'dev' });
    expect(events[0]).not.toHaveProperty('revision');
  });

  it.each([
    ['a time in the past', () => ({ runAt: inFuture(-5), enabled: true })],
    [
      'a time under a minute ahead',
      () => ({ runAt: new Date(Date.now() + 30_000).toISOString(), enabled: true }),
    ],
    ['a time over a year ahead', () => ({ runAt: inFuture(60 * 24 * 366), enabled: true })],
    ['a date without an offset', () => ({ runAt: '2099-01-01T10:00:00', enabled: true })],
    ['a date that is not a date', () => ({ runAt: 'tomorrow', enabled: true })],
    ['no change at all', () => ({ runAt: inFuture(120) })],
    ['a rollout above 100', () => ({ runAt: inFuture(120), rolloutPercentage: 101 })],
    ['an unknown field', () => ({ runAt: inFuture(120), enabled: true, rules: [] })],
  ])('rejects %s', async (_label, body) => {
    await schedule(body()).expect(400);
    expect((await list()).body).toEqual([]);
  });

  it('allows at most 20 pending changes per environment, but not per flag', async () => {
    for (let i = 0; i < 20; i++) {
      await schedule({ runAt: inFuture(120 + i), enabled: i % 2 === 0 }).expect(201);
    }
    await schedule({ runAt: inFuture(500), enabled: true }).expect(409);
    await schedule({ runAt: inFuture(500), enabled: true }, s.adminToken, 'staging').expect(201);
  });

  it('answers 404 for an unknown flag or environment and 409 for an archived flag', async () => {
    await schedule({ runAt: inFuture(120), enabled: true }, s.adminToken, 'moon').expect(404);
    await s.t.http
      .post(`/api/v1/projects/${projectKey}/flags/ghost/environments/dev/schedule`)
      .set(s.as(s.adminToken))
      .send({ runAt: inFuture(120), enabled: true })
      .expect(404);
    await s.t.http
      .patch(`/api/v1/projects/${projectKey}/flags/${flagKey}`)
      .set(s.as(s.adminToken))
      .send({ archived: true })
      .expect(200);
    await schedule({ runAt: inFuture(120), enabled: true }).expect(409);
  });

  it('is forbidden for a viewer and unauthorised without a token', async () => {
    await schedule({ runAt: inFuture(120), enabled: true }, s.viewerToken).expect(403);
    await s.t.http.post(`${base()}/schedule`).send({}).expect(401);
  });
});

describe('GET .../schedule', () => {
  it('lists pending changes soonest first, then finished ones, and lets a viewer read', async () => {
    const later = await schedule({ runAt: inFuture(300), enabled: true }).expect(201);
    const sooner = await schedule({ runAt: inFuture(100), rolloutPercentage: 5 }).expect(201);
    const cancelled = await schedule({ runAt: inFuture(200), enabled: false }).expect(201);
    await s.t.http
      .delete(`${base()}/schedule/${cancelled.body.id}`)
      .set(s.as(s.adminToken))
      .expect(204);

    const asViewer = await list(s.viewerToken).expect(200);

    expect(asViewer.body.map((c: { id: string }) => c.id)).toEqual([
      sooner.body.id,
      later.body.id,
      cancelled.body.id,
    ]);
    expect(asViewer.body[2].status).toBe('cancelled');
  });

  it('still lists an archived flag’s schedule', async () => {
    await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await s.t.http
      .patch(`/api/v1/projects/${projectKey}/flags/${flagKey}`)
      .set(s.as(s.adminToken))
      .send({ archived: true })
      .expect(200);
    expect((await list().expect(200)).body).toHaveLength(1);
  });
});

describe('DELETE .../schedule/:id', () => {
  it('cancels a pending change, audits it, and the change never fires', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    events = [];

    await s.t.http
      .delete(`${base()}/schedule/${planned.body.id}`)
      .set(s.as(s.adminToken))
      .expect(204);
    await makeDue(planned.body.id);
    await runDue();

    expect((await rowOf(planned.body.id)).status).toBe('cancelled');
    expect(await devState()).toMatchObject({ revision: 1, enabled: false });
    const [event] = (await auditActions()).slice(-1);
    expect(event).toMatchObject({ action: 'flag.change.cancelled', actor_email: s.admin.email });
    expect(event!.before).toMatchObject({ scheduledChangeId: planned.body.id });
    expect(events).toHaveLength(1);
  });

  it('answers 409 for a change that already ran or was cancelled, 404 for an unknown one, 400 for a bad id', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await s.t.http
      .delete(`${base()}/schedule/${planned.body.id}`)
      .set(s.as(s.adminToken))
      .expect(204);
    await s.t.http
      .delete(`${base()}/schedule/${planned.body.id}`)
      .set(s.as(s.adminToken))
      .expect(409);
    await s.t.http
      .delete(`${base()}/schedule/00000000-0000-4000-8000-000000000000`)
      .set(s.as(s.adminToken))
      .expect(404);
    await s.t.http.delete(`${base()}/schedule/not-a-uuid`).set(s.as(s.adminToken)).expect(400);
  });

  it('does not reach a change that belongs to another environment', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await s.t.http
      .delete(`${base('staging')}/schedule/${planned.body.id}`)
      .set(s.as(s.adminToken))
      .expect(404);
  });

  it('is forbidden for a viewer', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await s.t.http
      .delete(`${base()}/schedule/${planned.body.id}`)
      .set(s.as(s.viewerToken))
      .expect(403);
  });
});

describe('the scheduler', () => {
  it('applies a due change through the normal path as the system actor, and tells the live streams', async () => {
    const planned = await schedule({
      runAt: inFuture(120),
      enabled: true,
      rolloutPercentage: 40,
    }).expect(201);
    await makeDue(planned.body.id);
    events = [];

    expect(await runDue()).toBe(1);

    expect(await devState()).toMatchObject({ revision: 2, enabled: true, rollout: 40 });
    const row = await rowOf(planned.body.id);
    expect(row).toMatchObject({ status: 'applied', failure_reason: null });
    expect(row.finished_at).not.toBeNull();
    const [fired] = (await auditActions()).slice(-1);
    expect(fired).toMatchObject({
      action: 'flag.environment.updated',
      actor_email: 'scheduler@system',
      before: { enabled: false, rolloutPercentage: 0 },
      after: {
        enabled: true,
        rolloutPercentage: 40,
        scheduledChangeId: planned.body.id,
        scheduledBy: s.admin.email,
      },
    });
    expect(events).toEqual([
      expect.objectContaining({ flagKey, environmentKey: 'dev', revision: 2 }),
    ]);
  });

  it('leaves a change that is not due yet alone', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    expect(await runDue()).toBe(0);
    expect((await rowOf(planned.body.id)).status).toBe('pending');
    expect(await devState()).toMatchObject({ revision: 1 });
  });

  it('runs a change that came due while the API was down, as soon as it looks again', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await makeDue(planned.body.id, '3 hours');
    await runDue();
    expect((await rowOf(planned.body.id)).status).toBe('applied');
  });

  it('applies two due changes for one environment in order, each as its own revision', async () => {
    const first = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    const second = await schedule({ runAt: inFuture(130), rolloutPercentage: 80 }).expect(201);
    await makeDue(first.body.id, '2 minutes');
    await makeDue(second.body.id, '1 minute');

    expect(await runDue()).toBe(2);

    expect(await devState()).toMatchObject({ revision: 3, enabled: true, rollout: 80 });
  });

  it('never overrides the kill switch: the change fails with a reason and the state is untouched', async () => {
    await s.t.http
      .post(`${base()}/kill-switch`)
      .set(s.as(s.adminToken))
      .send({ revision: 1, reason: 'incident' })
      .expect(200);
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await makeDue(planned.body.id);

    await runDue();

    expect(await devState()).toMatchObject({ revision: 2, enabled: false, kill: true });
    expect(await rowOf(planned.body.id)).toMatchObject({
      status: 'failed',
      failure_reason: expect.stringMatching(/kill switch/),
    });
    const [failed] = (await auditActions()).slice(-1);
    expect(failed).toMatchObject({ action: 'flag.change.failed', actor_email: 'scheduler@system' });
    expect(failed!.after).toMatchObject({ scheduledChangeId: planned.body.id });
  });

  it('marks a change failed when the flag was archived meanwhile', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await s.t.http
      .patch(`/api/v1/projects/${projectKey}/flags/${flagKey}`)
      .set(s.as(s.adminToken))
      .send({ archived: true })
      .expect(200);
    await makeDue(planned.body.id);

    await runDue();

    expect(await rowOf(planned.body.id)).toMatchObject({
      status: 'failed',
      failure_reason: expect.stringMatching(/archived/),
    });
    expect(await devState()).toMatchObject({ revision: 1, enabled: false });
  });

  it('ends a change that asks for what is already there as applied, without a new revision', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: false }).expect(201);
    await makeDue(planned.body.id);
    await runDue();
    expect((await rowOf(planned.body.id)).status).toBe('applied');
    expect(await devState()).toMatchObject({ revision: 1 });
  });

  it('applies a change once when two passes run at the same moment', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await makeDue(planned.body.id);

    await Promise.all([runDue(), runDue()]);

    expect(await devState()).toMatchObject({ revision: 2 });
    const fired = (await auditActions()).filter((e) => e.action === 'flag.environment.updated');
    expect(fired).toHaveLength(1);
  });

  it('makes a person editing the same moment retry with a 409 instead of losing either change', async () => {
    const planned = await schedule({ runAt: inFuture(120), enabled: true }).expect(201);
    await makeDue(planned.body.id);
    await runDue(); // revision is now 2

    await s.t.http
      .patch(base())
      .set(s.as(s.adminToken))
      .send({ revision: 1, rolloutPercentage: 10 })
      .expect(409);
  });
});

describe('pending schedules on the flag views', () => {
  const flagUrl = () => `/api/v1/projects/${projectKey}/flags/${flagKey}`;

  it('counts waiting changes per environment and names the soonest, on the flag and in the list', async () => {
    const soon = inFuture(100);
    await schedule({ runAt: inFuture(300), enabled: true }).expect(201);
    await schedule({ runAt: soon, rolloutPercentage: 5 }).expect(201);
    await schedule({ runAt: inFuture(200), enabled: true }, s.adminToken, 'prod').expect(201);

    const one = await s.t.http.get(flagUrl()).set(s.as(s.viewerToken)).expect(200);
    const many = await s.t.http
      .get(`/api/v1/projects/${projectKey}/flags`)
      .set(s.as(s.viewerToken))
      .expect(200);

    for (const view of [one.body, many.body[0]]) {
      expect(view.pendingSchedules).toEqual([
        { environment: 'dev', count: 2, nextRunAt: soon },
        { environment: 'prod', count: 1, nextRunAt: expect.any(String) },
      ]);
    }
  });

  it('stops counting a change once it was cancelled or has run', async () => {
    const cancelled = await schedule({ runAt: inFuture(100), enabled: true }).expect(201);
    const ran = await schedule({ runAt: inFuture(110), enabled: true }).expect(201);
    await s.t.http
      .delete(`${base()}/schedule/${cancelled.body.id}`)
      .set(s.as(s.adminToken))
      .expect(204);
    await makeDue(ran.body.id);
    await runDue();

    const view = await s.t.http.get(flagUrl()).set(s.as(s.adminToken)).expect(200);

    expect(view.body.pendingSchedules).toEqual([]);
  });
});

describe('permissions', () => {
  it('give the application role no way to delete or rewrite history of schedules', async () => {
    const app = await connectAsApp();
    try {
      await expect(app.query('DELETE FROM scheduled_changes')).rejects.toThrow('permission denied');
      await expect(app.query('TRUNCATE scheduled_changes')).rejects.toThrow('permission denied');
    } finally {
      await app.end();
    }
  });
});
