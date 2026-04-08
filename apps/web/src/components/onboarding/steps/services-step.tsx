import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import {
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import { salonApi } from '@/lib/api-client';

interface ServicesStepProps {
  onNext: () => void;
  onBack: () => void;
  isFirst?: boolean;
  isLast?: boolean;
}

export function ServicesStep({
  onNext,
  onBack,
  isFirst = false,
  isLast = false,
}: ServicesStepProps) {
  const [showMinWarning, setShowMinWarning] = useState(false);

  const {
    data: salon,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const services = salon?.services ?? [];
  const salonId = salon?.id ?? '';

  function handleContinue() {
    if (services.length === 0) {
      setShowMinWarning(true);
      return;
    }
    setShowMinWarning(false);
    onNext();
  }

  return (
    <div className="space-y-10">
      {/* ── Editorial header ──────────────────────────────────────────── */}
      <header className="space-y-6">
        <h2
          className="font-display text-[40px] font-light leading-[0.95] tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          Add your services
        </h2>
        <div className="h-px w-12 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          Compose the menu your receptionist will offer on your behalf.
        </p>
      </header>

      {/* ── Body ───────────────────────────────────────────────────────── */}
      {isLoading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
        </div>
      ) : error ? (
        <EditorialFormError>Failed to load services. Please refresh the page.</EditorialFormError>
      ) : (
        <div className="space-y-6">
          {salonId && <ServicesCatalog salonId={salonId} />}

          {showMinWarning && (
            <EditorialFormError>
              Please add at least one service before continuing.
            </EditorialFormError>
          )}
        </div>
      )}

      {/* ── Footer navigation ──────────────────────────────────────────── */}
      <div className="flex items-center justify-between border-t border-border pt-8">
        <EditorialCancelButton onClick={onBack} disabled={isFirst}>
          ← Back
        </EditorialCancelButton>
        <EditorialSubmitButton type="button" onClick={handleContinue}>
          {isLast ? 'Finish' : 'Continue'}
        </EditorialSubmitButton>
      </div>
    </div>
  );
}
