import { useEffect } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';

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
const US_TIMEZONES = [
  { value: 'America/New_York', label: 'Eastern Time (ET)' },
  { value: 'America/Chicago', label: 'Central Time (CT)' },
  { value: 'America/Denver', label: 'Mountain Time (MT)' },
  { value: 'America/Los_Angeles', label: 'Pacific Time (PT)' },
  { value: 'America/Anchorage', label: 'Alaska Time (AKT)' },
  { value: 'Pacific/Honolulu', label: 'Hawaii Time (HT)' },
  { value: 'America/Phoenix', label: 'Arizona (no DST)' },
] as const;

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
});

export type SalonProfileFormValues = z.infer<typeof salonProfileFormSchema>;

// ── Component props ──────────────────────────────────────────────────────────
export interface SalonProfileFormProps {
  defaultValues?: Partial<SalonProfileFormValues>;
  onSubmit: (values: SalonProfileFormValues) => Promise<void>;
  isPending: boolean;
  submitLabel?: string;
  error?: Error | null;
}

// Shared className for editorial select triggers — matches the underline input
// treatment so the dropdown fits the form language instead of looking like a box.
const EDITORIAL_SELECT_TRIGGER =
  'h-11 w-full rounded-none border-0 border-b border-border bg-transparent px-0 font-display text-[17px] font-light text-foreground transition-colors focus:border-accent focus:outline-none focus:ring-0 focus:ring-offset-0 data-[placeholder]:text-muted-foreground/40 [&>span]:font-display';

// ── Component ────────────────────────────────────────────────────────────────
export function SalonProfileForm({
  defaultValues,
  onSubmit,
  isPending,
  submitLabel = 'Save',
  error,
}: SalonProfileFormProps) {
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
      timezone: 'America/New_York',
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
      <EditorialField label="Salon name" htmlFor="salon-name" error={errors.name?.message}>
        <EditorialInput
          id="salon-name"
          placeholder="Glow Beauty Studio"
          autoComplete="organization"
          {...register('name')}
          aria-invalid={!!errors.name}
        />
      </EditorialField>

      <EditorialField
        label="Description"
        optional
        htmlFor="salon-description"
        error={errors.description?.message}
      >
        <EditorialTextarea
          id="salon-description"
          placeholder="A short note about your salon — tone, speciality, atmosphere."
          rows={3}
          {...register('description')}
        />
      </EditorialField>

      <EditorialField
        label="Phone number"
        optional
        htmlFor="salon-phone"
        error={errors.phone?.message}
      >
        <EditorialInput
          id="salon-phone"
          type="tel"
          placeholder="(555) 123-4567"
          autoComplete="tel"
          {...register('phone')}
        />
      </EditorialField>

      <EditorialField
        label="Address"
        optional
        htmlFor="salon-address"
        error={errors.address?.message}
      >
        <EditorialTextarea
          id="salon-address"
          placeholder="123 Main St, New York, NY 10001"
          rows={2}
          autoComplete="street-address"
          {...register('address')}
        />
      </EditorialField>

      <EditorialField label="Timezone" htmlFor="salon-timezone" error={errors.timezone?.message}>
        <Controller
          control={control}
          name="timezone"
          render={({ field }) => (
            <Select value={field.value} onValueChange={field.onChange}>
              <SelectTrigger
                id="salon-timezone"
                className={EDITORIAL_SELECT_TRIGGER}
                aria-invalid={!!errors.timezone}
              >
                <SelectValue placeholder="Select timezone" />
              </SelectTrigger>
              <SelectContent>
                {US_TIMEZONES.map((tz) => (
                  <SelectItem key={tz.value} value={tz.value}>
                    {tz.label}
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
          {submitLabel}
        </EditorialSubmitButton>
      </div>
    </form>
  );
}
