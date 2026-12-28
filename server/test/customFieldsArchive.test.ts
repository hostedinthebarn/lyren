// Custom fields in the archive (GEN-483): an export carries the definitions and the values, a new-space import and a
// replace import write them back with their ids, a replace of a space by an older archive (no fields keys) is
// refused while values exist, and a file whose values do not match its definitions is refused.

import { describe, expect, it } from 'vitest';
import type { ImportCandidateDTO } from '@shared/types';
import { planImport, writeImport } from '../src/space/archive/commit';
import { validateArchive } from '../src/space/archive/validate';
import { createFieldDef } from '../src/services/fields';
import { createTask } from '../src/services/taskMutations';
import { createDb, insertProject } from './services.fixtures';
import { archiveOf } from './support/archive';

const NOW = '2026-12-28T12:00:00.000Z';

/** A space with an admin-made `estimate` number field, and two tasks holding a value. */
function spaceWithValues() {
  const { db, userId } = createDb();
  const project = insertProject(db, 'ALP', { name: 'Alpha' });
  const estimate = createFieldDef(db, 'admin', { key: 'estimate', name: 'Estimate (h)', type: 'number' });
  const a = createTask(db, { userId }, { projectId: project, title: 'A', custom: { estimate: 5 } });
  const b = createTask(db, { userId }, { projectId: project, title: 'B', custom: { estimate: 0.5 } });
  return { db, userId, estimate, taskIds: [a.id, b.id] };
}

/** Candidate accounts for the mapping: the archive's users all go to `userId`. */
const candidatesFor = (userId: number): ImportCandidateDTO[] => [
  { userId, displayName: 'Owner', email: null, isMember: true } as unknown as ImportCandidateDTO,
];

/** A parsed archive JSON, as a file would give it (a fresh copy each time). */
const fileOf = (db: Parameters<typeof archiveOf>[0]) => JSON.parse(JSON.stringify(archiveOf(db, { exportedAt: NOW })));

/** Plan an import of `file` into a space whose users are all `userId`, then write it. */
function importInto(db: Parameters<typeof archiveOf>[0], userId: number, file: unknown) {
  const archive = validateArchive(file);
  const plan = planImport(archive, {
    mapping: { mapping: archive.users.map((u) => ({ archiveId: u.id, target: { kind: 'user' as const, userId } })) },
    candidates: candidatesFor(userId),
    importerId: userId,
  });
  return writeImport(db, plan, { now: NOW, safety: null });
}

describe('custom fields in the archive (GEN-483)', () => {
  it('an export carries the definitions and the values, with the entities they belong to', () => {
    const { db, estimate, taskIds } = spaceWithValues();
    const archive = archiveOf(db);
    expect(archive.fieldDefs).toEqual([expect.objectContaining({ id: estimate.id, key: 'estimate', type: 'number' })]);
    expect(archive.fieldValues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fieldId: estimate.id, entityType: 'task', entityId: taskIds[0], valueNum: 5 }),
        expect.objectContaining({ fieldId: estimate.id, entityType: 'task', entityId: taskIds[1], valueNum: 0.5 }),
      ]),
    );
    expect(archive.fieldValues).toHaveLength(2);
  });

  it('a space without fields exports no fields keys, as before', () => {
    const { db } = createDb();
    const archive = archiveOf(db) as unknown as Record<string, unknown>;
    expect('fieldDefs' in archive).toBe(false);
    expect('fieldValues' in archive).toBe(false);
  });

  it('a new-space import writes the definitions and the values back, with the same ids', () => {
    const source = spaceWithValues();
    const file = fileOf(source.db);
    const target = createDb();
    importInto(target.db, target.userId, file);
    expect(archiveOf(target.db).fieldDefs).toEqual(file.fieldDefs);
    expect(archiveOf(target.db).fieldValues).toEqual(file.fieldValues);
  });

  it('a replace import keeps the values when the archive carries them', () => {
    const { db, userId } = spaceWithValues();
    const file = fileOf(db);
    importInto(db, userId, file);
    const after = archiveOf(db);
    expect(after.fieldValues).toEqual(file.fieldValues);
    expect(after.fieldDefs).toEqual(file.fieldDefs);
  });

  it('a replace by an archive that predates fields is refused while values exist, and nothing changes', () => {
    const { db, userId } = spaceWithValues();
    const old = fileOf(db);
    delete old.fieldDefs;
    delete old.fieldValues;
    expect(() => importInto(db, userId, old)).toThrow(/custom field value/);
    expect(archiveOf(db).fieldValues).toHaveLength(2);
  });

  it('a replace leaves exactly the archive\'s definitions: the destination\'s own are removed', () => {
    const source = spaceWithValues();
    const file = fileOf(source.db);
    const target = createDb();
    createFieldDef(target.db, 'admin', { key: 'estimate', name: 'Old estimate', type: 'number' });
    createFieldDef(target.db, 'admin', { key: 'size', name: 'Size', type: 'number' });
    importInto(target.db, target.userId, file);
    expect(archiveOf(target.db).fieldDefs).toEqual(file.fieldDefs);
    expect(archiveOf(target.db).fieldDefs?.map((d) => d.key)).toEqual(['estimate']);
  });

  it('an older archive still replaces a space that has no values', () => {
    const { db, userId } = createDb();
    const old = fileOf(db);
    delete old.fieldDefs;
    delete old.fieldValues;
    expect(() => importInto(db, userId, old)).not.toThrow();
  });

  it('refuses a value whose field, entity or type does not fit the file', () => {
    const { db, userId, estimate } = spaceWithValues();
    const base = fileOf(db);
    const cases: Array<[string, (f: any) => void, RegExp]> = [
      ['unknown field', (f) => (f.fieldValues[0].fieldId = 999), /not in fieldDefs/],
      ['missing entity', (f) => (f.fieldValues[0].entityId = 999), /has no task/],
      ['text on a number field', (f) => ((f.fieldValues[0].valueNum = null), (f.fieldValues[0].valueText = 'x')), /takes a number/],
      ['duplicate value', (f) => f.fieldValues.push({ ...f.fieldValues[0] }), /Duplicate value/],
      ['duplicate key', (f) => f.fieldDefs.push({ ...f.fieldDefs[0], id: 77 }), /Duplicate field key/],
    ];
    for (const [name, change, message] of cases) {
      const file = JSON.parse(JSON.stringify(base));
      change(file);
      expect(() => validateArchive(file), name).toThrow(message);
    }
    expect(estimate.id).toBeGreaterThan(0);
    expect(userId).toBeGreaterThan(0);
  });
});
