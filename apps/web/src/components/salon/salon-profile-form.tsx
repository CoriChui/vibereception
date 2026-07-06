import { useEffect } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Instagram, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_CURRENCIES } from '@/lib/currency';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  EditorialField,
  EditorialInput,
  EditorialTextarea,
  EditorialSubmitButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';

// ── Timezones ───────────────────────────────────────────────────────────────
// Curated list covering the regions where VibeReception salons exist or are
// likely to onboard soon. On first onboarding we auto-select the user's
// browser-resolved timezone (via Intl) so most users never have to touch it.
const COMMON_TIMEZONES = [
  // Americas
  { value: 'America/New_York', label: 'Eastern Time (ET)' },
  { value: 'America/Chicago', label: 'Central Time (CT)' },
  { value: 'America/Denver', label: 'Mountain Time (MT)' },
  { value: 'America/Los_Angeles', label: 'Pacific Time (PT)' },
  { value: 'America/Anchorage', label: 'Alaska Time (AKT)' },
  { value: 'Pacific/Honolulu', label: 'Hawaii Time (HT)' },
  { value: 'America/Phoenix', label: 'Arizona (no DST)' },
  { value: 'America/Toronto', label: 'Toronto / Montreal' },
  { value: 'America/Vancouver', label: 'Vancouver' },
  { value: 'America/Mexico_City', label: 'Mexico City' },
  { value: 'America/Sao_Paulo', label: 'São Paulo' },
  // Europe
  { value: 'Europe/London', label: 'London / Dublin' },
  { value: 'Europe/Paris', label: 'Paris' },
  { value: 'Europe/Berlin', label: 'Berlin / Amsterdam' },
  { value: 'Europe/Madrid', label: 'Madrid / Lisbon' },
  { value: 'Europe/Rome', label: 'Rome' },
  { value: 'Europe/Warsaw', label: 'Warsaw' },
  { value: 'Europe/Bucharest', label: 'Bucharest' },
  { value: 'Europe/Riga', label: 'Riga / Tallinn / Vilnius' },
  { value: 'Europe/Helsinki', label: 'Helsinki' },
  { value: 'Europe/Athens', label: 'Athens / Sofia' },
  { value: 'Europe/Istanbul', label: 'Istanbul' },
  { value: 'Europe/Moscow', label: 'Moscow / St. Petersburg' },
  { value: 'Europe/Kiev', label: 'Kyiv' },
  // Middle East / Africa
  { value: 'Asia/Dubai', label: 'Dubai / Abu Dhabi' },
  { value: 'Asia/Jerusalem', label: 'Tel Aviv / Jerusalem' },
  { value: 'Africa/Cairo', label: 'Cairo' },
  { value: 'Africa/Johannesburg', label: 'Johannesburg' },
  // Asia / Pacific
  { value: 'Asia/Almaty', label: 'Almaty / Tashkent' },
  { value: 'Asia/Bangkok', label: 'Bangkok / Jakarta' },
  { value: 'Asia/Singapore', label: 'Singapore / Kuala Lumpur' },
  { value: 'Asia/Hong_Kong', label: 'Hong Kong' },
  { value: 'Asia/Shanghai', label: 'Shanghai / Beijing' },
  { value: 'Asia/Tokyo', label: 'Tokyo' },
  { value: 'Asia/Seoul', label: 'Seoul' },
  { value: 'Australia/Sydney', label: 'Sydney / Melbourne' },
  { value: 'Australia/Perth', label: 'Perth' },
  { value: 'Pacific/Auckland', label: 'Auckland' },
] as const;

/**
 * Resolve the user's local IANA timezone via Intl. Falls back to
 * America/New_York when the browser doesn't expose one (rare).
 */
function detectBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || 'America/New_York';
  } catch {
    return 'America/New_York';
  }
}

// ── Form schema ──────────────────────────────────────────────────────────────
//
// Business hours are NOT part of the Salon Profile form anymore. They're
// configured on the Booking step when the user picks "Built-in scheduler"
// (the only case where we own availability) or pulled from the external
// provider on OAuth connect. See onboarding/steps/booking-provider-step.tsx
// for the inline hours editor and meta-app-review-plan.md for the
// source-of-truth design.
export const salonProfileFormSchema = z.object({
  name: z.string().min(1, 'Salon name is required').max(100),
  description: z.string().max(500).optional(),
  phone: z.string().max(20).optional(),
  address: z.string().max(500).optional(),
  timezone: z.string().min(1, 'Timezone is required'),
  currency: z.string().length(3, 'Currency code must be 3 letters'),
});

export type SalonProfileFormValues = z.infer<typeof salonProfileFormSchema>;

// ── Auto-fill from Instagram ─────────────────────────────────────────────────
export interface InstagramAutoFill {
  /** Whether Instagram is connected for this salon */
  connected: boolean;
  /** The IG username for the "Extracted from @..." indicator */
  username: string | null;
  /** Whether extraction is currently in progress */
  extracting: boolean;
  /** Whether the form has been auto-filled from Instagram */
  extracted: boolean;
  /** Trigger the extraction */
  onExtract: () => void;
}

// ── Component props ──────────────────────────────────────────────────────────
export interface SalonProfileFormProps {
  defaultValues?: Partial<SalonProfileFormValues>;
  onSubmit: (values: SalonProfileFormValues) => Promise<void>;
  isPending: boolean;
  submitLabel?: string;
  error?: Error | null;
  /** Instagram auto-fill state. Omit to hide the feature. */
  instagramAutoFill?: InstagramAutoFill;
}

// Maps the schema's English validation messages to localized `salon` keys.
// The Zod schema keeps its English strings (it's the validation source of
// truth); we translate them at render time where the error is displayed.
const FIELD_ERROR_KEYS = {
  'Salon name is required': 'salonProfile.errors.nameRequired',
  'Timezone is required': 'salonProfile.errors.timezoneRequired',
  'Currency code must be 3 letters': 'salonProfile.errors.currencyLength',
} as const;

// Shared className for editorial select triggers — matches the underline input
// treatment so the dropdown fits the form language instead of looking like a box.
const EDITORIAL_SELECT_TRIGGER =
  'h-11 w-full rounded-none border-0 border-b border-border bg-transparent px-0 font-display text-[17px] font-light text-foreground transition-colors focus:border-accent focus:outline-none focus:ring-0 focus:ring-offset-0 data-[placeholder]:text-muted-foreground/40 [&>span]:font-display';

// ── Component ────────────────────────────────────────────────────────────────
export function SalonProfileForm({
  defaultValues,
  onSubmit,
  isPending,
  submitLabel,
  error,
  instagramAutoFill,
}: SalonProfileFormProps) {
  const { t } = useTranslation(['salon', 'common']);

  // Translate a schema validation message when we have a matching key,
  // otherwise fall back to the raw message (e.g. Zod's default max-length copy).
  function translateError(message?: string): string | undefined {
    if (!message) return undefined;
    if (message in FIELD_ERROR_KEYS) {
      return t(FIELD_ERROR_KEYS[message as keyof typeof FIELD_ERROR_KEYS]);
    }
    return message;
  }

  const {
    register,
    handleSubmit,
    control,
    reset,
    formState: { errors },
  } = useForm<SalonProfileFormValues>({
    resolver: zodResolver(salonProfileFormSchema),
    defaultValues: {
      name: '',
      description: '',
      phone: '',
      address: '',
      timezone: detectBrowserTimezone(),
      currency: 'USD',
      ...defaultValues,
    },
  });

  // Re-populate when defaultValues change (e.g. after async fetch)
  useEffect(() => {
    if (defaultValues) {
      reset({
        name: '',
        description: '',
        phone: '',
        address: '',
        timezone: 'America/New_York',
        ...defaultValues,
      });
    }
  }, [defaultValues, reset]);

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      noValidate
      className="space-y-4 pb-16 sm:space-y-6 md:space-y-12 lg:pb-0"
    >
      {/* Instagram auto-fill */}
      {instagramAutoFill?.connected && !instagramAutoFill.extracted && (
        <button
          type="button"
          disabled={instagramAutoFill.extracting}
          onClick={instagramAutoFill.onExtract}
          className="group flex w-full items-center gap-3 border border-border bg-transparent px-4 py-3 text-left transition-colors hover:border-accent/40 hover:bg-accent/[0.03] disabled:pointer-events-none disabled:opacity-60"
        >
          {instagramAutoFill.extracting ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" strokeWidth={1.5} />
          ) : (
            <Instagram
              className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-accent"
              strokeWidth={1.5}
            />
          )}
          <span className="flex flex-col gap-0.5">
            <span className="text-[12px] font-medium tracking-[0.01em] text-foreground">
              {instagramAutoFill.extracting
                ? t('salonProfile.instagram.extracting')
                : t('salonProfile.instagram.autoFill')}
            </span>
            <span className="text-[11px] italic text-muted-foreground/70">
              {instagramAutoFill.extracting
                ? t('salonProfile.instagram.extractingHint')
                : t('salonProfile.instagram.autoFillHint')}
            </span>
          </span>
        </button>
      )}

      {instagramAutoFill?.extracted && instagramAutoFill.username && (
        <div className="flex items-center gap-2 text-[11px] italic text-muted-foreground/70">
          <Instagram className="h-3.5 w-3.5 text-accent/60" strokeWidth={1.5} />
          <span>
            {t('salonProfile.instagram.extractedFrom', { username: instagramAutoFill.username })}
          </span>
        </div>
      )}

      <EditorialField
        label={t('salonProfile.fields.name.label')}
        htmlFor="salon-name"
        error={translateError(errors.name?.message)}
      >
        <EditorialInput
          id="salon-name"
          placeholder={t('salonProfile.fields.name.placeholder')}
          autoComplete="organization"
          {...register('name')}
          aria-invalid={!!errors.name}
        />
      </EditorialField>

      <EditorialField
        label={t('salonProfile.fields.description.label')}
        optional
        htmlFor="salon-description"
        error={translateError(errors.description?.message)}
      >
        <EditorialTextarea
          id="salon-description"
          placeholder={t('salonProfile.fields.description.placeholder')}
          rows={3}
          {...register('description')}
        />
      </EditorialField>

      <EditorialField
        label={t('salonProfile.fields.phone.label')}
        optional
        htmlFor="salon-phone"
        error={translateError(errors.phone?.message)}
      >
        <EditorialInput
          id="salon-phone"
          type="tel"
          placeholder={t('salonProfile.fields.phone.placeholder')}
          autoComplete="tel"
          {...register('phone')}
        />
      </EditorialField>

      <EditorialField
        label={t('salonProfile.fields.address.label')}
        optional
        htmlFor="salon-address"
        error={translateError(errors.address?.message)}
      >
        <EditorialTextarea
          id="salon-address"
          placeholder={t('salonProfile.fields.address.placeholder')}
          rows={2}
          autoComplete="street-address"
          {...register('address')}
        />
      </EditorialField>

      <EditorialField
        label={t('salonProfile.fields.timezone.label')}
        htmlFor="salon-timezone"
        error={translateError(errors.timezone?.message)}
      >
        <Controller
          control={control}
          name="timezone"
          render={({ field }) => {
            // Ensure the current value is always present in the dropdown.
            // If the salon has a timezone outside our curated list
            // (e.g. saved from a different region), graft it in at the top.
            const inList = COMMON_TIMEZONES.some((tz) => tz.value === field.value);
            const options = inList
              ? COMMON_TIMEZONES
              : [{ value: field.value, label: field.value }, ...COMMON_TIMEZONES];
            return (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger
                  id="salon-timezone"
                  className={EDITORIAL_SELECT_TRIGGER}
                  aria-invalid={!!errors.timezone}
                >
                  <SelectValue placeholder={t('salonProfile.fields.timezone.placeholder')} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((tz) => (
                    <SelectItem key={tz.value} value={tz.value}>
                      {tz.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            );
          }}
        />
      </EditorialField>

      <EditorialField
        label={t('salonProfile.fields.currency.label')}
        htmlFor="salon-currency"
        error={translateError(errors.currency?.message)}
      >
        <Controller
          control={control}
          name="currency"
          render={({ field }) => (
            <Select value={field.value} onValueChange={field.onChange}>
              <SelectTrigger
                id="salon-currency"
                className={EDITORIAL_SELECT_TRIGGER}
                aria-invalid={!!errors.currency}
              >
                <SelectValue placeholder={t('salonProfile.fields.currency.placeholder')} />
              </SelectTrigger>
              <SelectContent>
                {SUPPORTED_CURRENCIES.map((c) => (
                  <SelectItem key={c.code} value={c.code}>
                    {c.symbol} — {c.code} ({c.label})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
      </EditorialField>

      {error instanceof Error && <EditorialFormError>{error.message}</EditorialFormError>}

      <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-border bg-background/95 px-4 py-3 backdrop-blur-sm lg:static lg:mt-6 lg:border-t-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none">
        <EditorialSubmitButton loading={isPending} className="w-full lg:w-auto lg:ml-auto lg:block">
          {submitLabel ?? t('common:actions.save')}
        </EditorialSubmitButton>
      </div>
    </form>
  );
}
