import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfig } from '../config/configuration.js';
import { MetaConversionsService } from '../modules/meta/meta-conversions.service.js';
import type { MetaContextDto } from '../modules/meta/dto/meta-context.dto.js';
import { GA4Service } from '../modules/ga4/ga4.service.js';
import { GoogleAdsService } from '../modules/google-ads/google-ads.service.js';

@Injectable()
export class BillingService {
  private readonly stripe: Stripe | null;
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly metaConversions: MetaConversionsService,
    private readonly ga4Service: GA4Service,
    private readonly googleAdsService: GoogleAdsService,
  ) {
    const secretKey = this.configService.get('stripe.secretKey', {
      infer: true,
    });
    this.stripe = secretKey ? new Stripe(secretKey) : null;
    if (!this.stripe) {
      this.logger.warn('Stripe secret key not configured — billing disabled');
    }
  }

  private getStripe(): Stripe {
    if (!this.stripe) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.BILLING.STRIPE_ERROR, message: 'Stripe is not configured' }],
      });
    }
    return this.stripe;
  }

  private get frontendUrl(): string {
    return this.configService.get('frontendUrl', { infer: true });
  }

  /** Resolve or recreate a Stripe customer for the given user. */
  private async resolveStripeCustomer(user: {
    id: string;
    email: string;
    stripeCustomerId: string | null;
  }): Promise<string> {
    if (user.stripeCustomerId) {
      try {
        const existing = await this.getStripe().customers.retrieve(user.stripeCustomerId);
        if (!existing.deleted) return user.stripeCustomerId;
      } catch {
        this.logger.warn(
          `Stale Stripe customer ${user.stripeCustomerId} for user ${user.id} — recreating`,
        );
      }
    }
    const customer = await this.getStripe().customers.create({
      email: user.email,
      metadata: { userId: user.id },
    });
    await this.prisma.user.update({
      where: { id: user.id },
      data: { stripeCustomerId: customer.id },
    });
    return customer.id;
  }

  /** Create a Stripe Checkout session for a subscription. */
  async createCheckoutSession(
    userId: string,
    priceId: string,
    meta?: MetaContextDto,
    utmParams?: Record<string, string | undefined>,
  ): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const customerId = await this.resolveStripeCustomer(user);

    const metadata: Record<string, string> = { userId };
    if (meta?.fbp) metadata.fbp = meta.fbp;
    if (meta?.fbc) metadata.fbc = meta.fbc;
    if (meta?.clientIp) metadata.clientIp = meta.clientIp;
    if (meta?.userAgent) metadata.userAgent = meta.userAgent;
    if (meta?.gaClientId) metadata.gaClientId = meta.gaClientId;
    if (meta?.gaSessionId) metadata.gaSessionId = meta.gaSessionId;
    if (meta?.gclid) metadata.gclid = meta.gclid;
    if (meta?.eventSourceUrl) metadata.eventSourceUrl = meta.eventSourceUrl;
    if (utmParams?.utm_source) metadata.utm_source = utmParams.utm_source;
    if (utmParams?.utm_medium) metadata.utm_medium = utmParams.utm_medium;
    if (utmParams?.utm_campaign) metadata.utm_campaign = utmParams.utm_campaign;
    if (utmParams?.utm_term) metadata.utm_term = utmParams.utm_term;
    if (utmParams?.utm_content) metadata.utm_content = utmParams.utm_content;

    const session = await this.getStripe().checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      allow_promotion_codes: true,
      success_url: `${this.frontendUrl}/dashboard?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${this.frontendUrl}/dashboard?checkout=cancelled`,
      metadata,
      subscription_data: {
        trial_period_days: 14,
      },
    });

    if (!session.url) {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.BILLING.STRIPE_ERROR, message: 'Failed to create checkout session' },
        ],
      });
    }

    return session.url;
  }

  /** Create a Stripe Customer Portal session. */
  async createPortalSession(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const customerId = await this.resolveStripeCustomer(user);

    const session = await this.getStripe().billingPortal.sessions.create({
      customer: customerId,
      return_url: `${this.frontendUrl}/dashboard`,
    });

    return session.url;
  }

  /** List saved payment methods for a user. */
  async getPaymentMethods(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.stripeCustomerId) return [];

    const methods = await this.getStripe().paymentMethods.list({
      customer: user.stripeCustomerId,
      type: 'card',
    });

    return methods.data.map((m) => ({
      id: m.id,
      brand: m.card?.brand ?? 'unknown',
      last4: m.card?.last4 ?? '****',
      expMonth: m.card?.exp_month ?? 0,
      expYear: m.card?.exp_year ?? 0,
    }));
  }

  /** Verify and handle a Stripe webhook event. */
  async handleWebhookEvent(rawBody: Buffer, signature: string): Promise<void> {
    const webhookSecret = this.configService.get('stripe.webhookSecret', {
      infer: true,
    });

    let event: Stripe.Event;
    try {
      event = this.getStripe().webhooks.constructEvent(rawBody, signature, webhookSecret);
    } catch {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BILLING.WEBHOOK_VERIFICATION_FAILED,
            message: 'Webhook signature verification failed',
          },
        ],
      });
    }

    // Idempotency: skip already-processed events
    const existing = await this.prisma.stripeEvent.findUnique({
      where: { id: event.id },
    });
    if (existing) {
      this.logger.log(`Skipping already-processed event ${event.id}`);
      return;
    }

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        await this.handleCheckoutCompleted(session);
        break;
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const subscription = event.data.object;
        await this.handleSubscriptionChange(subscription);
        break;
      }
      default:
        this.logger.log(`Unhandled event type: ${event.type}`);
    }

    await this.prisma.stripeEvent.create({ data: { id: event.id } });
  }

  private async handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
    const userId = session.metadata?.userId;
    if (!userId || !session.subscription) return;

    const stripeSubscription = await this.getStripe().subscriptions.retrieve(
      session.subscription as string,
    );

    await this.prisma.subscription.create({
      data: {
        userId,
        stripeSubscriptionId: stripeSubscription.id,
        stripePriceId: stripeSubscription.items.data[0]?.price.id ?? '',
        status: stripeSubscription.status,
        currentPeriodStart: new Date(
          (stripeSubscription.items.data[0]?.current_period_start ?? 0) * 1000,
        ),
        currentPeriodEnd: new Date(
          (stripeSubscription.items.data[0]?.current_period_end ?? 0) * 1000,
        ),
        trialStart: stripeSubscription.trial_start
          ? new Date(stripeSubscription.trial_start * 1000)
          : null,
        trialEnd: stripeSubscription.trial_end
          ? new Date(stripeSubscription.trial_end * 1000)
          : null,
      },
    });

    // Fire analytics events
    const meta = session.metadata ?? {};
    const amount = session.amount_total ?? 0;

    await Promise.allSettled([
      this.ga4Service.sendPurchaseEvent({
        userId,
        clientId: meta.gaClientId ?? '',
        sessionId: meta.gaSessionId,
        transactionId: session.id,
        valueCents: amount,
        currency: session.currency ?? 'usd',
      }),
      this.metaConversions.sendPurchaseEvent({
        userId,
        email: (await this.prisma.user.findUnique({ where: { id: userId } }))?.email ?? '',
        valueCents: amount,
        currency: session.currency ?? 'usd',
        eventId: session.id,
        fbp: meta.fbp,
        fbc: meta.fbc,
        clientIp: meta.clientIp,
        userAgent: meta.userAgent,
        eventSourceUrl: meta.eventSourceUrl,
      }),
      this.googleAdsService.uploadClickConversion({
        gclid: meta.gclid,
        email: (await this.prisma.user.findUnique({ where: { id: userId } }))?.email ?? '',
        transactionId: session.id,
        valueCents: amount,
        currency: session.currency ?? 'USD',
      }),
    ]);
  }

  private async handleSubscriptionChange(subscription: Stripe.Subscription): Promise<void> {
    const existing = await this.prisma.subscription.findUnique({
      where: { stripeSubscriptionId: subscription.id },
    });
    if (!existing) return;

    await this.prisma.subscription.update({
      where: { stripeSubscriptionId: subscription.id },
      data: {
        status: subscription.status,
        cancelAtPeriodEnd: subscription.cancel_at_period_end,
        cancelAt: subscription.cancel_at ? new Date(subscription.cancel_at * 1000) : null,
        currentPeriodStart: new Date(
          (subscription.items.data[0]?.current_period_start ?? 0) * 1000,
        ),
        currentPeriodEnd: new Date((subscription.items.data[0]?.current_period_end ?? 0) * 1000),
        trialStart: subscription.trial_start
          ? new Date(subscription.trial_start * 1000)
          : null,
        trialEnd: subscription.trial_end
          ? new Date(subscription.trial_end * 1000)
          : null,
      },
    });
  }
}
