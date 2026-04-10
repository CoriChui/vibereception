import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Loader2, MoreHorizontal, Plus, Sparkles } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import {
  EditorialSheet,
  EditorialSheetBody,
  EditorialSheetContent,
  EditorialCancelButton,
  EditorialSubmitButton,
  EditorialField,
  EditorialInput,
  EditorialTextarea,
} from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import {
  bookingApi,
  salonApi,
  type BookingCreatedVia,
  type BookingRecord,
  type BookingStatus,
} from '@/lib/api-client';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

/*
 * Bookings calendar page — basic month view per HANDOFF.md pragmatic
 * shortcut. Drag-to-reschedule and week view are deferred. Clicking a
 * booking slides out a detail panel (EditorialSheet). Clicking "+ X more"
 * on a dense day opens a day list variant of the same sheet.
 */

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const STATUS_LABELS: Record<BookingStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  NO_SHOW: 'No show',
};

// Dot color per booking status — matches the editorial system used on
// the BookingProviderPanel and InstagramConnection cards. Confirmed gets
// the accent halo; terminal/negative statuses use a quieter treatment.
const STATUS_DOT_CLASSES: Record<BookingStatus, string> = {
  PENDING: 'border border-muted-foreground/40',
  CONFIRMED: 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]',
  CANCELLED: 'bg-destructive/60',
  COMPLETED: 'bg-muted-foreground/50',
  NO_SHOW: 'bg-destructive/40',
};

const CREATED_VIA_LABELS: Record<BookingCreatedVia, string> = {
  AI_BOT: 'Booked by AI',
  MANUAL: 'Entered manually',
  PROVIDER_SYNC: 'Synced from provider',
  IMPORTED: 'Historical import',
};

// Discriminated-union state for the slide-out sheet — single booking or
// a day-level list (when a dense day is clicked on "+ X more"). null
// closes the sheet.
type DetailView =
  | { kind: 'single'; booking: BookingRecord }
  | { kind: 'day'; date: Date; bookings: BookingRecord[] }
  | null;

export default function BookingsPage() {
  const [cursor, setCursor] = useState(() => startOfMonth(new Date()));
  const [detail, setDetail] = useState<DetailView>(null);
  const [newBookingOpen, setNewBookingOpen] = useState(false);
  const [newBookingDate, setNewBookingDate] = useState('');

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });
  const tz = salon?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  const { data: bookingStatus } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });
  const isBuiltIn = bookingStatus?.activeProvider === 'BUILT_IN';

  const { startOfGrid, endOfGrid, days } = useMemo(() => buildMonthGrid(cursor), [cursor]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['bookings', cursor.toISOString()],
    queryFn: () => bookingApi.listBookings(startOfGrid, endOfGrid),
  });

  const bookings = data?.bookings ?? [];

  // Group bookings by yyyy-mm-dd in the salon's timezone for fast cell lookup
  const bookingsByDay = useMemo(() => {
    const map = new Map<string, BookingRecord[]>();
    for (const b of bookings) {
      const key = ymd(new Date(b.startTime), tz);
      const list = map.get(key) ?? [];
      list.push(b);
      map.set(key, list);
    }
    return map;
  }, [bookings]);

  const mainMidMonth = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 15));
  const monthLabel = mainMidMonth.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const description = `${bookings.length.toLocaleString()} booking${bookings.length !== 1 ? 's' : ''} in ${monthLabel}.`;
  const hasBookings = bookings.length > 0;

  return (
    <div className="p-10 space-y-10 max-w-5xl">
      <PageHeader title="Bookings" description={description} />

      {/* Month nav */}
      <div className="flex items-center justify-between border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCursor((c) => addMonths(c, -1))}
            className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent/10 hover:text-foreground"
            aria-label="Previous month"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => setCursor((c) => addMonths(c, 1))}
            className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent/10 hover:text-foreground"
            aria-label="Next month"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
        <p
          className="font-display text-[24px] font-light italic tracking-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          {monthLabel}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setCursor(startOfMonth(new Date()))}
            className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
          >
            Today
          </button>
          {isBuiltIn && (
            <button
              type="button"
              onClick={() => {
                setNewBookingDate('');
                setNewBookingOpen(true);
              }}
              className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.22em] text-accent transition-colors hover:text-accent/80"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
              New booking
            </button>
          )}
        </div>
      </div>

      {/* Calendar grid */}
      {isLoading && (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
        </div>
      )}

      {isError && (
        <div className="flex items-center justify-center py-16 text-sm text-destructive">
          Failed to load bookings.
        </div>
      )}

      {/* Empty-state — replaces the grid entirely when the month has
          zero bookings. Editorial negative space reads stronger than
          "empty grid with floating text." The month nav above still
          shows which month we're on, so spatial context is preserved
          and the user can paginate with the chevrons. */}
      {!isLoading && !isError && !hasBookings && (
        <div className="flex min-h-[360px] flex-col items-center justify-center border border-dashed border-border/60 px-8 py-20 text-center">
          <p
            className="font-display text-[28px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            No bookings this month.
          </p>
          <div className="mt-6 h-px w-12 bg-accent/40" />
          <p className="mt-6 max-w-[340px] text-[12px] leading-relaxed text-muted-foreground/70">
            New bookings will appear here automatically as customers book through the AI or sync in
            from your connected calendar.
          </p>
        </div>
      )}

      {!isLoading && !isError && hasBookings && (
        <div>
          <div className="grid grid-cols-7 border-b border-border">
            {WEEKDAY_LABELS.map((label) => (
              <div
                key={label}
                className="py-3 text-center text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground"
              >
                {label}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {days.map((day) => {
              const dayStr = ymd(day, tz);
              const inMonth = dayStr.slice(0, 7) === ymd(cursor, tz).slice(0, 7);
              const isToday = dayStr === ymd(new Date(), tz);
              const list = bookingsByDay.get(dayStr) ?? [];
              const visibleBookings = list.slice(0, 3);
              const hiddenCount = list.length - visibleBookings.length;
              return (
                <div
                  key={day.toISOString()}
                  className={cn(
                    'min-h-[120px] border-b border-r border-border p-2 transition-colors',
                    inMonth ? 'bg-transparent' : 'bg-muted/[0.03]',
                    isBuiltIn && inMonth && 'cursor-pointer hover:bg-accent/[0.02]',
                  )}
                  onClick={() => {
                    if (!isBuiltIn || !inMonth) return;
                    // Pre-fill the date at 9am salon time for the create form
                    const dateStr = `${dayStr}T09:00`;
                    setNewBookingDate(dateStr);
                    setNewBookingOpen(true);
                  }}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span
                      className={cn(
                        'text-[11px] tabular-nums',
                        isToday
                          ? 'font-semibold text-accent'
                          : inMonth
                            ? 'text-foreground'
                            : 'text-muted-foreground/40',
                      )}
                    >
                      {day.getDate()}
                    </span>
                    {isToday && (
                      <span className="h-[6px] w-[6px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]" />
                    )}
                  </div>
                  <div className="space-y-1">
                    {visibleBookings.map((b) => (
                      <BookingCell
                        key={b.id}
                        booking={b}
                        tz={tz}
                        onClick={() => setDetail({ kind: 'single', booking: b })}
                      />
                    ))}
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDetail({ kind: 'day', date: day, bookings: list });
                        }}
                        className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground transition-colors hover:text-foreground"
                      >
                        + {hiddenCount} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Detail slide-out — editorial sheet variant */}
      <EditorialSheet
        open={detail !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        {detail?.kind === 'single' && (
          <SingleBookingSheet
            booking={detail.booking}
            tz={tz}
            isBuiltIn={isBuiltIn}
            onSelectRelated={(b) => setDetail({ kind: 'single', booking: b })}
            onCancelled={() => setDetail(null)}
          />
        )}
        {detail?.kind === 'day' && (
          <DayListSheet
            date={detail.date}
            bookings={detail.bookings}
            tz={tz}
            onSelectBooking={(b) => setDetail({ kind: 'single', booking: b })}
          />
        )}
      </EditorialSheet>

      {/* New booking slide-out */}
      <EditorialSheet open={newBookingOpen} onOpenChange={setNewBookingOpen}>
        <NewBookingSheet prefillDate={newBookingDate} onCreated={() => setNewBookingOpen(false)} />
      </EditorialSheet>
    </div>
  );
}

// ── Calendar cell ──────────────────────────────────────────────────

function BookingCell({
  booking,
  onClick,
  tz,
}: {
  booking: BookingRecord;
  onClick: () => void;
  tz?: string;
}) {
  const time = formatTimeShort(new Date(booking.startTime), tz);
  const isAiBooked = booking.createdVia === 'AI_BOT';
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        'group flex w-full items-baseline gap-1.5 truncate text-left text-[10px] transition-colors hover:text-accent',
        booking.status === 'CANCELLED' && 'line-through text-muted-foreground/40',
        booking.status !== 'CANCELLED' && booking.isSandbox && 'italic text-muted-foreground/70',
        booking.status !== 'CANCELLED' && !booking.isSandbox && 'text-foreground',
      )}
      title={
        booking.isSandbox
          ? `[Sandbox] ${booking.serviceName} at ${time}`
          : `${booking.serviceName} at ${time}`
      }
    >
      {isAiBooked && !booking.isSandbox && (
        <span
          aria-hidden="true"
          className="inline-block h-[4px] w-[4px] shrink-0 rounded-full bg-accent"
          title="Booked by AI"
        />
      )}
      <span className="truncate font-medium">{booking.serviceName}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">{time}</span>
    </button>
  );
}

// ── Sheet variant: single booking detail ───────────────────────────

function SingleBookingSheet({
  booking,
  tz,
  isBuiltIn: _isBuiltIn,
  onSelectRelated: _onSelectRelated,
  onCancelled,
}: {
  booking: BookingRecord;
  tz?: string;
  isBuiltIn?: boolean;
  onSelectRelated: (b: BookingRecord) => void;
  onCancelled?: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showReschedule, setShowReschedule] = useState(false);

  const invalidateAndClose = (message: string) => {
    void queryClient.invalidateQueries({ queryKey: ['bookings'] });
    toast({ message });
    onCancelled?.();
  };

  const cancelMutation = useMutation({
    mutationFn: () => bookingApi.cancelBooking(booking.id),
    onSuccess: () => invalidateAndClose(`${booking.serviceName} cancelled.`),
  });

  const rescheduleMutation = useMutation({
    mutationFn: (startTime: string) => bookingApi.rescheduleBooking(booking.id, startTime),
    onSuccess: () => invalidateAndClose(`${booking.serviceName} rescheduled.`),
  });

  const statusMutation = useMutation({
    mutationFn: (status: 'COMPLETED' | 'NO_SHOW') =>
      bookingApi.updateBookingStatus(booking.id, status),
    onSuccess: (_, status) =>
      invalidateAndClose(
        status === 'COMPLETED'
          ? `${booking.serviceName} marked as completed.`
          : `${booking.serviceName} marked as no-show.`,
      ),
  });

  // The booking's own provider determines what actions are available —
  // not the salon's current active provider. A Calendly booking stays
  // read-only even if the salon later switched to Built-in.
  const isActive = booking.status === 'CONFIRMED' || booking.status === 'PENDING';
  const isOwnedLocally = !booking.provider || booking.provider === 'BUILT_IN';
  const canModify = isActive && isOwnedLocally;
  const canMarkStatus = canModify;

  return (
    <EditorialSheetContent
      title={booking.serviceName}
      subtitle={`${formatDateLong(new Date(booking.startTime), tz)} · ${formatTimeShort(new Date(booking.startTime), tz)}–${formatTimeShort(new Date(booking.endTime), tz)}`}
    >
      <EditorialSheetBody>
        {booking.isSandbox && (
          <div className="border-l-2 border-accent/40 bg-accent/[0.03] px-4 py-3">
            <p className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.22em] text-accent">
              <Sparkles className="h-3 w-3" strokeWidth={1.5} />
              Sandbox booking
            </p>
            <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
              Created via the Playground — excluded from real metrics, calendar stats, and customer
              records.
            </p>
          </div>
        )}

        {/* Actions menu — top-right, only for modifiable bookings */}
        {canModify && !showReschedule && (
          <div className="flex justify-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-accent/[0.06] hover:text-foreground"
                  aria-label="Booking actions"
                >
                  <MoreHorizontal className="h-5 w-5" strokeWidth={1.25} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setShowReschedule(true)}>
                  Reschedule
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => cancelMutation.mutate()}
                  disabled={cancelMutation.isPending}
                >
                  Cancel booking
                </DropdownMenuItem>
                {canMarkStatus && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => statusMutation.mutate('COMPLETED')}
                      disabled={statusMutation.isPending}
                    >
                      Mark completed
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => statusMutation.mutate('NO_SHOW')}
                      disabled={statusMutation.isPending}
                    >
                      Mark no-show
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {/* Inline reschedule form — replaces the actions menu when active */}
        {canModify && showReschedule && (
          <RescheduleForm
            onConfirm={(iso) => rescheduleMutation.mutate(iso)}
            onCancel={() => setShowReschedule(false)}
            isPending={rescheduleMutation.isPending}
            tz={tz}
          />
        )}

        <div className="space-y-6">
          <DetailRow label="Duration" value={`${booking.durationMinutes} min`} />

          <DetailRow
            label="Status"
            value={
              <span className="flex items-center gap-2.5">
                <span
                  className={cn('h-[7px] w-[7px] rounded-full', STATUS_DOT_CLASSES[booking.status])}
                />
                {STATUS_LABELS[booking.status]}
              </span>
            }
          />

          <DetailRow label="Source" value={CREATED_VIA_LABELS[booking.createdVia]} />

          {booking.provider && (
            <DetailRow label="Provider" value={formatProvider(booking.provider)} />
          )}

          {booking.customerName && <DetailRow label="Customer" value={booking.customerName} />}
          {booking.customerPhone && <DetailRow label="Phone" value={booking.customerPhone} />}
          {booking.customerEmail && <DetailRow label="Email" value={booking.customerEmail} />}
          {booking.notes && <DetailRow label="Notes" value={booking.notes} multiline />}
        </div>

        {/* External provider: read-only notice */}
        {!canModify && isActive && booking.provider && (
          <div className="border-t border-border pt-6">
            <p className="text-[11px] italic text-muted-foreground/60">
              Manage this booking in {formatProvider(booking.provider)} — changes sync back
              automatically.
            </p>
          </div>
        )}
      </EditorialSheetBody>
    </EditorialSheetContent>
  );
}

// ── Sheet variant: day list (all bookings for a clicked day) ───────

function DayListSheet({
  date,
  bookings,
  tz,
  onSelectBooking,
}: {
  date: Date;
  bookings: BookingRecord[];
  tz?: string;
  onSelectBooking: (b: BookingRecord) => void;
}) {
  return (
    <EditorialSheetContent
      title={formatDateLong(date, tz)}
      subtitle={`${bookings.length} booking${bookings.length !== 1 ? 's' : ''} on this day. Tap any row for the full details.`}
    >
      <EditorialSheetBody>
        <ul className="divide-y divide-border/60 border-y border-border/60">
          {bookings.map((b) => {
            const time = formatTimeShort(new Date(b.startTime), tz);
            const endTime = formatTimeShort(new Date(b.endTime), tz);
            const isAiBooked = b.createdVia === 'AI_BOT';
            return (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => onSelectBooking(b)}
                  className={cn(
                    'group flex w-full items-center justify-between gap-6 py-5 text-left transition-opacity hover:opacity-80',
                    b.isSandbox && 'opacity-60',
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      {isAiBooked && !b.isSandbox && (
                        <span
                          aria-hidden="true"
                          className="h-[5px] w-[5px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
                          title="Booked by AI"
                        />
                      )}
                      <p
                        className="font-display text-[18px] font-light leading-tight text-foreground"
                        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
                      >
                        {b.serviceName}
                      </p>
                    </div>
                    {b.customerName && (
                      <p className="text-[12px] leading-relaxed text-muted-foreground">
                        {b.customerName}
                      </p>
                    )}
                    <div className="flex items-center gap-3 pt-0.5 text-[10px] uppercase tracking-[0.22em] text-muted-foreground/70">
                      <span className="tabular-nums">
                        {time} – {endTime}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            'h-[6px] w-[6px] rounded-full',
                            STATUS_DOT_CLASSES[b.status],
                          )}
                        />
                        {STATUS_LABELS[b.status]}
                      </span>
                    </div>
                  </div>
                  <ChevronRight
                    className="h-4 w-4 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-foreground"
                    strokeWidth={1.5}
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </EditorialSheetBody>
    </EditorialSheetContent>
  );
}

// ── Sheet variant: new booking form ──────────────────────────────

function NewBookingSheet({
  prefillDate,
  onCreated,
}: {
  prefillDate?: string;
  onCreated: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [serviceName, setServiceName] = useState('');
  const [startTime, setStartTime] = useState(prefillDate ?? '');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [customerName, setCustomerName] = useState('');
  const [notes, setNotes] = useState('');

  const createMutation = useMutation({
    mutationFn: () =>
      bookingApi.createBooking({
        serviceName,
        startTime: new Date(startTime).toISOString(),
        durationMinutes,
        ...(customerName.trim() && { customerName: customerName.trim() }),
        ...(notes.trim() && { notes: notes.trim() }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      toast({ message: 'Booking created.' });
      onCreated();
    },
  });

  const canSubmit = serviceName.trim() !== '' && startTime !== '';

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) createMutation.mutate();
  };

  return (
    <EditorialSheetContent title="New booking" subtitle="Create a manual booking entry.">
      <EditorialSheetBody>
        <form onSubmit={handleSubmit} className="space-y-8">
          <EditorialField label="Service name">
            <EditorialInput
              placeholder="e.g. Balayage, Gel manicure"
              value={serviceName}
              onChange={(e) => setServiceName(e.target.value)}
              required
            />
          </EditorialField>

          <EditorialField label="Date & time">
            <EditorialInput
              type="datetime-local"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              required
            />
          </EditorialField>

          <EditorialField label="Duration (minutes)">
            <EditorialInput
              type="number"
              min={5}
              max={480}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
            />
          </EditorialField>

          <EditorialField label="Customer name" optional>
            <EditorialInput
              placeholder="Jane Doe"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </EditorialField>

          <EditorialField label="Notes" optional>
            <EditorialTextarea
              placeholder="Any additional details..."
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </EditorialField>

          <div className="flex items-center gap-4 pt-2">
            <EditorialSubmitButton
              type="submit"
              loading={createMutation.isPending}
              loadingText="Creating"
              disabled={!canSubmit}
            >
              Create booking
            </EditorialSubmitButton>
            <EditorialCancelButton
              type="button"
              onClick={onCreated}
              disabled={createMutation.isPending}
            >
              Cancel
            </EditorialCancelButton>
          </div>
        </form>
      </EditorialSheetBody>
    </EditorialSheetContent>
  );
}

// ── Detail row — now accepts ReactNode values (was string only) ────

function DetailRow({
  label,
  value,
  multiline,
}: {
  label: string;
  value: React.ReactNode;
  multiline?: boolean;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
        {label}
      </p>
      <div className={cn('text-[14px] text-foreground', multiline ? 'whitespace-pre-wrap' : '')}>
        {value}
      </div>
    </div>
  );
}

// ── Reschedule form (inline calendar + time grid) ─────────────────

function RescheduleForm({
  onConfirm,
  onCancel,
  isPending,
  tz,
}: {
  onConfirm: (iso: string) => void;
  onCancel: () => void;
  isPending: boolean;
  tz?: string;
}) {
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');
  const [calCursor, setCalCursor] = useState(() => startOfMonth(new Date()));

  const { days: calDays } = useMemo(() => buildMonthGrid(calCursor), [calCursor]);
  const todayStr = ymd(new Date(), tz);
  const cursorMonth = ymd(calCursor, tz).slice(0, 7); // "YYYY-MM"

  // Time slots 8am–8pm in 30-min increments
  const timeSlots = useMemo(() => {
    const slots: { value: string; label: string }[] = [];
    for (let h = 8; h <= 20; h++) {
      for (const m of [0, 30]) {
        if (h === 20 && m === 30) continue;
        const hh = String(h).padStart(2, '0');
        const mm = String(m).padStart(2, '0');
        const value = `${hh}:${mm}`;
        const label = new Date(`2000-01-01T${value}`).toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
        });
        slots.push({ value, label });
      }
    }
    return slots;
  }, []);

  const calMidMonth = new Date(Date.UTC(calCursor.getUTCFullYear(), calCursor.getUTCMonth(), 15));
  const calMonthLabel = calMidMonth.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

  return (
    <div className="space-y-6 border border-border p-6">
      <div className="flex items-center justify-between">
        <p
          className="font-display text-[18px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          Reschedule
        </p>
        <EditorialCancelButton type="button" onClick={onCancel} disabled={isPending}>
          Back
        </EditorialCancelButton>
      </div>

      {/* Phase 1: Date — mini calendar */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            {selectedDate ? 'Date' : 'Pick a date'}
          </p>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCalCursor((c) => addMonths(c, -1))}
              className="p-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
            <span className="min-w-[120px] text-center text-[11px] tabular-nums text-muted-foreground">
              {calMonthLabel}
            </span>
            <button
              type="button"
              onClick={() => setCalCursor((c) => addMonths(c, 1))}
              className="p-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-7 text-center text-[10px] uppercase tracking-wider text-muted-foreground/50">
          {WEEKDAY_LABELS.map((d) => (
            <span key={d} className="py-1">
              {d}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {calDays.map((day) => {
            const dayStr = ymd(day, tz);
            const inMonth = dayStr.slice(0, 7) === cursorMonth;
            const isPast = dayStr < todayStr;
            const isSelected = dayStr === selectedDate;
            const isToday = dayStr === todayStr;
            return (
              <button
                key={day.toISOString()}
                type="button"
                disabled={isPast || !inMonth}
                onClick={() => setSelectedDate(dayStr)}
                className={cn(
                  'py-2 text-[12px] tabular-nums transition-colors',
                  !inMonth && 'invisible',
                  isPast && 'text-muted-foreground/20 cursor-not-allowed',
                  !isPast && !isSelected && 'text-muted-foreground hover:text-foreground',
                  isSelected && 'bg-accent/10 text-accent font-medium',
                  isToday && !isSelected && 'text-accent',
                )}
              >
                {day.getDate()}
              </button>
            );
          })}
        </div>
      </div>

      {/* Phase 2: Time — slot grid (only after date is picked) */}
      {selectedDate && (
        <div className="space-y-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            {selectedTime ? 'Time' : 'Pick a time'}
          </p>
          <div className="grid grid-cols-4 gap-px bg-border">
            {timeSlots.map((slot) => {
              const isSelected = slot.value === selectedTime;
              return (
                <button
                  key={slot.value}
                  type="button"
                  onClick={() => setSelectedTime(slot.value)}
                  className={cn(
                    'bg-background px-2 py-2.5 text-[11px] tabular-nums transition-colors',
                    isSelected
                      ? 'bg-accent/10 text-accent font-medium'
                      : 'text-muted-foreground hover:text-foreground hover:bg-accent/[0.03]',
                  )}
                >
                  {slot.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Confirm */}
      {selectedDate && selectedTime && (
        <EditorialSubmitButton
          type="button"
          onClick={() => onConfirm(toSalonIso(selectedDate, selectedTime, tz))}
          loading={isPending}
          loadingText="Saving"
        >
          Move to {formatDateLabel(selectedDate)} at{' '}
          {timeSlots.find((s) => s.value === selectedTime)?.label}
        </EditorialSubmitButton>
      )}
    </div>
  );
}

// ── Helpers ────────────────────────────────────────────────────────

function formatProvider(provider: string): string {
  const map: Record<string, string> = {
    CALENDLY: 'Calendly',
    GOOGLE_CALENDAR: 'Google Calendar',
    SQUARE: 'Square',
    APPLE_CALENDAR: 'Apple Calendar',
    BUILT_IN: 'Built-in scheduler',
  };
  return map[provider] ?? provider;
}

// All calendar math uses UTC to avoid local-timezone drift when the
// browser's timezone differs from the salon's timezone.

function startOfMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

function addMonths(d: Date, n: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
}

function ymd(d: Date, tz?: string): string {
  if (tz) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
  }
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildMonthGrid(cursor: Date) {
  const first = startOfMonth(cursor);
  const dow = first.getUTCDay(); // 0=Sun
  const startOfGrid = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate() - dow),
  );
  const days: Date[] = [];
  for (let i = 0; i < 42; i += 1) {
    days.push(new Date(startOfGrid.getTime() + i * 86_400_000));
  }
  const endOfGrid = new Date(days[days.length - 1].getTime() + 86_400_000 - 1);
  return { startOfGrid, endOfGrid, days };
}

function formatTimeShort(d: Date, tz?: string): string {
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    ...(tz && { timeZone: tz }),
  });
}

function formatDateLong(d: Date, tz?: string): string {
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    ...(tz && { timeZone: tz }),
    day: 'numeric',
    year: 'numeric',
  });
}

/** Format a YYYY-MM-DD string as "Mon, Apr 13" without any Date parsing TZ issues. */
function formatDateLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  // Use UTC constructor to avoid any local TZ shift
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Build an ISO string that represents a date+time in the salon's timezone.
 * We can't use `new Date('2026-04-13T14:00')` because that parses as the
 * browser's local timezone. Instead, we compute the UTC offset for the
 * target timezone and construct the correct UTC instant.
 */
function toSalonIso(date: string, time: string, tz?: string): string {
  if (!tz) {
    // No timezone info — fall back to local (best effort)
    return new Date(`${date}T${time}`).toISOString();
  }
  // Create a reference date at the target date+time to get the TZ offset.
  // Intl.DateTimeFormat with timeZoneName gives us the offset in the
  // target timezone, but that's cumbersome to parse. Instead, we use the
  // difference between the UTC interpretation and the TZ interpretation.
  // Get the UTC offset for the target timezone at the target date.
  // Strategy: format the target date in UTC and in the target TZ, then
  // compare the difference.
  const refUtc = new Date(`${date}T${time}:00Z`);
  // Format refUtc in the target TZ → gives us wall-clock in that TZ
  const wallParts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(refUtc);
  const get = (type: string) => wallParts.find((p) => p.type === type)?.value ?? '0';
  const wallStr = `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}Z`;
  const wallAsUtc = new Date(wallStr);
  // offset = wall clock - UTC. So actual UTC = target wall clock - offset
  const offsetMs = wallAsUtc.getTime() - refUtc.getTime();
  return new Date(refUtc.getTime() - offsetMs).toISOString();
}
