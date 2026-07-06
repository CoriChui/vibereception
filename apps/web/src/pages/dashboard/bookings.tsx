import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  EditorialSheet,
  EditorialSheetBody,
  EditorialSheetContent,
  EditorialCancelButton,
  EditorialSubmitButton,
  EditorialField,
  EditorialInput,
  EditorialSelect,
  EditorialTextarea,
} from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import {
  bookingApi,
  salonApi,
  staffApi,
  type BookingCreatedVia,
  type BookingRecord,
  type BookingStatus,
  type StaffMemberRow,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import {
  buildMonthGrid,
  currentMonth,
  addMonths as addMonthsUtil,
  formatMonth,
  todayStr,
  isToday as isTodayUtil,
  isPast as isPastUtil,
  monthOf,
  formatTime as fmtTime,
  formatDateLong as fmtDateLong,
  formatDateShort,
  generateTimeSlots,
  toUTCISO,
  dateOfBooking,
  WEEKDAY_LABELS_US,
} from '@/lib/date-utils';
import { DateTime } from 'luxon';

/*
 * Bookings calendar page — basic month view per HANDOFF.md pragmatic
 * shortcut. Drag-to-reschedule and week view are deferred. Clicking a
 * booking slides out a detail panel (EditorialSheet). Clicking "+ X more"
 * on a dense day opens a day list variant of the same sheet.
 */

// Status → translation-key map. Typed t() rejects template-string keys, so we
// look the label up by enum value at render time.
const STATUS_LABEL_KEYS = {
  PENDING: 'booking:status.pending',
  CONFIRMED: 'booking:status.confirmed',
  CANCELLED: 'booking:status.cancelled',
  COMPLETED: 'booking:status.completed',
  NO_SHOW: 'booking:status.noShow',
} as const satisfies Record<BookingStatus, string>;

// Dot color per booking status — matches the editorial system used on
// the BookingProviderPanel and InstagramConnection cards. Confirmed gets
// the accent halo; terminal/negative statuses use a quieter treatment.
const STATUS_DOT_CLASSES: Record<BookingStatus, string> = {
  PENDING: 'border border-accent/60',
  CONFIRMED: 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]',
  CANCELLED: 'bg-destructive/60',
  COMPLETED: 'bg-emerald-500/70',
  NO_SHOW: 'bg-amber-500/70',
};

/** Resolve display status: past confirmed bookings are implicitly "completed".
 *  Also catches "Canceled:" titled events from Google Calendar / Calendly sync. */
function displayStatus(booking: BookingRecord): BookingStatus {
  if (booking.serviceName.startsWith('Canceled:')) return 'CANCELLED';
  if (booking.status === 'CONFIRMED' && new Date(booking.endTime) < new Date()) {
    return 'COMPLETED';
  }
  return booking.status;
}

const CREATED_VIA_KEYS = {
  AI_BOT: 'booking:createdVia.aiBot',
  MANUAL: 'booking:createdVia.manual',
  PROVIDER_SYNC: 'booking:createdVia.providerSync',
  IMPORTED: 'booking:createdVia.imported',
} as const satisfies Record<BookingCreatedVia, string>;

// Discriminated-union state for the slide-out sheet — single booking or
// a day-level list (when a dense day is clicked on "+ X more"). null
// closes the sheet.
type DetailView =
  | { kind: 'single'; booking: BookingRecord }
  | { kind: 'day'; dateStr: string; bookings: BookingRecord[] }
  | null;

type CalendarView = 'month' | 'staff';
type StaffRange = 7 | 14 | 30;
const STAFF_RANGE_OPTIONS: readonly StaffRange[] = [7, 14, 30];

export default function BookingsPage() {
  const { t } = useTranslation(['booking', 'common']);
  const [[curYear, curMonth], setCursor] = useState(() =>
    currentMonth(Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  const [detail, setDetail] = useState<DetailView>(null);
  const [newBookingOpen, setNewBookingOpen] = useState(false);
  const [newBookingDate, setNewBookingDate] = useState('');
  const [calendarView, setCalendarView] = useState<CalendarView>('month');
  const [staffRange, setStaffRange] = useState<StaffRange>(7);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });
  const tz = salon?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  const { data: bookingStatus } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });
  const canCreateBooking = bookingStatus?.capabilities?.canCreateBooking ?? false;

  const grid = useMemo(() => buildMonthGrid(curYear, curMonth), [curYear, curMonth]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['bookings', curYear, curMonth],
    queryFn: () => bookingApi.listBookings(grid.gridStart, grid.gridEnd),
  });

  const bookings = data?.bookings ?? [];

  // Active staff — used for the "By staff" week view toggle. If the
  // salon has zero active staff, we hide the toggle entirely and always
  // show the month view.
  const { data: staffData } = useQuery({
    queryKey: ['staff', 'active'],
    queryFn: () => staffApi.list(true),
  });
  const activeStaff: StaffMemberRow[] = staffData?.staff ?? [];
  const hasStaff = activeStaff.length > 0;
  const effectiveView: CalendarView = hasStaff ? calendarView : 'month';

  // Week-view window: today + next (range-1) days in the salon timezone.
  const weekDays = useMemo(() => {
    const start = DateTime.now().setZone(tz).startOf('day');
    return Array.from({ length: staffRange }, (_, i) => start.plus({ days: i }).toISODate()!);
  }, [tz, staffRange]);

  const weekRange = useMemo(() => {
    const startISO = DateTime.now().setZone(tz).startOf('day').toUTC().toISO()!;
    const endISO = DateTime.now()
      .setZone(tz)
      .plus({ days: staffRange })
      .startOf('day')
      .toUTC()
      .toISO()!;
    return { start: startISO, end: endISO };
  }, [tz, staffRange]);

  const { data: weekData } = useQuery({
    queryKey: ['bookings', 'week', weekRange.start, weekRange.end],
    queryFn: () => bookingApi.listBookings(weekRange.start, weekRange.end),
    enabled: effectiveView === 'staff',
  });
  const weekBookings = weekData?.bookings ?? [];
  const activeWeekBookings = useMemo(() => {
    const active = ['CONFIRMED', 'PENDING'];
    return weekBookings.filter((b) => active.includes(displayStatus(b)) && true);
  }, [weekBookings]);

  // Group bookings by yyyy-mm-dd in the salon's timezone for fast cell lookup
  // Only show active bookings on the calendar grid. Terminal statuses
  // (cancelled, completed, no-show) are historical — they clutter the
  // grid and aren't actionable. They're still accessible in the day
  // detail sheet.
  const activeBookings = useMemo(() => {
    const active = ['CONFIRMED', 'PENDING'];
    return bookings.filter((b) => active.includes(displayStatus(b)) && true);
  }, [bookings]);

  const bookingsByDay = useMemo(() => {
    const map = new Map<string, BookingRecord[]>();
    for (const b of activeBookings) {
      const key = dateOfBooking(b.startTime, tz);
      const list = map.get(key) ?? [];
      list.push(b);
      map.set(key, list);
    }
    return map;
  }, [activeBookings, tz]);

  const monthLabel = formatMonth(curYear, curMonth);
  const monthDescription = t('calendar.monthDescription', {
    count: activeBookings.length,
    month: monthLabel,
  });
  const staffDescription = t('calendar.staffDescription', {
    count: activeWeekBookings.length,
    days: staffRange,
  });
  const hasBookings = bookings.length > 0;

  return (
    <div className="flex h-full flex-col max-w-5xl">
      <Tabs defaultValue="calendar" className="flex h-full flex-col">
        <div className="shrink-0 px-4 pt-2 sm:px-6 sm:pt-6 md:px-10 md:pt-10 pb-0 space-y-2 sm:space-y-4">
          <PageHeader title={t('header.title')} />
          <TabsList>
            <TabsTrigger value="calendar">{t('tabs.calendar')}</TabsTrigger>
            <TabsTrigger value="history">{t('tabs.history')}</TabsTrigger>
          </TabsList>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 md:px-10">
          <TabsContent value="calendar" className="mt-6 sm:mt-8 space-y-4 sm:space-y-6">
            <p className="text-[12px] text-muted-foreground">
              {effectiveView === 'staff' ? staffDescription : monthDescription}
            </p>

            {hasStaff && (
              <div className="hidden md:flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCalendarView('month')}
                  className={cn(
                    'px-3 py-1.5 text-[10px] sm:text-[11px] uppercase tracking-[0.22em] transition-colors',
                    effectiveView === 'month'
                      ? 'bg-accent/10 text-accent'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('calendar.viewMonth')}
                </button>
                <button
                  type="button"
                  onClick={() => setCalendarView('staff')}
                  className={cn(
                    'px-3 py-1.5 text-[10px] sm:text-[11px] uppercase tracking-[0.22em] transition-colors',
                    effectiveView === 'staff'
                      ? 'bg-accent/10 text-accent'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('calendar.viewStaff')}
                </button>
              </div>
            )}

            {effectiveView === 'month' && (
              <div className="space-y-3 border-b border-border pb-4 md:hidden">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-0">
                    <button
                      type="button"
                      onClick={() => setCursor(([y, m]) => addMonthsUtil(y, m, -1))}
                      className="flex h-11 w-11 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                      aria-label={t('calendar.prevMonth')}
                    >
                      <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
                    </button>
                    <p
                      className="font-display text-[18px] font-light italic tracking-tight text-foreground"
                      style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
                    >
                      {monthLabel}
                    </p>
                    <button
                      type="button"
                      onClick={() => setCursor(([y, m]) => addMonthsUtil(y, m, 1))}
                      className="flex h-11 w-11 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                      aria-label={t('calendar.nextMonth')}
                    >
                      <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
                    </button>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setCursor(currentMonth(tz))}
                      className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {t('calendar.today')}
                    </button>
                    {canCreateBooking && (
                      <button
                        type="button"
                        onClick={() => {
                          setNewBookingDate('');
                          setNewBookingOpen(true);
                        }}
                        className="flex h-9 w-9 items-center justify-center text-accent transition-colors hover:text-accent/80"
                        aria-label={t('calendar.newBooking')}
                      >
                        <Plus className="h-4 w-4" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {effectiveView === 'month' && (
              <div className="hidden md:flex items-center justify-between border-b border-border pb-4">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setCursor(([y, m]) => addMonthsUtil(y, m, -1))}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent/10 hover:text-foreground"
                    aria-label={t('calendar.prevMonth')}
                  >
                    <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCursor(([y, m]) => addMonthsUtil(y, m, 1))}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent/10 hover:text-foreground"
                    aria-label={t('calendar.nextMonth')}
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
                    onClick={() => setCursor(currentMonth(tz))}
                    className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {t('calendar.today')}
                  </button>
                  {canCreateBooking && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewBookingDate('');
                        setNewBookingOpen(true);
                      }}
                      className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.22em] text-accent transition-colors hover:text-accent/80"
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                      {t('calendar.newBooking')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {effectiveView === 'staff' && (
              <div className="hidden md:flex items-center justify-between border-b border-border pb-4">
                <p
                  className="font-display text-[18px] sm:text-[24px] font-light italic tracking-tight text-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
                >
                  {t('staffView.nextDays', { days: staffRange })}
                </p>
                <div className="flex items-center gap-2 sm:gap-4">
                  <div className="flex items-center gap-1">
                    {STAFF_RANGE_OPTIONS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setStaffRange(value)}
                        className={cn(
                          'px-2.5 py-2.5 sm:py-1 text-[10px] font-medium uppercase tracking-[0.22em] transition-colors',
                          staffRange === value
                            ? 'text-accent'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {t('staffView.rangeDays', { count: value })}
                      </button>
                    ))}
                  </div>
                  {canCreateBooking && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewBookingDate('');
                        setNewBookingOpen(true);
                      }}
                      className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.22em] text-accent transition-colors hover:text-accent/80"
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                      {t('calendar.newBooking')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Calendar grid */}
            {effectiveView === 'month' && isLoading && (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
              </div>
            )}

            {effectiveView === 'month' && isError && (
              <div className="flex items-center justify-center py-16 text-sm text-destructive">
                {t('calendar.loadError')}
              </div>
            )}

            {/* Empty-state — replaces the grid entirely when the month has
          zero bookings. Editorial negative space reads stronger than
          "empty grid with floating text." The month nav above still
          shows which month we're on, so spatial context is preserved
          and the user can paginate with the chevrons. */}
            {effectiveView === 'month' && !isLoading && !isError && !hasBookings && (
              <div className="flex min-h-[360px] flex-col items-center justify-center border border-dashed border-border/60 px-8 py-20 text-center">
                <p
                  className="font-display text-[28px] font-light italic leading-snug text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  {t('calendar.empty.title')}
                </p>
                <div className="mt-6 h-px w-12 bg-accent/40" />
                <p className="mt-6 max-w-[340px] text-[12px] leading-relaxed text-muted-foreground/70">
                  {t('calendar.empty.body')}
                </p>
              </div>
            )}

            {effectiveView === 'month' && !isLoading && !isError && hasBookings && (
              <div className="hidden md:block overflow-x-auto">
                <div className="grid grid-cols-7 border-b border-border">
                  {WEEKDAY_LABELS_US.map((label) => (
                    <div
                      key={label}
                      className="py-3 text-center text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground"
                    >
                      {label}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7">
                  {grid.days.map((dayStr) => {
                    const inMonth = monthOf(dayStr) === grid.month;
                    const today = isTodayUtil(dayStr, tz);
                    const list = bookingsByDay.get(dayStr) ?? [];
                    const visibleBookings = list.slice(0, 3);
                    const hiddenCount = list.length - visibleBookings.length;
                    const dow = new Date(`${dayStr}T00:00:00Z`).getUTCDay();
                    const isWeekend = dow === 0 || dow === 6;
                    const loadTint =
                      list.length === 0
                        ? ''
                        : list.length <= 3
                          ? 'bg-accent/[0.025]'
                          : list.length <= 6
                            ? 'bg-accent/[0.05]'
                            : 'bg-accent/[0.075]';
                    return (
                      <div
                        key={dayStr}
                        className={cn(
                          'group relative min-h-[120px] border-b border-r border-border p-2 transition-all duration-200',
                          inMonth ? 'bg-transparent' : 'bg-muted/[0.03]',
                          inMonth && loadTint,
                          today && 'bg-accent/[0.04]',
                          canCreateBooking && inMonth && 'cursor-pointer hover:bg-accent/[0.08]',
                        )}
                        onClick={() => {
                          if (!canCreateBooking || !inMonth) return;
                          setNewBookingDate(dayStr);
                          setNewBookingOpen(true);
                        }}
                      >
                        {today && (
                          <span
                            aria-hidden
                            className="absolute left-0 top-0 h-full w-[2px] bg-accent"
                          />
                        )}
                        <div className="mb-1.5 flex items-center justify-between">
                          <span
                            className={cn(
                              'text-[11px] tabular-nums transition-colors',
                              today
                                ? 'font-semibold text-accent'
                                : !inMonth
                                  ? 'text-muted-foreground/40'
                                  : isWeekend
                                    ? 'text-foreground/60'
                                    : 'text-foreground',
                            )}
                          >
                            {parseInt(dayStr.slice(8), 10)}
                          </span>
                        </div>
                        <div className="space-y-0.5">
                          {visibleBookings.map((b, i) => (
                            <div
                              key={b.id}
                              className={cn(i > 0 && 'border-t border-border/40 pt-0.5')}
                            >
                              <BookingCell
                                booking={b}
                                tz={tz}
                                onClick={() => setDetail({ kind: 'single', booking: b })}
                              />
                            </div>
                          ))}
                          {hiddenCount > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDetail({ kind: 'day', dateStr: dayStr, bookings: list });
                              }}
                              className="mt-1 flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
                              aria-label={t('calendar.moreBookings', { count: hiddenCount })}
                            >
                              <span aria-hidden className="flex items-end gap-[1px] h-2">
                                {Array.from({ length: Math.min(hiddenCount, 4) }).map((_, i) => (
                                  <span
                                    key={i}
                                    className="w-[2px] bg-current"
                                    style={{ height: `${4 + i}px` }}
                                  />
                                ))}
                              </span>
                              <span className="text-[10px] tabular-nums">{hiddenCount}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {effectiveView === 'month' && !isLoading && !isError && hasBookings && (
              <MobileAgendaView
                bookingsByDay={bookingsByDay}
                grid={grid}
                tz={tz}
                onSelectBooking={(b) => setDetail({ kind: 'single', booking: b })}
              />
            )}

            {effectiveView === 'staff' && (
              <div className="hidden md:block">
                <StaffWeekView
                  staff={activeStaff}
                  bookings={activeWeekBookings}
                  weekDays={weekDays}
                  tz={tz}
                  onSelectBooking={(b) => setDetail({ kind: 'single', booking: b })}
                />
              </div>
            )}
          </TabsContent>

          {/* ── History tab ── */}
          <TabsContent value="history" className="mt-4 sm:mt-8">
            <HistoryList
              tz={tz}
              onSelectBooking={(b) => setDetail({ kind: 'single', booking: b })}
            />
          </TabsContent>
        </div>
      </Tabs>

      {/* Detail slide-out — shared between Calendar and History tabs */}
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
            isBuiltIn={canCreateBooking}
            onSelectRelated={(b) => setDetail({ kind: 'single', booking: b })}
            onCancelled={() => setDetail(null)}
          />
        )}
        {detail?.kind === 'day' && (
          <DayListSheet
            dateStr={detail.dateStr}
            bookings={detail.bookings}
            tz={tz}
            onSelectBooking={(b) => setDetail({ kind: 'single', booking: b })}
          />
        )}
      </EditorialSheet>

      {/* New booking slide-out */}
      <EditorialSheet open={newBookingOpen} onOpenChange={setNewBookingOpen}>
        {newBookingOpen && (
          <NewBookingSheet
            prefillDate={newBookingDate}
            tz={tz}
            onCreated={() => setNewBookingOpen(false)}
          />
        )}
      </EditorialSheet>
    </div>
  );
}

function MobileAgendaView({
  bookingsByDay,
  grid,
  tz,
  onSelectBooking,
}: {
  bookingsByDay: Map<string, BookingRecord[]>;
  grid: { month: string; days: string[] };
  tz: string;
  onSelectBooking: (b: BookingRecord) => void;
}) {
  const daysWithBookings = grid.days
    .filter((d) => monthOf(d) === grid.month && (bookingsByDay.get(d)?.length ?? 0) > 0)
    .map((d) => ({
      dateStr: d,
      bookings: (bookingsByDay.get(d) ?? []).sort((a, z) => a.startTime.localeCompare(z.startTime)),
    }));

  if (daysWithBookings.length === 0) return null;

  return (
    <div className="md:hidden space-y-0">
      {daysWithBookings.map(({ dateStr, bookings }) => {
        const today = isTodayUtil(dateStr, tz);
        const dayLabel = DateTime.fromISO(dateStr).toFormat('EEEE, MMM d').toUpperCase();
        return (
          <div key={dateStr} className="relative">
            {today && (
              <span aria-hidden className="absolute left-0 top-0 bottom-0 w-[2px] bg-accent" />
            )}
            <div className={cn('border-t border-border px-1 py-3', today && 'pl-4')}>
              <p
                className={cn(
                  'text-[10px] font-medium uppercase tracking-[0.22em]',
                  today ? 'text-accent' : 'text-muted-foreground',
                )}
              >
                {dayLabel}
              </p>
            </div>
            <ul>
              {bookings.map((b) => {
                const time = fmtTime(b.startTime, tz);
                const status = displayStatus(b);
                const secondaryParts = [b.customerName, b.staffMemberName]
                  .filter(Boolean)
                  .join(' \u00b7 ');
                return (
                  <li key={b.id} className="border-t border-border/40">
                    <button
                      type="button"
                      onClick={() => onSelectBooking(b)}
                      className={cn(
                        'flex w-full items-start gap-3 px-1 py-3.5 text-left transition-colors active:bg-accent/[0.04]',
                        today && 'pl-4',
                        b.isSandbox && 'opacity-60',
                      )}
                    >
                      <span
                        className={cn(
                          'mt-[5px] h-[7px] w-[7px] shrink-0 rounded-full',
                          STATUS_DOT_CLASSES[status],
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-3">
                          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                            {time}
                          </span>
                          <span
                            className={cn(
                              'truncate text-[14px] text-foreground',
                              b.isSandbox && 'italic',
                            )}
                          >
                            {b.serviceName}
                          </span>
                        </div>
                        {secondaryParts && (
                          <p className="mt-0.5 truncate text-[12px] text-muted-foreground/60">
                            {secondaryParts}
                          </p>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      <div className="border-t border-border" />
    </div>
  );
}

// ── Staff initial chip ────────────────────────────────────────────

// Six editorial tints — all on-brand. Deterministic mapping by staff id
// so each stylist gets a stable colour across sessions.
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
  const cleaned = name.replace(/^TEST_/, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function StaffInitialChip({
  staffName,
  staffId,
}: {
  staffName: string | null;
  staffId: string | null;
}) {
  const { t } = useTranslation(['booking', 'common']);
  if (!staffName) {
    // Unassigned — hairline circle with "—"
    return (
      <span
        aria-label={t('unassigned')}
        title={t('unassigned')}
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border text-[8px] text-muted-foreground/60"
      >
        —
      </span>
    );
  }
  const initials = staffInitials(staffName);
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
      {initials}
    </span>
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
  tz: string;
}) {
  const time = fmtTime(booking.startTime, tz);
  const fullTitle = booking.staffMemberName
    ? `${booking.serviceName} · ${time} · ${booking.staffMemberName}`
    : `${booking.serviceName} · ${time}`;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        'group/row relative flex w-full items-center gap-1.5 text-left text-[10px] leading-tight transition-colors',
        booking.isSandbox ? 'italic text-muted-foreground/60' : 'text-foreground hover:text-accent',
      )}
      title={fullTitle}
    >
      <span className="min-w-0 flex-1 truncate">{booking.serviceName}</span>
      <span className="shrink-0 tabular-nums opacity-50">{time}</span>
      <StaffInitialChip staffName={booking.staffMemberName} staffId={booking.staffMemberId} />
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
  tz: string;
  isBuiltIn?: boolean;
  onSelectRelated: (b: BookingRecord) => void;
  onCancelled?: () => void;
}) {
  const { t } = useTranslation(['booking', 'common']);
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
    onSuccess: () =>
      invalidateAndClose(t('detail.toast.cancelled', { service: booking.serviceName })),
  });

  const rescheduleMutation = useMutation({
    mutationFn: (args: { startTime: string; staffMemberId: string | null }) =>
      bookingApi.rescheduleBooking(booking.id, args.startTime, args.staffMemberId),
    onSuccess: () =>
      invalidateAndClose(t('detail.toast.rescheduled', { service: booking.serviceName })),
  });

  // Active staff for the reschedule dropdown — fetched lazily so the
  // query only fires when the detail sheet is open. Same filtering as
  // NewBookingSheet: qualified staff for the booked service, fall back
  // to all active staff if no matches.
  const { data: staffData } = useQuery({
    queryKey: ['staff', 'active'],
    queryFn: () => staffApi.list(true),
  });
  const activeStaff: StaffMemberRow[] = staffData?.staff ?? [];

  const statusMutation = useMutation({
    mutationFn: (status: 'COMPLETED' | 'NO_SHOW') =>
      bookingApi.updateBookingStatus(booking.id, status),
    onSuccess: (_, status) =>
      invalidateAndClose(
        status === 'COMPLETED'
          ? t('detail.toast.completed', { service: booking.serviceName })
          : t('detail.toast.noShow', { service: booking.serviceName }),
      ),
  });

  // The booking's own provider determines what actions are available —
  // not the salon's current active provider. A Calendly booking stays
  // read-only even if the salon later switched to Built-in.
  const isActive = booking.status === 'CONFIRMED' || booking.status === 'PENDING';
  // All active bookings can be cancelled (backend validates per-provider).
  const canCancel = isActive;
  // Reschedule: all direct-tier providers support it (Built-in, Google, Square, Apple).
  // Calendly uses an external reschedule URL instead.
  const rescheduleProviders = new Set(['BUILT_IN', 'GOOGLE_CALENDAR', 'SQUARE', 'APPLE_CALENDAR']);
  const canReschedule =
    isActive && (!booking.provider || rescheduleProviders.has(booking.provider));
  // Status changes (completed / no-show) work for all providers — backend
  // handles per-provider API calls (e.g. Calendly no-show).
  const hasCalendlyRescheduleUrl =
    isActive && booking.provider === 'CALENDLY' && booking.rescheduleUrl;

  return (
    <EditorialSheetContent
      title={booking.serviceName}
      subtitle={`${fmtDateLong(booking.startTime, tz)} · ${fmtTime(booking.startTime, tz)}–${fmtTime(booking.endTime, tz)}`}
    >
      <EditorialSheetBody>
        {booking.isSandbox && (
          <div className="border-l-2 border-accent/40 bg-accent/[0.03] px-4 py-3">
            <p className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.22em] text-accent">
              <Sparkles className="h-3 w-3" strokeWidth={1.5} />
              {t('detail.sandbox.title')}
            </p>
            <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
              {t('detail.sandbox.body')}
            </p>
          </div>
        )}

        {canCancel && !showReschedule && (
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 border-t border-border pt-4">
            {canReschedule && (
              <button
                type="button"
                onClick={() => setShowReschedule(true)}
                className="flex-1 sm:flex-none min-h-[44px] px-4 text-[10px] font-medium uppercase tracking-[0.22em] text-foreground border border-border transition-colors hover:border-accent hover:text-accent"
              >
                {t('detail.reschedule')}
              </button>
            )}
            {hasCalendlyRescheduleUrl && (
              <a
                href={booking.rescheduleUrl!}
                target="_blank"
                rel="noopener noreferrer"
                className="flex flex-1 sm:flex-none items-center justify-center gap-2 min-h-[44px] px-4 text-[10px] font-medium uppercase tracking-[0.22em] text-foreground border border-border transition-colors hover:border-accent hover:text-accent"
              >
                {t('detail.reschedule')}
                <ExternalLink className="h-3 w-3 opacity-50" strokeWidth={1.5} />
              </a>
            )}
            <button
              type="button"
              onClick={() => cancelMutation.mutate()}
              disabled={cancelMutation.isPending}
              className="flex-1 sm:flex-none min-h-[44px] px-4 text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground border border-border transition-colors hover:border-destructive hover:text-destructive disabled:opacity-50"
            >
              {cancelMutation.isPending ? t('detail.cancelling') : t('common:actions.cancel')}
            </button>
            {new Date(booking.startTime) < new Date() && (
              <button
                type="button"
                onClick={() => statusMutation.mutate('NO_SHOW')}
                disabled={statusMutation.isPending}
                className="flex-1 sm:flex-none min-h-[44px] px-4 text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground border border-border transition-colors hover:border-foreground hover:text-foreground disabled:opacity-50"
              >
                {t('detail.noShowAction')}
              </button>
            )}
          </div>
        )}

        {/* Inline reschedule form — replaces the actions menu when active */}
        {canReschedule && showReschedule && (
          <RescheduleForm
            onConfirm={(iso, staffMemberId) =>
              rescheduleMutation.mutate({ startTime: iso, staffMemberId })
            }
            onCancel={() => setShowReschedule(false)}
            isPending={rescheduleMutation.isPending}
            tz={tz}
            serviceName={booking.serviceName}
            currentStaffMemberId={booking.staffMemberId ?? ''}
            activeStaff={activeStaff}
          />
        )}

        <div className="space-y-6">
          <DetailRow
            label={t('detail.fields.duration')}
            value={t('detail.minutes', { count: booking.durationMinutes })}
          />

          <DetailRow
            label={t('detail.fields.status')}
            value={
              <span className="flex items-center gap-2.5">
                <span
                  className={cn(
                    'h-[7px] w-[7px] rounded-full',
                    STATUS_DOT_CLASSES[displayStatus(booking)],
                  )}
                />
                {t(STATUS_LABEL_KEYS[displayStatus(booking)])}
              </span>
            }
          />

          <DetailRow
            label={t('detail.fields.source')}
            value={t(CREATED_VIA_KEYS[booking.createdVia])}
          />

          {booking.provider && (
            <DetailRow
              label={t('detail.fields.provider')}
              value={formatProvider(booking.provider, t('providers.builtIn'))}
            />
          )}

          {booking.customerName && (
            <DetailRow label={t('detail.fields.customer')} value={booking.customerName} />
          )}
          {booking.customerPhone && (
            <DetailRow label={t('detail.fields.phone')} value={booking.customerPhone} />
          )}
          {booking.customerEmail && (
            <DetailRow label={t('detail.fields.email')} value={booking.customerEmail} />
          )}
          {booking.staffMemberName && (
            <DetailRow label={t('detail.fields.staff')} value={booking.staffMemberName} />
          )}
          {booking.notes && (
            <DetailRow label={t('detail.fields.notes')} value={booking.notes} multiline />
          )}
        </div>

        {/* External provider: Calendly action links */}
        {booking.provider === 'CALENDLY' && isActive && booking.rescheduleUrl && (
          <div className="border-t border-border pt-6 space-y-3">
            <a
              href={booking.rescheduleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 text-[11px] text-accent hover:underline"
            >
              <ExternalLink className="h-3 w-3" strokeWidth={1.5} />
              {t('detail.rescheduleOnCalendly')}
            </a>
          </div>
        )}

        {/* External provider: read-only notice (non-Calendly or no action URLs) */}
        {!canCancel && isActive && booking.provider && booking.provider !== 'CALENDLY' && (
          <div className="border-t border-border pt-6">
            <p className="text-[11px] italic text-muted-foreground/60">
              {t('detail.externalNotice', {
                provider: formatProvider(booking.provider, t('providers.builtIn')),
              })}
            </p>
          </div>
        )}
      </EditorialSheetBody>
    </EditorialSheetContent>
  );
}

// ── Sheet variant: day list (all bookings for a clicked day) ───────

function DayListSheet({
  dateStr,
  bookings,
  tz,
  onSelectBooking,
}: {
  dateStr: string;
  bookings: BookingRecord[];
  tz: string;
  onSelectBooking: (b: BookingRecord) => void;
}) {
  const { t } = useTranslation(['booking', 'common']);
  return (
    <EditorialSheetContent
      title={formatDateShort(dateStr)}
      subtitle={t('dayList.subtitle', { count: bookings.length })}
    >
      <EditorialSheetBody>
        <ul className="divide-y divide-border/60 border-y border-border/60">
          {bookings.map((b) => {
            const time = fmtTime(b.startTime, tz);
            const endTime = fmtTime(b.endTime, tz);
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
                          title={t('createdVia.aiBot')}
                        />
                      )}
                      <p
                        className="font-display text-[18px] font-light leading-tight text-foreground"
                        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
                      >
                        {b.serviceName}
                      </p>
                      <StaffInitialChip staffName={b.staffMemberName} staffId={b.staffMemberId} />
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
                            STATUS_DOT_CLASSES[displayStatus(b)],
                          )}
                        />
                        {t(STATUS_LABEL_KEYS[displayStatus(b)])}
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
  tz,
  onCreated,
}: {
  prefillDate?: string;
  tz: string;
  onCreated: () => void;
}) {
  const { t } = useTranslation(['booking', 'common']);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: salon } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
  });
  const salonServices = salon?.services?.filter((s) => s.isActive) ?? [];

  const [serviceName, setServiceName] = useState('');
  const [selectedDate, setSelectedDate] = useState(prefillDate ?? '');
  const [selectedTime, setSelectedTime] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [customerName, setCustomerName] = useState('');
  const [notes, setNotes] = useState('');
  const [staffMemberId, setStaffMemberId] = useState<string>('');

  // Active staff for the dropdown. Hidden entirely when the salon has no staff.
  const { data: staffData } = useQuery({
    queryKey: ['staff', 'active'],
    queryFn: () => staffApi.list(true),
  });
  const activeStaff: StaffMemberRow[] = staffData?.staff ?? [];
  // When a service is typed, filter to staff assigned to a matching service.
  // Name-match is case-insensitive; if no staff match, show all active staff
  // (the owner may be booking a service that's not yet in any roster).
  const qualifiedStaff = useMemo(() => {
    const normalized = serviceName.trim().toLowerCase();
    if (!normalized) return activeStaff;
    const matching = activeStaff.filter((s) =>
      s.serviceAssignments.some((a) => a.salonService.name.toLowerCase() === normalized),
    );
    return matching.length > 0 ? matching : activeStaff;
  }, [activeStaff, serviceName]);

  // Calendar state
  const [[calYear, calMonth], setCalCursor] = useState(() =>
    prefillDate
      ? ([parseInt(prefillDate.slice(0, 4), 10), parseInt(prefillDate.slice(5, 7), 10)] as [
          number,
          number,
        ])
      : currentMonth(tz),
  );
  const calGrid = useMemo(() => buildMonthGrid(calYear, calMonth), [calYear, calMonth]);
  const today = todayStr(tz);
  const timeSlots = useMemo(() => generateTimeSlots(), []);

  const createMutation = useMutation({
    mutationFn: () =>
      bookingApi.createBooking({
        serviceName,
        startTime: toUTCISO(selectedDate, selectedTime, tz),
        durationMinutes,
        ...(customerName.trim() && { customerName: customerName.trim() }),
        ...(notes.trim() && { notes: notes.trim() }),
        ...(staffMemberId && { staffMemberId }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      toast({ message: t('newBooking.toast.created') });
      onCreated();
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : t('newBooking.toast.createError');
      toast({ message: msg });
    },
  });

  const canSubmit = serviceName.trim() !== '' && selectedDate !== '' && selectedTime !== '';

  return (
    <EditorialSheetContent title={t('newBooking.title')} subtitle={t('newBooking.subtitle')}>
      <EditorialSheetBody>
        <div className="space-y-4 sm:space-y-6 md:space-y-8">
          <EditorialField label={t('newBooking.fields.service')}>
            {salonServices.length > 0 ? (
              <EditorialSelect
                value={serviceName}
                onChange={(val) => {
                  setServiceName(val);
                  const svc = salonServices.find((s) => s.name === val);
                  if (svc) setDurationMinutes(svc.durationMinutes);
                }}
                options={salonServices.map((s) => ({
                  value: s.name,
                  label: s.name,
                  sublabel: `$${s.price} · ${t('detail.minutes', { count: s.durationMinutes })}`,
                }))}
                placeholder={t('newBooking.fields.servicePlaceholder')}
              />
            ) : (
              <EditorialInput
                placeholder={t('newBooking.fields.serviceInputPlaceholder')}
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
              />
            )}
          </EditorialField>

          {/* Date — inline calendar */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                {selectedDate ? t('newBooking.dateLabel') : t('newBooking.pickDate')}
              </p>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCalCursor(([y, m]) => addMonthsUtil(y, m, -1))}
                  className="p-1 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
                <span className="min-w-[120px] text-center text-[11px] tabular-nums text-muted-foreground">
                  {formatMonth(calYear, calMonth)}
                </span>
                <button
                  type="button"
                  onClick={() => setCalCursor(([y, m]) => addMonthsUtil(y, m, 1))}
                  className="p-1 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-7 text-center text-[10px] uppercase tracking-wider text-muted-foreground/50">
              {WEEKDAY_LABELS_US.map((d) => (
                <span key={d} className="py-1">
                  {d}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {calGrid.days.map((dayStr) => {
                const inMonth = monthOf(dayStr) === calGrid.month;
                const past = isPastUtil(dayStr, tz);
                const isSelected = dayStr === selectedDate;
                const isToday = dayStr === today;
                return (
                  <button
                    key={dayStr}
                    type="button"
                    disabled={past || !inMonth}
                    onClick={() => setSelectedDate(dayStr)}
                    className={cn(
                      'py-2 text-[12px] tabular-nums transition-colors',
                      !inMonth && 'invisible',
                      past && 'text-muted-foreground/20 cursor-not-allowed',
                      !past && !isSelected && 'text-muted-foreground hover:text-foreground',
                      isSelected && 'bg-accent/10 text-accent font-medium',
                      isToday && !isSelected && 'text-accent',
                    )}
                  >
                    {parseInt(dayStr.slice(8), 10)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Time — slot grid */}
          {selectedDate && (
            <div className="space-y-3">
              <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                {selectedTime ? t('newBooking.timeLabel') : t('newBooking.pickTime')}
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

          <EditorialField label={t('newBooking.fields.duration')}>
            <EditorialInput
              type="number"
              min={5}
              max={480}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
            />
          </EditorialField>

          <EditorialField label={t('newBooking.fields.customerName')} optional>
            <EditorialInput
              placeholder={t('newBooking.fields.customerNamePlaceholder')}
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </EditorialField>

          {activeStaff.length > 0 && (
            <EditorialField label={t('newBooking.fields.staff')} optional>
              <EditorialSelect
                value={staffMemberId}
                onChange={setStaffMemberId}
                placeholder={t('unassigned')}
                options={[
                  { value: '', label: t('unassigned') },
                  ...qualifiedStaff.map((s) => ({
                    value: s.id,
                    label: s.name,
                    sublabel: s.role ?? undefined,
                  })),
                ]}
              />
            </EditorialField>
          )}

          <EditorialField label={t('newBooking.fields.notes')} optional>
            <EditorialTextarea
              placeholder={t('newBooking.fields.notesPlaceholder')}
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </EditorialField>
        </div>
      </EditorialSheetBody>

      <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-border bg-background/95 px-4 py-3 backdrop-blur-sm lg:static lg:mt-2 lg:border-t-0 lg:bg-transparent lg:px-5 lg:py-4 lg:backdrop-blur-none sm:px-8 md:px-12">
        <EditorialSubmitButton
          type="button"
          onClick={() => createMutation.mutate()}
          loading={createMutation.isPending}
          loadingText={t('newBooking.creating')}
          disabled={!canSubmit}
          className="w-full lg:w-auto lg:ml-auto lg:block"
        >
          {canSubmit
            ? t('newBooking.submitWithDate', {
                date: formatDateShort(selectedDate),
                time: timeSlots.find((s) => s.value === selectedTime)?.label,
              })
            : t('newBooking.submit')}
        </EditorialSubmitButton>
      </div>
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

// ── History list (paginated + filterable) ────────────────────────

type DatePreset = '7d' | '30d' | '90d' | 'all';

const STATUS_FILTER_VALUES: BookingStatus[] = ['CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];

const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  '7d': '7d',
  '30d': '30d',
  '90d': '90d',
  all: 'All',
};

/** Convert a date preset to ISO from/to strings relative to the salon tz.
 *  Ranges are symmetric: "7d" means 7 days in the past AND 7 days ahead,
 *  so both recent history and upcoming bookings are visible. */
function datePresetToRange(preset: DatePreset, tz: string): { from?: string; to?: string } {
  if (preset === 'all') return {};
  const now = DateTime.now().setZone(tz);
  const daysMap: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 };
  const days = daysMap[preset];
  return {
    from: now.minus({ days }).toISO()!,
    to: now.plus({ days }).toISO()!,
  };
}

const PAGE_SIZE = 20;

function HistoryList({
  tz,
  onSelectBooking,
}: {
  tz: string;
  onSelectBooking: (b: BookingRecord) => void;
}) {
  const { t } = useTranslation(['booking', 'common']);
  const [searchParams, setSearchParams] = useSearchParams();

  // Active staff for the filter dropdown
  const { data: staffData } = useQuery({
    queryKey: ['staff', 'active'],
    queryFn: () => staffApi.list(true),
  });
  const activeStaff: StaffMemberRow[] = staffData?.staff ?? [];

  // Read filters from URL search params
  const statusFilter = useMemo<BookingStatus[]>(() => {
    const raw = searchParams.get('status');
    return raw ? (raw.split(',') as BookingStatus[]) : [];
  }, [searchParams]);

  const searchRaw = searchParams.get('q') ?? '';
  const [searchInput, setSearchInput] = useState(searchRaw);
  const deferredSearch = useDeferredValue(searchInput);

  const dateRange = (searchParams.get('range') as DatePreset) || 'all';
  const sort = (searchParams.get('sort') as 'asc' | 'desc') || 'desc';
  // Sandbox bookings always included — no toggle needed
  const providerFilter = searchParams.get('provider') ?? '';
  const staffFilter = searchParams.get('staff') ?? '';

  // Sync deferred search back to URL (ref avoids re-render loop)
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  const setSearchParamsRef = useRef(setSearchParams);
  setSearchParamsRef.current = setSearchParams;

  useEffect(() => {
    const current = searchParamsRef.current.get('q') ?? '';
    if (deferredSearch !== current) {
      const next = new URLSearchParams(searchParamsRef.current);
      if (deferredSearch) {
        next.set('q', deferredSearch);
      } else {
        next.delete('q');
      }
      setSearchParamsRef.current(next, { replace: true });
    }
  }, [deferredSearch]);

  // Helper to update a single URL param
  const setParam = useCallback(
    (key: string, value: string | null) => {
      const next = new URLSearchParams(searchParams);
      if (value === null || value === '') {
        next.delete(key);
      } else {
        next.set(key, value);
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Accumulate pages
  const [allBookings, setAllBookings] = useState<BookingRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Build query params (not including cursor — first page)
  const dateRangeValues = useMemo(() => datePresetToRange(dateRange, tz), [dateRange, tz]);

  const queryParams = useMemo(
    () => ({
      status: statusFilter.length > 0 ? statusFilter : undefined,
      search: deferredSearch || undefined,
      provider: providerFilter || undefined,
      from: dateRangeValues.from,
      to: dateRangeValues.to,
      sort,
      limit: PAGE_SIZE,
      sandbox: true,
      staffMemberId: staffFilter || undefined,
    }),
    [statusFilter, deferredSearch, providerFilter, dateRangeValues, sort, staffFilter],
  );

  // First page query — TanStack Query manages loading/error/cache.
  // On success we sync into local state for cursor-based accumulation.
  const { isLoading, isError } = useQuery({
    queryKey: ['booking-history', queryParams],
    queryFn: async () => {
      const result = await bookingApi.getHistory(queryParams);
      // Reset accumulated state for a fresh filter set
      setAllBookings(result.bookings);
      setTotal(result.total);
      setNextCursor(result.nextCursor);
      return result;
    },
  });

  // Load more handler
  const handleLoadMore = useCallback(async () => {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const result = await bookingApi.getHistory({ ...queryParams, cursor: nextCursor });
      setAllBookings((prev) => [...prev, ...result.bookings]);
      setNextCursor(result.nextCursor);
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextCursor, isLoadingMore, queryParams]);

  // Status filter toggle
  const toggleStatus = useCallback(
    (status: BookingStatus) => {
      const current = statusFilter;
      const next = current.includes(status)
        ? current.filter((s) => s !== status)
        : [...current, status];
      setParam('status', next.length > 0 ? next.join(',') : null);
    },
    [statusFilter, setParam],
  );

  // CSV export
  const [isExporting, setIsExporting] = useState(false);
  const handleExport = useCallback(async () => {
    setIsExporting(true);
    try {
      await bookingApi.exportHistory({
        status: statusFilter.length > 0 ? statusFilter : undefined,
        search: deferredSearch || undefined,
        provider: providerFilter || undefined,
        from: dateRangeValues.from,
        to: dateRangeValues.to,
        sort,
        sandbox: true,
        staffMemberId: staffFilter || undefined,
      });
    } finally {
      setIsExporting(false);
    }
  }, [statusFilter, deferredSearch, providerFilter, dateRangeValues, sort, staffFilter]);

  // Split sandbox bookings for separate section display
  const { prodBookings, sandboxBookings } = useMemo(() => {
    return { prodBookings: allBookings, sandboxBookings: [] as BookingRecord[] };
  }, [allBookings]);

  const remaining = total - allBookings.length;

  // Results count label
  const countLabel = deferredSearch
    ? t('history.resultsFor', { count: total, query: deferredSearch })
    : t('history.bookingCount', { count: total });

  return (
    <div className="space-y-3 sm:space-y-6">
      {/* Search bar */}
      <div className="group flex items-center gap-2.5 border-b border-border transition-colors focus-within:border-accent">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        <input
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder={t('history.searchPlaceholder')}
          className="w-full border-0 bg-transparent py-3 text-[14px] text-foreground outline-none placeholder:text-muted-foreground/40"
        />
      </div>

      {/* Filter bar */}
      <div className="space-y-1.5 sm:space-y-2">
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => setParam('status', null)}
            className={cn(
              'shrink-0 px-2 sm:px-3 py-1.5 text-[10px] sm:text-[11px] uppercase tracking-[0.22em] transition-colors',
              statusFilter.length === 0
                ? 'text-accent'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t('history.filters.all')}
          </button>
          {STATUS_FILTER_VALUES.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => toggleStatus(value)}
              className={cn(
                'shrink-0 px-2 sm:px-3 py-1.5 text-[10px] sm:text-[11px] uppercase tracking-[0.22em] transition-colors',
                statusFilter.includes(value)
                  ? 'text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(STATUS_LABEL_KEYS[value])}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 overflow-x-auto">
          {(Object.keys(DATE_PRESET_LABELS) as DatePreset[]).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setParam('range', preset === 'all' ? null : preset)}
              className={cn(
                'shrink-0 px-2 sm:px-3 py-1.5 text-[10px] sm:text-[11px] uppercase tracking-[0.22em] transition-colors',
                dateRange === preset
                  ? 'text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {preset === 'all' ? t('history.filters.dateAll') : DATE_PRESET_LABELS[preset]}
            </button>
          ))}

          <button
            type="button"
            onClick={() => setParam('sort', sort === 'desc' ? 'asc' : null)}
            className="flex shrink-0 items-center gap-1 px-2 py-1.5 text-[10px] sm:text-[11px] uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowUpDown className="h-3 w-3" strokeWidth={1.5} />
            {sort === 'desc' ? t('history.sort.newest') : t('history.sort.oldest')}
          </button>
        </div>

        <div className="flex items-center gap-3 ml-auto flex-wrap">
          {activeStaff.length > 0 && (
            <EditorialSelect
              value={staffFilter}
              onChange={(v) => setParam('staff', v || null)}
              aria-label={t('history.filterByStaff')}
              placeholder={t('history.allStaff')}
              options={[
                { value: '', label: t('history.allStaff') },
                ...activeStaff.map((s) => ({
                  value: s.id,
                  label: s.name,
                  sublabel: s.role ?? undefined,
                })),
              ]}
              className="min-w-[130px] max-w-[180px] text-[12px]"
            />
          )}
          <button
            type="button"
            onClick={handleExport}
            disabled={isExporting || total === 0}
            className="flex shrink-0 items-center gap-1 px-2 py-1 text-[10px] sm:text-[11px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            <Download className="h-3 w-3" strokeWidth={1.5} />
            {isExporting ? t('history.exporting') : t('history.export')}
          </button>
        </div>
      </div>

      {/* Provider filter pills — only show if bookings from multiple providers */}
      {providerFilter && (
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => setParam('provider', null)}
            className="shrink-0 px-3 py-1.5 text-[10px] uppercase tracking-[0.18em] text-accent"
          >
            {formatProvider(providerFilter, t('providers.builtIn'))} &times;
          </button>
        </div>
      )}

      {/* Results count */}
      {!isLoading && (
        <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          {countLabel}
        </p>
      )}

      {/* Loading state */}
      {isLoading && allBookings.length === 0 && (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
        </div>
      )}

      {/* Error state */}
      {isError && (
        <div className="flex items-center justify-center py-16 text-sm text-destructive">
          {t('history.loadError')}
        </div>
      )}

      {/* Empty state */}
      {!isLoading && !isError && total === 0 && (
        <div className="border border-dashed border-border/60 p-4 sm:p-6 md:p-10 text-center">
          <p
            className="font-display text-[18px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {deferredSearch ? t('history.emptySearch') : t('history.empty')}
          </p>
        </div>
      )}

      {/* Booking list */}
      {prodBookings.length > 0 && (
        <HistoryRows bookings={prodBookings} tz={tz} onSelect={onSelectBooking} />
      )}

      {/* Sandbox section */}
      {sandboxBookings.length > 0 && (
        <div>
          <p className="pb-3 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground/50">
            {t('history.playground', { count: sandboxBookings.length })}
          </p>
          <HistoryRows bookings={sandboxBookings} tz={tz} onSelect={onSelectBooking} sandbox />
        </div>
      )}

      {/* Load more */}
      {nextCursor && remaining > 0 && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={isLoadingMore}
            className="flex items-center gap-2 px-6 py-3 text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            {isLoadingMore ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
            ) : null}
            {t('history.loadMore', { count: remaining })}
          </button>
        </div>
      )}
    </div>
  );
}

// ── History rows ──────────────────────────────────────────────────

function HistoryRows({
  bookings,
  tz,
  onSelect,
  sandbox,
}: {
  bookings: BookingRecord[];
  tz: string;
  onSelect: (b: BookingRecord) => void;
  sandbox?: boolean;
}) {
  const { t } = useTranslation(['booking', 'common']);
  return (
    <ul className={cn('divide-y', sandbox ? 'divide-border/20' : 'divide-border/40')}>
      {bookings.map((b) => {
        const meta = [
          b.provider ? formatProvider(b.provider, t('providers.builtIn')) : null,
          b.customerName,
          b.notes,
        ]
          .filter(Boolean)
          .join(' · ');

        return (
          <li key={b.id}>
            <button
              type="button"
              onClick={() => onSelect(b)}
              className={cn(
                'flex w-full items-center gap-3 sm:gap-6 px-3 sm:px-4 py-3 sm:py-5 text-left transition-colors hover:bg-accent/[0.04] rounded-sm',
                sandbox && 'opacity-60',
              )}
            >
              {/* Content */}
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-[13px] sm:text-[14px] text-foreground">{b.serviceName}</p>
                <p className="text-[11px] sm:text-[12px] tabular-nums text-muted-foreground">
                  {formatDateShort(dateOfBooking(b.startTime, tz))} · {fmtTime(b.startTime, tz)}–
                  {fmtTime(b.endTime, tz)}
                </p>
                {meta && (
                  <p className="truncate text-[10px] sm:text-[11px] text-muted-foreground/40">
                    {meta}
                  </p>
                )}
              </div>

              {/* Status — right side */}
              <span className="hidden sm:flex shrink-0 items-center gap-2 text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                <span
                  className={cn(
                    'h-[6px] w-[6px] rounded-full',
                    STATUS_DOT_CLASSES[displayStatus(b)],
                  )}
                />
                {t(STATUS_LABEL_KEYS[displayStatus(b)])}
              </span>
              <ChevronRight
                className="h-4 w-4 shrink-0 text-muted-foreground/30"
                strokeWidth={1.5}
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ── Reschedule form (inline calendar + time grid) ─────────────────

function RescheduleForm({
  onConfirm,
  onCancel,
  isPending,
  tz,
  serviceName,
  currentStaffMemberId,
  activeStaff,
}: {
  onConfirm: (iso: string, staffMemberId: string | null) => void;
  onCancel: () => void;
  isPending: boolean;
  tz: string;
  serviceName: string;
  currentStaffMemberId: string;
  activeStaff: StaffMemberRow[];
}) {
  const { t } = useTranslation(['booking', 'common']);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');
  const [[calYear, calMonth], setCalCursor] = useState(() => currentMonth(tz));
  const [staffMemberId, setStaffMemberId] = useState<string>(currentStaffMemberId);

  const calGrid = useMemo(() => buildMonthGrid(calYear, calMonth), [calYear, calMonth]);

  const timeSlots = useMemo(() => generateTimeSlots(), []);

  const calMonthLabel = formatMonth(calYear, calMonth);

  // Qualified staff for this service — same logic as NewBookingSheet.
  // Name-match is case-insensitive; if no staff match, show all active
  // staff. The currently assigned staff member is always included so the
  // dropdown can always reflect the booking's existing state.
  const qualifiedStaff = useMemo(() => {
    const normalized = serviceName.trim().toLowerCase();
    if (!normalized) return activeStaff;
    const matching = activeStaff.filter((s) =>
      s.serviceAssignments.some((a) => a.salonService.name.toLowerCase() === normalized),
    );
    const base = matching.length > 0 ? matching : activeStaff;
    if (currentStaffMemberId && !base.some((s) => s.id === currentStaffMemberId)) {
      const current = activeStaff.find((s) => s.id === currentStaffMemberId);
      return current ? [...base, current] : base;
    }
    return base;
  }, [activeStaff, serviceName, currentStaffMemberId]);

  return (
    <div className="space-y-6 border border-border p-6">
      <div className="flex items-center justify-between">
        <p
          className="font-display text-[18px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          {t('detail.reschedule')}
        </p>
        <EditorialCancelButton type="button" onClick={onCancel} disabled={isPending}>
          {t('common:actions.back')}
        </EditorialCancelButton>
      </div>

      {/* Phase 1: Date — mini calendar */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            {selectedDate ? t('newBooking.dateLabel') : t('newBooking.pickDate')}
          </p>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCalCursor(([y, m]) => addMonthsUtil(y, m, -1))}
              className="p-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
            <span className="min-w-[120px] text-center text-[11px] tabular-nums text-muted-foreground">
              {calMonthLabel}
            </span>
            <button
              type="button"
              onClick={() => setCalCursor(([y, m]) => addMonthsUtil(y, m, 1))}
              className="p-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-7 text-center text-[10px] uppercase tracking-wider text-muted-foreground/50">
          {WEEKDAY_LABELS_US.map((d) => (
            <span key={d} className="py-1">
              {d}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {calGrid.days.map((dayStr) => {
            const inMonth = monthOf(dayStr) === calGrid.month;
            const past = isPastUtil(dayStr, tz);
            const isSelected = dayStr === selectedDate;
            const today = isTodayUtil(dayStr, tz);
            return (
              <button
                key={dayStr}
                type="button"
                disabled={past || !inMonth}
                onClick={() => setSelectedDate(dayStr)}
                className={cn(
                  'py-2 text-[12px] tabular-nums transition-colors',
                  !inMonth && 'invisible',
                  past && 'text-muted-foreground/20 cursor-not-allowed',
                  !past && !isSelected && 'text-muted-foreground hover:text-foreground',
                  isSelected && 'bg-accent/10 text-accent font-medium',
                  today && !isSelected && 'text-accent',
                )}
              >
                {parseInt(dayStr.slice(8), 10)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Phase 2: Time — slot grid (only after date is picked) */}
      {selectedDate && (
        <div className="space-y-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            {selectedTime ? t('newBooking.timeLabel') : t('newBooking.pickTime')}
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

      {/* Staff — only shown when the salon has at least one active staff member */}
      {activeStaff.length > 0 && (
        <EditorialField label={t('newBooking.fields.staff')} optional>
          <EditorialSelect
            value={staffMemberId}
            onChange={setStaffMemberId}
            placeholder={t('unassigned')}
            options={[
              { value: '', label: t('unassigned') },
              ...qualifiedStaff.map((s) => ({
                value: s.id,
                label: s.name,
                sublabel: s.role ?? undefined,
              })),
            ]}
          />
        </EditorialField>
      )}

      {/* Confirm */}
      {selectedDate && selectedTime && (
        <EditorialSubmitButton
          type="button"
          onClick={() => onConfirm(toUTCISO(selectedDate, selectedTime, tz), staffMemberId || null)}
          loading={isPending}
          loadingText={t('reschedule.saving')}
        >
          {t('reschedule.moveTo', {
            date: formatDateShort(selectedDate),
            time: timeSlots.find((s) => s.value === selectedTime)?.label,
          })}
        </EditorialSubmitButton>
      )}
    </div>
  );
}

// ── Staff week view ───────────────────────────────────────────────
//
// One column per active staff + an "Unassigned" column at the end.
// Each column lists the staff member's bookings chronologically for
// the next 7 days. Clicking a booking opens the existing detail sheet.

function StaffWeekView({
  staff,
  bookings,
  weekDays,
  tz,
  onSelectBooking,
}: {
  staff: StaffMemberRow[];
  bookings: BookingRecord[];
  weekDays: string[];
  tz: string;
  onSelectBooking: (b: BookingRecord) => void;
}) {
  const { t } = useTranslation(['booking', 'common']);
  // Bucket bookings by staff id (null bucket for unassigned), keeping
  // each list sorted chronologically. Bookings outside the week window
  // were already filtered upstream via the query range.
  const byStaff = useMemo(() => {
    const map = new Map<string, BookingRecord[]>();
    const push = (key: string, b: BookingRecord) => {
      const list = map.get(key) ?? [];
      list.push(b);
      map.set(key, list);
    };
    for (const b of bookings) {
      push(b.staffMemberId ?? '__unassigned__', b);
    }
    for (const list of map.values()) {
      list.sort((a, z) => a.startTime.localeCompare(z.startTime));
    }
    return map;
  }, [bookings]);

  const columns: Array<{ key: string; name: string; role?: string | null }> = [
    ...staff.map((s) => ({ key: s.id, name: s.name, role: s.role })),
    { key: '__unassigned__', name: t('unassigned'), role: null },
  ];

  const weekRangeLabel = `${formatDateShort(weekDays[0])} – ${formatDateShort(weekDays[weekDays.length - 1])}`;

  return (
    <div className="space-y-4">
      <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
        {weekRangeLabel}
      </p>
      <div className="overflow-x-auto">
        <div
          className="grid min-w-full border-t border-border"
          style={{
            gridTemplateColumns: `repeat(${columns.length}, minmax(140px, 1fr))`,
          }}
        >
          {/* Column headers */}
          {columns.map((col) => (
            <div
              key={`h-${col.key}`}
              className="border-b border-r border-border px-4 py-4 last:border-r-0"
            >
              <p
                className="font-display text-[18px] font-light leading-tight text-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
              >
                {col.name}
              </p>
              {col.role && (
                <p className="mt-1 text-[10px] uppercase tracking-[0.22em] text-muted-foreground/70">
                  {col.role}
                </p>
              )}
            </div>
          ))}

          {/* Column bodies */}
          {columns.map((col) => {
            const list = byStaff.get(col.key) ?? [];
            return (
              <div
                key={`b-${col.key}`}
                className="min-h-[220px] border-b border-r border-border p-2 last:border-r-0"
              >
                {list.length === 0 ? (
                  <p className="py-6 text-center text-[10px] uppercase tracking-[0.22em] text-muted-foreground/40">
                    —
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {list.map((b) => (
                      <li key={b.id}>
                        <StaffWeekCell booking={b} tz={tz} onClick={() => onSelectBooking(b)} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function StaffWeekCell({
  booking,
  tz,
  onClick,
}: {
  booking: BookingRecord;
  tz: string;
  onClick: () => void;
}) {
  const dateLabel = formatDateShort(dateOfBooking(booking.startTime, tz));
  const time = fmtTime(booking.startTime, tz);
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full flex-col gap-1 border-l-2 border-transparent px-3 py-2 text-left transition-colors hover:border-accent/60 hover:bg-accent/[0.03]"
    >
      <span className="flex items-center gap-2 text-[10px] uppercase tracking-[0.22em] text-muted-foreground/70">
        <span
          className={cn('h-[5px] w-[5px] rounded-full', STATUS_DOT_CLASSES[displayStatus(booking)])}
        />
        <span className="tabular-nums">{dateLabel}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">{time}</span>
      </span>
      <span className="truncate text-[13px] text-foreground transition-colors group-hover:text-accent">
        {booking.serviceName}
      </span>
      {booking.customerName && (
        <span className="truncate text-[11px] text-muted-foreground">{booking.customerName}</span>
      )}
    </button>
  );
}

// ── Helpers ────────────────────────────────────────────────────────

function formatProvider(provider: string, builtInLabel: string): string {
  const map: Record<string, string> = {
    CALENDLY: 'Calendly',
    GOOGLE_CALENDAR: 'Google Calendar',
    SQUARE: 'Square',
    APPLE_CALENDAR: 'Apple Calendar',
    BUILT_IN: builtInLabel,
  };
  return map[provider] ?? provider;
}
