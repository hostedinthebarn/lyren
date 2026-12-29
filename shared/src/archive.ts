// The space archive, format version 2 (design §8.2): the portable form of one space, the same on both
// runtimes, and how data moves between instances. Its rows have the v1 shapes (./export.ts), with original ids,
// except that every user reference (tasks' createdBy and assigneeId, comments' and work logs' authorId, activity's actorId,
// and the provenance `importedBy` of comments, work logs and activity) is null or the id of one of `users`:
// positive for accounts, negative for placeholders ("former members" known by name only). The archive is
// written gzip-compressed (archiveFileName); an import also takes it, and v1 exports, uncompressed (isGzip).
// Shapes only: the server checks referential integrity, the users included (server/src/space/archive/).

import { z } from 'zod';
import { ESTIMATE_UNITS } from './constants';
import {
  EXPORT_TABLES,
  exportIdSchema,
  exportRowSchemasFor,
  exportTableList,
  exportTimestampSchema,
  IMPORT_INT_MAX,
  type ExportTable,
} from './export';

export const ARCHIVE_FORMAT = 'lyren-plan-space';
export const ARCHIVE_FORMAT_VERSION = 2;
/** The format of today's v1 exports, which an import still takes. */
export const EXPORT_FORMAT = 'lyren-plan-export';

/** Users an archive lists at most. */
export const ARCHIVE_USERS_MAX = 10_000;

/** A user reference of an archive: an id of its `users`, never 0, within ±IMPORT_INT_MAX. */
export const archiveUserRefSchema = z
  .number()
  .int()
  .min(-IMPORT_INT_MAX)
  .max(IMPORT_INT_MAX)
  .refine((v) => v !== 0, 'Must not be 0');

/** One of an archive's users: an account (positive id) or a placeholder (negative id). */
export const archiveUserSchema = z.object({
  id: archiveUserRefSchema,
  kind: z.enum(['account', 'placeholder']),
  displayName: z.string().trim().min(1).max(200),
  /** The mirror's address of a live account; normalized when it is used, and treated as null when invalid. */
  email: z.string().max(320).nullable(),
});

/** Who an earlier import attributed a row to someone else for (design §8.6), kept through the archive. */
const provenance = {
  importedBy: archiveUserRefSchema.nullable().optional(),
  importedAt: exportTimestampSchema.nullable().optional(),
};

const rows = exportRowSchemasFor(archiveUserRefSchema);

/** One row of each table of an archive (checked one at a time, as a v1 export's are). */
export const archiveRowSchemas = {
  ...rows,
  /**
   * `blockedBy`: the task's blockers (task dependencies); `assigneeId`: its assignee, one of `users`
   * (docs/design/task-assignees.md). Each is absent in archives written before it, and when it has no value.
   */
  tasks: rows.tasks.extend({
    blockedBy: z.array(exportIdSchema).max(10_000).optional(),
    assigneeId: archiveUserRefSchema.nullable().optional(),
    /** The confirmed priority rank and its set (HL-5); absent in archives written before them, and when null. */
    priorityRank: z.number().int().min(1).max(10_000).optional(),
    prioritySetId: exportIdSchema.optional(),
  }),
  /** Whether the project's prioritization results name who voted (HL-10); absent in older archives, and when false. */
  projects: rows.projects.extend({ prioritizeNamedVotes: z.boolean().optional() }),
  comments: rows.comments.extend(provenance),
  worklogs: rows.worklogs.extend(provenance),
  activity: rows.activity.extend(provenance),
};

/**
 * Pairwise prioritization (HL-5), an optional key of the archive, so the format version stays 2: the sets, the
 * tasks each holds (with the ref and title it had then; a task may no longer exist) and the answers given. The
 * people who made the sets and answers are not carried: an import leaves them empty. A comparison's `voter` (HL-10) is
 * a number that tells voters of one set apart, with no identity; absent in files written before voting, where it
 * reads as 0. Each project's `prioritizeNamedVotes` setting rides on the project row.
 */
export const archivePrioritizationSchema = z.object({
  sets: z
    .array(
      z.object({
        id: exportIdSchema,
        name: z.string().max(200),
        scopeType: z.enum(['project', 'epic', 'tasks']),
        scopeId: exportIdSchema.nullable(),
        createdAt: exportTimestampSchema,
        confirmedAt: exportTimestampSchema.nullable(),
      }),
    )
    .max(10_000),
  items: z
    .array(
      z.object({
        setId: exportIdSchema,
        taskId: exportIdSchema,
        ref: z.string().max(100),
        title: z.string().max(1000),
        addedAt: exportTimestampSchema,
      }),
    )
    .max(600_000),
  comparisons: z
    .array(
      z.object({
        id: exportIdSchema,
        setId: exportIdSchema,
        taskLo: exportIdSchema,
        taskHi: exportIdSchema,
        winner: exportIdSchema.nullable(),
        voter: z.number().int().min(0).max(10_000).optional(),
        answeredAt: exportTimestampSchema,
      }),
    )
    .max(1_000_000),
});
export type ArchivePrioritization = z.output<typeof archivePrioritizationSchema>;

/**
 * Custom field definitions (GEN-483, migration 7): optional, absent when the space has none, so archives written
 * before fields are what they were. Ids are the space's own, like every other row's.
 */
export const archiveFieldDefSchema = z.object({
  id: exportIdSchema,
  key: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(80),
  type: z.enum(['number', 'text', 'date', 'select']),
  scope: z.enum(['all', 'task', 'epic', 'milestone', 'project']),
  position: z.number().int().min(0).max(IMPORT_INT_MAX),
  archivedAt: exportTimestampSchema.nullable(),
  createdAt: exportTimestampSchema,
  updatedAt: exportTimestampSchema,
});

/**
 * A field's value on one entity (GEN-483). `valueNum` holds a number, `valueText` text; the server checks that the
 * one matches the field's type. `updatedBy` is not carried: a value keeps its time, not who set it.
 */
export const archiveFieldValueSchema = z.object({
  fieldId: exportIdSchema,
  entityType: z.enum(['task', 'epic', 'milestone', 'project']),
  entityId: exportIdSchema,
  valueNum: z.number().finite().nullable(),
  valueText: z.string().max(2000).nullable(),
  updatedAt: exportTimestampSchema,
});

export type ArchiveFieldDef = z.output<typeof archiveFieldDefSchema>;
export type ArchiveFieldValue = z.output<typeof archiveFieldValueSchema>;

/** The fields of an archive besides its users and tables. */
const archiveHeader = {
  format: z.literal(ARCHIVE_FORMAT),
  formatVersion: z.literal(ARCHIVE_FORMAT_VERSION),
  exportedAt: exportTimestampSchema,
  appVersion: z.string().max(50),
  space: z.object({
    id: z.string().max(100),
    name: z.string().trim().min(1).max(200),
    exportedBy: archiveUserRefSchema.nullable(),
  }),
  /** The space's settings (SpaceSettings); other keys are ignored. */
  settings: z.object({
    estimateUnit: z.enum(ESTIMATE_UNITS),
    defaultBoardId: exportIdSchema.nullable(),
  }),
};

export const spaceArchiveSchema = z.object({
  ...archiveHeader,
  users: z.array(archiveUserSchema).max(ARCHIVE_USERS_MAX),
  statuses: exportTableList('statuses', archiveRowSchemas.statuses),
  tags: exportTableList('tags', archiveRowSchemas.tags),
  projects: exportTableList('projects', archiveRowSchemas.projects),
  milestones: exportTableList('milestones', archiveRowSchemas.milestones),
  epics: exportTableList('epics', archiveRowSchemas.epics),
  tasks: exportTableList('tasks', archiveRowSchemas.tasks),
  comments: exportTableList('comments', archiveRowSchemas.comments),
  worklogs: exportTableList('worklogs', archiveRowSchemas.worklogs),
  activity: exportTableList('activity', archiveRowSchemas.activity),
  boards: exportTableList('boards', archiveRowSchemas.boards),
  prioritization: archivePrioritizationSchema.optional(),
  fieldDefs: z.array(archiveFieldDefSchema).max(10_000).optional(),
  fieldValues: z.array(archiveFieldValueSchema).max(1_000_000).optional(),
});

/** An archive with its users and rows left unchecked: the header, and each list within its cap. */
export const archiveFrameSchema = z.object({
  ...archiveHeader,
  users: z.array(z.unknown()).max(ARCHIVE_USERS_MAX),
  fieldDefs: z.array(z.unknown()).max(10_000).optional(),
  fieldValues: z.array(z.unknown()).max(1_000_000).optional(),
  ...(Object.fromEntries(EXPORT_TABLES.map((table) => [table, exportTableList(table, z.unknown())])) as Record<
    ExportTable,
    z.ZodArray<z.ZodUnknown>
  >),
});

export type ArchiveInput = z.input<typeof spaceArchiveSchema>;
export type ArchiveParsed = z.output<typeof spaceArchiveSchema>;

/**
 * A file's formatVersion as a refusal names it: a number, or a string of at most 20 characters, as JSON; null for
 * anything else, which the refusal leaves unnamed, so that it never repeats the file (a version of 4 MB).
 */
export function formatVersionText(value: unknown): string | null {
  return typeof value === 'number' || (typeof value === 'string' && value.length <= 20) ? JSON.stringify(value) : null;
}

/** Whether `bytes` start with the gzip magic bytes 1f 8b (an archive as exported; a .json file is not). */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * The space's name as a file name part: lower-cased, every run of characters outside [a-z0-9] one `-`,
 * trimmed of them, at most 40 characters; `space` when nothing is left.
 */
export function archiveSlug(name: string): string {
  const trim = (s: string) => s.replace(/^-+|-+$/g, '');
  return trim(trim(name.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 40)) || 'space';
}

/** `lyren-space-<slug>-<YYYY-MM-DD>.json.gz`; `date` is the server's UTC date. */
export function archiveFileName(spaceName: string, date: string): string {
  return `lyren-space-${archiveSlug(spaceName)}-${date}.json.gz`;
}
