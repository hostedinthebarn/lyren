// Custom fields, step 3 (GEN-274): GET /api/fields, and POST /api/tasks/query with a custom sort and filter,
// over HTTP. The SQL ≡ reference cross-check on randomized data is in contract/services.filter.contract.ts.

import { describe, expect, it } from 'vitest';
import type { FieldDefDTO, TaskQueryResult } from '@shared/types';
import { createFieldDef, updateFieldDef } from '../src/services/fields';
import { createTask } from '../src/services/taskMutations';
import { createTestContext } from './helpers';
import { insertProject } from './services.fixtures';

async function setup() {
  const ctx = createTestContext();
  const { client, user } = await ctx.signedIn();
  const projectId = insertProject(ctx.db, 'WEB');
  const actor = { userId: user.id };
  const effort = createFieldDef(ctx.db, 'admin', { key: 'effort', name: 'Effort', type: 'number' });
  const make = (title: string, custom?: Record<string, number>) => createTask(ctx.db, actor, { projectId, title, custom }).id;
  return { ...ctx, client, effort, make };
}

describe('GET /api/fields', () => {
  it('lists the live number fields for tasks, in order, and none when there are none', async () => {
    const { client, db, effort } = await setup();
    createFieldDef(db, 'admin', { key: 'epic_only', name: 'Epic only', type: 'number', scope: 'epic' });
    const old = createFieldDef(db, 'admin', { key: 'old', name: 'Old', type: 'number' });
    updateFieldDef(db, 'admin', old.id, { archived: true });
    const res = await client.get<FieldDefDTO[]>('/api/fields');
    expect(res.status).toBe(200);
    expect(res.body.map((f) => f.key)).toEqual(['effort']);
    expect(res.body[0]!.id).toBe(effort.id);
  });
});

describe('POST /api/tasks/query with a custom field', () => {
  it('sorts, filters a range and "has no value"', async () => {
    const { client, make } = await setup();
    const a = make('a', { effort: 3 });
    const b = make('b');
    const c = make('c', { effort: 1.5 });
    const d = make('d', { effort: 3 });
    const q = async (body: unknown) => (await client.post<TaskQueryResult>('/api/tasks/query', body)).body.tasks.map((t) => t.id);
    expect(await q({ sort: { field: 'custom', key: 'effort', dir: 'asc' } })).toEqual([c, a, d, b]);
    expect(await q({ sort: { field: 'custom', key: 'effort', dir: 'desc' } })).toEqual([a, d, c, b]);
    expect(await q({ filter: { custom: [{ key: 'effort', min: 3 }] } })).toEqual([a, d]);
    expect(await q({ filter: { custom: [{ key: 'effort', max: 2 }] } })).toEqual([c]);
    expect(await q({ filter: { custom: [{ key: 'effort', hasValue: false }] } })).toEqual([b]);
  });

  it('a 400 for a key that is unknown or archived, and for a sort without a key', async () => {
    const { client, db, make } = await setup();
    make('a', { effort: 1 });
    for (const body of [
      { sort: { field: 'custom', key: 'nope', dir: 'asc' } },
      { filter: { custom: [{ key: 'nope', min: 1 }] } },
    ]) {
      const res = await client.post('/api/tasks/query', body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Unknown field');
    }
    expect((await client.post('/api/tasks/query', { sort: { field: 'custom', dir: 'asc' } })).status).toBe(400);
    const id = db.get<{ id: number }>("SELECT id FROM field_defs WHERE key = 'effort'")!.id;
    updateFieldDef(db, 'admin', id, { archived: true });
    expect((await client.post('/api/tasks/query', { filter: { custom: [{ key: 'effort', hasValue: true }] } })).status).toBe(400);
  });
});
