import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { salonApi, ApiClientError } from '@/lib/api-client';
import { useOnboarding } from '@/lib/hooks/use-onboarding';

// ── Constants ────────────────────────────────────────────────────────────────

const MAX_CHARS = 500;

interface TonePreset {
  label: string;
  text: string;
}

const TONE_PRESETS: TonePreset[] = [
  {
    label: 'Professional & Warm',
    text: 'Respond in a professional yet warm tone. Be helpful, clear, and courteous. Use complete sentences and proper grammar. Address clients respectfully and make them feel valued.',
  },
  {
    label: 'Casual & Friendly',
    text: 'Keep it casual and friendly! Use everyday language, contractions, and a conversational style. Be approachable and make clients feel like they\'re chatting with a friend who happens to know everything about our salon.',
  },
  {
    label: 'Luxury & Elegant',
    text: 'Communicate with the sophistication and refinement our premium clientele deserves. Use elevated language, precise phrasing, and a tone that reflects our commitment to exceptional service and exclusivity.',
  },
  {
    label: 'Fun & Playful',
    text: 'Be upbeat, enthusiastic, and fun! Use emojis occasionally, exclamation points, and an energetic tone. Make clients smile and excited to visit us. Keep things light-hearted while still being helpful.',
  },
];

// ── Preview helpers ───────────────────────────────────────────────────────────

function generatePreviewResponse(tone: string, salonName: string): string {
  const name = salonName || 'our salon';
  const trimmed = tone.trim().toLowerCase();

  if (!trimmed) {
    return `Hi! Thanks for reaching out to ${name}. We'd love to help you book a haircut! We have availability Tuesday through Saturday. Would you prefer morning or afternoon?`;
  }

  if (
    trimmed.includes('luxury') ||
    trimmed.includes('elegant') ||
    trimmed.includes('sophisticated') ||
    trimmed.includes('premium') ||
    trimmed.includes('exclusiv')
  ) {
    return `Good day! We are delighted to assist you at ${name}. We have select appointments available for a haircut service throughout the week. May I enquire as to your preferred day and time?`;
  }

  if (
    trimmed.includes('fun') ||
    trimmed.includes('playful') ||
    trimmed.includes('emoji') ||
    trimmed.includes('upbeat') ||
    trimmed.includes('enthusiastic')
  ) {
    return `Hey there! 🎉 So excited you want to visit ${name}! We have tons of slots open for a haircut — we're here Tue–Sat! What day works best for you? ✂️`;
  }

  if (
    trimmed.includes('casual') ||
    trimmed.includes('friendly') ||
    trimmed.includes('conversational') ||
    trimmed.includes('approachable')
  ) {
    return `Hey! Thanks for reaching out to ${name}. We'd love to get you booked for a haircut! We're available Tuesday through Saturday — what day works for you?`;
  }

  return `Hi! Thanks for reaching out to ${name}. We'd be happy to help you book a haircut. We have availability Tuesday through Saturday. What day and time would work best for you?`;
}

// ── Component props ───────────────────────────────────────────────────────────

interface AiToneStepProps {
  onNext: () => void;
  onBack: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function AiToneStep({ onNext, onBack }: AiToneStepProps) {
  const queryClient = useQueryClient();
  const { markCompleted, salonId } = useOnboarding();

  const [tone, setTone] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);

  // ── Fetch existing salon to prepopulate ─────────────────────────────────
  const { data: salon, isLoading: isSalonLoading } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: (failureCount, error) => {
      if (error instanceof ApiClientError && error.status === 404) return false;
      return failureCount < 2;
    },
  });

  useEffect(() => {
    if (salon?.tone) {
      setTone(salon.tone);
    }
  }, [salon]);

  // ── Mutation ─────────────────────────────────────────────────────────────
  const updateMutation = useMutation({
    mutationFn: ({ id, t }: { id: string; t: string }) =>
      salonApi.updateSalon(id, { tone: t }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon', 'me'] });
    },
  });

  const isPending = updateMutation.isPending;
  const charCount = tone.length;
  const isOverLimit = charCount > MAX_CHARS;
  const effectiveSalonId = salon?.id ?? salonId;

  // ── Handlers ─────────────────────────────────────────────────────────────
  function applyPreset(preset: TonePreset) {
    setTone(preset.text);
    setSubmitError(null);
  }

  async function handleContinue() {
    if (isOverLimit) return;
    setSubmitError(null);

    if (effectiveSalonId) {
      try {
        await updateMutation.mutateAsync({ id: effectiveSalonId, t: tone });
      } catch (err) {
        if (err instanceof Error) {
          setSubmitError(err.message);
        }
        return;
      }
    }

    markCompleted(4);
    onNext();
  }

  const previewResponse = generatePreviewResponse(tone, salon?.name ?? '');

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
          <>
            {/* Preset chips */}
            <div className="space-y-2">
              <Label>Quick presets</Label>
              <div className="flex flex-wrap gap-2">
                {TONE_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="rounded-full border border-border bg-card px-3 py-1 text-sm font-medium text-foreground transition-colors hover:border-primary hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Textarea */}
            <div className="space-y-1.5">
              <Label htmlFor="ai-tone">
                Tone instructions{' '}
                <span
                  className={
                    isOverLimit ? 'text-destructive' : 'text-muted-foreground'
                  }
                >
                  ({charCount}/{MAX_CHARS})
                </span>
              </Label>
              <Textarea
                id="ai-tone"
                placeholder="e.g. Respond in a warm, professional tone. Be concise, helpful, and always end with a question to keep the conversation going…"
                rows={5}
                value={tone}
                onChange={(e) => {
                  setTone(e.target.value);
                  setSubmitError(null);
                }}
                aria-invalid={isOverLimit}
                className="resize-none"
              />
              {isOverLimit && (
                <p className="text-xs text-destructive">
                  Tone instructions cannot exceed {MAX_CHARS} characters.
                </p>
              )}
            </div>

            {/* DM Preview */}
            <div className="space-y-3">
              <Label>Preview</Label>
              <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Simulated Instagram DM
                </p>

                {/* Customer message (left) */}
                <div className="flex justify-start">
                  <div className="max-w-[78%] rounded-2xl rounded-tl-sm bg-muted px-4 py-2.5 text-sm text-foreground">
                    Hi! I&apos;d like to book a haircut. What times do you have available?
                  </div>
                </div>

                {/* AI response (right) */}
                <div className="flex justify-end">
                  <div className="max-w-[78%] rounded-2xl rounded-tr-sm bg-primary px-4 py-2.5 text-sm text-primary-foreground">
                    {previewResponse}
                  </div>
                </div>

                <p className="text-xs text-muted-foreground/70 text-right">
                  AI Receptionist · preview only
                </p>
              </div>
            </div>

            {/* Submit error */}
            {submitError && (
              <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {submitError}
              </p>
            )}

            {/* Actions */}
            <div className="flex items-center justify-between pt-2">
              <Button variant="ghost" onClick={onBack} className="gap-1.5">
                <ChevronLeft className="h-4 w-4" />
                Back
              </Button>

              <Button
                onClick={() => void handleContinue()}
                disabled={isPending || isOverLimit}
                className="gap-1.5"
              >
                {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                Continue
                {!isPending && <ChevronRight className="h-4 w-4" />}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
