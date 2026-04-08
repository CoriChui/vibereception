import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { InstagramConnection } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import type { AppConfig } from '../../config/configuration.js';
import { decrypt, encrypt } from '../../common/crypto.js';
import { PrismaService } from '../../prisma/prisma.service.js';

// Instagram API with Instagram Login (the newer flow, not Facebook Login).
// Docs: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/

interface ShortLivedTokenResponse {
  access_token: string;
  user_id: number | string;
  permissions?: string[];
}

interface LongLivedTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

interface InstagramUserProfileResponse {
  id: string;
  username?: string;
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
      scope:
        'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments',
      response_type: 'code',
      state: salonId,
    });
    return `https://www.instagram.com/oauth/authorize?${params.toString()}`;
  }

  /**
   * Exchange an OAuth authorization code for a long-lived Instagram access token.
   * Returns the token, IG user ID, and (best-effort) username.
   * Used by both the connect-account flow (handleCallback) and the sign-in flow (auth service).
   */
  async exchangeCodeForAccessToken(code: string): Promise<{
    accessToken: string;
    expiresIn: number;
    igUserId: string;
    username: string | null;
  }> {
    const appId = this.config.get('instagram.appId', { infer: true });
    const appSecret = this.config.get('instagram.appSecret', { infer: true });
    const callbackUrl = this.config.get('instagram.callbackUrl', { infer: true });

    // Step 1: Exchange code for short-lived token (POST form-encoded body, not query params)
    const shortTokenBody = new URLSearchParams({
      client_id: appId,
      client_secret: appSecret,
      grant_type: 'authorization_code',
      redirect_uri: callbackUrl,
      code,
    });
    const shortTokenRes = await fetch('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: shortTokenBody.toString(),
    });
    if (!shortTokenRes.ok) {
      const err = await shortTokenRes.text();
      this.logger.error('Short-lived token exchange failed', err);
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.INSTAGRAM.TOKEN_EXCHANGE_FAILED, message: 'Token exchange failed' },
        ],
      });
    }
    // Parse as text so we can extract user_id as a string. Instagram returns
    // user_id as a JSON number, and IDs exceed Number.MAX_SAFE_INTEGER (17
    // digits vs JS's 16-digit precision limit), so JSON.parse would silently
    // round the last digit. We pluck it out with a regex instead.
    const shortTokenText = await shortTokenRes.text();
    const shortTokenData = JSON.parse(shortTokenText) as ShortLivedTokenResponse;
    const shortToken = shortTokenData.access_token;
    const userIdMatch = shortTokenText.match(/"user_id"\s*:\s*(\d+)/);
    const igUserId = userIdMatch ? userIdMatch[1] : String(shortTokenData.user_id);

    // Step 2: Exchange short-lived for long-lived token (60 days)
    const longTokenParams = new URLSearchParams({
      grant_type: 'ig_exchange_token',
      client_secret: appSecret,
      access_token: shortToken,
    });
    const longTokenRes = await fetch(
      `https://graph.instagram.com/access_token?${longTokenParams.toString()}`,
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
    const longTokenData = (await longTokenRes.json()) as LongLivedTokenResponse;
    const longToken = longTokenData.access_token;
    const expiresIn = longTokenData.expires_in;

    // Step 3: Fetch the canonical profile id + username. The Graph API returns
    // `id` as a JSON string here, so no precision issue — we prefer this over
    // the numeric `user_id` from the token exchange response.
    let username: string | null = null;
    let canonicalId: string | null = null;
    try {
      const profileRes = await fetch(
        `https://graph.instagram.com/v25.0/me?fields=id,username&access_token=${encodeURIComponent(longToken)}`,
      );
      if (profileRes.ok) {
        const profileData = (await profileRes.json()) as InstagramUserProfileResponse;
        username = profileData.username ?? null;
        canonicalId = profileData.id ?? null;
      }
    } catch (err) {
      this.logger.warn('Failed to fetch IG profile (non-fatal)', err);
    }

    return {
      accessToken: longToken,
      expiresIn,
      igUserId: canonicalId ?? igUserId,
      username,
    };
  }

  async handleCallback(code: string, salonId: string): Promise<InstagramConnection> {
    const encryptionKey = this.config.get('encryptionKey', { infer: true });

    const { accessToken, expiresIn, igUserId, username } =
      await this.exchangeCodeForAccessToken(code);

    // Encrypt token
    const encryptedAccessToken = encrypt(accessToken, encryptionKey);
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);

    // Upsert InstagramConnection
    // Note: pageId is a legacy field from the Facebook Login flow. The Instagram API
    // with Instagram Login does not use Facebook Pages, so we store an empty string.
    // A future migration can make this field nullable.
    const connection = await this.prisma.instagramConnection.upsert({
      where: { salonId },
      create: {
        salonId,
        instagramAccountId: igUserId,
        instagramUsername: username,
        pageId: '',
        encryptedAccessToken,
        tokenExpiresAt,
      },
      update: {
        instagramAccountId: igUserId,
        instagramUsername: username,
        encryptedAccessToken,
        tokenExpiresAt,
      },
    });

    // Subscribe the account to message webhooks so Meta delivers incoming DMs
    // to our /api/instagram/webhook endpoint. Non-fatal on failure.
    await this.subscribeToWebhooks(accessToken);

    return connection;
  }

  /**
   * Subscribe the authenticated Instagram account to message webhooks.
   *
   * With the Instagram Login API, OAuth by itself only grants us a token — we
   * still have to explicitly tell Meta "send DM events for this account to our
   * registered webhook URL". Without this call, the app-level webhook in the
   * Meta dashboard exists but no events are ever delivered.
   *
   * Docs: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/webhooks
   */
  async subscribeToWebhooks(accessToken: string): Promise<boolean> {
    try {
      const params = new URLSearchParams({
        subscribed_fields: 'messages',
        access_token: accessToken,
      });
      const res = await fetch(
        `https://graph.instagram.com/v25.0/me/subscribed_apps?${params.toString()}`,
        { method: 'POST' },
      );
      const body = await res.text();
      if (!res.ok) {
        this.logger.error(`Webhook subscription failed (HTTP ${res.status}): ${body}`);
        return false;
      }
      this.logger.log(`Webhook subscription succeeded: ${body}`);
      return true;
    } catch (err) {
      this.logger.error('Webhook subscription error', err);
      return false;
    }
  }

  /**
   * Subscribe an existing connection to webhooks — used as a one-off recovery
   * path for connections created before the auto-subscribe was wired in.
   */
  async subscribeExistingConnection(salonId: string): Promise<boolean> {
    const connection = await this.prisma.instagramConnection.findUnique({ where: { salonId } });
    if (!connection) {
      this.logger.warn(`subscribeExistingConnection: no connection for salon ${salonId}`);
      return false;
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);
    return this.subscribeToWebhooks(accessToken);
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
        `https://graph.instagram.com/v25.0/${connection.instagramAccountId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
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
