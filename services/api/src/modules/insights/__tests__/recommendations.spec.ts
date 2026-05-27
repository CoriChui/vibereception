/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */

import { InsightsService } from '../insights.service';
import { PrismaService } from '../../../prisma/prisma.service';

const SALON_ID = 's1';
const NOW = '2026-05-26T12:00:00.000Z';

const mkPrisma = (overrides: Partial<any> = {}) => ({
  salon: {
    findUnique: jest.fn().mockResolvedValue({ id: SALON_ID, timezone: 'UTC' }),
    ...(overrides.salon ?? {}),
  },
  conversation: {
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
    ...(overrides.conversation ?? {}),
  },
  booking: {
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
    ...(overrides.booking ?? {}),
  },
  message: {
    count: jest.fn().mockResolvedValue(0),
    ...(overrides.message ?? {}),
  },
  instagramConnection: {
    findUnique: jest.fn().mockResolvedValue(null),
    ...(overrides.instagramConnection ?? {}),
  },
});

describe('InsightsService.getRecommendations', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(new Date(NOW));
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('returns an empty list when nothing notable is happening', async () => {
    const prisma = mkPrisma();
    const svc = new InsightsService(prisma as unknown as PrismaService);

    const result = await svc.getRecommendations(SALON_ID);

    expect(result).toEqual({ recommendations: [] });
  });

  it('flags an upcoming Instagram token expiry (within 14 days)', async () => {
    const expiresInDays = 7;
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
    const prisma = mkPrisma({
      instagramConnection: {
        findUnique: jest.fn().mockResolvedValue({
          salonId: SALON_ID,
          tokenExpiresAt: expiresAt,
        }),
      },
    });
    const svc = new InsightsService(prisma as unknown as PrismaService);

    const result = await svc.getRecommendations(SALON_ID);

    expect(result.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'token_expiring',
          severity: 'warning',
        }),
      ]),
    );
  });

  it('celebrates a high AI handle rate (>80% over 7 days)', async () => {
    const prisma = mkPrisma({
      conversation: {
        count: jest.fn().mockImplementation((args: any) => {
          // Total convs this week: 100, handoffs: 10  → handle rate 90%
          if (args?.where?.assignedTo === 'HUMAN') return Promise.resolve(10);
          return Promise.resolve(100);
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    });
    const svc = new InsightsService(prisma as unknown as PrismaService);

    const result = await svc.getRecommendations(SALON_ID);

    expect(result.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'ai_handle_rate_high',
          severity: 'info',
        }),
      ]),
    );
  });

  it('warns when handoff rate is high (>30% over 7 days)', async () => {
    const prisma = mkPrisma({
      conversation: {
        count: jest.fn().mockImplementation((args: any) => {
          if (args?.where?.assignedTo === 'HUMAN') return Promise.resolve(40);
          return Promise.resolve(100);
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    });
    const svc = new InsightsService(prisma as unknown as PrismaService);

    const result = await svc.getRecommendations(SALON_ID);

    expect(result.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'handoff_rate_high',
          severity: 'warning',
        }),
      ]),
    );
  });

  it('highlights week-over-week booking growth (>10% delta)', async () => {
    const prisma = mkPrisma({
      booking: {
        count: jest.fn().mockImplementation((args: any) => {
          // The week range immediately following startOfPrevWeek is "this week"
          // The earlier range is "last week" — we detect by lt presence.
          if (args?.where?.startTime?.lt) return Promise.resolve(10); // last week
          return Promise.resolve(20); // this week (no lt)
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    });
    const svc = new InsightsService(prisma as unknown as PrismaService);

    const result = await svc.getRecommendations(SALON_ID);

    expect(result.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'bookings_trending_up',
          severity: 'info',
        }),
      ]),
    );
  });

  it('warns on a week-over-week booking drop (>25% drop)', async () => {
    const prisma = mkPrisma({
      booking: {
        count: jest.fn().mockImplementation((args: any) => {
          if (args?.where?.startTime?.lt) return Promise.resolve(20); // last week
          return Promise.resolve(10); // this week — 50% drop
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    });
    const svc = new InsightsService(prisma as unknown as PrismaService);

    const result = await svc.getRecommendations(SALON_ID);

    expect(result.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'bookings_trending_down',
          severity: 'warning',
        }),
      ]),
    );
  });
});
