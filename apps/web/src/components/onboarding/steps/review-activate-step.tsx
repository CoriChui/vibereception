import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';

import { EditorialSubmitButton } from '@/components/ui/editorial-sheet';
import { salonApi, bookingApi, ApiClientError } from '@/lib/api-client';
import { formatPrice } from '@/lib/currency';
import { useOnboarding } from '@/lib/hooks/use-onboarding';

// ── Constants ─────────────────────────────────────────────────────────────────

/*
 * Step indices (post-Instagram-step removal):
 *   0 — Salon Profile
 *   1 — Services
 *   2 — Booking
 *   3 — AI Tone
 *   4 — Review (this step)
 *
 * Booking is considered required even though the built-in scheduler is the
 * default — the user still has to pass through the step to confirm their
 * choice. Review is implicitly required (you can't activate without being
 * on it) so it's not in REQUIRED_STEPS.
 */
const REQUIRED_STEPS = [0, 1, 2, 3] as const;

const STEP_LABEL_KEYS = {
  0: 'review.stepLabels.salonProfile',
  1: 'review.stepLabels.services',
  2: 'review.stepLabels.booking',
  3: 'review.stepLabels.aiTone',
} as const;

const PROVIDER_LABELS: Record<string, string> = {
  CALENDLY: 'Calendly',
  GOOGLE_CALENDAR: 'Google Calendar',
  SQUARE: 'Square Appointments',
  APPLE_CALENDAR: 'Apple Calendar',
  BUILT_IN: 'Built-in scheduler',
};

// ── Component ─────────────────────────────────────────────────────────────────

export function ReviewActivateStep() {
  const navigate = useNavigate();
  const { t } = useTranslation(['onboarding', 'common']);
  const { completedSteps, markAllCompleted } = useOnboarding();

  // ── Data queries ────────────────────────────────────────────────────────
  const { data: salon, isLoading: isSalonLoading } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: (failureCount, error) => {
      if (error instanceof ApiClientError && error.status === 404) return false;
      return failureCount < 2;
    },
  });

  const { data: bookingStatus, isLoading: isBookingLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
    enabled: !!salon?.id,
  });

  const isLoading = isSalonLoading || isBookingLoading;

  // ── Validation ───────────────────────────────────────────────────────────
  const missingRequired = REQUIRED_STEPS.filter((step) => !completedSteps.includes(step));
  const canActivate = missingRequired.length === 0;

  // ── Handlers ─────────────────────────────────────────────────────────────
  function handleActivate() {
    if (!canActivate) return;
    // Mark every step complete + stamp a completedAt timestamp so the
    // server knows onboarding is finished. The hook's optimistic update
    // lets us navigate away immediately without waiting for the mutation.
    markAllCompleted();
    void navigate('/dashboard');
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const services = salon?.services ?? [];

  function truncate(text: string | null | undefined, max = 80): string {
    if (!text) return '';
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }

  const activeProvider = bookingStatus?.activeProvider ?? 'BUILT_IN';
  const providerLabel = PROVIDER_LABELS[activeProvider] ?? activeProvider;
  const bookingConnection = bookingStatus?.connection ?? null;

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-12">
      {/* ── Editorial header ──────────────────────────────────────────── */}
      <header className="space-y-6">
        <h2
          className="font-display text-[28px] font-light leading-[0.95] tracking-[-0.02em] text-foreground sm:text-[34px] md:text-[40px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {t('review.title')}
        </h2>
        <div className="h-px w-12 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {t('review.subtitle')}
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
                {t('review.incompleteTitle')}
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                {t('review.incompletePrefix')}{' '}
                <span className="text-foreground">
                  {missingRequired.map((s) => t(STEP_LABEL_KEYS[s])).join(', ')}
                </span>
              </p>
            </div>
          )}

          {/* ── Summary sections ─────────────────────────────────────── */}
          <ol className="divide-y divide-border/60 border-y border-border/60">
            {/* 1. Salon Profile */}
            <SummarySection
              title={t('review.stepLabels.salonProfile')}
              completed={completedSteps.includes(0)}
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
                  {t('review.salonNotConfigured')}
                </p>
              )}
            </SummarySection>

            {/* 2. Services */}
            <SummarySection
              title={t('review.stepLabels.services')}
              completed={completedSteps.includes(1)}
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
                        {formatPrice(service.price, salon?.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p
                  className="font-display text-[13px] italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  {t('review.noServices')}
                </p>
              )}
            </SummarySection>

            {/* 3. Booking */}
            <SummarySection
              title={t('review.stepLabels.booking')}
              completed={completedSteps.includes(2)}
            >
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="block h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
                />
                <span className="text-[13px] text-muted-foreground">
                  <span className="font-medium text-foreground">{providerLabel}</span>
                  {bookingConnection?.externalDisplayName && activeProvider !== 'BUILT_IN' && (
                    <>
                      {' '}
                      · <span>{bookingConnection.externalDisplayName}</span>
                    </>
                  )}
                </span>
              </div>
            </SummarySection>

            {/* 4. AI Tone */}
            <SummarySection
              title={t('review.stepLabels.aiTone')}
              completed={completedSteps.includes(3)}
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
                  {t('review.defaultTone')}
                </p>
              )}
            </SummarySection>
          </ol>

          {/* ── Footer actions ───────────────────────────────────────── */}
          <div className="flex items-center justify-end border-t border-border pt-8">
            <EditorialSubmitButton type="button" onClick={handleActivate} disabled={!canActivate}>
              {t('review.activate')}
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
  optional?: boolean;
  children: React.ReactNode;
}

function SummarySection({ title, completed, optional = false, children }: SummarySectionProps) {
  const { t } = useTranslation(['onboarding', 'common']);
  return (
    <li className="py-6">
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
            {t('review.optional')}
          </span>
        )}
      </div>

      <div className="mt-4 pl-[19px]">{children}</div>
    </li>
  );
}
