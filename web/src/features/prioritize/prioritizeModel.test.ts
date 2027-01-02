import { describe, expect, it } from 'vitest';
import { PRIORITIZE_MAX_ITEMS, PRIORITIZE_UI_MAX_ITEMS } from '@shared/schemas';
import { rankBadgeText } from '../../components/domain/priorityRank';
import { hasSelectionDraft, latestChoice, selectionMessage, selectionState, votersNote } from './prioritizeModel';

describe('selectionState', () => {
  it('needs 2 tasks and at most the shared cap', () => {
    expect(selectionState(0)).toBe('too-few');
    expect(selectionState(1)).toBe('too-few');
    expect(selectionState(2)).toBe('ok');
    expect(selectionState(PRIORITIZE_UI_MAX_ITEMS)).toBe('ok');
    expect(selectionState(PRIORITIZE_UI_MAX_ITEMS + 1)).toBe('too-many');
  });

  it('keeps the screen cap at or under the server limit, and takes the number from one place', () => {
    expect(PRIORITIZE_UI_MAX_ITEMS).toBeLessThanOrEqual(PRIORITIZE_MAX_ITEMS);
    expect(selectionMessage(PRIORITIZE_UI_MAX_ITEMS + 1)).toContain(String(PRIORITIZE_UI_MAX_ITEMS));
    expect(selectionMessage(PRIORITIZE_UI_MAX_ITEMS)).toBeNull();
  });
});

describe('rankBadgeText', () => {
  it('shows the rank and its set', () => {
    expect(rankBadgeText(3, 'Q1 epics')).toBe('#3 · Q1 epics');
    expect(rankBadgeText(3, undefined)).toBe('#3');
  });
});

describe('latestChoice', () => {
  const c = (a: number, at: string) => ({ a, b: 99, winner: a, answeredBy: 1, answeredAt: at });
  it('is the most recent answer, or null', () => {
    expect(latestChoice([])).toBeNull();
    expect(latestChoice([c(1, '2026-12-01T10:00:00Z'), c(2, '2026-12-01T10:05:00Z'), c(3, '2026-12-01T10:01:00Z')])!.a).toBe(2);
  });

  it('takes the later row when two answers share a time: the server lists them in the order given', () => {
    expect(latestChoice([c(1, '2026-12-01T10:00:00Z'), c(2, '2026-12-01T10:00:00Z')])!.a).toBe(2);
  });
});

describe('hasSelectionDraft', () => {
  it('is true for a typed name or any unticked task, false for the untouched pick step', () => {
    expect(hasSelectionDraft('', 0)).toBe(false);
    expect(hasSelectionDraft('   ', 0)).toBe(false);
    expect(hasSelectionDraft('Q1', 0)).toBe(true);
    expect(hasSelectionDraft('', 2)).toBe(true);
  });
});

describe('votersNote', () => {
  it('counts voters, says anonymous by default, and warns when two voters could be told apart', () => {
    expect(votersNote(1, false)).toBe('1 person has voted. Votes are anonymous.');
    expect(votersNote(2, false)).toContain('each can tell how the other answered');
    expect(votersNote(5, false)).toBe('5 people have voted. Votes are anonymous.');
    expect(votersNote(2, true)).toBe('2 people have voted. This project shows who voted. Votes cast while it was anonymous stay anonymous.');
  });
});
