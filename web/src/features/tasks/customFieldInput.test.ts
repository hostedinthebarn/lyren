import { describe, expect, it } from 'vitest';
import { customInputText, parseCustomInput } from './customFieldInput';

describe('parseCustomInput', () => {
  it('reads numbers, negatives, decimals and a comma mark', () => {
    expect(parseCustomInput('3')).toEqual({ ok: true, value: 3 });
    expect(parseCustomInput(' -2.5 ')).toEqual({ ok: true, value: -2.5 });
    expect(parseCustomInput('2,5')).toEqual({ ok: true, value: 2.5 });
    expect(parseCustomInput('.5')).toEqual({ ok: true, value: 0.5 });
    expect(parseCustomInput('0')).toEqual({ ok: true, value: 0 });
  });
  it('reads commas that group thousands as thousands, not decimals', () => {
    expect(parseCustomInput('1,500')).toEqual({ ok: true, value: 1500 });
    expect(parseCustomInput('-12,000,000.5')).toEqual({ ok: true, value: -12000000.5 });
    expect(parseCustomInput('0,125')).toEqual({ ok: true, value: 0.125 });
    expect(parseCustomInput('1,50')).toEqual({ ok: true, value: 1.5 });
    expect(parseCustomInput('1,2,3').ok).toBe(false);
  });
  it('treats empty as no value', () => {
    expect(parseCustomInput('')).toEqual({ ok: true, value: null });
    expect(parseCustomInput('   ')).toEqual({ ok: true, value: null });
  });
  it('refuses text and values out of range', () => {
    for (const bad of ['abc', '1e3', '1.2.3', '--1', '2000000000000', '-2000000000000', 'Infinity']) {
      expect(parseCustomInput(bad).ok).toBe(false);
    }
  });
  it('shows a value as text', () => {
    expect(customInputText(null)).toBe('');
    expect(customInputText(undefined)).toBe('');
    expect(customInputText(0)).toBe('0');
    expect(customInputText(2.5)).toBe('2.5');
  });
});
