import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { salonApi, ApiClientError } from '@/lib/api-client';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import {
  SalonProfileForm,
  type SalonProfileFormValues,
} from '@/components/salon/salon-profile-form';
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
    <div className="space-y-10">
      <header className="space-y-6">
        <h2
          className="font-display text-[40px] font-light leading-[0.95] tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          Tell us about your salon
        </h2>
        <div className="h-px w-12 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          This information helps us personalise your AI receptionist.
        </p>
      </header>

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
    </div>
  );
}
