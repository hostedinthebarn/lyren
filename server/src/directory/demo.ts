// The public demo (docs/demo.md): DEMO_MODE makes the directory keep one space, owned by an account nobody
// can sign in to, with a shared member account whose login is published and a published access token for
// MCP clients. An hourly reset (the directory object's alarm on Cloudflare) wipes the space and seeds it
// again, so whatever visitors did is gone within the hour.
//
// Nothing here is a secret: the password and token come from the instance configuration (DemoConfig) and
// are shown on the sign-in page. What keeps the demo harmless is what the member account cannot do
// (demoGuard) and the reset.

import type { MiddlewareHandler } from 'hono';
import type { DemoInfoDTO } from '@shared/types';
import { randomToken, sha256Hex } from '../core/crypto';
import { normalizeEmail } from '../core/email';
import type { SpaceInit } from '../core/ports';
import { forbidden } from '../http/errors';
import { addMember } from './members';
import type { DirectoryContext } from './context';
import type { DirectoryEnv } from './app';
import { verifyPasswordHash } from './passwords';
import { findSpace, type SpaceRow } from './spaces';
import { createAccount, findUserByEmailKey, type UserRow } from './users';

const OWNER_NAME = 'Demo owner';
const MEMBER_NAME = 'Demo visitor';
const TOKEN_NAME = 'Demo connector';
const SYSTEM_META = { clientIp: '', secure: true, requestId: 'demo', userAgent: null, sessionTokenHash: null, sessionCookie: null } as const;

function demoOf(ctx: DirectoryContext) {
  const demo = ctx.config.demo;
  if (!demo) throw new Error('DEMO_MODE is off');
  return demo;
}

/** What the sign-in page shows (InstanceInfoDTO.demo): public by design. */
export function demoInfo(ctx: DirectoryContext): DemoInfoDTO | undefined {
  const demo = ctx.config.demo;
  if (!demo) return undefined;
  return { email: demo.email, password: demo.password, token: demo.token, resetMinutes: demo.resetMinutes };
}

/** True when `userId` is the shared demo account (and DEMO_MODE is on). */
export function isDemoUser(ctx: DirectoryContext, user: Pick<UserRow, 'email_key'> | null): boolean {
  const demo = ctx.config.demo;
  if (!demo || !user) return false;
  const key = normalizeEmail(demo.email);
  return key.ok && user.email_key === key.key;
}

async function ensureOwner(ctx: DirectoryContext): Promise<UserRow> {
  const demo = demoOf(ctx);
  const email = normalizeEmail(demo.ownerEmail);
  if (!email.ok) throw new Error('DEMO_OWNER_EMAIL is not an address');
  const existing = findUserByEmailKey(ctx.db, email.key);
  if (existing) return existing;
  // Its password is random and thrown away: nobody signs in as the owner. It is an instance admin so that
  // the instance counts as set up (the setup page is for an instance with no account).
  const created = await createAccount(ctx, {
    email,
    emailVerified: true,
    displayName: OWNER_NAME,
    passwordHash: await ctx.passwords.hash(randomToken(32)),
    isInstanceAdmin: true,
    authMethod: 'password',
    sampleData: { demo: true },
    meta: SYSTEM_META,
    deviceToken: null,
  });
  ctx.db.run('DELETE FROM sessions WHERE user_id = :id', { id: created.user.id });
  ctx.db.run('DELETE FROM device_tokens WHERE user_id = :id', { id: created.user.id });
  return created.user;
}

async function ensureMember(ctx: DirectoryContext): Promise<UserRow> {
  const demo = demoOf(ctx);
  const email = normalizeEmail(demo.email);
  if (!email.ok) throw new Error('DEMO_EMAIL is not an address');
  const existing = findUserByEmailKey(ctx.db, email.key);
  if (existing) {
    // The password is whatever the configuration says now.
    if (existing.password_hash === null || !(await verifyPasswordHash(demo.password, existing.password_hash))) {
      const hash = await ctx.passwords.hash(demo.password);
      ctx.db.run('UPDATE users SET password_hash = :hash, password_changed_at = :now, updated_at = :now WHERE id = :id', {
        id: existing.id,
        hash,
        now: new Date(ctx.now()).toISOString(),
      });
    }
    return existing;
  }
  const hash = await ctx.passwords.hash(demo.password);
  const now = new Date(ctx.now()).toISOString();
  return ctx.db.get<UserRow>(
    `INSERT INTO users (email, email_key, email_verified_at, display_name, password_hash, password_changed_at,
       webauthn_user_id, is_instance_admin, created_at, updated_at)
     VALUES (:email, :key, :now, :name, :hash, :now, :handle, 0, :now, :now) RETURNING *`,
    { email: email.address, key: email.key, name: MEMBER_NAME, hash, handle: randomToken(32), now },
  )!;
}

/**
 * Make the demo's accounts, space, membership and token exist as the configuration says; idempotent, and
 * cheap once they do. Returns the demo space. Runs when the directory starts and before each reset.
 */
export async function ensureDemo(ctx: DirectoryContext): Promise<SpaceRow> {
  const demo = demoOf(ctx);
  const { db } = ctx;
  const owner = await ensureOwner(ctx);
  const space = db.get<SpaceRow>(
    'SELECT * FROM spaces WHERE created_by = :ownerId AND deleted_at IS NULL ORDER BY id LIMIT 1',
    { ownerId: owner.id },
  );
  if (!space) throw new Error('The demo space is missing: it was deleted by hand');
  if (space.name !== demo.spaceName) {
    db.run('UPDATE spaces SET name = :name, sync_version = sync_version + 1 WHERE id = :id', { id: space.id, name: demo.spaceName });
  }
  const member = await ensureMember(ctx);
  const role = db.get<{ role: string }>('SELECT role FROM memberships WHERE space_id = :s AND user_id = :u', { s: space.id, u: member.id });
  if (role?.role !== 'member') addMember(db, { spaceId: space.id, userId: member.id, role: 'member', addedBy: owner.id, nowMs: ctx.now() });
  // The one token that works is the published one; any other token of the account is revoked.
  const hash = sha256Hex(demo.token);
  const now = new Date(ctx.now()).toISOString();
  db.tx(() => {
    db.run(
      `UPDATE personal_access_tokens SET revoked_at = :now WHERE user_id = :userId AND token_hash <> :hash AND revoked_at IS NULL`,
      { userId: member.id, hash, now },
    );
    const have = db.get<{ id: number }>('SELECT id FROM personal_access_tokens WHERE token_hash = :hash', { hash });
    const values = { userId: member.id, hash, spaceId: space.id, epoch: member.auth_epoch, name: TOKEN_NAME, now };
    if (have) {
      db.run(
        `UPDATE personal_access_tokens SET user_id = :userId, space_id = :spaceId, max_role = 'member', auth_epoch = :epoch,
           expires_at = NULL, revoked_at = NULL WHERE id = :id`,
        { ...values, id: have.id },
      );
    } else {
      db.run(
        `INSERT INTO personal_access_tokens (user_id, name, token_hash, space_id, max_role, auth_epoch, created_at, expires_at)
         VALUES (:userId, :name, :hash, :spaceId, 'member', :epoch, :now, NULL)`,
        values,
      );
    }
  });
  return findSpace(db, space.public_id) ?? space;
}

/** Wipe the demo space and seed it again, and sign the shared account out everywhere. The token stays. */
export async function resetDemo(ctx: DirectoryContext): Promise<void> {
  const space = await ensureDemo(ctx);
  const owner = ctx.db.get<UserRow>('SELECT * FROM users WHERE id = :id', { id: space.created_by });
  if (!owner) throw new Error('The demo owner is missing');
  const init: SpaceInit = {
    spaceId: space.public_id,
    name: space.name,
    owner: { userId: owner.id, displayName: owner.display_name, email: owner.email },
    // 0 = "no sync applied yet": the space pulls the members from the directory on its next request.
    syncVersion: 0,
    sampleData: { demo: true },
  };
  await ctx.deps.spaces.reset(init);
  // Whoever is signed in as the shared account starts again from the sign-in page, on the new data.
  const email = normalizeEmail(demoOf(ctx).email);
  const member = email.ok ? findUserByEmailKey(ctx.db, email.key) : null;
  if (member) ctx.db.run('DELETE FROM sessions WHERE user_id = :id', { id: member.id });
}

/** The next reset's time: the next multiple of `minutes` since midnight UTC (so the hourly one is on the hour). */
export function nextResetAt(nowMs: number, minutes: number): number {
  const step = minutes * 60_000;
  return (Math.floor(nowMs / step) + 1) * step;
}

/**
 * Directory requests the shared account may not make: it can look and work in the space (those requests go
 * to the space, not here) and sign out and change its own preferences; everything else (password, email,
 * passkeys, tokens, devices, space, members, invitations, account deletion) is for owners of real accounts.
 */
const DEMO_ALLOWED = new Set(['POST /api/auth/logout', 'PATCH /api/account/preferences', 'PUT /api/account/preferences']);

export function demoGuard(ctx: DirectoryContext): MiddlewareHandler<DirectoryEnv> {
  return async (c, next) => {
    if (ctx.config.demo && c.req.method !== 'GET' && c.req.method !== 'HEAD' && isDemoUser(ctx, c.get('user'))) {
      if (!DEMO_ALLOWED.has(`${c.req.method} ${c.req.path}`)) throw forbidden('This is a shared demo account: that is turned off here');
    }
    await next();
  };
}
