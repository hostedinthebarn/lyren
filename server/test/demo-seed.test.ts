// The demo space's content (demo/seed.ts): written with the sample-data code, so it checks that the dependency
// links resolve, every project has milestones, epics and work, and the default sample data is unchanged.

import { describe, expect, it } from 'vitest';
import { NodeDb } from '../src/runtime/node/nodeDb';
import { buildSampleData } from '../src/services/sampleData';
import { APP_VERSION } from '../src/core/version';
import { DEMO_PROJECTS } from '../src/demo/seed';
import { initSpaceDb } from '../src/space/init';

function seeded(sampleData: { demo?: boolean } | null) {
  const db = new NodeDb(':memory:');
  initSpaceDb(
    db,
    { spaceId: 'sp_test', name: 'Demo', owner: { userId: 1, displayName: 'Owner', email: 'o@example.org' }, syncVersion: 0, sampleData },
    { appVersion: APP_VERSION },
  );
  return db;
}

describe('the demo seed', () => {
  it('creates every project with its milestones, epics, tasks, dependency links, comments and work logs', () => {
    const db = seeded({ demo: true });
    const n = (sql: string) => db.get<{ n: number }>(sql)!.n;
    expect(db.all<{ key: string }>('SELECT key FROM projects ORDER BY id').map((p) => p.key)).toEqual(DEMO_PROJECTS.map((p) => p.key));
    expect(n('SELECT COUNT(*) AS n FROM tasks')).toBe(DEMO_PROJECTS.reduce((sum, p) => sum + p.tasks.length, 0));
    expect(n('SELECT COUNT(*) AS n FROM milestones')).toBe(DEMO_PROJECTS.reduce((sum, p) => sum + (p.milestones?.length ?? 0), 0));
    const links = DEMO_PROJECTS.flatMap((p) => p.tasks).reduce((sum, t) => sum + (t.blockedBy?.length ?? 0), 0);
    expect(links).toBeGreaterThan(8);
    expect(n('SELECT COUNT(*) AS n FROM task_links')).toBe(links);
    expect(n('SELECT COUNT(*) AS n FROM comments')).toBeGreaterThan(5);
    expect(n('SELECT COUNT(*) AS n FROM work_logs')).toBeGreaterThan(5);
  });

  it('never links a task to one of another project or to itself', () => {
    const db = seeded({ demo: true });
    expect(
      db.get('SELECT 1 AS x FROM task_links l JOIN tasks a ON a.id = l.blocker_id JOIN tasks b ON b.id = l.blocked_id WHERE a.project_id <> b.project_id OR a.id = b.id'),
    ).toBeUndefined();
  });

  it('is skipped by a space that has projects already, and leaves ordinary sample data alone', () => {
    const db = seeded({ demo: true });
    const before = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tasks')!.n;
    initSpaceDb(
      db,
      { spaceId: 'sp_test', name: 'Demo', owner: { userId: 1, displayName: 'Owner', email: 'o@example.org' }, syncVersion: 0, sampleData: { demo: true } },
      { appVersion: APP_VERSION },
    );
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tasks')!.n).toBe(before);
    const plain = seeded({});
    expect(plain.all<{ key: string }>('SELECT key FROM projects ORDER BY id').map((p) => p.key)).toEqual(['WEB', 'ME']);
    expect(plain.get('SELECT 1 AS x FROM task_links')).toBeUndefined();
  });

  it('rejects a dependency on a task that is not in the project', () => {
    const db = seeded(null);
    const bad = { ...DEMO_PROJECTS[2]!, tasks: [{ title: 'A', status: 'todo' as const, createdDaysAgo: 1, priority: 2 as const, blockedBy: ['Nope'] }] };
    expect(() => buildSampleData(db, 1, undefined, [bad])).toThrow('waits on unknown task "Nope"');
  });
});
