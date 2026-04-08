import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { EditorialSubmitButton, EditorialCancelButton } from '@/components/ui/editorial-sheet';
import { salonApi, instagramApi, calendlyApi, ApiClientError } from '@/lib/api-client';
import { useOnboarding } from '@/lib/hooks/use-onboarding';

// ── Constants ─────────────────────────────────────────────────────────────────

const ONBOARDING_STORAGE_KEY = 'onboarding-state';

// Steps that MUST be completed before activation (indices match useOnboarding steps)
const REQUIRED_STEPS = [0, 1, 2, 4] as const;

const STEP_LABELS: Record<number, string> = {
  0: 'Salon Profile',
  1: 'Services',
  2: 'Instagram',
  3: 'Calendly',
  4: 'AI Tone',
};

// ── Component props ───────────────────────────────────────────────────────────

interface ReviewActivateStepProps {
  onBack: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ReviewActivateStep({ onBack }: ReviewActivateStepProps) {
  const navigate = useNavigate();
  const { completedSteps, salonId, goToStep, resetOnboarding } = useOnboarding();

  // ── Data queries ────────────────────────────────────────────────────────
  const { data: salon, isLoading: isSalonLoading } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: (failureCount, error) => {
      if (error instanceof ApiClientError && error.status === 404) return false;
      return failureCount < 2;
    },
  });

  const effectiveSalonId = salon?.id ?? salonId;

  const { data: instagramConnection, isLoading: isInstagramLoading } = useQuery({
    queryKey: ['instagram-status', effectiveSalonId],
    queryFn: () => instagramApi.getInstagramStatus(effectiveSalonId!),
    enabled: !!effectiveSalonId,
  });

  const { data: calendlyConnection, isLoading: isCalendlyLoading } = useQuery({
    queryKey: ['calendly-status', effectiveSalonId],
    queryFn: () => calendlyApi.getCalendlyStatus(effectiveSalonId!),
    enabled: !!effectiveSalonId,
  });

  const isLoading = isSalonLoading || isInstagramLoading || isCalendlyLoading;

  // ── Validation ───────────────────────────────────────────────────────────
  const missingRequired = REQUIRED_STEPS.filter((step) => !completedSteps.includes(step));
  const canActivate = missingRequired.length === 0;

  // ── Handlers ─────────────────────────────────────────────────────────────
  function handleActivate() {
    if (!canActivate) return;
    resetOnboarding();
    localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    void navigate('/dashboard');
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const services = salon?.services ?? [];

  function truncate(text: string | null | undefined, max = 80): string {
    if (!text) return '';
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-12">
      {/* ── Editorial header ──────────────────────────────────────────── */}
      <header className="space-y-6">
        <h2
          className="font-display text-[40px] font-light leading-[0.95] tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          Review &amp; activate
        </h2>
        <div className="h-px w-12 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          One last look before VibeReception begins answering your DMs.
        </p>
      </header>

      {isLoading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
        </div>
      ) : (
        <>
          {/* ── Warning banner — left hairline destructive ─────────── */}
          {!canActivate && (
            <div className="border-l border-destructive pl-5">
              <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-destructive">
                Required steps incomplete
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                Please complete:{' '}
                <span className="text-foreground">
                  {missingRequired.map((s) => STEP_LABELS[s]).join(', ')}
                </span>
              </p>
            </div>
          )}

          {/* ── Summary sections ─────────────────────────────────────── */}
          <ol className="divide-y divide-border/60 border-y border-border/60">
            {/* 1. Salon Profile */}
            <SummarySection
              title="Salon Profile"
              completed={completedSteps.includes(0)}
              onEdit={() => goToStep(0)}
            >
              {salon ? (
                <div className="space-y-2">
                  <p className="text-[15px] font-medium text-foreground">{salon.name}</p>
                  {(salon.phone || salon.timezone) && (
                    <ul className="space-y-1 text-[13px] text-muted-foreground">
                      {salon.phone && <li>{salon.phone}</li>}
                      {salon.timezone && <li>{salon.timezone}</li>}
                    </ul>
                  )}
                </div>
              ) : (
                <p
                  className="font-display text-[13px] italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  Not configured yet
                </p>
              )}
            </SummarySection>

            {/* 2. Services */}
            <SummarySection
              title="Services"
              completed={completedSteps.includes(1)}
              onEdit={() => goToStep(1)}
            >
              {services.length > 0 ? (
                <ul className="divide-y divide-border/40">
                  {services.map((service) => (
                    <li
                      key={service.id}
                      className="flex items-baseline justify-between py-2 first:pt-0 last:pb-0"
                    >
                      <span className="text-[13px] font-medium uppercase tracking-[0.12em] text-foreground">
                        {service.name}
                      </span>
                      <span className="font-display text-[13px] tabular-nums text-muted-foreground">
                        ${parseFloat(service.price).toFixed(2)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p
                  className="font-display text-[13px] italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  No services added
                </p>
              )}
            </SummarySection>

            {/* 3. Instagram */}
            <SummarySection
              title="Instagram"
              completed={completedSteps.includes(2)}
              onEdit={() => goToStep(2)}
            >
              {instagramConnection ? (
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="block h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
                  />
                  <span className="text-[13px] text-muted-foreground">
                    Connected as{' '}
                    <span className="font-medium text-foreground">
                      @{instagramConnection.instagramUsername}
                    </span>
                  </span>
                </div>
              ) : (
                <p
                  className="font-display text-[13px] italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  Not connected
                </p>
              )}
            </SummarySection>

            {/* 4. Calendly */}
            <SummarySection
              title="Calendly"
              completed={completedSteps.includes(3)}
              onEdit={() => goToStep(3)}
              optional
            >
              {calendlyConnection ? (
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="block h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
                  />
                  <span className="text-[13px] text-muted-foreground">
                    Connected as{' '}
                    <span className="font-medium text-foreground">
                      {calendlyConnection.calendlyUsername}
                    </span>
                  </span>
                </div>
              ) : (
                <p
                  className="font-display text-[13px] italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  Skipped
                </p>
              )}
            </SummarySection>

            {/* 5. AI Tone */}
            <SummarySection
              title="AI Tone"
              completed={completedSteps.includes(4)}
              onEdit={() => goToStep(4)}
            >
              {salon?.tone ? (
                <p
                  className="font-display text-[13px] italic leading-relaxed text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  {truncate(salon.tone)}
                </p>
              ) : (
                <p
                  className="font-display text-[13px] italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  Using default tone
                </p>
              )}
            </SummarySection>
          </ol>

          {/* ── Footer actions ───────────────────────────────────────── */}
          <div className="flex items-center justify-between border-t border-border pt-8">
            <EditorialCancelButton onClick={onBack}>← Back</EditorialCancelButton>
            <EditorialSubmitButton type="button" onClick={handleActivate} disabled={!canActivate}>
              Activate VibeReception
            </EditorialSubmitButton>
          </div>
        </>
      )}
    </div>
  );
}

// ── SummarySection sub-component ─────────────────────────────────────────────

interface SummarySectionProps {
  title: string;
  completed: boolean;
  onEdit: () => void;
  optional?: boolean;
  children: React.ReactNode;
}

function SummarySection({
  title,
  completed,
  onEdit,
  optional = false,
  children,
}: SummarySectionProps) {
  return (
    <li className="py-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className={
              completed
                ? 'block h-[7px] w-[7px] shrink-0 rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]'
                : 'block h-[7px] w-[7px] shrink-0 rounded-full border border-muted-foreground/40'
            }
          />
          <span
            className={
              completed
                ? 'text-[11px] font-medium uppercase tracking-[0.22em] text-foreground'
                : 'text-[11px] font-medium uppercase tracking-[0.22em] text-muted-foreground'
            }
          >
            {title}
          </span>
          {optional && (
            <span
              className="font-display text-[10px] italic text-muted-foreground/50"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              *optional*
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onEdit}
          className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:text-foreground"
        >
          Edit
        </button>
      </div>

      <div className="mt-4 pl-[19px]">{children}</div>
    </li>
  );
}
