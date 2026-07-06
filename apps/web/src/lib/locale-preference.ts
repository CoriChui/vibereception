import { LOCALE_STORAGE_KEY, type AppLocale } from '@/lib/i18n';
import { authApi } from '@/lib/api-client';

/**
 * Persist the user's chosen locale. Always writes to localStorage (so the choice
 * survives reloads even for anonymous visitors arriving from the landing via
 * `?lang=`). If the visitor is authenticated the write also propagates to their
 * profile so the preference follows them across devices — best-effort, silently
 * ignored when logged out.
 */
export async function persistLocalePreference(locale: AppLocale): Promise<void> {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // storage unavailable (private mode / disabled) — non-fatal
  }
  try {
    await authApi.updateLocale(locale);
  } catch {
    // not logged in or offline — the localStorage cache still holds the choice
  }
}
