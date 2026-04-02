import {
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ConversationChannel,
  ConversationStatus,
  LeadStatus,
  MessageRole,
  Prisma,
} from '@prisma/client';
import { ErrorCodes, LeadStatus as LeadStatusEnum } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CalendlyService } from '../calendly/calendly.service.js';
import { LeadService } from '../lead/lead.service.js';
import { AnthropicService, CALENDLY_TOOLS } from './anthropic.service.js';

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
  assistantMessageId: string;
  assistantContent: string;
}

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly anthropic: AnthropicService,
    private readonly calendlyService: CalendlyService,
    private readonly leadService: LeadService,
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

    // 2. Find existing active conversation or create new one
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

    // 4. Load full conversation history for LLM context
    const history = await this.prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
    });

    // 5. Check if salon has a Calendly connection
    const calendlyConnection = await this.prisma.calendlyConnection.findUnique({
      where: { salonId },
    });
    const hasCalendly = calendlyConnection !== null;

    // 6. Build system prompt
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
      { hasCalendly },
    );

    // 7. Filter history to user/assistant messages only and map to AnthropicService format
    const llmMessages = history
      .filter((msg) => msg.role === MessageRole.USER || msg.role === MessageRole.ASSISTANT)
      .map((msg) => ({
        role: msg.role === MessageRole.USER ? ('user' as const) : ('assistant' as const),
        content: msg.content,
      }));

    // 8. Build tool call handler when Calendly is connected
    const onToolCall = hasCalendly
      ? async (name: string, input: Record<string, unknown>): Promise<string> => {
          if (name === 'check_availability') {
            const result = await this.calendlyService.checkAvailability(
              salonId,
              input.start_time as string,
              input.end_time as string,
            );
            return JSON.stringify(result);
          }
          if (name === 'create_booking_link') {
            const result = await this.calendlyService.createBooking(salonId, {
              eventTypeUri: input.event_type_uri as string,
            });
            return JSON.stringify(result);
          }
          return JSON.stringify({ error: 'Unknown tool' });
        }
      : undefined;

    // 9. Call AnthropicService.generateResponse
    let assistantContent: string;
    try {
      assistantContent = await this.anthropic.generateResponse(systemPrompt, llmMessages, {
        ...(hasCalendly ? { tools: CALENDLY_TOOLS, onToolCall } : {}),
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

    // 10. Save the assistant message
    const assistantMessage = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        content: assistantContent,
        role: MessageRole.ASSISTANT,
      },
    });

    // 11. Update lead engagement after AI response (errors must not break conversation)
    try {
      await this.leadService.touchLead(salonId, externalUserId, channel);
      if (lead !== null && lead.status === LeadStatus.NEW) {
        await this.leadService.updateLeadStatus(lead.id, salonId, LeadStatusEnum.ENGAGED);
      }
    } catch (err) {
      this.logger.error('Failed to update lead engagement', err);
    }

    // 12. Return result
    return {
      conversationId: conversation.id,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
      assistantContent,
    };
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

  async findConversationsBySalon(salonId: string): Promise<ConversationWithMessages[]> {
    return this.prisma.conversation.findMany({
      where: { salonId },
      include: conversationWithMessagesInclude,
      orderBy: { updatedAt: 'desc' },
    });
  }

  private async findOrCreateConversation(
    salonId: string,
    externalUserId: string,
    externalUserName: string | undefined,
    channel: ConversationChannel,
  ) {
    const existing = await this.prisma.conversation.findFirst({
      where: {
        salonId,
        externalUserId,
        channel,
        status: ConversationStatus.ACTIVE,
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
