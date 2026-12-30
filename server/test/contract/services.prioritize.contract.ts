// Pairwise prioritization (services/prioritize.ts) on any Db: run on NodeDb by
// server/test/services.prioritize.test.ts and on DoDb in workerd by server/test-workers/services.test.ts.

import { describe, expect, it } from 'vitest';
import type { Db } from '../../src/db';
import { HttpError } from '../../src/http/errors';
import {
  confirmResult,
  createSet,
  getProjectSettings,
  getResult,
  listChoices,
  setProjectSettings,
  nextQuestion,
  recordChoice,
  undoChoice,
} from '../../src/services/prioritize';
import { insertEpic, insertProject, insertTask, type SpaceDb, type WithSpaceDb } from './fixtures';

function setup({ db }: SpaceDb, n: number) {
  const projectId = insertProject(db, 'PRI');
  const ids = Array.from({ length: n }, (_, i) => insertTask(db, { projectId, title: `T${i}` }));
  return { db, projectId, ids };
}

/** Answers every open question so that earlier entries of `order` win. */
function answerAll(db: Db, userId: number, setId: number, order: number[]): number {
  let asked = 0;
  for (;;) {
    const q = nextQuestion(db, { userId }, setId);
    if (q.done || !q.pair) return asked;
    const [a, b] = q.pair.map((i) => i.taskId) as [number, number];
    const winner = order.indexOf(a) < order.indexOf(b) ? a : b;
    recordChoice(db, { userId }, setId, { a, b, winner });
    asked++;
    if (asked > 500) throw new Error('did not converge');
  }
}

/** A second (or third) member of the space: their mirror row, so their answers can name them. */
function voter(db: Db, id: number): { userId: number } {
  db.run(
    `INSERT INTO users (id, kind, display_name, email, is_member, updated_at)
     VALUES (:id, 'account', :name, :email, 1, '2026-01-01T00:00:00.000Z')`,
    { id, name: `Voter ${id}`, email: `v${id}@example.com` },
  );
  return { userId: id };
}

function status(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError);
    return (err as HttpError).status;
  }
  return 0;
}

export function definePrioritizeContract(adapter: string, withSpaceDb: WithSpaceDb): void {
  describe(`prioritize (${adapter})`, () => {
    it('ranks five tasks answered in a known order', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 5);
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        const order = [ids[3]!, ids[0]!, ids[4]!, ids[1]!, ids[2]!];
        answerAll(db, space.userId, set.id, order);
        const result = getResult(db, space, set.id);
        expect(result.done).toBe(true);
        expect(result.items.map((i) => i.taskId)).toEqual(order);
        expect(result.items.map((i) => i.position)).toEqual([1, 2, 3, 4, 5]);
      });
    });

    it('takes the open tasks of a project or an epic', async () => {
      await withSpaceDb((space) => {
        const { db, projectId, ids } = setup(space, 4);
        db.run('UPDATE tasks SET archived_at = :t WHERE id = :id', { t: '2026-03-01T00:00:00.000Z', id: ids[0]! });
        const set = createSet(db, space, { scope: { type: 'project', projectId } });
        expect(set.itemCount).toBe(3);
        expect(set.scopeType).toBe('project');
        const epicId = insertEpic(db, projectId, { name: 'Epic' });
        db.run('UPDATE tasks SET epic_id = :e WHERE id IN (:a, :b)', { e: epicId, a: ids[1]!, b: ids[2]! });
        expect(createSet(db, space, { scope: { type: 'epic', epicId } }).itemCount).toBe(2);
      });
    });

    it('rejects too few, too many, and unknown tasks', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        expect(status(() => createSet(db, space, { scope: { type: 'tasks', taskIds: [ids[0]!, ids[0]!] } }))).toBe(400);
        expect(status(() => createSet(db, space, { scope: { type: 'tasks', taskIds: [ids[0]!, 9999] } }))).toBe(404);
        const many = Array.from({ length: 61 }, (_, i) => insertTask(db, { projectId: 1, title: `M${i}` }));
        expect(status(() => createSet(db, space, { scope: { type: 'tasks', taskIds: many } }))).toBe(400);
      });
    });

    it('re-answering a pair replaces it and undo reopens it', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        const [a, b, c] = ids as [number, number, number];
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        recordChoice(db, space, set.id, { a, b, winner: a });
        recordChoice(db, space, set.id, { a: b, b: a, winner: b });
        expect(getResult(db, space, set.id).set.answered).toBe(1);
        expect(getResult(db, space, set.id).items[0]!.taskId).toBe(b);
        undoChoice(db, space, set.id, a, b);
        expect(getResult(db, space, set.id).set.answered).toBe(0);
        expect(status(() => undoChoice(db, space, set.id, a, b))).toBe(404);
        expect(status(() => recordChoice(db, space, set.id, { a, b: 9999, winner: a }))).toBe(400);
        void c;
      });
    });

    it('confirm writes priority_rank and priority_set_id and leaves rank alone', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 4);
        const before = db.all<{ id: number; rank: string }>('SELECT id, rank FROM tasks ORDER BY id');
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        expect(status(() => confirmResult(db, space, set.id, {}))).toBe(409);
        answerAll(db, space.userId, set.id, [ids[2]!, ids[0]!, ids[3]!, ids[1]!]);
        const result = confirmResult(db, space, set.id, {});
        expect(result.set.confirmedAt).not.toBeNull();
        const rows = db.all<{ id: number; priority_rank: number; priority_set_id: number }>(
          'SELECT id, priority_rank, priority_set_id FROM tasks ORDER BY priority_rank',
        );
        expect(rows.map((r) => r.id)).toEqual([ids[2], ids[0], ids[3], ids[1]]);
        expect(rows.map((r) => r.priority_rank)).toEqual([1, 2, 3, 4]);
        expect(rows.every((r) => r.priority_set_id === set.id)).toBe(true);
        expect(db.all('SELECT id, rank FROM tasks ORDER BY id')).toEqual(before);
        // Every task whose priority rank changed gets a task.updated entry, like any field edit.
        const acts = db.all<{ task_id: number; data: string }>(
          "SELECT task_id, data FROM activity WHERE action = 'task.updated' ORDER BY task_id",
        );
        expect(acts.map((a) => a.task_id)).toEqual([...ids].sort((x, y) => x - y));
        const first = JSON.parse(acts.find((a) => a.task_id === ids[2])!.data);
        expect(first.changes).toEqual([{ field: 'priorityRank', from: null, to: 1 }]);
        expect(first.prioritySetId).toBe(set.id);
        // Confirming the same result again changes nothing, so it records nothing.
        confirmResult(db, space, set.id, {});
        expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM activity WHERE action = 'task.updated'")!.n).toBe(4);
      });
    });

    it('the latest confirmed set wins, and the older set keeps its own result', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        const s1 = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        answerAll(db, space.userId, s1.id, [ids[0]!, ids[1]!, ids[2]!]);
        confirmResult(db, space, s1.id, {});
        const s2 = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        answerAll(db, space.userId, s2.id, [ids[2]!, ids[1]!, ids[0]!]);
        confirmResult(db, space, s2.id, {});
        const t = db.get<{ priority_rank: number; priority_set_id: number }>(
          'SELECT priority_rank, priority_set_id FROM tasks WHERE id = :id',
          { id: ids[2]! },
        )!;
        expect(t).toEqual({ priority_rank: 1, priority_set_id: s2.id });
        expect(getResult(db, space, s1.id).items.map((i) => i.taskId)).toEqual([ids[0], ids[1], ids[2]]);
      });
    });

    it('archiving a task keeps its history', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        answerAll(db, space.userId, set.id, ids);
        db.run('UPDATE tasks SET archived_at = :t WHERE id = :id', { t: '2026-03-02T00:00:00.000Z', id: ids[1]! });
        const result = getResult(db, space, set.id);
        expect(result.items).toHaveLength(3);
        const item = result.items.find((i) => i.taskId === ids[1])!;
        expect(item.archived).toBe(true);
        expect(item.deleted).toBe(false);
      });
    });

    it('hard-deleting a task keeps its comparisons and shows it as deleted', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        answerAll(db, space.userId, set.id, ids);
        const count = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM prioritization_comparisons')!.n;
        const before = count();
        expect(before).toBeGreaterThan(0);
        const gone = ids[1]!;
        const ref = getResult(db, space, set.id).items.find((i) => i.taskId === gone)!.ref;
        db.run('DELETE FROM tasks WHERE id = :id', { id: gone });
        expect(count()).toBe(before);
        const result = getResult(db, space, set.id);
        const item = result.items.find((i) => i.taskId === gone)!;
        expect(item.deleted).toBe(true);
        expect(item.ref).toBe(ref);
        expect(item.title).toBe('T1');
        expect(result.items.map((i) => i.taskId)).toEqual(ids);
        expect(nextQuestion(db, space, set.id).done).toBe(true);
        expect(status(() => recordChoice(db, space, set.id, { a: gone, b: ids[0]!, winner: ids[0]! }))).toBe(409);
        // Confirming writes only the tasks that still exist.
        confirmResult(db, space, set.id, {});
        expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tasks WHERE priority_rank IS NOT NULL')!.n).toBe(2);
        // Renumbered 1..2 over the live tasks, no gap where the deleted one sat.
        expect(db.all('SELECT priority_rank FROM tasks ORDER BY priority_rank').map((r) => (r as { priority_rank: number }).priority_rank)).toEqual([1, 2]);
        // A re-run leaves the deleted task out.
        const again = createSet(db, space, { scope: { type: 'project', projectId: 1 } });
        expect(again.itemCount).toBe(2);
      });
    });

    it('two voters answer the same pair without overwriting each other', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        const [a, b] = ids as [number, number, number];
        const other = voter(db, space.userId + 1);
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        recordChoice(db, space, set.id, { a, b, winner: a });
        recordChoice(db, other, set.id, { a, b, winner: b });
        expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM prioritization_comparisons')!.n).toBe(2);
        const s = getResult(db, space, set.id).set;
        expect(s.voters).toBe(2);
        expect(s.answered).toBe(1);
        expect(s.myAnswered).toBe(1);
        // Re-answering replaces only the caller's own answer.
        recordChoice(db, other, set.id, { a, b, winner: a });
        expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM prioritization_comparisons')!.n).toBe(2);
        // Undo takes back only the caller's own.
        undoChoice(db, other, set.id, a, b);
        expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM prioritization_comparisons')!.n).toBe(1);
        expect(status(() => undoChoice(db, other, set.id, a, b))).toBe(404);
      });
    });

    it('pools votes one each: the majority wins a pair and an equal split is a tie', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 2);
        const [a, b] = ids as [number, number];
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        const vs = [space, voter(db, space.userId + 1), voter(db, space.userId + 2)];
        const v = (n: number) => vs[n]!;
        recordChoice(db, v(0), set.id, { a, b, winner: a });
        recordChoice(db, v(1), set.id, { a, b, winner: b });
        let r = getResult(db, space, set.id);
        expect(r.items.map((i) => i.ties)).toEqual([1, 1]);
        recordChoice(db, v(2), set.id, { a, b, winner: b });
        r = getResult(db, space, set.id);
        expect(r.items[0]!.taskId).toBe(b);
        expect(r.items.map((i) => i.wins)).toEqual([1, 0]);
      });
    });

    it('each voter has their own question sequence', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        const other = voter(db, space.userId + 1);
        answerAll(db, space.userId, set.id, ids);
        expect(nextQuestion(db, space, set.id).done).toBe(true);
        const theirs = nextQuestion(db, other, set.id);
        expect(theirs.done).toBe(false);
        expect(theirs.answered).toBe(0);
      });
    });

    it('one voter ranks exactly as before: the pooled answers equal their own', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 6);
        const order = [ids[5]!, ids[1]!, ids[0]!, ids[3]!, ids[4]!, ids[2]!];
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        answerAll(db, space.userId, set.id, order);
        expect(getResult(db, space, set.id).items.map((i) => i.taskId)).toEqual(order);
      });
    });

    it('is anonymous by default, and names voters only when every project of the set says so', async () => {
      await withSpaceDb((space) => {
        const { db, projectId, ids } = setup(space, 3);
        const other = voter(db, space.userId + 1);
        const [a, b] = ids as [number, number, number];
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        recordChoice(db, space, set.id, { a, b, winner: a });
        recordChoice(db, other, set.id, { a, b, winner: b });
        expect(set.namedVotes).toBe(false);
        expect(getProjectSettings(db, projectId)).toEqual({ projectId, namedVotes: false });
        // Anonymous: the caller sees only their own answer, and nobody else's id appears.
        expect(listChoices(db, space, set.id)).toHaveLength(1);
        expect(JSON.stringify(listChoices(db, space, set.id))).not.toContain(`"answeredBy":${other.userId}`);
        setProjectSettings(db, projectId, { namedVotes: true });
        expect(getResult(db, space, set.id).set.namedVotes).toBe(true);
        // The vote cast while the set was anonymous stays hidden; answering again, now named, shows it.
        expect(listChoices(db, space, set.id)).toHaveLength(1);
        recordChoice(db, other, set.id, { a, b, winner: b });
        expect(listChoices(db, space, set.id).map((c) => c.answeredBy).sort()).toEqual([space.userId, other.userId].sort());
        // Off hides every name; a vote replaced meanwhile stays anonymous when it goes on again.
        setProjectSettings(db, projectId, { namedVotes: false });
        expect(listChoices(db, space, set.id)).toHaveLength(1);
        recordChoice(db, other, set.id, { a, b, winner: a });
        setProjectSettings(db, projectId, { namedVotes: true });
        expect(listChoices(db, space, set.id)).toHaveLength(1);
        // A second project that has not opted in makes the set anonymous again.
        const p2 = insertProject(db, 'TWO');
        const t2 = insertTask(db, { projectId: p2, title: 'X' });
        const mixed = createSet(db, space, { scope: { type: 'tasks', taskIds: [ids[0]!, t2] } });
        expect(mixed.namedVotes).toBe(false);
        expect(status(() => setProjectSettings(db, 9999, { namedVotes: true }))).toBe(404);
      });
    });

    it('a voter whose account is gone keeps their votes, as a former member', async () => {
      await withSpaceDb((space) => {
        const { db, ids } = setup(space, 3);
        const [a, b] = ids as [number, number, number];
        const set = createSet(db, space, { scope: { type: 'tasks', taskIds: ids } });
        recordChoice(db, space, set.id, { a, b, winner: a });
        db.run('UPDATE prioritization_comparisons SET answered_by = NULL');
        expect(getResult(db, space, set.id).set.voters).toBe(1);
        expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM prioritization_comparisons')!.n).toBe(1);
      });
    });
  });
}
