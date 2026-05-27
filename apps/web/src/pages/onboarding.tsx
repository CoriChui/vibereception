import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { OnboardingLayout } from '@/components/onboarding/onboarding-layout';
import { ONBOARDING_STEPS } from '@/components/onboarding/onboarding-stepper';
import { SalonProfileStep } from '@/components/onboarding/steps/salon-profile-step';
import { BookingProviderStep } from '@/components/onboarding/steps/booking-provider-step';
import { AiToneStep } from '@/components/onboarding/steps/ai-tone-step';
import { ReviewActivateStep } from '@/components/onboarding/steps/review-activate-step';
import { SetupStep } from '@/components/onboarding/steps/setup-step';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import { salonApi, ApiClientError } from '@/lib/api-client';
import { EditorialFormError, EditorialSubmitButton } from '@/components/ui/editorial-sheet';

/*
 * Onboarding flow step map:
 *   0 — Profile
 *   1 — Booking (includes services: import for external, manual for Built-in)
 *   2 — Voice
 *   3 — Review
 */

const BOOKING_STEP = 1;
const SETUP_STEP = 2;
const VOICE_STEP = 3;
const REVIEW_STEP = 4;

export default function OnboardingPage() {
  // Users CAN navigate backwards via the stepper dots — clicking a completed
  // (or the current) step jumps to it via goToStep. New steps still come
  // from advance() which marks completed + bumps to next.
  const { currentStep, completedSteps, advance, goToStep } = useOnboarding();

  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  // Load the salon (if any). The onboarding wizard creates it in step 0,
  // so before that this query 404s and `salon` is undefined. The salonId
  // used by child steps is derived directly from this query — the
  // onboarding state (step number + completed list) is fully server-side
  // now and doesn't hold a salonId of its own.
  //
  // We distinguish three terminal states below:
  //   - isSalonLoading: render a loader, don't fall through to an error
  //   - salonId is set: salon exists, render the step
  //   - query errored with 404: salon genuinely doesn't exist yet, show
  //     "complete step 1 first"
  //   - query errored with anything else: something's wrong with the
  //     request (network, 5xx, auth), show a generic "failed to load"
  //     so we don't lie to the user about their progress.
  const {
    data: salon,
    isLoading: isSalonLoading,
    isError: isSalonError,
    error: salonError,
  } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: (failureCount, err) => {
      // Don't retry genuine 404s — the salon just doesn't exist yet
      if (err instanceof ApiClientError && err.status === 404) return false;
      // Retry transient failures a couple of times
      return failureCount < 2;
    },
  });
  const salonId = salon?.id ?? null;
  const isSalonMissing404 =
    isSalonError && salonError instanceof ApiClientError && salonError.status === 404;

  // Handle OAuth return: the /auth-return bounce navigates here with
  // ?connected=<slug> (or ?error=<slug>) after a booking-provider OAuth
  // finishes. We:
  //   1. Invalidate the booking-status query so BookingProviderStep
  //      re-fetches and its auto-advance effect fires.
  //   2. Invalidate the salon query in case the OAuth flow also updated
  //      activeBookingProvider.
  //   3. Strip the query param so we don't re-run on subsequent renders.
  // Errors are left in the URL for the Booking step to surface — it can
  // render an inline message if it wants to (currently it silently
  // retries; we could add toast UX later).
  useEffect(() => {
    const connected = searchParams.get('connected');
    const errored = searchParams.get('error');
    if (!connected && !errored) return;

    if (connected) {
      void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
      void queryClient.invalidateQueries({ queryKey: ['salon', 'me'] });
    }

    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('connected');
        next.delete('error');
        return next;
      },
      { replace: true },
    );
  }, [searchParams, setSearchParams, queryClient]);

  const stepLabel = ONBOARDING_STEPS[currentStep]?.label ?? 'Unknown';
  const isLastStep = currentStep === ONBOARDING_STEPS.length - 1;

  function renderStep() {
    switch (currentStep) {
      case 0:
        return <SalonProfileStep onNext={advance} />;

      case BOOKING_STEP:
        if (isSalonLoading) {
          return (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          );
        }
        if (salonId) {
          return <BookingProviderStep onCompleted={advance} />;
        }
        return (
          <EditorialFormError>
            {isSalonMissing404
              ? 'Salon not found. Please complete the Profile step first.'
              : 'Could not load your salon — reload the page or try again in a moment.'}
          </EditorialFormError>
        );

      case SETUP_STEP:
        if (isSalonLoading) {
          return (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          );
        }
        if (salonId) {
          return <SetupStep salonId={salonId} onNext={advance} />;
        }
        return (
          <EditorialFormError>
            {isSalonMissing404
              ? 'Salon not found. Please complete the Profile step first.'
              : 'Could not load your salon — reload the page or try again in a moment.'}
          </EditorialFormError>
        );

      case VOICE_STEP:
        return <AiToneStep onNext={advance} />;

      case REVIEW_STEP:
        return <ReviewActivateStep />;

      default:
        return (
          <div className="space-y-10">
            <header className="space-y-6">
              <h2
                className="font-display text-[40px] font-light leading-[0.95] tracking-[-0.02em] text-foreground"
                style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
              >
                {stepLabel}
              </h2>
              <div className="h-px w-12 bg-accent" />
              <p
                className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
              >
                Configure your {stepLabel.toLowerCase()} settings below.
              </p>
            </header>

            <div className="flex items-center justify-end border-t border-border pt-8">
              <EditorialSubmitButton type="button" onClick={advance}>
                {isLastStep ? 'Finish' : 'Continue'}
              </EditorialSubmitButton>
            </div>
          </div>
        );
    }
  }

  // Forward-only: we intentionally don't pass `onStepClick` to the layout,
  // so dots in the stepper are non-interactive.
  return (
    <OnboardingLayout
      currentStep={currentStep}
      completedSteps={completedSteps}
      onStepClick={goToStep}
    >
      {renderStep()}
    </OnboardingLayout>
  );
}
