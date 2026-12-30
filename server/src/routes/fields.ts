// /api/fields — the space's custom field definitions, read only (GEN-274 step 3). Any role reads them: the task
// detail shows a row per field and the list's sort and filter menus name them. Only the number fields that apply
// to tasks are listed (the only kind the UI handles); archived ones are left out.

import { Hono } from 'hono';
import type { AppEnv, Deps } from '../env';
import { listFieldDefs } from '../services/fields';

export function fieldRoutes({ db }: Deps) {
  const r = new Hono<AppEnv>();
  r.get('/', (c) => c.json(listFieldDefs(db).filter((f) => f.type === 'number' && (f.scope === 'all' || f.scope === 'task'))));
  return r;
}
