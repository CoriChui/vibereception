import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { InstagramConnection } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import type { AppConfig } from '../../config/configuration.js';
import { decrypt, encrypt } from '../../common/crypto.js';
import { PrismaService } from '../../prisma/prisma.service.js';

interface FacebookTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
}

interface FacebookPageAccount {
  id: string;
  name: string;
  access_token: string;
}

interface FacebookAccountsResponse {
  data: FacebookPageAccount[];
}

interface FacebookPageIgResponse {
  instagram_business_account?: { id: string };
  id: string;
}

@Injectable()
export class InstagramService {
  private readonly logger = new Logger(InstagramService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  getAuthUrl(salonId: string): string {
    const appId = this.config.get('instagram.appId', { infer: true });
    const callbackUrl = this.config.get('instagram.callbackUrl', { infer: true });
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: callbackUrl,
      scope: 'instagram_basic,instagram_manage_messages,pages_manage_metadata,pages_show_list',
      response_type: 'code',
      state: salonId,
    });
    return `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`;
  }

  async handleCallback(code: string, salonId: string): Promise<InstagramConnection> {
    const appId = this.config.get('instagram.appId', { infer: true });
    const appSecret = this.config.get('instagram.appSecret', { infer: true });
    const callbackUrl = this.config.get('instagram.callbackUrl', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });

    // Step 1: Exchange code for short-lived token
    const tokenParams = new URLSearchParams({
      client_id: appId,
      redirect_uri: callbackUrl,
      client_secret: appSecret,
      code,
    });
    const shortTokenRes = await fetch(
      `https://graph.facebook.com/v21.0/oauth/access_token?${tokenParams.toString()}`,
      { method: 'POST' },
    );
    if (!shortTokenRes.ok) {
      const err = await shortTokenRes.text();
      this.logger.error('Short-lived token exchange failed', err);
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.INSTAGRAM.TOKEN_EXCHANGE_FAILED, message: 'Token exchange failed' },
        ],
      });
    }
    const shortTokenData = (await shortTokenRes.json()) as FacebookTokenResponse;
    const shortToken = shortTokenData.access_token;

    // Step 2: Exchange for long-lived token
    const longTokenParams = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: shortToken,
    });
    const longTokenRes = await fetch(
      `https://graph.facebook.com/v21.0/oauth/access_token?${longTokenParams.toString()}`,
    );
    if (!longTokenRes.ok) {
      const err = await longTokenRes.text();
      this.logger.error('Long-lived token exchange failed', err);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.INSTAGRAM.TOKEN_EXCHANGE_FAILED,
            message: 'Long-lived token exchange failed',
          },
        ],
      });
    }
    const longTokenData = (await longTokenRes.json()) as FacebookTokenResponse;
    const longToken = longTokenData.access_token;
    const expiresIn = longTokenData.expires_in;

    // Step 3: Get user's pages
    const accountsRes = await fetch(
      `https://graph.facebook.com/v21.0/me/accounts?access_token=${encodeURIComponent(longToken)}`,
    );
    if (!accountsRes.ok) {
      const err = await accountsRes.text();
      this.logger.error('Failed to fetch pages', err);
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.INSTAGRAM.OAUTH_FAILED, message: 'Failed to fetch Facebook pages' },
        ],
      });
    }
    const accountsData = (await accountsRes.json()) as FacebookAccountsResponse;
    const pages = accountsData.data ?? [];

    // Step 4: Find page with Instagram business account
    let foundPageId: string | null = null;
    let foundPageToken: string | null = null;
    let foundIgAccountId: string | null = null;

    for (const page of pages) {
      const pageRes = await fetch(
        `https://graph.facebook.com/v21.0/${page.id}?fields=instagram_business_account&access_token=${encodeURIComponent(page.access_token)}`,
      );
      if (!pageRes.ok) {
        continue;
      }
      const pageData = (await pageRes.json()) as FacebookPageIgResponse;
      if (pageData.instagram_business_account?.id) {
        foundPageId = page.id;
        foundPageToken = page.access_token;
        foundIgAccountId = pageData.instagram_business_account.id;
        break;
      }
    }

    // Step 5: No IG business account found
    if (!foundPageId || !foundPageToken || !foundIgAccountId) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.INSTAGRAM.NO_BUSINESS_ACCOUNT,
            message: 'No Instagram business account found',
          },
        ],
      });
    }

    // Step 6: Encrypt page access token
    const encryptedAccessToken = encrypt(foundPageToken, encryptionKey);

    // Step 7: Upsert InstagramConnection
    const tokenExpiresAt = expiresIn !== undefined ? new Date(Date.now() + expiresIn * 1000) : null;

    const connection = await this.prisma.instagramConnection.upsert({
      where: { salonId },
      create: {
        salonId,
        instagramAccountId: foundIgAccountId,
        pageId: foundPageId,
        encryptedAccessToken,
        ...(tokenExpiresAt !== null && { tokenExpiresAt }),
      },
      update: {
        instagramAccountId: foundIgAccountId,
        pageId: foundPageId,
        encryptedAccessToken,
        ...(tokenExpiresAt !== null && { tokenExpiresAt }),
        updatedAt: new Date(),
      },
    });

    return connection;
  }

  async disconnect(salonId: string): Promise<void> {
    await this.prisma.instagramConnection.delete({ where: { salonId } });
  }

  async getConnection(salonId: string): Promise<InstagramConnection | null> {
    return this.prisma.instagramConnection.findUnique({ where: { salonId } });
  }

  async findConnectionByIgAccountId(igAccountId: string) {
    return this.prisma.instagramConnection.findFirst({
      where: { instagramAccountId: igAccountId },
      include: { salon: true },
    });
  }

  async sendMessage(salonId: string, recipientId: string, text: string): Promise<void> {
    const connection = await this.prisma.instagramConnection.findUnique({ where: { salonId } });
    if (!connection) {
      this.logger.warn(`sendMessage: no connection for salon ${salonId}`);
      return;
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    let accessToken: string;
    try {
      accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);
    } catch (err) {
      this.logger.error('Failed to decrypt access token', err);
      return;
    }

    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(accessToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: { id: recipientId },
            message: { text },
          }),
        },
      );
      if (!res.ok) {
        const errBody = await res.text();
        this.logger.error(`sendMessage failed for salon ${salonId}: ${errBody}`);
      }
    } catch (err) {
      this.logger.error(`sendMessage fetch error for salon ${salonId}`, err);
    }
  }
}
