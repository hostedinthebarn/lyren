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
import type { MirrorProfile, SpaceInit } from '../core/ports';
import { forbidden } from '../http/errors';
import { addMember } from './members';
import type { DirectoryContext } from './context';
import type { DirectoryEnv } from './app';
import { verifyPasswordHash } from './passwords';
import { getDemoIds, setDemoId } from './settings';
import { findSpace, insertSpace, provisionSpace, type SpaceRow } from './spaces';
import { findUserByEmailKey, type UserRow } from './users';

const OWNER_NAME = 'Demo owner';
const MEMBER_NAME = 'Demo visitor';
const TOKEN_NAME = 'Demo connector';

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

/** True when `user` is the shared demo account (and DEMO_MODE is on). */
export function isDemoUser(ctx: DirectoryContext, user: Pick<UserRow, 'id'> | null): boolean {
  return ctx.config.demo !== null && user !== null && user.id === getDemoIds(ctx.db).member;
}

/**
 * One of the demo's two accounts, created on the first start. The demo only ever touches the rows it made
 * itself (DemoIds): an address that already belongs to somebody else's account stops it, because the member's
 * password is published and the owner's space is wiped every hour.
 */
async function ensureAccount(
  ctx: DirectoryContext,
  o: { what: 'owner' | 'member'; variable: string; address: string; name: string; password: string; admin: boolean },
): Promise<UserRow> {
  const { db } = ctx;
  const email = normalizeEmail(o.address);
  if (!email.ok) throw new Error(`${o.variable} is not an address`);
  const id = getDemoIds(db)[o.what];
  const own = id === undefined ? undefined : db.get<UserRow>('SELECT * FROM users WHERE id = :id', { id });
  const holder = findUserByEmailKey(db, email.key);
  if (holder && holder.id !== own?.id) {
    throw new Error(`${o.variable} is the address of an account the demo did not create: choose another address`);
  }
  if (!own) {
    const hash = await ctx.passwords.hash(o.password);
    const now = new Date(ctx.now()).toISOString();
    return db.tx(() => {
      const made = db.get<UserRow>(
        `INSERT INTO users (email, email_key, email_verified_at, display_name, password_hash, password_changed_at,
           webauthn_user_id, is_instance_admin, created_at, updated_at)
         VALUES (:email, :key, :now, :name, :hash, :now, :handle, :admin, :now, :now) RETURNING *`,
        { email: email.address, key: email.key, name: o.name, hash, handle: randomToken(32), admin: o.admin, now },
      )!;
      setDemoId(db, o.what, made.id);
      return made;
    });
  }
  if (own.email_key === email.key) return own;
  // The configured address changed: the account follows it.
  return db.get<UserRow>('UPDATE users SET email = :email, email_key = :key, updated_at = :now WHERE id = :id RETURNING *', {
    id: own.id,
    email: email.address,
    key: email.key,
    now: new Date(ctx.now()).toISOString(),
  })!;
}

/**
 * Its password is random and thrown away: nobody signs in as the owner. It is an instance admin so that the
 * instance counts as set up (the setup page is for an instance with no account).
 */
const ensureOwner = (ctx: DirectoryContext): Promise<UserRow> =>
  ensureAccount(ctx, {
    what: 'owner',
    variable: 'DEMO_OWNER_EMAIL',
    address: demoOf(ctx).ownerEmail,
    name: OWNER_NAME,
    password: randomToken(32),
    admin: true,
  });

async function ensureMember(ctx: DirectoryContext): Promise<UserRow> {
  const demo = demoOf(ctx);
  const member = await ensureAccount(ctx, {
    what: 'member',
    variable: 'DEMO_EMAIL',
    address: demo.email,
    name: MEMBER_NAME,
    password: demo.password,
    admin: false,
  });
  // The password is whatever the configuration says now.
  if (member.password_hash !== null && (await verifyPasswordHash(demo.password, member.password_hash))) return member;
  const hash = await ctx.passwords.hash(demo.password);
  ctx.db.run('UPDATE users SET password_hash = :hash, password_changed_at = :now, updated_at = :now WHERE id = :id', {
    id: member.id,
    hash,
    now: new Date(ctx.now()).toISOString(),
  });
  return member;
}

const profileOf = (user: UserRow): MirrorProfile => ({ userId: user.id, displayName: user.display_name, email: user.email });

/** The demo's own space, made again when it is missing (a first start that failed half-way, or a deleted space). */
async function ensureSpace(ctx: DirectoryContext, owner: UserRow): Promise<SpaceRow> {
  const { db } = ctx;
  const name = demoOf(ctx).spaceName;
  const bySpaceId = (id: number | undefined) =>
    id === undefined ? undefined : db.get<SpaceRow>("SELECT * FROM spaces WHERE id = :id AND status = 'active' AND deleted_at IS NULL", { id });
  const own = bySpaceId(getDemoIds(db).space);
  if (own) {
    if (own.name === name) return own;
    db.run('UPDATE spaces SET name = :name, sync_version = sync_version + 1 WHERE id = :id', { id: own.id, name });
    return bySpaceId(own.id) ?? own;
  }
  const fresh = db.tx(() => {
    const row = insertSpace(db, { name, ownerId: owner.id, nowMs: ctx.now() });
    setDemoId(db, 'space', row.id);
    return row;
  });
  await provisionSpace(ctx, fresh, { owner: profileOf(owner), status: 'active', sampleData: { demo: true } });
  const made = bySpaceId(fresh.id);
  if (!made) throw new Error('The demo space could not be created: the next start or reset tries again');
  return made;
}

/**
 * Make the demo's accounts, space, membership and token exist as the configuration says; idempotent, and
 * cheap once they do. Returns the demo space. Runs when the directory starts and before each reset.
 */
export async function ensureDemo(ctx: DirectoryContext): Promise<SpaceRow> {
  const demo = demoOf(ctx);
  const { db } = ctx;
  const owner = await ensureOwner(ctx);
  const space = await ensureSpace(ctx, owner);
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
    owner: profileOf(owner),
    // 0 = "no sync applied yet": the space pulls the members from the directory on its next request.
    syncVersion: 0,
    sampleData: { demo: true },
  };
  await ctx.deps.spaces.reset(init);
  // Whoever is signed in as the shared account starts again from the sign-in page, on the new data.
  ctx.db.run('DELETE FROM sessions WHERE user_id = :id', { id: getDemoIds(ctx.db).member ?? 0 });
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
