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

  buildSystemPrompt(salon: SalonContext): string {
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

    return lines.join('\n');
  }

  async generateResponse(systemPrompt: string, messages: ConversationMessage[]): Promise<string> {
    if (!this.client) {
      throw new Error('Anthropic client not configured');
    }

    this.logger.debug(`Generating response with ${messages.length} messages in history`);

    const response = await this.client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      system: systemPrompt,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    });

    const textBlock = response.content.find((block) => block.type === 'text');
    if (!textBlock || textBlock.type !== 'text') {
      throw new Error('No text content in Anthropic response');
    }

    return textBlock.text;
  }
}
