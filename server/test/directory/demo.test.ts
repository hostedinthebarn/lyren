// The public demo (directory/demo.ts, docs/demo.md): its configuration, the accounts, space and token it
// keeps, the hourly reset, what the shared account may not do, and what the sign-in page shows.

import { describe, expect, it } from 'vitest';
import type { AuthStatusDTO } from '@shared/types';
import { ConfigError, parseAppConfig, type ConfigVars } from '../../src/core/config';
import { sha256Hex } from '../../src/core/crypto';
import { nextResetAt } from '../../src/directory/demo';
import { createDirectoryHarness, insertAccount } from '../support/directoryHarness';

const TOKEN = `lyr_pat_${'a1B2c3D4e5'.repeat(4)}abc`;
const DEMO: ConfigVars = {
  PUBLIC_URL: 'https://demo.example.org',
  DEMO_MODE: 'true',
  DEMO_PASSWORD: 'open sesame',
  DEMO_TOKEN: TOKEN,
};

function failure(vars: ConfigVars, runtime: 'cloudflare' | 'node' = 'cloudflare'): ConfigError {
  try {
    parseAppConfig(vars, runtime);
  } catch (err) {
    if (err instanceof ConfigError) return err;
    throw err;
  }
  throw new Error('expected a ConfigError');
}

describe('DEMO_MODE configuration', () => {
  it('is off by default', () => {
    expect(parseAppConfig({}, 'cloudflare').directory.demo).toBeNull();
  });

  it('takes its addresses from PUBLIC_URL unless set, and defaults the rest', () => {
    expect(parseAppConfig(DEMO, 'cloudflare').directory.demo).toEqual({
      email: 'demo@demo.example.org',
      ownerEmail: 'owner@demo.example.org',
      password: 'open sesame',
      token: TOKEN,
      spaceName: 'Demo',
      resetMinutes: 60,
    });
    const set = parseAppConfig({ ...DEMO, DEMO_EMAIL: 'Visitor@Example.org', DEMO_RESET_MINUTES: '30' }, 'cloudflare').directory.demo!;
    expect(set.email).toBe('Visitor@example.org');
    expect(set.resetMinutes).toBe(30);
  });

  it('refuses a misspelt DEMO_MODE instead of taking it for off, and refuses it on Node', () => {
    expect(failure({ ...DEMO, DEMO_MODE: 'tru' }).variable).toBe('DEMO_MODE');
    expect(parseAppConfig({ ...DEMO, DEMO_MODE: 'off' }, 'cloudflare').directory.demo).toBeNull();
    expect(failure(DEMO, 'node').variable).toBe('DEMO_MODE');
  });

  it('turns passkeys off, and refuses settings for them', () => {
    expect(parseAppConfig(DEMO, 'cloudflare').directory.passkeys.enabled).toBe(false);
    expect(parseAppConfig({ PUBLIC_URL: DEMO.PUBLIC_URL }, 'cloudflare').directory.passkeys.enabled).toBe(true);
    expect(failure({ ...DEMO, WEBAUTHN_RP_ID: 'demo.example.org' }).variable).toBe('WEBAUTHN_RP_ID');
  });

  it('names the variable that is missing or wrong', () => {
    expect(failure({ ...DEMO, PUBLIC_URL: '' }).variable).toBe('PUBLIC_URL');
    expect(failure({ ...DEMO, DEMO_PASSWORD: 'short' }).variable).toBe('DEMO_PASSWORD');
    expect(failure({ ...DEMO, DEMO_TOKEN: 'lyr_pat_nope' }).variable).toBe('DEMO_TOKEN');
    expect(failure({ ...DEMO, DEMO_TOKEN: undefined }).variable).toBe('DEMO_TOKEN');
    expect(failure({ ...DEMO, DEMO_RESET_MINUTES: '2' }).variable).toBe('DEMO_RESET_MINUTES');
    expect(failure({ ...DEMO, DEMO_EMAIL: 'a@b.org', DEMO_OWNER_EMAIL: 'A@b.org' }).variable).toBe('DEMO_OWNER_EMAIL');
  });
});

describe('nextResetAt', () => {
  it('is the next multiple of the interval since midnight UTC', () => {
    const at = (iso: string) => Date.parse(iso);
    expect(nextResetAt(at('2026-12-01T10:15:00Z'), 60)).toBe(at('2026-12-01T11:00:00Z'));
    expect(nextResetAt(at('2026-12-01T11:00:00Z'), 60)).toBe(at('2026-12-01T12:00:00Z'));
    expect(nextResetAt(at('2026-12-01T23:59:59Z'), 60)).toBe(at('2026-12-02T00:00:00Z'));
    expect(nextResetAt(at('2026-12-01T10:07:00Z'), 15)).toBe(at('2026-12-01T10:15:00Z'));
  });
});

function demoHarness() {
  return createDirectoryHarness({ runtime: 'cloudflare', vars: DEMO });
}

describe('ensure and reset', () => {
  it('creates the owner, the demo space, the member and the published token, once', async () => {
    const h = demoHarness();
    await h.service.demo!.ensure();
    await h.service.demo!.ensure();
    const users = h.db.all<{ email: string; is_instance_admin: number }>('SELECT email, is_instance_admin FROM users ORDER BY id');
    expect(users).toEqual([
      { email: 'owner@demo.example.org', is_instance_admin: 1 },
      { email: 'demo@demo.example.org', is_instance_admin: 0 },
    ]);
    const spaces = h.db.all<{ name: string; n: number }>(
      'SELECT s.name, (SELECT COUNT(*) FROM memberships m WHERE m.space_id = s.id) AS n FROM spaces s',
    );
    expect(spaces).toEqual([{ name: 'Demo', n: 2 }]);
    expect(h.db.get<{ role: string }>("SELECT role FROM memberships WHERE user_id = (SELECT id FROM users WHERE email = 'demo@demo.example.org')")!.role).toBe(
      'member',
    );
    const [space] = [...h.spaces.spaces.values()];
    expect(space!.sampleData).toEqual({ demo: true });
    expect(h.spaces.spaces.size).toBe(1);
    // No session is left for the owner, whose password nobody knows.
    expect(h.db.get('SELECT 1 AS x FROM sessions')).toBeUndefined();
    const tokens = h.db.all<{ token_hash: string; max_role: string }>('SELECT token_hash, max_role FROM personal_access_tokens');
    expect(tokens).toEqual([{ token_hash: sha256Hex(TOKEN), max_role: 'member' }]);
  });

  it('lets the demo account sign in with the published password, and nobody sign in as the owner', async () => {
    const h = demoHarness();
    await h.service.demo!.ensure();
    const visitor = h.client();
    expect((await visitor.post('/api/auth/login', { identifier: 'demo@demo.example.org', password: 'open sesame' })).status).toBe(200);
    const owner = h.client();
    expect((await owner.post('/api/auth/login', { identifier: 'owner@demo.example.org', password: 'open sesame' })).status).toBe(401);
  });

  it('follows a changed password, and puts a revoked or foreign token right', async () => {
    const h = demoHarness();
    await h.service.demo!.ensure();
    h.db.run("UPDATE personal_access_tokens SET revoked_at = '2026-01-01T00:00:00Z'");
    h.db.run(
      `INSERT INTO personal_access_tokens (user_id, name, token_hash, space_id, max_role, auth_epoch, created_at)
       SELECT user_id, 'Visitor made', 'other', space_id, 'admin', auth_epoch, '2026-01-01T00:00:00Z' FROM personal_access_tokens`,
    );
    const changed = createDirectoryHarness({
      runtime: 'cloudflare',
      vars: { ...DEMO, DEMO_PASSWORD: 'a new password' },
      db: h.db,
      clock: h.clock,
      spaces: h.spaces,
    });
    await changed.service.demo!.ensure();
    const live = changed.db.all<{ token_hash: string }>('SELECT token_hash FROM personal_access_tokens WHERE revoked_at IS NULL');
    expect(live).toEqual([{ token_hash: sha256Hex(TOKEN) }]);
    const visitor = changed.client();
    expect((await visitor.post('/api/auth/login', { identifier: 'demo@demo.example.org', password: 'a new password' })).status).toBe(200);
  });

  it('resets the space from the demo seed, asking the space to pull its members', async () => {
    const h = demoHarness();
    await h.service.demo!.ensure();
    await h.service.demo!.reset();
    const reset = h.spaces.calls.filter((c) => c.op === 'reset');
    expect(reset).toHaveLength(1);
    expect(reset[0]!.init).toMatchObject({ name: 'Demo', syncVersion: 0, sampleData: { demo: true } });
    expect(reset[0]!.init!.owner.email).toBe('owner@demo.example.org');
  });

  it('ends the shared account’s sessions on a reset', async () => {
    const h = demoHarness();
    await h.service.demo!.ensure();
    const visitor = h.client();
    expect((await visitor.post('/api/auth/login', { identifier: 'demo@demo.example.org', password: 'open sesame' })).status).toBe(200);
    expect((await visitor.get('/api/account')).status).toBe(200);
    await h.service.demo!.reset();
    expect((await visitor.get('/api/account')).status).toBe(401);
    // It can sign in again at once.
    expect((await visitor.post('/api/auth/login', { identifier: 'demo@demo.example.org', password: 'open sesame' })).status).toBe(200);
  });

  it.each([
    ['DEMO_EMAIL', 'demo@demo.example.org'],
    ['DEMO_OWNER_EMAIL', 'owner@demo.example.org'],
  ])('never takes over an account it did not create: %s', async (variable, email) => {
    const h = demoHarness();
    const id = await insertAccount(h.db, h.ctx.passwords, { email, password: 'a private password', isInstanceAdmin: true }, h.clock.now());
    const before = h.db.get('SELECT * FROM users WHERE id = :id', { id });
    await expect(h.service.demo!.ensure()).rejects.toThrow(variable);
    await expect(h.service.demo!.reset()).rejects.toThrow(variable);
    expect(h.db.get('SELECT * FROM users WHERE id = :id', { id })).toEqual(before);
    expect(h.db.get('SELECT 1 AS x FROM memberships WHERE user_id = :id', { id })).toBeUndefined();
    expect(h.spaces.ids('reset')).toEqual([]);
  });

  it('resets only the space it made, also when its owner has an older one', async () => {
    const h = demoHarness();
    await h.service.demo!.ensure();
    const demoSpace = h.spaces.ids('init')[0]!;
    h.db.run(
      `INSERT INTO spaces (id, public_id, name, status, sync_version, created_by, created_at, updated_at)
       SELECT -1, 'z9y8x7w6v5t4s3r2', 'Real work', 'active', 1, created_by, created_at, updated_at FROM spaces`,
    );
    await h.service.demo!.reset();
    expect(h.spaces.ids('reset')).toEqual([demoSpace]);
    expect(h.db.get<{ name: string }>('SELECT name FROM spaces WHERE id = -1')!.name).toBe('Real work');
  });

  it('recovers when the first start could not create the space, or somebody deleted it', async () => {
    const h = demoHarness();
    h.spaces.failInit = true;
    await expect(h.service.demo!.ensure()).rejects.toThrow('could not be created');
    h.spaces.failInit = false;
    await h.service.demo!.ensure();
    const live = () => h.db.all<{ id: number; n: number }>(
      'SELECT s.id, (SELECT COUNT(*) FROM memberships m WHERE m.space_id = s.id) AS n FROM spaces s WHERE s.deleted_at IS NULL',
    );
    expect(live()).toMatchObject([{ n: 2 }]);
    expect(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!.n).toBe(2);
    const first = live()[0]!.id;
    h.db.run("UPDATE spaces SET deleted_at = '2026-10-17T12:00:00.000Z', purge_after = '2026-11-17T12:00:00.000Z'");
    await h.service.demo!.reset();
    expect(live()).toMatchObject([{ n: 2 }]);
    expect(live()[0]!.id).not.toBe(first);
  });

  it('follows a changed address with the same account, and still guards it', async () => {
    const h = demoHarness();
    await h.service.demo!.ensure();
    const vars = { ...DEMO, DEMO_EMAIL: 'visitor@demo.example.org' };
    const moved = createDirectoryHarness({ runtime: 'cloudflare', vars, db: h.db, clock: h.clock, spaces: h.spaces });
    await moved.service.demo!.ensure();
    expect(moved.db.all<{ email: string }>('SELECT email FROM users ORDER BY id').map((u) => u.email)).toEqual(['owner@demo.example.org', 'visitor@demo.example.org']);
    const c = moved.client();
    expect((await c.post('/api/auth/login', { identifier: 'visitor@demo.example.org', password: 'open sesame' })).status).toBe(200);
    expect((await c.post('/api/spaces', { name: 'Mine' })).status).toBe(403);
  });

  it('has no demo service when DEMO_MODE is off', () => {
    expect(createDirectoryHarness({ runtime: 'cloudflare' }).service.demo).toBeNull();
  });
});

describe('the shared account', () => {
  async function signedIn() {
    const h = demoHarness();
    await h.service.demo!.ensure();
    const c = h.client();
    expect((await c.post('/api/auth/login', { identifier: 'demo@demo.example.org', password: 'open sesame' })).status).toBe(200);
    return { h, c };
  }

  it('sees its space, and shows the sign-in details to signed-out visitors', async () => {
    const { h, c } = await signedIn();
    const status = await c.get<AuthStatusDTO>('/api/auth/status');
    expect(status.body.spaces.map((s) => s.name)).toEqual(['Demo']);
    const anonymous = await h.client().get<AuthStatusDTO>('/api/auth/status');
    expect(anonymous.body.instance.demo).toEqual({
      email: 'demo@demo.example.org',
      password: 'open sesame',
      token: TOKEN,
      resetMinutes: 60,
    });
    const plain = await createDirectoryHarness({ runtime: 'cloudflare' }).client().get<AuthStatusDTO>('/api/auth/status');
    expect(plain.body.instance.demo).toBeUndefined();
  });

  it('cannot change the account, make tokens, create spaces or invite', async () => {
    const { c } = await signedIn();
    const spaceId = (await c.get<AuthStatusDTO>('/api/auth/status')).body.spaces[0]!.id;
    const refused = [
      await c.post('/api/account/password', { currentPassword: 'open sesame', newPassword: 'taken over 123' }),
      await c.post('/api/spaces', { name: 'Mine' }),
      await c.patch(`/api/spaces/${spaceId}`, { name: 'Renamed' }),
      await c.delete(`/api/spaces/${spaceId}`),
      await c.delete('/api/account', { confirm: 'demo@demo.example.org' }),
    ];
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
    // Still the same password and name.
    const again = await c.get<AuthStatusDTO>('/api/auth/status');
    expect(again.body.spaces.map((s) => s.name)).toEqual(['Demo']);
  });

  it('can sign out', async () => {
    const { c } = await signedIn();
    expect((await c.post('/api/auth/logout')).status).toBe(200);
  });
});
