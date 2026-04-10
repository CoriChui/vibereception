import { describe, it, expect } from 'vitest';
import {
  toUTCISO,
  formatTime,
  formatDateLong,
  formatDateShort,
  formatTimeLabel,
  buildMonthGrid,
  addMonths,
  formatMonth,
  dateOfBooking,
  monthOf,
  generateTimeSlots,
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
      // March 8, 2026: 2am EST → 3am EDT. 10am EDT = 14:00 UTC
      const result = toUTCISO('2026-03-08', '10:00', NYC);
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
      expect(grid.days).toContain('2026-04-01');
      expect(grid.days).toContain('2026-04-30');
    });

    it('builds correct grid for January 2026', () => {
      const grid = buildMonthGrid(2026, 1);
      // Jan 1 2026 is Thursday, grid starts Sunday Dec 28
      expect(grid.days[0]).toBe('2025-12-28');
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
      expect(slots).toHaveLength(25);
    });
  });

  describe('monthOf', () => {
    it('extracts YYYY-MM', () => {
      expect(monthOf('2026-04-13')).toBe('2026-04');
    });
  });
});
