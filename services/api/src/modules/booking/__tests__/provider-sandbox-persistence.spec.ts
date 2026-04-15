/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-member-access */
/**
 * Provider sandbox-persistence tests.
 *
 * Bug repro: bookings created by the Playground endpoint are supposed
 * to land in the DB with `isSandbox: true` so they stay out of real
 * calendars, metrics, and customer lists. The controller passes
 * `isSandbox: true` through ConversationService and BookingService all
 * the way to the provider adapter, but the non-Built-in adapters
 * (Google Calendar, Apple Calendar, Square) silently drop the flag in
 * their `prisma.booking.create` data blocks — the row is written with
 * `isSandbox: false` (the schema default) and pollutes real data.
 *
 * This spec pins the contract: every provider must persist the
 * caller-supplied `isSandbox` value on new bookings. We test the three
 * adapters at unit level by spying on `prisma.booking.create` and
 * asserting the data passed in.
 */

import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type { BookingConnection } from '@prisma/client';
import { encrypt } from '../../../common/crypto';
import { GoogleCalendarBookingProvider } from '../providers/google-calendar.provider';
import { AppleCalendarBookingProvider } from '../providers/apple-calendar.provider';
import { SquareBookingProvider } from '../providers/square.provider';
import { BookingProviderRegistry } from '../providers/booking-provider.registry';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { CreateBookingParams } from '../types';

const TEST_SALON_ID = 'test-salon-provider-sandbox';
const TEST_ENCRYPTION_KEY = '0'.repeat(64);
const ENCRYPTED_DUMMY_TOKEN = encrypt('fake-access-token', TEST_ENCRYPTION_KEY);

// ── Minimal prisma stub ────────────────────────────────────────────────
//
// We don't hit the real DB — only the write path matters. All reads return
// benign stubs and the single write (`booking.create`) is a jest.fn we can
// inspect.

function makeMockPrisma(): {
  prisma: PrismaService;
  bookingCreate: jest.Mock;
} {
  const bookingCreate = jest.fn().mockImplementation(async (args: { data: unknown }) => {
    return {
      id: `booking-${randomUUID()}`,
      createdAt: new Date(),
      ...(args.data as object),
    };
  });

  const prisma = {
    booking: {
      create: bookingCreate,
      findFirst: jest.fn().mockResolvedValue(null),
    },
    customer: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: `customer-${randomUUID()}` }),
      update: jest.fn().mockResolvedValue(undefined),
    },
    salon: {
      findUnique: jest.fn().mockResolvedValue({
        timezone: 'America/New_York',
        businessHours: {},
      }),
    },
    bookingConnection: {
      findFirst: jest.fn(),
    },
  } as unknown as PrismaService;

  return { prisma, bookingCreate };
}

function makeMockConfig(): ConfigService {
  return {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'encryptionKey') return TEST_ENCRYPTION_KEY;
      return undefined;
    }),
  } as unknown as ConfigService;
}

function makeMockRegistry(): BookingProviderRegistry {
  return {
    register: jest.fn(),
    resolve: jest.fn(),
    isEnabled: jest.fn().mockReturnValue(true),
  } as unknown as BookingProviderRegistry;
}

// Stand-in BookingConnection row the provider helpers would normally load.
function makeMockConnection(provider: 'GOOGLE_CALENDAR' | 'APPLE_CALENDAR' | 'SQUARE') {
  return {
    id: `conn-${randomUUID()}`,
    salonId: TEST_SALON_ID,
    provider,
    encryptedAccessToken: ENCRYPTED_DUMMY_TOKEN,
    encryptedRefreshToken: null,
    tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    config: { calendarId: 'primary', locationId: 'loc1' },
  } as unknown as BookingConnection;
}

const baseParams = (overrides: Partial<CreateBookingParams> = {}): CreateBookingParams => ({
  serviceName: 'Men haircut',
  durationMinutes: 60,
  startTime: new Date('2026-04-10T19:00:00Z'),
  customerName: 'Jane Playground',
  customerInstagramId: 'ig-playground-tester',
  ...overrides,
});

describe('Provider sandbox persistence', () => {
  // ──────────────────────────────────────────────────────────────────
  // GoogleCalendarBookingProvider
  // ──────────────────────────────────────────────────────────────────

  describe('GoogleCalendarBookingProvider.createBookingOrLink', () => {
    it('persists isSandbox: true when params.isSandbox is true (Playground path)', async () => {
      const { prisma, bookingCreate } = makeMockPrisma();
      const provider = new GoogleCalendarBookingProvider(
        prisma,
        makeMockConfig() as never,
        makeMockRegistry(),
      );

      // Bypass auth + token refresh + Google API call
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'requireConnection')
        .mockResolvedValue(makeMockConnection('GOOGLE_CALENDAR'));
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'refreshIfExpiring')
        .mockImplementation(async (c) => c);
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'getCalendarId')
        .mockReturnValue('primary');
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'upsertCustomer')
        .mockResolvedValue({ id: 'cust-1' });

      // Mock the single fetch call Google makes (events.insert)
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'google-event-id-123' }),
      } as never);

      try {
        await provider.createBookingOrLink(TEST_SALON_ID, baseParams({ isSandbox: true }));
      } finally {
        fetchSpy.mockRestore();
      }

      expect(bookingCreate).toHaveBeenCalledTimes(1);
      const writeArgs = bookingCreate.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(writeArgs.data.isSandbox).toBe(true);
      expect(writeArgs.data.provider).toBe('GOOGLE_CALENDAR');
    });
  });

  // ──────────────────────────────────────────────────────────────────
  // AppleCalendarBookingProvider
  // ──────────────────────────────────────────────────────────────────

  describe('AppleCalendarBookingProvider.createBookingOrLink', () => {
    it('persists isSandbox: true when params.isSandbox is true (Playground path)', async () => {
      const { prisma, bookingCreate } = makeMockPrisma();
      const provider = new AppleCalendarBookingProvider(
        prisma,
        makeMockConfig() as never,
        makeMockRegistry(),
      );

      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'requireConnection')
        .mockResolvedValue(makeMockConnection('APPLE_CALENDAR'));
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'upsertCustomer')
        .mockResolvedValue({ id: 'cust-1' });
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'pushEventToIcloud')
        .mockResolvedValue(undefined);

      await provider.createBookingOrLink(TEST_SALON_ID, baseParams({ isSandbox: true }));

      expect(bookingCreate).toHaveBeenCalledTimes(1);
      const writeArgs = bookingCreate.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(writeArgs.data.isSandbox).toBe(true);
      expect(writeArgs.data.provider).toBe('APPLE_CALENDAR');
    });
  });

  // ──────────────────────────────────────────────────────────────────
  // SquareBookingProvider
  // ──────────────────────────────────────────────────────────────────

  describe('SquareBookingProvider.createBookingOrLink', () => {
    it('persists isSandbox: true when params.isSandbox is true (Playground path)', async () => {
      const { prisma, bookingCreate } = makeMockPrisma();
      const provider = new SquareBookingProvider(
        prisma,
        makeMockConfig() as never,
        makeMockRegistry(),
      );

      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'requireConnection')
        .mockResolvedValue(makeMockConnection('SQUARE'));
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'refreshIfExpiring')
        .mockImplementation(async (c) => c);
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'getLocationId')
        .mockReturnValue('loc1');
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(provider as any, 'upsertCustomerOnSquare')
        .mockResolvedValue({
          squareCustomerId: 'sq-cust-1',
          localCustomerId: 'cust-1',
        });

      await provider.createBookingOrLink(TEST_SALON_ID, baseParams({ isSandbox: true }));

      expect(bookingCreate).toHaveBeenCalledTimes(1);
      const writeArgs = bookingCreate.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(writeArgs.data.isSandbox).toBe(true);
      expect(writeArgs.data.provider).toBe('SQUARE');
    });
  });
});
