import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Lead, LeadStatus } from '@receptionist/shared';
import { StatusBadge } from '@/components/dashboard/status-badge';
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
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function LeadCard({ lead, salonId }: LeadCardProps) {
  const queryClient = useQueryClient();
  const userName = lead.externalUserName ?? lead.externalUserId;

  const { mutate: updateStatus, isPending } = useMutation({
    mutationFn: (status: LeadStatus) => leadApi.updateStatus(salonId, lead.id, { status }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['leads', salonId] });
    },
  });

  function handleStatusChange(value: string) {
    updateStatus(value as LeadStatus);
  }

  return (
    <div className="flex items-start gap-4 border-b border-border px-2 py-5 transition-colors hover:bg-muted/40">
      {/* Monogram — hairline ring circle */}
      <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ring-1 ring-border/70 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
        {userName.slice(0, 2)}
      </div>

      {/* Main content */}
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate text-[15px] font-medium text-foreground">{userName}</span>
          <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            Last: {formatRelativeTime(lead.lastContactAt)}
          </span>
        </div>

        {/* Marker row */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <StatusBadge status={lead.status} size="sm" />
          <span className="inline-flex items-center gap-2.5 text-[9px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
            <span
              aria-hidden="true"
              className="block h-[6px] w-[6px] rounded-full border border-muted-foreground/40"
            />
            {lead.channel}
          </span>
          <span
            className="font-display text-[12px] font-light italic text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            First contact {formatRelativeTime(lead.firstContactAt)}
          </span>
        </div>
      </div>

      {/* Inline status select — underline-only editorial trigger */}
      <div className="shrink-0">
        <Select value={lead.status} onValueChange={handleStatusChange} disabled={isPending}>
          <SelectTrigger className="h-9 w-[130px] rounded-none border-0 border-b border-border bg-transparent px-0 text-[10px] font-medium uppercase tracking-[0.22em] text-foreground transition-colors focus:border-accent focus:outline-none focus:ring-0 focus:ring-offset-0 data-[placeholder]:text-muted-foreground/40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map(({ value, label }) => (
              <SelectItem
                key={value}
                value={value}
                className="text-[10px] uppercase tracking-[0.22em]"
              >
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
