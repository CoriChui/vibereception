import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import { bookingApi, type BookingRecord } from '@/lib/api-client';
import { cn } from '@/lib/utils';

/*
 * Bookings calendar page — basic month view per HANDOFF.md pragmatic
 * shortcut. Drag-to-reschedule and week view are deferred. Clicking a
 * booking slides out a detail panel.
 */

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function BookingsPage() {
  const [cursor, setCursor] = useState(() => startOfMonth(new Date()));
  const [selected, setSelected] = useState<BookingRecord | null>(null);

  const { startOfGrid, endOfGrid, days } = useMemo(() => buildMonthGrid(cursor), [cursor]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['bookings', cursor.toISOString()],
    queryFn: () => bookingApi.listBookings(startOfGrid, endOfGrid),
  });

  const bookings = data?.bookings ?? [];

  // Group bookings by yyyy-mm-dd for fast cell lookup
  const bookingsByDay = useMemo(() => {
    const map = new Map<string, BookingRecord[]>();
    for (const b of bookings) {
      const key = ymd(new Date(b.startTime));
      const list = map.get(key) ?? [];
      list.push(b);
      map.set(key, list);
    }
    return map;
  }, [bookings]);

  const monthLabel = cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const description = `${bookings.length.toLocaleString()} booking${bookings.length !== 1 ? 's' : ''} in ${monthLabel}.`;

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
        <button
          type="button"
          onClick={() => setCursor(startOfMonth(new Date()))}
          className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
        >
          Today
        </button>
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

      {!isLoading && !isError && (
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
              const inMonth = day.getMonth() === cursor.getMonth();
              const isToday = ymd(day) === ymd(new Date());
              const list = bookingsByDay.get(ymd(day)) ?? [];
              return (
                <div
                  key={day.toISOString()}
                  className={cn(
                    'min-h-[120px] border-b border-r border-border p-2 transition-colors',
                    inMonth ? 'bg-transparent' : 'bg-muted/[0.03]',
                  )}
                >
                  <div className="flex items-center justify-between mb-1">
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
                    {list.slice(0, 3).map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setSelected(b)}
                        className="w-full truncate text-left text-[10px] text-foreground transition-colors hover:text-accent"
                        title={b.serviceName}
                      >
                        <span className="text-muted-foreground">
                          {formatTimeShort(new Date(b.startTime))}
                        </span>{' '}
                        {b.serviceName}
                      </button>
                    ))}
                    {list.length > 3 && (
                      <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                        +{list.length - 3} more
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Detail slide-out */}
      {selected && (
        <div
          className="fixed inset-0 z-40 bg-background/60 backdrop-blur-sm"
          onClick={() => setSelected(null)}
        >
          <div
            className="fixed right-0 top-0 h-full w-full max-w-md overflow-y-auto border-l border-border bg-background p-10 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <p
                  className="font-display text-[28px] font-light italic leading-tight text-foreground"
                  style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
                >
                  {selected.serviceName}
                </p>
                <div className="mt-2 h-px w-12 bg-accent" />
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="text-muted-foreground transition-colors hover:text-foreground"
                aria-label="Close"
              >
                <X className="h-5 w-5" strokeWidth={1.5} />
              </button>
            </div>

            <div className="mt-10 space-y-6">
              <DetailRow
                label="When"
                value={`${formatDateLong(new Date(selected.startTime))} · ${formatTimeShort(new Date(selected.startTime))}–${formatTimeShort(new Date(selected.endTime))}`}
              />
              <DetailRow label="Duration" value={`${selected.durationMinutes} min`} />
              <DetailRow label="Status" value={selected.status} />
              {selected.customerName && (
                <DetailRow label="Customer" value={selected.customerName} />
              )}
              {selected.customerPhone && (
                <DetailRow label="Phone" value={selected.customerPhone} />
              )}
              {selected.customerEmail && (
                <DetailRow label="Email" value={selected.customerEmail} />
              )}
              {selected.notes && <DetailRow label="Notes" value={selected.notes} multiline />}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function DetailRow({
  label,
  value,
  multiline,
}: {
  label: string;
  value: string;
  multiline?: boolean;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
        {label}
      </p>
      <p
        className={cn(
          'text-[14px] text-foreground',
          multiline ? 'whitespace-pre-wrap' : 'truncate',
        )}
      >
        {value}
      </p>
    </div>
  );
}

// ── Date helpers ────────────────────────────────────────────────────

function startOfMonth(d: Date): Date {
  const out = new Date(d);
  out.setDate(1);
  out.setHours(0, 0, 0, 0);
  return out;
}

function addMonths(d: Date, n: number): Date {
  const out = new Date(d);
  out.setMonth(out.getMonth() + n);
  return out;
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildMonthGrid(cursor: Date) {
  const first = startOfMonth(cursor);
  const startOfGrid = new Date(first);
  startOfGrid.setDate(first.getDate() - first.getDay()); // back to Sunday
  const days: Date[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(startOfGrid);
    d.setDate(startOfGrid.getDate() + i);
    days.push(d);
  }
  const endOfGrid = new Date(days[days.length - 1]);
  endOfGrid.setHours(23, 59, 59, 999);
  return { startOfGrid, endOfGrid, days };
}

function formatTimeShort(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function formatDateLong(d: Date): string {
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}
