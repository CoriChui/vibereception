/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */

import { InstagramController } from '../instagram.controller';
import { InstagramService } from '../instagram.service';
import { ConversationService } from '../../conversation/conversation.service';
import { AuthService } from '../../../auth/auth.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';

const drainAsync = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('InstagramController.receiveWebhook — typing indicators', () => {
  let controller: InstagramController;
  let instagramService: {
    findConnectionByIgAccountId: jest.Mock;
    fetchUserName: jest.Mock;
    fetchUserProfile: jest.Mock;
    isConnectedAccountUsername: jest.Mock;
    sendMessage: jest.Mock;
    sendSenderAction: jest.Mock;
    transcribeVoiceMessage: jest.Mock;
  };
  let conversationService: {
    processInboundMessage: jest.Mock;
    findAssignedTo: jest.Mock;
  };

  const SALON_ID = 'salon-1';
  const IG_ACCOUNT_ID = 'recipient-ig-1';
  const SENDER_ID = 'user-igsid-1';

  beforeEach(() => {
    instagramService = {
      findConnectionByIgAccountId: jest.fn().mockResolvedValue({ salon: { id: SALON_ID } }),
      fetchUserName: jest.fn().mockResolvedValue('Alice'),
      fetchUserProfile: jest.fn().mockResolvedValue({ name: 'Alice', username: 'alice_real' }),
      isConnectedAccountUsername: jest.fn().mockResolvedValue(false),
      sendMessage: jest.fn().mockResolvedValue(undefined),
      sendSenderAction: jest.fn().mockResolvedValue(undefined),
      transcribeVoiceMessage: jest.fn().mockResolvedValue('hello'),
    };
    conversationService = {
      processInboundMessage: jest.fn().mockResolvedValue({
        handedOff: false,
        assistantContent: 'Hi, how can I help?',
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

  const callWebhook = (msg: any) => {
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
    controller.receiveWebhook(
      {
        entry: [
          {
            messaging: [
              {
                sender: { id: SENDER_ID },
                recipient: { id: IG_ACCOUNT_ID },
                message: msg,
              },
            ],
          },
        ],
      } as any,
      res as any,
    );
  };

  it('sends mark_seen and typing_on before the AI processes a text message', async () => {
    callWebhook({ mid: 'mid-1', text: 'hello there' });
    await drainAsync();

    expect(instagramService.sendSenderAction).toHaveBeenCalledWith(
      SALON_ID,
      SENDER_ID,
      'mark_seen',
    );
    expect(instagramService.sendSenderAction).toHaveBeenCalledWith(
      SALON_ID,
      SENDER_ID,
      'typing_on',
    );

    // The mark_seen + typing_on calls happen BEFORE processInboundMessage.
    const sendActionCalls = instagramService.sendSenderAction.mock.invocationCallOrder;
    const processCalls = conversationService.processInboundMessage.mock.invocationCallOrder;
    expect(sendActionCalls[0]).toBeLessThan(processCalls[0]);
    expect(sendActionCalls[1]).toBeLessThan(processCalls[0]);
  });

  it('also sends typing_on for voice messages (before transcription)', async () => {
    callWebhook({
      mid: 'mid-2',
      attachments: [{ type: 'audio', payload: { url: 'https://x/voice.mp4' } }],
    });
    await drainAsync();

    expect(instagramService.sendSenderAction).toHaveBeenCalledWith(
      SALON_ID,
      SENDER_ID,
      'typing_on',
    );
  });

  it('still sends mark_seen but skips typing_on when conversation.assignedTo === HUMAN', async () => {
    conversationService.findAssignedTo = jest.fn().mockResolvedValue('HUMAN');

    callWebhook({ mid: 'mid-human', text: 'hi I need to reschedule' });
    await drainAsync();

    expect(instagramService.sendSenderAction).toHaveBeenCalledWith(
      SALON_ID,
      SENDER_ID,
      'mark_seen',
    );
    expect(instagramService.sendSenderAction).not.toHaveBeenCalledWith(
      SALON_ID,
      SENDER_ID,
      'typing_on',
    );
  });

  it('does not send sender actions when there is no connection for the recipient', async () => {
    instagramService.findConnectionByIgAccountId.mockResolvedValue(null);
    callWebhook({ mid: 'mid-3', text: 'hi' });
    await drainAsync();

    expect(instagramService.sendSenderAction).not.toHaveBeenCalled();
  });

  describe('loop guard — sender is another connected account', () => {
    beforeEach(() => {
      // The sender resolves to a username that belongs to a connected salon
      // (e.g. our own outreach account DMing a customer salon).
      instagramService.fetchUserProfile = jest
        .fn()
        .mockResolvedValue({ name: 'VibeReception', username: 'vibe_reception' });
      instagramService.isConnectedAccountUsername = jest.fn().mockResolvedValue(true);
    });

    it('skips read receipt, typing, and AI reply entirely', async () => {
      callWebhook({ mid: 'mid-loop', text: 'Здравствуйте' });
      await drainAsync();

      expect(instagramService.isConnectedAccountUsername).toHaveBeenCalledWith('vibe_reception');
      expect(instagramService.sendSenderAction).not.toHaveBeenCalled();
      expect(conversationService.processInboundMessage).not.toHaveBeenCalled();
      expect(instagramService.sendMessage).not.toHaveBeenCalled();
    });

    it('still replies normally when the sender is a real (non-connected) user', async () => {
      instagramService.isConnectedAccountUsername = jest.fn().mockResolvedValue(false);

      callWebhook({ mid: 'mid-real', text: 'hi, do you have slots today?' });
      await drainAsync();

      expect(conversationService.processInboundMessage).toHaveBeenCalled();
      expect(instagramService.sendMessage).toHaveBeenCalled();
    });
  });
});
