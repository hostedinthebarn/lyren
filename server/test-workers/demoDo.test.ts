// The public demo in workerd (docs/demo.md): a DirectoryDO built with DEMO_MODE sets its accounts and space
// up when it starts, keeps its alarm on the clock, and each alarm resets the space and ends the shared
// account's sessions. Without DEMO_MODE the same object does none of it.

import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DirectoryDO } from '../src/runtime/cloudflare/worker';
import { DoDb } from '../src/runtime/cloudflare/doDb';
import type { Env } from '../src/runtime/cloudflare/env';
import { settle } from '../test/support/heldBody';

const TOKEN = `lyr_pat_${'a1B2c3D4e5'.repeat(4)}abc`;
const HOUR = 60 * 60_000;
const DEMO_VARS = { DEMO_MODE: 'true', DEMO_PASSWORD: 'open sesame', DEMO_TOKEN: TOKEN, DEMO_RESET_MINUTES: '60' };

const built = (state: DurableObjectState, vars: Record<string, string> = {}) =>
  new DirectoryDO(state, { ...(env as unknown as Env), ...vars });

const addSession = (db: DoDb, userId: number) => {
  const past = new Date(Date.now() - 1000).toISOString();
  const later = new Date(Date.now() + HOUR).toISOString();
  db.run(
    `INSERT INTO sessions (token_hash, user_id, auth_method, created_at, last_seen_at, expires_at, reauth_at)
     VALUES (:hash, :userId, 'password', :past, :past, :later, :past)`,
    { hash: crypto.randomUUID().replaceAll('-', '').repeat(2), userId, past, later },
  );
};

describe('a demo DirectoryDO', () => {
  it('sets itself up, keeps its alarm on the hour, and each alarm resets the space and signs the shared account out', async () => {
    await runInDurableObject(env.TEST_DB.getByName('demo-directory'), async (_instance, state) => {
      const dir = built(state, DEMO_VARS);
      await settle();
      const db = new DoDb(state.storage);
      const member = db.get<{ id: number }>("SELECT id FROM users WHERE email_key = 'demo@plan.example.com'");
      const owner = db.get<{ id: number }>("SELECT id FROM users WHERE email_key = 'owner@plan.example.com'");
      expect(member).toBeDefined();
      expect(owner).toBeDefined();
      const space = db.get<{ public_id: string; name: string }>('SELECT public_id, name FROM spaces');
      expect(space?.name).toBe('Demo');

      const first = await state.storage.getAlarm();
      expect(first).not.toBeNull();
      expect(first! % HOUR).toBe(0);
      expect(first!).toBeGreaterThan(Date.now());

      const seeded = (await env.SPACES.getByName(space!.public_id).stats())?.tasks;
      expect(seeded).toBeGreaterThan(10);

      // A visitor signed in and emptied the space.
      addSession(db, member!.id);
      addSession(db, owner!.id);
      await runInDurableObject(env.SPACES.getByName(space!.public_id), (_i, s) => {
        const spaceDb = new DoDb(s.storage);
        spaceDb.run('DELETE FROM task_links');
        spaceDb.run('DELETE FROM tasks');
      });
      expect((await env.SPACES.getByName(space!.public_id).stats())?.tasks).toBe(0);

      await dir.alarm();

      expect((await env.SPACES.getByName(space!.public_id).stats())?.tasks).toBe(seeded);
      expect(db.get('SELECT 1 AS n FROM sessions WHERE user_id = :id', { id: member!.id })).toBeUndefined();
      const next = await state.storage.getAlarm();
      expect(next! % HOUR).toBe(0);
      expect(next!).toBeGreaterThan(Date.now());
      // The token is still the one published.
      expect(db.all('SELECT 1 FROM personal_access_tokens WHERE revoked_at IS NULL')).toHaveLength(1);
    });
  });
});

describe('a demo DirectoryDO whose set-up fails', () => {
  it('answers 503 rather than serving a directory that is half set up', async () => {
    await runInDurableObject(env.TEST_DB.getByName('demo-taken'), async (_instance, state) => {
      built(state);
      await settle();
      new DoDb(state.storage).run(
        `INSERT INTO users (email, email_key, display_name, webauthn_user_id, is_instance_admin, created_at, updated_at)
         VALUES ('demo@plan.example.com', 'demo@plan.example.com', 'Somebody', 'h', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      );
      const dir = built(state, DEMO_VARS);
      await settle();
      expect((await dir.fetch(new Request('https://plan.example.com/api/auth/status'))).status).toBe(503);
      await expect(dir.tokenSpaces({ tokenHash: 'x', client: { clientIp: '', userAgent: null } })).rejects.toThrow();
    });
  });
});

describe('a DirectoryDO without DEMO_MODE', () => {
  it('creates no accounts or space, and its alarm is the usual one: soon after the start, then an hour on', async () => {
    await runInDurableObject(env.TEST_DB.getByName('plain-directory'), async (_instance, state) => {
      const started = Date.now();
      const dir = built(state);
      await settle();
      const db = new DoDb(state.storage);
      expect(db.get('SELECT 1 AS n FROM users')).toBeUndefined();
      expect(db.get('SELECT 1 AS n FROM spaces')).toBeUndefined();
      expect(db.get('SELECT 1 AS n FROM personal_access_tokens')).toBeUndefined();
      const first = await state.storage.getAlarm();
      expect(first!).toBeGreaterThanOrEqual(started + 60_000);
      expect(first!).toBeLessThan(started + 60_000 + 5000);

      await dir.alarm();
      const next = await state.storage.getAlarm();
      expect(next!).toBeGreaterThanOrEqual(started + HOUR);
      expect(next!).toBeLessThan(started + HOUR + 10_000);
      // Still nothing: no reset created or touched anything.
      expect(db.get('SELECT 1 AS n FROM users')).toBeUndefined();
      expect(db.get('SELECT 1 AS n FROM spaces')).toBeUndefined();
    });
  });
});
