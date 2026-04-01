import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import type { AppConfig } from '../../config/configuration.js';

interface ClickConversionParams {
  gclid?: string;
  email: string;
  transactionId: string;
  valueCents: number;
  currency: string;
}

@Injectable()
export class GoogleAdsService {
  private readonly logger = new Logger(GoogleAdsService.name);
  private readonly customerId: string;
  private readonly conversionActionId: string;
  private readonly developerToken: string;
  private readonly refreshToken: string;
  private readonly clientId: string;
  private readonly clientSecret: string;

  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;

  constructor(private readonly configService: ConfigService<AppConfig, true>) {
    this.customerId = this.configService.get('googleAds.customerId', { infer: true });
    this.conversionActionId = this.configService.get('googleAds.conversionActionId', {
      infer: true,
    });
    this.developerToken = this.configService.get('googleAds.developerToken', { infer: true });
    this.refreshToken = this.configService.get('googleAds.refreshToken', { infer: true });
    this.clientId = this.configService.get('googleAds.clientId', { infer: true });
    this.clientSecret = this.configService.get('googleAds.clientSecret', { infer: true });
  }

  private get isConfigured(): boolean {
    return Boolean(
      this.customerId &&
      this.conversionActionId &&
      this.developerToken &&
      this.refreshToken &&
      this.clientId &&
      this.clientSecret,
    );
  }

  /** Upload a click conversion to Google Ads for server-side attribution. */
  async uploadClickConversion(params: ClickConversionParams): Promise<void> {
    if (!this.isConfigured) return;
    if (!params.gclid) {
      this.logger.debug('No gclid — skipping Google Ads click conversion upload');
      return;
    }

    const token = await this.getAccessToken();
    if (!token) return;

    const customerId = this.customerId.replace(/-/g, '');
    const conversionAction = `customers/${customerId}/conversionActions/${this.conversionActionId}`;
    const conversionDateTime = new Date()
      .toISOString()
      .replace('T', ' ')
      .replace(/\.\d{3}Z$/, '+00:00');

    const payload = {
      conversions: [
        {
          gclid: params.gclid,
          conversion_action: conversionAction,
          conversion_date_time: conversionDateTime,
          conversion_value: params.valueCents / 100,
          currency_code: params.currency.toUpperCase(),
          order_id: params.transactionId,
          user_identifiers: [
            {
              hashed_email: this.sha256(params.email.toLowerCase().trim()),
            },
          ],
        },
      ],
      partial_failure: true,
    };

    const url = `https://googleads.googleapis.com/v18/customers/${customerId}:uploadClickConversions`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'developer-token': this.developerToken,
        },
        body: JSON.stringify(payload),
      });

      const body = await response.text();

      if (!response.ok) {
        this.logger.error(`Google Ads API error ${response.status}: ${body}`);
      } else {
        this.logger.log(
          `Google Ads click conversion uploaded: gclid=${params.gclid}, value=$${params.valueCents / 100}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Google Ads API request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Refresh the OAuth2 access token using the stored refresh token. */
  private async getAccessToken(): Promise<string | null> {
    if (this.accessToken && Date.now() < this.accessTokenExpiresAt) {
      return this.accessToken;
    }

    try {
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          refresh_token: this.refreshToken,
          grant_type: 'refresh_token',
        }),
      });

      if (!response.ok) {
        const body = await response.text();
        this.logger.error(`Google OAuth token refresh failed ${response.status}: ${body}`);
        return null;
      }

      const data = (await response.json()) as { access_token: string; expires_in: number };
      this.accessToken = data.access_token;
      // Refresh 60 seconds early to avoid edge-case expiry
      this.accessTokenExpiresAt = Date.now() + (data.expires_in - 60) * 1000;
      return this.accessToken;
    } catch (error) {
      this.logger.error(
        `Google OAuth token refresh request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
