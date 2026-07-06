/*
 * Customer detail page — /dashboard/customers/:id
 *
 * Editorial treatment throughout: Fraunces display title, tracked uppercase
 * kicker, champagne hairline accents, hairline dividers between sections.
 * The page is mobile-first — stats collapse from a 4-up grid to a vertical
 * stack on narrow viewports.
 *
 * Data: one API call (`customerApi.getById`) returns the customer row plus
 * bookings, conversations, and pre-rolled stats so we never need a second
 * round trip to render the initial view. The notes/tags editor PATCHes
 * the same resource and optimistically invalidates the detail query.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, X } from 'lucide-react';
import { useMobileTitle } from '@/layouts/dashboard-layout';

import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/dashboard/stat-card';
import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialField,
  EditorialTextarea,
  EditorialInput,
  EditorialCancelButton,
} from '@/components/ui/editorial-sheet';
import { customerApi } from '@/lib/api-client';
import type {
  CustomerBookingSummary,
  CustomerConversationSummary,
  CustomerDetail,
  CustomerStats,
} from '@receptionist/shared';
import { cn } from '@/lib/utils';

// ── Segmentation derived from stats ─────────────────────────────────────
//
// Rules locked in by the product audit:
//   NEW      — first seen < 14 days
//   REGULAR  — bookingCount >= 3 AND last visit <= 60 days
//   VIP      — bookingCount >= 10 OR lifetimeValueCents >= 50_000
//   DORMANT  — last visit > 60 days AND bookingCount >= 2
//   (none)   — anything else, no tag rendered
//
// Multiple tags can apply (a VIP can also be REGULAR). We surface them in
// priority order so VIP always leads.

type Segment = 'VIP' | 'REGULAR' | 'NEW' | 'DORMANT';

function deriveSegments(stats: CustomerStats): Segment[] {
  const now = Date.now();
  const firstSeen = new Date(stats.firstSeenAt).getTime();
  const lastSeen = new Date(stats.lastSeenAt).getTime();
  const daysSinceFirst = (now - firstSeen) / (1000 * 60 * 60 * 24);
  const daysSinceLast = (now - lastSeen) / (1000 * 60 * 60 * 24);
  const segments: Segment[] = [];

  if (stats.lifetimeBookingCount >= 10 || stats.lifetimeValueCents >= 50_000) {
    segments.push('VIP');
  }
  if (stats.lifetimeBookingCount >= 3 && daysSinceLast <= 60) {
    segments.push('REGULAR');
  }
  if (daysSinceFirst < 14) {
    segments.push('NEW');
  }
  if (daysSinceLast > 60 && stats.lifetimeBookingCount >= 2) {
    segments.push('DORMANT');
  }
  return segments;
}

// ── Small formatters ────────────────────────────────────────────────────

function formatRelative(iso: string, t: TFunction<'dashboard'>): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (days < 0) {
    const abs = Math.abs(days);
    if (abs < 1) return t('customerDetail.relative.today');
    if (abs === 1) return t('customerDetail.relative.tomorrow');
    if (abs < 7) return t('customerDetail.relative.inDays', { count: abs });
    if (abs < 30) return t('customerDetail.relative.inWeeks', { count: Math.floor(abs / 7) });
    return t('customerDetail.relative.inMonths', { count: Math.floor(abs / 30) });
  }
  if (days < 1) return t('customerDetail.relative.today');
  if (days === 1) return t('customerDetail.relative.yesterday');
  if (days < 7) return t('customerDetail.relative.daysAgo', { count: days });
  if (days < 30) return t('customerDetail.relative.weeksAgo', { count: Math.floor(days / 7) });
  if (days < 365) return t('customerDetail.relative.monthsAgo', { count: Math.floor(days / 30) });
  return t('customerDetail.relative.yearsAgo', { count: Math.floor(days / 365) });
}

function formatMoney(cents: number): string {
  if (!Number.isFinite(cents) || cents === 0) return '$0';
  // Whole dollars only when cents round to zero — keeps the editorial
  // rhythm tight and avoids "$840.00" noise in the big stat tile.
  const dollars = cents / 100;
  if (dollars >= 100 && cents % 100 === 0) {
    return `$${dollars.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  }
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatMonth(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

// ── Staff initial chip (inline — not exported from bookings.tsx) ────────
//
// Same deterministic colour mapping as the calendar grid so a stylist's
// chip reads identically across pages.

const STAFF_CHIP_TINTS = [
  'bg-accent/25 text-foreground',
  'bg-[hsl(200_60%_60%/0.22)] text-foreground',
  'bg-[hsl(340_50%_65%/0.22)] text-foreground',
  'bg-[hsl(160_45%_55%/0.22)] text-foreground',
  'bg-[hsl(40_80%_60%/0.25)] text-foreground',
  'bg-[hsl(270_45%_65%/0.22)] text-foreground',
];

function hashStaffId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h;
}

function staffInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function StaffInitialChip({
  staffName,
  staffId,
}: {
  staffName: string | null;
  staffId: string | null;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  if (!staffName) {
    return (
      <span
        aria-label={t('customerDetail.unassigned')}
        title={t('customerDetail.unassigned')}
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border text-[8px] text-muted-foreground/60"
      >
        —
      </span>
    );
  }
  const tint = STAFF_CHIP_TINTS[hashStaffId(staffId ?? staffName) % STAFF_CHIP_TINTS.length];
  return (
    <span
      aria-label={staffName}
      title={staffName}
      className={cn(
        'flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded-full px-1 text-[8px] font-medium tabular-nums tracking-wider',
        tint,
      )}
    >
      {staffInitials(staffName)}
    </span>
  );
}

// ── Status pill (terminal bookings) ─────────────────────────────────────

const BOOKING_STATUS_KEYS = {
  PENDING: 'bookingStatus.pending',
  CONFIRMED: 'bookingStatus.confirmed',
  CANCELLED: 'bookingStatus.cancelled',
  COMPLETED: 'bookingStatus.completed',
  NO_SHOW: 'bookingStatus.noShow',
} as const;

function bookingStatusLabel(status: string, t: TFunction<'dashboard'>): string {
  return status in BOOKING_STATUS_KEYS
    ? t(BOOKING_STATUS_KEYS[status as keyof typeof BOOKING_STATUS_KEYS])
    : status;
}

const SEGMENT_LABEL_KEYS = {
  REGULAR: 'customerDetail.segment.regular',
  NEW: 'customerDetail.segment.new',
  DORMANT: 'customerDetail.segment.dormant',
} as const;

function segmentLabel(seg: Segment, t: TFunction<'dashboard'>): string {
  return seg === 'VIP' ? 'VIP' : t(SEGMENT_LABEL_KEYS[seg]);
}

function StatusPill({ status }: { status: string }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const tone =
    status === 'CANCELLED' || status === 'NO_SHOW'
      ? 'text-destructive/80'
      : status === 'COMPLETED'
        ? 'text-muted-foreground'
        : 'text-foreground';
  return (
    <span className={cn('text-[10px] font-medium uppercase tracking-[0.22em]', tone)}>
      {bookingStatusLabel(status, t)}
    </span>
  );
}

// ── Segment kicker ──────────────────────────────────────────────────────

function SegmentKicker({ segments }: { segments: Segment[] }) {
  const { t } = useTranslation(['dashboard', 'common']);
  if (segments.length === 0) {
    return (
      <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground/70">
        {t('customerDetail.customer')}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-3 text-[10px] font-medium uppercase tracking-[0.25em] text-accent">
      {segments.map((seg, i) => (
        <span key={seg} className="flex items-center gap-3">
          {i > 0 && <span aria-hidden="true" className="h-px w-3 bg-accent/40" />}
          {segmentLabel(seg, t)}
        </span>
      ))}
    </span>
  );
}

// ── Page ────────────────────────────────────────────────────────────────

export default function CustomerDetailPage() {
  const { t } = useTranslation(['dashboard', 'common']);
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const {
    data: detail,
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ['customer', id],
    queryFn: () => customerApi.getById(id!),
    enabled: !!id,
  });

  if (!id) return null;

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
      </div>
    );
  }

  if (isError || !detail) {
    return (
      <div className="max-w-4xl space-y-8 p-4 sm:p-6 md:p-10">
        <p className="text-sm text-destructive">
          {error instanceof Error ? error.message : t('customerDetail.loadError')}
        </p>
      </div>
    );
  }

  return (
    <CustomerDetailView
      detail={detail}
      onInvalidate={() => {
        void queryClient.invalidateQueries({ queryKey: ['customer', id] });
        void queryClient.invalidateQueries({ queryKey: ['customers'] });
      }}
    />
  );
}

// ── View ────────────────────────────────────────────────────────────────

function CustomerDetailView({
  detail,
  onInvalidate,
}: {
  detail: CustomerDetail;
  onInvalidate: () => void;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  const { customer, bookings, conversations, stats } = detail;
  const displayName =
    customer.name?.trim() || customer.phone || customer.email || t('customers.anonymous');
  const segments = useMemo(() => deriveSegments(stats), [stats]);
  useMobileTitle(displayName);
  const [selectedBooking, setSelectedBooking] = useState<CustomerBookingSummary | null>(null);

  const contactBits: string[] = [];
  if (customer.phone) contactBits.push(customer.phone);
  if (customer.email) contactBits.push(customer.email);
  if (customer.instagramId) contactBits.push(`@${customer.instagramId}`);

  // Split bookings into upcoming vs past. "Upcoming" = PENDING or CONFIRMED
  // with startTime in the future. Everything else goes to the past list.
  const now = Date.now();
  const upcoming = bookings.filter(
    (b) =>
      new Date(b.startTime).getTime() > now && (b.status === 'PENDING' || b.status === 'CONFIRMED'),
  );
  const past = bookings.filter((b) => !upcoming.includes(b));

  return (
    <div className="space-y-4 sm:space-y-6 md:space-y-10 p-4 sm:p-6 md:p-10 max-w-4xl">
      {/* ── Header ──────────────────────────────────────────── */}
      <div className="space-y-2 sm:space-y-4">
        <SegmentKicker segments={segments} />
        <PageHeader title={displayName} />
        {contactBits.length > 0 && (
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {contactBits.join(' · ')}
          </p>
        )}
        {customer.isSandbox && (
          <span className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.22em] text-accent/70">
            <span aria-hidden="true" className="block h-[6px] w-[6px] rounded-full bg-accent/40" />
            {t('customerDetail.sandboxCustomer')}
          </span>
        )}
      </div>

      {/* ── Stats row ───────────────────────────────────────── */}
      <section>
        <div className="grid grid-cols-2 gap-px bg-border lg:grid-cols-4">
          <StatCard
            label={t('customerDetail.stats.bookings')}
            value={stats.lifetimeBookingCount}
            description={
              stats.upcomingCount > 0
                ? t('customerDetail.stats.upcoming', { count: stats.upcomingCount })
                : t('customerDetail.stats.lifetimeAllSources')
            }
          />
          <StatCard
            label={t('customerDetail.stats.lifetimeValue')}
            value={formatMoney(stats.lifetimeValueCents)}
            description={t('customerDetail.stats.lifetimeValueDesc')}
          />
          <StatCard
            label={t('customerDetail.stats.firstSeen')}
            value={formatMonth(stats.firstSeenAt)}
            description={formatRelative(stats.firstSeenAt, t)}
          />
          <StatCard
            label={t('customerDetail.stats.lastVisit')}
            value={formatRelative(stats.lastSeenAt, t)}
            description={formatMonth(stats.lastSeenAt)}
          />
        </div>
      </section>

      {/* ── Upcoming bookings ──────────────────────────────── */}
      <SectionDivider title={t('customerDetail.sections.upcoming')} count={upcoming.length} />
      {upcoming.length === 0 ? (
        <EmptyHint>{t('customerDetail.empty.upcoming')}</EmptyHint>
      ) : (
        <div className="divide-y divide-border">
          {upcoming.map((b) => (
            <BookingRow key={b.id} booking={b} onSelect={() => setSelectedBooking(b)} />
          ))}
        </div>
      )}

      {/* ── Past bookings ──────────────────────────────────── */}
      <SectionDivider title={t('customerDetail.sections.history')} count={past.length} />
      {past.length === 0 ? (
        <EmptyHint>{t('customerDetail.empty.past')}</EmptyHint>
      ) : (
        <div className="divide-y divide-border">
          {past.map((b) => (
            <BookingRow key={b.id} booking={b} onSelect={() => setSelectedBooking(b)} />
          ))}
        </div>
      )}

      <EditorialSheet
        open={!!selectedBooking}
        onOpenChange={(open) => {
          if (!open) setSelectedBooking(null);
        }}
      >
        {selectedBooking && (
          <EditorialSheetContent
            title={selectedBooking.serviceName}
            subtitle={formatDateTime(selectedBooking.startTime)}
          >
            <EditorialSheetBody>
              <div className="space-y-6 sm:space-y-8">
                <div className="grid grid-cols-2 gap-px bg-border">
                  <div className="bg-background p-4 sm:p-5">
                    <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
                      {t('customerDetail.sheet.duration')}
                    </p>
                    <p
                      className="mt-2 font-display text-[20px] sm:text-[24px] font-light italic text-foreground"
                      style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
                    >
                      {t('customerDetail.minutes', { count: selectedBooking.durationMinutes })}
                    </p>
                  </div>
                  <div className="bg-background p-4 sm:p-5">
                    <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
                      {t('customerDetail.sheet.status')}
                    </p>
                    <p
                      className="mt-2 font-display text-[20px] sm:text-[24px] font-light italic text-foreground"
                      style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
                    >
                      {bookingStatusLabel(selectedBooking.status, t)}
                    </p>
                  </div>
                  {selectedBooking.priceCents != null && selectedBooking.priceCents > 0 && (
                    <div className="bg-background p-4 sm:p-5">
                      <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
                        {t('customerDetail.sheet.price')}
                      </p>
                      <p
                        className="mt-2 font-display text-[20px] sm:text-[24px] font-light italic text-foreground"
                        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
                      >
                        {formatMoney(selectedBooking.priceCents)}
                      </p>
                    </div>
                  )}
                  {selectedBooking.staffMemberName && (
                    <div className="bg-background p-4 sm:p-5">
                      <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
                        {t('customerDetail.sheet.staff')}
                      </p>
                      <p
                        className="mt-2 font-display text-[20px] sm:text-[24px] font-light italic text-foreground"
                        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
                      >
                        {selectedBooking.staffMemberName}
                      </p>
                    </div>
                  )}
                </div>

                {selectedBooking.isSandbox && (
                  <span className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.22em] text-accent/70">
                    <span
                      aria-hidden="true"
                      className="block h-[6px] w-[6px] rounded-full bg-accent/40"
                    />
                    {t('customerDetail.sheet.playground')}
                  </span>
                )}
              </div>
            </EditorialSheetBody>
          </EditorialSheetContent>
        )}
      </EditorialSheet>

      {/* ── Conversations ──────────────────────────────────── */}
      <SectionDivider
        title={t('customerDetail.sections.conversations')}
        count={conversations.length}
      />
      {conversations.length === 0 ? (
        <EmptyHint>{t('customerDetail.empty.conversations')}</EmptyHint>
      ) : (
        <div className="divide-y divide-border">
          {conversations.map((c) => (
            <ConversationRow key={c.id} conversation={c} />
          ))}
        </div>
      )}

      {/* ── Notes + tags ───────────────────────────────────── */}
      <SectionDivider title={t('customerDetail.sections.notesTags')} />
      <NotesEditor customer={customer} onSaved={onInvalidate} />
    </div>
  );
}

// ── Section divider ─────────────────────────────────────────────────────

function SectionDivider({ title, count }: { title: string; count?: number }) {
  return (
    <div className="flex items-baseline gap-4 pt-1 sm:pt-2">
      <h2
        className="font-display text-[18px] sm:text-[22px] font-light italic leading-tight text-foreground"
        style={{ fontVariationSettings: "'opsz' 72, 'SOFT' 100, 'wght' 320" }}
      >
        {title}
      </h2>
      <div className="h-px flex-1 bg-border" />
      {typeof count === 'number' && (
        <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          {count}
        </span>
      )}
    </div>
  );
}

function EmptyHint({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="font-display text-[13px] font-light italic leading-snug text-muted-foreground"
      style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
    >
      {children}
    </p>
  );
}

// ── Booking row ─────────────────────────────────────────────────────────

function BookingRow({
  booking,
  onSelect,
}: {
  booking: CustomerBookingSummary;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="group relative flex w-full items-center justify-between gap-3 sm:gap-6 py-3 sm:py-5 px-3 sm:px-4 text-left transition-colors hover:bg-accent/[0.03] rounded-sm"
    >
      <div className="min-w-0 flex-1 space-y-0.5 sm:space-y-1 overflow-hidden">
        <div className="flex items-center gap-3">
          <p
            className={cn(
              'truncate text-[13px] sm:text-[14px] font-medium',
              booking.isSandbox ? 'italic text-muted-foreground' : 'text-foreground',
            )}
          >
            {booking.serviceName}
          </p>
          <StaffInitialChip staffName={booking.staffMemberName} staffId={booking.staffMemberId} />
        </div>
        <p className="text-[11px] sm:text-[12px] text-muted-foreground">
          {formatDateTime(booking.startTime)} · {booking.durationMinutes} min
          {booking.priceCents != null && booking.priceCents > 0
            ? ` · ${formatMoney(booking.priceCents)}`
            : ''}
        </p>
      </div>
      <StatusPill status={booking.status} />
    </button>
  );
}

// ── Conversation row ────────────────────────────────────────────────────

const CONVERSATION_STATUS_KEYS = {
  ACTIVE: 'customerDetail.conversationStatus.active',
  CLOSED: 'customerDetail.conversationStatus.closed',
} as const;

function ConversationRow({ conversation }: { conversation: CustomerConversationSummary }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const statusLabel =
    conversation.assignedTo === 'HUMAN' && conversation.status !== 'CLOSED'
      ? t('customerDetail.conversationStatus.handoff')
      : conversation.status in CONVERSATION_STATUS_KEYS
        ? t(CONVERSATION_STATUS_KEYS[conversation.status as keyof typeof CONVERSATION_STATUS_KEYS])
        : conversation.status;
  return (
    <Link
      to={`/dashboard/conversations/${conversation.id}`}
      className="group relative flex items-center justify-between gap-3 sm:gap-6 py-3 sm:py-5 px-3 sm:px-4 transition-colors hover:bg-accent/[0.03] rounded-sm"
    >
      <div className="min-w-0 flex-1 space-y-1 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <span className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
            {conversation.channel}
          </span>
          <span className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground/60">
            ·
          </span>
          <span
            className={cn(
              'text-[10px] font-medium uppercase tracking-[0.22em]',
              conversation.status === 'CLOSED'
                ? 'text-muted-foreground'
                : conversation.assignedTo === 'HUMAN'
                  ? 'text-destructive/80'
                  : 'text-foreground',
            )}
          >
            {statusLabel}
          </span>
          {conversation.isSandbox && (
            <span className="text-[10px] font-medium uppercase tracking-[0.22em] text-accent/70">
              {t('customerDetail.sandbox')}
            </span>
          )}
        </div>
        {conversation.lastMessageSnippet && (
          <p className="truncate text-[13px] text-foreground">{conversation.lastMessageSnippet}</p>
        )}
      </div>
      <span className="shrink-0 text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
        {formatRelative(conversation.lastContactAt, t)}
      </span>
    </Link>
  );
}

// ── Notes + tags editor ─────────────────────────────────────────────────

function readAttr<T>(attrs: Record<string, unknown> | null, key: string, fallback: T): T {
  if (!attrs) return fallback;
  const value = attrs[key];
  return value === undefined ? fallback : (value as T);
}

function NotesEditor({
  customer,
  onSaved,
}: {
  customer: CustomerDetail['customer'];
  onSaved: () => void;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  const { initialNotes, initialTags } = useMemo(
    () => ({
      initialNotes: readAttr<string | null>(customer.attributes, 'notes', null) ?? '',
      initialTags: readAttr<string[]>(customer.attributes, 'tags', []),
    }),
    [customer.attributes],
  );

  const [notes, setNotes] = useState<string>(initialNotes);
  const [tags, setTags] = useState<string[]>(initialTags);
  const [draftTag, setDraftTag] = useState<string>('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  useEffect(() => {
    setNotes(initialNotes);
    setTags(initialTags);
  }, [initialNotes, initialTags]);

  const { mutate: save } = useMutation({
    mutationFn: (payload: { notes: string | null; tags: string[] }) =>
      customerApi.update(customer.id, payload),
    onMutate: () => setSaveStatus('saving'),
    onSuccess: () => {
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 1500);
      onSaved();
    },
    onError: () => setSaveStatus('idle'),
  });

  const notesRef = useRef(notes);
  notesRef.current = notes;
  const tagsRef = useRef(tags);
  tagsRef.current = tags;

  useEffect(() => {
    const dirty =
      notesRef.current !== initialNotes ||
      JSON.stringify(tagsRef.current) !== JSON.stringify(initialTags);
    if (!dirty) return;
    const id = setTimeout(() => {
      save({
        notes: notesRef.current.trim() || null,
        tags: tagsRef.current,
      });
    }, 800);
    return () => clearTimeout(id);
  }, [notes, tags, initialNotes, initialTags, save]);

  function addTag() {
    const normalized = draftTag.trim().toLowerCase();
    if (!normalized) return;
    if (tags.includes(normalized)) {
      setDraftTag('');
      return;
    }
    if (tags.length >= 20) return;
    setTags([...tags, normalized]);
    setDraftTag('');
  }

  function removeTag(tag: string) {
    setTags(tags.filter((t) => t !== tag));
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <EditorialField label={t('customerDetail.notes.label')} htmlFor="customer-notes">
        <EditorialTextarea
          id="customer-notes"
          rows={3}
          placeholder={t('customerDetail.notes.placeholder')}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </EditorialField>

      <EditorialField label={t('customerDetail.notes.tags')} htmlFor="customer-tag-input">
        <div className="space-y-3">
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-2 border border-border px-3 py-1 text-[10px] font-medium uppercase tracking-[0.22em] text-foreground"
                >
                  {tag}
                  <button
                    type="button"
                    onClick={() => removeTag(tag)}
                    aria-label={t('customerDetail.notes.removeTag', { tag })}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-end gap-4">
            <EditorialInput
              id="customer-tag-input"
              placeholder={t('customerDetail.notes.addTag')}
              value={draftTag}
              onChange={(e) => setDraftTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag();
                }
              }}
              maxLength={32}
            />
            <EditorialCancelButton type="button" onClick={addTag}>
              {t('customerDetail.notes.add')}
            </EditorialCancelButton>
          </div>
        </div>
      </EditorialField>

      {saveStatus !== 'idle' && (
        <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-accent/70">
          {saveStatus === 'saving'
            ? t('customerDetail.notes.saving')
            : t('customerDetail.notes.saved')}
        </p>
      )}
    </div>
  );
}
