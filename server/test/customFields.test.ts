// Service tests for custom fields, step 1 (GEN-274): admin-only definitions, number-only type, the task's `custom`
// on read, create, update, duplicate and bulk, one change-history entry per task, null clears, and the delete
// cascade (a task, its project, a field).

import { describe, expect, it } from 'vitest';
import { fieldDefCreateInput, taskCreateInput } from '@shared/schemas';
import type { ActivityData } from '@shared/types';
import type { Db } from '../src/db';
import { createFieldDef, deleteFieldDef, listFieldDefs, updateFieldDef } from '../src/services/fields';
import type { ActivityRow } from '../src/services/rows';
import { bulkUpdateTasks, createTask, deleteTask, duplicateTask, updateTask } from '../src/services/taskMutations';
import { getTaskDTO, getTaskDTOs } from '../src/services/tasks';
import { createDb, insertProject } from './services.fixtures';

function setup() {
  const { db, userId } = createDb();
  const actor = { userId };
  const project = insertProject(db, 'ALP', { name: 'Alpha' });
  const estimate = createFieldDef(db, 'admin', { key: 'estimate', name: 'Estimate (h)', type: 'number' });
  const make = (custom?: Record<string, number | null>) => createTask(db, actor, { projectId: project, title: 'T', custom });
  const history = (taskId: number) =>
    db
      .all<ActivityRow>("SELECT * FROM activity WHERE task_id = :taskId AND action = 'task.updated' ORDER BY id", { taskId })
      .map((r) => (JSON.parse(r.data) as ActivityData).changes);
  return { db, actor, project, estimate, make, history };
}

const values = (db: Db) => db.all<{ entity_type: string; entity_id: number; value_num: number }>('SELECT entity_type, entity_id, value_num FROM field_values ORDER BY entity_id');

describe('field definitions', () => {
  it('only an admin or owner creates, renames, archives or deletes one; nothing is seeded', () => {
    const { db, estimate } = setup();
    const fresh = createDb().db;
    expect(listFieldDefs(fresh)).toEqual([]);
    for (const role of ['member', 'viewer'] as const) {
      expect(() => createFieldDef(fresh, role, { key: 'size', name: 'Size', type: 'number' })).toThrow(/admin/);
      expect(() => updateFieldDef(db, role, estimate.id, { name: 'X' })).toThrow(/admin/);
      expect(() => deleteFieldDef(db, role, estimate.id)).toThrow(/admin/);
    }
    expect(createFieldDef(fresh, 'owner', { key: 'size', name: 'Size', type: 'number' })).toMatchObject({ key: 'size', type: 'number', scope: 'all', archivedAt: null });
    expect(listFieldDefs(db).map((d) => d.key)).toEqual(['estimate']);
  });

  it('accepts the number type only, and unique lower-case keys', () => {
    for (const type of ['text', 'date', 'select', 'boolean']) {
      expect(fieldDefCreateInput.safeParse({ key: 'k', name: 'K', type }).success, type).toBe(false);
    }
    expect(fieldDefCreateInput.safeParse({ key: 'Bad Key', name: 'K', type: 'number' }).success).toBe(false);
    expect(fieldDefCreateInput.safeParse({ key: 'good_key', name: 'K', type: 'number' }).success).toBe(true);
    const { db } = setup();
    expect(() => createFieldDef(db, 'admin', { key: 'estimate', name: 'Again', type: 'number' })).toThrow(/already exists/);
  });

  it('archiving hides a field from reads and refuses new values; restoring brings the values back', () => {
    const { db, estimate, make } = setup();
    const task = make({ estimate: 5 });
    updateFieldDef(db, 'admin', estimate.id, { archived: true });
    expect(listFieldDefs(db)).toEqual([]);
    expect(getTaskDTO(db, task.id).custom).toBeUndefined();
    expect(() => make({ estimate: 1 })).toThrow(/Unknown field/);
    updateFieldDef(db, 'admin', estimate.id, { archived: false });
    expect(getTaskDTO(db, task.id).custom).toEqual({ estimate: 5 });
  });
});

describe('values on tasks', () => {
  it('a task without values has no `custom`; create, update and clear with null', () => {
    const { db, actor, make } = setup();
    const plain = make();
    expect(plain.custom).toBeUndefined();
    const task = make({ estimate: 2.5 });
    expect(task.custom).toEqual({ estimate: 2.5 });
    expect(updateTask(db, actor, task.id, { custom: { estimate: 8 } }).custom).toEqual({ estimate: 8 });
    expect(updateTask(db, actor, task.id, { custom: { estimate: null } }).custom).toBeUndefined();
    expect(values(db)).toEqual([]);
  });

  it('refuses an unknown key and a non-finite or non-number value, naming the key', () => {
    const { db, actor, make } = setup();
    const task = make();
    expect(() => updateTask(db, actor, task.id, { custom: { nope: 1 } })).toThrow(/Unknown field “nope”/);
    expect(taskCreateInput.safeParse({ projectId: 1, title: 'T', custom: { estimate: '3' } }).success).toBe(false);
    expect(taskCreateInput.safeParse({ projectId: 1, title: 'T', custom: { estimate: Infinity } }).success).toBe(false);
    // A refused write leaves nothing behind (the whole update rolls back).
    expect(() => updateTask(db, actor, task.id, { title: 'New', custom: { estimate: 1, nope: 2 } })).toThrow();
    expect(getTaskDTO(db, task.id)).toMatchObject({ title: 'T' });
    expect(values(db)).toEqual([]);
  });

  it('a field scoped to another kind is refused on a task', () => {
    const { db, actor, make } = setup();
    createFieldDef(db, 'admin', { key: 'epic_only', name: 'Epic only', type: 'number', scope: 'epic' });
    expect(() => make({ epic_only: 1 })).toThrow(/doesn't apply to tasks/);
    expect(() => updateTask(db, actor, make().id, { custom: { epic_only: 1 } })).toThrow(/doesn't apply to tasks/);
  });

  it('one change-history entry per task per write, in the same entry as the other changes; the same value logs nothing', () => {
    const { db, actor, make, history } = setup();
    const task = make({ estimate: 1 });
    expect(history(task.id)).toEqual([]); // creation is the task.created entry
    const before = getTaskDTO(db, task.id).updatedAt;
    updateTask(db, actor, task.id, { custom: { estimate: 1 } });
    expect(history(task.id)).toEqual([]);
    expect(getTaskDTO(db, task.id).updatedAt).toBe(before);
    updateTask(db, actor, task.id, { title: 'Renamed', custom: { estimate: 3 } });
    updateTask(db, actor, task.id, { custom: { estimate: null } });
    expect(history(task.id)).toEqual([
      [{ field: 'title', from: 'T', to: 'Renamed' }, { field: 'custom:estimate', from: 1, to: 3 }],
      [{ field: 'custom:estimate', from: 3, to: null }],
    ]);
  });

  it('a bulk write is one entry per task, all or nothing', () => {
    const { db, actor, make, history } = setup();
    const tasks = Array.from({ length: 30 }, () => make());
    const ids = tasks.map((t) => t.id);
    const out = bulkUpdateTasks(db, actor, ids, { custom: { estimate: 4 } });
    expect(out.every((t) => t.custom?.estimate === 4)).toBe(true);
    for (const id of ids) expect(history(id)).toEqual([[{ field: 'custom:estimate', from: null, to: 4 }]]);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM activity WHERE action = 'task.updated'")!.n).toBe(30);
    expect(() => bulkUpdateTasks(db, actor, ids, { custom: { estimate: 9, nope: 1 } })).toThrow(/Unknown field/);
    expect(getTaskDTOs(db, ids).every((t) => t.custom?.estimate === 4)).toBe(true);
  });

  it('a duplicate keeps the original\'s values', () => {
    const { db, actor, make } = setup();
    const copy = duplicateTask(db, actor, make({ estimate: 7 }).id);
    expect(copy.custom).toEqual({ estimate: 7 });
  });
});

describe('keys that are Object.prototype names', () => {
  it('a field keyed `constructor` is unknown until defined, then reads and writes like any other', () => {
    const { db, actor, project, make } = setup();
    const task = make();
    // No field of that key: the value of an inherited property must not count as a current value.
    expect(() => updateTask(db, actor, task.id, { custom: { constructor: 1 } })).toThrow(/Unknown field “constructor”/);
    createFieldDef(db, 'admin', { key: 'constructor', name: 'Constructor', type: 'number' });
    // Setting a field the task has no value for must log a change from null, not from Object's constructor.
    const out = updateTask(db, actor, task.id, { custom: { constructor: 2 } });
    expect(out.custom).toEqual({ constructor: 2 });
    const entry = db
      .all<ActivityRow>("SELECT * FROM activity WHERE task_id = :id AND action = 'task.updated'", { id: task.id })
      .map((r) => (JSON.parse(r.data) as ActivityData).changes);
    expect(entry).toEqual([[{ field: 'custom:constructor', from: null, to: 2 }]]);
    expect(createTask(db, actor, { projectId: project, title: 'U' }).custom).toBeUndefined();
  });
});

describe('delete cascade', () => {
  it('deleting a task deletes its values, and only its own', () => {
    const { db, actor, make } = setup();
    const a = make({ estimate: 1 });
    const b = make({ estimate: 2 });
    deleteTask(db, actor, a.id);
    expect(values(db)).toEqual([{ entity_type: 'task', entity_id: b.id, value_num: 2 }]);
  });

  it('deleting a project (tasks by cascade) and a field delete their values too', () => {
    const { db, actor, project, estimate, make } = setup();
    make({ estimate: 1 });
    make({ estimate: 2 });
    db.run('DELETE FROM projects WHERE id = :project', { project });
    expect(values(db)).toEqual([]);
    const other = insertProject(db, 'BET', { name: 'Beta' });
    createTask(db, actor, { projectId: other, title: 'T', custom: { estimate: 3 } });
    deleteFieldDef(db, 'admin', estimate.id);
    expect(values(db)).toEqual([]);
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
  });
});

describe('over the task routes', () => {
  it('`custom` travels on POST, PATCH, bulk and every read', async () => {
    const { createTestContext } = await import('./helpers');
    const ctx = createTestContext();
    const { client } = await ctx.signedIn();
    const project = insertProject(ctx.db, 'ALP', { name: 'Alpha' });
    createFieldDef(ctx.db, 'admin', { key: 'estimate', name: 'Estimate', type: 'number' });
    const created = await client.post<any>('/api/tasks', { projectId: project, title: 'T', custom: { estimate: 2 } });
    expect(created.status).toBe(201);
    expect(created.body.custom).toEqual({ estimate: 2 });
    const patched = await client.patch<any>(`/api/tasks/${created.body.id}`, { custom: { estimate: 5 } });
    expect(patched.body.custom).toEqual({ estimate: 5 });
    const bulk = await client.post<any>('/api/tasks/bulk', { ids: [created.body.id], patch: { custom: { estimate: 6 } } });
    expect(bulk.status).toBe(200);
    expect(bulk.body.tasks).toHaveLength(1);
    expect(bulk.body.tasks[0].custom).toEqual({ estimate: 6 });
    expect((await client.get<any>(`/api/tasks/${created.body.id}`)).body.custom).toEqual({ estimate: 6 });
    const q = await client.post<any>('/api/tasks/query', {});
    expect(q.body.tasks[0].custom).toEqual({ estimate: 6 });
    const bad = await client.patch<any>(`/api/tasks/${created.body.id}`, { custom: { nope: 1 } });
    expect(bad.status).toBe(400);
  });
});
