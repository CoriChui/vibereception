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
import { AnthropicService, BOOKING_TOOLS, HANDOFF_TOOLS } from './anthropic.service.js';

const conversationWithMessagesInclude = {
  messages: {
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

type ConversationWithMessages = Prisma.ConversationGetPayload<{
  include: typeof conversationWithMessagesInclude;
}>;

const salonWithActiveServicesInclude = {
  services: {
    where: { isActive: true },
  },
} as const;

interface ProcessInboundMessageParams {
  salonId: string;
  externalUserId: string;
  externalUserName?: string;
  channel: ConversationChannel;
  content: string;
  externalMessageId?: string;
}

interface ProcessInboundMessageResult {
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string | null;
  assistantContent: string | null;
  handedOff?: boolean;
}

interface FindConversationsBySalonParams {
  status?: ConversationStatus;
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
    const { salonId, externalUserId, externalUserName, channel, content, externalMessageId } =
      params;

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

    // 2. Find existing active or handoff conversation or create new one
    const conversation = await this.findOrCreateConversation(
      salonId,
      externalUserId,
      externalUserName,
      channel,
    );

    // 3. Auto-create or update lead (errors must not break conversation)
    let lead: Awaited<ReturnType<LeadService['findOrCreateLead']>> | null = null;
    try {
      lead = await this.leadService.findOrCreateLead({
        salonId,
        externalUserId,
        externalUserName,
        channel,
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

    // 4a. If conversation is in HANDOFF status, queue the message for staff and return early
    if (conversation.status === ConversationStatus.HANDOFF) {
      this.logger.log(
        `Conversation ${conversation.id} is in HANDOFF — message queued for staff, skipping AI`,
      );
      return {
        conversationId: conversation.id,
        userMessageId: userMessage.id,
        assistantMessageId: null,
        assistantContent: null,
        handedOff: true,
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

    // 7. Build system prompt with booking tier context
    const systemPrompt = this.anthropic.buildSystemPrompt(
      {
        name: salon.name,
        description: salon.description,
        tone: salon.tone,
        businessHours: salon.businessHours,
        services: salon.services.map((svc) => ({
          name: svc.name,
          description: svc.description,
          price: svc.price.toString(),
          durationMinutes: svc.durationMinutes,
        })),
      },
      { hasBooking, bookingTier },
    );

    // 8. Filter history to user/assistant messages only and map to AnthropicService format
    const llmMessages = history
      .filter((msg) => msg.role === MessageRole.USER || msg.role === MessageRole.ASSISTANT)
      .map((msg) => ({
        role: msg.role === MessageRole.USER ? ('user' as const) : ('assistant' as const),
        content: msg.content,
      }));

    // 9. Build tools list — HANDOFF_TOOLS always included, BOOKING_TOOLS when the
    //    active provider declares any capability (all tiers support at least
    //    check_availability or book_appointment)
    const tools = hasBooking ? [...HANDOFF_TOOLS, ...BOOKING_TOOLS] : [...HANDOFF_TOOLS];

    // 10. Track whether a handoff was triggered during tool execution
    let handoffTriggered = false;

    // 11. Build tool call handler — dispatches through BookingService
    //     regardless of which provider is active
    const onToolCall = async (name: string, input: Record<string, unknown>): Promise<string> => {
      if (name === 'request_handoff') {
        const reason = (input.reason as string | undefined) ?? 'No reason provided';
        try {
          await this.triggerHandoff(conversation.id, salonId, reason);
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
          const slots = await this.bookingService.listAvailability(
            salonId,
            {
              start: new Date(input.start_time as string),
              end: new Date(input.end_time as string),
            },
          );
          return JSON.stringify({
            slots: slots.slice(0, 20).map((s) => ({
              start: s.start.toISOString(),
              end: s.end.toISOString(),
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
          const result = await this.bookingService.createBookingOrLink(salonId, {
            serviceId: service?.id,
            serviceName,
            durationMinutes: (input.duration_minutes as number) ?? service?.durationMinutes ?? 60,
            startTime: new Date(input.start_time as string),
            customerName: input.customer_name as string | undefined,
            customerInstagramId: externalUserId,
            conversationId: conversation.id,
            notes: input.notes as string | undefined,
          });
          return JSON.stringify(result);
        } catch (err) {
          this.logger.error('book_appointment failed', err);
          return JSON.stringify({
            error: 'Could not create booking',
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

    // 13. If a handoff was triggered, skip saving assistant message and return early
    if (handoffTriggered) {
      return {
        conversationId: conversation.id,
        userMessageId: userMessage.id,
        assistantMessageId: null,
        assistantContent: null,
        handedOff: true,
      };
    }

    // 14. Save the assistant message
    const assistantMessage = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        content: assistantContent,
        role: MessageRole.ASSISTANT,
      },
    });

    // 15. Update lead engagement after AI response (errors must not break conversation)
    try {
      await this.leadService.touchLead(salonId, externalUserId, channel);
      if (lead !== null && lead.status === LeadStatus.NEW) {
        await this.leadService.updateLeadStatus(lead.id, salonId, LeadStatusEnum.ENGAGED);
      }
    } catch (err) {
      this.logger.error('Failed to update lead engagement', err);
    }

    // 16. Return result
    return {
      conversationId: conversation.id,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
      assistantContent,
    };
  }

  async triggerHandoff(
    conversationId: string,
    salonId: string,
    reason: string,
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

    // Fire-and-forget: send holding DM to customer
    try {
      await this.instagramService.sendMessage(
        salonId,
        conversation.externalUserId,
        'Thanks for your patience! A team member will be with you shortly.',
      );
    } catch (err) {
      this.logger.error(
        `triggerHandoff: failed to send holding DM for conversation ${conversationId}`,
        err,
      );
    }

    // Load salon with user to get owner email
    try {
      const salon = await this.prisma.salon.findUnique({
        where: { id: salonId },
        include: { user: true },
      });

      if (salon) {
        await this.emailService.sendHandoffNotificationEmail(
          salon.user.email,
          salon.name,
          conversation.externalUserName ?? null,
          reason,
          conversationId,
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

    const { status, limit, offset } = params;
    const where: Prisma.ConversationWhereInput = {
      salonId,
      ...(status !== undefined && { status }),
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

  private async findOrCreateConversation(
    salonId: string,
    externalUserId: string,
    externalUserName: string | undefined,
    channel: ConversationChannel,
  ) {
    // Match ACTIVE or HANDOFF conversations — don't create a new one if one is in progress
    const existing = await this.prisma.conversation.findFirst({
      where: {
        salonId,
        externalUserId,
        channel,
        status: { in: [ConversationStatus.ACTIVE, ConversationStatus.HANDOFF] },
      },
    });

    if (existing) {
      return existing;
    }

    return this.prisma.conversation.create({
      data: {
        salonId,
        externalUserId,
        externalUserName,
        channel,
        status: ConversationStatus.ACTIVE,
      },
    });
  }
}
