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

export interface Rule { name: string; pattern: RegExp }

// Built from parts so this file is not itself a hit for anything that greps for the values.
const dot = '\\.';
export const RULES: Rule[] = [
  { name: 'our product domain', pattern: new RegExp(`lyren${dot}app\\b`, 'i') },
  { name: 'our instance domain', pattern: new RegExp(`myhm` + `biz`, 'i') },
  { name: 'our org name', pattern: new RegExp(`hostedin` + `thebarn`, 'i') },
  { name: 'our brand domain', pattern: new RegExp(`hostedin` + `thebarn${dot}com`, 'i') },
  // Plan names next to a number: `free: 5`, `team = 25`, `business: 100`, `plan: 'team', limit 25`.
  { name: 'plan limit constant', pattern: /\b(free|team|business)\w*\s*[:=]\s*\d+/i },
  { name: 'plan limit constant', pattern: /\b(plan|tier)\w*(members|seats|users|limit)\w*\s*[:=]\s*\d+/i },
  // Prices: a currency amount, or a price/amount constant.
  { name: 'price literal', pattern: /(?<!\w)[$€£]\s?(\d{2,}|\d\.\d{2})\b/ },
  { name: 'price constant', pattern: /\b(price|cents|amount)\w*\s*[:=]\s*\d+/i },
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
      if (rule.pattern.test(f.text)) hits.push(`${f.rel} :: ${rule.name}`);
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
      "const label = '$12';",
      'const priceCents = 1200;',
      "const p = 'pri_" + "01h8abcdefghijklmnopqrstuv';",
    ];
    for (const text of planted) {
      expect(scan([{ rel: 'server/src/planted.ts', text }]), text).not.toEqual([]);
    }
  });

  it('does not flag ordinary code', () => {
    const ok = ["const free = items.filter(Boolean);", 'const title = t("plan.free");', "const n = 5;"];
    for (const text of ok) expect(scan([{ rel: 'x.ts', text }]), text).toEqual([]);
  });
});
