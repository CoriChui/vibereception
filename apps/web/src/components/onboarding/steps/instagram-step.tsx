import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { instagramApi } from '@/lib/api-client';
import { OAuthConnectionCard } from './oauth-connection-card';

const ONBOARDING_FLAG = 'onboarding-in-progress';

interface InstagramStepProps {
  salonId: string;
  onCompleted: () => void;
}

export function InstagramStep({ salonId, onCompleted }: InstagramStepProps) {
  const queryClient = useQueryClient();

  const { data: connection, isLoading: isStatusLoading } = useQuery({
    queryKey: ['instagram-status', salonId],
    queryFn: () => instagramApi.getInstagramStatus(salonId),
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
      const { url } = await instagramApi.getInstagramAuthUrl(salonId);
      localStorage.setItem(ONBOARDING_FLAG, 'true');
      window.location.href = url;
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: () => instagramApi.disconnectInstagram(salonId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['instagram-status', salonId] });
    },
  });

  const isLoading =
    isStatusLoading || connectMutation.isPending || disconnectMutation.isPending;

  return (
    <OAuthConnectionCard
      platform="Instagram"
      description="Connect your Instagram Business account so Receptionist can read and reply to DMs on your behalf."
      connected={!!connection}
      username={connection?.instagramUsername ?? null}
      onConnect={() => connectMutation.mutate()}
      onDisconnect={() => disconnectMutation.mutate()}
      isLoading={isLoading}
      isOptional={false}
    />
  );
}
