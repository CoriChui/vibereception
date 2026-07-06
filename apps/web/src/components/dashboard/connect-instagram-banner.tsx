import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { apiClient, salonApi, instagramApi } from '@/lib/api-client';

/**
 * ConnectInstagramBanner — prompts email/password signups (who haven't
 * connected Instagram) to link their account so the AI receptionist can go
 * live. Self-hiding: renders nothing while status is loading or once Instagram
 * is connected, so callers can drop it in unconditionally.
 */
export function ConnectInstagramBanner() {
  const { t } = useTranslation(['dashboard', 'common']);
  const [submitting, setSubmitting] = useState(false);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const {
    data: igStatus,
    isLoading: statusLoading,
    isError: statusError,
  } = useQuery({
    queryKey: ['instagram', 'status'],
    queryFn: () =>
      apiClient<{ connected: boolean; connection: { instagramUsername: string | null } | null }>(
        '/instagram/status',
      ),
    retry: false,
  });

  // Self-hide until we know the status, on error (avoid false-positive banner),
  // and once Instagram is connected.
  if (statusLoading || statusError || igStatus?.connected) return null;

  async function handleConnect() {
    if (!salon?.id || submitting) return;
    setSubmitting(true);
    try {
      const { url } = await instagramApi.getInstagramAuthUrl(salon.id);
      // Guard for environments (e.g. jsdom in tests) where navigation is stubbed.
      if (typeof window !== 'undefined' && window.location) {
        window.location.href = url;
      }
    } catch {
      setSubmitting(false);
    }
  }

  return (
    <div className="mb-6 flex items-center gap-4 border border-accent/30 bg-accent/[0.04] px-4 py-3 sm:px-6">
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-medium uppercase tracking-[0.15em] text-foreground">
          {t('connectInstagram.title')}
        </p>
        <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
          {t('connectInstagram.body')}
        </p>
      </div>
      <button
        type="button"
        onClick={handleConnect}
        disabled={submitting || !salon?.id}
        className="shrink-0 bg-accent px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.15em] text-background transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {submitting ? (
          <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
        ) : (
          t('connectInstagram.button')
        )}
      </button>
    </div>
  );
}
