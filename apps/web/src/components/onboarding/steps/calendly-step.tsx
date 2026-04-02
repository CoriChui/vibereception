import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { calendlyApi } from '@/lib/api-client';
import { OAuthConnectionCard } from './oauth-connection-card';

const ONBOARDING_FLAG = 'onboarding-in-progress';

interface CalendlyStepProps {
  salonId: string;
  onCompleted: () => void;
  onSkip: () => void;
}

export function CalendlyStep({ salonId, onCompleted, onSkip }: CalendlyStepProps) {
  const queryClient = useQueryClient();

  const { data: connection, isLoading: isStatusLoading } = useQuery({
    queryKey: ['calendly-status', salonId],
    queryFn: () => calendlyApi.getCalendlyStatus(salonId),
  });

  // Auto-mark completed when already connected (e.g. after OAuth redirect)
  useEffect(() => {
    if (connection) {
      localStorage.removeItem(ONBOARDING_FLAG);
      onCompleted();
    }
  }, [connection, onCompleted]);

  const connectMutation = useMutation({
    mutationFn: async () => {
      const { url } = await calendlyApi.getCalendlyAuthUrl(salonId);
      localStorage.setItem(ONBOARDING_FLAG, 'true');
      window.location.href = url;
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: () => calendlyApi.disconnectCalendly(salonId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['calendly-status', salonId] });
    },
  });

  const isLoading =
    isStatusLoading || connectMutation.isPending || disconnectMutation.isPending;

  return (
    <OAuthConnectionCard
      platform="Calendly"
      description="Connect Calendly so Receptionist can book appointments directly from conversations. This is optional — you can connect it later."
      connected={!!connection}
      username={connection?.calendlyUsername ?? null}
      onConnect={() => connectMutation.mutate()}
      onDisconnect={() => disconnectMutation.mutate()}
      isLoading={isLoading}
      isOptional={true}
      onSkip={onSkip}
    />
  );
}
