// Central registry of translation resources. Namespaces are split by app area
// so files stay small and can be code-split later. `en` is the source of truth
// for typing (see i18next.d.ts).

import enCommon from '@/locales/en/common.json';
import enAuth from '@/locales/en/auth.json';
import enOnboarding from '@/locales/en/onboarding.json';
import enDashboard from '@/locales/en/dashboard.json';
import enSettings from '@/locales/en/settings.json';
import enSalon from '@/locales/en/salon.json';
import enBooking from '@/locales/en/booking.json';
import enLegal from '@/locales/en/legal.json';
import enErrors from '@/locales/en/errors.json';

import ruCommon from '@/locales/ru/common.json';
import ruAuth from '@/locales/ru/auth.json';
import ruOnboarding from '@/locales/ru/onboarding.json';
import ruDashboard from '@/locales/ru/dashboard.json';
import ruSettings from '@/locales/ru/settings.json';
import ruSalon from '@/locales/ru/salon.json';
import ruBooking from '@/locales/ru/booking.json';
import ruLegal from '@/locales/ru/legal.json';
import ruErrors from '@/locales/ru/errors.json';

import uzCommon from '@/locales/uz/common.json';
import uzAuth from '@/locales/uz/auth.json';
import uzOnboarding from '@/locales/uz/onboarding.json';
import uzDashboard from '@/locales/uz/dashboard.json';
import uzSettings from '@/locales/uz/settings.json';
import uzSalon from '@/locales/uz/salon.json';
import uzBooking from '@/locales/uz/booking.json';
import uzLegal from '@/locales/uz/legal.json';
import uzErrors from '@/locales/uz/errors.json';

export const ns = [
  'common',
  'auth',
  'onboarding',
  'dashboard',
  'settings',
  'salon',
  'booking',
  'legal',
  'errors',
] as const;

export const defaultNS = 'common';

export const resources = {
  en: {
    common: enCommon,
    auth: enAuth,
    onboarding: enOnboarding,
    dashboard: enDashboard,
    settings: enSettings,
    salon: enSalon,
    booking: enBooking,
    legal: enLegal,
    errors: enErrors,
  },
  ru: {
    common: ruCommon,
    auth: ruAuth,
    onboarding: ruOnboarding,
    dashboard: ruDashboard,
    settings: ruSettings,
    salon: ruSalon,
    booking: ruBooking,
    legal: ruLegal,
    errors: ruErrors,
  },
  uz: {
    common: uzCommon,
    auth: uzAuth,
    onboarding: uzOnboarding,
    dashboard: uzDashboard,
    settings: uzSettings,
    salon: uzSalon,
    booking: uzBooking,
    legal: uzLegal,
    errors: uzErrors,
  },
} as const;
