// Type-safe translation keys. Derived from the English resources, which are the
// source of truth. `t('auth:login.title')` autocompletes and fails to compile on
// typos or missing keys.
import 'i18next';

import type enCommon from '@/locales/en/common.json';
import type enAuth from '@/locales/en/auth.json';
import type enOnboarding from '@/locales/en/onboarding.json';
import type enDashboard from '@/locales/en/dashboard.json';
import type enSettings from '@/locales/en/settings.json';
import type enSalon from '@/locales/en/salon.json';
import type enBooking from '@/locales/en/booking.json';
import type enLegal from '@/locales/en/legal.json';
import type enErrors from '@/locales/en/errors.json';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common';
    resources: {
      common: typeof enCommon;
      auth: typeof enAuth;
      onboarding: typeof enOnboarding;
      dashboard: typeof enDashboard;
      settings: typeof enSettings;
      salon: typeof enSalon;
      booking: typeof enBooking;
      legal: typeof enLegal;
      errors: typeof enErrors;
    };
  }
}
