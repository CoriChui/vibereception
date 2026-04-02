import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
    mutationFn: ({ id, t }: { id: string; t: string }) =>
      salonApi.updateSalon(id, { tone: t }),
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
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Set your AI tone</CardTitle>
        <CardDescription>
          Describe how your AI receptionist should communicate with clients. You can write your own
          instructions or pick a preset below.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {isSalonLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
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
      </CardContent>
    </Card>
  );
}
