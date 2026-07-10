/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument */

import { InstagramController } from '../instagram.controller';
import { InstagramService } from '../instagram.service';
import { ConversationService } from '../../conversation/conversation.service';
import { AuthService } from '../../../auth/auth.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { ConversationChannel } from '@prisma/client';

// Drain pending microtasks / setImmediate-scheduled async work spawned by the
// webhook handler (the controller fires-and-forgets via `void (async () => …)`).
const drainAsync = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('InstagramController.receiveWebhook — voice attachment', () => {
  let controller: InstagramController;
  let instagramService: {
    findConnectionByIgAccountId: jest.Mock;
    fetchUserName: jest.Mock;
    fetchUserProfile: jest.Mock;
    isConnectedAccountUsername: jest.Mock;
    transcribeVoiceMessage: jest.Mock;
    sendMessage: jest.Mock;
    sendSenderAction: jest.Mock;
  };
  let conversationService: {
    processInboundMessage: jest.Mock;
    findAssignedTo: jest.Mock;
  };

  const IG_ACCOUNT_ID = 'recipient-ig-1';
  const SENDER_ID = 'sender-igsid';
  const SALON_ID = 'salon-uuid';
  const AUDIO_URL = 'https://lookaside.instagram.com/voice/xyz.mp4';
  const TRANSCRIPT = 'I would like to book an appointment for tomorrow at 3pm';

  beforeEach(() => {
    instagramService = {
      findConnectionByIgAccountId: jest.fn().mockResolvedValue({ salon: { id: SALON_ID } }),
      fetchUserName: jest.fn().mockResolvedValue('Alice'),
      fetchUserProfile: jest.fn().mockResolvedValue({ name: 'Alice' }),
      isConnectedAccountUsername: jest.fn().mockResolvedValue(false),
      transcribeVoiceMessage: jest.fn().mockResolvedValue(TRANSCRIPT),
      sendMessage: jest.fn().mockResolvedValue(undefined),
      sendSenderAction: jest.fn().mockResolvedValue(undefined),
    };
    conversationService = {
      processInboundMessage: jest.fn().mockResolvedValue({
        handedOff: false,
        assistantContent: 'Sure! Tomorrow at 3pm works.',
      }),
      findAssignedTo: jest.fn().mockResolvedValue('AI'),
    };

    controller = new InstagramController(
      instagramService as unknown as InstagramService,
      conversationService as unknown as ConversationService,
      {} as unknown as AuthService,
      {} as unknown as PrismaService,
      {} as unknown as ConfigService<any, true>,
    );
  });

  it('transcribes audio attachments and feeds the transcript into the conversation', async () => {
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };

    controller.receiveWebhook(
      {
        entry: [
          {
            messaging: [
              {
                sender: { id: SENDER_ID },
                recipient: { id: IG_ACCOUNT_ID },
                message: {
                  mid: 'mid-1',
                  attachments: [{ type: 'audio', payload: { url: AUDIO_URL } }],
                },
              },
            ],
          },
        ],
      } as any,
      res as any,
    );

    await drainAsync();

    expect(instagramService.transcribeVoiceMessage).toHaveBeenCalledWith(SALON_ID, AUDIO_URL);
    expect(conversationService.processInboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        salonId: SALON_ID,
        externalUserId: SENDER_ID,
        channel: ConversationChannel.INSTAGRAM,
        content: TRANSCRIPT,
      }),
    );
    expect(instagramService.sendMessage).toHaveBeenCalledWith(
      SALON_ID,
      SENDER_ID,
      'Sure! Tomorrow at 3pm works.',
    );
  });

  it('still handles plain text messages without calling transcribeVoiceMessage', async () => {
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };

    controller.receiveWebhook(
      {
        entry: [
          {
            messaging: [
              {
                sender: { id: SENDER_ID },
                recipient: { id: IG_ACCOUNT_ID },
                message: { mid: 'mid-2', text: 'hi there' },
              },
            ],
          },
        ],
      } as any,
      res as any,
    );

    await drainAsync();

    expect(instagramService.transcribeVoiceMessage).not.toHaveBeenCalled();
    expect(conversationService.processInboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'hi there' }),
    );
  });

  it('skips events that have neither text nor audio attachment', async () => {
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };

    controller.receiveWebhook(
      {
        entry: [
          {
            messaging: [
              {
                sender: { id: SENDER_ID },
                recipient: { id: IG_ACCOUNT_ID },
                message: {
                  mid: 'mid-3',
                  attachments: [{ type: 'image', payload: { url: 'http://x/img.jpg' } }],
                },
              },
            ],
          },
        ],
      } as any,
      res as any,
    );

    await drainAsync();

    expect(instagramService.transcribeVoiceMessage).not.toHaveBeenCalled();
    expect(conversationService.processInboundMessage).not.toHaveBeenCalled();
  });

  it('sends a fallback DM when transcription fails', async () => {
    instagramService.transcribeVoiceMessage.mockRejectedValue(new Error('whisper down'));
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };

    controller.receiveWebhook(
      {
        entry: [
          {
            messaging: [
              {
                sender: { id: SENDER_ID },
                recipient: { id: IG_ACCOUNT_ID },
                message: {
                  mid: 'mid-4',
                  attachments: [{ type: 'audio', payload: { url: AUDIO_URL } }],
                },
              },
            ],
          },
        ],
      } as any,
      res as any,
    );

    await drainAsync();

    expect(conversationService.processInboundMessage).not.toHaveBeenCalled();
    expect(instagramService.sendMessage).toHaveBeenCalledWith(
      SALON_ID,
      SENDER_ID,
      expect.stringMatching(/voice message|hear|type/i),
    );
  });
});
