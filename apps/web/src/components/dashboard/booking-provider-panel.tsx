import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { EditorialSubmitButton, EditorialCancelButton } from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import { BookingProviderStep } from '@/components/onboarding/steps/booking-provider-step';
import {
  bookingApi,
  ApiClientError,
  type EnabledProviderInfo,
  type HistoryWindow,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';

/*
 * BookingProviderPanel — Settings → Booking tab.
 *
 * Shows a single-calendar status card driven by BOOKING_ENABLED_PROVIDERS.
 * Three happy-path states:
 *   - connected:        active, token healthy → re-import / disconnect
 *   - reconnect needed: active provider but no valid connection → reconnect CTA
 *   - disconnected:     no connection (first-time or after disconnect)
 *
 * Legacy-provider edge case: the salon's activeBookingProvider is set but
 * not present in /api/booking/providers (env flag was changed after they
 * connected). We show a neutral "calendar currently unavailable" state
 * with disconnect as the only forward action.
 */

const WINDOW_OPTIONS: HistoryWindow[] = [30, 90, 180, 'all'];

export function BookingProviderPanel({ tz }: { tz?: string }) {
  const { t } = useTranslation(['booking', 'common']);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showReimport, setShowReimport] = useState(false);
  const [showDisconnect, setShowDisconnect] = useState(false);
  const [showConnect, setShowConnect] = useState(false);
  const [window, setWindow] = useState<HistoryWindow>(90);

  const { data: enabledData, isLoading: isProvidersLoading } = useQuery({
    queryKey: ['booking-enabled-providers'],
    queryFn: () => bookingApi.listEnabledProviders(),
  });
  const enabled: EnabledProviderInfo[] = enabledData?.providers ?? [];

  const { data: status, isLoading: isStatusLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  const refreshMutation = useMutation({
    mutationFn: (w: HistoryWindow) => bookingApi.refreshBookings(w),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      toast({
        message:
          result.imported > 0
            ? t('providerPanel.synced', { count: result.imported })
            : t('providerPanel.upToDate'),
      });
      setShowReimport(false);
    },
    onError: (err) => {
      if (
        err instanceof ApiClientError &&
        err.apiError.errors?.[0]?.code === 'BOOKING.PROVIDER_DISABLED'
      ) {
        toast({ message: t('providerPanel.unavailableToast') });
      } else {
        toast({ message: t('providerPanel.importError') });
      }
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: () => bookingApi.disconnect(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
      toast({ message: t('providerPanel.disconnected') });
      setShowDisconnect(false);
    },
  });

  if (isProvidersLoading || isStatusLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
      </div>
    );
  }

  // Connect flow (first-time or after disconnect) renders the onboarding step.
  if (showConnect) {
    return (
      <div className="space-y-6">
        <BookingProviderStep
          onCompleted={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            setShowConnect(false);
          }}
          onBack={() => setShowConnect(false)}
        />
      </div>
    );
  }

  const activeProvider = status?.activeProvider ?? null;
  const connection = status?.connection ?? null;
  const activeProviderInfo = enabled.find((p) => p.slug === activeProvider);
  const isLegacy = activeProvider !== null && activeProvider !== 'BUILT_IN' && !activeProviderInfo;

  // State classification
  const state: 'connected' | 'reconnect' | 'disconnected' | 'legacy' = isLegacy
    ? 'legacy'
    : !connection || activeProvider === 'BUILT_IN'
      ? 'disconnected'
      : connection.status !== 'ACTIVE'
        ? 'reconnect'
        : 'connected';

  // ── Disconnected state ────────────────────────────────────────────
  if (state === 'disconnected') {
    const primaryProvider = enabled[0];
    return (
      <PanelCard>
        <CardHeader
          kicker={t('providerPanel.calendarKicker')}
          title={t('providerPanel.notConnected.title')}
          blurb={t('providerPanel.notConnected.blurb')}
        />
        {primaryProvider && (
          <div className="pt-2">
            <EditorialSubmitButton type="button" onClick={() => setShowConnect(true)}>
              {t('providerPanel.connectProvider', { provider: primaryProvider.displayName })}
            </EditorialSubmitButton>
          </div>
        )}
      </PanelCard>
    );
  }

  // ── Legacy provider (enabled flag flipped off after connect) ──────
  if (state === 'legacy') {
    return (
      <PanelCard>
        <CardHeader
          kicker={t('providerPanel.calendarKicker')}
          title={t('providerPanel.legacy.title')}
          blurb={t('providerPanel.legacy.blurb', { provider: activeProvider })}
        />
        <div className="flex items-center gap-4 sm:gap-6 pt-2">
          <EditorialCancelButton
            type="button"
            onClick={() => disconnectMutation.mutate()}
            disabled={disconnectMutation.isPending}
          >
            {disconnectMutation.isPending
              ? t('providerPanel.disconnectingInline')
              : t('common:actions.disconnect')}
          </EditorialCancelButton>
        </div>
      </PanelCard>
    );
  }

  const providerLabel = activeProviderInfo?.displayName ?? activeProvider ?? '';

  // ── Reconnect-needed state ────────────────────────────────────────
  if (state === 'reconnect') {
    return (
      <PanelCard accent="warning">
        <CardHeader
          kicker={providerLabel}
          title={t('providerPanel.reconnect.title')}
          blurb={t('providerPanel.reconnect.blurb', { provider: providerLabel })}
        />
        <div className="flex items-center gap-4 sm:gap-6 pt-2">
          <EditorialSubmitButton type="button" onClick={() => setShowConnect(true)}>
            {t('providerPanel.reconnectWith', { provider: providerLabel })}
          </EditorialSubmitButton>
          <EditorialCancelButton
            type="button"
            onClick={() => disconnectMutation.mutate()}
            disabled={disconnectMutation.isPending}
          >
            {disconnectMutation.isPending
              ? t('providerPanel.disconnectingInline')
              : t('common:actions.disconnect')}
          </EditorialCancelButton>
        </div>
      </PanelCard>
    );
  }

  // ── Connected (happy path) ────────────────────────────────────────
  return (
    <div className="space-y-6 sm:space-y-8 md:space-y-10">
      <PanelCard>
        <CardHeader
          kicker={providerLabel}
          title={connection?.externalDisplayName ?? t('providerPanel.connected.title')}
          blurb={t('providerPanel.connected.blurb')}
        />

        {connection?.createdAt && (
          <div className="grid grid-cols-2 gap-x-6 gap-y-5">
            <DetailCell label={t('providerPanel.connectedLabel')}>
              {new Date(connection.createdAt).toLocaleDateString(undefined, {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                ...(tz && { timeZone: tz }),
              })}
            </DetailCell>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4 sm:gap-6 pt-2">
          <EditorialSubmitButton type="button" onClick={() => setShowReimport(true)}>
            {t('providerPanel.reimportHistory')}
          </EditorialSubmitButton>
          {enabled.length > 1 && (
            <EditorialCancelButton type="button" onClick={() => setShowConnect(true)}>
              {t('providerPanel.changeProvider')}
            </EditorialCancelButton>
          )}
          <EditorialCancelButton type="button" onClick={() => setShowDisconnect(true)}>
            {t('common:actions.disconnect')}
          </EditorialCancelButton>
        </div>
      </PanelCard>

      {showReimport && (
        <ConfirmSheet
          title={t('providerPanel.reimportHistory')}
          blurb={t('providerPanel.reimport.blurb')}
          onClose={() => setShowReimport(false)}
        >
          <fieldset className="grid grid-cols-2 gap-px bg-border md:grid-cols-4">
            {WINDOW_OPTIONS.map((value) => (
              <label
                key={String(value)}
                className={cn(
                  'cursor-pointer bg-background p-4 text-center transition-colors',
                  window === value
                    ? 'bg-accent/[0.08] text-foreground'
                    : 'text-muted-foreground hover:bg-accent/[0.04]',
                )}
              >
                <input
                  type="radio"
                  name="reimport-window"
                  value={String(value)}
                  checked={window === value}
                  onChange={() => setWindow(value)}
                  className="sr-only"
                />
                <span className="text-[13px] font-medium">
                  {typeof value === 'number'
                    ? t('providerPanel.lastDays', { count: value })
                    : t('providerPanel.allHistory')}
                </span>
              </label>
            ))}
          </fieldset>

          <div className="flex items-center justify-end gap-6 pt-6">
            <EditorialCancelButton type="button" onClick={() => setShowReimport(false)}>
              {t('common:actions.cancel')}
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => refreshMutation.mutate(window)}
              loading={refreshMutation.isPending}
              loadingText={t('providerPanel.importing')}
            >
              {t('providerPanel.startImport')}
            </EditorialSubmitButton>
          </div>
        </ConfirmSheet>
      )}

      {showDisconnect && (
        <ConfirmSheet
          title={t('providerPanel.disconnectTitle', { provider: providerLabel })}
          blurb={t('providerPanel.disconnect.blurb')}
          onClose={() => setShowDisconnect(false)}
        >
          <div className="flex items-center justify-end gap-6 pt-4">
            <EditorialCancelButton type="button" onClick={() => setShowDisconnect(false)}>
              {t('common:actions.cancel')}
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => disconnectMutation.mutate()}
              loading={disconnectMutation.isPending}
              loadingText={t('providerPanel.disconnecting')}
            >
              {t('common:actions.disconnect')}
            </EditorialSubmitButton>
          </div>
        </ConfirmSheet>
      )}
    </div>
  );
}

// ── Primitives ────────────────────────────────────────────────────

function PanelCard({ children, accent }: { children: React.ReactNode; accent?: 'warning' }) {
  return (
    <div
      className={cn(
        'space-y-4 sm:space-y-6 md:space-y-8 border bg-transparent p-4 sm:p-6 md:p-8',
        accent === 'warning' ? 'border-[hsl(30,80%,55%)]' : 'border-border',
      )}
    >
      {children}
    </div>
  );
}

function CardHeader({ kicker, title, blurb }: { kicker: string; title: string; blurb: string }) {
  return (
    <div className="space-y-3">
      <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
        {kicker}
      </p>
      <p
        className="font-display text-[26px] font-light italic leading-tight text-foreground"
        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
      >
        {title}
      </p>
      <div className="h-px w-12 bg-accent" />
      <p
        className="max-w-[480px] font-display text-[13px] font-light italic leading-relaxed text-muted-foreground"
        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
      >
        {blurb}
      </p>
    </div>
  );
}

function DetailCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
        {label}
      </p>
      <p
        className="font-display text-[16px] font-light italic leading-snug text-foreground"
        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
      >
        {children}
      </p>
    </div>
  );
}

function ConfirmSheet({
  title,
  blurb,
  onClose,
  children,
}: {
  title: string;
  blurb: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md border border-border bg-background p-8"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-[16px] font-medium text-foreground">{title}</h3>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{blurb}</p>
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}
