// Multi-member voting (HL-10): the v7 -> v8 upgrade of existing answers, two members on one set over HTTP (their
// own question loops, pooled result, anonymity as a project setting), and the archive round trip with voters.

import { describe, expect, it } from 'vitest';
import type {
  PrioritizeChoiceDTO,
  PrioritizeNextDTO,
  PrioritizeProjectSettingsDTO,
  PrioritizeResultDTO,
  PrioritizeSetDTO,
  SpaceArchiveDTO,
  TaskDTO,
} from '@shared/types';
import { migrate } from '../src/core/migrate';
import { NodeDb } from '../src/runtime/node/nodeDb';
import { SPACE_MIGRATIONS } from '../src/space/schema';
import { createTestContext, type TestClient } from './helpers';
import { downloadArchive, replaceImport } from './support/archive';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 8', () => {
  it('upgrades a v7 database: each existing answer becomes its author\'s own, the project setting defaults to anonymous', () => {
    const db = new NodeDb(':memory:');
    try {
      const v7 = { schema: 'space' as const, migrations: SPACE_MIGRATIONS.migrations.slice(0, 7) };
      migrate(db, v7, { appVersion: 'test' });
      db.run(`INSERT INTO users (id, kind, display_name, email, is_member, updated_at) VALUES (1, 'account', 'A', 'a@example.com', 1, :t)`, { t: T });
      db.run(
        `INSERT INTO projects (key, name, name_fold, description, description_fold, color, status, position, task_counter, created_at, updated_at)
         VALUES ('P', 'P', 'p', '', '', '#000000', 'active', 0, 0, :t, :t)`,
        { t: T },
      );
      db.run(`INSERT INTO prioritization_sets (id, name, scope_type, created_by, created_at) VALUES (1, 'S', 'tasks', 1, :t)`, { t: T });
      db.run(
        `INSERT INTO prioritization_comparisons (set_id, task_lo, task_hi, winner, answered_by, answered_at) VALUES
         (1, 1, 2, 1, 1, :t), (1, 1, 3, NULL, NULL, :t)`,
        { t: T },
      );
      const result = migrate(db, SPACE_MIGRATIONS, { appVersion: 'test' });
      expect(result.to).toBe(SPACE_MIGRATIONS.migrations.length);
      expect(db.all('SELECT task_lo, task_hi, winner, voter_key, answered_by, named FROM prioritization_comparisons ORDER BY id')).toEqual([
        { task_lo: 1, task_hi: 2, winner: 1, voter_key: '1', answered_by: 1, named: 0 },
        { task_lo: 1, task_hi: 3, winner: null, voter_key: 'legacy', answered_by: null, named: 0 },
      ]);
      expect(db.get<{ v: number }>('SELECT prioritize_named_votes AS v FROM projects')!.v).toBe(0);
      // Not additive: an older build must refuse this database, not half work on it.
      const meta = new Map(db.all<{ key: string; value: string }>('SELECT key, value FROM _meta').map((r) => [r.key, r.value]));
      expect(meta.get('compatible_from')).toBe('8');
      // The new key lets two voters answer one pair.
      db.run(`INSERT INTO prioritization_comparisons (set_id, task_lo, task_hi, winner, voter_key, answered_at) VALUES (1, 1, 2, 2, 'x', :t)`, { t: T });
      expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM prioritization_comparisons WHERE task_lo = 1 AND task_hi = 2')!.n).toBe(2);
    } finally {
      db.close();
    }
  });
});

async function setup() {
  const ctx = createTestContext();
  const owner = await ctx.signedIn({ createSampleData: true });
  const tasks = (await owner.client.post<{ tasks: TaskDTO[] }>('/api/tasks/query', { limit: 5000 })).body.tasks;
  const projectId = tasks[0]!.projectId;
  const ids = tasks.filter((t) => t.projectId === projectId).slice(0, 4).map((t) => t.id);
  const member = await ctx.addUser({ email: 'member@example.com', role: 'member' });
  const set = (await owner.client.post<PrioritizeSetDTO>('/api/prioritize/sets', { scope: { type: 'tasks', taskIds: ids } })).body;
  return { ctx, owner, member, ids, set, projectId };
}

async function answerAll(client: TestClient, setId: number, order: number[]) {
  for (let i = 0; i < 200; i++) {
    const next = (await client.get<PrioritizeNextDTO>(`/api/prioritize/sets/${setId}/next`)).body;
    if (next.done || !next.pair) return;
    const [a, b] = next.pair.map((p) => p.taskId) as [number, number];
    const winner = order.indexOf(a) < order.indexOf(b) ? a : b;
    expect((await client.post(`/api/prioritize/sets/${setId}/choices`, { a, b, winner })).status).toBe(200);
  }
  throw new Error('did not converge');
}

describe('two members on one set', () => {
  it('each answers their own questions, the result pools them, and anonymous hides who voted', async () => {
    const { owner, member, ids, set } = await setup();
    await answerAll(owner.client, set.id, ids);
    // The member's loop starts from nothing: the owner's answers do not skip their questions.
    const fresh = (await member.client.get<PrioritizeNextDTO>(`/api/prioritize/sets/${set.id}/next`)).body;
    expect(fresh.done).toBe(false);
    expect(fresh.answered).toBe(0);
    await answerAll(member.client, set.id, [...ids].reverse());
    const result = (await owner.client.get<PrioritizeResultDTO>(`/api/prioritize/sets/${set.id}/result`)).body;
    expect(result.set.voters).toBe(2);
    expect(result.set.namedVotes).toBe(false);
    // Anonymous: each sees only their own answers, and the member's id never reaches the owner.
    const mine = (await owner.client.get<PrioritizeChoiceDTO[]>(`/api/prioritize/sets/${set.id}/choices`)).body;
    expect(mine.every((c) => c.answeredBy === owner.user.id)).toBe(true);
    const theirs = (await member.client.get<PrioritizeChoiceDTO[]>(`/api/prioritize/sets/${set.id}/choices`)).body;
    expect(theirs.every((c) => c.answeredBy === member.user.id)).toBe(true);
    const everything = JSON.stringify([(await owner.client.get(`/api/prioritize/sets/${set.id}`)).body, result, mine]);
    expect(everything).not.toContain(`"answeredBy":${member.user.id}`);
  });

  it('a project setting names the voters, only admins change it, and it is anonymous again when switched off', async () => {
    const { owner, member, ids, set, projectId } = await setup();
    const url = `/api/prioritize/projects/${projectId}/settings`;
    expect((await member.client.get<PrioritizeProjectSettingsDTO>(url)).body.namedVotes).toBe(false);
    expect((await member.client.put(url, { namedVotes: true })).status).toBe(403);
    expect((await owner.client.put(url, { namedVotes: true })).status).toBe(200);
    expect((await owner.client.put(url, { namedVotes: 'yes' })).status).toBe(400);
    await answerAll(owner.client, set.id, ids);
    await answerAll(member.client, set.id, ids);
    const named = (await owner.client.get<PrioritizeChoiceDTO[]>(`/api/prioritize/sets/${set.id}/choices`)).body;
    expect(new Set(named.map((c) => c.answeredBy))).toEqual(new Set([owner.user.id, member.user.id]));
    await owner.client.put(url, { namedVotes: false });
    const anon = (await owner.client.get<PrioritizeChoiceDTO[]>(`/api/prioritize/sets/${set.id}/choices`)).body;
    expect(new Set(anon.map((c) => c.answeredBy))).toEqual(new Set([owner.user.id]));
  });

  it('votes cast while anonymous stay anonymous after an admin turns names on', async () => {
    const { owner, member, ids, set, projectId } = await setup();
    await answerAll(member.client, set.id, ids);
    await owner.client.put(`/api/prioritize/projects/${projectId}/settings`, { namedVotes: true });
    const seen = [`/api/prioritize/sets/${set.id}/choices`, `/api/prioritize/sets/${set.id}`, `/api/prioritize/sets/${set.id}/result`];
    for (const url of seen) expect(JSON.stringify((await owner.client.get(url)).body)).not.toContain(`"answeredBy":${member.user.id}`);
    expect((await owner.client.get<PrioritizeChoiceDTO[]>(seen[0]!)).body).toEqual([]);
    // The member still sees their own, and their votes still count.
    expect((await member.client.get<PrioritizeChoiceDTO[]>(seen[0]!)).body.length).toBeGreaterThan(0);
    expect((await owner.client.get<PrioritizeResultDTO>(seen[2]!)).body.set.voters).toBe(1);
  });

  it('viewers still cannot vote', async () => {
    const { ctx, ids, set } = await setup();
    const viewer = await ctx.addUser({ email: 'viewer2@example.com', role: 'viewer' });
    expect((await viewer.client.post(`/api/prioritize/sets/${set.id}/choices`, { a: ids[0], b: ids[1], winner: null })).status).toBe(403);
    expect((await viewer.client.put('/api/prioritize/projects/1/settings', { namedVotes: true })).status).toBe(403);
  });

  it('survives an archive export and a replace import with its voters and the project setting', async () => {
    const { owner, member, ids, set, projectId } = await setup();
    await owner.client.put(`/api/prioritize/projects/${projectId}/settings`, { namedVotes: true });
    await answerAll(owner.client, set.id, ids);
    await answerAll(member.client, set.id, [...ids].reverse());
    const first = (await downloadArchive(owner.client)).archive as SpaceArchiveDTO;
    const voters = new Set(first.prioritization!.comparisons.map((c) => c.voter));
    expect(voters).toEqual(new Set([0, 1]));
    expect(first.projects.find((p) => p.id === projectId)!.prioritizeNamedVotes).toBe(true);
    // No account id or name is in the voting block.
    expect(JSON.stringify(first.prioritization)).not.toContain('answeredBy');
    const imported = await replaceImport(owner.client, first, {
      mapping: { mapping: first.users.map((u) => ({ archiveId: u.id, target: { kind: 'user', userId: owner.user.id } })) },
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    const second = (await downloadArchive(owner.client)).archive as SpaceArchiveDTO;
    expect(second.prioritization!.comparisons.map((c) => [c.taskLo, c.taskHi, c.winner, c.voter])).toEqual(
      first.prioritization!.comparisons.map((c) => [c.taskLo, c.taskHi, c.winner, c.voter]),
    );
    expect(second.projects.find((p) => p.id === projectId)!.prioritizeNamedVotes).toBe(true);
    const result = (await owner.client.get<PrioritizeResultDTO>(`/api/prioritize/sets/${set.id}/result`)).body;
    expect(result.set.voters).toBe(2);
  });
});
