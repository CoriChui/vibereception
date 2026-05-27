/**
 * End-to-end handoff flow tests.
 *
 * Exercises the FULL conversation lifecycle for the handoff redesign:
 *   - flag_for_review → AI keeps handling the thread, message flagged
 *   - escalate_to_human → conversation flips to HUMAN, AI is bypassed
 *   - sendManualReply (owner) → auto-resolves open flags, customer DM sent
 *   - handBackToAi → AI resumes the thread
 *   - AutoReengageService.scan → flips back to AI after the salon-configured timeout
 *
 * Strategy: NestJS TestingModule with real ConversationService,
 * AnthropicService (mocked SDK), BookingService, BuiltInBookingProvider,
 * AutoReengageService, and PrismaService. External services
 * (Instagram, Email) are stub-mocked.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { ConversationAssignedTo, ConversationChannel, MessageRole } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConversationService } from '../conversation.service';
import { AnthropicService } from '../anthropic.service';
import { AiLoggerService } from '../ai-logger.service';
import { AutoReengageService } from '../auto-reengage.service';
import { BookingService } from '../../booking/booking.service';
import { BookingProviderRegistry } from '../../booking/providers/booking-provider.registry';
import { StaffService } from '../../staff/staff.service';
import { BuiltInBookingProvider } from '../../booking/providers/built-in.provider';
import { LeadService } from '../../lead/lead.service';
import { InstagramService } from '../../instagram/instagram.service';
import { EmailService } from '../../email/email.service';

// ── Mock the Anthropic SDK ─────────────────────────────────────────────

const mockAnthropicCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      messages: {
        create: mockAnthropicCreate,
        stream: jest.fn(),
      },
    })),
  };
});

// ── Test helpers ───────────────────────────────────────────────────────

const TEST_PREFIX = 'test-e2e-handoff';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

const createdIds = {
  users: [] as string[],
  salons: [] as string[],
  subscriptions: [] as string[],
};

function trackId(table: keyof typeof createdIds, id: string) {
  createdIds[table].push(id);
  return id;
}

let prisma: PrismaService;

const defaultBusinessHours = {
  monday: { open: true, start: '09:00', end: '17:00' },
  tuesday: { open: true, start: '09:00', end: '17:00' },
  wednesday: { open: true, start: '09:00', end: '17:00' },
  thursday: { open: true, start: '09:00', end: '17:00' },
  friday: { open: true, start: '09:00', end: '17:00' },
  saturday: { open: false, start: '09:00', end: '17:00' },
  sunday: { open: false, start: '09:00', end: '17:00' },
};

async function createTestSalon(opts?: {
  withSubscription?: boolean;
  aiReengageMinutes?: number;
  aiAutoReplyEnabled?: boolean;
  timezone?: string;
}) {
  const userId = trackId('users', testId());
  const salonId = trackId('salons', testId());

  await prisma.user.create({
    data: {
      id: userId,
      email: `${userId}@test.local`,
      name: 'Test User',
    },
  });

  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'Test Salon E2E Handoff',
      description: 'A test salon for e2e handoff tests',
      tone: 'friendly',
      userId,
      timezone: opts?.timezone ?? 'America/New_York',
      businessHours: defaultBusinessHours,
      activeBookingProvider: 'BUILT_IN',
      aiAutoReplyEnabled: opts?.aiAutoReplyEnabled ?? true,
      aiReengageMinutes: opts?.aiReengageMinutes ?? 60,
    },
  });

  if (opts?.withSubscription !== false) {
    const subscriptionId = trackId('subscriptions', testId());
    await prisma.subscription.create({
      data: {
        id: subscriptionId,
        userId,
        stripeSubscriptionId: `sub_${subscriptionId}`,
        stripePriceId: 'price_test',
        status: 'active',
        currentPeriodStart: new Date('2026-01-01'),
        currentPeriodEnd: new Date('2026-12-31'),
      },
    });
  }

  return { userId, salonId };
}

/** Seed a conversation in HUMAN-assigned state with an optional humanTakeoverAt. */
async function seedHumanConversation(
  salonId: string,
  opts: { externalUserId: string; humanTakeoverAt?: Date | null },
) {
  const conversationId = testId();
  await prisma.conversation.create({
    data: {
      id: conversationId,
      salonId,
      externalUserId: opts.externalUserId,
      channel: ConversationChannel.INSTAGRAM,
      status: 'ACTIVE',
      assignedTo: ConversationAssignedTo.HUMAN,
      humanTakeoverAt: opts.humanTakeoverAt ?? new Date(),
      isSandbox: false,
    },
  });
  return conversationId;
}

/** Build a mock Anthropic response with a tool_use content block. */
function buildToolUseResponse(
  toolName: string,
  input: Record<string, unknown>,
  toolId = `toolu_${randomUUID()}`,
) {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [{ type: 'tool_use', id: toolId, name: toolName, input }],
    stop_reason: 'tool_use',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

/** Build a mock Anthropic text response (final reply). */
function buildTextResponse(text: string) {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 30 },
  };
}

/** Build a mock Anthropic empty response (e.g. after handoff). */
function buildEmptyResponse() {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [],
    stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 0 },
  };
}

async function cleanupTestData() {
  for (const salonId of createdIds.salons) {
    await prisma.message.deleteMany({ where: { conversation: { salonId } } });
    await prisma.booking.deleteMany({ where: { salonId } });
    await prisma.customer.deleteMany({ where: { salonId } });
    await prisma.conversation.deleteMany({ where: { salonId } });
    await prisma.lead.deleteMany({ where: { salonId } });
    await prisma.salonService.deleteMany({ where: { salonId } });
  }
  if (createdIds.subscriptions.length) {
    await prisma.subscription.deleteMany({ where: { id: { in: createdIds.subscriptions } } });
  }
  if (createdIds.salons.length) {
    await prisma.salon.deleteMany({ where: { id: { in: createdIds.salons } } });
  }
  if (createdIds.users.length) {
    await prisma.user.deleteMany({ where: { id: { in: createdIds.users } } });
  }

  for (const key of Object.keys(createdIds) as (keyof typeof createdIds)[]) {
    createdIds[key] = [];
  }
}

// ── Test suite ─────────────────────────────────────────────────────────

describe('E2E Handoff Flows (full pipeline)', () => {
  let moduleRef: TestingModule;
  let conversationService: ConversationService;
  let autoReengageService: AutoReengageService;
  let mockInstagramService: { sendMessage: jest.Mock };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    const mockConfigService = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === 'anthropic.apiKey') return 'sk-ant-test-fake-key';
        if (key === 'booking') {
          return {
            enabledProviders: [
              'BUILT_IN',
              'CALENDLY',
              'GOOGLE_CALENDAR',
              'SQUARE',
              'APPLE_CALENDAR',
            ],
          };
        }
        return '';
      }),
    };

    mockInstagramService = {
      sendMessage: jest.fn().mockResolvedValue(undefined),
    };
    const mockEmailService = {
      sendHandoffNotificationEmail: jest.fn().mockResolvedValue(undefined),
    };

    moduleRef = await Test.createTestingModule({
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: InstagramService, useValue: mockInstagramService },
        { provide: EmailService, useValue: mockEmailService },
        AiLoggerService,
        AnthropicService,
        BookingProviderRegistry,
        BuiltInBookingProvider,
        BookingService,
        LeadService,
        ConversationService,
        StaffService,
        AutoReengageService,
      ],
    }).compile();

    await moduleRef.init();

    conversationService = moduleRef.get(ConversationService);
    autoReengageService = moduleRef.get(AutoReengageService);
  }, 30_000);

  beforeEach(() => {
    mockAnthropicCreate.mockReset();
    mockInstagramService.sendMessage.mockClear();
  });

  afterEach(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    await cleanupTestData();
    await prisma.$disconnect();
    await moduleRef.close();
  }, 15_000);

  // ════════════════════════════════════════════════════════════════════
  // Scenario 1: flag_for_review keeps AI handling future messages
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 1: flag_for_review + AI continues', () => {
    it('flags the user message but keeps the conversation assigned to AI; next inbound is processed by AI', async () => {
      const { salonId } = await createTestSalon();
      const externalUserId = `ig-${testId()}`;

      // First turn — AI flags for review then returns the customer reply.
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('flag_for_review', {
          reason: 'no technique data',
          customer_reply: 'We do classic & fade — want to book?',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(
        buildTextResponse('We do classic & fade — want to book?'),
      );

      const result1 = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        externalUserName: 'jane',
        channel: ConversationChannel.INSTAGRAM,
        content: 'what techniques do you use for men’s cuts?',
        isSandbox: false,
      });

      expect(result1.handedOff).toBe(false);
      expect(result1.assistantContent).toContain('classic & fade');

      // Assert: the user message is flagged
      const userMsg1 = await prisma.message.findUnique({
        where: { id: result1.userMessageId },
      });
      expect(userMsg1?.needsReview).toBe(true);
      expect(userMsg1?.reviewReason).toBe('no technique data');

      // Assert: conversation stays in AI hands
      const conv1 = await prisma.conversation.findUnique({
        where: { id: result1.conversationId },
      });
      expect(conv1?.assignedTo).toBe(ConversationAssignedTo.AI);
      expect(conv1?.humanTakeoverAt).toBeNull();

      // Assert: assistant message saved with the customer_reply text
      const assistantMsg1 = await prisma.message.findUnique({
        where: { id: result1.assistantMessageId! },
      });
      expect(assistantMsg1?.role).toBe(MessageRole.ASSISTANT);
      expect(assistantMsg1?.content).toContain('classic & fade');

      // Second turn — AI responds normally with text
      mockAnthropicCreate.mockResolvedValueOnce(
        buildTextResponse('Booked! See you tomorrow at 3pm.'),
      );

      const result2 = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'yes, tomorrow at 3pm',
        isSandbox: false,
      });

      expect(result2.handedOff).toBe(false);
      expect(result2.assistantContent).toContain('Booked!');
      // Same conversation thread
      expect(result2.conversationId).toBe(result1.conversationId);

      // The second user message must NOT carry the flag from the first turn
      const userMsg2 = await prisma.message.findUnique({
        where: { id: result2.userMessageId },
      });
      expect(userMsg2?.needsReview).toBe(false);

      // The original message stays flagged (open flag — owner hasn't resolved it)
      const userMsg1Refetched = await prisma.message.findUnique({
        where: { id: result1.userMessageId },
      });
      expect(userMsg1Refetched?.needsReview).toBe(true);
      expect(userMsg1Refetched?.reviewResolvedAt).toBeNull();
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 2: escalate → silent → manual reply auto-resolves flags
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 2: escalate → silent → manual reply auto-resolves', () => {
    it('flips to HUMAN, owner manual reply auto-resolves flags, future inbound bypasses AI', async () => {
      const { salonId } = await createTestSalon();
      const externalUserId = `ig-${testId()}`;

      // Seed the conversation directly with one pre-existing flagged USER message
      const conversationId = testId();
      await prisma.conversation.create({
        data: {
          id: conversationId,
          salonId,
          externalUserId,
          channel: ConversationChannel.INSTAGRAM,
          status: 'ACTIVE',
          assignedTo: ConversationAssignedTo.AI,
          isSandbox: false,
        },
      });
      const preflaggedMessageId = testId();
      await prisma.message.create({
        data: {
          id: preflaggedMessageId,
          conversationId,
          content: 'first odd question',
          role: MessageRole.USER,
          needsReview: true,
          reviewReason: 'unknown technique',
        },
      });
      await prisma.message.create({
        data: {
          conversationId,
          content: 'I will check with a stylist on that.',
          role: MessageRole.ASSISTANT,
        },
      });

      // Inbound message triggers AI → escalate_to_human
      const handoffReply = "I'll have a team member follow up";
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('escalate_to_human', {
          reason: 'customer angry',
          customer_reply: handoffReply,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(buildEmptyResponse());

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'this is taking forever',
        isSandbox: false,
      });

      expect(result.handedOff).toBe(true);
      expect(result.conversationId).toBe(conversationId);

      // Assert: conversation flipped to HUMAN with timestamp
      const convAfterEscalate = await prisma.conversation.findUnique({
        where: { id: conversationId },
      });
      expect(convAfterEscalate?.assignedTo).toBe(ConversationAssignedTo.HUMAN);
      expect(convAfterEscalate?.humanTakeoverAt).toBeInstanceOf(Date);

      // Assert: customer_reply saved as ASSISTANT message
      const assistantMsg = await prisma.message.findUnique({
        where: { id: result.assistantMessageId! },
      });
      expect(assistantMsg?.content).toBe(handoffReply);

      // Pre-existing flag is still open (owner hasn't replied yet)
      const flagBefore = await prisma.message.findUnique({
        where: { id: preflaggedMessageId },
      });
      expect(flagBefore?.needsReview).toBe(true);
      expect(flagBefore?.reviewResolvedAt).toBeNull();

      // Owner sends a manual reply
      await conversationService.sendManualReply(conversationId, salonId, 'Hi, sorry for the delay');

      // Assert: all open flags on this conversation are now resolved
      const flagAfter = await prisma.message.findUnique({
        where: { id: preflaggedMessageId },
      });
      expect(flagAfter?.needsReview).toBe(false);
      expect(flagAfter?.reviewResolvedAt).toBeInstanceOf(Date);

      // Assert: an ASSISTANT message with the owner's text exists
      const ownerReply = await prisma.message.findFirst({
        where: {
          conversationId,
          role: MessageRole.ASSISTANT,
          content: 'Hi, sorry for the delay',
        },
      });
      expect(ownerReply).toBeTruthy();

      // Assert: Instagram DM was attempted with the owner's text
      expect(mockInstagramService.sendMessage).toHaveBeenCalledWith(
        salonId,
        externalUserId,
        'Hi, sorry for the delay',
      );

      // Future inbound message must bypass AI entirely (conversation is HUMAN)
      mockAnthropicCreate.mockClear();
      const result3 = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'thanks',
        isSandbox: false,
      });
      expect(result3.handedOff).toBe(true);
      expect(result3.assistantContent).toBeNull();
      expect(mockAnthropicCreate).not.toHaveBeenCalled();
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 3: handBackToAi resumes AI handling
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 3: handBackToAi resumes AI', () => {
    it('flips assignedTo back to AI, clears humanTakeoverAt, and AI processes the next inbound', async () => {
      const { salonId } = await createTestSalon();
      const externalUserId = `ig-${testId()}`;
      const conversationId = await seedHumanConversation(salonId, {
        externalUserId,
        humanTakeoverAt: new Date(),
      });

      await conversationService.handBackToAi(conversationId, salonId);

      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
      });
      expect(conv?.assignedTo).toBe(ConversationAssignedTo.AI);
      expect(conv?.humanTakeoverAt).toBeNull();

      // AI processes the next message normally
      mockAnthropicCreate.mockResolvedValueOnce(buildTextResponse('Sure, how can I help you?'));

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'hello again',
        isSandbox: false,
      });

      expect(result.handedOff).toBe(false);
      expect(result.assistantContent).toBe('Sure, how can I help you?');
      expect(mockAnthropicCreate).toHaveBeenCalledTimes(1);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 4: AutoReengageService.scan flips back to AI after timeout
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 4: AutoReengageService.scan', () => {
    it('flips a stale HUMAN conversation back to AI after the salon-configured timeout', async () => {
      const { salonId } = await createTestSalon({ aiReengageMinutes: 60 });
      const externalUserId = `ig-${testId()}`;

      const ninetyMinAgo = new Date(Date.now() - 90 * 60 * 1000);
      const conversationId = await seedHumanConversation(salonId, {
        externalUserId,
        humanTakeoverAt: ninetyMinAgo,
      });

      await autoReengageService.scan();

      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
      });
      expect(conv?.assignedTo).toBe(ConversationAssignedTo.AI);
      expect(conv?.humanTakeoverAt).toBeNull();
    });

    it('does NOT flip a fresh HUMAN conversation that is still within the timeout', async () => {
      const { salonId } = await createTestSalon({ aiReengageMinutes: 60 });
      const externalUserId = `ig-${testId()}`;

      const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000);
      const conversationId = await seedHumanConversation(salonId, {
        externalUserId,
        humanTakeoverAt: thirtyMinAgo,
      });

      await autoReengageService.scan();

      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
      });
      expect(conv?.assignedTo).toBe(ConversationAssignedTo.HUMAN);
      expect(conv?.humanTakeoverAt?.getTime()).toBe(thirtyMinAgo.getTime());
    });

    it('does NOT flip when the salon disables auto-reengage (aiReengageMinutes=0)', async () => {
      const { salonId } = await createTestSalon({ aiReengageMinutes: 0 });
      const externalUserId = `ig-${testId()}`;

      const longAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const conversationId = await seedHumanConversation(salonId, {
        externalUserId,
        humanTakeoverAt: longAgo,
      });

      await autoReengageService.scan();

      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
      });
      expect(conv?.assignedTo).toBe(ConversationAssignedTo.HUMAN);
      expect(conv?.humanTakeoverAt?.getTime()).toBe(longAgo.getTime());
    });
  });
});
