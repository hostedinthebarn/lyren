// The text of a card's priority-rank badge (HL-6): "#3 · Q1 epics". The set's name is what tells ranks of different
// sets apart, so it is part of the badge whenever it is known.

export function rankBadgeText(rank: number, setName: string | undefined): string {
  return setName ? `#${rank} · ${setName}` : `#${rank}`;
}
