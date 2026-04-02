import { useEffect } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ChevronRight, Loader2 } from 'lucide-react';

import { salonApi, ApiClientError } from '@/lib/api-client';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import {
  BusinessHoursEditor,
  DEFAULT_BUSINESS_HOURS,
  type BusinessHours,
} from './business-hours-editor';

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
const formSchema = z.object({
  name: z.string().min(1, 'Salon name is required').max(100),
  description: z.string().max(500).optional(),
  phone: z.string().max(20).optional(),
  address: z.string().max(500).optional(),
  timezone: z.string().min(1, 'Timezone is required'),
  businessHours: z.custom<BusinessHours>(),
});

type FormValues = z.infer<typeof formSchema>;

// ── Component props ──────────────────────────────────────────────────────────
interface SalonProfileStepProps {
  onNext: () => void;
  onBack: () => void;
}

// ── Component ────────────────────────────────────────────────────────────────
export function SalonProfileStep({ onNext, onBack: _onBack }: SalonProfileStepProps) {
  const queryClient = useQueryClient();
  const { markCompleted, setSalonId, salonId } = useOnboarding();

  // ── Fetch existing salon ────────────────────────────────────────────────
  const {
    data: existingSalon,
    isLoading: isSalonLoading,
    isError: isSalonMissing,
  } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: (failureCount, error) => {
      // Don't retry 404 — salon simply doesn't exist yet
      if (error instanceof ApiClientError && error.status === 404) return false;
      return failureCount < 2;
    },
  });

  // ── Form ────────────────────────────────────────────────────────────────
  const {
    register,
    handleSubmit,
    control,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: '',
      description: '',
      phone: '',
      address: '',
      timezone: 'America/New_York',
      businessHours: DEFAULT_BUSINESS_HOURS,
    },
  });

  // Populate form once salon data arrives
  useEffect(() => {
    if (existingSalon) {
      reset({
        name: existingSalon.name,
        description: existingSalon.description ?? '',
        phone: existingSalon.phone ?? '',
        address: existingSalon.address ?? '',
        timezone: existingSalon.timezone ?? 'America/New_York',
        businessHours:
          (existingSalon.businessHours as BusinessHours | null) ?? DEFAULT_BUSINESS_HOURS,
      });
    }
  }, [existingSalon, reset]);

  // ── Mutations ───────────────────────────────────────────────────────────
  const createMutation = useMutation({
    mutationFn: salonApi.createSalon,
    onSuccess: (salon) => {
      setSalonId(salon.id);
      void queryClient.invalidateQueries({ queryKey: ['salon', 'me'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Parameters<typeof salonApi.updateSalon>[1] }) =>
      salonApi.updateSalon(id, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon', 'me'] });
    },
  });

  const isPending = createMutation.isPending || updateMutation.isPending || isSubmitting;
  const mutationError = createMutation.error ?? updateMutation.error;

  // ── Submit ──────────────────────────────────────────────────────────────
  async function onSubmit(values: FormValues) {
    const payload = {
      name: values.name,
      description: values.description || undefined,
      phone: values.phone || undefined,
      address: values.address || undefined,
      timezone: values.timezone,
      businessHours: values.businessHours,
    };

    const currentId = existingSalon?.id ?? salonId;

    if (currentId && !isSalonMissing) {
      await updateMutation.mutateAsync({ id: currentId, body: payload });
    } else {
      await createMutation.mutateAsync(payload);
    }

    markCompleted(0);
    onNext();
  }

  // ── Render ──────────────────────────────────────────────────────────────
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Tell us about your salon</CardTitle>
        <CardDescription>
          This information helps us personalise your AI receptionist.
        </CardDescription>
      </CardHeader>

      <CardContent>
        {isSalonLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-5">
            {/* Salon name */}
            <div className="space-y-1.5">
              <Label htmlFor="salon-name">
                Salon name <span className="text-destructive">*</span>
              </Label>
              <Input
                id="salon-name"
                placeholder="e.g. Glow Beauty Studio"
                {...register('name')}
                aria-invalid={!!errors.name}
              />
              {errors.name && (
                <p className="text-xs text-destructive">{errors.name.message}</p>
              )}
            </div>

            {/* Description */}
            <div className="space-y-1.5">
              <Label htmlFor="salon-description">Description</Label>
              <Textarea
                id="salon-description"
                placeholder="A short description of your salon…"
                rows={3}
                {...register('description')}
              />
              {errors.description && (
                <p className="text-xs text-destructive">{errors.description.message}</p>
              )}
            </div>

            {/* Phone */}
            <div className="space-y-1.5">
              <Label htmlFor="salon-phone">Phone number</Label>
              <Input
                id="salon-phone"
                type="tel"
                placeholder="e.g. (555) 123-4567"
                {...register('phone')}
              />
              {errors.phone && (
                <p className="text-xs text-destructive">{errors.phone.message}</p>
              )}
            </div>

            {/* Address */}
            <div className="space-y-1.5">
              <Label htmlFor="salon-address">Address</Label>
              <Textarea
                id="salon-address"
                placeholder="123 Main St, New York, NY 10001"
                rows={2}
                {...register('address')}
              />
              {errors.address && (
                <p className="text-xs text-destructive">{errors.address.message}</p>
              )}
            </div>

            {/* Timezone */}
            <div className="space-y-1.5">
              <Label htmlFor="salon-timezone">Timezone</Label>
              <Controller
                control={control}
                name="timezone"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="salon-timezone" aria-invalid={!!errors.timezone}>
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
              {errors.timezone && (
                <p className="text-xs text-destructive">{errors.timezone.message}</p>
              )}
            </div>

            {/* Business hours */}
            <div className="space-y-2">
              <Label>Business hours</Label>
              <Controller
                control={control}
                name="businessHours"
                render={({ field }) => (
                  <BusinessHoursEditor value={field.value} onChange={field.onChange} />
                )}
              />
            </div>

            {/* Mutation error */}
            {mutationError instanceof Error && (
              <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {mutationError.message}
              </p>
            )}

            {/* Actions */}
            <div className="flex items-center justify-end pt-2">
              <Button type="submit" disabled={isPending} className="gap-1.5">
                {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                Continue
                {!isPending && <ChevronRight className="h-4 w-4" />}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
