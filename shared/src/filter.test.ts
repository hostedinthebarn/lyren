// Custom number fields in the reference filter and sort (GEN-274 step 3). The SQL twin is cross-checked on
// randomized data in server/test/contract/services.filter.contract.ts.

import { describe, expect, it } from 'vitest';
import { buildFilterContext, compareTasks, customValueOf, matchesTaskFilter } from './filter';
import { taskFilterSchema, taskSortSchema, type TaskFilter, type TaskSort } from './schemas';
import type { TaskDTO } from './types';

const task = (id: number, custom?: Record<string, number>, rank = 'a0'): TaskDTO => ({
  id, projectId: 1, number: id, ref: `P-${id}`, epicId: null, milestoneId: null, statusId: 1, priority: 0,
  title: 't', description: '', startDate: null, dueDate: null, estimate: null, rank, priorityRank: null, prioritySetId: null, completedAt: null,
  archivedAt: null, createdBy: null, assigneeId: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  tags: [], commentCount: 0, worklogMinutes: 0, blockedBy: [], blocks: [], adjustedStartDate: null,
  adjustedDueDate: null, slipDays: 0, ...(custom ? { custom } : {}),
});

const ctx = buildFilterContext({
  statuses: [{ id: 1, category: 'unstarted' }],
  projects: [{ id: 1, status: 'active' }],
  today: '2026-10-13',
  weekStartsOn: 1,
});
const sctx = { statusPositionById: new Map([[1, 0]]) };
const ids = (tasks: TaskDTO[], f: TaskFilter) => tasks.filter((t) => matchesTaskFilter(t, f, ctx)).map((t) => t.id);

const tasks = [task(1), task(2, { effort: -1 }), task(3, { effort: 0 }), task(4, { effort: 2.5 }), task(5, { effort: 2.5 }), task(6, { effort: 8 })];

describe('custom filter', () => {
  it('min and max are inclusive; a task without a value fails a bound', () => {
    expect(ids(tasks, { custom: [{ key: 'effort', min: 2.5 }] })).toEqual([4, 5, 6]);
    expect(ids(tasks, { custom: [{ key: 'effort', max: 0 }] })).toEqual([2, 3]);
    expect(ids(tasks, { custom: [{ key: 'effort', min: 2.5, max: 2.5 }] })).toEqual([4, 5]);
    expect(ids(tasks, { custom: [{ key: 'effort', min: 3, max: 1 }] })).toEqual([]);
  });
  it('hasValue true/false', () => {
    expect(ids(tasks, { custom: [{ key: 'effort', hasValue: true }] })).toEqual([2, 3, 4, 5, 6]);
    expect(ids(tasks, { custom: [{ key: 'effort', hasValue: false }] })).toEqual([1]);
    expect(ids(tasks, { custom: [{ key: 'effort', hasValue: false, min: 0 }] })).toEqual([]);
  });
  it('an empty list and an unknown key constrain nothing / nothing matches', () => {
    expect(ids(tasks, { custom: [] })).toHaveLength(6);
    expect(ids(tasks, { custom: [{ key: 'other', min: 0 }] })).toEqual([]);
    expect(ids(tasks, { custom: [{ key: 'other', hasValue: false }] })).toHaveLength(6);
  });
  it('reads own keys only (constructor is a legal key)', () => {
    expect(customValueOf(task(1, { effort: 1 }), 'constructor')).toBeNull();
    expect(ids(tasks, { custom: [{ key: 'constructor', hasValue: true }] })).toEqual([]);
  });
  it('the schema bounds the entries and refuses stray keys', () => {
    expect(taskFilterSchema.safeParse({ custom: [{ key: 'Effort' }] }).success).toBe(false);
    expect(taskFilterSchema.safeParse({ custom: [{ key: 'effort', min: Infinity }] }).success).toBe(false);
    expect(taskFilterSchema.safeParse({ custom: [{ key: 'effort', extra: 1 }] }).success).toBe(false);
    expect(taskFilterSchema.safeParse({ custom: Array.from({ length: 11 }, () => ({ key: 'effort' })) }).success).toBe(false);
    expect(taskFilterSchema.safeParse({ custom: [{ key: 'effort', min: 1, max: 2, hasValue: true }] }).success).toBe(true);
  });
});

describe('custom sort', () => {
  const order = (sort: TaskSort) => [...tasks].sort((a, b) => compareTasks(a, b, sort, sctx)).map((t) => t.id);
  it('ascending and descending, no value always last, ties by rank then id', () => {
    expect(order({ field: 'custom', key: 'effort', dir: 'asc' })).toEqual([2, 3, 4, 5, 6, 1]);
    expect(order({ field: 'custom', key: 'effort', dir: 'desc' })).toEqual([6, 4, 5, 3, 2, 1]);
    const ranked = [task(7, { effort: 1 }, 'a2'), task(8, { effort: 1 }, 'a1')];
    expect(ranked.sort((a, b) => compareTasks(a, b, { field: 'custom', key: 'effort', dir: 'desc' }, sctx)).map((t) => t.id)).toEqual([8, 7]);
  });
  it('the schema needs a key for a custom sort and still parses the built-in ones', () => {
    expect(taskSortSchema.safeParse({ field: 'custom', dir: 'asc' }).success).toBe(false);
    expect(taskSortSchema.safeParse({ field: 'custom', key: 'effort', dir: 'asc' }).success).toBe(true);
    expect(taskSortSchema.safeParse({ field: 'dueDate', dir: 'desc' }).success).toBe(true);
    expect(taskSortSchema.safeParse({ field: 'bogus', dir: 'desc' }).success).toBe(false);
  });
});
