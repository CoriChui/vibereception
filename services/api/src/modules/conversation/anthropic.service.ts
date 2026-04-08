import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import type { AppConfig } from '../../config/configuration.js';

interface SalonContext {
  name: string;
  description: string | null;
  tone: string | null;
  businessHours: unknown;
  services: Array<{
    name: string;
    description: string | null;
    price: string;
    durationMinutes: number;
  }>;
}

interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Generalized booking tools — dispatched through BookingService which
 * routes to the active provider's adapter. The same tool definitions
 * work for Calendly (link tier), Google Calendar / Square / Apple / Built-in
 * (api tier); the result shape differs per provider and the AI reacts
 * accordingly based on the returned payload.
 */
export const BOOKING_TOOLS: Anthropic.Tool[] = [
  {
    name: 'check_availability',
    description:
      'Check the salon calendar availability for a date range. Use when a customer asks about available appointment times. Returns a list of free time slots.',
    input_schema: {
      type: 'object' as const,
      properties: {
        start_time: { type: 'string', description: 'ISO 8601 start datetime' },
        end_time: { type: 'string', description: 'ISO 8601 end datetime' },
        service_name: {
          type: 'string',
          description:
            'Optional service name to scope availability to a specific service duration',
        },
      },
      required: ['start_time', 'end_time'],
    },
  },
  {
    name: 'book_appointment',
    description:
      'Attempt to book an appointment for the customer. Depending on the salon\'s connected booking system, this will either (a) directly create a confirmed booking and return the booking details, (b) return a one-time self-serve scheduling link the customer must click, or (c) return a handoff instruction if the salon cannot book automatically. Read the returned result carefully and respond to the customer appropriately.',
    input_schema: {
      type: 'object' as const,
      properties: {
        service_name: {
          type: 'string',
          description:
            'Name of the service the customer wants to book (must match one of the salon services listed in the system prompt)',
        },
        duration_minutes: {
          type: 'number',
          description: 'Duration of the service in minutes (from the salon services list)',
        },
        start_time: {
          type: 'string',
          description: 'Requested ISO 8601 start datetime for the appointment',
        },
        customer_name: {
          type: 'string',
          description: 'Customer name if known',
        },
        customer_contact: {
          type: 'string',
          description: 'Customer phone, email, or Instagram handle if known',
        },
        notes: {
          type: 'string',
          description: 'Any additional notes about the booking',
        },
      },
      required: ['service_name', 'duration_minutes', 'start_time'],
    },
  },
  {
    name: 'list_services',
    description:
      'List the services the salon offers (name, price, duration). Use when the customer asks what you offer. Note: services are also included in the system prompt, so only call this if the customer asks for a full list or wants details you do not already have.',
    input_schema: {
      type: 'object' as const,
      properties: {},
      required: [],
    },
  },
];

/** @deprecated Use BOOKING_TOOLS instead. Kept for one release as a compat alias. */
export const CALENDLY_TOOLS = BOOKING_TOOLS;

export const HANDOFF_TOOLS: Anthropic.Tool[] = [
  {
    name: 'request_handoff',
    description:
      'Escalate this conversation to a human staff member. Use when the customer needs human assistance.',
    input_schema: {
      type: 'object' as const,
      properties: {
        reason: { type: 'string', description: 'Brief reason for the handoff' },
      },
      required: ['reason'],
    },
  },
];

const MAX_TOOL_ITERATIONS = 5;

@Injectable()
export class AnthropicService {
  private readonly client: Anthropic | null;
  private readonly logger = new Logger(AnthropicService.name);

  constructor(private readonly configService: ConfigService<AppConfig, true>) {
    const apiKey = this.configService.get('anthropic.apiKey', { infer: true });
    this.client = apiKey ? new Anthropic({ apiKey }) : null;
    if (!this.client) {
      this.logger.warn('Anthropic API key not configured — AI responses disabled');
    }
  }

  buildSystemPrompt(
    salon: SalonContext,
    options?: { hasBooking?: boolean; bookingTier?: 'link' | 'api' | 'manual' },
  ): string {
    const lines: string[] = [`You are a helpful, friendly AI receptionist for "${salon.name}".`];

    if (salon.description) {
      lines.push(`About the salon: ${salon.description}`);
    }

    if (salon.tone) {
      lines.push(`Communication tone: ${salon.tone}`);
    }

    if (salon.services.length > 0) {
      lines.push('', 'Services offered:');
      for (const svc of salon.services) {
        const desc = svc.description ? ` — ${svc.description}` : '';
        lines.push(`- ${svc.name}: $${svc.price} (${svc.durationMinutes} min)${desc}`);
      }
    }

    if (salon.businessHours) {
      lines.push('', `Business hours: ${JSON.stringify(salon.businessHours)}`);
    }

    lines.push(
      '',
      'Guidelines:',
      '- Answer questions about services, pricing, and availability.',
      '- Be concise and helpful. Keep responses short for DM conversations.',
      '- If a question is outside your knowledge, politely say you will have a team member follow up.',
      '- Never make up information about services or pricing not listed above.',
    );

    if (options?.hasBooking) {
      if (options.bookingTier === 'link') {
        lines.push(
          '',
          'You can check availability and generate booking links using the available tools. The salon uses a link-based booking system: when a customer wants to book, call book_appointment and you will receive a self-serve scheduling URL to send them.',
        );
      } else if (options.bookingTier === 'api') {
        lines.push(
          '',
          'You can check availability and directly book appointments using the available tools. When a customer wants to book, first call check_availability to confirm the requested time is free, then call book_appointment with the service name, duration, time, and any customer details you have. The booking will be confirmed immediately.',
        );
      } else {
        lines.push(
          '',
          'You can check availability using the available tools. For actual booking, you will need to escalate to a team member via handoff — the salon does not support automatic booking.',
        );
      }
    }

    lines.push(
      '',
      'Human handoff guidelines:',
      '- Use the request_handoff tool when you detect any of the following:',
      '  * Customer complaints or expressions of dissatisfaction',
      '  * Complex requests beyond your knowledge (pricing negotiations, refund requests, custom packages)',
      '  * An explicit customer request to speak with a human or staff member',
      '  * Sensitive topics such as health concerns or allergic reactions',
      '- When you determine a handoff is needed, use the request_handoff tool with a brief reason. Do NOT send a holding message yourself — the system will handle that automatically.',
    );

    return lines.join('\n');
  }

  async generateResponse(
    systemPrompt: string,
    messages: ConversationMessage[],
    options?: {
      tools?: Anthropic.Tool[];
      onToolCall?: (name: string, input: Record<string, unknown>) => Promise<string>;
    },
  ): Promise<string> {
    if (!this.client) {
      throw new Error('Anthropic client not configured');
    }

    this.logger.debug(`Generating response with ${messages.length} messages in history`);

    const anthropicMessages: Anthropic.MessageParam[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    const tools = options?.tools;
    const onToolCall = options?.onToolCall;

    let iterations = 0;

    while (iterations < MAX_TOOL_ITERATIONS) {
      iterations++;

      const response = await this.client.messages.create({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 1024,
        system: systemPrompt,
        messages: anthropicMessages,
        ...(tools && tools.length > 0 ? { tools } : {}),
      });

      if (response.stop_reason === 'tool_use' && onToolCall) {
        const toolUseBlock = response.content.find(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        );

        if (!toolUseBlock) {
          throw new Error('stop_reason is tool_use but no tool_use block found');
        }

        this.logger.debug(`Tool call: ${toolUseBlock.name}`);

        const toolResult = await onToolCall(
          toolUseBlock.name,
          toolUseBlock.input as Record<string, unknown>,
        );

        // Append assistant turn (with tool_use) and the tool result turn
        anthropicMessages.push({ role: 'assistant', content: response.content });
        anthropicMessages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: toolUseBlock.id,
              content: toolResult,
            },
          ],
        });

        continue;
      }

      // end_turn or no tools — extract and return text
      const textBlock = response.content.find(
        (block): block is Anthropic.TextBlock => block.type === 'text',
      );
      if (!textBlock) {
        throw new Error('No text content in Anthropic response');
      }

      return textBlock.text;
    }

    throw new Error(`Tool-use loop exceeded max iterations (${MAX_TOOL_ITERATIONS})`);
  }
}
