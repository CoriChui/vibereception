import { DateTime } from 'luxon';
import i18n from '@/lib/i18n';

/**
 * Central date utility for the booking frontend.
 *
 * ALL timezone-sensitive operations go through this module.
 * Never use `new Date(string)` for booking times — use these functions.
 *
 * Key concept: salon dates are wall-clock times in a named timezone.
 * "2pm on April 13 in America/New_York" is the source of truth, not a UTC instant.
 *
 * Locale: month/weekday/AM-PM names render in the active UI language (Luxon
 * reads Intl locale data); relative-time words route through i18next.
 */

/** Active BCP-47 UI locale for Luxon name formatting. */
function loc(): string {
  return i18n.resolvedLanguage ?? i18n.language ?? 'en';
}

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
  return DateTime.fromISO(isoStr).setZone(tz);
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
  return DateTime.fromISO(isoStr).setZone(tz).setLocale(loc()).toFormat('h:mm a');
}

/** Format a UTC ISO string as a long date in the salon's timezone. e.g. "Monday, April 13, 2026" */
export function formatDateLong(isoStr: string, tz: string): string {
  return DateTime.fromISO(isoStr).setZone(tz).setLocale(loc()).toFormat('EEEE, MMMM d, yyyy');
}

/** Format a YYYY-MM-DD string as "Mon, Apr 13" (no timezone conversion needed). */
export function formatDateShort(dateStr: string): string {
  return DateTime.fromISO(dateStr).setLocale(loc()).toFormat('EEE, MMM d');
}

/** Format a time string like "14:00" as "2:00 PM" (pure string formatting, no timezone). */
export function formatTimeLabel(timeStr: string): string {
  return DateTime.fromISO(`2000-01-01T${timeStr}`).setLocale(loc()).toFormat('h:mm a');
}

// ── Calendar grid ──────────────────────────────────────────────────

export interface MonthGrid {
  /** The YYYY-MM of this month */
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
    month: first.toISODate()!.slice(0, 7),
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
  return DateTime.utc(year, month, 1).setLocale(loc()).toFormat('MMMM yyyy');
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
export function generateTimeSlots(startHour = 8, endHour = 20, intervalMinutes = 30): TimeSlot[] {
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
  return DateTime.fromISO(isoStr).setZone(tz).toISODate()!;
}

/** Weekday labels for US-convention calendar headers (Sun-Sat). */
export const WEEKDAY_LABELS_US = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ── Relative time ──────────────────────────────────────────────────

/**
 * Format a UTC ISO string as a humanized relative time, e.g. "today",
 * "yesterday", "3 days ago", "2 weeks ago", "4 months ago", "2 years ago".
 *
 * Uses Luxon — never call `new Date(isoStr)` for this.
 */
export function formatRelativeDays(isoStr: string): string {
  const then = DateTime.fromISO(isoStr);
  if (!then.isValid) return '';
  const now = DateTime.now();
  const days = Math.floor(now.diff(then, 'days').days);
  if (days < 1) return i18n.t('common:time.today');
  if (days === 1) return i18n.t('common:time.yesterday');
  if (days < 7) return i18n.t('common:time.daysAgo', { count: days });
  if (days < 30) return i18n.t('common:time.weeksAgo', { count: Math.floor(days / 7) });
  if (days < 365) return i18n.t('common:time.monthsAgo', { count: Math.floor(days / 30) });
  return i18n.t('common:time.yearsAgo', { count: Math.floor(days / 365) });
}

/** Days between now and a UTC ISO string (positive = past). */
export function daysSince(isoStr: string): number {
  const then = DateTime.fromISO(isoStr);
  if (!then.isValid) return Number.POSITIVE_INFINITY;
  return Math.floor(DateTime.now().diff(then, 'days').days);
}

/**
 * Format a UTC ISO string as a short relative time used in list rows:
 * "just now", "5m ago", "3h ago", "2d ago", or "Apr 13" when older than a week.
 */
export function formatRelativeShort(isoStr: string, tz?: string): string {
  const then = DateTime.fromISO(isoStr);
  if (!then.isValid) return '';
  const diffSec = Math.floor(DateTime.now().diff(then, 'seconds').seconds);
  const diffMin = Math.floor(diffSec / 60);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);
  if (diffSec < 60) return i18n.t('common:time.justNow');
  if (diffMin < 60) return i18n.t('common:time.minutesAgoShort', { count: diffMin });
  if (diffHr < 24) return i18n.t('common:time.hoursAgoShort', { count: diffHr });
  if (diffDay < 7) return i18n.t('common:time.daysAgoShort', { count: diffDay });
  return (tz ? then.setZone(tz) : then).setLocale(loc()).toFormat('MMM d');
}

/** Format a UTC ISO string as "HH:mm" in the given timezone (24-hour, tabular). */
export function formatClock(isoStr: string, tz?: string): string {
  const dt = DateTime.fromISO(isoStr);
  if (!dt.isValid) return '';
  return (tz ? dt.setZone(tz) : dt).toFormat('HH:mm');
}

/** Format a UTC ISO string for timeline markers, e.g. "APR 23 10:00 AM". */
export function formatTimelineMoment(isoStr: string, tz?: string): string {
  const dt = DateTime.fromISO(isoStr);
  if (!dt.isValid) return '';
  return (tz ? dt.setZone(tz) : dt).setLocale(loc()).toFormat('MMM d h:mm a').toUpperCase();
}
