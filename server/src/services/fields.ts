// Custom fields (GEN-274, step 1): the space's field definitions and the values they hold. Only `number` fields
// and only tasks are wired here; the table design (migration 7) already takes text, date and select and the other
// kinds (epics, milestones, projects), which follow without a migration of existing data.
//
// Rules (Gary, 2026-12-09): an admin creates, renames and archives definitions, a member writes values, a viewer
// writes nothing (the routes gate that, as for any task write). A value of null clears it (the row is deleted).
// Values of a task go with the task: a trigger of migration 7 deletes them with the row, cascades included.
// A change of values is part of the task's one change-history entry (`custom:<key>` changes), so a bulk write
// logs one entry per task.

import type { CustomValues, FieldDefDTO, FieldScope } from '@shared/types';
import type { FieldDefCreateInput, FieldDefUpdateInput } from '@shared/schemas';
import { atLeast, type SpaceRole } from '@shared/roles';
import type { FieldChange } from '@shared/types';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../http/errors';
import { jsonList, nowIso } from './sql';

/** The entity kinds a value can belong to (migration 7's CHECK). Only 'task' is wired in the service. */
export type FieldEntity = 'task' | 'epic' | 'milestone' | 'project';

interface FieldDefRow {
  id: number;
  key: string;
  name: string;
  type: 'number' | 'text' | 'date' | 'select';
  scope: FieldScope;
  position: number;
  archived_at: string | null;
}

const toDTO = (r: FieldDefRow): FieldDefDTO => ({
  id: r.id,
  key: r.key,
  name: r.name,
  type: r.type,
  scope: r.scope,
  position: r.position,
  archivedAt: r.archived_at,
});

function requireAdmin(role: SpaceRole): void {
  if (!atLeast(role, 'admin')) throw forbidden('Only an admin can change field definitions');
}

export function listFieldDefs(db: Db, opts: { includeArchived?: boolean } = {}): FieldDefDTO[] {
  const where = opts.includeArchived ? '' : 'WHERE archived_at IS NULL';
  return db.all<FieldDefRow>(`SELECT * FROM field_defs ${where} ORDER BY position, id`).map(toDTO);
}

function requireDef(db: Db, id: number): FieldDefRow {
  const row = db.get<FieldDefRow>('SELECT * FROM field_defs WHERE id = :id', { id });
  if (!row) throw notFound('Field');
  return row;
}

/** Admin only. The type is `number` (the schema refuses the rest for now); the key is unique, even among archived fields. */
export function createFieldDef(db: Db, role: SpaceRole, input: FieldDefCreateInput): FieldDefDTO {
  requireAdmin(role);
  return db.tx(() => {
    if (db.get('SELECT 1 FROM field_defs WHERE key = :key', { key: input.key })) {
      throw conflict(`A field with the key “${input.key}” already exists`);
    }
    const now = nowIso();
    const position = (db.get<{ p: number | null }>('SELECT MAX(position) AS p FROM field_defs')?.p ?? -1) + 1;
    const id = db.run(
      `INSERT INTO field_defs (key, name, type, scope, position, created_at, updated_at)
       VALUES (:key, :name, :type, :scope, :position, :now, :now)`,
      { key: input.key, name: input.name, type: input.type, scope: input.scope ?? 'all', position, now },
    ).lastInsertRowid;
    return toDTO(requireDef(db, id));
  });
}

/** Admin only: rename, or archive / restore. The key and type never change (values depend on them). */
export function updateFieldDef(db: Db, role: SpaceRole, id: number, input: FieldDefUpdateInput): FieldDefDTO {
  requireAdmin(role);
  return db.tx(() => {
    const row = requireDef(db, id);
    const archivedAt = input.archived === undefined ? row.archived_at : input.archived ? (row.archived_at ?? nowIso()) : null;
    const name = input.name ?? row.name;
    if (name !== row.name || archivedAt !== row.archived_at) {
      db.run('UPDATE field_defs SET name = :name, archived_at = :archivedAt, updated_at = :now WHERE id = :id', {
        id,
        name,
        archivedAt,
        now: nowIso(),
      });
    }
    return toDTO(requireDef(db, id));
  });
}

/** Admin only. Deletes the definition and, by cascade, every value of it. */
export function deleteFieldDef(db: Db, role: SpaceRole, id: number): void {
  requireAdmin(role);
  db.tx(() => {
    requireDef(db, id);
    db.run('DELETE FROM field_defs WHERE id = :id', { id });
  });
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** The values of many entities of one kind, keyed by entity id then field key. Entities with none are absent. */
export function readCustomValues(db: Db, entity: FieldEntity, ids: readonly number[]): Map<number, CustomValues> {
  const out = new Map<number, CustomValues>();
  if (ids.length === 0) return out;
  const rows = db.all<{ entity_id: number; key: string; value_num: number | null }>(
    `SELECT v.entity_id, d.key, v.value_num
       FROM json_each(:ids) j
       CROSS JOIN field_values v ON v.entity_type = :entity AND v.entity_id = j.value
       JOIN field_defs d ON d.id = v.field_id
      WHERE d.archived_at IS NULL AND d.type = 'number' AND v.value_num IS NOT NULL
      ORDER BY v.entity_id, d.position, d.id`,
    { ids: jsonList(ids), entity },
  );
  for (const r of rows) {
    const values = out.get(r.entity_id) ?? {};
    values[r.key] = r.value_num!;
    out.set(r.entity_id, values);
  }
  return out;
}

export interface CustomWritePlan {
  writes: Array<{ fieldId: number; value: number | null }>;
  changes: FieldChange[];
}

/**
 * Check a `custom` patch against the definitions and the entity's current values; nothing is written. Unknown,
 * archived or wrong-scope keys are a 400 naming the key; only a changed value is in the plan, so setting the
 * same number again changes nothing (and logs nothing).
 */
export function planCustomWrite(
  db: Db,
  entity: FieldEntity,
  entityId: number,
  patch: Record<string, number | null> | undefined,
  path: (field: string) => string = (f) => f,
): CustomWritePlan {
  const plan: CustomWritePlan = { writes: [], changes: [] };
  const keys = patch ? Object.keys(patch) : [];
  if (keys.length === 0) return plan;
  const defs = new Map(
    db
      .all<FieldDefRow>(`SELECT * FROM field_defs WHERE key IN (SELECT value FROM json_each(:keys))`, { keys: jsonList(keys) })
      .map((d) => [d.key, d]),
  );
  // A Map, not the plain object: a key such as `constructor` must not find Object.prototype's property.
  const current = new Map(Object.entries(readCustomValues(db, entity, [entityId]).get(entityId) ?? {}));
  for (const key of keys) {
    const def = defs.get(key);
    const where = path(`custom.${key}`);
    if (!def || def.archived_at !== null) throw badRequest(`Unknown field “${key}”`, [{ path: where, message: 'No such field' }]);
    if (def.type !== 'number') throw badRequest(`Field “${key}” is not a number field`, [{ path: where, message: 'Not a number field' }]);
    if (def.scope !== 'all' && def.scope !== entity) {
      throw badRequest(`Field “${key}” doesn't apply to ${entity}s`, [{ path: where, message: `Applies to ${def.scope} only` }]);
    }
    const value = patch![key]!;
    const before = current.get(key) ?? null;
    if (value === before) continue;
    plan.writes.push({ fieldId: def.id, value });
    plan.changes.push({ field: `custom:${key}`, from: before, to: value });
  }
  return plan;
}

/** Apply a plan from planCustomWrite (inside the caller's transaction). */
export function writeCustomValues(db: Db, entity: FieldEntity, entityId: number, plan: CustomWritePlan, userId: number | null): void {
  const now = nowIso();
  for (const w of plan.writes) {
    if (w.value === null) {
      db.run('DELETE FROM field_values WHERE field_id = :fieldId AND entity_type = :entity AND entity_id = :entityId', {
        fieldId: w.fieldId,
        entity,
        entityId,
      });
    } else {
      db.run(
        `INSERT INTO field_values (field_id, entity_type, entity_id, value_num, updated_at, updated_by)
         VALUES (:fieldId, :entity, :entityId, :value, :now, :userId)
         ON CONFLICT (field_id, entity_type, entity_id) DO UPDATE
           SET value_num = excluded.value_num, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        { fieldId: w.fieldId, entity, entityId, value: w.value, now, userId },
      );
    }
  }
}

/**
 * The ids of the number fields a task filter or sort names, by key. An unknown, archived, non-number or
 * non-task key is a 400 naming it (not an empty list: a typo would look like "no tasks").
 */
export function resolveTaskFieldIds(db: Db, keys: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (keys.length === 0) return out;
  const defs = new Map(
    db
      .all<FieldDefRow>('SELECT * FROM field_defs WHERE key IN (SELECT value FROM json_each(:keys))', { keys: jsonList(keys) })
      .map((d) => [d.key, d]),
  );
  for (const key of new Set(keys)) {
    const def = defs.get(key);
    if (!def || def.archived_at !== null) throw badRequest(`Unknown field “${key}”`, [{ path: `custom.${key}`, message: 'No such field' }]);
    if (def.type !== 'number') throw badRequest(`Field “${key}” is not a number field`, [{ path: `custom.${key}`, message: 'Not a number field' }]);
    if (def.scope !== 'all' && def.scope !== 'task') {
      throw badRequest(`Field “${key}” doesn't apply to tasks`, [{ path: `custom.${key}`, message: `Applies to ${def.scope} only` }]);
    }
    out.set(key, def.id);
  }
  return out;
}
