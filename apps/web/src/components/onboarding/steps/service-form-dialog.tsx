import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialField,
  EditorialInput,
  EditorialTextarea,
  EditorialDurationPicker,
  EditorialSubmitButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { bookingApi, salonApi } from '@/lib/api-client';
import { getCurrencySymbol } from '@/lib/currency';
import type { SalonService } from '@receptionist/shared';

/**
 * Providers with a native service catalog. Salons on these providers get
 * a hint banner explaining that manually-added services won't be bookable
 * via the external calendar system (they'll route to human handoff at
 * book time) — the intended path is to create the service in the
 * provider first, then use "Import from <provider>" instead.
 */
const CATALOG_PROVIDER_LABELS: Record<string, string> = {
  CALENDLY: 'Calendly',
  SQUARE: 'Square',
};

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120] as const;

const serviceFormSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100, 'Name must be 100 characters or fewer'),
  description: z.string().max(500, 'Description must be 500 characters or fewer').optional(),
  price: z
    .string()
    .transform((v) => (v.trim() === '' ? '0' : v.trim()))
    .pipe(z.string().regex(/^\d+(\.\d{1,2})?$/, 'Price must be a number (e.g. 0, 25, or 25.00)')),
  durationMinutes: z.number().int().positive(),
});

type ServiceFormValues = z.infer<typeof serviceFormSchema>;

interface ServiceFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  salonId: string;
  service?: SalonService;
}

export function ServiceFormDialog({
  open,
  onOpenChange,
  salonId,
  service,
}: ServiceFormDialogProps) {
  const { t } = useTranslation(['onboarding', 'common']);
  const isEditing = !!service;
  const isImported = !!service?.provider;
  const queryClient = useQueryClient();

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
    enabled: open,
  });
  const currencySymbol = getCurrencySymbol(salon?.currency);

  // Only shown on create (not edit) and only when the active provider
  // has a native catalog — hidden for Google/Apple/Fresha/Built-in
  // where manual services are the only path and the hint would be
  // noise. Using `enabled: open` so we don't fetch until the user
  // actually opens the dialog.
  const { data: bookingStatus } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
    enabled: open && !isEditing,
  });
  const catalogProviderLabel =
    !isEditing && bookingStatus?.activeProvider
      ? CATALOG_PROVIDER_LABELS[bookingStatus.activeProvider]
      : null;

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors },
  } = useForm<ServiceFormValues>({
    resolver: zodResolver(serviceFormSchema),
    defaultValues: {
      name: '',
      description: '',
      price: '',
      durationMinutes: 60,
    },
  });

  // Populate form when editing
  useEffect(() => {
    if (open && service) {
      reset({
        name: service.name,
        description: service.description ?? '',
        price: service.price,
        durationMinutes: service.durationMinutes,
      });
    } else if (open && !service) {
      reset({
        name: '',
        description: '',
        price: '',
        durationMinutes: 60,
      });
    }
  }, [open, service, reset]);

  const createMutation = useMutation({
    mutationFn: (values: ServiceFormValues) =>
      salonApi.createSalonService(salonId, {
        name: values.name,
        description: values.description || undefined,
        price: values.price,
        durationMinutes: values.durationMinutes,
        isActive: true,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      onOpenChange(false);
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: ServiceFormValues) =>
      salonApi.updateSalonService(salonId, service!.id, {
        name: values.name,
        description: values.description || undefined,
        price: values.price,
        durationMinutes: values.durationMinutes,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      onOpenChange(false);
    },
  });

  const isPending = createMutation.isPending || updateMutation.isPending;
  const mutationError = createMutation.error ?? updateMutation.error;

  function onSubmit(values: ServiceFormValues) {
    if (isEditing) {
      updateMutation.mutate(values);
    } else {
      createMutation.mutate(values);
    }
  }

  const durationValue = watch('durationMinutes');

  return (
    <EditorialSheet open={open} onOpenChange={onOpenChange}>
      <EditorialSheetContent
        title={isEditing ? t('serviceDialog.editTitle') : t('serviceDialog.addTitle')}
        subtitle={isEditing ? t('serviceDialog.editSubtitle') : t('serviceDialog.addSubtitle')}
      >
        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-1 flex-col">
          <EditorialSheetBody>
            {catalogProviderLabel && (
              <div className="border-l-2 border-accent/40 bg-accent/[0.03] px-4 py-3">
                <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-accent">
                  {t('serviceDialog.headsUp')}
                </p>
                <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
                  {t('serviceDialog.catalogHint', { provider: catalogProviderLabel })}
                </p>
              </div>
            )}

            <EditorialField
              label={t('serviceDialog.nameLabel')}
              htmlFor="service-name"
              error={errors.name?.message}
            >
              <EditorialInput
                id="service-name"
                placeholder={t('serviceDialog.namePlaceholder')}
                autoFocus={!isImported}
                disabled={isImported}
                {...register('name')}
              />
              {isImported && (
                <p className="mt-1 text-[10px] text-muted-foreground/60">
                  {t('serviceDialog.importedHint', {
                    provider: CATALOG_PROVIDER_LABELS[service!.provider!] ?? service!.provider,
                  })}
                </p>
              )}
            </EditorialField>

            <EditorialField
              label={t('serviceDialog.descriptionLabel')}
              optional
              htmlFor="service-description"
              error={errors.description?.message}
            >
              <EditorialTextarea
                id="service-description"
                placeholder={t('serviceDialog.descriptionPlaceholder')}
                rows={3}
                {...register('description')}
              />
            </EditorialField>

            <EditorialField
              label={t('serviceDialog.priceLabel')}
              htmlFor="service-price"
              error={errors.price?.message}
            >
              <EditorialInput
                id="service-price"
                type="text"
                inputMode="decimal"
                placeholder={t('serviceDialog.pricePlaceholder')}
                leftAdornment={currencySymbol}
                {...register('price')}
              />
            </EditorialField>

            <EditorialField
              label={t('serviceDialog.durationLabel')}
              error={errors.durationMinutes?.message}
            >
              {isImported ? (
                <p
                  className="font-display text-[15px] font-light italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  {t('serviceDialog.durationMinutes', { count: durationValue })}
                </p>
              ) : (
                <EditorialDurationPicker
                  value={durationValue}
                  onChange={(val) => setValue('durationMinutes', val, { shouldValidate: true })}
                  presets={DURATION_OPTIONS}
                  min={5}
                  max={480}
                  step={5}
                />
              )}
            </EditorialField>
          </EditorialSheetBody>

          <div className="mt-auto border-t border-border bg-background px-5 py-3 sm:px-8 md:px-12">
            {mutationError && (
              <div className="mb-3">
                <EditorialFormError>
                  {mutationError instanceof Error
                    ? mutationError.message
                    : t('common:states.error')}
                </EditorialFormError>
              </div>
            )}
            <EditorialSubmitButton
              loading={isPending}
              loadingText={isEditing ? t('serviceDialog.saving') : t('serviceDialog.adding')}
              className="w-full"
            >
              {isEditing ? t('serviceDialog.saveChanges') : t('serviceDialog.addService')}
            </EditorialSubmitButton>
          </div>
        </form>
      </EditorialSheetContent>
    </EditorialSheet>
  );
}
