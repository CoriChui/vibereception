import { cn } from '@/lib/utils';

/*
 * Editorial status indicator — a small dot beside an uppercase tracking-wide
 * label. No bright greens or blues, no pill chrome. The dot fills with
 * champagne for active states, sits hollow muted for resting states, and
 * uses the destructive wine for handoff/error.
 */

type StatusBadgeSize = 'sm' | 'default';
type DotKind = 'filled-accent' | 'hollow-muted' | 'hollow-destructive' | 'filled-foreground';

interface StatusBadgeProps {
  status: string;
  size?: StatusBadgeSize;
  className?: string;
}

interface StatusConfig {
  label: string;
  dot: DotKind;
}

const STATUS_CONFIG: Record<string, StatusConfig> = {
  // Conversation statuses
  ACTIVE: { label: 'Active', dot: 'filled-accent' },
  HANDOFF: { label: 'Handoff', dot: 'hollow-destructive' },
  CLOSED: { label: 'Closed', dot: 'hollow-muted' },
  // Lead statuses
  NEW: { label: 'New', dot: 'filled-foreground' },
  ENGAGED: { label: 'Engaged', dot: 'filled-accent' },
  BOOKED: { label: 'Booked', dot: 'filled-accent' },
  LOST: { label: 'Lost', dot: 'hollow-muted' },
};

const FALLBACK_CONFIG: StatusConfig = { label: '', dot: 'hollow-muted' };

function getDotClasses(kind: DotKind): string {
  switch (kind) {
    case 'filled-accent':
      return 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]';
    case 'filled-foreground':
      return 'bg-foreground shadow-[0_0_0_3px_hsl(var(--foreground)/0.1)]';
    case 'hollow-destructive':
      return 'border border-destructive';
    case 'hollow-muted':
    default:
      return 'border border-muted-foreground/40';
  }
}

export function StatusBadge({ status, size = 'default', className }: StatusBadgeProps) {
  const config = STATUS_CONFIG[status] ?? { ...FALLBACK_CONFIG, label: status };
  const dotSize = size === 'sm' ? 'h-[6px] w-[6px]' : 'h-[7px] w-[7px]';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-2.5 text-foreground',
        size === 'sm' ? 'text-[9px] tracking-[0.22em]' : 'text-[10px] tracking-[0.25em]',
        'font-medium uppercase',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn('block rounded-full', dotSize, getDotClasses(config.dot))}
      />
      {config.label}
    </span>
  );
}
