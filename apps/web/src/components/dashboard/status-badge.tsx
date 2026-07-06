import { useTranslation } from 'react-i18next';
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
  labelKey:
    | 'statusBadge.active'
    | 'statusBadge.closed'
    | 'statusBadge.new'
    | 'statusBadge.engaged'
    | 'statusBadge.booked'
    | 'statusBadge.lost';
  dot: DotKind;
}

const STATUS_CONFIG: Record<string, StatusConfig> = {
  // Conversation statuses
  ACTIVE: { labelKey: 'statusBadge.active', dot: 'filled-accent' },
  CLOSED: { labelKey: 'statusBadge.closed', dot: 'hollow-muted' },
  // Lead statuses
  NEW: { labelKey: 'statusBadge.new', dot: 'filled-foreground' },
  ENGAGED: { labelKey: 'statusBadge.engaged', dot: 'filled-accent' },
  BOOKED: { labelKey: 'statusBadge.booked', dot: 'filled-accent' },
  LOST: { labelKey: 'statusBadge.lost', dot: 'hollow-muted' },
};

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
  const { t } = useTranslation(['dashboard', 'common']);
  const config = STATUS_CONFIG[status];
  const label = config ? t(config.labelKey) : status;
  const dot = config?.dot ?? 'hollow-muted';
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
      <span aria-hidden="true" className={cn('block rounded-full', dotSize, getDotClasses(dot))} />
      {label}
    </span>
  );
}
