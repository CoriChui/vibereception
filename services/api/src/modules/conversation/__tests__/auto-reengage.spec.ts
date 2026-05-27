/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */

import { AutoReengageService } from '../auto-reengage.service';
import { PrismaService } from '../../../prisma/prisma.service';

describe('AutoReengageService.scan', () => {
  it('flips conversations whose humanTakeoverAt exceeds the salon timeout back to AI', async () => {
    const longAgo = new Date(Date.now() - 90 * 60 * 1000);
    const recent = new Date(Date.now() - 5 * 60 * 1000);

    const updateCalls: any[] = [];
    const prisma = {
      conversation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'c-expired',
            salonId: 's1',
            humanTakeoverAt: longAgo,
            salon: { aiReengageMinutes: 60 },
          },
          {
            id: 'c-still-fresh',
            salonId: 's2',
            humanTakeoverAt: recent,
            salon: { aiReengageMinutes: 60 },
          },
          {
            id: 'c-disabled',
            salonId: 's3',
            humanTakeoverAt: longAgo,
            salon: { aiReengageMinutes: 0 },
          },
        ]),
        updateMany: jest.fn().mockImplementation((args: any) => {
          updateCalls.push(args);
          return Promise.resolve({ count: args.where.id.in.length });
        }),
      },
    };
    const service = new AutoReengageService(prisma as unknown as PrismaService);
    await service.scan();
    expect(updateCalls[0]).toEqual({
      where: { id: { in: ['c-expired'] } },
      data: { assignedTo: 'AI', humanTakeoverAt: null },
    });
  });

  it('is a no-op when no conversations qualify', async () => {
    const prisma = {
      conversation: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
      },
    };
    const service = new AutoReengageService(prisma as unknown as PrismaService);
    await service.scan();
    expect(prisma.conversation.updateMany).not.toHaveBeenCalled();
  });
});
