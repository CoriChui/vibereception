/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */

import { InstagramService } from '../instagram.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';

// Mock OpenAI before importing the service.
const mockTranscriptionCreate = jest.fn();
jest.mock('openai', () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      audio: {
        transcriptions: {
          create: mockTranscriptionCreate,
        },
      },
    })),
    toFile: jest.fn(async (data: unknown, name: string) => ({ data, name })),
  };
});

// Mock the crypto module: decrypt() is the identity function for tests.
jest.mock('../../../common/crypto.js', () => ({
  encrypt: (s: string) => s,
  decrypt: (s: string) => s,
}));

describe('InstagramService.transcribeVoiceMessage', () => {
  let service: InstagramService;
  let prisma: { instagramConnection: { findUnique: jest.Mock } };
  let config: { get: jest.Mock };

  const SALON_ID = '00000000-0000-4000-8000-000000000001';
  const AUDIO_URL = 'https://lookaside.instagram.com/voice/abc123.mp4';
  const FAKE_TOKEN = 'IGQVJtest-access-token';

  beforeEach(() => {
    jest.clearAllMocks();
    mockTranscriptionCreate.mockReset();

    prisma = {
      instagramConnection: {
        findUnique: jest.fn(),
      },
    };
    config = {
      get: jest.fn((key: string) => {
        if (key === 'encryptionKey') return 'test-encryption-key';
        if (key === 'groq.apiKey') return 'gsk-test-groq';
        return undefined;
      }),
    };

    service = new InstagramService(
      prisma as unknown as PrismaService,
      config as unknown as ConfigService<any, true>,
    );

    // Default: connection exists with encrypted token (decrypt is identity in mock)
    prisma.instagramConnection.findUnique.mockResolvedValue({
      salonId: SALON_ID,
      encryptedAccessToken: FAKE_TOKEN,
      instagramAccountId: 'ig-account-1',
    });

    // Default fetch: 200 with binary audio body
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(1024),
      headers: new Headers({ 'content-type': 'audio/mp4' }),
    }) as any;
  });

  it('returns the transcript text from OpenAI Whisper', async () => {
    mockTranscriptionCreate.mockResolvedValue({ text: 'Hello, I would like to book a haircut.' });

    const transcript = await service.transcribeVoiceMessage(SALON_ID, AUDIO_URL);

    expect(transcript).toBe('Hello, I would like to book a haircut.');
  });

  it('downloads the audio with the salon Instagram access token', async () => {
    mockTranscriptionCreate.mockResolvedValue({ text: 'anything' });

    await service.transcribeVoiceMessage(SALON_ID, AUDIO_URL);

    expect(global.fetch).toHaveBeenCalledWith(
      AUDIO_URL,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Bearer ${FAKE_TOKEN}`,
        }),
      }),
    );
  });

  it('calls Groq Whisper with the whisper-large-v3-turbo model', async () => {
    mockTranscriptionCreate.mockResolvedValue({ text: 'anything' });

    await service.transcribeVoiceMessage(SALON_ID, AUDIO_URL);

    expect(mockTranscriptionCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'whisper-large-v3-turbo' }),
    );
  });

  it('uses the Groq API host (api.groq.com) via the OpenAI-compatible base URL', async () => {
    mockTranscriptionCreate.mockResolvedValue({ text: 'anything' });
    const openAiModule = jest.requireMock('openai');
    const openAiCtor = (openAiModule as { default: jest.Mock }).default;

    await service.transcribeVoiceMessage(SALON_ID, AUDIO_URL);

    expect(openAiCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'gsk-test-groq',
        baseURL: expect.stringContaining('api.groq.com'),
      }),
    );
  });

  it('throws when the salon has no Instagram connection', async () => {
    prisma.instagramConnection.findUnique.mockResolvedValue(null);

    await expect(service.transcribeVoiceMessage(SALON_ID, AUDIO_URL)).rejects.toThrow();
  });

  it('throws when the audio download fails', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => 'not found',
    }) as any;

    await expect(service.transcribeVoiceMessage(SALON_ID, AUDIO_URL)).rejects.toThrow();
  });
});
