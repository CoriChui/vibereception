# Date/Timezone Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate all timezone bugs by creating a centralized date utility module using Luxon, then migrating all date operations in the frontend and backend to use it.

**Architecture:** Install Luxon in both `apps/web` and `services/api`. Create a shared `date-utils` module in each package that wraps all timezone-sensitive operations. Every component that touches dates imports from `date-utils` instead of using native `Date` directly. The key insight: all salon dates are "wall-clock time in a named timezone" — Luxon's `DateTime.fromISO(str, { zone })` handles this natively without any manual offset math.

**Tech Stack:** Luxon 3, TypeScript strict, Vitest (frontend), Jest (backend)

---

### Task 1: Install Luxon and create frontend date-utils module

**Files:**
- Create: `apps/web/src/lib/date-utils.ts`
- Test: `apps/web/src/lib/__tests__/date-utils.test.ts`

This is the foundation. Every date operation in the frontend will go through this module.

- [ ] **Step 1: Install Luxon**

```bash
pnpm --filter @receptionist/web add luxon
pnpm --filter @receptionist/web add -D @types/luxon
```

- [ ] **Step 2: Create the date-utils module**

Create `apps/web/src/lib/date-utils.ts`:

```ts
import { DateTime, Info } from 'luxon';

/**
 * Central date utility for the booking frontend.
 *
 * ALL timezone-sensitive operations go through this module.
 * Never use `new Date(string)` for booking times — use these functions.
 *
 * Key concept: salon dates are wall-clock times in a named timezone.
 * "2pm on April 13 in America/New_York" is the source of truth, not a UTC instant.
 */

// ── Parsing ────────────────────────────────────────────────────────

/** Parse a YYYY-MM-DD string into a DateTime at midnight in the given timezone. */
export function parseDate(dateStr: string, tz: string): DateTime {
  return DateTime.fromISO(dateStr, { zone: tz }).startOf('day');
}

/** Parse a YYYY-MM-DD + HH:mm into a DateTime in the given timezone. */
export function parseDateTime(dateStr: string, timeStr: string, tz: string): DateTime {
  return DateTime.fromISO(`${dateStr}T${timeStr}`, { zone: tz });
}

/** Parse an ISO string (with or without offset) into a DateTime in the given timezone. */
export function parseISO(isoStr: string, tz: string): DateTime {
  return DateTime.fromISO(isoStr, { zone: 'utc' }).setZone(tz);
}

// ── Conversion ─────────────────────────────────────────────────────

/** Convert a date+time in the salon's timezone to a UTC ISO string for the API. */
export function toUTCISO(dateStr: string, timeStr: string, tz: string): string {
  const dt = DateTime.fromISO(`${dateStr}T${timeStr}`, { zone: tz });
  return dt.toUTC().toISO()!;
}

// ── Formatting ─────────────────────────────────────────────────────

/** Format a UTC ISO string as a short time in the salon's timezone. e.g. "2:00 PM" */
export function formatTime(isoStr: string, tz: string): string {
  return DateTime.fromISO(isoStr, { zone: 'utc' }).setZone(tz).toFormat('h:mm a');
}

/** Format a UTC ISO string as a long date in the salon's timezone. e.g. "Monday, April 13, 2026" */
export function formatDateLong(isoStr: string, tz: string): string {
  return DateTime.fromISO(isoStr, { zone: 'utc' }).setZone(tz).toFormat('EEEE, MMMM d, yyyy');
}

/** Format a YYYY-MM-DD string as "Mon, Apr 13" (no timezone conversion needed). */
export function formatDateShort(dateStr: string): string {
  return DateTime.fromISO(dateStr).toFormat('EEE, MMM d');
}

/** Format a time string like "14:00" as "2:00 PM" (pure string formatting, no timezone). */
export function formatTimeLabel(timeStr: string): string {
  return DateTime.fromISO(`2000-01-01T${timeStr}`).toFormat('h:mm a');
}

// ── Calendar grid ──────────────────────────────────────────────────

export interface MonthGrid {
  /** The first of the month (YYYY-MM-DD) */
  month: string;
  /** All 42 days in the grid (6 weeks), as YYYY-MM-DD strings */
  days: string[];
  /** Start of grid as UTC ISO for API queries */
  gridStart: string;
  /** End of grid as UTC ISO for API queries */
  gridEnd: string;
}

/** Build a 6-week month grid. All dates are YYYY-MM-DD strings — no Date objects. */
export function buildMonthGrid(year: number, month: number): MonthGrid {
  const first = DateTime.utc(year, month, 1);
  const dow = first.weekday % 7; // Luxon: 1=Mon..7=Sun → 0=Sun..6=Sat
  const gridStart = first.minus({ days: dow });

  const days: string[] = [];
  for (let i = 0; i < 42; i++) {
    days.push(gridStart.plus({ days: i }).toISODate()!);
  }

  const gridEnd = gridStart.plus({ days: 42 });

  return {
    month: first.toISODate()!.slice(0, 7), // "YYYY-MM"
    days,
    gridStart: gridStart.toISO()!,
    gridEnd: gridEnd.toISO()!,
  };
}

/** Get the current month as [year, month] in the given timezone. */
export function currentMonth(tz: string): [number, number] {
  const now = DateTime.now().setZone(tz);
  return [now.year, now.month];
}

/** Add N months to a [year, month] pair. */
export function addMonths(year: number, month: number, n: number): [number, number] {
  const dt = DateTime.utc(year, month, 1).plus({ months: n });
  return [dt.year, dt.month];
}

/** Format a [year, month] pair as "April 2026". */
export function formatMonth(year: number, month: number): string {
  return DateTime.utc(year, month, 1).toFormat('MMMM yyyy');
}

/** Get today's date as YYYY-MM-DD in the given timezone. */
export function todayStr(tz: string): string {
  return DateTime.now().setZone(tz).toISODate()!;
}

/** Check if a YYYY-MM-DD string is in the past (before today in salon tz). */
export function isPast(dateStr: string, tz: string): boolean {
  return dateStr < todayStr(tz);
}

/** Check if a YYYY-MM-DD string is today in the salon's timezone. */
export function isToday(dateStr: string, tz: string): boolean {
  return dateStr === todayStr(tz);
}

/** Extract the YYYY-MM prefix from a YYYY-MM-DD string. */
export function monthOf(dateStr: string): string {
  return dateStr.slice(0, 7);
}

// ── Time slots ─────────────────────────────────────────────────────

export interface TimeSlot {
  /** "HH:mm" format for value storage */
  value: string;
  /** "h:mm AM" format for display */
  label: string;
}

/** Generate time slots between startHour and endHour at the given interval. */
export function generateTimeSlots(
  startHour = 8,
  endHour = 20,
  intervalMinutes = 30,
): TimeSlot[] {
  const slots: TimeSlot[] = [];
  for (let h = startHour; h <= endHour; h++) {
    for (let m = 0; m < 60; m += intervalMinutes) {
      if (h === endHour && m > 0) break;
      const value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      slots.push({ value, label: formatTimeLabel(value) });
    }
  }
  return slots;
}

// ── Date from UTC ISO for display ──────────────────────────────────

/** Get YYYY-MM-DD from a UTC ISO string, in the salon's timezone. */
export function dateOfBooking(isoStr: string, tz: string): string {
  return DateTime.fromISO(isoStr, { zone: 'utc' }).setZone(tz).toISODate()!;
}

/** Weekday labels for calendar headers. */
export const WEEKDAY_LABELS = Info.weekdays('short', { locale: 'en-US' });
// Luxon gives Mon-Sun; rotate to Sun-Sat for US convention
export const WEEKDAY_LABELS_US = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
```

- [ ] **Step 3: Write tests**

Create `apps/web/src/lib/__tests__/date-utils.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  toUTCISO,
  formatTime,
  formatDateLong,
  formatDateShort,
  formatTimeLabel,
  buildMonthGrid,
  currentMonth,
  addMonths,
  formatMonth,
  todayStr,
  isPast,
  isToday,
  monthOf,
  generateTimeSlots,
  dateOfBooking,
} from '../date-utils';

describe('date-utils', () => {
  const NYC = 'America/New_York';
  const LA = 'America/Los_Angeles';

  describe('toUTCISO', () => {
    it('converts 2pm EDT to 18:00 UTC', () => {
      const result = toUTCISO('2026-04-13', '14:00', NYC);
      expect(result).toBe('2026-04-13T18:00:00.000Z');
    });

    it('converts 9am PDT to 16:00 UTC', () => {
      const result = toUTCISO('2026-04-13', '09:00', LA);
      expect(result).toBe('2026-04-13T16:00:00.000Z');
    });

    it('handles DST transition correctly (spring forward)', () => {
      // March 8, 2026: 2am EST → 3am EDT
      const result = toUTCISO('2026-03-08', '10:00', NYC);
      // 10am EDT = 14:00 UTC
      expect(result).toBe('2026-03-08T14:00:00.000Z');
    });
  });

  describe('formatTime', () => {
    it('formats UTC to salon timezone', () => {
      expect(formatTime('2026-04-13T18:00:00.000Z', NYC)).toBe('2:00 PM');
    });

    it('formats in different timezone', () => {
      expect(formatTime('2026-04-13T18:00:00.000Z', LA)).toBe('11:00 AM');
    });
  });

  describe('formatDateLong', () => {
    it('formats with day of week in salon timezone', () => {
      expect(formatDateLong('2026-04-13T18:00:00.000Z', NYC)).toBe('Monday, April 13, 2026');
    });
  });

  describe('formatDateShort', () => {
    it('formats YYYY-MM-DD as short date', () => {
      expect(formatDateShort('2026-04-13')).toBe('Mon, Apr 13');
    });
  });

  describe('formatTimeLabel', () => {
    it('converts 24h to 12h format', () => {
      expect(formatTimeLabel('14:00')).toBe('2:00 PM');
      expect(formatTimeLabel('08:30')).toBe('8:30 AM');
    });
  });

  describe('buildMonthGrid', () => {
    it('builds 42-day grid for April 2026', () => {
      const grid = buildMonthGrid(2026, 4);
      expect(grid.days).toHaveLength(42);
      expect(grid.month).toBe('2026-04');
      // April 1, 2026 is Wednesday, so grid starts on Sunday March 29
      expect(grid.days[0]).toBe('2026-03-29');
      // The grid includes April 1
      expect(grid.days).toContain('2026-04-01');
      expect(grid.days).toContain('2026-04-30');
    });

    it('builds correct grid regardless of runtime timezone', () => {
      // This test validates that the grid is timezone-agnostic
      const grid = buildMonthGrid(2026, 1);
      expect(grid.days[0]).toBe('2025-12-28'); // Jan 1 2026 is Thursday, grid starts Sunday Dec 28
    });
  });

  describe('addMonths', () => {
    it('advances month', () => {
      expect(addMonths(2026, 4, 1)).toEqual([2026, 5]);
    });
    it('wraps year', () => {
      expect(addMonths(2026, 12, 1)).toEqual([2027, 1]);
    });
    it('goes backward', () => {
      expect(addMonths(2026, 1, -1)).toEqual([2025, 12]);
    });
  });

  describe('formatMonth', () => {
    it('formats year-month', () => {
      expect(formatMonth(2026, 4)).toBe('April 2026');
    });
  });

  describe('dateOfBooking', () => {
    it('gets correct date in salon timezone', () => {
      // 3am UTC on April 14 = 11pm EDT on April 13
      expect(dateOfBooking('2026-04-14T03:00:00.000Z', NYC)).toBe('2026-04-13');
    });
    it('gets correct date in UTC', () => {
      expect(dateOfBooking('2026-04-14T03:00:00.000Z', 'UTC')).toBe('2026-04-14');
    });
  });

  describe('generateTimeSlots', () => {
    it('generates 30-min slots from 8am to 8pm', () => {
      const slots = generateTimeSlots(8, 20, 30);
      expect(slots[0]).toEqual({ value: '08:00', label: '8:00 AM' });
      expect(slots[slots.length - 1]).toEqual({ value: '20:00', label: '8:00 PM' });
      expect(slots).toHaveLength(25); // 12h * 2 + 1
    });
  });

  describe('monthOf', () => {
    it('extracts YYYY-MM', () => {
      expect(monthOf('2026-04-13')).toBe('2026-04');
    });
  });
});
```

- [ ] **Step 4: Run tests**

```bash
pnpm --filter @receptionist/web test -- --run src/lib/__tests__/date-utils.test.ts
```

Expected: All tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/date-utils.ts apps/web/src/lib/__tests__/date-utils.test.ts apps/web/package.json pnpm-lock.yaml
git commit -m "feat(web): add Luxon-based date-utils module

Centralized timezone-safe date operations for the booking frontend.
All calendar grid, formatting, and conversion logic in one module.
Replaces hand-rolled UTC math that broke in non-UTC browsers."
```

---

### Task 2: Migrate bookings calendar page to date-utils

**Files:**
- Modify: `apps/web/src/pages/dashboard/bookings.tsx`

This is the biggest migration — the calendar grid, month navigation, booking display, new booking form, and reschedule form all move to the date-utils module.

- [ ] **Step 1: Replace imports and state**

At the top of `apps/web/src/pages/dashboard/bookings.tsx`, add:

```ts
import {
  buildMonthGrid,
  currentMonth,
  addMonths as addMonthsUtil,
  formatMonth,
  todayStr,
  isToday as isTodayCheck,
  isPast as isPastCheck,
  monthOf,
  formatTime as fmtTime,
  formatDateLong as fmtDateLong,
  formatDateShort,
  formatTimeLabel,
  generateTimeSlots,
  toUTCISO,
  dateOfBooking,
  WEEKDAY_LABELS_US,
  type MonthGrid,
  type TimeSlot,
} from '@/lib/date-utils';
```

- [ ] **Step 2: Migrate BookingsPage state from Date cursor to [year, month]**

Replace:

```ts
const [cursor, setCursor] = useState(() => startOfMonth(new Date()));
```

with:

```ts
const [[curYear, curMonth], setCursor] = useState(() => currentMonth(tz));
```

Replace all cursor navigation:

```ts
// Previous month
onClick={() => setCursor(([y, m]) => addMonthsUtil(y, m, -1))}

// Next month
onClick={() => setCursor(([y, m]) => addMonthsUtil(y, m, 1))}

// Today
onClick={() => setCursor(currentMonth(tz))}
```

Replace the grid computation:

```ts
const grid = useMemo(() => buildMonthGrid(curYear, curMonth), [curYear, curMonth]);
```

Replace the month label:

```ts
const monthLabel = formatMonth(curYear, curMonth);
```

Replace the bookings query to use grid ISO strings:

```ts
const { data, isLoading, isError } = useQuery({
  queryKey: ['bookings', curYear, curMonth],
  queryFn: () => bookingApi.listBookings(grid.gridStart, grid.gridEnd),
});
```

- [ ] **Step 3: Migrate bookingsByDay grouping**

Replace:

```ts
const bookingsByDay = useMemo(() => {
  const map = new Map<string, BookingRecord[]>();
  for (const b of bookings) {
    const key = ymd(new Date(b.startTime), tz);
    ...
  }
  return map;
}, [bookings]);
```

with:

```ts
const bookingsByDay = useMemo(() => {
  const map = new Map<string, BookingRecord[]>();
  for (const b of bookings) {
    const key = dateOfBooking(b.startTime, tz);
    const list = map.get(key) ?? [];
    list.push(b);
    map.set(key, list);
  }
  return map;
}, [bookings, tz]);
```

- [ ] **Step 4: Migrate the calendar grid rendering**

Replace the grid day rendering. The `grid.days` are now `string[]` (YYYY-MM-DD), not `Date[]`:

```ts
{grid.days.map((dayStr) => {
  const curMonthStr = monthOf(dayStr) === grid.month.slice(0, 7);
  // ... use dayStr directly for comparisons, no Date objects
})}
```

For each day cell:
- `inMonth` → `monthOf(dayStr) === grid.month`
- `isToday` → `isTodayCheck(dayStr, tz)`
- `isPast` → `isPastCheck(dayStr, tz)` (for reschedule form)
- `day.getDate()` → `parseInt(dayStr.slice(8), 10)` (extract day number from YYYY-MM-DD)
- `bookingsByDay.get(ymd(day))` → `bookingsByDay.get(dayStr)`
- Prefill date: `dayStr + 'T09:00'` → just pass `dayStr`

- [ ] **Step 5: Migrate time formatting in booking cells and detail sheet**

Replace all `formatTimeShort(new Date(b.startTime), tz)` calls with `fmtTime(b.startTime, tz)`.

Replace all `formatDateLong(new Date(b.startTime), tz)` calls with `fmtDateLong(b.startTime, tz)`.

- [ ] **Step 6: Migrate the RescheduleForm**

Replace the reschedule form to use `date-utils`:

- `startOfMonth(new Date())` → `currentMonth(tz)` for initial state
- `buildMonthGrid(calCursor)` → `buildMonthGrid(calYear, calMonth)`
- `addMonths(c, n)` → `addMonthsUtil(y, m, n)`
- Time slots: `useMemo(...)` → `useMemo(() => generateTimeSlots(), [])`
- Month label: `calMonthLabel` → `formatMonth(calYear, calMonth)`
- Confirm button label: `formatDateLabel(selectedDate)` → `formatDateShort(selectedDate)`
- Submit: `toSalonIso(selectedDate, selectedTime, tz)` → `toUTCISO(selectedDate, selectedTime, tz)`
- Day rendering: same pattern as main grid, using `dayStr` strings

- [ ] **Step 7: Migrate the NewBookingSheet**

Replace the `datetime-local` input with split date+time using the same pattern as the reschedule form. Replace `new Date(startTime).toISOString()` with `toUTCISO(date, time, tz)`.

The `NewBookingSheet` needs access to `tz`. Thread it through as a prop from `BookingsPage`.

- [ ] **Step 8: Delete all old helper functions**

Remove from the bottom of `bookings.tsx`:
- `startOfMonth`
- `addMonths`
- `ymd`
- `buildMonthGrid`
- `formatTimeShort`
- `formatDateLong`
- `formatDateLabel`
- `toSalonIso`
- `WEEKDAY_LABELS` constant (use `WEEKDAY_LABELS_US` from date-utils)

- [ ] **Step 9: Verify types compile**

```bash
pnpm --filter @receptionist/web check-types
```

Expected: No type errors.

- [ ] **Step 10: Commit**

```bash
git add apps/web/src/pages/dashboard/bookings.tsx
git commit -m "refactor(bookings): migrate calendar page to Luxon date-utils

All date operations now go through the centralized date-utils module.
Calendar grid uses string-based YYYY-MM-DD dates (no Date objects).
Reschedule and new booking forms use toUTCISO for timezone-safe conversion.
Fixes C1 (new booking TZ), C2 (toSalonIso fallback), C4 (day number display)."
```

---

### Task 3: Fix message bubble and lead card timestamps (W3, W4)

**Files:**
- Modify: `apps/web/src/components/dashboard/message-bubble.tsx`
- Modify: `apps/web/src/components/dashboard/lead-card.tsx`

- [ ] **Step 1: Fix message-bubble.tsx**

Replace the `formatTime` function in `apps/web/src/components/dashboard/message-bubble.tsx`:

```ts
function formatTime(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
```

with:

```ts
function formatTime(dateStr: string, tz?: string): string {
  return new Date(dateStr).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    ...(tz && { timeZone: tz }),
  });
}
```

Then thread `tz` through: `MessageBubble` needs a `tz?: string` prop, and the parent that renders it needs to pass the salon timezone. Check where `MessageBubble` is used and add the prop.

- [ ] **Step 2: Fix lead-card.tsx**

In `apps/web/src/components/dashboard/lead-card.tsx`, the `formatRelativeTime` fallback:

```ts
return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
```

Replace with:

```ts
return date.toLocaleDateString('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
```

The fallback only shows for dates >7 days old, and using UTC avoids off-by-one at midnight boundaries. The relative portions (ms-based diffs) are already timezone-safe.

- [ ] **Step 3: Verify types compile**

```bash
pnpm --filter @receptionist/web check-types
```

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/components/dashboard/message-bubble.tsx apps/web/src/components/dashboard/lead-card.tsx
git commit -m "fix(dashboard): display message and lead timestamps in salon timezone

MessageBubble now accepts tz prop for salon-aware time display.
LeadCard fallback date uses UTC to avoid off-by-one at midnight."
```

---

### Task 4: Install Luxon on backend and fix Smart Import date parsing (C3)

**Files:**
- Modify: `services/api/src/modules/booking/import/smart-import.service.ts`

- [ ] **Step 1: Install Luxon on the API package**

```bash
pnpm --filter @receptionist/api add luxon
pnpm --filter @receptionist/api add -D @types/luxon
```

- [ ] **Step 2: Fix Smart Import date parsing**

In `services/api/src/modules/booking/import/smart-import.service.ts`, replace the naive date parsing at line 181:

```ts
const start = new Date(record.startTime);
```

with:

```ts
import { DateTime } from 'luxon';

// ... inside the commit method:

// Parse the LLM-extracted datetime in the salon's timezone.
// The extractor may return:
//   - ISO with offset: "2026-04-10T14:00:00-04:00" → parse directly
//   - Naive ISO: "2026-04-10T14:00:00" → interpret in salon timezone
const rawStart = record.startTime;
let start: Date;
if (/[Zz]$/.test(rawStart) || /[+-]\d{2}:\d{2}$/.test(rawStart)) {
  start = new Date(rawStart);
} else {
  const dt = DateTime.fromISO(rawStart, { zone: salonTimezone });
  start = dt.toJSDate();
}
```

The `salonTimezone` needs to be fetched. Find where `commit()` is called and ensure the salon's timezone is available. The salon is loaded in the commit method — add a timezone lookup:

```ts
const salon = await this.prisma.salon.findUnique({
  where: { id: params.salonId },
  select: { timezone: true },
});
const salonTimezone = salon?.timezone ?? 'UTC';
```

- [ ] **Step 3: Verify API builds and tests pass**

```bash
pnpm --filter @receptionist/api build
pnpm --filter @receptionist/api test -- --testPathPattern=booking
```

- [ ] **Step 4: Commit**

```bash
git add services/api/src/modules/booking/import/smart-import.service.ts services/api/package.json pnpm-lock.yaml
git commit -m "fix(import): parse Smart Import dates in salon timezone

LLM-extracted naive datetimes are now interpreted in the salon's
configured timezone instead of the server's local timezone."
```

---

### Task 5: Fix parseToolDate DST edge case (W2)

**Files:**
- Modify: `services/api/src/modules/conversation/conversation.service.ts`

- [ ] **Step 1: Replace parseToolDate with Luxon**

In `services/api/src/modules/conversation/conversation.service.ts`, there are TWO copies of `parseToolDate` (lines ~262 and ~718 — one for the regular handler, one for the streaming handler). Replace BOTH with:

```ts
const parseToolDate = (raw: string): Date => {
  if (/[Zz]$/.test(raw) || /[+-]\d{2}:\d{2}$/.test(raw)) {
    return new Date(raw);
  }
  // Naive datetime — interpret in salon timezone
  return DateTime.fromISO(raw, { zone: salon.timezone }).toJSDate();
};
```

Add `import { DateTime } from 'luxon';` at the top of the file.

- [ ] **Step 2: Verify API builds and tests pass**

```bash
pnpm --filter @receptionist/api build
pnpm --filter @receptionist/api test -- --testPathPattern=conversation
```

- [ ] **Step 3: Commit**

```bash
git add services/api/src/modules/conversation/conversation.service.ts
git commit -m "fix(conversation): use Luxon for parseToolDate

Replaces fragile hour-based offset calculation with Luxon's
timezone-aware parsing. Fixes DST edge case near midnight."
```

---

### Task 6: Add TZ=UTC to test configs

**Files:**
- Modify: `apps/web/vitest.config.ts` (or `vite.config.ts` test section)
- Modify: `services/api/jest.config.ts` (or `package.json` jest section)

- [ ] **Step 1: Find and update frontend test config**

Check if there's a vitest config:

```bash
ls apps/web/vitest.config.* 2>/dev/null
```

If it exists, add `process.env.TZ = 'UTC';` at the top. If tests are configured in `vite.config.ts`, add it to the test section. If neither, create `apps/web/vitest.setup.ts` with `process.env.TZ = 'UTC';` and reference it in the config.

- [ ] **Step 2: Find and update backend test config**

For Jest, check `services/api/package.json` or `jest.config.ts`. The simplest approach is to add to the test script:

In `services/api/package.json`, change the test script from:
```json
"test": "jest"
```
to:
```json
"test": "TZ=UTC jest"
```

- [ ] **Step 3: Run all tests**

```bash
turbo test
```

Expected: All tests pass. Any test that was silently depending on the dev machine's timezone will now fail — fix those failures (they're real bugs).

- [ ] **Step 4: Commit**

```bash
git add apps/web/ services/api/
git commit -m "test: run all tests with TZ=UTC

Catches code that accidentally relies on the machine's local timezone.
Following Cal.com's practice for timezone-safe test suites."
```

---

### Task 7: Manual QA — timezone verification

- [ ] **Step 1: Verify main calendar grid**

Open the bookings page. Verify:
- Month label shows the correct month
- Day numbers are correct (Mon the 13th, not Sun the 12th)
- Today is highlighted correctly
- Bookings appear on the correct days

- [ ] **Step 2: Verify reschedule form**

Click a Built-in booking → Actions → Reschedule:
- Calendar shows correct month and days
- Selected date matches the displayed day number
- Confirm button shows the correct date label
- After confirming, the booking appears at the correct time on the calendar

- [ ] **Step 3: Verify new booking form**

Click "+" to create a new booking:
- Select a date and time
- After creating, the booking appears at the correct time
- The time shown in the booking detail matches what was entered

- [ ] **Step 4: Verify Playground booking**

In Playground, ask to book at a specific time:
- The AI resolves the date correctly (using the 30-day reference calendar)
- The booking appears at the correct time on the calendar

- [ ] **Step 5: Cross-timezone check**

Change your system timezone temporarily (System Preferences → Date & Time):
- Set to UTC
- Reload the bookings page — all dates and times should be identical to before
- Set to Pacific Time — all dates and times should still be identical
- Set back to your normal timezone
