import { Injectable, NotFoundException } from '@nestjs/common';
import { DateTime } from 'luxon';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

export type RecommendationKind =
  | 'token_expiring'
  | 'ai_handle_rate_high'
  | 'handoff_rate_high'
  | 'bookings_trending_up'
  | 'bookings_trending_down';

export interface Recommendation {
  kind: RecommendationKind;
  severity: 'info' | 'warning';
  title: string;
  body: string;
  // Optional action: a deep-link the UI can render as a button.
  action?: { label: string; href: string };
}

export interface RecommendationsResult {
  recommendations: Recommendation[];
}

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
    messageId: string;
    conversationId: string;
    externalUserName: string | null;
    reviewReason: string | null;
    createdAt: string;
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
      flaggedMessages,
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
        where: {
          salonId,
          isSandbox: false,
          assignedTo: 'HUMAN',
          status: { not: 'CLOSED' },
        },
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
          assignedTo: 'HUMAN',
          updatedAt: { gte: startOfWeek },
        },
      }),
      this.prisma.message.findMany({
        where: {
          needsReview: true,
          reviewResolvedAt: null,
          conversation: { salonId, isSandbox: false },
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: {
          id: true,
          conversationId: true,
          reviewReason: true,
          createdAt: true,
          conversation: { select: { externalUserName: true } },
        },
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
      needsYou: flaggedMessages.map((m) => ({
        messageId: m.id,
        conversationId: m.conversationId,
        externalUserName: m.conversation.externalUserName,
        reviewReason: m.reviewReason,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  async getRecommendations(salonId: string): Promise<RecommendationsResult> {
    const recommendations: Recommendation[] = [];
    const now = Date.now();
    const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
    const fourteenDaysAgo = new Date(now - 14 * 24 * 60 * 60 * 1000);

    // 1. Token expiry warning (Instagram connection)
    const connection = await this.prisma.instagramConnection.findUnique({
      where: { salonId },
      select: { tokenExpiresAt: true },
    });
    if (connection?.tokenExpiresAt) {
      const daysLeft = Math.ceil(
        (connection.tokenExpiresAt.getTime() - now) / (24 * 60 * 60 * 1000),
      );
      if (daysLeft <= 14 && daysLeft >= 0) {
        recommendations.push({
          kind: 'token_expiring',
          severity: 'warning',
          title: 'Instagram token expiring soon',
          body: `Your Instagram connection token expires in ${daysLeft} days. We refresh it automatically, but if refresh fails you'll be notified.`,
          action: { label: 'Check connection', href: '/dashboard/settings' },
        });
      }
    }

    // 2. AI handle rate (this week)
    const [totalConvsWeek, handoffConvsWeek] = await Promise.all([
      this.prisma.conversation.count({
        where: { salonId, isSandbox: false, createdAt: { gte: sevenDaysAgo } },
      }),
      this.prisma.conversation.count({
        where: {
          salonId,
          isSandbox: false,
          assignedTo: 'HUMAN',
          createdAt: { gte: sevenDaysAgo },
        },
      }),
    ]);
    if (totalConvsWeek > 0) {
      const handoffRate = handoffConvsWeek / totalConvsWeek;
      if (handoffRate < 0.2 && totalConvsWeek >= 10) {
        const handlePct = Math.round((1 - handoffRate) * 100);
        recommendations.push({
          kind: 'ai_handle_rate_high',
          severity: 'info',
          title: 'AI is handling things smoothly',
          body: `${handlePct}% of conversations this week were resolved by AI without needing your attention.`,
        });
      } else if (handoffRate > 0.3) {
        const handoffPct = Math.round(handoffRate * 100);
        recommendations.push({
          kind: 'handoff_rate_high',
          severity: 'warning',
          title: 'High handoff rate',
          body: `${handoffPct}% of conversations this week needed human attention. Consider expanding the AI's knowledge base.`,
          action: { label: 'Open settings', href: '/dashboard/settings' },
        });
      }
    }

    // 3. Booking trend (this week vs last week)
    const [bookingsThisWeek, bookingsLastWeek] = await Promise.all([
      this.prisma.booking.count({
        where: {
          salonId,
          isSandbox: false,
          deletedAt: null,
          startTime: { gte: sevenDaysAgo },
        },
      }),
      this.prisma.booking.count({
        where: {
          salonId,
          isSandbox: false,
          deletedAt: null,
          startTime: { gte: fourteenDaysAgo, lt: sevenDaysAgo },
        },
      }),
    ]);
    if (bookingsLastWeek >= 5) {
      const delta = (bookingsThisWeek - bookingsLastWeek) / bookingsLastWeek;
      if (delta > 0.1) {
        const pct = Math.round(delta * 100);
        recommendations.push({
          kind: 'bookings_trending_up',
          severity: 'info',
          title: 'Bookings trending up',
          body: `Bookings are up ${pct}% vs last week (${bookingsThisWeek} vs ${bookingsLastWeek}).`,
        });
      } else if (delta < -0.25) {
        const pct = Math.round(Math.abs(delta) * 100);
        recommendations.push({
          kind: 'bookings_trending_down',
          severity: 'warning',
          title: 'Bookings dropped this week',
          body: `Bookings are down ${pct}% vs last week (${bookingsThisWeek} vs ${bookingsLastWeek}). Worth investigating.`,
          action: { label: 'View conversations', href: '/dashboard/conversations' },
        });
      }
    }

    return { recommendations };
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

      // Handoff conversations this month (assigned to HUMAN at some point)
      this.prisma.conversation.count({
        where: {
          salonId,
          isSandbox: false,
          createdAt: { gte: currentMonthStart, lt: currentMonthEnd },
          assignedTo: 'HUMAN',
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
