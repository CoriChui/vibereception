import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { BadgeProps } from '@/components/ui/badge';

type StatusBadgeSize = 'sm' | 'default';

interface StatusBadgeProps {
  status: string;
  size?: StatusBadgeSize;
  className?: string;
}

interface StatusConfig {
  variant: BadgeProps['variant'];
  label: string;
  className?: string;
}

const STATUS_CONFIG: Record<string, StatusConfig> = {
  // Conversation statuses
  ACTIVE: { variant: 'default', label: 'Active', className: 'bg-green-600 text-white border-green-600' },
  HANDOFF: { variant: 'destructive', label: 'Handoff' },
  CLOSED: { variant: 'secondary', label: 'Closed' },
  // Lead statuses
  NEW: { variant: 'default', label: 'New' },
  ENGAGED: { variant: 'outline', label: 'Engaged' },
  BOOKED: { variant: 'default', label: 'Booked', className: 'bg-blue-600 text-white border-blue-600' },
  LOST: { variant: 'secondary', label: 'Lost' },
};

const FALLBACK_CONFIG: StatusConfig = { variant: 'outline', label: '' };

export function StatusBadge({ status, size = 'default', className }: StatusBadgeProps) {
  const config = STATUS_CONFIG[status] ?? { ...FALLBACK_CONFIG, label: status };

  return (
    <Badge
      variant={config.variant}
      className={cn(
        config.className,
        size === 'sm' && 'px-1.5 py-0 text-[10px]',
        className,
      )}
    >
      {config.label}
    </Badge>
  );
}
