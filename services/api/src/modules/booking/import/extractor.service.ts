import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import type { AppConfig } from '../../../config/configuration.js';

/*
 * Extractor service — turns normalized booking data (CSV rows or pasted
 * free-form text) into a structured ExtractedRecords payload using Claude
 * Haiku and tool-use forced output.
 *
 * Privacy note: customer PII (names, phones, emails) is sent to the
 * Anthropic API for extraction. This is intentional — see the user-facing
 * consent checkbox enforced by the SmartImport commit endpoint. Token
 * usage is logged per call for cost observability.
 *
 * Why Haiku: the input is short (a CSV or a paragraph of pasted text),
 * the schema is simple, and we want this cheap and fast. Sonnet would be
 * overkill.
 */

const EXTRACTION_MODEL = 'claude-haiku-4-5-20251001';
const MAX_OUTPUT_TOKENS = 4096;

export interface ExtractedBooking {
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  serviceName: string | null;
  durationMinutes: number | null;
  startTime: string | null; // ISO 8601, may be null if extractor couldn't parse
  notes: string | null;
}

export interface ExtractedRecords {
  bookings: ExtractedBooking[];
  /** Rows the LLM could not interpret as bookings, with a reason. */
  skipped: Array<{ reason: string; raw: string }>;
  /** Token usage so the import job can record cost. */
  usage: { inputTokens: number; outputTokens: number };
}

const EXTRACTION_TOOL: Anthropic.Tool = {
  name: 'submit_extracted_bookings',
  description:
    'Submit the structured list of bookings extracted from the input. Each booking represents one upcoming or past appointment. Return null for any field that cannot be confidently parsed — never invent data.',
  input_schema: {
    type: 'object' as const,
    properties: {
      bookings: {
        type: 'array',
        description: 'Every appointment found in the input.',
        items: {
          type: 'object',
          properties: {
            customer_name: { type: ['string', 'null'] },
            customer_phone: { type: ['string', 'null'] },
            customer_email: { type: ['string', 'null'] },
            service_name: { type: ['string', 'null'] },
            duration_minutes: { type: ['number', 'null'] },
            start_time: {
              type: ['string', 'null'],
              description: 'ISO 8601 datetime in the salon timezone, or null if not parseable',
            },
            notes: { type: ['string', 'null'] },
          },
          required: [
            'customer_name',
            'customer_phone',
            'customer_email',
            'service_name',
            'duration_minutes',
            'start_time',
            'notes',
          ],
        },
      },
      skipped: {
        type: 'array',
        description: 'Rows or fragments that could not be parsed as bookings.',
        items: {
          type: 'object',
          properties: {
            reason: { type: 'string' },
            raw: { type: 'string' },
          },
          required: ['reason', 'raw'],
        },
      },
    },
    required: ['bookings', 'skipped'],
  },
};

@Injectable()
export class ExtractorService {
  private readonly client: Anthropic | null;
  private readonly logger = new Logger(ExtractorService.name);

  constructor(private readonly configService: ConfigService<AppConfig, true>) {
    const apiKey = this.configService.get('anthropic.apiKey', { infer: true });
    this.client = apiKey ? new Anthropic({ apiKey }) : null;
    if (!this.client) {
      this.logger.warn('Anthropic API key not configured — Smart Import extraction disabled');
    }
  }

  /**
   * Extract bookings from a normalized text payload using Claude Haiku.
   * The salon timezone is passed in so the LLM can produce ISO datetimes
   * anchored in the salon's local time.
   */
  async extract(input: {
    rawText: string;
    salonTimezone: string;
    salonName: string;
    knownServices?: Array<{ name: string; durationMinutes: number }>;
  }): Promise<ExtractedRecords> {
    if (!this.client) {
      throw new Error('Anthropic client not configured for Smart Import');
    }

    const systemPrompt = this.buildSystemPrompt(input);
    const userPrompt = `Extract every appointment from the following data. Skip rows that look like headers or do not represent a booking.\n\n---\n${input.rawText}\n---`;

    const response = await this.client.messages.create({
      model: EXTRACTION_MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: systemPrompt,
      tools: [EXTRACTION_TOOL],
      tool_choice: { type: 'tool', name: EXTRACTION_TOOL.name },
      messages: [{ role: 'user', content: userPrompt }],
    });

    this.logger.log(
      `Smart Import extraction: in=${response.usage.input_tokens} out=${response.usage.output_tokens} tokens`,
    );

    const toolUse = response.content.find(
      (block): block is Anthropic.ToolUseBlock =>
        block.type === 'tool_use' && block.name === EXTRACTION_TOOL.name,
    );

    if (!toolUse) {
      this.logger.warn('Smart Import extractor returned no tool_use block');
      return {
        bookings: [],
        skipped: [{ reason: 'LLM returned no extraction', raw: input.rawText.slice(0, 500) }],
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
        },
      };
    }

    const parsed = toolUse.input as {
      bookings?: Array<Record<string, unknown>>;
      skipped?: Array<{ reason?: string; raw?: string }>;
    };

    return {
      bookings: (parsed.bookings ?? []).map((b) => ({
        customerName: stringOrNull(b.customer_name),
        customerPhone: stringOrNull(b.customer_phone),
        customerEmail: stringOrNull(b.customer_email),
        serviceName: stringOrNull(b.service_name),
        durationMinutes: numberOrNull(b.duration_minutes),
        startTime: stringOrNull(b.start_time),
        notes: stringOrNull(b.notes),
      })),
      skipped: (parsed.skipped ?? []).map((s) => ({
        reason: typeof s.reason === 'string' ? s.reason : 'unknown',
        raw: typeof s.raw === 'string' ? s.raw : '',
      })),
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
    };
  }

  private buildSystemPrompt(input: {
    salonTimezone: string;
    salonName: string;
    knownServices?: Array<{ name: string; durationMinutes: number }>;
  }): string {
    const lines = [
      `You are an extraction assistant for "${input.salonName}", a beauty salon.`,
      `The salon's timezone is ${input.salonTimezone}. All datetimes you produce must be ISO 8601 strings anchored in that timezone (with offset, e.g. 2026-04-15T10:00:00-04:00).`,
      '',
      'Rules:',
      '- Only extract appointments. Skip rows that look like headers, totals, or notes.',
      '- Return null for any field you cannot confidently parse — never guess.',
      '- Phone numbers should preserve their original formatting; do not normalize.',
      '- For service_name, prefer matching one of the known salon services if listed below.',
      '- If duration is not explicit, infer from the matched salon service. If no match, use null.',
      '- Always call the submit_extracted_bookings tool exactly once with your full result.',
    ];

    if (input.knownServices && input.knownServices.length > 0) {
      lines.push('', 'Known salon services:');
      for (const svc of input.knownServices) {
        lines.push(`- ${svc.name} (${svc.durationMinutes} min)`);
      }
    }

    return lines.join('\n');
  }
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value;
}
