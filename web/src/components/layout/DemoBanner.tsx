import { Info } from 'lucide-react';
import type { DemoInfoDTO } from '@shared/types';
import { resetEvery } from '../../features/auth/DemoHint';

/** Shown on every signed-in page while the instance runs in demo mode (DEMO_MODE), and never otherwise. */
export function DemoBanner({ demo }: { demo: DemoInfoDTO | undefined }) {
  if (!demo) return null;
  return (
    <div
      role="status"
      className="flex min-h-7 items-center justify-center gap-1.5 border-b border-warning/30 bg-warning-soft px-3 py-1 text-center text-xs font-medium text-warning"
    >
      <Info aria-hidden className="size-3.5 shrink-0" />
      <span>Demo data, resets {resetEvery(demo.resetMinutes)}; don’t enter personal information.</span>
    </div>
  );
}
