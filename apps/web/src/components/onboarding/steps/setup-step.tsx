import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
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
import { salonApi, bookingApi } from '@/lib/api-client';

/*
 * SetupStep — onboarding step 2 (after Booking).
 *
 * Adapts to the active provider:
 *   - Built-in: business hours editor + services catalog
 *   - External: services catalog only (with import button for Calendly/Square)
 *
 * Gates:
 *   - Must have >= 1 active service to advance
 *   - Built-in also requires usable business hours
 */

interface SetupStepProps {
  salonId: string;
  onNext: () => void;
}

export function SetupStep({ salonId, onNext }: SetupStepProps) {
  const queryClient = useQueryClient();
  const [showMinWarning, setShowMinWarning] = useState(false);
  const [hours, setHours] = useState<BusinessHours>(DEFAULT_BUSINESS_HOURS);

  const { data: salon, isLoading: salonLoading } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const { data: status, isLoading: statusLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  const isBuiltIn = status?.activeProvider === 'BUILT_IN';
  const services = salon?.services ?? [];

  // Prefill hours from the salon row if already set
  useEffect(() => {
    const saved = salon?.businessHours as BusinessHours | null | undefined;
    if (saved && Object.keys(saved).length > 0) {
      setHours(saved);
    }
  }, [salon?.businessHours]);

  const hoursMutation = useMutation({
    mutationFn: () => salonApi.updateSalon(salonId, { businessHours: hours }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
    },
  });

  function hasUsableHours(): boolean {
    return Object.values(hours).some((day) => day.open);
  }

  function handleContinue() {
    if (services.length === 0) {
      setShowMinWarning(true);
      return;
    }
    if (isBuiltIn && !hasUsableHours()) {
      setShowMinWarning(true);
      return;
    }
    setShowMinWarning(false);

    if (isBuiltIn) {
      // Save hours before advancing
      hoursMutation.mutate(undefined, { onSuccess: () => onNext() });
    } else {
      onNext();
    }
  }

  const isLoading = salonLoading || statusLoading;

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
          {isBuiltIn ? 'Hours & services' : 'Add your services'}
        </h2>
        <div className="h-px w-8 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {isBuiltIn
            ? 'Set your working hours and add the services your receptionist will offer.'
            : 'Add the services your receptionist will offer on your behalf.'}
        </p>
      </header>

      {/* Business hours — Built-in only */}
      {isBuiltIn && (
        <div className="space-y-4">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            Working hours
          </p>
          <EditorialField label="Weekly hours">
            <BusinessHoursEditor value={hours} onChange={setHours} />
          </EditorialField>
        </div>
      )}

      {/* Services catalog — all providers */}
      <div className="space-y-4">
        {isBuiltIn && (
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            Services
          </p>
        )}
        <ServicesCatalog salonId={salonId} />
      </div>

      {showMinWarning && (
        <EditorialFormError>
          {isBuiltIn && !hasUsableHours()
            ? 'Set at least one open day and add at least one service before continuing.'
            : 'Please add at least one service before continuing.'}
        </EditorialFormError>
      )}

      <div className="flex items-center justify-end border-t border-border pt-8">
        <EditorialSubmitButton
          type="button"
          onClick={handleContinue}
          loading={hoursMutation.isPending}
          loadingText="Saving"
        >
          Continue
        </EditorialSubmitButton>
      </div>
    </div>
  );
}
