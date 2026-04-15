import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import type { AppConfig } from '../../../../config/configuration.js';

/*
 * Image normalizer — runs a one-shot Claude vision call that transcribes
 * an appointment/customer screenshot into plain text. The extractor service
 * then parses that text as usual.
 *
 * We intentionally do not ask Claude to produce structured JSON here — OCR
 * and extraction are kept separate so the downstream pipeline (paste-text
 * → extractor) is identical for every input source. This also keeps the
 * vision prompt extremely small (cheap).
 *
 * Supported media types match Anthropic's vision API: JPEG, PNG, GIF, WebP.
 */

const VISION_MODEL = 'claude-haiku-4-5-20251001';
const MAX_OUTPUT_TOKENS = 2048;

export type SupportedImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

const SUPPORTED_MEDIA_TYPES: readonly SupportedImageMediaType[] = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
] as const;

export interface NormalizedImage {
  rawText: string;
  approxTokens: number;
  usage: { inputTokens: number; outputTokens: number };
}

export function isSupportedImageMediaType(mime: string): mime is SupportedImageMediaType {
  return (SUPPORTED_MEDIA_TYPES as readonly string[]).includes(mime);
}

@Injectable()
export class ImageNormalizerService {
  private readonly client: Anthropic | null;
  private readonly logger = new Logger(ImageNormalizerService.name);

  constructor(private readonly configService: ConfigService<AppConfig, true>) {
    const apiKey = this.configService.get('anthropic.apiKey', { infer: true });
    this.client = apiKey ? new Anthropic({ apiKey }) : null;
    if (!this.client) {
      this.logger.warn('Anthropic API key not configured — Smart Import image OCR disabled');
    }
  }

  /**
   * Transcribe an image buffer into plain text via Claude vision.
   * Callers must pass a media type that `isSupportedImageMediaType` accepts.
   */
  async normalize(input: {
    buffer: Buffer;
    mediaType: SupportedImageMediaType;
  }): Promise<NormalizedImage> {
    if (!this.client) {
      throw new Error('Anthropic client not configured for Smart Import image OCR');
    }
    if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) {
      throw new Error('Image buffer is empty');
    }

    const base64 = input.buffer.toString('base64');

    const response = await this.client.messages.create({
      model: VISION_MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: input.mediaType, data: base64 },
            },
            {
              type: 'text',
              text:
                'Transcribe every piece of appointment, booking, or customer data ' +
                'visible in this image into plain text, verbatim. Preserve names, ' +
                'phone numbers, emails, service names, and dates/times exactly as ' +
                'shown. One booking per line when possible. Do not add commentary ' +
                'or summarise — output only the transcribed data.',
            },
          ],
        },
      ],
    });

    this.logger.log(
      `Smart Import image OCR: in=${response.usage.input_tokens} out=${response.usage.output_tokens} tokens`,
    );

    const textBlock = response.content.find(
      (block): block is Anthropic.TextBlock => block.type === 'text',
    );
    const rawText = (textBlock?.text ?? '').trim();

    return {
      rawText,
      approxTokens: Math.ceil(rawText.length / 4),
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
    };
  }
}
