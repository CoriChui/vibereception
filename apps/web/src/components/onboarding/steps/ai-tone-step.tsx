import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';

import { salonApi, ApiClientError } from '@/lib/api-client';
import { AiToneForm } from '@/components/salon/ai-tone-form';

// ── Component props ───────────────────────────────────────────────────────────
interface AiToneStepProps {
  onNext: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────
export function AiToneStep({ onNext }: AiToneStepProps) {
  const queryClient = useQueryClient();
  const { t } = useTranslation(['onboarding', 'common']);

  // ── Fetch existing salon to prepopulate ─────────────────────────────────
  const { data: salon, isLoading: isSalonLoading } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: (failureCount, error) => {
      if (error instanceof ApiClientError && error.status === 404) return false;
      return failureCount < 2;
    },
  });

  // ── Mutation ─────────────────────────────────────────────────────────────
  const updateMutation = useMutation({
    mutationFn: ({ id, t }: { id: string; t: string }) => salonApi.updateSalon(id, { tone: t }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon', 'me'] });
    },
  });

  // ── Submit handler ────────────────────────────────────────────────────────
  async function handleSubmit(tone: string) {
    if (salon?.id) {
      await updateMutation.mutateAsync({ id: salon.id, t: tone });
    }
    // Parent's onNext is `advance()` which marks step 3 complete AND
    // bumps to step 4 in a single onboarding PUT.
    onNext();
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-10">
      <header className="space-y-6">
        <h2
          className="font-display text-[28px] font-light leading-[0.95] tracking-[-0.02em] text-foreground sm:text-[34px] md:text-[40px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {t('voiceStep.title')}
        </h2>
        <div className="h-px w-12 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {t('voiceStep.subtitle')}
        </p>
      </header>

      {isSalonLoading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
        </div>
      ) : (
        <AiToneForm
          defaultTone={salon?.tone ?? ''}
          salonName={salon?.name}
          onSubmit={handleSubmit}
          isPending={updateMutation.isPending}
          submitLabel={t('common:actions.continue')}
        />
      )}
    </div>
  );
}
