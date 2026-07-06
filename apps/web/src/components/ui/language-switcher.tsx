import { useTranslation } from 'react-i18next';
import { SUPPORTED_LOCALES, LOCALE_LABELS, isAppLocale, type AppLocale } from '@/lib/i18n';
import { persistLocalePreference } from '@/lib/locale-preference';
import { cn } from '@/lib/utils';

/**
 * Segmented language switcher (EN · RU · UZ) in the editorial house style.
 * Persists the choice to localStorage and, when logged in, to the user's
 * profile so it follows them across devices.
 */
export function LanguageSwitcher({ className }: { className?: string }) {
  const { i18n } = useTranslation();
  const active: AppLocale = isAppLocale(i18n.resolvedLanguage) ? i18n.resolvedLanguage : 'en';

  const change = (locale: AppLocale) => {
    if (locale === active) return;
    void i18n.changeLanguage(locale);
    void persistLocalePreference(locale);
  };

  return (
    <div
      className={cn('flex items-center gap-3 text-[10px] uppercase tracking-[0.2em]', className)}
      role="group"
      aria-label={LOCALE_LABELS[active]}
    >
      {SUPPORTED_LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          onClick={() => change(locale)}
          aria-pressed={locale === active}
          className={cn(
            'transition-colors',
            locale === active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {locale}
        </button>
      ))}
    </div>
  );
}
