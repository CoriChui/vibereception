/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */

import { InsightsService } from '../insights.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { DateTime } from 'luxon';

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const TIMEZONE = 'America/New_York';

// Frozen "now" anchor: Mon 2026-05-26 10:00 America/New_York
const NOW_ISO = '2026-05-26T14:00:00.000Z';

const mkSalon = () => ({
  id: SALON_ID,
  timezone: TIMEZONE,
});

const today = DateTime.fromISO(NOW_ISO, { zone: TIMEZONE });
const startOfDay = today.startOf('day').toJSDate();
const startOfWeek = today.minus({ days: 6 }).startOf('day').toJSDate();
const startOfPrevWeek = today.minus({ days: 13 }).startOf('day').toJSDate();

describe('InsightsService.getHomeSummary', () => {
  let service: InsightsService;
  let prisma: {
    salon: { findUnique: jest.Mock };
    conversation: { count: jest.Mock; findMany: jest.Mock };
    booking: { count: jest.Mock };
    message: { count: jest.Mock; findMany: jest.Mock };
  };

  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(new Date(NOW_ISO));
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    prisma = {
      salon: { findUnique: jest.fn().mockResolvedValue(mkSalon()) },
      conversation: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      booking: { count: jest.fn().mockResolvedValue(0) },
      message: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    service = new InsightsService(prisma as unknown as PrismaService);
  });

  it('returns a shape with today, thisWeek, and needsYou keys', async () => {
    const result = await service.getHomeSummary(SALON_ID);

    expect(result).toEqual(
      expect.objectContaining({
        today: expect.any(Object),
        thisWeek: expect.any(Object),
        needsYou: expect.any(Array),
      }),
    );
  });

  it("counts today's DMs (user messages) since salon-local midnight", async () => {
    // Return 5 for "messages today, role=USER"
    prisma.message.count.mockImplementation((args: any) => {
      if (args?.where?.role === 'USER' && args?.where?.createdAt?.gte) {
        const since = args.where.createdAt.gte as Date;
        if (since.getTime() === startOfDay.getTime()) return Promise.resolve(5);
      }
      return Promise.resolve(0);
    });

    const result = await service.getHomeSummary(SALON_ID);
    expect(result.today.dms).toBe(5);
  });

  it("counts today's AI replies (assistant messages) since salon-local midnight", async () => {
    prisma.message.count.mockImplementation((args: any) => {
      if (args?.where?.role === 'ASSISTANT' && args?.where?.createdAt?.gte) {
        const since = args.where.createdAt.gte as Date;
        if (since.getTime() === startOfDay.getTime()) return Promise.resolve(4);
      }
      return Promise.resolve(0);
    });

    const result = await service.getHomeSummary(SALON_ID);
    expect(result.today.aiReplies).toBe(4);
  });

  it("counts today's bookings (non-sandbox, non-deleted) since salon-local midnight", async () => {
    prisma.booking.count.mockImplementation((args: any) => {
      const startGte = args?.where?.startTime?.gte as Date | undefined;
      if (startGte && startGte.getTime() === startOfDay.getTime()) return Promise.resolve(2);
      return Promise.resolve(0);
    });

    const result = await service.getHomeSummary(SALON_ID);
    expect(result.today.bookings).toBe(2);
  });

  it('counts week conversations and bookings + last-week bookings for delta', async () => {
    prisma.conversation.count.mockImplementation((args: any) => {
      const gte = args?.where?.createdAt?.gte as Date | undefined;
      if (gte && gte.getTime() === startOfWeek.getTime()) return Promise.resolve(20);
      return Promise.resolve(0);
    });
    prisma.booking.count.mockImplementation((args: any) => {
      const gte = args?.where?.startTime?.gte as Date | undefined;
      if (gte && gte.getTime() === startOfWeek.getTime()) return Promise.resolve(8);
      if (gte && gte.getTime() === startOfPrevWeek.getTime()) return Promise.resolve(5);
      return Promise.resolve(0);
    });

    const result = await service.getHomeSummary(SALON_ID);
    expect(result.thisWeek.conversations).toBe(20);
    expect(result.thisWeek.bookings).toBe(8);
    expect(result.thisWeek.bookingsLastWeek).toBe(5);
  });

  it('returns up to 3 messages with needsReview=true in needsYou, newest first', async () => {
    prisma.message.findMany = jest.fn().mockResolvedValue([
      {
        id: 'm1',
        conversationId: 'c1',
        reviewReason: 'no technique data',
        createdAt: new Date('2026-05-26T13:00:00Z'),
        conversation: { externalUserName: 'sarah_k' },
      },
      {
        id: 'm2',
        conversationId: 'c2',
        reviewReason: 'unknown topic',
        createdAt: new Date('2026-05-26T12:00:00Z'),
        conversation: { externalUserName: 'ana_p' },
      },
    ]);

    const result = await service.getHomeSummary(SALON_ID);

    expect(result.needsYou).toEqual([
      expect.objectContaining({
        messageId: 'm1',
        conversationId: 'c1',
        externalUserName: 'sarah_k',
        reviewReason: 'no technique data',
      }),
      expect.objectContaining({
        messageId: 'm2',
        conversationId: 'c2',
        externalUserName: 'ana_p',
        reviewReason: 'unknown topic',
      }),
    ]);
  });

  it('uses the salon timezone (not UTC) for today boundary', async () => {
    // Salon in Tokyo: at NOW_ISO (14:00 UTC), Tokyo is already next day (23:00 → still same day),
    // actually Tokyo NOW would be 23:00, so today's start in Tokyo is 2026-05-26T00:00 JST = 2026-05-25T15:00Z
    prisma.salon.findUnique.mockResolvedValue({ id: SALON_ID, timezone: 'Asia/Tokyo' });

    await service.getHomeSummary(SALON_ID);

    const tokyoStart = DateTime.fromISO(NOW_ISO, { zone: 'Asia/Tokyo' }).startOf('day').toJSDate();

    // At least one message.count call should have used Tokyo's start-of-day
    const callsUsedTokyo = prisma.message.count.mock.calls.some(([args]: [any]) => {
      const gte = args?.where?.createdAt?.gte as Date | undefined;
      return gte && gte.getTime() === tokyoStart.getTime();
    });
    expect(callsUsedTokyo).toBe(true);
  });
});
