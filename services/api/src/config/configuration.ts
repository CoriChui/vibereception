import { ApiEnvSchema } from '@receptionist/shared';
import type { ApiEnv, BookingProviderSlug } from '@receptionist/shared';

/** Parse and validate env vars. Called inside the factory (after ConfigModule loads .env). */
function parseEnv(): ApiEnv {
  const parsed = ApiEnvSchema.safeParse(process.env);

  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    console.error(`\n❌ Invalid environment variables:\n${missing}\n`);
    process.exit(1);
  }

  return parsed.data;
}

export interface AppConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  database: {
    url: string;
  };
  jwt: {
    secret: string;
    expiry: string;
  };
  google: {
    clientId: string;
    clientSecret: string;
  };
  stripe: {
    secretKey: string;
    webhookSecret: string;
    proPriceId: string;
  };
  frontendUrl: string;
  encryptionKey: string;
  meta: {
    pixelId: string;
    accessToken: string;
    testEventCode: string;
  };
  ga4: {
    measurementId: string;
    apiSecret: string;
  };
  mailersend: {
    apiKey: string;
    fromEmail: string;
    fromName: string;
  };
  anthropic: {
    apiKey: string;
  };
  openai: {
    apiKey: string;
  };
  groq: {
    apiKey: string;
  };
  instagram: {
    appId: string;
    appSecret: string;
    verifyToken: string;
    callbackUrl: string;
  };
  googleAds: {
    customerId: string;
    conversionActionId: string;
    developerToken: string;
    refreshToken: string;
    clientId: string;
    clientSecret: string;
  };
  calendly: {
    clientId: string;
    clientSecret: string;
    webhookSigningKey: string;
    redirectUri: string;
  };
  googleCalendar: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  square: {
    appId: string;
    appSecret: string;
    redirectUri: string;
    environment: 'sandbox' | 'production';
  };
  booking: {
    enabledProviders: BookingProviderSlug[];
  };
}

export const configuration = (): AppConfig => {
  const env = parseEnv();
  return {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    database: {
      url: env.DATABASE_URL,
    },
    jwt: {
      secret: env.JWT_SECRET,
      expiry: env.JWT_EXPIRY,
    },
    google: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    },
    stripe: {
      secretKey: env.STRIPE_SECRET_KEY,
      webhookSecret: env.STRIPE_WEBHOOK_SECRET,
      proPriceId: env.STRIPE_PRO_PRICE_ID,
    },
    frontendUrl: env.FRONTEND_URL,
    encryptionKey: env.ENCRYPTION_KEY,
    meta: {
      pixelId: env.META_PIXEL_ID ?? '',
      accessToken: env.META_ACCESS_TOKEN ?? '',
      testEventCode: env.META_TEST_EVENT_CODE ?? '',
    },
    ga4: {
      measurementId: env.GA4_MEASUREMENT_ID ?? '',
      apiSecret: env.GA4_API_SECRET ?? '',
    },
    mailersend: {
      apiKey: env.MAILERSEND_API_KEY ?? '',
      fromEmail: env.MAILERSEND_FROM_EMAIL ?? 'noreply@example.com',
      fromName: env.MAILERSEND_FROM_NAME ?? 'VibeReception',
    },
    anthropic: {
      apiKey: env.ANTHROPIC_API_KEY ?? '',
    },
    openai: {
      apiKey: env.OPENAI_API_KEY ?? '',
    },
    groq: {
      apiKey: env.GROQ_API_KEY ?? '',
    },
    instagram: {
      appId: env.INSTAGRAM_APP_ID ?? '',
      appSecret: env.INSTAGRAM_APP_SECRET ?? '',
      verifyToken: env.INSTAGRAM_VERIFY_TOKEN ?? '',
      callbackUrl: env.INSTAGRAM_CALLBACK_URL ?? '',
    },
    googleAds: {
      customerId: env.GOOGLE_ADS_CUSTOMER_ID ?? '',
      conversionActionId: env.GOOGLE_ADS_CONVERSION_ACTION_ID ?? '',
      developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN ?? '',
      refreshToken: env.GOOGLE_ADS_REFRESH_TOKEN ?? '',
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    },
    calendly: {
      clientId: env.CALENDLY_CLIENT_ID ?? '',
      clientSecret: env.CALENDLY_CLIENT_SECRET ?? '',
      webhookSigningKey: env.CALENDLY_WEBHOOK_SIGNING_KEY ?? '',
      redirectUri: env.CALENDLY_REDIRECT_URI ?? '',
    },
    googleCalendar: {
      clientId: env.GOOGLE_CALENDAR_CLIENT_ID ?? '',
      clientSecret: env.GOOGLE_CALENDAR_CLIENT_SECRET ?? '',
      redirectUri: env.GOOGLE_CALENDAR_REDIRECT_URI ?? '',
    },
    square: {
      appId: env.SQUARE_APP_ID ?? '',
      appSecret: env.SQUARE_APP_SECRET ?? '',
      redirectUri: env.SQUARE_REDIRECT_URI ?? '',
      environment: env.SQUARE_ENVIRONMENT,
    },
    booking: {
      enabledProviders: env.BOOKING_ENABLED_PROVIDERS,
    },
  };
};
