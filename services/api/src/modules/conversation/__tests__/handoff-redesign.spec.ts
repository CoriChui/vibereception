/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access */

import { ConversationService } from '../conversation.service';
import { PrismaService } from '../../../prisma/prisma.service';

describe('ConversationService — handoff tool handlers', () => {
  it('flag_for_review marks the most recent USER message as needsReview', async () => {
    const userMessageId = 'msg-user-1';
    const updateCalls: any[] = [];
    const prisma = {
      message: {
        update: jest.fn().mockImplementation((args: any) => {
          updateCalls.push(args);
          return Promise.resolve({ id: args.where.id });
        }),
      },
    };

    const service = new ConversationService(
      prisma as unknown as PrismaService,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await service.handleFlagForReview(userMessageId, 'cannot answer technique question');

    expect(updateCalls[0]).toEqual({
      where: { id: userMessageId },
      data: {
        needsReview: true,
        reviewReason: 'cannot answer technique question',
      },
    });
  });
});
