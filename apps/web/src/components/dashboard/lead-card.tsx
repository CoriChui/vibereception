import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Lead, LeadStatus } from '@receptionist/shared';
import { StatusBadge } from '@/components/dashboard/status-badge';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { leadApi } from '@/lib/api-client';

interface LeadCardProps {
  lead: Lead;
  salonId: string;
}

const STATUS_OPTIONS: { value: LeadStatus; label: string }[] = [
  { value: 'NEW', label: 'New' },
  { value: 'ENGAGED', label: 'Engaged' },
  { value: 'BOOKED', label: 'Booked' },
  { value: 'LOST', label: 'Lost' },
];

function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);

  if (diffSec < 60) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHr < 24) return `${diffHr}h ago`;
  if (diffDay < 7) return `${diffDay}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function LeadCard({ lead, salonId }: LeadCardProps) {
  const queryClient = useQueryClient();
  const userName = lead.externalUserName ?? lead.externalUserId;

  const { mutate: updateStatus, isPending } = useMutation({
    mutationFn: (status: LeadStatus) =>
      leadApi.updateStatus(salonId, lead.id, { status }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['leads', salonId] });
    },
  });

  function handleStatusChange(value: string) {
    updateStatus(value as LeadStatus);
  }

  return (
    <div className="flex items-start gap-3 border-b px-4 py-3 transition-colors hover:bg-accent/50">
      {/* Avatar */}
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground uppercase">
        {userName.slice(0, 2)}
      </div>

      {/* Main content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">{userName}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            Last: {formatRelativeTime(lead.lastContactAt)}
          </span>
        </div>

        {/* Badges row */}
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <StatusBadge status={lead.status} size="sm" />
          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
            {lead.channel}
          </Badge>
          <span className="text-xs text-muted-foreground">
            First contact: {formatRelativeTime(lead.firstContactAt)}
          </span>
        </div>
      </div>

      {/* Inline status select */}
      <div className="shrink-0">
        <Select
          value={lead.status}
          onValueChange={handleStatusChange}
          disabled={isPending}
        >
          <SelectTrigger className="h-7 w-[110px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map(({ value, label }) => (
              <SelectItem key={value} value={value} className="text-xs">
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
