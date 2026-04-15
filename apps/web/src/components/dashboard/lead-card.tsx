import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Lead, LeadLostReason, LeadStatus } from '@receptionist/shared';
import { StatusBadge } from '@/components/dashboard/status-badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialSheetFooter,
  EditorialField,
  EditorialTextarea,
  EditorialRadioList,
  EditorialSubmitButton,
  EditorialCancelButton,
} from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import { leadApi } from '@/lib/api-client';
import { formatRelativeShort } from '@/lib/date-utils';
import { cn } from '@/lib/utils';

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

const LOST_REASON_OPTIONS: ReadonlyArray<{
  value: LeadLostReason;
  title: string;
  blurb?: string;
}> = [
  { value: 'PRICE', title: 'Price', blurb: 'Too expensive for this lead.' },
  { value: 'TIMING', title: 'Timing', blurb: "Couldn't find a slot that worked." },
  {
    value: 'NO_RESPONSE',
    title: 'No response',
    blurb: 'Lead went cold after initial contact.',
  },
  { value: 'COMPETITOR', title: 'Competitor', blurb: 'Chose a different salon.' },
  { value: 'OTHER', title: 'Other', blurb: 'Add a note to explain why.' },
];

export function LeadCard({ lead, salonId }: LeadCardProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const userName = lead.externalUserName ?? lead.externalUserId;

  const [lostSheetOpen, setLostSheetOpen] = useState(false);
  const [lostReason, setLostReason] = useState<LeadLostReason>('NO_RESPONSE');
  const [lostNote, setLostNote] = useState('');

  const { mutate: updateStatus, isPending } = useMutation({
    mutationFn: (vars: {
      status: LeadStatus;
      lostReason?: LeadLostReason | null;
      notes?: string | null;
    }) => leadApi.updateStatus(salonId, lead.id, vars),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['leads', salonId] });
      setLostSheetOpen(false);
    },
    onError: () => {
      // Editorial toast — matches the dashboard's house notification pattern.
      toast({ message: "Couldn't update lead status. Please try again." });
    },
  });

  function handleStatusChange(value: string) {
    const next = value as LeadStatus;
    // LOST requires a reason — open the confirm sheet instead of patching
    // directly. Every other transition fires immediately.
    if (next === 'LOST') {
      setLostReason('NO_RESPONSE');
      setLostNote(lead.notes ?? '');
      setLostSheetOpen(true);
      return;
    }
    updateStatus({ status: next });
  }

  function handleConfirmLost() {
    updateStatus({
      status: 'LOST',
      lostReason,
      notes: lostNote.trim() === '' ? null : lostNote.trim(),
    });
  }

  // The whole row becomes a click-through into the conversation thread
  // when we have a linked conversation. The status select stops propagation
  // so clicking it doesn't navigate away.
  const RowTag = lead.conversationId ? Link : 'div';
  const rowProps = lead.conversationId
    ? { to: `/dashboard/conversations/${lead.conversationId}` }
    : {};

  return (
    <>
      <RowTag
        {...(rowProps as { to: string })}
        className={cn(
          'group relative flex items-start gap-4 border-b border-border px-2 py-5 transition-colors',
          lead.conversationId && 'hover:bg-accent/[0.03]',
        )}
      >
        {/* Left-edge accent bar reveals on hover (matches staff magazine-entry) */}
        <span
          aria-hidden
          className="absolute left-0 top-0 h-full w-[2px] scale-y-0 bg-accent transition-transform duration-200 group-hover:scale-y-100"
        />

        {/* Monogram — hairline ring circle */}
        <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ring-1 ring-border/70 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {userName.slice(0, 2)}
        </div>

        {/* Main content */}
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate text-[15px] font-medium text-foreground">{userName}</span>
            <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
              Last: {formatRelativeShort(lead.lastContactAt)}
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
              First contact {formatRelativeShort(lead.firstContactAt)}
            </span>
          </div>
        </div>

        {/* Inline status select — underline-only editorial trigger.
            stopPropagation on pointer events so interacting with the select
            never navigates into the conversation route. */}
        <div
          className="shrink-0"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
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
      </RowTag>

      {/* LOST-reason confirm sheet */}
      <EditorialSheet open={lostSheetOpen} onOpenChange={setLostSheetOpen}>
        <EditorialSheetContent title="Mark as lost" subtitle={`Lead: ${userName}`}>
          <EditorialSheetBody>
            <EditorialField
              label="Reason"
              hint="Why didn't this lead convert? Used for funnel reporting."
            >
              <EditorialRadioList
                name="lost-reason"
                value={lostReason}
                options={LOST_REASON_OPTIONS}
                onChange={(v) => setLostReason(v)}
                disabled={isPending}
              />
            </EditorialField>

            <EditorialField
              label="Note"
              hint="Optional context — anything that helps you remember."
            >
              <EditorialTextarea
                value={lostNote}
                onChange={(e) => setLostNote(e.target.value)}
                rows={3}
                placeholder="e.g. Asked for a discount we don't offer."
                disabled={isPending}
              />
            </EditorialField>
          </EditorialSheetBody>
          <EditorialSheetFooter>
            <EditorialCancelButton
              type="button"
              onClick={() => setLostSheetOpen(false)}
              disabled={isPending}
            >
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton type="button" onClick={handleConfirmLost} disabled={isPending}>
              Mark as lost
            </EditorialSubmitButton>
          </EditorialSheetFooter>
        </EditorialSheetContent>
      </EditorialSheet>
    </>
  );
}
