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

export const CALENDLY_TOOLS: Anthropic.Tool[] = [
  {
    name: 'check_availability',
    description:
      'Check the salon calendar availability for a date range. Use when a customer asks about available appointment times.',
    input_schema: {
      type: 'object' as const,
      properties: {
        start_time: { type: 'string', description: 'ISO 8601 start datetime' },
        end_time: { type: 'string', description: 'ISO 8601 end datetime' },
      },
      required: ['start_time', 'end_time'],
    },
  },
  {
    name: 'create_booking_link',
    description:
      'Create a one-time booking link for a customer. Use when a customer wants to book an appointment.',
    input_schema: {
      type: 'object' as const,
      properties: {
        event_type_uri: { type: 'string', description: 'The Calendly event type URI' },
      },
      required: ['event_type_uri'],
    },
  },
];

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

  buildSystemPrompt(salon: SalonContext, options?: { hasCalendly?: boolean }): string {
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

    if (options?.hasCalendly) {
      lines.push(
        '',
        'You can check availability and create booking links using the available tools. When a customer wants to book, first check availability, then create a booking link.',
      );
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
