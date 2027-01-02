// Pairwise prioritization (HL-5): sets of tasks to rank by answering "which first?", the answers, and the
// confirmed result on tasks.priority_rank. The engine is ranking-core (pure); this file stores what it is
// given and writes what it returns.
//
// Rules (Gary, 2026-11-27):
//  - Confirming writes tasks.priority_rank and priority_set_id, never `rank` (the board order).
//  - A set keeps each item's ref and title as they were; no table here has a foreign key to tasks, so archiving
//    a task (a flag) or deleting it (a row) never touches the history. A deleted item stays in the result, marked
//    deleted, and is no longer asked about.
//  - A comparison is one row per unordered pair of a set and voter (HL-10): answering a pair again replaces that
//    voter's answer (the undo is deleting it). Each space has its own database, so nothing here says which space it is.
//
// Voting (Gary, 2026-12-28): any member of the space votes, agents included, and every vote counts the same. Each
// voter gets their own question sequence from the engine, fed only their answers (`nextQuestion`). The result pools
// everyone: per pair the side with more votes wins, an equal count is a tie, and that one answer per pair goes to
// the unchanged engine, so a set with one voter ranks exactly as it did before voting existed.
//
// Anonymity is a project setting, anonymous by default (projects.prioritize_named_votes). A set is named only when
// every project its tasks live in is named; then, and only then, do the answers of others (with who gave them)
// leave this file. Otherwise a caller sees their own answers and counts, never another voter's. Turning the setting
// on names only the votes cast from then on (Gary, 2026-12-30): each vote keeps whether it was named when given.

import { PRIORITIZE_MAX_ITEMS, type PrioritizeChoiceInput, type PrioritizeProjectSettingsInput, type PrioritizeConfirmInput, type PrioritizeSetCreateInput } from '@shared/schemas';
import type {
  PrioritizeChoiceDTO,
  PrioritizeProjectSettingsDTO,
  PrioritizeItemDTO,
  PrioritizeNextDTO,
  PrioritizeResultDTO,
  PrioritizeSetDTO,
} from '@shared/types';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../http/errors';
import { nextPair, rank, type Answer } from '../ranking-core';
import { recordActivity, valueChange } from './activity';
import { nowIso } from './sql';
import { taskOpenSql } from './tasks';

interface SetRow {
  id: number;
  name: string;
  scope_type: 'project' | 'epic' | 'tasks';
  scope_id: number | null;
  created_by: number | null;
  created_at: string;
  confirmed_at: string | null;
}

interface ItemRow {
  task_id: number;
  ref_snapshot: string;
  title_snapshot: string;
  live_ref: string | null;
  live_title: string | null;
  live_id: number | null;
  archived_at: string | null;
}

interface SetCounts {
  itemCount: number;
  /** Pairs answered by at least one voter. */
  answered: number;
  voters: number;
  myAnswered: number;
}

const toSetDTO = (r: SetRow, c: SetCounts, namedVotes: boolean): PrioritizeSetDTO => ({
  id: r.id,
  name: r.name,
  scopeType: r.scope_type,
  scopeId: r.scope_id,
  createdBy: r.created_by,
  createdAt: r.created_at,
  confirmedAt: r.confirmed_at,
  itemCount: c.itemCount,
  answered: c.answered,
  voters: c.voters,
  myAnswered: c.myAnswered,
  namedVotes,
});

function requireSet(db: Db, id: number): SetRow {
  const row = db.get<SetRow>('SELECT * FROM prioritization_sets WHERE id = :id', { id });
  if (!row) throw notFound('Prioritization set');
  return row;
}

function counts(db: Db, setId: number, userId: number): SetCounts {
  return db.get<SetCounts>(
    `SELECT (SELECT COUNT(*) FROM prioritization_items WHERE set_id = :setId) AS itemCount,
            (SELECT COUNT(*) FROM (SELECT DISTINCT task_lo, task_hi FROM prioritization_comparisons WHERE set_id = :setId)) AS answered,
            (SELECT COUNT(DISTINCT voter_key) FROM prioritization_comparisons WHERE set_id = :setId) AS voters,
            (SELECT COUNT(*) FROM prioritization_comparisons WHERE set_id = :setId AND voter_key = :voter) AS myAnswered`,
    { setId, voter: voterKey(userId) },
  )!;
}

/** The voter's key in prioritization_comparisons: the user id as text (see migration 8). */
const voterKey = (userId: number): string => String(userId);

/**
 * Whether the set's results name who voted: every project its tasks still live in has the setting on. A set with
 * no live task (all deleted) is anonymous, the default.
 */
function isNamed(db: Db, setId: number): boolean {
  const r = db.get<{ n: number; named: number | null }>(
    `SELECT COUNT(*) AS n, MIN(named) AS named
       FROM (SELECT DISTINCT p.id, p.prioritize_named_votes AS named
               FROM prioritization_items i JOIN tasks t ON t.id = i.task_id JOIN projects p ON p.id = t.project_id
              WHERE i.set_id = :setId)`,
    { setId },
  )!;
  return r.n > 0 && r.named === 1;
}

function setDTO(db: Db, row: SetRow, userId: number): PrioritizeSetDTO {
  return toSetDTO(row, counts(db, row.id, userId), isNamed(db, row.id));
}

/** The set's items; a task that still exists shows its current ref and title, a deleted one its snapshot. */
function readItems(db: Db, setId: number): PrioritizeItemDTO[] {
  return db
    .all<ItemRow>(
      `SELECT i.task_id, i.ref_snapshot, i.title_snapshot, t.id AS live_id, t.title AS live_title, t.archived_at,
              (SELECT key FROM projects WHERE id = t.project_id) || '-' || t.number AS live_ref
         FROM prioritization_items i LEFT JOIN tasks t ON t.id = i.task_id
        WHERE i.set_id = :setId ORDER BY i.task_id`,
      { setId },
    )
    .map((r) => ({
      taskId: r.task_id,
      ref: r.live_id === null ? r.ref_snapshot : (r.live_ref ?? r.ref_snapshot),
      title: r.live_id === null ? r.title_snapshot : (r.live_title ?? r.title_snapshot),
      deleted: r.live_id === null,
      archived: r.archived_at !== null,
    }));
}

type Vote = { task_lo: number; task_hi: number; winner: number | null };

/** One voter's own answers, in the order given. */
function readOwnAnswers(db: Db, setId: number, userId: number): Answer[] {
  return db
    .all<Vote>(
      'SELECT task_lo, task_hi, winner FROM prioritization_comparisons WHERE set_id = :setId AND voter_key = :voter ORDER BY id',
      { setId, voter: voterKey(userId) },
    )
    .map((r) => ({ a: r.task_lo, b: r.task_hi, winner: r.winner }));
}

/**
 * Everyone's answers pooled, one per pair: the task with more votes wins, an equal count (or only ties) is a tie.
 * Every vote counts the same. A pair with one voter keeps that voter's answer as it was.
 */
function readPooledAnswers(db: Db, setId: number): Answer[] {
  return db
    .all<{ task_lo: number; task_hi: number; lo: number; hi: number }>(
      `SELECT task_lo, task_hi, COALESCE(SUM(winner = task_lo), 0) AS lo, COALESCE(SUM(winner = task_hi), 0) AS hi
         FROM prioritization_comparisons WHERE set_id = :setId
        GROUP BY task_lo, task_hi ORDER BY MIN(id)`,
      { setId },
    )
    .map((r) => ({ a: r.task_lo, b: r.task_hi, winner: r.lo > r.hi ? r.task_lo : r.hi > r.lo ? r.task_hi : null }));
}

export function listSets(db: Db, ctx: { userId: number }): PrioritizeSetDTO[] {
  return db
    .all<SetRow>('SELECT * FROM prioritization_sets ORDER BY id DESC')
    .map((r) => setDTO(db, r, ctx.userId));
}

export function getSet(db: Db, ctx: { userId: number }, id: number): PrioritizeSetDTO & { items: PrioritizeItemDTO[] } {
  const row = requireSet(db, id);
  return { ...setDTO(db, row, ctx.userId), items: readItems(db, id) };
}

/**
 * Make a set. A project or epic gives its open, unarchived tasks (not done or cancelled), and an explicit list
 * gives exactly those tasks (404 for one that does not exist). At least 2 and at most PRIORITIZE_MAX_ITEMS: over
 * the cap the caller narrows the selection instead of getting a quiet subset.
 */
export function createSet(db: Db, ctx: { userId: number }, input: PrioritizeSetCreateInput): PrioritizeSetDTO {
  return db.tx(() => {
    const { scope } = input;
    let label: string;
    let scopeType: SetRow['scope_type'];
    let scopeId: number | null;
    let tasks: Array<{ id: number; ref: string; title: string }>;
    const select = `SELECT t.id, t.title, (SELECT key FROM projects WHERE id = t.project_id) || '-' || t.number AS ref FROM tasks t`;
    if (scope.type === 'project') {
      const p = db.get<{ id: number; name: string }>('SELECT id, name FROM projects WHERE id = :id', { id: scope.projectId });
      if (!p) throw notFound('Project');
      label = p.name;
      scopeType = 'project';
      scopeId = p.id;
      tasks = db.all(`${select} WHERE t.project_id = :id AND t.archived_at IS NULL AND ${taskOpenSql()} ORDER BY t.rank, t.id`, { id: p.id });
    } else if (scope.type === 'epic') {
      const e = db.get<{ id: number; name: string }>('SELECT id, name FROM epics WHERE id = :id', { id: scope.epicId });
      if (!e) throw notFound('Epic');
      label = e.name;
      scopeType = 'epic';
      scopeId = e.id;
      tasks = db.all(`${select} WHERE t.epic_id = :id AND t.archived_at IS NULL AND ${taskOpenSql()} ORDER BY t.rank, t.id`, { id: e.id });
    } else {
      const ids = [...new Set(scope.taskIds)];
      tasks = db.all(`${select} WHERE t.id IN (SELECT value FROM json_each(:ids)) ORDER BY t.rank, t.id`, { ids: JSON.stringify(ids) });
      if (tasks.length !== ids.length) {
        const found = new Set(tasks.map((t) => t.id));
        throw notFound(`Task ${ids.find((id) => !found.has(id))}`);
      }
      label = 'Selected tasks';
      scopeType = 'tasks';
      scopeId = null;
    }
    if (tasks.length < 2) throw badRequest(`Pick at least 2 tasks to rank (this has ${tasks.length})`);
    if (tasks.length > PRIORITIZE_MAX_ITEMS) {
      throw badRequest(`That is ${tasks.length} tasks; a set holds at most ${PRIORITIZE_MAX_ITEMS}. Narrow the selection.`);
    }
    const now = nowIso();
    const { lastInsertRowid } = db.run(
      `INSERT INTO prioritization_sets (name, scope_type, scope_id, created_by, created_at)
       VALUES (:name, :scopeType, :scopeId, :userId, :now)`,
      { name: input.name ?? label, scopeType, scopeId, userId: ctx.userId, now },
    );
    db.run(
      `INSERT INTO prioritization_items (set_id, task_id, ref_snapshot, title_snapshot, added_at)
       SELECT :setId, json_extract(value, '$.id'), json_extract(value, '$.ref'), json_extract(value, '$.title'), :now
         FROM json_each(:rows)`,
      { setId: lastInsertRowid, now, rows: JSON.stringify(tasks) },
    );
    return setDTO(db, requireSet(db, lastInsertRowid), ctx.userId);
  });
}

/**
 * The caller's next question: the engine's pair among the items that still exist, from the caller's own answers
 * only, or done. Another voter's answers neither skip nor settle a question for this one.
 */
export function nextQuestion(db: Db, ctx: { userId: number }, setId: number): PrioritizeNextDTO {
  requireSet(db, setId);
  const items = readItems(db, setId);
  const answers = readOwnAnswers(db, setId, ctx.userId);
  const live = items.filter((i) => !i.deleted).map((i) => i.taskId);
  const pair = nextPair(
    items.map((i) => i.taskId),
    answers,
    live,
  );
  const byId = new Map(items.map((i) => [i.taskId, i]));
  return {
    pair: pair ? [byId.get(pair[0])!, byId.get(pair[1])!] : null,
    done: pair === null,
    answered: answers.length,
    voters: counts(db, setId, ctx.userId).voters,
  };
}

/** Record (or replace) the caller's answer for a pair. Both tasks must be items of the set, and still exist. */
export function recordChoice(db: Db, ctx: { userId: number }, setId: number, input: PrioritizeChoiceInput): PrioritizeChoiceDTO {
  return db.tx(() => {
    requireSet(db, setId);
    const items = new Map(readItems(db, setId).map((i) => [i.taskId, i]));
    for (const id of [input.a, input.b]) {
      const item = items.get(id);
      if (!item) throw badRequest(`Task ${id} is not in this set`);
      if (item.deleted) throw conflict(`${item.ref} was deleted, so it can no longer be compared`);
    }
    const lo = Math.min(input.a, input.b);
    const hi = Math.max(input.a, input.b);
    const now = nowIso();
    db.run(
      `INSERT INTO prioritization_comparisons (set_id, task_lo, task_hi, winner, voter_key, answered_by, answered_at, named)
       VALUES (:setId, :lo, :hi, :winner, :voter, :userId, :now, :named)
       ON CONFLICT (set_id, task_lo, task_hi, voter_key) DO UPDATE
         SET winner = excluded.winner, answered_by = excluded.answered_by, answered_at = excluded.answered_at, named = excluded.named`,
      { setId, lo, hi, winner: input.winner, voter: voterKey(ctx.userId), userId: ctx.userId, now, named: isNamed(db, setId) ? 1 : 0 },
    );
    return { a: lo, b: hi, winner: input.winner, answeredBy: ctx.userId, answeredAt: now };
  });
}

/** Take the caller's own answer back (the undo): the pair becomes their question again. 404 when they had not answered it. */
export function undoChoice(db: Db, ctx: { userId: number }, setId: number, a: number, b: number): void {
  requireSet(db, setId);
  const { changes } = db.run(
    'DELETE FROM prioritization_comparisons WHERE set_id = :setId AND task_lo = :lo AND task_hi = :hi AND voter_key = :voter',
    { setId, lo: Math.min(a, b), hi: Math.max(a, b), voter: voterKey(ctx.userId) },
  );
  if (changes === 0) throw notFound('Answer');
}

/**
 * The caller's own answers; in a named set (see isNamed) also the others' that were named when cast, each with who
 * gave it. An answer given while the set was anonymous is never returned to anyone else. In an anonymous set
 * nobody else's answer, nor an id of anyone else, is returned.
 */
export function listChoices(db: Db, ctx: { userId: number }, setId: number): PrioritizeChoiceDTO[] {
  requireSet(db, setId);
  const named = isNamed(db, setId);
  return db
    .all<{ task_lo: number; task_hi: number; winner: number | null; voter_key: string; answered_by: number | null; answered_at: string }>(
      `SELECT task_lo, task_hi, winner, voter_key, answered_by, answered_at FROM prioritization_comparisons
        WHERE set_id = :setId AND ((:named = 1 AND named = 1) OR voter_key = :voter) ORDER BY id`,
      { setId, named: named ? 1 : 0, voter: voterKey(ctx.userId) },
    )
    .map((r) => ({ a: r.task_lo, b: r.task_hi, winner: r.winner, answeredBy: r.answered_by, answeredAt: r.answered_at }));
}

/** The ranking so far, every item of the set (deleted ones included, marked), best first. */
export function getResult(db: Db, ctx: { userId: number }, setId: number): PrioritizeResultDTO {
  const row = requireSet(db, setId);
  const items = readItems(db, setId);
  const answers = readPooledAnswers(db, setId);
  const ids = items.map((i) => i.taskId);
  const byId = new Map(items.map((i) => [i.taskId, i]));
  const ranked = rank(ids, answers);
  const done = nextPair(ids, answers, items.filter((i) => !i.deleted).map((i) => i.taskId)) === null;
  return {
    set: setDTO(db, row, ctx.userId),
    done,
    items: ranked.map((r) => ({
      ...byId.get(r.id)!,
      position: r.position,
      score: r.score,
      wins: r.wins,
      losses: r.losses,
      ties: r.ties,
    })),
  };
}

/**
 * Confirm the result: write each existing task's place (1..n among the live tasks) to tasks.priority_rank and the set to
 * priority_set_id (the latest confirmed set wins; tasks outside this set keep what they had). `rank` is not
 * touched. Needs every question answered unless `allowIncomplete`. Admins only (the gate). Each task whose
 * priority rank changes gets a `task.updated` activity entry and a new updated_at, like any field edit
 * (Gary, 2026-11-27). Returns the result as written.
 */
export function confirmResult(db: Db, actor: { userId: number }, setId: number, input: PrioritizeConfirmInput): PrioritizeResultDTO {
  db.tx(() => {
    const result = getResult(db, actor, setId);
    if (!result.done && !input.allowIncomplete) {
      throw conflict('Some pairs are still open. Finish the questions, or confirm with allowIncomplete.');
    }
    const now = nowIso();
    // Renumbered 1..n over the tasks that still exist, so a deleted task leaves no gap (Gary, 2026-11-27).
    const rows = result.items.filter((i) => !i.deleted).map((i, n) => ({ id: i.taskId, position: n + 1 }));
    const before = new Map(
      db
        .all<{ id: number; project_id: number; title: string; priority_rank: number | null; ref: string }>(
          `SELECT t.id, t.project_id, t.title, t.priority_rank,
                  (SELECT key FROM projects WHERE id = t.project_id) || '-' || t.number AS ref
             FROM tasks t WHERE t.id IN (SELECT json_extract(value, '$.id') FROM json_each(:rows))`,
          { rows: JSON.stringify(rows) },
        )
        .map((t) => [t.id, t]),
    );
    db.run(
      `UPDATE tasks SET priority_rank = (SELECT json_extract(value, '$.position') FROM json_each(:rows) WHERE json_extract(value, '$.id') = tasks.id),
                        priority_set_id = :setId, updated_at = :now
        WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(:rows))`,
      { rows: JSON.stringify(rows), setId, now },
    );
    for (const { id, position } of rows) {
      const t = before.get(id);
      if (!t) continue;
      const change = valueChange('priorityRank', t.priority_rank, position);
      if (!change) continue;
      recordActivity(db, {
        userId: actor.userId,
        projectId: t.project_id,
        taskId: id,
        entityType: 'task',
        entityId: id,
        action: 'task.updated',
        data: { changes: [change], title: t.title, ref: t.ref, prioritySetId: setId, prioritySetName: result.set.name },
        createdAt: now,
      });
    }
    db.run('UPDATE prioritization_sets SET confirmed_at = :now WHERE id = :setId', { setId, now });
  });
  return getResult(db, actor, setId);
}

/** A project's voting setting (Gary, 2026-12-28): named or anonymous results, anonymous by default. */
export function getProjectSettings(db: Db, projectId: number): PrioritizeProjectSettingsDTO {
  const p = db.get<{ id: number; named: number }>('SELECT id, prioritize_named_votes AS named FROM projects WHERE id = :projectId', { projectId });
  if (!p) throw notFound('Project');
  return { projectId: p.id, namedVotes: p.named === 1 };
}

/** Change it. Admins only (the route's check). Turning it on names only votes cast from then on; turning it off hides every name. */
export function setProjectSettings(db: Db, projectId: number, input: PrioritizeProjectSettingsInput): PrioritizeProjectSettingsDTO {
  getProjectSettings(db, projectId);
  db.run('UPDATE projects SET prioritize_named_votes = :named WHERE id = :projectId', { projectId, named: input.namedVotes ? 1 : 0 });
  return getProjectSettings(db, projectId);
}
