/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */

import { InstagramService } from '../instagram.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';

jest.mock('../../../common/crypto.js', () => ({
  encrypt: (s: string) => s,
  decrypt: (s: string) => s,
}));

describe('InstagramService.sendSenderAction', () => {
  let service: InstagramService;
  let prisma: { instagramConnection: { findUnique: jest.Mock } };
  let config: { get: jest.Mock };

  const SALON_ID = 'salon-1';
  const RECIPIENT_ID = 'user-igsid-1';
  const IG_ACCOUNT_ID = 'salon-ig-1';
  const ACCESS_TOKEN = 'IGQVJtoken';

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      instagramConnection: {
        findUnique: jest.fn().mockResolvedValue({
          salonId: SALON_ID,
          encryptedAccessToken: ACCESS_TOKEN,
          instagramAccountId: IG_ACCOUNT_ID,
        }),
      },
    };
    config = {
      get: jest.fn(() => 'test-encryption-key'),
    };

    service = new InstagramService(
      prisma as unknown as PrismaService,
      config as unknown as ConfigService<any, true>,
    );

    global.fetch = jest.fn().mockResolvedValue({ ok: true, text: async () => '{}' }) as any;
  });

  it('POSTs typing_on to the messages endpoint with the salon access token', async () => {
    await service.sendSenderAction(SALON_ID, RECIPIENT_ID, 'typing_on');

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/${IG_ACCOUNT_ID}/messages`),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Bearer ${ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          recipient: { id: RECIPIENT_ID },
          sender_action: 'typing_on',
        }),
      }),
    );
  });

  it('POSTs mark_seen with the right body', async () => {
    await service.sendSenderAction(SALON_ID, RECIPIENT_ID, 'mark_seen');

    expect(global.fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({
          recipient: { id: RECIPIENT_ID },
          sender_action: 'mark_seen',
        }),
      }),
    );
  });

  it('no-ops silently when the salon has no Instagram connection', async () => {
    prisma.instagramConnection.findUnique.mockResolvedValue(null);

    await expect(
      service.sendSenderAction(SALON_ID, RECIPIENT_ID, 'typing_on'),
    ).resolves.toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not throw when the Instagram API returns an error', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'server error',
    }) as any;

    await expect(
      service.sendSenderAction(SALON_ID, RECIPIENT_ID, 'typing_on'),
    ).resolves.toBeUndefined();
  });
});
