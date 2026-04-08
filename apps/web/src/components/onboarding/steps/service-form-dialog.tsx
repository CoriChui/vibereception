import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialSheetFooter,
  EditorialSheetSpacer,
  EditorialField,
  EditorialInput,
  EditorialTextarea,
  EditorialDurationPicker,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { salonApi } from '@/lib/api-client';
import type { SalonService } from '@receptionist/shared';

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120] as const;

const serviceFormSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100, 'Name must be 100 characters or fewer'),
  description: z.string().max(500, 'Description must be 500 characters or fewer').optional(),
  price: z
    .string()
    .min(1, 'Price is required')
    .regex(/^\d+(\.\d{1,2})?$/, 'Price must be a positive number (e.g. 25 or 25.00)'),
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
  const isEditing = !!service;
  const queryClient = useQueryClient();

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
        title={isEditing ? 'Edit service' : 'Add a service'}
        subtitle={
          isEditing
            ? 'Refine the details your clients will see.'
            : 'Compose a service your receptionist can offer on your behalf.'
        }
      >
        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-1 flex-col">
          <EditorialSheetBody>
            <EditorialField label="Name" htmlFor="service-name" error={errors.name?.message}>
              <EditorialInput
                id="service-name"
                placeholder="Haircut & blowdry"
                autoFocus
                {...register('name')}
              />
            </EditorialField>

            <EditorialField
              label="Description"
              optional
              htmlFor="service-description"
              error={errors.description?.message}
            >
              <EditorialTextarea
                id="service-description"
                placeholder="A precision cut followed by a glossy finish"
                rows={3}
                {...register('description')}
              />
            </EditorialField>

            <EditorialField label="Price" htmlFor="service-price" error={errors.price?.message}>
              <EditorialInput
                id="service-price"
                type="text"
                inputMode="decimal"
                placeholder="75"
                leftAdornment="$"
                {...register('price')}
              />
            </EditorialField>

            <EditorialField label="Duration" error={errors.durationMinutes?.message}>
              <EditorialDurationPicker
                value={durationValue}
                onChange={(val) => setValue('durationMinutes', val, { shouldValidate: true })}
                presets={DURATION_OPTIONS}
                min={5}
                max={480}
                step={5}
              />
            </EditorialField>
          </EditorialSheetBody>

          <EditorialSheetFooter>
            {mutationError ? (
              <EditorialFormError>
                {mutationError instanceof Error ? mutationError.message : 'Something went wrong'}
              </EditorialFormError>
            ) : (
              <EditorialSheetSpacer />
            )}
            <EditorialCancelButton onClick={() => onOpenChange(false)} disabled={isPending}>
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton
              loading={isPending}
              loadingText={isEditing ? 'Saving' : 'Adding'}
            >
              {isEditing ? 'Save changes' : 'Add service'}
            </EditorialSubmitButton>
          </EditorialSheetFooter>
        </form>
      </EditorialSheetContent>
    </EditorialSheet>
  );
}
