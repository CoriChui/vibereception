import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import { resources, defaultNS, ns } from './resources';

/** Locales the app ships. `en` is the source/fallback. */
export const SUPPORTED_LOCALES = ['en', 'ru', 'uz'] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

/** localStorage key the detector caches the chosen language under. */
export const LOCALE_STORAGE_KEY = 'vibe_lang';

/**
 * Whether this device already had a stored language when the app booted — read
 * BEFORE the detector runs and caches its own value into localStorage. Used to
 * decide precedence on session restore: a device that already carries a choice
 * (from the landing's `?lang=` or a prior visit) keeps it; only a truly fresh
 * device with no stored choice adopts the account's saved locale.
 */
export const hadStoredLocaleAtBoot: boolean = (() => {
  try {
    return typeof localStorage !== 'undefined' && !!localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return false;
  }
})();

/** Human labels for the language switcher (in their own language). */
export const LOCALE_LABELS: Record<AppLocale, string> = {
  en: 'English',
  ru: 'Русский',
  uz: 'Oʻzbekcha',
};

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** The currently active app locale (base language only), for non-React callers. */
export function getCurrentLocale(): AppLocale {
  const lng = i18n.resolvedLanguage ?? i18n.language;
  return isAppLocale(lng) ? lng : 'en';
}

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources,
    ns,
    defaultNS,
    fallbackLng: 'en',
    supportedLngs: [...SUPPORTED_LOCALES],
    // Treat `ru-RU`, `uz-Latn`, `en-US` etc. as their base locale.
    nonExplicitSupportedLngs: true,
    load: 'languageOnly',
    interpolation: {
      // React already escapes output — double-escaping mangles apostrophes etc.
      escapeValue: false,
    },
    react: {
      // Resources are bundled and available synchronously at init, so there is
      // never an async load to suspend on. Skipping Suspense avoids blank flashes.
      useSuspense: false,
    },
    detection: {
      // The external landing sends the choice via `?lang=`. After that we
      // remember it in localStorage; a logged-in user's DB `locale` overrides
      // imperatively via `changeLanguage` in auth-context.
      order: ['querystring', 'localStorage', 'navigator'],
      lookupQuerystring: 'lang',
      lookupLocalStorage: LOCALE_STORAGE_KEY,
      caches: ['localStorage'],
    },
    returnNull: false,
  });

export default i18n;
