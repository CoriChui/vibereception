import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';

import {
  EditorialField,
  EditorialSubmitButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import {
  BusinessHoursEditor,
  DEFAULT_BUSINESS_HOURS,
  type BusinessHours,
} from './business-hours-editor';
import { salonApi } from '@/lib/api-client';

/*
 * SetupStep — onboarding step 2 (after Booking).
 *
 * Adapts to the active provider:
 *   - Built-in: two phases — business hours first, then services
 *   - External: services only (with import button for Calendly/Square)
 *
 * Split into phases for mobile (95% of usage). The hours editor alone
 * fills a mobile viewport; showing services below would mean endless scroll.
 *
 * Gates:
 *   - Must have >= 1 active service to advance
 *   - Built-in also requires usable business hours (enforced in phase 1)
 */

interface SetupStepProps {
  salonId: string;
  onNext: () => void;
}

export function SetupStep({ salonId, onNext }: SetupStepProps) {
  // All providers need business hours — the AI uses them for availability
  // checks regardless of which calendar is connected.
  return <PhasedSetup salonId={salonId} onNext={onNext} />;
}

// ── Phased setup (hours → services) for all providers ─────────────

function PhasedSetup({ salonId, onNext }: { salonId: string; onNext: () => void }) {
  const [phase, setPhase] = useState<'hours' | 'services'>('hours');

  if (phase === 'hours') {
    return <HoursPhase salonId={salonId} onNext={() => setPhase('services')} />;
  }

  return <ServicesSetup salonId={salonId} onNext={onNext} />;
}

// ── Phase 1: Business hours ─────────────────────────────────────────

function HoursPhase({ salonId, onNext }: { salonId: string; onNext: () => void }) {
  const queryClient = useQueryClient();
  const { t } = useTranslation(['onboarding', 'common']);
  const [hours, setHours] = useState<BusinessHours>(DEFAULT_BUSINESS_HOURS);
  const [showWarning, setShowWarning] = useState(false);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  // Prefill hours from the salon row if already set
  useEffect(() => {
    const saved = salon?.businessHours as BusinessHours | null | undefined;
    if (saved && Object.keys(saved).length > 0) {
      setHours(saved);
    }
  }, [salon?.businessHours]);

  const mutation = useMutation({
    mutationFn: () => salonApi.updateSalon(salonId, { businessHours: hours }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      onNext();
    },
  });

  function hasUsableHours(): boolean {
    return Object.values(hours).some((day) => day.open);
  }

  function handleContinue() {
    if (!hasUsableHours()) {
      setShowWarning(true);
      return;
    }
    setShowWarning(false);
    mutation.mutate();
  }

  return (
    <div className="space-y-10">
      <header className="space-y-3">
        <h2
          className="font-display text-[28px] font-light leading-tight tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {t('setup.hours.title')}
        </h2>
        <div className="h-px w-8 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {t('setup.hours.subtitle')}
        </p>
      </header>

      <EditorialField label={t('setup.hours.weeklyHours')}>
        <BusinessHoursEditor value={hours} onChange={setHours} />
      </EditorialField>

      {showWarning && <EditorialFormError>{t('setup.hours.warning')}</EditorialFormError>}

      <div className="flex items-center justify-end border-t border-border pt-8">
        <EditorialSubmitButton
          type="button"
          onClick={handleContinue}
          loading={mutation.isPending}
          loadingText={t('setup.hours.saving')}
        >
          {t('common:actions.continue')}
        </EditorialSubmitButton>
      </div>
    </div>
  );
}

// ── Phase 2 (Built-in) / Only phase (external): Services ───────────

function ServicesSetup({ salonId, onNext }: { salonId: string; onNext: () => void }) {
  const { t } = useTranslation(['onboarding', 'common']);
  const [showWarning, setShowWarning] = useState(false);

  const { data: salon, isLoading } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const services = salon?.services ?? [];

  function handleContinue() {
    if (services.length === 0) {
      setShowWarning(true);
      return;
    }
    setShowWarning(false);
    onNext();
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
      </div>
    );
  }

  return (
    <div className="space-y-10">
      <header className="space-y-3">
        <h2
          className="font-display text-[28px] font-light leading-tight tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {t('setup.services.title')}
        </h2>
        <div className="h-px w-8 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {t('setup.services.subtitle')}
        </p>
      </header>

      <ServicesCatalog salonId={salonId} />

      {showWarning && <EditorialFormError>{t('setup.services.warning')}</EditorialFormError>}

      <div className="flex items-center justify-end border-t border-border pt-8">
        <EditorialSubmitButton type="button" onClick={handleContinue}>
          {t('common:actions.continue')}
        </EditorialSubmitButton>
      </div>
    </div>
  );
}
