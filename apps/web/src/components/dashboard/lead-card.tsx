import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Lead, LeadLostReason, LeadStatus } from '@receptionist/shared';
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

const STATUS_OPTIONS = [
  { value: 'NEW', labelKey: 'leads.card.statusOptions.new' },
  { value: 'ENGAGED', labelKey: 'leads.card.statusOptions.engaged' },
  { value: 'BOOKED', labelKey: 'leads.card.statusOptions.booked' },
  { value: 'LOST', labelKey: 'leads.card.statusOptions.lost' },
] as const satisfies ReadonlyArray<{ value: LeadStatus; labelKey: string }>;

const LOST_REASON_KEYS = [
  {
    value: 'PRICE',
    titleKey: 'leads.card.lostReasons.price.title',
    blurbKey: 'leads.card.lostReasons.price.blurb',
  },
  {
    value: 'TIMING',
    titleKey: 'leads.card.lostReasons.timing.title',
    blurbKey: 'leads.card.lostReasons.timing.blurb',
  },
  {
    value: 'NO_RESPONSE',
    titleKey: 'leads.card.lostReasons.noResponse.title',
    blurbKey: 'leads.card.lostReasons.noResponse.blurb',
  },
  {
    value: 'COMPETITOR',
    titleKey: 'leads.card.lostReasons.competitor.title',
    blurbKey: 'leads.card.lostReasons.competitor.blurb',
  },
  {
    value: 'OTHER',
    titleKey: 'leads.card.lostReasons.other.title',
    blurbKey: 'leads.card.lostReasons.other.blurb',
  },
] as const satisfies ReadonlyArray<{ value: LeadLostReason; titleKey: string; blurbKey: string }>;

export function LeadCard({ lead, salonId }: LeadCardProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const userName = lead.externalUserName ?? lead.externalUserId;

  const lostReasonOptions = LOST_REASON_KEYS.map(({ value, titleKey, blurbKey }) => ({
    value,
    title: t(titleKey),
    blurb: t(blurbKey),
  }));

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
      toast({ message: t('leads.card.updateError') });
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
          'group relative flex items-start gap-4 border-b border-border px-3 sm:px-2 py-4 sm:py-5 transition-colors hover:bg-accent/[0.03]',
        )}
      >
        {/* Left-edge accent bar reveals on hover (matches staff magazine-entry) */}
        <span
          aria-hidden
          className="absolute left-0 top-0 h-full w-[2px] scale-y-0 bg-accent transition-transform duration-200 group-hover:scale-y-100"
        />

        {/* Monogram — hairline ring circle */}
        <div className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-1 ring-border/70 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {userName.slice(0, 2)}
        </div>

        {/* Main content */}
        <div className="min-w-0 flex-1 space-y-2">
          <span className="block truncate text-[15px] font-medium text-foreground">{userName}</span>

          {/* Marker row */}
          <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-6 gap-y-2">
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
              {t('leads.card.firstContact', { time: formatRelativeShort(lead.firstContactAt) })}
            </span>
          </div>
        </div>

        {/* Right column — LAST timestamp above the status select, both right-aligned.
            stopPropagation so interacting with the select never navigates the row. */}
        <div
          className="flex shrink-0 flex-col items-end gap-1.5"
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <span className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            {t('leads.card.lastContact', { time: formatRelativeShort(lead.lastContactAt) })}
          </span>
          <Select value={lead.status} onValueChange={handleStatusChange} disabled={isPending}>
            <SelectTrigger className="h-9 sm:h-7 w-[110px] sm:w-[130px] rounded-none border-0 border-b border-border bg-transparent px-0 text-[10px] font-medium uppercase tracking-[0.22em] text-foreground transition-colors focus:border-accent focus:outline-none focus:ring-0 focus:ring-offset-0 data-[placeholder]:text-muted-foreground/40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map(({ value, labelKey }) => (
                <SelectItem
                  key={value}
                  value={value}
                  className="text-[10px] uppercase tracking-[0.22em]"
                >
                  {t(labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </RowTag>

      {/* LOST-reason confirm sheet */}
      <EditorialSheet open={lostSheetOpen} onOpenChange={setLostSheetOpen}>
        <EditorialSheetContent
          title={t('leads.card.markLost')}
          subtitle={t('leads.card.leadLabel', { name: userName })}
        >
          <EditorialSheetBody>
            <EditorialField label={t('leads.card.reasonLabel')} hint={t('leads.card.reasonHint')}>
              <EditorialRadioList
                name="lost-reason"
                value={lostReason}
                options={lostReasonOptions}
                onChange={(v) => setLostReason(v)}
                disabled={isPending}
              />
            </EditorialField>

            <EditorialField label={t('leads.card.noteLabel')} hint={t('leads.card.noteHint')}>
              <EditorialTextarea
                value={lostNote}
                onChange={(e) => setLostNote(e.target.value)}
                rows={3}
                placeholder={t('leads.card.notePlaceholder')}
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
              {t('common:actions.cancel')}
            </EditorialCancelButton>
            <EditorialSubmitButton type="button" onClick={handleConfirmLost} disabled={isPending}>
              {t('leads.card.markLost')}
            </EditorialSubmitButton>
          </EditorialSheetFooter>
        </EditorialSheetContent>
      </EditorialSheet>
    </>
  );
}
