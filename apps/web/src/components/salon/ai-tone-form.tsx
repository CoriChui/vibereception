import { useState, useEffect, useCallback } from 'react';

import { Loader2, RefreshCw } from 'lucide-react';

import {
  EditorialField,
  EditorialTextarea,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';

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
    text: "Keep it casual and friendly! Use everyday language, contractions, and a conversational style. Be approachable and make clients feel like they're chatting with a friend who happens to know everything about our salon.",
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
export interface AiToneFormProps {
  defaultTone?: string;
  salonName?: string;
  onSubmit: (tone: string) => Promise<void>;
  isPending: boolean;
  submitLabel?: string;
  /** Optional back navigation handler. When provided, renders a Back button alongside the submit button. */
  onBack?: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────
export function AiToneForm({
  defaultTone,
  salonName,
  onSubmit,
  isPending,
  submitLabel = 'Save',
  onBack,
}: AiToneFormProps) {
  const [tone, setTone] = useState(defaultTone ?? '');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isRegenerating, setIsRegenerating] = useState(false);

  const handleRegenerate = useCallback(() => {
    if (isRegenerating) return;
    setIsRegenerating(true);
    const delay = 500 + Math.random() * 1500; // 0.5–2s
    setTimeout(() => setIsRegenerating(false), delay);
  }, [isRegenerating]);

  // Sync when defaultTone is loaded asynchronously
  useEffect(() => {
    if (defaultTone !== undefined) {
      setTone(defaultTone);
    }
  }, [defaultTone]);

  const charCount = tone.length;
  const isOverLimit = charCount > MAX_CHARS;

  function applyPreset(preset: TonePreset) {
    setTone(preset.text);
    setSubmitError(null);
  }

  async function handleSubmit() {
    if (isOverLimit) return;
    setSubmitError(null);
    try {
      await onSubmit(tone);
    } catch (err) {
      if (err instanceof Error) {
        setSubmitError(err.message);
      }
    }
  }

  const previewResponse = generatePreviewResponse(tone, salonName ?? '');

  return (
    <div className="space-y-6 sm:space-y-8 md:space-y-12">
      {/* ── Preset chips ───────────────────────────────────────────────── */}
      {/*
       * Editorial tone presets — italic Fraunces names separated by small
       * champagne middle dots, like a list of contributors in a fine journal.
       * The italic serif deliberately contrasts with the uppercase tracked
       * "QUICK PRESETS" label above so the hierarchy reads clearly without
       * doubling up on the same typographic treatment.
       */}
      <EditorialField label="Quick presets">
        <div className="grid grid-cols-2 gap-3 pt-3 sm:flex sm:flex-nowrap sm:items-center sm:gap-0 sm:overflow-x-auto">
          {TONE_PRESETS.map((preset, index) => (
            <div key={preset.label} className="flex shrink-0 items-center">
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className="mx-4 hidden text-[16px] leading-none text-accent/50 sm:inline"
                >
                  ·
                </span>
              )}
              <button
                type="button"
                onClick={() => applyPreset(preset)}
                className="group relative font-display text-[14px] font-light italic leading-snug text-muted-foreground transition-colors hover:text-foreground focus:outline-none sm:whitespace-nowrap sm:text-[16px] sm:leading-none"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
              >
                {preset.label}
                <span className="pointer-events-none absolute inset-x-0 -bottom-1.5 h-px origin-left scale-x-0 bg-accent transition-transform duration-300 ease-out group-hover:scale-x-100" />
              </button>
            </div>
          ))}
        </div>
      </EditorialField>

      {/* ── Textarea ───────────────────────────────────────────────────── */}
      <div className="editorial-field">
        <div className="flex items-baseline justify-between">
          <label
            htmlFor="ai-tone"
            className="block text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground"
          >
            Tone instructions
          </label>
          <span
            className={
              isOverLimit
                ? 'text-[10px] uppercase tracking-[0.22em] text-destructive'
                : 'text-[10px] uppercase tracking-[0.22em] text-muted-foreground/60'
            }
          >
            {charCount} / {MAX_CHARS}
          </span>
        </div>
        <div className="mt-4">
          <EditorialTextarea
            id="ai-tone"
            placeholder="e.g. Respond in a warm, professional tone. Be concise, helpful, and always end with a question to keep the conversation going…"
            rows={5}
            value={tone}
            onChange={(e) => {
              setTone(e.target.value);
              setSubmitError(null);
            }}
            aria-invalid={isOverLimit}
          />
        </div>
        {isOverLimit && (
          <div className="mt-3">
            <EditorialFormError>
              Tone instructions cannot exceed {MAX_CHARS} characters.
            </EditorialFormError>
          </div>
        )}
      </div>

      {/* ── Live preview ───────────────────────────────────────────────── */}
      <div className="editorial-field">
        <div className="flex items-center gap-2">
          <label className="block text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            How it sounds
          </label>
          <button
            type="button"
            onClick={handleRegenerate}
            disabled={isRegenerating}
            aria-label="Regenerate preview"
            className="inline-flex items-center justify-center rounded-sm p-1 text-muted-foreground/60 transition-colors hover:text-foreground focus:outline-none disabled:pointer-events-none"
          >
            {isRegenerating ? (
              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.5} />
            ) : (
              <RefreshCw className="h-3 w-3" strokeWidth={1.5} />
            )}
          </button>
        </div>
        <div className="mt-4">
          <div className="border border-border bg-background/40 p-4 sm:p-6 md:p-10">
            {isRegenerating ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" strokeWidth={1.5} />
              </div>
            ) : (
              <>
                <div className="space-y-4 sm:space-y-6 md:space-y-8">
                  <div className="space-y-1.5">
                    <span className="block text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                      Client
                    </span>
                    <p className="text-[14px] sm:text-[15px] font-light leading-relaxed text-foreground/90">
                      Hi! I&apos;d like to book a haircut. What times do you have available?
                    </p>
                  </div>

                  <div className="h-px w-8 bg-accent/60" />

                  <div className="space-y-1.5">
                    <span className="block text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                      VibeReception
                    </span>
                    <p
                      className="font-display text-[14px] sm:text-[16px] font-light leading-relaxed text-foreground"
                      style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
                    >
                      {previewResponse}
                    </p>
                  </div>
                </div>

                <p
                  className="mt-4 sm:mt-6 md:mt-10 text-right font-display text-[11px] font-light italic text-muted-foreground/70"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  This is how VibeReception will respond on your behalf
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── Submit error ───────────────────────────────────────────────── */}
      {submitError && <EditorialFormError>{submitError}</EditorialFormError>}

      {/* ── Footer ─────────────────────────────────────────────────────── */}
      <div className="fixed bottom-0 left-0 right-0 z-20 flex flex-col gap-2 border-t border-border bg-background/95 px-4 py-3 backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between lg:static lg:mt-6 lg:border-t-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none">
        {onBack ? (
          <EditorialCancelButton onClick={onBack} className="w-full lg:w-auto">
            ← Back
          </EditorialCancelButton>
        ) : (
          <span className="hidden lg:block" />
        )}
        <EditorialSubmitButton
          type="button"
          loading={isPending}
          disabled={isOverLimit}
          onClick={() => void handleSubmit()}
          className="w-full lg:w-auto"
        >
          {submitLabel}
        </EditorialSubmitButton>
      </div>
    </div>
  );
}
