import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'crypto';
import { AppConfig } from '../../config/configuration.js';
import type { MetaContextDto } from './dto/meta-context.dto.js';
import type { RegistrationEventDto } from './dto/registration-event.dto.js';
import type { PurchaseEventDto } from './dto/purchase-event.dto.js';

@Injectable()
export class MetaConversionsService {
  private readonly logger = new Logger(MetaConversionsService.name);
  private readonly pixelId: string;
  private readonly accessToken: string;
  private readonly testEventCode: string;
  private readonly frontendUrl: string;

  constructor(private readonly configService: ConfigService<AppConfig, true>) {
    this.pixelId = this.configService.get('meta.pixelId', { infer: true });
    this.accessToken = this.configService.get('meta.accessToken', { infer: true });
    this.testEventCode =
      this.configService.get('nodeEnv', { infer: true }) === 'production'
        ? ''
        : this.configService.get('meta.testEventCode', { infer: true });
    this.frontendUrl = this.configService.get('frontendUrl', { infer: true });
  }

  /** Send a CompleteRegistration conversion event to Meta Conversions API. */
  async sendCompleteRegistrationEvent(params: RegistrationEventDto): Promise<string | null> {
    if (!this.pixelId || !this.accessToken) {
      return null;
    }

    const eventId = params.metaEventId ?? randomUUID();

    const userData: Record<string, unknown> = {
      em: [this.sha256(params.email.toLowerCase().trim())],
      external_id: [this.sha256(params.userId)],
    };
    if (params.firstName) userData.fn = [this.sha256(params.firstName.toLowerCase().trim())];
    if (params.lastName) userData.ln = [this.sha256(params.lastName.toLowerCase().trim())];
    if (params.phone) userData.ph = [this.sha256(this.normalizePhone(params.phone))];
    if (params.country) userData.country = [this.sha256(params.country.toLowerCase().trim())];
    if (params.city) userData.ct = [this.sha256(params.city.toLowerCase().trim())];
    if (params.state) userData.st = [this.sha256(params.state.toLowerCase().trim())];
    if (params.zip) userData.zp = [this.sha256(params.zip.toLowerCase().trim())];
    if (params.fbp) userData.fbp = params.fbp;
    if (params.fbc) userData.fbc = params.fbc;
    if (params.clientIp) userData.client_ip_address = params.clientIp;
    if (params.userAgent) userData.client_user_agent = params.userAgent;

    const customData = this.buildUtmCustomData(params);

    const payload = {
      data: [
        {
          event_name: 'CompleteRegistration',
          event_time: Math.floor(Date.now() / 1000),
          event_id: eventId,
          action_source: 'website',
          event_source_url: params.eventSourceUrl || this.frontendUrl + '/signup',
          user_data: userData,
          ...(Object.keys(customData).length > 0 && { custom_data: customData }),
        },
      ],
    };

    try {
      await this.sendEvent(payload);
      return eventId;
    } catch (error) {
      this.logger.error(
        `Meta CAPI request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** Send a Lead event to Meta Conversions API for returning user logins. */
  async sendLeadEvent(params: RegistrationEventDto): Promise<string | null> {
    if (!this.pixelId || !this.accessToken) {
      return null;
    }

    const eventId = params.metaEventId ?? randomUUID();

    const userData: Record<string, unknown> = {
      em: [this.sha256(params.email.toLowerCase().trim())],
      external_id: [this.sha256(params.userId)],
    };
    if (params.firstName) userData.fn = [this.sha256(params.firstName.toLowerCase().trim())];
    if (params.lastName) userData.ln = [this.sha256(params.lastName.toLowerCase().trim())];
    if (params.phone) userData.ph = [this.sha256(this.normalizePhone(params.phone))];
    if (params.country) userData.country = [this.sha256(params.country.toLowerCase().trim())];
    if (params.city) userData.ct = [this.sha256(params.city.toLowerCase().trim())];
    if (params.state) userData.st = [this.sha256(params.state.toLowerCase().trim())];
    if (params.zip) userData.zp = [this.sha256(params.zip.toLowerCase().trim())];
    if (params.fbp) userData.fbp = params.fbp;
    if (params.fbc) userData.fbc = params.fbc;
    if (params.clientIp) userData.client_ip_address = params.clientIp;
    if (params.userAgent) userData.client_user_agent = params.userAgent;

    const customData: Record<string, string> = {
      content_name: 'returning_login',
      ...this.buildUtmCustomData(params),
    };

    const payload = {
      data: [
        {
          event_name: 'Lead',
          event_time: Math.floor(Date.now() / 1000),
          event_id: eventId,
          action_source: 'website',
          event_source_url: params.eventSourceUrl || this.frontendUrl + '/login',
          user_data: userData,
          custom_data: customData,
        },
      ],
    };

    try {
      await this.sendEvent(payload);
      return eventId;
    } catch (error) {
      this.logger.error(
        `Meta CAPI request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * Send an arbitrary custom event to Meta Conversions API. Used for funnel
   * milestones that don't map to a Meta standard event — e.g. onboarding-step
   * and onboarding-finish events, where we want to see at which step founders
   * drop off. `customData` is merged with UTM context and sent verbatim.
   *
   * Pass a stable `params.metaEventId` to make the event idempotent: Meta
   * deduplicates same event_id + event_name, so re-sending (e.g. a retried
   * onboarding PATCH) won't double-count.
   */
  async sendCustomEvent(
    eventName: string,
    params: RegistrationEventDto,
    customData?: Record<string, unknown>,
  ): Promise<string | null> {
    if (!this.pixelId || !this.accessToken) {
      return null;
    }

    const eventId = params.metaEventId ?? randomUUID();

    const userData: Record<string, unknown> = {
      em: [this.sha256(params.email.toLowerCase().trim())],
      external_id: [this.sha256(params.userId)],
    };
    if (params.firstName) userData.fn = [this.sha256(params.firstName.toLowerCase().trim())];
    if (params.lastName) userData.ln = [this.sha256(params.lastName.toLowerCase().trim())];
    if (params.phone) userData.ph = [this.sha256(this.normalizePhone(params.phone))];
    if (params.country) userData.country = [this.sha256(params.country.toLowerCase().trim())];
    if (params.city) userData.ct = [this.sha256(params.city.toLowerCase().trim())];
    if (params.state) userData.st = [this.sha256(params.state.toLowerCase().trim())];
    if (params.zip) userData.zp = [this.sha256(params.zip.toLowerCase().trim())];
    if (params.fbp) userData.fbp = params.fbp;
    if (params.fbc) userData.fbc = params.fbc;
    if (params.clientIp) userData.client_ip_address = params.clientIp;
    if (params.userAgent) userData.client_user_agent = params.userAgent;

    const merged: Record<string, unknown> = {
      ...this.buildUtmCustomData(params),
      ...(customData ?? {}),
    };

    const payload = {
      data: [
        {
          event_name: eventName,
          event_time: Math.floor(Date.now() / 1000),
          event_id: eventId,
          action_source: 'website',
          event_source_url: params.eventSourceUrl || this.frontendUrl + '/onboarding',
          user_data: userData,
          ...(Object.keys(merged).length > 0 && { custom_data: merged }),
        },
      ],
    };

    try {
      await this.sendEvent(payload);
      return eventId;
    } catch (error) {
      this.logger.error(
        `Meta CAPI request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** Send a Subscribe conversion event to Meta Conversions API (for subscription checkouts). */
  async sendSubscribeEvent(params: PurchaseEventDto): Promise<string | null> {
    return this.sendConversionEvent('Subscribe', params);
  }

  /** Send a Purchase conversion event to Meta Conversions API (for one-time payments like top-ups). */
  async sendPurchaseEvent(params: PurchaseEventDto): Promise<string | null> {
    return this.sendConversionEvent('Purchase', params);
  }

  private async sendConversionEvent(
    eventName: string,
    params: PurchaseEventDto,
  ): Promise<string | null> {
    if (!this.pixelId || !this.accessToken) {
      return null;
    }

    const userData: Record<string, unknown> = {
      em: [this.sha256(params.email.toLowerCase().trim())],
      external_id: [this.sha256(params.userId)],
    };
    if (params.firstName) userData.fn = [this.sha256(params.firstName.toLowerCase().trim())];
    if (params.lastName) userData.ln = [this.sha256(params.lastName.toLowerCase().trim())];
    if (params.phone) userData.ph = [this.sha256(this.normalizePhone(params.phone))];
    if (params.country) userData.country = [this.sha256(params.country.toLowerCase().trim())];
    if (params.city) userData.ct = [this.sha256(params.city.toLowerCase().trim())];
    if (params.state) userData.st = [this.sha256(params.state.toLowerCase().trim())];
    if (params.zip) userData.zp = [this.sha256(params.zip.toLowerCase().trim())];
    if (params.fbp) userData.fbp = params.fbp;
    if (params.fbc) userData.fbc = params.fbc;
    if (params.clientIp) userData.client_ip_address = params.clientIp;
    if (params.userAgent) userData.client_user_agent = params.userAgent;

    const customData: Record<string, unknown> = {
      value: params.valueCents / 100,
      currency: params.currency.toUpperCase(),
      content_type: 'product',
      ...this.buildUtmCustomData(params),
    };
    if (params.contentName) customData.content_name = params.contentName;

    const payload = {
      data: [
        {
          event_name: eventName,
          event_time: Math.floor(Date.now() / 1000),
          event_id: params.eventId,
          action_source: 'website',
          event_source_url: params.eventSourceUrl || this.frontendUrl + '/dashboard',
          user_data: userData,
          custom_data: customData,
        },
      ],
    };

    try {
      await this.sendEvent(payload);
      return params.eventId;
    } catch (error) {
      this.logger.error(
        `Meta CAPI request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private async sendEvent(payload: Record<string, unknown>): Promise<void> {
    if (this.testEventCode) {
      payload.test_event_code = this.testEventCode;
    }

    const eventName = (payload.data as Array<{ event_name: string }>)?.[0]?.event_name ?? 'unknown';
    const url = `https://graph.facebook.com/v22.0/${this.pixelId}/events`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.accessToken}`,
      },
      body: JSON.stringify(payload),
    });

    const body = await response.text();

    if (!response.ok) {
      throw new Error(`Meta CAPI error ${response.status}: ${body}`);
    }

    try {
      const result = JSON.parse(body) as {
        events_received?: number;
        messages?: string[];
        fbtrace_id?: string;
      };
      this.logger.log(
        `Meta CAPI ${eventName}: events_received=${result.events_received}, fbtrace_id=${result.fbtrace_id}`,
      );
      if (result.messages?.length) {
        this.logger.warn(`Meta CAPI warnings: ${result.messages.join('; ')}`);
      }
    } catch {
      this.logger.log(`Meta CAPI ${eventName}: response=${body}`);
    }
  }

  private buildUtmCustomData(params: MetaContextDto): Record<string, string> {
    const utm: Record<string, string> = {};
    if (params.utm_source) utm.utm_source = params.utm_source;
    if (params.utm_medium) utm.utm_medium = params.utm_medium;
    if (params.utm_campaign) utm.utm_campaign = params.utm_campaign;
    if (params.utm_term) utm.utm_term = params.utm_term;
    if (params.utm_content) utm.utm_content = params.utm_content;
    return utm;
  }

  /** Strip non-digit characters from phone number (Meta CAPI requires digits only before hashing). */
  private normalizePhone(phone: string): string {
    return phone.replace(/\D/g, '');
  }

  private sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
