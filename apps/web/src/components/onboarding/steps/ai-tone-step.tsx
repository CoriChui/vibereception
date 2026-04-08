import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { salonApi, ApiClientError } from '@/lib/api-client';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import { AiToneForm } from '@/components/salon/ai-tone-form';

// ── Component props ───────────────────────────────────────────────────────────
interface AiToneStepProps {
  onNext: () => void;
  onBack: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────
export function AiToneStep({ onNext, onBack }: AiToneStepProps) {
  const queryClient = useQueryClient();
  const { markCompleted, salonId } = useOnboarding();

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

  const effectiveSalonId = salon?.id ?? salonId;

  // ── Submit handler ────────────────────────────────────────────────────────
  async function handleSubmit(tone: string) {
    if (effectiveSalonId) {
      await updateMutation.mutateAsync({ id: effectiveSalonId, t: tone });
    }
    markCompleted(4);
    onNext();
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-10">
      <header className="space-y-6">
        <h2
          className="font-display text-[40px] font-light leading-[0.95] tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          Set your tone
        </h2>
        <div className="h-px w-12 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          Shape the voice VibeReception will use when speaking on your behalf.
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
          submitLabel="Continue"
          onBack={onBack}
        />
      )}
    </div>
  );
}
