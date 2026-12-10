// "#3 · Q1 epics": where the last confirmed pairwise prioritization put a task, and which set that was (HL-6).
// Ranks of different sets don't compare, so the set's name is part of the badge. Rendered only for a task that
// has a rank; the set names come from one shared query.

import { ListOrdered } from 'lucide-react';
import { usePrioritizeSets } from '../../api/prioritize';
import { Pill } from './Pill';
import { rankBadgeText } from './priorityRank';

export function PriorityRankBadge({ rank, setId }: { rank: number; setId: number | null }) {
  const sets = usePrioritizeSets();
  const name = setId === null ? undefined : sets.data?.find((s) => s.id === setId)?.name;
  const text = rankBadgeText(rank, name);
  return (
    <Pill icon={<ListOrdered aria-hidden />} title={`Priority rank ${text}`} textClassName="max-w-[10rem] truncate" data-priority-rank="">
      {text}
    </Pill>
  );
}
