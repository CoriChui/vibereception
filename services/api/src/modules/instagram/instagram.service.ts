import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { InstagramConnection } from '@prisma/client';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI, { toFile } from 'openai';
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

interface _InstagramUserProfileResponse {
  id: string;
  username?: string;
}

interface InstagramFullProfileResponse {
  id: string;
  username?: string;
  name?: string;
  biography?: string;
  profile_picture_url?: string;
  website?: string;
  followers_count?: number;
  media_count?: number;
}

interface InstagramMediaItem {
  id: string;
  caption?: string;
  timestamp?: string;
  media_type?: string;
}

interface InstagramMediaResponse {
  data?: InstagramMediaItem[];
}

export interface ExtractedSalonProfile {
  name: string;
  description: string | null;
  phone: string | null;
  address: string | null;
  tone: string | null;
  services: Array<{
    name: string;
    price: string | null;
    durationMinutes: number | null;
    description: string | null;
  }>;
  businessHours: Record<string, unknown> | null;
  instagramBio: string | null;
  followerCount: number | null;
  profilePictureUrl: string | null;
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
    displayName: string | null;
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
    this.logger.log(
      `[ig-debug] short-lived token len=${shortToken?.length ?? 0} prefix=${shortToken?.slice(0, 12) ?? ''}... igUserId=${igUserId}`,
    );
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

    // Step 3: Fetch the canonical profile id + username. The Graph API `/me`
    // returns two IDs: `id` (app-scoped) and `user_id` (the Instagram-scoped
    // ID used in webhook payloads as sender/recipient). We must store `user_id`
    // so that `findConnectionByIgAccountId` can match inbound webhook events.
    let username: string | null = null;
    let displayName: string | null = null;
    let canonicalId: string | null = null;
    try {
      const profileRes = await fetch(
        `https://graph.instagram.com/v25.0/me?fields=id,username,name,user_id&access_token=${encodeURIComponent(longToken)}`,
      );
      if (profileRes.ok) {
        const profileData = (await profileRes.json()) as Record<string, unknown>;
        username = (profileData.username as string) ?? null;
        displayName = (profileData.name as string) ?? null;
        canonicalId = (profileData.user_id as string) ?? (profileData.id as string) ?? null;
      }
    } catch (err) {
      this.logger.warn('Failed to fetch IG profile (non-fatal)', err);
    }

    return {
      accessToken: longToken,
      expiresIn,
      igUserId: canonicalId ?? igUserId,
      username,
      displayName,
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

  async extractSalonProfile(salonId: string): Promise<ExtractedSalonProfile> {
    const connection = await this.prisma.instagramConnection.findUnique({ where: { salonId } });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.INSTAGRAM.CONNECTION_NOT_FOUND,
            message: 'Instagram not connected',
          },
        ],
      });
    }

    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    let accessToken: string;
    try {
      accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);
    } catch (err) {
      this.logger.error('Failed to decrypt Instagram access token for profile extraction', err);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.INSTAGRAM.PROFILE_EXTRACTION_FAILED,
            message: 'Could not decrypt Instagram access token',
          },
        ],
      });
    }

    // Fetch Instagram profile
    let profile: InstagramFullProfileResponse | null = null;
    try {
      const profileRes = await fetch(
        `https://graph.instagram.com/v22.0/me?fields=id,username,name,biography,profile_picture_url,website,followers_count,media_count&access_token=${encodeURIComponent(accessToken)}`,
      );
      if (profileRes.ok) {
        profile = (await profileRes.json()) as InstagramFullProfileResponse;
      } else {
        const errBody = await profileRes.text();
        this.logger.error(`Instagram profile fetch failed (HTTP ${profileRes.status}): ${errBody}`);
      }
    } catch (err) {
      this.logger.error('Instagram profile fetch error', err);
    }

    // Fetch recent posts
    let postCaptions: string[] = [];
    try {
      const mediaRes = await fetch(
        `https://graph.instagram.com/v22.0/me/media?fields=id,caption,timestamp,media_type&limit=12&access_token=${encodeURIComponent(accessToken)}`,
      );
      if (mediaRes.ok) {
        const mediaData = (await mediaRes.json()) as InstagramMediaResponse;
        postCaptions = (mediaData.data ?? [])
          .filter((item) => item.caption)
          .map((item) => item.caption!);
      } else {
        const errBody = await mediaRes.text();
        this.logger.warn(`Instagram media fetch failed (HTTP ${mediaRes.status}): ${errBody}`);
      }
    } catch (err) {
      this.logger.warn('Instagram media fetch error (non-fatal)', err);
    }

    // Build empty result if profile fetch failed entirely
    if (!profile) {
      return {
        name: connection.instagramUsername ?? '',
        description: null,
        phone: null,
        address: null,
        tone: null,
        services: [],
        businessHours: null,
        instagramBio: null,
        followerCount: null,
        profilePictureUrl: null,
      };
    }

    // Call Claude to extract structured data
    const anthropicApiKey = this.config.get('anthropic.apiKey', { infer: true });
    if (!anthropicApiKey) {
      this.logger.warn('Anthropic API key not configured — returning raw profile data only');
      return {
        name: profile.name ?? profile.username ?? '',
        description: profile.biography ?? null,
        phone: null,
        address: null,
        tone: null,
        services: [],
        businessHours: null,
        instagramBio: profile.biography ?? null,
        followerCount: profile.followers_count ?? null,
        profilePictureUrl: profile.profile_picture_url ?? null,
      };
    }

    const systemPrompt = `You are a salon data extractor. Given an Instagram business profile bio and recent post captions from a beauty salon, extract the following structured JSON:

{
  "name": "salon name (from bio or username, cleaned up)",
  "description": "one-sentence description of the salon based on the bio",
  "phone": "phone number if found in bio, null otherwise",
  "address": "physical address if found in bio, null otherwise",
  "tone": "suggested AI tone based on the bio writing style (e.g. 'Professional yet warm and welcoming')",
  "services": [
    { "name": "service name", "price": "price as string like '45.00' or null", "durationMinutes": estimated_duration_or_null, "description": "short description or null" }
  ],
  "businessHours": null or { "monday": {"open": true, "start": "09:00", "end": "17:00"}, ... } if hours are mentioned
}

Only extract what is clearly stated or strongly implied. Do not invent data. For services, look at both the bio and post captions for mentions of services, prices, and durations. Return valid JSON only, no markdown.`;

    const userContent = [
      `Instagram username: @${profile.username ?? 'unknown'}`,
      `Display name: ${profile.name ?? 'N/A'}`,
      `Bio: ${profile.biography ?? '(empty)'}`,
      `Website: ${profile.website ?? 'N/A'}`,
      `Followers: ${profile.followers_count ?? 'N/A'}`,
      '',
      'Recent post captions:',
      ...postCaptions.map((caption, i) => `${i + 1}. ${caption}`),
    ].join('\n');

    try {
      const client = new Anthropic({ apiKey: anthropicApiKey });
      const response = await client.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 2048,
        system: systemPrompt,
        messages: [{ role: 'user', content: userContent }],
      });

      const textBlock = response.content.find(
        (block): block is Anthropic.TextBlock => block.type === 'text',
      );
      const rawJson = textBlock?.text ?? '';

      this.logger.log(
        `Instagram profile extraction: in=${response.usage.input_tokens} out=${response.usage.output_tokens} tokens`,
      );

      const extracted = JSON.parse(rawJson) as Record<string, unknown>;

      return {
        name:
          typeof extracted.name === 'string'
            ? extracted.name
            : (profile.name ?? profile.username ?? ''),
        description: typeof extracted.description === 'string' ? extracted.description : null,
        phone: typeof extracted.phone === 'string' ? extracted.phone : null,
        address: typeof extracted.address === 'string' ? extracted.address : null,
        tone: typeof extracted.tone === 'string' ? extracted.tone : null,
        services: Array.isArray(extracted.services)
          ? (extracted.services as Array<Record<string, unknown>>).map((s) => ({
              name: typeof s.name === 'string' ? s.name : 'Unknown service',
              price: typeof s.price === 'string' ? s.price : null,
              durationMinutes: typeof s.durationMinutes === 'number' ? s.durationMinutes : null,
              description: typeof s.description === 'string' ? s.description : null,
            }))
          : [],
        businessHours:
          extracted.businessHours != null && typeof extracted.businessHours === 'object'
            ? (extracted.businessHours as Record<string, unknown>)
            : null,
        instagramBio: profile.biography ?? null,
        followerCount: profile.followers_count ?? null,
        profilePictureUrl: profile.profile_picture_url ?? null,
      };
    } catch (err) {
      this.logger.error('Claude extraction failed for Instagram profile', err);
      // Return partial data from the raw profile
      return {
        name: profile.name ?? profile.username ?? '',
        description: profile.biography ?? null,
        phone: null,
        address: null,
        tone: null,
        services: [],
        businessHours: null,
        instagramBio: profile.biography ?? null,
        followerCount: profile.followers_count ?? null,
        profilePictureUrl: profile.profile_picture_url ?? null,
      };
    }
  }

  /**
   * Fetch a sender's public profile (display name + username) via the IG
   * Graph API, using the given salon's access token. Returns an empty object
   * on any failure (missing connection, decrypt error, non-OK response).
   */
  async fetchUserProfile(
    salonId: string,
    userId: string,
  ): Promise<{ name?: string; username?: string }> {
    const connection = await this.prisma.instagramConnection.findUnique({ where: { salonId } });
    if (!connection) return {};
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    let accessToken: string;
    try {
      accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);
    } catch {
      return {};
    }
    try {
      const res = await fetch(
        `https://graph.instagram.com/v25.0/${userId}?fields=name,username&access_token=${encodeURIComponent(accessToken)}`,
      );
      if (!res.ok) return {};
      const data = (await res.json()) as { name?: string; username?: string };
      return { name: data.name, username: data.username };
    } catch {
      return {};
    }
  }

  async fetchUserName(salonId: string, userId: string): Promise<string | undefined> {
    const { name, username } = await this.fetchUserProfile(salonId, userId);
    return name || username || undefined;
  }

  /**
   * True if `username` belongs to any salon connected to the platform. Used to
   * break AI-to-AI reply loops: when one connected salon's account DMs another
   * (e.g. an outreach account greeting a customer salon), both accounts have
   * AI auto-reply on and would otherwise ping-pong forever. Instagram usernames
   * are globally unique, so a match unambiguously identifies our own account.
   */
  async isConnectedAccountUsername(username: string): Promise<boolean> {
    if (!username) return false;
    const match = await this.prisma.instagramConnection.findFirst({
      where: { instagramUsername: { equals: username, mode: 'insensitive' } },
      select: { id: true },
    });
    return match !== null;
  }

  async transcribeVoiceMessage(salonId: string, audioUrl: string): Promise<string> {
    const connection = await this.prisma.instagramConnection.findUnique({ where: { salonId } });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          { code: ErrorCodes.INSTAGRAM.CONNECTION_NOT_FOUND, message: 'Instagram not connected' },
        ],
      });
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);

    const audioRes = await fetch(audioUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!audioRes.ok) {
      const errBody = await audioRes.text().catch(() => '');
      this.logger.error(`Voice audio download failed (${audioRes.status}): ${errBody}`);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.INSTAGRAM.VOICE_TRANSCRIPTION_FAILED,
            message: 'Failed to download voice attachment',
          },
        ],
      });
    }
    const audioBuffer = await audioRes.arrayBuffer();

    // Groq exposes an OpenAI-compatible API at /openai/v1, so we reuse the
    // OpenAI SDK with a custom baseURL. Groq's whisper-large-v3-turbo is ~9×
    // cheaper ($0.04/hr vs $0.36/hr) and ~5× faster than OpenAI's whisper-1
    // with comparable accuracy.
    const groq = new OpenAI({
      apiKey: this.config.get('groq.apiKey', { infer: true }),
      baseURL: 'https://api.groq.com/openai/v1',
    });
    const transcription = await groq.audio.transcriptions.create({
      file: await toFile(Buffer.from(audioBuffer), 'voice.mp4', { type: 'audio/mp4' }),
      model: 'whisper-large-v3-turbo',
    });
    return transcription.text;
  }

  async sendSenderAction(
    salonId: string,
    recipientId: string,
    action: 'mark_seen' | 'typing_on' | 'typing_off',
  ): Promise<void> {
    const connection = await this.prisma.instagramConnection.findUnique({ where: { salonId } });
    if (!connection) return;

    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    let accessToken: string;
    try {
      accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);
    } catch (err) {
      this.logger.error('Failed to decrypt access token for sender action', err);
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
            sender_action: action,
          }),
        },
      );
      if (!res.ok) {
        const errBody = await res.text();
        this.logger.warn(`sendSenderAction(${action}) failed for salon ${salonId}: ${errBody}`);
      }
    } catch (err) {
      this.logger.warn(`sendSenderAction(${action}) fetch error for salon ${salonId}`, err);
    }
  }

  async sendMessage(
    salonId: string,
    recipientId: string,
    text: string,
  ): Promise<{ messageId: string | null }> {
    const connection = await this.prisma.instagramConnection.findUnique({ where: { salonId } });
    if (!connection) {
      this.logger.warn(`sendMessage: no connection for salon ${salonId}`);
      return { messageId: null };
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    let accessToken: string;
    try {
      accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);
    } catch (err) {
      this.logger.error('Failed to decrypt access token', err);
      return { messageId: null };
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
        return { messageId: null };
      }
      // Meta's send API returns { recipient_id, message_id } on success. We
      // persist the message_id on the ASSISTANT row so the echo webhook
      // (which Meta replays for every outbound) can dedupe against it.
      const data = (await res.json().catch(() => null)) as { message_id?: string } | null;
      return { messageId: data?.message_id ?? null };
    } catch (err) {
      this.logger.error(`sendMessage fetch error for salon ${salonId}`, err);
      return { messageId: null };
    }
  }
}
