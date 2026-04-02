import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CalendlyConnection } from '@prisma/client';
import { createHmac } from 'crypto';
import { ErrorCodes } from '@receptionist/shared';
import type { AppConfig } from '../../config/configuration.js';
import { decrypt, encrypt } from '../../common/crypto.js';
import { PrismaService } from '../../prisma/prisma.service.js';

interface CalendlyTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  created_at: number;
  organization: string;
  owner: string;
  scope: string;
}

interface CalendlyUserResponse {
  resource: {
    uri: string;
    slug: string;
    name: string;
    email: string;
    current_organization: string;
  };
}

interface CalendlyBusyTime {
  type: string;
  start_time: string;
  end_time: string;
}

interface CalendlyBusyTimesResponse {
  collection: CalendlyBusyTime[];
}

interface CalendlySchedulingLinkResponse {
  resource: {
    booking_url: string;
    owner: string;
    owner_type: string;
  };
}

@Injectable()
export class CalendlyService {
  private readonly logger = new Logger(CalendlyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  private buildState(salonId: string, encryptionKey: string): string {
    const timestamp = Date.now().toString();
    const hmac = createHmac('sha256', encryptionKey)
      .update(`${salonId}:${timestamp}`)
      .digest('hex');
    return `${salonId}:${timestamp}:${hmac}`;
  }

  private verifyState(state: string, encryptionKey: string): string {
    const parts = state.split(':');
    if (parts.length !== 3) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.CALENDLY.OAUTH_FAILED, message: 'Invalid OAuth state' }],
      });
    }
    const [salonId, timestamp, receivedHmac] = parts;
    const expectedHmac = createHmac('sha256', encryptionKey)
      .update(`${salonId}:${timestamp}`)
      .digest('hex');
    if (receivedHmac !== expectedHmac) {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.CALENDLY.OAUTH_FAILED, message: 'Invalid OAuth state signature' },
        ],
      });
    }
    const tenMinutes = 10 * 60 * 1000;
    if (Date.now() - parseInt(timestamp, 10) > tenMinutes) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.CALENDLY.OAUTH_FAILED, message: 'OAuth state has expired' }],
      });
    }
    return salonId;
  }

  getAuthUrl(salonId: string): string {
    const clientId = this.config.get('calendly.clientId', { infer: true });
    const redirectUri = this.config.get('calendly.redirectUri', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const state = this.buildState(salonId, encryptionKey);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
    });
    return `https://auth.calendly.com/oauth/authorize?${params.toString()}`;
  }

  async handleCallback(code: string, state: string): Promise<CalendlyConnection> {
    const clientId = this.config.get('calendly.clientId', { infer: true });
    const clientSecret = this.config.get('calendly.clientSecret', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const redirectUri = this.config.get('calendly.redirectUri', { infer: true });
    const salonId = this.verifyState(state, encryptionKey);

    // Exchange authorization code for tokens
    const tokenRes = await fetch('https://auth.calendly.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        code,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      this.logger.error('Calendly token exchange failed', err);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.CALENDLY.TOKEN_EXCHANGE_FAILED,
            message: 'Calendly token exchange failed',
          },
        ],
      });
    }

    const tokenData = (await tokenRes.json()) as CalendlyTokenResponse;

    // Fetch current user info from Calendly
    const userRes = await fetch('https://api.calendly.com/users/me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });

    if (!userRes.ok) {
      const err = await userRes.text();
      this.logger.error('Failed to fetch Calendly user info', err);
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.CALENDLY.OAUTH_FAILED, message: 'Failed to fetch Calendly user info' },
        ],
      });
    }

    const userData = (await userRes.json()) as CalendlyUserResponse;
    const calendlyUserUri = userData.resource.uri;
    const calendlyUserId = calendlyUserUri.split('/').pop() ?? calendlyUserUri;
    const organizationUri = userData.resource.current_organization;
    const calendlyOrganizationId = organizationUri.split('/').pop() ?? organizationUri;

    // Encrypt tokens at rest
    const encryptedAccessToken = encrypt(tokenData.access_token, encryptionKey);
    const encryptedRefreshToken = encrypt(tokenData.refresh_token, encryptionKey);
    const tokenExpiresAt = new Date((tokenData.created_at + tokenData.expires_in) * 1000);

    const connection = await this.prisma.calendlyConnection.upsert({
      where: { salonId },
      create: {
        salonId,
        calendlyUserId,
        calendlyOrganizationId,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
      },
      update: {
        calendlyUserId,
        calendlyOrganizationId,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        updatedAt: new Date(),
      },
    });

    return connection;
  }

  async disconnect(salonId: string): Promise<void> {
    await this.prisma.calendlyConnection.delete({ where: { salonId } });
  }

  async getConnection(salonId: string): Promise<CalendlyConnection | null> {
    return this.prisma.calendlyConnection.findUnique({ where: { salonId } });
  }

  async checkAvailability(
    salonId: string,
    startTime: string,
    endTime: string,
  ): Promise<CalendlyBusyTimesResponse> {
    const connection = await this.prisma.calendlyConnection.findUnique({ where: { salonId } });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.CALENDLY.CONNECTION_NOT_FOUND,
            message: 'Calendly not connected',
          },
        ],
      });
    }

    const connection2 = await this.refreshTokenIfNeeded(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(connection2.encryptedAccessToken, encryptionKey);
    const userUri = `https://api.calendly.com/users/${connection2.calendlyUserId}`;

    const params = new URLSearchParams({
      user: userUri,
      start_time: startTime,
      end_time: endTime,
    });

    const res = await fetch(`https://api.calendly.com/user_busy_times?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      const err = await res.text();
      this.logger.error(`Calendly availability check failed for salon ${salonId}`, err);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.CALENDLY.AVAILABILITY_CHECK_FAILED,
            message: 'Failed to check Calendly availability',
          },
        ],
      });
    }

    return (await res.json()) as CalendlyBusyTimesResponse;
  }

  async createBooking(
    salonId: string,
    params: { eventTypeUri: string },
  ): Promise<{ booking_url: string }> {
    const connection = await this.prisma.calendlyConnection.findUnique({ where: { salonId } });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.CALENDLY.CONNECTION_NOT_FOUND,
            message: 'Calendly not connected',
          },
        ],
      });
    }

    const connection2 = await this.refreshTokenIfNeeded(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(connection2.encryptedAccessToken, encryptionKey);

    const res = await fetch('https://api.calendly.com/scheduling_links', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        max_event_count: 1,
        owner: params.eventTypeUri,
        owner_type: 'EventType',
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      this.logger.error(`Calendly booking creation failed for salon ${salonId}`, err);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.CALENDLY.BOOKING_FAILED,
            message: 'Failed to create Calendly booking',
          },
        ],
      });
    }

    const data = (await res.json()) as CalendlySchedulingLinkResponse;
    return { booking_url: data.resource.booking_url };
  }

  private async refreshTokenIfNeeded(connection: CalendlyConnection): Promise<CalendlyConnection> {
    const fiveMinutesFromNow = new Date(Date.now() + 5 * 60 * 1000);
    if (connection.tokenExpiresAt && connection.tokenExpiresAt > fiveMinutesFromNow) {
      return connection;
    }

    const clientId = this.config.get('calendly.clientId', { infer: true });
    const clientSecret = this.config.get('calendly.clientSecret', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });

    let refreshToken: string;
    try {
      refreshToken = decrypt(connection.encryptedRefreshToken, encryptionKey);
    } catch (err) {
      this.logger.error('Failed to decrypt Calendly refresh token', err);
      return connection;
    }

    const tokenRes = await fetch('https://auth.calendly.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      this.logger.error('Calendly token refresh failed', err);
      return connection;
    }

    const tokenData = (await tokenRes.json()) as CalendlyTokenResponse;
    const encryptedAccessToken = encrypt(tokenData.access_token, encryptionKey);
    const encryptedRefreshToken = encrypt(tokenData.refresh_token, encryptionKey);
    const tokenExpiresAt = new Date((tokenData.created_at + tokenData.expires_in) * 1000);

    return this.prisma.calendlyConnection.update({
      where: { salonId: connection.salonId },
      data: {
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        updatedAt: new Date(),
      },
    });
  }
}
