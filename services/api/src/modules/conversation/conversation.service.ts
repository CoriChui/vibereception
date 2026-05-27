import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  ConversationAssignedTo,
  ConversationChannel,
  ConversationStatus,
  LeadStatus,
  Message,
  MessageRole,
  Prisma,
} from '@prisma/client';
import { ErrorCodes, LeadStatus as LeadStatusEnum } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BookingService } from '../booking/booking.service.js';
import { EmailService } from '../email/email.service.js';
import { InstagramService } from '../instagram/instagram.service.js';
import { LeadService } from '../lead/lead.service.js';
import {
  AnthropicService,
  BOOKING_TOOLS_READ,
  BOOKING_TOOLS_WRITE,
  HANDOFF_TOOLS,
} from './anthropic.service.js';
import { DateTime } from 'luxon';

const conversationWithMessagesInclude = {
  messages: {
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

type ConversationWithMessages = Prisma.ConversationGetPayload<{
  include: typeof conversationWithMessagesInclude;
}>;

/** The holding DM sent to the customer when the AI escalates to a human. */
const HANDOFF_HOLDING_MESSAGE = 'Thanks for your patience! A team member will be with you shortly.';

/**
 * Phrases that signal the customer doesn't care which staff member books them.
 * Used as a server-side backstop for the ASK_CUSTOMER policy — once the
 * customer says any of these, the AI is allowed to book without a staff id.
 */
const NO_PREFERENCE_PATTERN =
  /\b(anyone|any (?:stylist|one|staff|person|tech)|doesn'?t matter|no preference|whoever|don'?t care|don'?t mind|whatever|indifferent)\b/i;

/**
 * Server-side enforcement for ASK_CUSTOMER policy.
 *
 * When the salon has staffAssignmentPolicy=ASK_CUSTOMER and at least two
 * qualified staff for the requested service, the AI must ask the customer
 * which stylist they prefer before calling book_appointment. Prompt-level
 * instructions aren't reliable in all conversational patterns (Claude
 * sometimes prioritises perceived user intent to book). This guard returns
 * a structured tool-result that forces the AI to reply with a question on
 * this turn and try again on the next.
 *
 * Returns null when booking may proceed. Returns a tool-result string when
 * the AI must ask first — the caller returns this directly from the
 * book_appointment handler.
 */
export function enforceAskCustomerPolicy(params: {
  policy: 'ASK_CUSTOMER' | 'LEAVE_UNASSIGNED' | 'AUTO_LEAST_BOOKED' | null | undefined;
  staffMemberId: string | null | undefined;
  qualifiedStaff: Array<{ id: string; name: string }>;
  conversationHistory: Pick<Message, 'role' | 'content'>[];
}): string | null {
  if (params.policy !== 'ASK_CUSTOMER') return null;
  if (params.qualifiedStaff.length < 2) return null;

  // Accept either "no preference" in user messages OR a direct mention of
  // a qualified stylist's name as the "staff signal" required by the
  // ASK_CUSTOMER policy. If signal is present, booking can proceed.
  const userMessages = params.conversationHistory.filter((m) => m.role === MessageRole.USER);
  const userSaidNoPreference = userMessages.some((m) => NO_PREFERENCE_PATTERN.test(m.content));
  const userNamedQualifiedStaff = params.qualifiedStaff.some((s) => {
    const bare = s.name.replace(/^TEST_/, '');
    return userMessages.some(
      (m) =>
        new RegExp(`\\b${s.name}\\b`, 'i').test(m.content) ||
        new RegExp(`\\b${bare}\\b`, 'i').test(m.content),
    );
  });

  if (userNamedQualifiedStaff) return null;
  if (userSaidNoPreference) return null;

  // No signal. Block the booking regardless of whether the AI set a
  // staff_member_id — the customer hasn't chosen.
  return JSON.stringify({
    type: 'ask_staff_first',
    message:
      "Under this salon's ASK_CUSTOMER policy, you must ask the customer which stylist they prefer BEFORE booking. Do not call book_appointment this turn — even if you set a staff_member_id, the customer has not yet chosen. Reply with a plain-text question listing the qualified stylists below, then stop and wait for their reply.",
    qualifiedStaff: params.qualifiedStaff.map((s) => s.name),
  });
}

const salonWithActiveServicesInclude = {
  services: {
    where: { isActive: true },
  },
  staffMembers: {
    where: { isActive: true },
    include: {
      serviceAssignments: { include: { salonService: true } },
    },
    orderBy: { name: 'asc' as const },
  },
} as const;

interface ProcessInboundMessageParams {
  salonId: string;
  externalUserId: string;
  externalUserName?: string;
  channel: ConversationChannel;
  content: string;
  externalMessageId?: string;
  /**
   * Sandbox mode: when true, the conversation + any bookings created by the
   * AI are flagged `isSandbox: true`. Used by the Playground feature so test
   * messages don't pollute real metrics or the customer-facing dashboard.
   * When true the caller is also responsible for NOT invoking the outbound
   * Instagram sendMessage afterwards — sandbox conversations don't exist on
   * Instagram's side.
   */
  isSandbox?: boolean;
}

interface ProcessInboundMessageResult {
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string | null;
  assistantContent: string | null;
  handedOff?: boolean;
}

interface ProcessInboundMessageStreamParams extends ProcessInboundMessageParams {
  onTextDelta: (text: string) => void;
  onToolCall?: (name: string) => void;
}

interface ProcessInboundMessageStreamResult {
  conversationId: string;
  assistantMessage: string;
  handedOff: boolean;
}

interface FindConversationsBySalonParams {
  status?: ConversationStatus;
  search?: string;
  limit: number;
  offset: number;
}

interface FindConversationsBySalonResult {
  conversations: ConversationWithMessages[];
  total: number;
}

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly anthropic: AnthropicService,
    private readonly bookingService: BookingService,
    private readonly leadService: LeadService,
    private readonly emailService: EmailService,
    @Inject(forwardRef(() => InstagramService))
    private readonly instagramService: InstagramService,
  ) {}

  async processInboundMessage(
    params: ProcessInboundMessageParams,
  ): Promise<ProcessInboundMessageResult> {
    const {
      salonId,
      externalUserId,
      externalUserName,
      channel,
      content,
      externalMessageId,
      isSandbox = false,
    } = params;

    // 1. Load salon with active services
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      include: salonWithActiveServicesInclude,
    });

    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.SALON_NOT_FOUND, message: 'Salon not found' }],
      });
    }

    // 2. Find existing active or handoff conversation or create new one.
    //    For sandbox calls, new conversations are created with isSandbox=true
    //    so they (and any downstream bookings/leads created off them) stay
    //    out of the real dashboard.
    const conversation = await this.findOrCreateConversation(
      salonId,
      externalUserId,
      externalUserName,
      channel,
      isSandbox,
    );

    // 3. Auto-create or update lead (errors must not break conversation).
    // Populate conversationId so the Leads dashboard can deep-link into the
    // thread. Non-sandbox only: sandbox conversations shouldn't surface on
    // the real Leads list, but they do share the same dedup tuple so we
    // keep the conversationId consistent for both paths.
    try {
      await this.leadService.findOrCreateLead({
        salonId,
        externalUserId,
        externalUserName,
        channel,
        conversationId: conversation.id,
      });
    } catch (err) {
      this.logger.error('Failed to find or create lead', err);
    }

    // 4. Save the user message
    const userMessage = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        content,
        role: MessageRole.USER,
        ...(externalMessageId !== undefined && { externalMessageId }),
      },
    });

    // 4a. If conversation is assigned to a human owner, queue the message for the owner and skip AI
    if (conversation.assignedTo === 'HUMAN') {
      this.logger.log(
        `Conversation ${conversation.id} assignedTo=HUMAN — message queued for owner, skipping AI`,
      );
      return {
        conversationId: conversation.id,
        userMessageId: userMessage.id,
        assistantMessageId: null,
        assistantContent: null,
        handedOff: true,
      };
    }

    // 4b. AI auto-reply gate: skip Claude if the salon has auto-reply disabled.
    //     Sandbox (Playground) conversations always get AI — the toggle only
    //     gates real Instagram DM replies. The message is already saved above,
    //     so it appears in the Conversations dashboard even without AI.
    if (!isSandbox && !salon.aiAutoReplyEnabled) {
      this.logger.log(`AI auto-reply disabled for salon ${salonId} — message saved, skipping AI`);
      return {
        conversationId: conversation.id,
        userMessageId: userMessage.id,
        assistantMessageId: null,
        assistantContent: null,
        handedOff: false,
      };
    }

    // 5. Load full conversation history for LLM context
    const history = await this.prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
    });

    // 6. Fetch booking capabilities for the active provider
    //    (every salon has an activeBookingProvider — defaults to BUILT_IN)
    const bookingCapabilities = await this.bookingService
      .getCapabilities(salonId)
      .catch(() => null);
    const hasBooking = bookingCapabilities?.canCheckAvailability ?? false;
    const bookingTier = bookingCapabilities?.tier ?? 'manual';

    // 6b. Check subscription status — write tools (book/cancel/reschedule)
    //     are gated behind an active subscription. Sandbox bypasses the gate.
    const hasActiveSubscription =
      isSandbox ||
      (await this.prisma.subscription
        .findFirst({
          where: {
            userId: salon.userId,
            status: { in: ['trialing', 'active'] },
            OR: [{ trialEnd: null }, { trialEnd: { gte: new Date() } }],
          },
          select: { id: true },
        })
        .then((s) => !!s));

    // 7. Build system prompt with booking tier + staff + customer context
    const [{ staffMembers, staffLeastBookedSuggestion }, customerContext] = await Promise.all([
      this.buildStaffContext(salon),
      this.buildCustomerContext(salonId, externalUserId, isSandbox),
    ]);
    const systemPrompt = this.anthropic.buildSystemPrompt(
      {
        name: salon.name,
        description: salon.description,
        tone: salon.tone,
        businessHours: salon.businessHours,
        timezone: salon.timezone,
        services: salon.services.map((svc) => ({
          name: svc.name,
          description: svc.description,
          price: svc.price.toString(),
          durationMinutes: svc.durationMinutes,
        })),
        staffMembers,
        staffAssignmentPolicy: salon.staffAssignmentPolicy,
        staffLeastBookedSuggestion,
        customerContext,
      },
      { hasBooking, bookingTier, hasActiveSubscription },
    );

    // 8. Filter history to user/assistant messages only and map to AnthropicService format.
    //    For link-tier providers, redact booking URLs from previous assistant
    //    messages so the AI can't recycle a one-time link. Without this,
    //    Claude pattern-matches on the visible URL and skips calling
    //    book_appointment — even with explicit "NEVER reuse" instructions.
    const redactBookingLinks = bookingTier === 'link';
    const llmMessages = history
      .filter((msg) => msg.role === MessageRole.USER || msg.role === MessageRole.ASSISTANT)
      .map((msg) => ({
        role: msg.role === MessageRole.USER ? ('user' as const) : ('assistant' as const),
        content:
          redactBookingLinks && msg.role === MessageRole.ASSISTANT
            ? msg.content.replace(
                /https?:\/\/[^\s]+/g,
                '[link expired — call book_appointment for a fresh one]',
              )
            : msg.content,
      }));

    // 9. Build tools list — read-only booking tools always included when the
    //    provider supports them; write tools gated by hasActiveSubscription.
    const tools = hasBooking
      ? [
          ...HANDOFF_TOOLS,
          ...BOOKING_TOOLS_READ,
          ...(hasActiveSubscription ? BOOKING_TOOLS_WRITE : []),
        ]
      : [...HANDOFF_TOOLS];

    // 10. Track whether a handoff was triggered during tool execution
    let handoffTriggered = false;
    let handoffMessage: string | null = null;

    // Parse a datetime string from the AI. If no timezone offset is present,
    // interpret it in the salon's timezone (the AI is instructed to include
    // offsets, but this is a safety net).
    // Format a UTC Date as a local time string in the salon's timezone
    // so the AI can read times directly without timezone math.
    const formatForAi = (date: Date): string => {
      const local = date.toLocaleString('sv-SE', { timeZone: salon.timezone }).replace(' ', 'T');
      // Compute offset: difference between UTC and local representation
      const utcMs = date.getTime();
      const localDate = new Date(local + 'Z'); // parse local as if UTC
      const offsetMs = utcMs - localDate.getTime();
      const offsetMin = offsetMs / 60_000;
      const sign = offsetMin <= 0 ? '+' : '-';
      const absMin = Math.abs(offsetMin);
      const oh = String(Math.floor(absMin / 60)).padStart(2, '0');
      const om = String(absMin % 60).padStart(2, '0');
      return `${local}${sign}${oh}:${om}`;
    };

    const parseToolDate = (raw: string): Date => {
      if (/[Zz]$/.test(raw) || /[+-]\d{2}:\d{2}$/.test(raw)) {
        return new Date(raw);
      }
      // Naive datetime — interpret in salon timezone
      return DateTime.fromISO(raw, { zone: salon.timezone }).toJSDate();
    };

    // 11. Build tool call handler — dispatches through BookingService
    //     regardless of which provider is active
    const onToolCall = async (name: string, input: Record<string, unknown>): Promise<string> => {
      if (name === 'flag_for_review') {
        const reason = (input.reason as string | undefined) ?? 'AI flagged for review';
        const customerReply = (input.customer_reply as string | undefined) ?? '';
        try {
          await this.handleFlagForReview(userMessage.id, reason);
        } catch (err) {
          this.logger.error('handleFlagForReview failed during tool call', err);
        }
        return JSON.stringify({ customer_reply: customerReply });
      }

      if (name === 'escalate_to_human') {
        const reason = (input.reason as string | undefined) ?? 'AI escalated to human';
        const customerReply =
          (input.customer_reply as string | undefined) ?? HANDOFF_HOLDING_MESSAGE;
        try {
          await this.handleEscalateToHuman(conversation.id, reason);
          handoffTriggered = true;
          handoffMessage = customerReply;
        } catch (err) {
          this.logger.error('handleEscalateToHuman failed during tool call', err);
        }
        return JSON.stringify({ customer_reply: customerReply });
      }

      if (name === 'request_handoff') {
        const reason = (input.reason as string | undefined) ?? 'No reason provided';
        handoffMessage = (input.message as string | undefined) ?? HANDOFF_HOLDING_MESSAGE;
        try {
          await this.triggerHandoff(conversation.id, salonId, reason, handoffMessage ?? undefined);
          handoffTriggered = true;
        } catch (err) {
          this.logger.error('triggerHandoff failed during tool call', err);
        }
        return JSON.stringify({
          success: true,
          message: 'Handoff triggered. Staff will follow up.',
        });
      }

      if (name === 'check_availability') {
        try {
          // Resolve service name to serviceId so availability uses the correct
          // slot duration (e.g. 60 min for Hair dying) instead of the default 30 min.
          const serviceName = input.service_name as string | undefined;
          const service = serviceName
            ? salon.services.find((s) => s.name.toLowerCase() === serviceName.toLowerCase())
            : undefined;
          // When the AI passes a staff_member_id, narrow slots to that
          // stylist's schedule (weekly hours ∩ salon hours, minus time off).
          const staffMemberId = input.staff_member_id as string | undefined;
          const slots = await this.bookingService.listAvailability(
            salonId,
            {
              start: parseToolDate(input.start_time as string),
              end: parseToolDate(input.end_time as string),
            },
            service?.id,
            { includeSandbox: isSandbox, staffMemberId },
          );
          return JSON.stringify({
            slots: slots.slice(0, 20).map((s) => ({
              start: formatForAi(s.start),
              end: formatForAi(s.end),
            })),
            count: slots.length,
          });
        } catch (err) {
          this.logger.error('check_availability failed', err);
          return JSON.stringify({
            error: 'Could not check availability',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'book_appointment') {
        try {
          const serviceName = input.service_name as string;
          // Match the requested service against the salon's catalog by name
          const service = salon.services.find(
            (s) => s.name.toLowerCase() === serviceName.toLowerCase(),
          );

          // Server-side backstop for ASK_CUSTOMER policy (AI prompt-adherence
          // is fragile when user intent reads as an immediate book request).
          const qualifiedStaff = staffMembers.filter((s) =>
            service ? s.services.includes(service.name) : s.services.length > 0,
          );
          const askFirst = enforceAskCustomerPolicy({
            policy: salon.staffAssignmentPolicy,
            staffMemberId: input.staff_member_id as string | undefined,
            qualifiedStaff,
            conversationHistory: history,
          });
          if (askFirst) return askFirst;

          const result = await this.bookingService.createBookingOrLink(salonId, {
            serviceId: service?.id,
            serviceName,
            durationMinutes: (input.duration_minutes as number) ?? service?.durationMinutes ?? 60,
            startTime: parseToolDate(input.start_time as string),
            customerName: input.customer_name as string | undefined,
            customerEmail: input.customer_email as string | undefined,
            customerInstagramId: externalUserId,
            conversationId: conversation.id,
            notes: input.notes as string | undefined,
            staffMemberId: (input.staff_member_id as string | undefined) ?? null,
            isSandbox,
            externalUserId,
            channel,
          });

          // Fire-and-forget booking notification email
          if ((result as Record<string, unknown>).type === 'booking') {
            void this.sendBookingNotificationEmail(
              salonId,
              serviceName,
              parseToolDate(input.start_time as string),
              (input.duration_minutes as number) ?? service?.durationMinutes ?? 60,
              (input.customer_name as string) ?? conversation.externalUserName ?? null,
              (result as Record<string, unknown>).staffMemberName as string | undefined,
              isSandbox,
            ).catch((err) => this.logger.error('Failed to send booking notification email', err));
          }

          return JSON.stringify(result);
        } catch (err) {
          this.logger.error('book_appointment failed', err);
          if (
            err instanceof Error &&
            JSON.stringify(
              (err as unknown as Record<string, unknown>).response ?? err.message,
            ).includes('subscription')
          ) {
            return JSON.stringify({
              error: 'Online booking is temporarily unavailable. A team member can help.',
            });
          }
          return JSON.stringify({
            error: 'Could not create booking',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'cancel_appointment') {
        try {
          const serviceName = input.service_name as string;
          const startTime = parseToolDate(input.start_time as string);
          const booking = await this.prisma.booking.findFirst({
            where: {
              salonId,
              deletedAt: null,
              isSandbox,
              serviceName: { equals: serviceName, mode: 'insensitive' },
              startTime: {
                gte: new Date(startTime.getTime() - 60_000),
                lte: new Date(startTime.getTime() + 60_000),
              },
              status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
            },
          });
          if (!booking) {
            return JSON.stringify({ error: 'Booking not found' });
          }
          await this.bookingService.cancelBooking(
            salonId,
            { kind: 'internal', id: booking.id },
            { skipSubscriptionCheck: isSandbox },
          );
          return JSON.stringify({
            success: true,
            cancelled: serviceName,
            startTime: formatForAi(startTime),
          });
        } catch (err) {
          this.logger.error('cancel_appointment failed', err);
          if (
            err instanceof Error &&
            JSON.stringify(
              (err as unknown as Record<string, unknown>).response ?? err.message,
            ).includes('subscription')
          ) {
            return JSON.stringify({
              error: 'Online booking is temporarily unavailable. A team member can help.',
            });
          }
          return JSON.stringify({
            error: 'Could not cancel booking',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'reschedule_appointment') {
        try {
          const serviceName = input.service_name as string;
          const currentStartTime = parseToolDate(input.current_start_time as string);
          const newStartTime = parseToolDate(input.new_start_time as string);
          const booking = await this.prisma.booking.findFirst({
            where: {
              salonId,
              deletedAt: null,
              isSandbox,
              serviceName: { equals: serviceName, mode: 'insensitive' },
              startTime: {
                gte: new Date(currentStartTime.getTime() - 60_000),
                lte: new Date(currentStartTime.getTime() + 60_000),
              },
              status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
            },
          });
          if (!booking) {
            return JSON.stringify({ error: 'Booking not found' });
          }
          await this.bookingService.rescheduleBooking(
            salonId,
            { kind: 'internal', id: booking.id },
            { newStartTime },
            { skipSubscriptionCheck: isSandbox },
          );
          return JSON.stringify({
            success: true,
            rescheduled: serviceName,
            newStartTime: formatForAi(newStartTime),
          });
        } catch (err) {
          this.logger.error('reschedule_appointment failed', err);
          if (
            err instanceof Error &&
            JSON.stringify(
              (err as unknown as Record<string, unknown>).response ?? err.message,
            ).includes('subscription')
          ) {
            return JSON.stringify({
              error: 'Online booking is temporarily unavailable. A team member can help.',
            });
          }
          return JSON.stringify({
            error: 'Could not reschedule booking',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'list_customer_bookings') {
        try {
          const bookings = await this.prisma.booking.findMany({
            where: {
              salonId,
              deletedAt: null,
              isSandbox,
              customer: { instagramId: externalUserId },
              status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
              startTime: { gt: new Date() },
            },
            orderBy: { startTime: 'asc' },
            take: 20,
          });
          return JSON.stringify({
            bookings: bookings.map((b) => ({
              serviceName: b.serviceName,
              date: formatForAi(b.startTime),
              durationMinutes: b.durationMinutes,
              status: b.status,
            })),
          });
        } catch (err) {
          this.logger.error('list_customer_bookings failed', err);
          return JSON.stringify({
            error: 'Could not look up bookings',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'list_services') {
        return JSON.stringify({
          services: salon.services.map((s) => ({
            name: s.name,
            price: s.price.toString(),
            durationMinutes: s.durationMinutes,
            description: s.description,
          })),
        });
      }

      return JSON.stringify({ error: 'Unknown tool' });
    };

    // 12. Call AnthropicService.generateResponse
    let assistantContent: string;
    try {
      assistantContent = await this.anthropic.generateResponse(systemPrompt, llmMessages, {
        tools,
        onToolCall,
        logContext: {
          salonId: salon.id,
          conversationId: conversation.id,
          source: isSandbox ? 'playground' : channel,
        },
      });
    } catch (err) {
      this.logger.error('AI generation failed', err);
      throw new InternalServerErrorException({
        errors: [
          {
            code: ErrorCodes.CONVERSATION.AI_GENERATION_FAILED,
            message: 'Failed to generate AI response',
          },
        ],
      });
    }

    // 13. Save the assistant message. When handoff triggered, use the
    // standard holding message (the same text the customer receives via
    // DM in production) instead of whatever Claude generated — this keeps
    // the Playground preview accurate and avoids empty bubbles when Claude
    // returns no text after request_handoff.
    const savedContent = handoffTriggered
      ? (handoffMessage ?? HANDOFF_HOLDING_MESSAGE)
      : assistantContent;
    const assistantMessage = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        content: savedContent,
        role: MessageRole.ASSISTANT,
      },
    });

    // 14. Update lead engagement after AI response (errors must not break conversation).
    // Re-fetch because the booking hook may have advanced the lead to BOOKED
    // during this same call, making the original snapshot stale.
    try {
      await this.leadService.touchLead(salonId, externalUserId, channel);
      const freshLead = await this.prisma.lead.findFirst({
        where: { salonId, externalUserId, channel },
        select: { id: true, status: true },
      });
      if (freshLead && freshLead.status === LeadStatus.NEW) {
        await this.leadService.updateLeadStatus(freshLead.id, salonId, LeadStatusEnum.ENGAGED);
      }
    } catch (err) {
      this.logger.error('Failed to update lead engagement', err);
    }

    // 15. Return result — handedOff flag tells the caller whether a
    // downstream delivery step should be skipped (see Instagram webhook).
    return {
      conversationId: conversation.id,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
      assistantContent,
      handedOff: handoffTriggered,
    };
  }

  /**
   * Streaming variant of processInboundMessage. Uses generateResponseStream
   * so text deltas are emitted as they arrive, and notifies the caller before
   * each tool dispatch. Used by the Playground SSE endpoint. The tool-call
   * handler logic is intentionally duplicated from processInboundMessage to
   * avoid touching the production Instagram webhook path.
   */
  async processInboundMessageStream(
    params: ProcessInboundMessageStreamParams,
  ): Promise<ProcessInboundMessageStreamResult> {
    const {
      salonId,
      externalUserId,
      externalUserName,
      channel,
      content,
      externalMessageId,
      isSandbox = false,
      onTextDelta,
      onToolCall: notifyToolCall,
    } = params;

    // 1. Load salon with active services
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      include: salonWithActiveServicesInclude,
    });

    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.SALON_NOT_FOUND, message: 'Salon not found' }],
      });
    }

    // 2. Find or create conversation (sandbox-scoped)
    const conversation = await this.findOrCreateConversation(
      salonId,
      externalUserId,
      externalUserName,
      channel,
      isSandbox,
    );

    // 3. Auto-create or update lead (errors must not break conversation).
    // See comment in processInboundMessage — conversationId wiring is
    // identical so the deep-link works for both streaming + webhook paths.
    try {
      await this.leadService.findOrCreateLead({
        salonId,
        externalUserId,
        externalUserName,
        channel,
        conversationId: conversation.id,
      });
    } catch (err) {
      this.logger.error('Failed to find or create lead', err);
    }

    // 4. Save the user message
    const userMessage = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        content,
        role: MessageRole.USER,
        ...(externalMessageId !== undefined && { externalMessageId }),
      },
    });

    // 4a. If conversation is assigned to a human owner, skip AI
    if (conversation.assignedTo === 'HUMAN') {
      this.logger.log(
        `Conversation ${conversation.id} assignedTo=HUMAN — message queued for owner, skipping AI`,
      );
      return {
        conversationId: conversation.id,
        assistantMessage: '',
        handedOff: true,
      };
    }

    // 5. Load full conversation history for LLM context
    const history = await this.prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
    });

    // 6. Fetch booking capabilities
    const bookingCapabilities = await this.bookingService
      .getCapabilities(salonId)
      .catch(() => null);
    const hasBooking = bookingCapabilities?.canCheckAvailability ?? false;
    const bookingTier = bookingCapabilities?.tier ?? 'manual';

    // 7. Build system prompt with staff + customer context
    const [{ staffMembers: staffCtx2, staffLeastBookedSuggestion: suggestion2 }, customerCtx2] =
      await Promise.all([
        this.buildStaffContext(salon),
        this.buildCustomerContext(salonId, externalUserId, isSandbox),
      ]);
    const systemPrompt = this.anthropic.buildSystemPrompt(
      {
        name: salon.name,
        description: salon.description,
        tone: salon.tone,
        businessHours: salon.businessHours,
        timezone: salon.timezone,
        services: salon.services.map((svc) => ({
          name: svc.name,
          description: svc.description,
          price: svc.price.toString(),
          durationMinutes: svc.durationMinutes,
        })),
        staffMembers: staffCtx2,
        staffAssignmentPolicy: salon.staffAssignmentPolicy,
        staffLeastBookedSuggestion: suggestion2,
        customerContext: customerCtx2,
      },
      { hasBooking, bookingTier },
    );

    // 8. Filter history to user/assistant and redact booking links for link-tier
    const redactBookingLinks = bookingTier === 'link';
    const llmMessages = history
      .filter((msg) => msg.role === MessageRole.USER || msg.role === MessageRole.ASSISTANT)
      .map((msg) => ({
        role: msg.role === MessageRole.USER ? ('user' as const) : ('assistant' as const),
        content:
          redactBookingLinks && msg.role === MessageRole.ASSISTANT
            ? msg.content.replace(
                /https?:\/\/[^\s]+/g,
                '[link expired — call book_appointment for a fresh one]',
              )
            : msg.content,
      }));

    // 9. Build tools list — streaming is Playground-only (sandbox), so all tools included
    const tools = hasBooking
      ? [...HANDOFF_TOOLS, ...BOOKING_TOOLS_READ, ...BOOKING_TOOLS_WRITE]
      : [...HANDOFF_TOOLS];

    // 10. Track handoff
    let handoffTriggered = false;
    let handoffMessage: string | null = null;

    // Format a UTC Date as a local time string in the salon's timezone
    // (e.g. "2026-04-10T09:00:00-04:00") so the AI can read it directly.
    const formatForAi = (date: Date): string => {
      const local = date.toLocaleString('sv-SE', { timeZone: salon.timezone }).replace(' ', 'T');
      // Compute offset: difference between UTC and local representation
      const utcMs = date.getTime();
      const localDate = new Date(local + 'Z'); // parse local as if UTC
      const offsetMs = utcMs - localDate.getTime();
      const offsetMin = offsetMs / 60_000;
      const sign = offsetMin <= 0 ? '+' : '-';
      const absMin = Math.abs(offsetMin);
      const oh = String(Math.floor(absMin / 60)).padStart(2, '0');
      const om = String(absMin % 60).padStart(2, '0');
      return `${local}${sign}${oh}:${om}`;
    };

    // Parse AI tool dates defensively (same as non-streaming handler)
    const parseToolDate = (raw: string): Date => {
      if (/[Zz]$/.test(raw) || /[+-]\d{2}:\d{2}$/.test(raw)) {
        return new Date(raw);
      }
      // Naive datetime — interpret in salon timezone
      return DateTime.fromISO(raw, { zone: salon.timezone }).toJSDate();
    };

    // 11. Build tool call handler — dispatches through BookingService
    const onToolCall = async (name: string, input: Record<string, unknown>): Promise<string> => {
      // Notify caller before dispatching
      notifyToolCall?.(name);

      if (name === 'flag_for_review') {
        const reason = (input.reason as string | undefined) ?? 'AI flagged for review';
        const customerReply = (input.customer_reply as string | undefined) ?? '';
        try {
          await this.handleFlagForReview(userMessage.id, reason);
        } catch (err) {
          this.logger.error('handleFlagForReview failed during tool call', err);
        }
        return JSON.stringify({ customer_reply: customerReply });
      }

      if (name === 'escalate_to_human') {
        const reason = (input.reason as string | undefined) ?? 'AI escalated to human';
        const customerReply =
          (input.customer_reply as string | undefined) ?? HANDOFF_HOLDING_MESSAGE;
        try {
          await this.handleEscalateToHuman(conversation.id, reason);
          handoffTriggered = true;
          handoffMessage = customerReply;
        } catch (err) {
          this.logger.error('handleEscalateToHuman failed during tool call', err);
        }
        return JSON.stringify({ customer_reply: customerReply });
      }

      if (name === 'request_handoff') {
        const reason = (input.reason as string | undefined) ?? 'No reason provided';
        handoffMessage = (input.message as string | undefined) ?? HANDOFF_HOLDING_MESSAGE;
        try {
          await this.triggerHandoff(conversation.id, salonId, reason, handoffMessage ?? undefined);
          handoffTriggered = true;
        } catch (err) {
          this.logger.error('triggerHandoff failed during tool call', err);
        }
        return JSON.stringify({
          success: true,
          message: 'Handoff triggered. Staff will follow up.',
        });
      }

      if (name === 'check_availability') {
        try {
          // Resolve service name to serviceId so availability uses the correct
          // slot duration (e.g. 60 min for Hair dying) instead of the default 30 min.
          const serviceName = input.service_name as string | undefined;
          const service = serviceName
            ? salon.services.find((s) => s.name.toLowerCase() === serviceName.toLowerCase())
            : undefined;
          // When the AI passes a staff_member_id, narrow slots to that
          // stylist's schedule (weekly hours ∩ salon hours, minus time off).
          const staffMemberId = input.staff_member_id as string | undefined;
          const slots = await this.bookingService.listAvailability(
            salonId,
            {
              start: parseToolDate(input.start_time as string),
              end: parseToolDate(input.end_time as string),
            },
            service?.id,
            { includeSandbox: isSandbox, staffMemberId },
          );
          return JSON.stringify({
            slots: slots.slice(0, 20).map((s) => ({
              start: formatForAi(s.start),
              end: formatForAi(s.end),
            })),
            count: slots.length,
          });
        } catch (err) {
          this.logger.error('check_availability failed', err);
          return JSON.stringify({
            error: 'Could not check availability',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'book_appointment') {
        try {
          const serviceName = input.service_name as string;
          const service = salon.services.find(
            (s) => s.name.toLowerCase() === serviceName.toLowerCase(),
          );

          const qualifiedStaff = staffCtx2.filter((s) =>
            service ? s.services.includes(service.name) : s.services.length > 0,
          );
          const askFirst = enforceAskCustomerPolicy({
            policy: salon.staffAssignmentPolicy,
            staffMemberId: input.staff_member_id as string | undefined,
            qualifiedStaff,
            conversationHistory: history,
          });
          if (askFirst) return askFirst;

          const result = await this.bookingService.createBookingOrLink(salonId, {
            serviceId: service?.id,
            serviceName,
            durationMinutes: (input.duration_minutes as number) ?? service?.durationMinutes ?? 60,
            startTime: parseToolDate(input.start_time as string),
            customerName: input.customer_name as string | undefined,
            customerEmail: input.customer_email as string | undefined,
            customerInstagramId: externalUserId,
            conversationId: conversation.id,
            notes: input.notes as string | undefined,
            staffMemberId: (input.staff_member_id as string | undefined) ?? null,
            isSandbox,
            externalUserId,
            channel,
          });

          // Fire-and-forget booking notification email
          if ((result as Record<string, unknown>).type === 'booking') {
            void this.sendBookingNotificationEmail(
              salonId,
              serviceName,
              parseToolDate(input.start_time as string),
              (input.duration_minutes as number) ?? service?.durationMinutes ?? 60,
              (input.customer_name as string) ?? conversation.externalUserName ?? null,
              (result as Record<string, unknown>).staffMemberName as string | undefined,
              isSandbox,
            ).catch((err) => this.logger.error('Failed to send booking notification email', err));
          }

          return JSON.stringify(result);
        } catch (err) {
          this.logger.error('book_appointment failed', err);
          if (
            err instanceof Error &&
            JSON.stringify(
              (err as unknown as Record<string, unknown>).response ?? err.message,
            ).includes('subscription')
          ) {
            return JSON.stringify({
              error: 'Online booking is temporarily unavailable. A team member can help.',
            });
          }
          return JSON.stringify({
            error: 'Could not create booking',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'cancel_appointment') {
        try {
          const serviceName = input.service_name as string;
          const startTime = parseToolDate(input.start_time as string);
          const booking = await this.prisma.booking.findFirst({
            where: {
              salonId,
              deletedAt: null,
              isSandbox,
              serviceName: { equals: serviceName, mode: 'insensitive' },
              startTime: {
                gte: new Date(startTime.getTime() - 60_000),
                lte: new Date(startTime.getTime() + 60_000),
              },
              status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
            },
          });
          if (!booking) {
            return JSON.stringify({ error: 'Booking not found' });
          }
          await this.bookingService.cancelBooking(
            salonId,
            { kind: 'internal', id: booking.id },
            { skipSubscriptionCheck: isSandbox },
          );
          return JSON.stringify({
            success: true,
            cancelled: serviceName,
            startTime: formatForAi(startTime),
          });
        } catch (err) {
          this.logger.error('cancel_appointment failed', err);
          if (
            err instanceof Error &&
            JSON.stringify(
              (err as unknown as Record<string, unknown>).response ?? err.message,
            ).includes('subscription')
          ) {
            return JSON.stringify({
              error: 'Online booking is temporarily unavailable. A team member can help.',
            });
          }
          return JSON.stringify({
            error: 'Could not cancel booking',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'reschedule_appointment') {
        try {
          const serviceName = input.service_name as string;
          const currentStartTime = parseToolDate(input.current_start_time as string);
          const newStartTime = parseToolDate(input.new_start_time as string);
          const booking = await this.prisma.booking.findFirst({
            where: {
              salonId,
              deletedAt: null,
              isSandbox,
              serviceName: { equals: serviceName, mode: 'insensitive' },
              startTime: {
                gte: new Date(currentStartTime.getTime() - 60_000),
                lte: new Date(currentStartTime.getTime() + 60_000),
              },
              status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
            },
          });
          if (!booking) {
            return JSON.stringify({ error: 'Booking not found' });
          }
          await this.bookingService.rescheduleBooking(
            salonId,
            { kind: 'internal', id: booking.id },
            { newStartTime },
            { skipSubscriptionCheck: isSandbox },
          );
          return JSON.stringify({
            success: true,
            rescheduled: serviceName,
            newStartTime: formatForAi(newStartTime),
          });
        } catch (err) {
          this.logger.error('reschedule_appointment failed', err);
          if (
            err instanceof Error &&
            JSON.stringify(
              (err as unknown as Record<string, unknown>).response ?? err.message,
            ).includes('subscription')
          ) {
            return JSON.stringify({
              error: 'Online booking is temporarily unavailable. A team member can help.',
            });
          }
          return JSON.stringify({
            error: 'Could not reschedule booking',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'list_customer_bookings') {
        try {
          const bookings = await this.prisma.booking.findMany({
            where: {
              salonId,
              deletedAt: null,
              isSandbox,
              customer: { instagramId: externalUserId },
              status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
              startTime: { gt: new Date() },
            },
            orderBy: { startTime: 'asc' },
            take: 20,
          });
          return JSON.stringify({
            bookings: bookings.map((b) => ({
              serviceName: b.serviceName,
              date: formatForAi(b.startTime),
              durationMinutes: b.durationMinutes,
              status: b.status,
            })),
          });
        } catch (err) {
          this.logger.error('list_customer_bookings failed', err);
          return JSON.stringify({
            error: 'Could not look up bookings',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (name === 'list_services') {
        return JSON.stringify({
          services: salon.services.map((s) => ({
            name: s.name,
            price: s.price.toString(),
            durationMinutes: s.durationMinutes,
            description: s.description,
          })),
        });
      }

      return JSON.stringify({ error: 'Unknown tool' });
    };

    // 12. Call AnthropicService.generateResponseStream
    let assistantContent: string;
    let intermediateTexts: string[] = [];
    try {
      const result = await this.anthropic.generateResponseStream(systemPrompt, llmMessages, {
        tools,
        onToolCall,
        onTextDelta,
        logContext: {
          salonId: salon.id,
          conversationId: conversation.id,
          source: isSandbox ? 'playground' : channel,
        },
      });
      assistantContent = result.finalText;
      intermediateTexts = result.intermediateTexts;
    } catch (err) {
      this.logger.error('AI streaming generation failed', err);
      throw new InternalServerErrorException({
        errors: [
          {
            code: ErrorCodes.CONVERSATION.AI_GENERATION_FAILED,
            message: 'Failed to generate AI response',
          },
        ],
      });
    }

    // 13. Save intermediate + final assistant messages.
    // Intermediate texts are the phrases Claude emitted before tool calls
    // (e.g. "Let me check that for you"). Persisting them as separate
    // messages gives the conversation a natural multi-bubble feel.
    for (const text of intermediateTexts) {
      await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          content: text,
          role: MessageRole.ASSISTANT,
        },
      });
    }
    const savedContent = handoffTriggered
      ? (handoffMessage ?? HANDOFF_HOLDING_MESSAGE)
      : assistantContent;
    await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        content: savedContent,
        role: MessageRole.ASSISTANT,
      },
    });

    // 14. Update lead engagement (re-fetch to avoid stale snapshot after booking hook)
    try {
      await this.leadService.touchLead(salonId, externalUserId, channel);
      const freshLead = await this.prisma.lead.findFirst({
        where: { salonId, externalUserId, channel },
        select: { id: true, status: true },
      });
      if (freshLead && freshLead.status === LeadStatus.NEW) {
        await this.leadService.updateLeadStatus(freshLead.id, salonId, LeadStatusEnum.ENGAGED);
      }
    } catch (err) {
      this.logger.error('Failed to update lead engagement', err);
    }

    return {
      conversationId: conversation.id,
      assistantMessage: savedContent,
      handedOff: handoffTriggered,
    };
  }

  async triggerHandoff(
    conversationId: string,
    salonId: string,
    reason: string,
    customerMessage?: string,
  ): Promise<ConversationWithMessages> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    if (conversation.salonId !== salonId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    if (conversation.status !== ConversationStatus.ACTIVE) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.CONVERSATION.ALREADY_HANDED_OFF,
            message: 'Conversation is not in ACTIVE status',
          },
        ],
      });
    }

    // Update conversation status
    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        status: ConversationStatus.HANDOFF,
        assignedTo: ConversationAssignedTo.HUMAN,
      },
      include: conversationWithMessagesInclude,
    });

    // Save SYSTEM message recording the handoff
    await this.prisma.message.create({
      data: {
        conversationId,
        content: `Conversation handed off to staff. Reason: ${reason}`,
        role: MessageRole.SYSTEM,
      },
    });

    // Sandbox (Playground) threads have a synthetic externalUserId like
    // "playground-tester" that Instagram's Graph API rejects as invalid,
    // and the salon owner is the one running the test — they don't need
    // to receive a holding DM. Skip the Instagram DM but still send the
    // email so the notification flow can be tested end-to-end.
    if (conversation.isSandbox) {
      this.logger.debug(
        `triggerHandoff: skipping outbound DM for sandbox conversation ${conversationId} (email still sent)`,
      );
      // Fall through to email below — only skip the Instagram DM.
    }

    // Fire-and-forget: send holding DM to customer (skip for sandbox)
    if (!conversation.isSandbox) {
      try {
        await this.instagramService.sendMessage(
          salonId,
          conversation.externalUserId,
          customerMessage ?? HANDOFF_HOLDING_MESSAGE,
        );
      } catch (err) {
        this.logger.error(
          `triggerHandoff: failed to send holding DM for conversation ${conversationId}`,
          err,
        );
      }
    }

    // Load salon + recent messages for the notification email
    try {
      const salon = await this.prisma.salon.findUnique({
        where: { id: salonId },
        include: { user: true },
      });

      // Grab the last few user+assistant messages so the owner has context
      const recentMessages = await this.prisma.message.findMany({
        where: {
          conversationId,
          role: { in: [MessageRole.USER, MessageRole.ASSISTANT] },
        },
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { role: true, content: true },
      });

      if (salon?.emailOnHandoff) {
        await this.emailService.sendHandoffNotificationEmail(
          salon.user.email,
          salon.name,
          conversation.externalUserName ?? null,
          reason,
          conversationId,
          recentMessages.reverse().map((m) => ({
            role: m.role as 'USER' | 'ASSISTANT',
            content: m.content,
          })),
        );
      }
    } catch (err) {
      this.logger.error(
        `triggerHandoff: failed to send notification email for conversation ${conversationId}`,
        err,
      );
    }

    return updated;
  }

  async sendManualReply(
    conversationId: string,
    salonId: string,
    content: string,
  ): Promise<Message> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    if (conversation.salonId !== salonId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    if (conversation.status !== ConversationStatus.HANDOFF) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.CONVERSATION.NOT_IN_HANDOFF,
            message: 'Conversation is not in HANDOFF status',
          },
        ],
      });
    }

    const message = await this.prisma.message.create({
      data: {
        conversationId,
        content,
        role: MessageRole.ASSISTANT,
      },
    });

    // Auto-resolve open flags — the owner just replied, treating that as acknowledgement
    // of any flagged items in this conversation.
    await this.prisma.message.updateMany({
      where: { conversationId, needsReview: true, reviewResolvedAt: null },
      data: {
        needsReview: false,
        reviewResolvedAt: new Date(),
      },
    });

    // Fire-and-forget: send DM to customer
    try {
      await this.instagramService.sendMessage(salonId, conversation.externalUserId, content);
    } catch (err) {
      this.logger.error(
        `sendManualReply: failed to send DM for conversation ${conversationId}`,
        err,
      );
    }

    return message;
  }

  async resolveHandoff(
    conversationId: string,
    salonId: string,
    action: 'return_to_ai' | 'close',
  ): Promise<ConversationWithMessages> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    if (conversation.salonId !== salonId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    if (conversation.status !== ConversationStatus.HANDOFF) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.CONVERSATION.NOT_IN_HANDOFF,
            message: 'Conversation is not in HANDOFF status',
          },
        ],
      });
    }

    let newStatus: ConversationStatus;
    let newAssignedTo: ConversationAssignedTo;
    let systemMessageContent: string;

    if (action === 'return_to_ai') {
      newStatus = ConversationStatus.ACTIVE;
      newAssignedTo = ConversationAssignedTo.AI;
      systemMessageContent = 'Conversation returned to AI';
    } else {
      newStatus = ConversationStatus.CLOSED;
      newAssignedTo = ConversationAssignedTo.HUMAN;
      systemMessageContent = 'Conversation closed by staff';
    }

    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        status: newStatus,
        assignedTo: newAssignedTo,
      },
      include: conversationWithMessagesInclude,
    });

    await this.prisma.message.create({
      data: {
        conversationId,
        content: systemMessageContent,
        role: MessageRole.SYSTEM,
      },
    });

    return updated;
  }

  async findConversation(id: string): Promise<ConversationWithMessages> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id },
      include: conversationWithMessagesInclude,
    });

    if (!conversation) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    return conversation;
  }

  async findConversationById(id: string, salonId: string): Promise<ConversationWithMessages> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id },
      include: conversationWithMessagesInclude,
    });

    if (!conversation || conversation.salonId !== salonId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.CONVERSATION.NOT_FOUND, message: 'Conversation not found' }],
      });
    }

    return conversation;
  }

  async findConversationsBySalon(
    salonId: string,
    params?: FindConversationsBySalonParams,
  ): Promise<FindConversationsBySalonResult | ConversationWithMessages[]> {
    // Legacy overload: no params returns plain array (backwards compat)
    if (!params) {
      return this.prisma.conversation.findMany({
        where: { salonId },
        include: conversationWithMessagesInclude,
        orderBy: { updatedAt: 'desc' },
      });
    }

    const { status, search, limit, offset } = params;
    const where: Prisma.ConversationWhereInput = {
      salonId,
      ...(status !== undefined && { status }),
      ...(search && {
        OR: [
          { externalUserName: { contains: search, mode: 'insensitive' as const } },
          { externalUserId: { contains: search, mode: 'insensitive' as const } },
          { messages: { some: { content: { contains: search, mode: 'insensitive' as const } } } },
        ],
      }),
    };

    const [conversations, total] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        include: conversationWithMessagesInclude,
        orderBy: { updatedAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.conversation.count({ where }),
    ]);

    return { conversations, total };
  }

  /**
   * Peek at the assignedTo state for a conversation matching salon + external
   * user + channel. Used by the Instagram webhook to decide whether to send
   * `typing_on` — when the conversation has been taken over by a human owner,
   * the AI won't respond, so showing a typing indicator would mislead the
   * customer. Returns null when no active/handoff conversation exists.
   */
  async findAssignedTo(
    salonId: string,
    externalUserId: string,
    channel: ConversationChannel,
  ): Promise<'AI' | 'HUMAN' | null> {
    const conversation = await this.prisma.conversation.findFirst({
      where: {
        salonId,
        externalUserId,
        channel,
        isSandbox: false,
        status: { in: ['ACTIVE', 'HANDOFF'] }, // keep HANDOFF until enum cleanup task
      },
      select: { assignedTo: true },
    });
    return conversation?.assignedTo ?? null;
  }

  private async findOrCreateConversation(
    salonId: string,
    externalUserId: string,
    externalUserName: string | undefined,
    channel: ConversationChannel,
    isSandbox = false,
  ) {
    // Match ACTIVE or HANDOFF conversations — don't create a new one if one
    // is in progress. We also scope by isSandbox so sandbox and real threads
    // from the same external user never merge into each other.
    const existing = await this.prisma.conversation.findFirst({
      where: {
        salonId,
        externalUserId,
        channel,
        isSandbox,
        status: { in: [ConversationStatus.ACTIVE, ConversationStatus.HANDOFF] },
      },
    });

    if (existing) {
      if (externalUserName && !existing.externalUserName) {
        void this.prisma.conversation.update({
          where: { id: existing.id },
          data: { externalUserName },
        });
      }
      return existing;
    }

    return this.prisma.conversation.create({
      data: {
        salonId,
        externalUserId,
        externalUserName,
        channel,
        status: ConversationStatus.ACTIVE,
        isSandbox,
      },
    });
  }

  /**
   * Build the staff block for the system prompt.
   *
   * Shape: { staffMembers: [...], staffLeastBookedSuggestion }.
   * Returns an empty staffMembers array when no active staff have service
   * assignments — the AI then operates in solo mode (no staff mentions).
   *
   * For AUTO_LEAST_BOOKED policy, computes the least-booked qualified staff
   * over a 7-day horizon (CONFIRMED bookings only, tiebreak alphabetical).
   * Recomputed per request so it reflects real-time load.
   */
  private async buildStaffContext(
    salon: Prisma.SalonGetPayload<{ include: typeof salonWithActiveServicesInclude }>,
  ): Promise<{
    staffMembers: Array<{
      id: string;
      name: string;
      role: string | null;
      description: string | null;
      instagramHandle: string | null;
      services: string[];
    }>;
    staffLeastBookedSuggestion: { staffId: string; staffName: string } | null;
  }> {
    const staffMembers = (salon.staffMembers ?? [])
      .map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        description: s.description,
        instagramHandle: s.instagramHandle,
        services: s.serviceAssignments
          .map((a) => a.salonService.name)
          .sort((a, b) => a.localeCompare(b)),
      }))
      .filter((s) => s.services.length > 0);

    // Default suggestion only applies when policy is AUTO_LEAST_BOOKED AND
    // at least one qualified staff exists. Keep it salon-wide (not per
    // service) — a per-service suggestion would require the customer to
    // have picked a service first, which we don't know until book_appointment.
    if (salon.staffAssignmentPolicy !== 'AUTO_LEAST_BOOKED' || staffMembers.length === 0) {
      return { staffMembers, staffLeastBookedSuggestion: null };
    }

    const now = new Date();
    const windowEnd = new Date(now.getTime() + 7 * 86_400_000);
    const counts = await this.prisma.booking.groupBy({
      by: ['staffMemberId'],
      where: {
        salonId: salon.id,
        deletedAt: null,
        status: 'CONFIRMED',
        staffMemberId: { in: staffMembers.map((s) => s.id) },
        startTime: { gte: now, lt: windowEnd },
      },
      _count: { _all: true },
    });
    const countById = new Map(counts.map((c) => [c.staffMemberId as string, c._count._all]));
    const ranked = [...staffMembers]
      .map((s) => ({ ...s, bookingCount: countById.get(s.id) ?? 0 }))
      .sort((a, b) => a.bookingCount - b.bookingCount || a.name.localeCompare(b.name));

    const winner = ranked[0];
    return {
      staffMembers,
      staffLeastBookedSuggestion: { staffId: winner.id, staffName: winner.name },
    };
  }

  /** Fire-and-forget: send email to salon owner when AI creates a booking. */
  private async sendBookingNotificationEmail(
    salonId: string,
    serviceName: string,
    startTime: Date,
    durationMinutes: number,
    customerName: string | null,
    staffMemberName?: string | null,
    isSandbox = false,
  ): Promise<void> {
    if (isSandbox) return;

    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      include: { user: true },
    });
    if (!salon?.emailOnBooking) return;

    await this.emailService.sendBookingNotificationEmail(
      salon.user.email,
      salon.name,
      salon.timezone,
      serviceName,
      startTime,
      durationMinutes,
      customerName,
      staffMemberName ?? null,
    );
  }

  /**
   * Build a compact customer context string for injection into the AI
   * system prompt. Returns null for first-time customers (no history).
   *
   * Data sources:
   * - Lead record (notes, status, first/last contact dates)
   * - Customer record matched by instagramId (name, booking history)
   * - Past conversation count
   *
   * Token budget: ~800 tokens max. Excludes no-show/cancellation counts
   * to avoid AI bias. Only positive/neutral signals.
   */
  private async buildCustomerContext(
    salonId: string,
    externalUserId: string,
    isSandbox: boolean,
  ): Promise<string | null> {
    // Run all lookups in parallel
    const [lead, customer, pastConversationCount] = await Promise.all([
      this.prisma.lead.findFirst({
        where: { salonId, externalUserId, channel: 'INSTAGRAM' },
        select: {
          status: true,
          notes: true,
          firstContactAt: true,
          lastContactAt: true,
        },
      }),
      this.prisma.customer.findFirst({
        where: { salonId, instagramId: externalUserId, isSandbox, deletedAt: null },
        select: {
          name: true,
          email: true,
          phone: true,
          firstSeenAt: true,
          bookings: {
            where: {
              deletedAt: null,
              isSandbox,
              status: { in: ['CONFIRMED', 'COMPLETED', 'PENDING'] },
            },
            orderBy: { startTime: 'desc' as const },
            take: 5,
            select: {
              serviceName: true,
              startTime: true,
              staffMemberName: true,
              status: true,
            },
          },
        },
      }),
      this.prisma.conversation.count({
        where: {
          salonId,
          externalUserId,
          channel: 'INSTAGRAM',
          isSandbox,
          status: 'CLOSED',
        },
      }),
    ]);

    // Nothing to inject for first-time customers with no history
    if (!lead && !customer && pastConversationCount === 0) {
      return null;
    }

    const lines: string[] = [];

    // Customer profile
    if (customer?.name) {
      lines.push(`Customer name: ${customer.name}`);
    }

    // Visit history
    const totalBookings = customer?.bookings.length ?? 0;
    if (totalBookings > 0) {
      lines.push(`Visit history: ${totalBookings} recent booking${totalBookings === 1 ? '' : 's'}`);
      for (const b of customer!.bookings) {
        const date = b.startTime.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        });
        const staff = b.staffMemberName ? ` with ${b.staffMemberName}` : '';
        lines.push(`  - ${b.serviceName}${staff} (${date})`);
      }
    }

    // Preferred staff (most frequent from recent bookings)
    if (customer?.bookings && customer.bookings.length >= 2) {
      const staffCounts = new Map<string, number>();
      for (const b of customer.bookings) {
        if (b.staffMemberName) {
          staffCounts.set(b.staffMemberName, (staffCounts.get(b.staffMemberName) ?? 0) + 1);
        }
      }
      if (staffCounts.size > 0) {
        const preferred = [...staffCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        lines.push(`Preferred staff: ${preferred}`);
      }
    }

    // Lead notes (staff-written observations)
    if (lead?.notes) {
      const truncated = lead.notes.length > 200 ? lead.notes.slice(0, 200) + '...' : lead.notes;
      lines.push(`Staff notes: ${truncated}`);
    }

    // Past conversation count
    if (pastConversationCount > 0) {
      lines.push(`Previous conversations: ${pastConversationCount}`);
    }

    // First contact date
    if (lead?.firstContactAt) {
      const firstContact = lead.firstContactAt.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      lines.push(`First contact: ${firstContact}`);
    }

    return lines.length > 0 ? lines.join('\n') : null;
  }

  async handleFlagForReview(messageId: string, reason: string): Promise<void> {
    await this.prisma.message.update({
      where: { id: messageId },
      data: {
        needsReview: true,
        reviewReason: reason,
      },
    });
  }

  async handleEscalateToHuman(conversationId: string, reason: string): Promise<void> {
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        assignedTo: 'HUMAN',
        humanTakeoverAt: new Date(),
      },
    });
    this.logger.log(`Conversation ${conversationId} escalated to HUMAN: ${reason}`);
  }

  /**
   * Owner explicitly takes over a conversation from the AI.
   * Sets assignedTo=HUMAN and stamps humanTakeoverAt so the inbound message
   * gate (see `processInboundMessage`) routes future messages to the owner
   * instead of Claude. Distinct from `triggerHandoff` — does not change
   * conversation.status, send a holding DM, or fire a notification email.
   * This is the new endpoint surface; `triggerHandoff` stays for now as a
   * legacy alias and gets removed in Phase 11.
   */
  async takeOver(
    conversationId: string,
    salonId: string,
  ): Promise<Awaited<ReturnType<typeof this.prisma.conversation.update>>> {
    return this.prisma.conversation.update({
      where: { id: conversationId, salonId },
      data: {
        assignedTo: ConversationAssignedTo.HUMAN,
        humanTakeoverAt: new Date(),
      },
    });
  }

  /**
   * Owner hands the conversation back to the AI. Clears humanTakeoverAt
   * so future inbound messages get routed through Claude again.
   * Distinct from `resolveHandoff('return_to_ai')` which also flips
   * conversation.status — once Phase 11 lands, status is no longer the
   * source of truth and this is the only method needed.
   */
  async handBackToAi(
    conversationId: string,
    salonId: string,
  ): Promise<Awaited<ReturnType<typeof this.prisma.conversation.update>>> {
    return this.prisma.conversation.update({
      where: { id: conversationId, salonId },
      data: {
        assignedTo: ConversationAssignedTo.AI,
        humanTakeoverAt: null,
      },
    });
  }

  /**
   * Mark a single flagged message as reviewed. Idempotent: re-resolving an
   * already-resolved message just overwrites the timestamp and resolver id.
   * The owner identity is captured so we can show "resolved by X" later.
   */
  async resolveReview(messageId: string, userId: string): Promise<void> {
    await this.prisma.message.update({
      where: { id: messageId },
      data: {
        needsReview: false,
        reviewResolvedAt: new Date(),
        reviewResolvedById: userId,
      },
    });
  }
}
