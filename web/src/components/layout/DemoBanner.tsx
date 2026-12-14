import { Info } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import type { DemoInfoDTO } from '@shared/types';
import { resetEvery } from '../../features/auth/DemoHint';

/**
 * Shown on every signed-in page while the instance runs in demo mode (DEMO_MODE), and never otherwise. Its height
 * (the text wraps on phones) goes into --demo-h, which the full-height boards and the sidebar leave room for.
 */
export function DemoBanner({ demo }: { demo: DemoInfoDTO | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = demo !== undefined;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--demo-h', `${el.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--demo-h');
    };
  }, [shown]);
  if (!demo) return null;
  return (
    <div
      ref={ref}
      role="status"
      className="flex min-h-7 items-center justify-center gap-1.5 border-b border-warning/30 bg-warning-soft px-3 py-1 text-center text-xs font-medium text-warning"
    >
      <Info aria-hidden className="size-3.5 shrink-0" />
      <span>Demo data, resets {resetEvery(demo.resetMinutes)}; don’t enter personal information.</span>
    </div>
  );
}
