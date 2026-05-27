import { Injectable, NotFoundException } from '@nestjs/common';
import { DateTime } from 'luxon';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface HomeSummaryResult {
  today: {
    dms: number;
    aiReplies: number;
    bookings: number;
    needsAttention: number;
  };
  thisWeek: {
    conversations: number;
    bookings: number;
    bookingsLastWeek: number;
    handoffs: number;
  };
  needsYou: Array<{
    id: string;
    externalUserName: string | null;
    updatedAt: string;
  }>;
}

export interface InsightsResult {
  period: { start: string; end: string };
  bookings: {
    total: number;
    previousTotal: number;
    byCreatedVia: {
      AI_BOT: number;
      MANUAL: number;
      PROVIDER_SYNC: number;
      IMPORTED: number;
    };
    byDayOfWeek: {
      monday: number;
      tuesday: number;
      wednesday: number;
      thursday: number;
      friday: number;
      saturday: number;
      sunday: number;
    };
    topServices: Array<{ name: string; count: number }>;
  };
  conversations: {
    total: number;
    handoffs: number;
  };
}

@Injectable()
export class InsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async getHomeSummary(salonId: string): Promise<HomeSummaryResult> {
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { id: true, timezone: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const zone = salon.timezone ?? 'UTC';
    const now = DateTime.now().setZone(zone);
    const startOfDay = now.startOf('day').toJSDate();
    // Trailing 7 days inclusive of today (today + 6 prior days).
    const startOfWeek = now.minus({ days: 6 }).startOf('day').toJSDate();
    const startOfPrevWeek = now.minus({ days: 13 }).startOf('day').toJSDate();
    const endOfPrevWeek = startOfWeek;

    const [
      dmsToday,
      aiRepliesToday,
      bookingsToday,
      needsAttentionToday,
      conversationsWeek,
      bookingsWeek,
      bookingsLastWeek,
      handoffsWeek,
      handoffConversations,
    ] = await Promise.all([
      this.prisma.message.count({
        where: {
          role: 'USER',
          createdAt: { gte: startOfDay },
          conversation: { salonId, isSandbox: false },
        },
      }),
      this.prisma.message.count({
        where: {
          role: 'ASSISTANT',
          createdAt: { gte: startOfDay },
          conversation: { salonId, isSandbox: false },
        },
      }),
      this.prisma.booking.count({
        where: {
          salonId,
          isSandbox: false,
          deletedAt: null,
          startTime: { gte: startOfDay },
        },
      }),
      this.prisma.conversation.count({
        where: { salonId, isSandbox: false, status: 'HANDOFF' },
      }),
      this.prisma.conversation.count({
        where: { salonId, isSandbox: false, createdAt: { gte: startOfWeek } },
      }),
      this.prisma.booking.count({
        where: {
          salonId,
          isSandbox: false,
          deletedAt: null,
          startTime: { gte: startOfWeek },
        },
      }),
      this.prisma.booking.count({
        where: {
          salonId,
          isSandbox: false,
          deletedAt: null,
          startTime: { gte: startOfPrevWeek, lt: endOfPrevWeek },
        },
      }),
      this.prisma.conversation.count({
        where: {
          salonId,
          isSandbox: false,
          status: 'HANDOFF',
          updatedAt: { gte: startOfWeek },
        },
      }),
      this.prisma.conversation.findMany({
        where: { salonId, isSandbox: false, status: 'HANDOFF' },
        orderBy: { updatedAt: 'desc' },
        take: 3,
        select: { id: true, externalUserName: true, updatedAt: true },
      }),
    ]);

    return {
      today: {
        dms: dmsToday,
        aiReplies: aiRepliesToday,
        bookings: bookingsToday,
        needsAttention: needsAttentionToday,
      },
      thisWeek: {
        conversations: conversationsWeek,
        bookings: bookingsWeek,
        bookingsLastWeek,
        handoffs: handoffsWeek,
      },
      needsYou: handoffConversations.map((c) => ({
        id: c.id,
        externalUserName: c.externalUserName,
        updatedAt: c.updatedAt.toISOString(),
      })),
    };
  }

  async getInsights(salonId: string): Promise<InsightsResult> {
    const now = new Date();
    const currentMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const previousMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const currentMonthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

    // Base where clause for non-sandbox, non-deleted bookings in this salon
    const baseBookingWhere = {
      salonId,
      isSandbox: false,
      deletedAt: null,
    } as const;

    // ── Current month bookings ────────────────────────────────────────
    const [
      currentTotal,
      previousTotal,
      byCreatedViaRaw,
      topServicesRaw,
      currentMonthBookings,
      conversationTotal,
      handoffTotal,
    ] = await Promise.all([
      // Total bookings this month
      this.prisma.booking.count({
        where: {
          ...baseBookingWhere,
          startTime: { gte: currentMonthStart, lt: currentMonthEnd },
        },
      }),

      // Total bookings last month
      this.prisma.booking.count({
        where: {
          ...baseBookingWhere,
          startTime: { gte: previousMonthStart, lt: currentMonthStart },
        },
      }),

      // Bookings by createdVia this month
      this.prisma.booking.groupBy({
        by: ['createdVia'],
        where: {
          ...baseBookingWhere,
          startTime: { gte: currentMonthStart, lt: currentMonthEnd },
        },
        _count: { id: true },
      }),

      // Top 5 services this month
      this.prisma.booking.groupBy({
        by: ['serviceName'],
        where: {
          ...baseBookingWhere,
          startTime: { gte: currentMonthStart, lt: currentMonthEnd },
        },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
        take: 5,
      }),

      // All current month bookings for day-of-week calculation
      this.prisma.booking.findMany({
        where: {
          ...baseBookingWhere,
          startTime: { gte: currentMonthStart, lt: currentMonthEnd },
        },
        select: { startTime: true },
      }),

      // Conversations this month (non-sandbox)
      this.prisma.conversation.count({
        where: {
          salonId,
          isSandbox: false,
          createdAt: { gte: currentMonthStart, lt: currentMonthEnd },
        },
      }),

      // Handoff conversations this month
      this.prisma.conversation.count({
        where: {
          salonId,
          isSandbox: false,
          createdAt: { gte: currentMonthStart, lt: currentMonthEnd },
          status: 'HANDOFF',
        },
      }),
    ]);

    // ── Transform createdVia ────────────────────────────────────────
    const byCreatedVia = {
      AI_BOT: 0,
      MANUAL: 0,
      PROVIDER_SYNC: 0,
      IMPORTED: 0,
    };
    for (const row of byCreatedViaRaw) {
      byCreatedVia[row.createdVia] = row._count.id;
    }

    // ── Day of week distribution ─────────────────────────────────────
    const byDayOfWeek = {
      monday: 0,
      tuesday: 0,
      wednesday: 0,
      thursday: 0,
      friday: 0,
      saturday: 0,
      sunday: 0,
    };
    const dayNames = [
      'sunday',
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
    ] as const;
    for (const booking of currentMonthBookings) {
      const dayIndex = booking.startTime.getUTCDay();
      byDayOfWeek[dayNames[dayIndex]]++;
    }

    // ── Top services ─────────────────────────────────────────────────
    const topServices = topServicesRaw.map((row) => ({
      name: row.serviceName,
      count: row._count.id,
    }));

    return {
      period: {
        start: currentMonthStart.toISOString(),
        end: currentMonthEnd.toISOString(),
      },
      bookings: {
        total: currentTotal,
        previousTotal,
        byCreatedVia,
        byDayOfWeek,
        topServices,
      },
      conversations: {
        total: conversationTotal,
        handoffs: handoffTotal,
      },
    };
  }
}
