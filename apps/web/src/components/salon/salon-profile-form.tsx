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
import {
  BusinessHoursEditor,
  DEFAULT_BUSINESS_HOURS,
  type BusinessHours,
} from '@/components/onboarding/steps/business-hours-editor';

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
export const salonProfileFormSchema = z.object({
  name: z.string().min(1, 'Salon name is required').max(100),
  description: z.string().max(500).optional(),
  phone: z.string().max(20).optional(),
  address: z.string().max(500).optional(),
  timezone: z.string().min(1, 'Timezone is required'),
  businessHours: z.custom<BusinessHours>(),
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
      businessHours: DEFAULT_BUSINESS_HOURS,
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
        businessHours: DEFAULT_BUSINESS_HOURS,
        ...defaultValues,
      });
    }
  }, [defaultValues, reset]);

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-12">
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

      <EditorialField label="Business hours">
        <Controller
          control={control}
          name="businessHours"
          render={({ field }) => (
            <BusinessHoursEditor value={field.value} onChange={field.onChange} />
          )}
        />
      </EditorialField>

      {error instanceof Error && <EditorialFormError>{error.message}</EditorialFormError>}

      <div className="flex items-center justify-end pt-4">
        <EditorialSubmitButton loading={isPending}>{submitLabel}</EditorialSubmitButton>
      </div>
    </form>
  );
}
