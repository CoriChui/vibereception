/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */

import { ConversationService } from '../conversation.service';
import { AnthropicService } from '../anthropic.service';
import { BookingService } from '../../booking/booking.service';
import { LeadService } from '../../lead/lead.service';
import { EmailService } from '../../email/email.service';
import { InstagramService } from '../../instagram/instagram.service';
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

describe('ConversationService.handleEscalateToHuman', () => {
  it('sets assignedTo=HUMAN and stamps humanTakeoverAt', async () => {
    const conversationId = 'conv-1';
    const updateCalls: any[] = [];
    const prisma = {
      conversation: {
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

    await service.handleEscalateToHuman(conversationId, 'customer complaint about late service');

    expect(updateCalls[0].where).toEqual({ id: conversationId });
    expect(updateCalls[0].data.assignedTo).toBe('HUMAN');
    expect(updateCalls[0].data.humanTakeoverAt).toBeInstanceOf(Date);
  });
});

describe('processInboundMessage routing — assignedTo gate', () => {
  // Reuse the same TEST_SALON/TEST_CONVERSATION shape as conversation-tools.spec
  const SALON_ID = '00000000-0000-4000-8000-000000000001';
  const CONVERSATION_ID = '00000000-0000-4000-8000-000000000010';
  const EXTERNAL_USER_ID = 'ig-user-123';

  const TEST_SALON = {
    id: SALON_ID,
    name: 'Test Salon',
    description: 'A test salon',
    tone: 'friendly',
    timezone: 'America/New_York',
    aiAutoReplyEnabled: true,
    businessHours: {
      monday: { open: true, start: '09:00', end: '17:00' },
    },
    services: [],
    userId: '00000000-0000-4000-8000-000000000099',
  };

  function buildHumanAssignedService() {
    const anthropicGenerate = jest.fn();
    const mockAnthropic = {
      buildSystemPrompt: jest.fn().mockReturnValue({ cacheable: '', dynamic: '' }),
      generateResponse: anthropicGenerate,
      generateResponseStream: jest.fn(),
    };

    const conversation = {
      id: CONVERSATION_ID,
      salonId: SALON_ID,
      externalUserId: EXTERNAL_USER_ID,
      channel: 'INSTAGRAM',
      // CRITICAL: status is ACTIVE; assignedTo is HUMAN.
      // This proves the new gate is keyed on assignedTo, not status.
      status: 'ACTIVE',
      assignedTo: 'HUMAN',
      isSandbox: false,
    };

    const prisma = {
      salon: { findUnique: jest.fn().mockResolvedValue(TEST_SALON) },
      conversation: {
        findFirst: jest.fn().mockResolvedValue(conversation),
        findUnique: jest.fn().mockResolvedValue(conversation),
        create: jest.fn().mockResolvedValue(conversation),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      message: {
        create: jest.fn().mockResolvedValue({ id: 'msg-1' }),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      },
      booking: { findFirst: jest.fn(), findMany: jest.fn() },
      lead: {
        findFirst: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({ id: 'lead-1' }),
        updateMany: jest.fn(),
      },
      customer: { findFirst: jest.fn().mockResolvedValue(null) },
    };

    const bookingService = {
      getCapabilities: jest.fn().mockResolvedValue({
        provider: 'BUILT_IN',
        tier: 'api',
        canCheckAvailability: true,
      }),
    };

    const leadService = {
      findOrCreateLead: jest.fn().mockResolvedValue({ id: 'lead-1' }),
      touchLead: jest.fn(),
    };

    const emailService = { sendHandoffNotificationEmail: jest.fn() };
    const instagramService = { sendMessage: jest.fn() };

    const service = new ConversationService(
      prisma as unknown as PrismaService,
      mockAnthropic as unknown as AnthropicService,
      bookingService as unknown as BookingService,
      leadService as unknown as LeadService,
      emailService as unknown as EmailService,
      instagramService as unknown as InstagramService,
    );

    return { service, anthropicGenerate, prisma };
  }

  it('short-circuits processInboundMessage when conversation.assignedTo === HUMAN (status=ACTIVE)', async () => {
    const { service, anthropicGenerate } = buildHumanAssignedService();

    const result = await service.processInboundMessage({
      salonId: SALON_ID,
      externalUserId: EXTERNAL_USER_ID,
      externalUserName: 'testuser',
      channel: 'INSTAGRAM' as any,
      content: 'hi',
    });

    expect(anthropicGenerate).not.toHaveBeenCalled();
    expect(result.handedOff).toBe(true);
    expect(result.assistantContent).toBeNull();
  });

  it('short-circuits processInboundMessageStream when conversation.assignedTo === HUMAN (status=ACTIVE)', async () => {
    const { service, anthropicGenerate } = buildHumanAssignedService();

    const result = await service.processInboundMessageStream({
      salonId: SALON_ID,
      externalUserId: EXTERNAL_USER_ID,
      externalUserName: 'testuser',
      channel: 'INSTAGRAM' as any,
      content: 'hi',
      onTextDelta: jest.fn(),
      onToolCall: jest.fn(),
    });

    expect(anthropicGenerate).not.toHaveBeenCalled();
    expect(result.handedOff).toBe(true);
  });
});

describe('findAssignedTo', () => {
  it('returns the assignedTo state for an existing conversation', async () => {
    const prisma = {
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ assignedTo: 'HUMAN' }),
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

    const result = await service.findAssignedTo('salon-1', 'ig-user-123', 'INSTAGRAM' as any);

    expect(result).toBe('HUMAN');
  });

  it('returns null when no conversation exists', async () => {
    const prisma = {
      conversation: {
        findFirst: jest.fn().mockResolvedValue(null),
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

    const result = await service.findAssignedTo('salon-1', 'ig-user-123', 'INSTAGRAM' as any);

    expect(result).toBe(null);
  });
});

describe('takeOver / handBackToAi / resolveReview service methods', () => {
  it('takeOver sets assignedTo=HUMAN + humanTakeoverAt', async () => {
    const updates: any[] = [];
    const prisma = {
      conversation: {
        update: jest.fn().mockImplementation((args: any) => {
          updates.push(args);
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
    await service.takeOver('conv-1', 'salon-1');
    expect(updates[0].data.assignedTo).toBe('HUMAN');
    expect(updates[0].data.humanTakeoverAt).toBeInstanceOf(Date);
  });

  it('handBackToAi sets assignedTo=AI + humanTakeoverAt=null', async () => {
    const updates: any[] = [];
    const prisma = {
      conversation: {
        update: jest.fn().mockImplementation((args: any) => {
          updates.push(args);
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
    await service.handBackToAi('conv-1', 'salon-1');
    expect(updates[0].data.assignedTo).toBe('AI');
    expect(updates[0].data.humanTakeoverAt).toBeNull();
  });

  it('resolveReview marks message as resolved with timestamp + resolver id', async () => {
    const updates: any[] = [];
    const prisma = {
      message: {
        update: jest.fn().mockImplementation((args: any) => {
          updates.push(args);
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
    await service.resolveReview('msg-1', 'user-owner-1');
    expect(updates[0]).toEqual({
      where: { id: 'msg-1' },
      data: {
        needsReview: false,
        reviewResolvedAt: expect.any(Date),
        reviewResolvedById: 'user-owner-1',
      },
    });
  });
});

describe('sendManualReply auto-resolve', () => {
  it('auto-resolves all open flags on the conversation when owner sends manual reply', async () => {
    const conversationId = 'conv-1';
    const salonId = 'salon-1';
    const updateManyCalls: any[] = [];

    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue({
          id: conversationId,
          salonId,
          status: 'ACTIVE',
          assignedTo: 'HUMAN',
          externalUserId: 'ig-1',
          channel: 'INSTAGRAM',
        }),
        update: jest.fn().mockResolvedValue({ id: conversationId }),
      },
      message: {
        create: jest.fn().mockResolvedValue({
          id: 'staff-msg-1',
          conversationId,
          content: 'Sorry for delay',
          role: 'ASSISTANT',
          createdAt: new Date(),
        }),
        updateMany: jest.fn().mockImplementation((args: any) => {
          updateManyCalls.push(args);
          return Promise.resolve({ count: 2 });
        }),
      },
      salon: { findUnique: jest.fn().mockResolvedValue({ userId: 'owner-1' }) },
    };

    const instagramService = { sendMessage: jest.fn().mockResolvedValue(undefined) };

    const service = new ConversationService(
      prisma as unknown as PrismaService,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      instagramService as any,
    );

    await service.sendManualReply(conversationId, salonId, 'Hi! Sorry for the delay.');

    expect(updateManyCalls[0]).toEqual({
      where: { conversationId, needsReview: true, reviewResolvedAt: null },
      data: expect.objectContaining({
        needsReview: false,
        reviewResolvedAt: expect.any(Date),
      }),
    });
  });
});

describe('Edge cases', () => {
  it('handleFlagForReview is idempotent — flagging an already-flagged message does not error', async () => {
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

    await service.handleFlagForReview('msg-1', 'reason A');
    await service.handleFlagForReview('msg-1', 'reason B'); // re-flag updates the reason
    expect(updateCalls).toHaveLength(2);
    expect(updateCalls[1].data.reviewReason).toBe('reason B');
  });

  it('handleEscalateToHuman is idempotent — re-escalating updates humanTakeoverAt', async () => {
    const updateCalls: any[] = [];
    const prisma = {
      conversation: {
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

    await service.handleEscalateToHuman('conv-1', 'first complaint');
    const firstTimestamp = updateCalls[0].data.humanTakeoverAt;
    await new Promise((resolve) => setTimeout(resolve, 10));
    await service.handleEscalateToHuman('conv-1', 'second complaint');
    const secondTimestamp = updateCalls[1].data.humanTakeoverAt;

    expect(updateCalls[0].data.assignedTo).toBe('HUMAN');
    expect(updateCalls[1].data.assignedTo).toBe('HUMAN');
    expect(secondTimestamp.getTime()).toBeGreaterThanOrEqual(firstTimestamp.getTime());
  });

  it('resolveReview is idempotent — resolving already-resolved is a Prisma no-op', async () => {
    const prisma = {
      message: {
        update: jest.fn().mockResolvedValue({ id: 'msg-1' }),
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

    await service.resolveReview('msg-1', 'user-1');
    await service.resolveReview('msg-1', 'user-2'); // re-resolve
    expect(prisma.message.update).toHaveBeenCalledTimes(2);
    // The second call overwrites with the new resolver — that's acceptable, not a bug.
  });

  it('findAssignedTo returns null for CLOSED conversations (excluded from filter)', async () => {
    const prisma = {
      conversation: {
        findFirst: jest.fn().mockImplementation((args: any) => {
          // The where filter should be status: { in: ['ACTIVE'] } — CLOSED rows excluded.
          if (args.where.status?.in?.includes('CLOSED')) {
            // Should never happen — the implementation must not include CLOSED.
            return Promise.resolve({ assignedTo: 'AI' });
          }
          return Promise.resolve(null);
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

    const result = await service.findAssignedTo('salon-1', 'ig-user-1', 'INSTAGRAM' as any);
    expect(result).toBeNull();
  });

  it('takeOver is idempotent — calling it on a HUMAN conversation just refreshes humanTakeoverAt', async () => {
    const updateCalls: any[] = [];
    const prisma = {
      conversation: {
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

    await service.takeOver('conv-1', 'salon-1');
    await service.takeOver('conv-1', 'salon-1'); // call again
    expect(updateCalls).toHaveLength(2);
    expect(updateCalls[1].data.assignedTo).toBe('HUMAN');
    expect(updateCalls[1].data.humanTakeoverAt).toBeInstanceOf(Date);
  });

  it('handBackToAi clears humanTakeoverAt to null', async () => {
    const updateCalls: any[] = [];
    const prisma = {
      conversation: {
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

    await service.handBackToAi('conv-1', 'salon-1');
    expect(updateCalls[0].data.assignedTo).toBe('AI');
    expect(updateCalls[0].data.humanTakeoverAt).toBeNull();
  });
});
