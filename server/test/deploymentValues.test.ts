// HL-12 guard: our deployment's values (domains, org names, plan limits, prices) are configuration, never
// literals in server/src, web/src or shared/src (SPEC §4). Instance values come from env or settings
// (PUBLIC_URL, INSTANCE_NAME, WEBAUTHN_RP_ID, the mail settings); plan limits and prices from configuration.
// Tests and READMEs (any .md) are excluded. KNOWN is a ratchet: it may only shrink. Never add to it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCAN_DIRS = ['server/src', 'web/src', 'shared/src'];
const SOURCE = /\.(ts|tsx|js|mjs|cjs|css|html|json)$/;
const TEST_FILE = /\.test\.(ts|tsx|js|mjs)$/;

export interface Rule { name: string; pattern: RegExp; skipReplacements?: boolean }

// After a name: an optional closing quote and TypeScript type, then `:` or `=`.
const ASSIGNED = `["']?\\s*(?::\\s*number\\s*=|[:=])\\s*`;
// `x.replace(/a/, '$12')`: there `$12` is a capture group, not a price, so `$1` to `$99` are dropped from that string first.
const REPLACEMENT = /(\.replace(?:All)?\(\s*(?:\/(?:\\.|[^/\\\n])+\/[a-z]*|'[^'\n]*'|"[^"\n]*"|[\w.]+)\s*,\s*)(['"`])(?:(?!\2)[^\n])*\2/g;

// Built from parts so this file is not itself a hit for anything that greps for the values.
const dot = '\\.';
export const RULES: Rule[] = [
  { name: 'our product domain', pattern: new RegExp(`lyren${dot}app\\b`, 'i') },
  { name: 'our instance domain', pattern: new RegExp(`myhm` + `biz`, 'i') },
  { name: 'our org name', pattern: new RegExp(`hostedin` + `thebarn`, 'i') },
  { name: 'our brand domain', pattern: new RegExp(`hostedin` + `thebarn${dot}com`, 'i') },
  // A plan name as a whole key or constant: `free: 5`, `"free": 5`, `team: number = 25`. `teamId = 1` is not one.
  { name: 'plan limit constant', pattern: new RegExp(`(?<![\\w$])(free|team|business)${ASSIGNED}\\d`, 'i') },
  // A name with both a plan word and a limit word, in either order: `MAX_TEAM_MEMBERS = 25`, `planSpaces = 5`.
  {
    name: 'plan limit constant',
    pattern: new RegExp(`\\b(?=\\w*(free|team|business|plan|tier))(?=\\w*(members|seats|users|spaces|limit))\\w+${ASSIGNED}\\d`, 'i'),
  },
  // Prices: a currency amount, or a non-zero price or cents constant. A bare number with no such name can't be told
  // from any other number, so it isn't caught.
  { name: 'price literal', pattern: /(?<!\w)[$€£]\s?\d+(\.\d{2})?(?!\w)/, skipReplacements: true },
  { name: 'price constant', pattern: new RegExp(`\\b\\w*([pP]rice|PRICE|\\bcents|[a-z\\d_]Cents|_cents|CENTS)\\w*${ASSIGNED}(?!0+(?:\\.0+)?(?![\\d.]))\\d`) },
  // Merchant-of-record and billing provider identifiers.
  { name: 'billing provider id', pattern: /\b(pri|prod|ctm|sub|txn)_[0-9a-z]{20,}\b/i },
];

// Ratchet: "<relative path> :: <rule name>". Empty today and must stay empty or shrink.
export const KNOWN: string[] = [];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SOURCE.test(name) && !TEST_FILE.test(name)) out.push(full);
  }
}

export function scan(files: Array<{ rel: string; text: string }>): string[] {
  const hits: string[] = [];
  for (const f of files) {
    for (const rule of RULES) {
      const text = rule.skipReplacements ? f.text.replace(REPLACEMENT, (call) => call.replace(/\$\d{1,2}/g, '')) : f.text;
      if (rule.pattern.test(text)) hits.push(`${f.rel} :: ${rule.name}`);
    }
  }
  return [...new Set(hits)].sort();
}

function sourceFiles(): Array<{ rel: string; text: string }> {
  const abs: string[] = [];
  for (const d of SCAN_DIRS) walk(path.join(root, d), abs);
  return abs.map((p) => ({ rel: path.relative(root, p).split(path.sep).join('/'), text: readFileSync(p, 'utf8') }));
}

describe('deployment values stay out of the code (HL-12)', () => {
  it('finds no deployment value outside the KNOWN ratchet', () => {
    expect(KNOWN, 'KNOWN must stay empty (SPEC §4); fix the value instead').toEqual([]);
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(50); // the scan really read the tree
    const unexpected = scan(files).filter((h) => !KNOWN.includes(h));
    expect(unexpected, 'move the value into configuration (SPEC §4); never add it to KNOWN').toEqual([]);
  });

  it('KNOWN has no stale entries', () => {
    const hits = scan(sourceFiles());
    expect(KNOWN.filter((k) => !hits.includes(k))).toEqual([]);
  });

  it('catches a planted literal of every kind (negative test)', () => {
    const planted = [
      "const u = 'https://lyren.app/x';",
      "const h = 'lyren.my" + "hmbiz.com';",
      "const o = 'hostedin" + "thebarn';",
      'const plans = { free: 5, team: 25 };',
      'const planMembers = 100;',
      'const plans = { "free": 5 };',
      "const plans = { 'team': 25 };",
      'const team: number = 25;',
      'const planMembers: number = 100;',
      'const planSpaces = 5;',
      'const freeMembers = 5;',
      'const teamLimit = 25;',
      'const MAX_TEAM_MEMBERS = 25;',
      'const membersLimitTeam = 25;',
      "const label = '$12';",
      "const label = '$5/month';",
      "const label = '$5.00';",
      "const label = '€9';",
      "const s = x.replace(/a/, 'b') + '$12';",
      'const priceCents = 1200;',
      'const priceCents: number = 1200;',
      'const TEAM_PRICE = 12;',
      'const price = 0.99;',
      "template.replace('PRICE', '€12/month');",
      "const p = 'pri_" + "01h8abcdefghijklmnopqrstuv';",
    ];
    for (const text of planted) {
      expect(scan([{ rel: 'server/src/planted.ts', text }]), text).not.toEqual([]);
    }
  });

  it('does not flag ordinary code', () => {
    const ok = ["const free = items.filter(Boolean);", 'const title = t("plan.free");', "const n = 5;",
      'const teamSize = 3;', 'const teamId = 1;', 'const freeze = 0;', 'const amount = 0;', 'let price = 0;', 'let price = 0.00;',
      'const accents = 3;', 'const plan: number = 5;', "x.replace(/a/, '$12');", "x.replaceAll('a', '$1');", "line.replace(pattern, '$1');"];
    for (const text of ok) expect(scan([{ rel: 'x.ts', text }]), text).toEqual([]);
  });
});
