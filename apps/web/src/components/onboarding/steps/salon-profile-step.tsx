import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { salonApi, ApiClientError } from '@/lib/api-client';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import { SalonProfileForm, type SalonProfileFormValues } from '@/components/salon/salon-profile-form';
import { type BusinessHours } from './business-hours-editor';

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

  const isPending = createMutation.isPending || updateMutation.isPending;
  const mutationError = createMutation.error ?? updateMutation.error;

  // ── Submit ──────────────────────────────────────────────────────────────
  async function handleSubmit(values: SalonProfileFormValues) {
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

  // Build defaultValues from fetched salon data
  const defaultValues = existingSalon
    ? {
        name: existingSalon.name,
        description: existingSalon.description ?? '',
        phone: existingSalon.phone ?? '',
        address: existingSalon.address ?? '',
        timezone: existingSalon.timezone ?? 'America/New_York',
        businessHours: (existingSalon.businessHours as BusinessHours | null) ?? undefined,
      }
    : undefined;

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
          <SalonProfileForm
            defaultValues={defaultValues}
            onSubmit={handleSubmit}
            isPending={isPending}
            submitLabel="Continue"
            error={mutationError instanceof Error ? mutationError : null}
          />
        )}
      </CardContent>
    </Card>
  );
}

