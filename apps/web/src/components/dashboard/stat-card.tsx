import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/*
 * Editorial stat tile — no chrome card, no big bold number. The value is set
 * in Fraunces at a refined display size, with a tracking-wide uppercase label
 * above and a small italic footnote below. Tiles share hairline dividers via
 * the parent grid's `gap-px` / `bg-border` trick.
 */

export interface StatCardProps {
  label: string;
  value: string | number;
  description?: ReactNode;
  variant?: 'default' | 'warning';
}

export function StatCard({ label, value, description, variant = 'default' }: StatCardProps) {
  // The warning variant only goes red when the count is actually > 0.
  // At zero, a red marker next to "0 Needs Attention" reads like a false
  // alarm — the eye learns to ignore it. Downgrade to the default
  // champagne dot when the alert has nothing to report.
  const numericValue = typeof value === 'number' ? value : parseInt(value, 10);
  const isLiveAlert = variant === 'warning' && Number.isFinite(numericValue) && numericValue > 0;

  return (
    <div className="relative flex flex-col gap-4 bg-background p-8">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className={cn(
            'block h-[7px] w-[7px] rounded-full',
            isLiveAlert
              ? 'bg-destructive shadow-[0_0_0_3px_hsl(var(--destructive)/0.18)]'
              : 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]',
          )}
        />
        <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          {label}
        </span>
      </div>

      <p
        className="font-display text-[44px] font-light leading-[0.9] tracking-[-0.02em] text-foreground tabular-nums"
        style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
      >
        {value}
      </p>

      {description && (
        <p
          className="font-display text-[13px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {description}
        </p>
      )}
    </div>
  );
}

export function StatCardSkeleton() {
  return (
    <div className="relative flex flex-col gap-4 bg-background p-8">
      <div className="flex items-center gap-3">
        <div className="h-[7px] w-[7px] animate-pulse rounded-full bg-muted" />
        <div className="h-2.5 w-28 animate-pulse bg-muted" />
      </div>
      <div className="h-10 w-20 animate-pulse bg-muted" />
      <div className="h-3 w-36 animate-pulse bg-muted" />
    </div>
  );
}
