import { z } from 'zod';

const BOOKING_PROVIDER_SLUGS = [
  'CALENDLY',
  'GOOGLE_CALENDAR',
  'SQUARE',
  'APPLE_CALENDAR',
  'BUILT_IN',
] as const;
export type BookingProviderSlug = (typeof BOOKING_PROVIDER_SLUGS)[number];

const BookingEnabledProvidersSchema = z
  .string()
  .default('BUILT_IN,GOOGLE_CALENDAR')
  .transform((raw, ctx) => {
    const parts = raw
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    if (parts.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'BOOKING_ENABLED_PROVIDERS must list at least one provider slug',
      });
      return z.NEVER;
    }

    const invalid = parts.filter(
      (slug) => !BOOKING_PROVIDER_SLUGS.includes(slug as BookingProviderSlug),
    );
    if (invalid.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unknown provider slug(s) in BOOKING_ENABLED_PROVIDERS: ${invalid.join(', ')}. Valid: ${BOOKING_PROVIDER_SLUGS.join(', ')}`,
      });
      return z.NEVER;
    }

    return parts as BookingProviderSlug[];
  });

// ── API service environment ─────────────────────────────────────────
export const ApiEnvSchema = z.object({
  // Database
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  // Auth
  JWT_SECRET: z.string().min(1, 'JWT_SECRET is required'),
  JWT_EXPIRY: z.string().default('7d'),
  GOOGLE_CLIENT_ID: z.string().min(1, 'GOOGLE_CLIENT_ID is required'),
  GOOGLE_CLIENT_SECRET: z.string().min(1, 'GOOGLE_CLIENT_SECRET is required'),

  // Stripe
  STRIPE_SECRET_KEY: z.string().min(1, 'STRIPE_SECRET_KEY is required'),
  STRIPE_WEBHOOK_SECRET: z.string().min(1, 'STRIPE_WEBHOOK_SECRET is required'),
  STRIPE_PRO_PRICE_ID: z.string().min(1, 'STRIPE_PRO_PRICE_ID is required'),

  // Encryption
  ENCRYPTION_KEY: z.string().min(1, 'ENCRYPTION_KEY is required'),

  // Meta Conversions API (optional)
  META_PIXEL_ID: z.string().optional(),
  META_ACCESS_TOKEN: z.string().optional(),
  META_TEST_EVENT_CODE: z.string().optional(),

  // GA4 Measurement Protocol (optional — server-side events)
  GA4_MEASUREMENT_ID: z.string().optional(),
  GA4_API_SECRET: z.string().optional(),

  // Google Ads Conversions API (optional — server-side offline conversions)
  GOOGLE_ADS_CUSTOMER_ID: z.string().optional(),
  GOOGLE_ADS_CONVERSION_ACTION_ID: z.string().optional(),
  GOOGLE_ADS_DEVELOPER_TOKEN: z.string().optional(),
  GOOGLE_ADS_REFRESH_TOKEN: z.string().optional(),

  // MailerSend (optional — transactional emails: password reset, handoff notifications)
  MAILERSEND_API_KEY: z.string().optional(),
  MAILERSEND_FROM_EMAIL: z.string().optional(),
  MAILERSEND_FROM_NAME: z.string().optional(),

  // Anthropic (AI Conversation Engine)
  ANTHROPIC_API_KEY: z.string().optional(),

  // OpenAI (TTS for Instagram voice replies)
  OPENAI_API_KEY: z.string().optional(),

  // Groq (Whisper transcription for Instagram voice DMs — cheaper + faster than OpenAI)
  GROQ_API_KEY: z.string().optional(),

  // Instagram (Meta Graph API)
  INSTAGRAM_APP_ID: z.string().optional(),
  INSTAGRAM_APP_SECRET: z.string().optional(),
  INSTAGRAM_VERIFY_TOKEN: z.string().optional(),
  INSTAGRAM_CALLBACK_URL: z.string().optional(),

  // Calendly (OAuth)
  CALENDLY_CLIENT_ID: z.string().optional(),
  CALENDLY_CLIENT_SECRET: z.string().optional(),
  CALENDLY_WEBHOOK_SIGNING_KEY: z.string().optional(),
  CALENDLY_REDIRECT_URI: z.string().optional(),

  // Google Calendar (OAuth — for the multi-provider booking feature)
  GOOGLE_CALENDAR_CLIENT_ID: z.string().optional(),
  GOOGLE_CALENDAR_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CALENDAR_REDIRECT_URI: z.string().optional(),

  // Square Appointments (OAuth — for the multi-provider booking feature)
  SQUARE_APP_ID: z.string().optional(),
  SQUARE_APP_SECRET: z.string().optional(),
  SQUARE_REDIRECT_URI: z.string().optional(),
  SQUARE_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),

  // Booking — flag-gate which providers are live. Comma-separated slugs.
  // Valid: CALENDLY, GOOGLE_CALENDAR, SQUARE, APPLE_CALENDAR, BUILT_IN.
  // Default: GOOGLE_CALENDAR. Disabled providers stay compiled but cannot
  // create new bookings or be connected via OAuth.
  BOOKING_ENABLED_PROVIDERS: BookingEnabledProvidersSchema,

  // Server
  PORT: z
    .string()
    .default('4730')
    .transform((val) => parseInt(val, 10)),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  FRONTEND_URL: z.string().default('http://localhost:4731'),
  LOG_LEVEL: z.enum(['verbose', 'debug', 'log', 'warn', 'error']).default('log'),
});

export type ApiEnv = z.infer<typeof ApiEnvSchema>;

// ── Web app environment (VITE_ prefixed) ────────────────────────────
export const WebEnvSchema = z.object({
  VITE_API_URL: z.string().default('http://localhost:4730/api'),
  VITE_GOOGLE_CLIENT_ID: z.string().min(1, 'VITE_GOOGLE_CLIENT_ID is required'),
});

export type WebEnv = z.infer<typeof WebEnvSchema>;

// ── Docker Compose / root environment ───────────────────────────────
export const RootEnvSchema = z.object({
  POSTGRES_PASSWORD: z.string().min(1, 'POSTGRES_PASSWORD is required'),
});

export type RootEnv = z.infer<typeof RootEnvSchema>;

// ── Backwards compat: union schema (deprecated, use specific schemas) ──
/** @deprecated Use ApiEnvSchema, WebEnvSchema, or RootEnvSchema instead */
export const EnvSchema = ApiEnvSchema;
/** @deprecated Use ApiEnv, WebEnv, or RootEnv instead */
export type Env = ApiEnv;
