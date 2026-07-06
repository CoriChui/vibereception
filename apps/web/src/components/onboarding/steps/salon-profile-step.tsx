import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';

import { apiClient, salonApi, instagramApi, ApiClientError } from '@/lib/api-client';
import type { ExtractedSalonProfile } from '@/lib/api-client';
import {
  SalonProfileForm,
  type SalonProfileFormValues,
  type InstagramAutoFill,
} from '@/components/salon/salon-profile-form';

// ── Component props ──────────────────────────────────────────────────────────
interface SalonProfileStepProps {
  onNext: () => void;
}

// ── Component ────────────────────────────────────────────────────────────────
export function SalonProfileStep({ onNext }: SalonProfileStepProps) {
  const queryClient = useQueryClient();
  const { t } = useTranslation(['onboarding', 'common']);
  const [extractedProfile, setExtractedProfile] = useState<ExtractedSalonProfile | null>(null);
  const [igExtracted, setIgExtracted] = useState(false);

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

  // ── Instagram connection status ─────────────────────────────────────────
  const { data: igStatus } = useQuery({
    queryKey: ['instagram', 'status'],
    queryFn: () =>
      apiClient<{ connected: boolean; connection: { instagramUsername: string | null } | null }>(
        '/instagram/status',
      ),
    retry: false,
  });

  const igConnected = igStatus?.connected ?? false;
  const igUsername = igStatus?.connection?.instagramUsername ?? null;

  // ── Instagram extraction ──────────────────────────────────────────────
  const extractMutation = useMutation({
    mutationFn: () => instagramApi.extractProfile(),
    onSuccess: (data) => {
      setExtractedProfile(data);
      setIgExtracted(true);
    },
  });

  const handleExtract = useCallback(() => {
    extractMutation.mutate();
  }, [extractMutation]);

  // ── Mutations ───────────────────────────────────────────────────────────
  const createMutation = useMutation({
    mutationFn: salonApi.createSalon,
    onSuccess: () => {
      // The salonId used by downstream steps is derived from the
      // ['salon', 'me'] query — invalidating it is enough for the
      // onboarding page to pick up the newly created salon.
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
    // Business hours are intentionally NOT set here. They're configured
    // later in the Booking step when the user picks "Built-in scheduler"
    // (or pulled from an external provider on OAuth connect). See
    // booking-provider-step.tsx for the inline hours editor.
    const payload = {
      name: values.name,
      description: values.description || undefined,
      phone: values.phone || undefined,
      address: values.address || undefined,
      timezone: values.timezone,
      currency: values.currency,
    };

    if (existingSalon?.id && !isSalonMissing) {
      await updateMutation.mutateAsync({ id: existingSalon.id, body: payload });
    } else {
      await createMutation.mutateAsync(payload);
    }

    // Parent's onNext is `advance()` which marks step 0 complete AND
    // bumps to step 1 in a single onboarding PUT.
    onNext();
  }

  // Build defaultValues from fetched salon data, overlaid with extracted profile
  const baseValues = existingSalon
    ? {
        name: existingSalon.name,
        description: existingSalon.description ?? '',
        phone: existingSalon.phone ?? '',
        address: existingSalon.address ?? '',
        timezone: existingSalon.timezone ?? 'America/New_York',
        currency: existingSalon.currency ?? 'USD',
      }
    : undefined;

  // Overlay extraction results — only fill fields that are currently empty
  const defaultValues =
    baseValues && extractedProfile
      ? {
          name: baseValues.name || extractedProfile.name || '',
          description: baseValues.description || extractedProfile.description || '',
          phone: baseValues.phone || extractedProfile.phone || '',
          address: baseValues.address || extractedProfile.address || '',
          timezone: baseValues.timezone,
        }
      : extractedProfile && !baseValues
        ? {
            name: extractedProfile.name || '',
            description: extractedProfile.description || '',
            phone: extractedProfile.phone || '',
            address: extractedProfile.address || '',
            timezone: 'America/New_York',
          }
        : baseValues;

  // Instagram auto-fill state
  const instagramAutoFill: InstagramAutoFill | undefined = igConnected
    ? {
        connected: true,
        username: igUsername,
        extracting: extractMutation.isPending,
        extracted: igExtracted,
        onExtract: handleExtract,
      }
    : undefined;

  // ── Render ──────────────────────────────────────────────────────────────
  return (
    <div className="space-y-10">
      <header className="space-y-6">
        <h2
          className="font-display text-[28px] font-light leading-[0.95] tracking-[-0.02em] text-foreground sm:text-[34px] md:text-[40px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {t('profileStep.title')}
        </h2>
        <div className="h-px w-12 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {t('profileStep.subtitle')}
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
          submitLabel={t('common:actions.continue')}
          error={mutationError instanceof Error ? mutationError : null}
          instagramAutoFill={instagramAutoFill}
        />
      )}
    </div>
  );
}
