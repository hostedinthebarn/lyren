// The rules of the Prioritize screen that need no React: the selection cap, the card badge text and which answer
// to undo. Tested in prioritizeModel.test.ts.

import { PRIORITIZE_UI_MAX_ITEMS } from '@shared/schemas';
import type { PrioritizeChoiceDTO } from '@shared/types';

export type SelectionState = 'too-few' | 'ok' | 'too-many';

/** Whether `count` tasks may start a set: at least 2, at most PRIORITIZE_UI_MAX_ITEMS (shared/src/schemas.ts). */
export function selectionState(count: number): SelectionState {
  if (count < 2) return 'too-few';
  return count > PRIORITIZE_UI_MAX_ITEMS ? 'too-many' : 'ok';
}

/** What the screen says about the selection, or null when it may start. */
export function selectionMessage(count: number): string | null {
  switch (selectionState(count)) {
    case 'too-few':
      return 'Pick at least 2 tasks to compare.';
    case 'too-many':
      return `Narrow your selection: a set holds at most ${PRIORITIZE_UI_MAX_ITEMS} tasks, and this is ${count}.`;
    default:
      return null;
  }
}

/** The answer given last: the one Undo takes back. */
export function latestChoice(choices: readonly PrioritizeChoiceDTO[]): PrioritizeChoiceDTO | null {
  let latest: PrioritizeChoiceDTO | null = null;
  for (const c of choices) if (latest === null || c.answeredAt >= latest.answeredAt) latest = c;
  return latest;
}

/** Whether the pick step holds something the server doesn't: a typed name or unticked tasks. Closing then asks first. */
export function hasSelectionDraft(name: string, untickedCount: number): boolean {
  return name.trim() !== '' || untickedCount > 0;
}

/**
 * The line under the result about who voted (HL-10). Anonymous is the default: counts only. With two voters in an
 * anonymous set each can work out the other's answers from the result, so it says so.
 */
export function votersNote(voters: number, namedVotes: boolean): string {
  const count = voters === 1 ? '1 person has voted' : `${voters} people have voted`;
  if (namedVotes) return `${count}. This project shows who voted. Votes cast while it was anonymous stay anonymous.`;
  const leak = voters === 2 ? ' With only two voters, each can tell how the other answered.' : '';
  return `${count}. Votes are anonymous.${leak}`;
}
