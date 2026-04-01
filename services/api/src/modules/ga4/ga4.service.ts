import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration.js';

interface GA4PurchaseParams {
  clientId: string;
  userId: string;
  transactionId: string;
  valueCents: number;
  currency: string;
  contentName?: string;
  sessionId?: string;
}

@Injectable()
export class GA4Service {
  private readonly logger = new Logger(GA4Service.name);
  private readonly measurementId: string;
  private readonly apiSecret: string;

  constructor(private readonly configService: ConfigService<AppConfig, true>) {
    this.measurementId = this.configService.get('ga4.measurementId', { infer: true });
    this.apiSecret = this.configService.get('ga4.apiSecret', { infer: true });
  }

  private get isConfigured(): boolean {
    return Boolean(this.measurementId && this.apiSecret);
  }

  /** Send a purchase event to GA4 via the Measurement Protocol. */
  async sendPurchaseEvent(params: GA4PurchaseParams): Promise<void> {
    if (!this.isConfigured) return;

    const payload = {
      client_id: params.clientId,
      user_id: params.userId,
      events: [
        {
          name: 'purchase',
          params: {
            transaction_id: params.transactionId,
            value: params.valueCents / 100,
            currency: params.currency.toUpperCase(),
            // session_id + engagement_time_msec are required for GA4 to attribute
            // the event to a web session and make it visible in reports/conversions.
            // session_id must be a number (epoch seconds) — parse from string to int.
            ...(params.sessionId
              ? { session_id: parseInt(params.sessionId, 10) || undefined }
              : {}),
            engagement_time_msec: 1,
            items: [
              {
                item_name: params.contentName ?? 'Subscription',
                quantity: 1,
                price: params.valueCents / 100,
              },
            ],
          },
        },
      ],
    };

    const url = `https://www.google-analytics.com/mp/collect?measurement_id=${this.measurementId}&api_secret=${this.apiSecret}`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const body = await response.text();
        this.logger.error(`GA4 Measurement Protocol error ${response.status}: ${body}`);
      } else {
        this.logger.log(
          `GA4 purchase event sent: transaction_id=${params.transactionId}, value=$${params.valueCents / 100}, client_id=${params.clientId}, session_id=${params.sessionId ?? 'none'}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `GA4 Measurement Protocol request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
