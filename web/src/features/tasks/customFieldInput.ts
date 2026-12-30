// Parsing the text of a custom number field (GEN-274 step 3), as the API accepts it: a finite number within
// ±1e12 (customValuesInput), empty = no value.

export const CUSTOM_VALUE_MAX = 1e12;

export type CustomParseResult = { ok: true; value: number | null } | { ok: false; error: string };

/** 1,500 or 12,000,000.5: commas that group thousands. Read as 1500, never as 1.5. */
const GROUPED = /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;

/** Empty → null (clears the value). Commas group thousands; any other single comma is the decimal mark (2,5). */
export function parseCustomInput(raw: string): CustomParseResult {
  const text = raw.trim();
  const s = GROUPED.test(text) ? text.replaceAll(',', '') : text.replace(',', '.');
  if (!s) return { ok: true, value: null };
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return { ok: false, error: 'Enter a number, e.g. 3 or 2.5' };
  const value = Number(s);
  if (!Number.isFinite(value) || Math.abs(value) > CUSTOM_VALUE_MAX) {
    return { ok: false, error: `Enter a value between -${CUSTOM_VALUE_MAX} and ${CUSTOM_VALUE_MAX}` };
  }
  return { ok: true, value };
}

/** The text a value shows as (empty for none). */
export function customInputText(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}
