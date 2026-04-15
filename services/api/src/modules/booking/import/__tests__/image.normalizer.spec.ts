/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import { resolve } from 'path';
import { ImageNormalizerService, isSupportedImageMediaType } from '../normalizers/image.normalizer';

/**
 * Unit tests for the image normalizer. We don't want to hit the real
 * Anthropic API in tests, so we stub `this.client.messages.create` on the
 * service instance with a fake that returns a deterministic response.
 */

function makeService(opts: { withApiKey: boolean }): {
  service: ImageNormalizerService;
  mockCreate: jest.Mock;
} {
  const cfg = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'anthropic.apiKey') return opts.withApiKey ? 'test-key' : '';
      return undefined;
    }),
  } as unknown as ConfigService;

  const service = new ImageNormalizerService(cfg as never);

  // Override the internal client with a minimal spy so we can assert
  // prompt shape + buffer encoding without hitting the network.
  const mockCreate = jest.fn().mockResolvedValue({
    content: [{ type: 'text', text: 'Sarah Smith haircut Thursday 2pm' }],
    usage: { input_tokens: 120, output_tokens: 18 },
  });
  (service as unknown as { client: { messages: { create: jest.Mock } } | null }).client = {
    messages: { create: mockCreate },
  };

  return { service, mockCreate };
}

describe('isSupportedImageMediaType', () => {
  it.each(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])('accepts %s', (mime) => {
    expect(isSupportedImageMediaType(mime)).toBe(true);
  });
  it.each(['image/bmp', 'image/tiff', 'application/pdf', 'text/plain', ''])(
    'rejects %s',
    (mime) => {
      expect(isSupportedImageMediaType(mime)).toBe(false);
    },
  );
});

describe('ImageNormalizerService.normalize', () => {
  const fixturesDir = resolve(__dirname, 'fixtures');

  it('returns transcribed text and token usage from the Claude vision response', async () => {
    const buffer = await fs.readFile(resolve(fixturesDir, 'sample-booking.png'));
    const { service, mockCreate } = makeService({ withApiKey: true });

    const result = await service.normalize({ buffer, mediaType: 'image/png' });

    expect(result.rawText).toBe('Sarah Smith haircut Thursday 2pm');
    expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 18 });
    expect(result.approxTokens).toBeGreaterThan(0);

    // Ensure the image was sent base64-encoded with the correct media_type
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const call = mockCreate.mock.calls[0][0] as {
      messages: Array<{
        content: Array<{ type: string; source?: { media_type?: string; data?: string } }>;
      }>;
    };
    const imageBlock = call.messages[0].content.find((b) => b.type === 'image');
    expect(imageBlock?.source?.media_type).toBe('image/png');
    expect(imageBlock?.source?.data).toBe(buffer.toString('base64'));
  });

  it('rejects an empty buffer', async () => {
    const { service } = makeService({ withApiKey: true });
    await expect(
      service.normalize({ buffer: Buffer.alloc(0), mediaType: 'image/png' }),
    ).rejects.toThrow('Image buffer is empty');
  });

  it('throws when no Anthropic key is configured', async () => {
    const cfg = {
      get: jest.fn().mockReturnValue(''),
    } as unknown as ConfigService;
    const service = new ImageNormalizerService(cfg as never);
    await expect(
      service.normalize({ buffer: Buffer.from([1, 2, 3]), mediaType: 'image/png' }),
    ).rejects.toThrow('Anthropic client not configured');
  });
});
