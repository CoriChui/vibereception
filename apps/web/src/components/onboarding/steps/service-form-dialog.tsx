import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{isEditing ? 'Edit Service' : 'Add Service'}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {/* Name */}
          <div className="space-y-1.5">
            <Label htmlFor="service-name">Name</Label>
            <Input
              id="service-name"
              placeholder="e.g. Haircut & Blowdry"
              {...register('name')}
            />
            {errors.name && (
              <p className="text-sm text-destructive">{errors.name.message}</p>
            )}
          </div>

          {/* Description */}
          <div className="space-y-1.5">
            <Label htmlFor="service-description">
              Description{' '}
              <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <Textarea
              id="service-description"
              placeholder="Brief description of the service"
              rows={3}
              {...register('description')}
            />
            {errors.description && (
              <p className="text-sm text-destructive">{errors.description.message}</p>
            )}
          </div>

          {/* Price */}
          <div className="space-y-1.5">
            <Label htmlFor="service-price">Price ($)</Label>
            <Input
              id="service-price"
              type="text"
              inputMode="decimal"
              placeholder="e.g. 75 or 75.00"
              {...register('price')}
            />
            {errors.price && (
              <p className="text-sm text-destructive">{errors.price.message}</p>
            )}
          </div>

          {/* Duration */}
          <div className="space-y-1.5">
            <Label htmlFor="service-duration">Duration</Label>
            <Select
              value={String(durationValue)}
              onValueChange={(val) => setValue('durationMinutes', Number(val))}
            >
              <SelectTrigger id="service-duration">
                <SelectValue placeholder="Select duration" />
              </SelectTrigger>
              <SelectContent>
                {DURATION_OPTIONS.map((mins) => (
                  <SelectItem key={mins} value={String(mins)}>
                    {mins} min
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.durationMinutes && (
              <p className="text-sm text-destructive">{errors.durationMinutes.message}</p>
            )}
          </div>

          {mutationError && (
            <p className="text-sm text-destructive">
              {mutationError instanceof Error ? mutationError.message : 'Something went wrong'}
            </p>
          )}

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? 'Saving...' : isEditing ? 'Save Changes' : 'Add Service'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
