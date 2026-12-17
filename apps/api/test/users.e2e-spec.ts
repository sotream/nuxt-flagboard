import { Role } from '../src/common/enums/role.enum.js';
import { unique } from './helpers/app-role.js';
import { createTestApp, createUser, refreshCookieOf, WEB_ORIGIN } from './helpers/test-app.js';
import type { TestApp, TestUser } from './helpers/test-app.js';

let t: TestApp;
let admin: TestUser;
let adminToken: string;
let viewerToken: string;

async function signIn(user: TestUser): Promise<string> {
  const response = await t.http
    .post('/api/v1/auth/login')
    .set('Origin', WEB_ORIGIN)
    .send({ email: user.email, password: user.password })
    .expect(200);
  return response.body.accessToken;
}

beforeAll(async () => {
  t = await createTestApp({ env: { LOGIN_RATE_LIMIT_PER_MINUTE: '1000' } });
  admin = await createUser(t.dataSource, Role.Admin);
  adminToken = await signIn(admin);
  viewerToken = await signIn(await createUser(t.dataSource, Role.Viewer));
});

afterAll(async () => {
  await t.close();
});

const create = (token: string | undefined, body: object) => {
  const request = t.http.post('/api/v1/users').send(body);
  return token ? request.set('Authorization', `Bearer ${token}`) : request;
};

const newEmail = () => `new-${unique()}@example.com`;

describe('POST /api/v1/users', () => {
  it('lets an admin create a viewer who can then sign in', async () => {
    const email = newEmail();
    const response = await create(adminToken, { email, password: 'a-long-password-123' }).expect(
      201,
    );

    expect(response.body).toMatchObject({ email, role: 'viewer' });
    expect(response.body).not.toHaveProperty('passwordHash');
    expect(JSON.stringify(response.body)).not.toContain('a-long-password-123');
    await t.http
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email, password: 'a-long-password-123' })
      .expect(200);
  });

  it('stores a hash, never the password', async () => {
    const email = newEmail();
    await create(adminToken, { email, password: 'a-long-password-123' }).expect(201);

    const [row] = await t.dataSource.query('SELECT password_hash FROM users WHERE email = $1', [
      email,
    ]);
    expect(row.password_hash).toMatch(/^\$2[aby]\$/);
    expect(row.password_hash).not.toContain('a-long-password-123');
  });

  it('stores the email in lower case and rejects a duplicate in any case', async () => {
    const email = newEmail();
    await create(adminToken, {
      email: email.toUpperCase(),
      password: 'a-long-password-123',
    }).expect(201);

    const [row] = await t.dataSource.query('SELECT email FROM users WHERE email = $1', [email]);
    expect(row.email).toBe(email);
    await create(adminToken, { email, password: 'a-long-password-123' }).expect(409);
  });

  it('is forbidden for a viewer and unauthorised without a token', async () => {
    const body = { email: newEmail(), password: 'a-long-password-123' };
    await create(viewerToken, body).expect(403);
    await create(undefined, body).expect(401);
  });

  it('never accepts a role from the request body', async () => {
    await create(adminToken, {
      email: newEmail(),
      password: 'a-long-password-123',
      role: 'admin',
    }).expect(400);
  });

  it.each([
    ['a password shorter than 12 characters', { password: 'short-pw-1' }],
    ['a password longer than 72 bytes', { password: 'a'.repeat(73) }],
    ['a malformed email', { email: 'not-an-email', password: 'a-long-password-123' }],
    [
      'an email over 254 characters',
      { email: `${'a'.repeat(250)}@example.com`, password: 'a-long-password-123' },
    ],
  ])('rejects %s', async (_label, overrides) => {
    const valid: Record<string, string> = { email: newEmail(), password: 'a-long-password-123' };
    await create(adminToken, { ...valid, ...overrides }).expect(400);
  });
});

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

/** An admin and a viewer made for one test, so tests never depend on how many admins other files left behind. */
async function freshAdmin(): Promise<{ user: TestUser; token: string }> {
  const user = await createUser(t.dataSource, Role.Admin);
  return { user, token: await signIn(user) };
}

const accountEvents = async (email: string) => {
  const rows = await t.dataSource.query(
    "SELECT action, actor_email, project_id, before, after FROM audit_events WHERE project_id IS NULL AND (after->>'email' = $1 OR before->>'email' = $1) ORDER BY created_at, id",
    [email],
  );
  return rows as {
    action: string;
    actor_email: string;
    project_id: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }[];
};

/** Leaves exactly one admin (`keep`) so the last-admin rule can be reached; restores the others afterwards. */
async function withOnlyAdmin<T>(keep: string, run: () => Promise<T>): Promise<T> {
  const others: { id: string }[] = await t.dataSource.query(
    "UPDATE users SET role = 'viewer' WHERE role = 'admin' AND id <> $1 RETURNING id",
    [keep],
  );
  try {
    return await run();
  } finally {
    await t.dataSource.query("UPDATE users SET role = 'admin' WHERE id = ANY($1)", [
      others.map((row) => row.id),
    ]);
  }
}

describe('GET /api/v1/users', () => {
  it('lists users ordered by email without password hashes', async () => {
    const created = await createUser(t.dataSource, Role.Viewer);

    const response = await t.http.get('/api/v1/users?limit=100').set(as(adminToken)).expect(200);

    const emails = response.body.items.map((u: { email: string }) => u.email);
    expect(emails).toEqual([...emails].sort());
    expect(JSON.stringify(response.body)).not.toMatch(/passwordHash|password_hash|\$2[aby]\$/);
    expect(response.body.items[0]).toEqual(
      expect.objectContaining({ id: expect.any(String), role: expect.any(String) }),
    );
    expect(created.email).toBeDefined();
  });

  it('pages with a cursor and visits every user exactly once', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const page = await t.http.get(`/api/v1/users${query}`).set(as(adminToken)).expect(200);
      seen.push(...page.body.items.map((u: { id: string }) => u.id));
      cursor = page.body.nextCursor;
    } while (cursor);

    const [{ count }] = await t.dataSource.query('SELECT count(*)::int AS count FROM users');
    expect(seen).toHaveLength(count);
    expect(new Set(seen).size).toBe(count);
  });

  it('rejects an unknown cursor and an oversized page', async () => {
    await t.http
      .get('/api/v1/users?cursor=00000000-0000-4000-8000-000000000000')
      .set(as(adminToken))
      .expect(400);
    await t.http.get('/api/v1/users?limit=101').set(as(adminToken)).expect(400);
  });

  it('is forbidden for a viewer and unauthorised without a token', async () => {
    await t.http.get('/api/v1/users').set(as(viewerToken)).expect(403);
    await t.http.get('/api/v1/users').expect(401);
  });
});

describe('PATCH /api/v1/users/:id', () => {
  it('promotes and demotes, and the next sign-in carries the new role', async () => {
    const target = await createUser(t.dataSource, Role.Viewer);

    const promoted = await t.http
      .patch(`/api/v1/users/${target.id}`)
      .set(as(adminToken))
      .send({ role: 'admin' })
      .expect(200);
    expect(promoted.body).toMatchObject({ id: target.id, role: 'admin' });
    expect(promoted.body).not.toHaveProperty('passwordHash');
    const signedIn = await t.http
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: target.email, password: target.password })
      .expect(200);
    expect(signedIn.body.user.role).toBe('admin');

    await t.http
      .patch(`/api/v1/users/${target.id}`)
      .set(as(adminToken))
      .send({ role: 'viewer' })
      .expect(200);
  });

  it('writes a global audit event with the old and the new role', async () => {
    const target = await createUser(t.dataSource, Role.Viewer);
    await t.http
      .patch(`/api/v1/users/${target.id}`)
      .set(as(adminToken))
      .send({ role: 'admin' })
      .expect(200);

    const [event] = await accountEvents(target.email);
    expect(event).toMatchObject({
      action: 'user.role_changed',
      actor_email: admin.email,
      project_id: null,
      before: { userId: target.id, role: 'viewer' },
      after: { userId: target.id, role: 'admin' },
    });
  });

  it('does nothing and writes nothing when the role is already that one', async () => {
    const target = await createUser(t.dataSource, Role.Viewer);
    await t.http
      .patch(`/api/v1/users/${target.id}`)
      .set(as(adminToken))
      .send({ role: 'viewer' })
      .expect(200);

    expect(await accountEvents(target.email)).toEqual([]);
  });

  it('refuses to change your own role, even when another admin exists', async () => {
    const { user, token } = await freshAdmin();
    const response = await t.http
      .patch(`/api/v1/users/${user.id}`)
      .set(as(token))
      .send({ role: 'viewer' })
      .expect(400);
    expect(response.body.detail).toMatch(/own role/);
    const [row] = await t.dataSource.query('SELECT role FROM users WHERE id = $1', [user.id]);
    expect(row.role).toBe('admin');
  });

  it('refuses to demote the last admin', async () => {
    const { user: lastAdmin } = await freshAdmin();
    const { user: caller, token } = await freshAdmin();
    await withOnlyAdmin(lastAdmin.id, async () => {
      // `caller` was demoted by the helper, but its token still says admin: the rule must hold in the database.
      const response = await t.http
        .patch(`/api/v1/users/${lastAdmin.id}`)
        .set(as(token))
        .send({ role: 'viewer' })
        .expect(409);
      expect(response.body.detail).toMatch(/last admin/);
    });
    expect(caller.id).toBeDefined();
  });

  it('lets only one of two admins who demote each other at once succeed', async () => {
    const a = await freshAdmin();
    const b = await freshAdmin();
    await withOnlyAdmin(a.user.id, async () => {
      await t.dataSource.query("UPDATE users SET role = 'admin' WHERE id = $1", [b.user.id]);
      const results = await Promise.all([
        t.http.patch(`/api/v1/users/${b.user.id}`).set(as(a.token)).send({ role: 'viewer' }),
        t.http.patch(`/api/v1/users/${a.user.id}`).set(as(b.token)).send({ role: 'viewer' }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const [{ count }] = await t.dataSource.query(
        "SELECT count(*)::int AS count FROM users WHERE role = 'admin'",
      );
      expect(count).toBe(1);
    });
  });

  it('answers 404 for an unknown user and 400 for a malformed id or role', async () => {
    const patch = (id: string, body: object) =>
      t.http.patch(`/api/v1/users/${id}`).set(as(adminToken)).send(body);
    await patch('00000000-0000-4000-8000-000000000000', { role: 'viewer' }).expect(404);
    await patch('not-a-uuid', { role: 'viewer' }).expect(400);
    await patch(admin.id, { role: 'owner' }).expect(400);
    await patch(admin.id, {}).expect(400);
  });

  it('is forbidden for a viewer', async () => {
    const target = await createUser(t.dataSource, Role.Viewer);
    await t.http
      .patch(`/api/v1/users/${target.id}`)
      .set(as(viewerToken))
      .send({ role: 'admin' })
      .expect(403);
  });
});

describe('DELETE /api/v1/users/:id', () => {
  it('removes the user, ends their sessions and keeps their audit rows readable', async () => {
    const target = await createUser(t.dataSource, Role.Viewer);
    const login = await t.http
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: target.email, password: target.password })
      .expect(200);
    const cookie = refreshCookieOf(login) ?? '';

    await t.http.delete(`/api/v1/users/${target.id}`).set(as(adminToken)).expect(204);

    const refreshed = await t.http
      .post('/api/v1/auth/refresh')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', cookie);
    expect(refreshed.status).toBe(401);
    await t.http
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: target.email, password: target.password })
      .expect(401);
    const [event] = await accountEvents(target.email);
    expect(event).toMatchObject({
      action: 'user.deleted',
      actor_email: admin.email,
      project_id: null,
      before: { userId: target.id, email: target.email, role: 'viewer' },
      after: null,
    });
  });

  it('keeps the audit rows the removed user wrote', async () => {
    const { user, token } = await freshAdmin();
    const project = await t.http
      .post('/api/v1/projects')
      .set(as(token))
      .send({ key: `del-${unique()}`, name: 'Written by a soon removed admin' })
      .expect(201);

    await t.http.delete(`/api/v1/users/${user.id}`).set(as(adminToken)).expect(204);

    const events = await t.http
      .get(`/api/v1/projects/${project.body.key}/audit`)
      .set(as(adminToken))
      .expect(200);
    expect(events.body.items[0]).toMatchObject({ actorEmail: user.email, actorId: user.id });
  });

  it('refuses to remove yourself', async () => {
    const { user, token } = await freshAdmin();
    const response = await t.http.delete(`/api/v1/users/${user.id}`).set(as(token)).expect(400);
    expect(response.body.detail).toMatch(/own account/);
    expect(await t.dataSource.query('SELECT 1 FROM users WHERE id = $1', [user.id])).toHaveLength(
      1,
    );
  });

  it('refuses to remove the last admin', async () => {
    const { user: lastAdmin } = await freshAdmin();
    const { token } = await freshAdmin();
    await withOnlyAdmin(lastAdmin.id, async () => {
      const response = await t.http
        .delete(`/api/v1/users/${lastAdmin.id}`)
        .set(as(token))
        .expect(409);
      expect(response.body.detail).toMatch(/last admin/);
    });
    expect(
      await t.dataSource.query('SELECT 1 FROM users WHERE id = $1', [lastAdmin.id]),
    ).toHaveLength(1);
  });

  it('removes an admin while another admin remains', async () => {
    const { user } = await freshAdmin();
    await t.http.delete(`/api/v1/users/${user.id}`).set(as(adminToken)).expect(204);
  });

  it('answers 404 for an unknown user and 400 for a malformed id', async () => {
    await t.http
      .delete('/api/v1/users/00000000-0000-4000-8000-000000000000')
      .set(as(adminToken))
      .expect(404);
    await t.http.delete('/api/v1/users/not-a-uuid').set(as(adminToken)).expect(400);
  });

  it('is forbidden for a viewer and unauthorised without a token', async () => {
    const target = await createUser(t.dataSource, Role.Viewer);
    await t.http.delete(`/api/v1/users/${target.id}`).set(as(viewerToken)).expect(403);
    await t.http.delete(`/api/v1/users/${target.id}`).expect(401);
  });
});

describe('account audit', () => {
  it('records a created user as a global event written by the admin', async () => {
    const email = newEmail();
    const response = await create(adminToken, { email, password: 'a-long-password-123' }).expect(
      201,
    );

    const [event] = await accountEvents(email);
    expect(event).toMatchObject({
      action: 'user.created',
      actor_email: admin.email,
      project_id: null,
      after: { userId: response.body.id, email, role: 'viewer' },
    });
    expect(JSON.stringify(event)).not.toMatch(/password|\$2[aby]\$/i);
  });

  it('lists global events for admins newest first and not in any project feed', async () => {
    const email = newEmail();
    await create(adminToken, { email, password: 'a-long-password-123' }).expect(201);

    const response = await t.http.get('/api/v1/audit?limit=100').set(as(adminToken)).expect(200);
    expect(response.body.items[0]).toMatchObject({ action: expect.stringMatching(/^user\./) });
    expect(
      response.body.items.some(
        (e: { after: { email?: string } | null }) => e.after?.email === email,
      ),
    ).toBe(true);
    const project = await t.http
      .post('/api/v1/projects')
      .set(as(adminToken))
      .send({ key: `acc-${unique()}`, name: 'No user events here' })
      .expect(201);
    const projectFeed = await t.http
      .get(`/api/v1/projects/${project.body.key}/audit`)
      .set(as(adminToken))
      .expect(200);
    expect(projectFeed.body.items.map((e: { action: string }) => e.action)).toEqual([
      'project.created',
    ]);
  });

  it('pages and rejects a cursor from a project feed', async () => {
    const first = await t.http.get('/api/v1/audit?limit=1').set(as(adminToken)).expect(200);
    expect(first.body.items).toHaveLength(1);
    const projectEvent: { id: string }[] = await t.dataSource.query(
      'SELECT id FROM audit_events WHERE project_id IS NOT NULL LIMIT 1',
    );
    if (projectEvent[0]) {
      await t.http
        .get(`/api/v1/audit?cursor=${projectEvent[0].id}`)
        .set(as(adminToken))
        .expect(400);
    }
  });

  it('is admin only', async () => {
    await t.http.get('/api/v1/audit').set(as(viewerToken)).expect(403);
    await t.http.get('/api/v1/audit').expect(401);
  });
});
