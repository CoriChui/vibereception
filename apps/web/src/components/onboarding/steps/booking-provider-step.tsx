import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation, Trans } from 'react-i18next';

import {
  EditorialField,
  EditorialInput,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import {
  bookingApi,
  salonApi,
  type EnabledProviderInfo,
  type HistoryWindow,
  type SwitchProviderResult,
} from '@/lib/api-client';
import { useToast } from '@/components/ui/editorial-toast';
import { cn } from '@/lib/utils';
import {
  BusinessHoursEditor,
  DEFAULT_BUSINESS_HOURS,
  type BusinessHours,
} from './business-hours-editor';

/*
 * BookingProviderStep — onboarding step where the salon connects a calendar.
 *
 * Behavior is driven by GET /api/booking/providers which returns only the
 * providers enabled via BOOKING_ENABLED_PROVIDERS. In the common MVP
 * configuration this is Google Calendar only, and the UI collapses into a
 * single "Connect with Google" card (no picker). If multiple providers are
 * enabled the picker grid renders as a fallback.
 *
 * Apple and Built-in retain their inline forms for the multi-provider mode.
 * The "Why Google?" bottom sheet explains the Fresha/Apple/Outlook
 * sync story so users understand why one calendar is enough.
 */

const ONBOARDING_FLAG = 'onboarding-in-progress';

type ProviderId = 'CALENDLY' | 'GOOGLE_CALENDAR' | 'SQUARE' | 'APPLE_CALENDAR' | 'BUILT_IN';

const OAUTH_PROVIDERS: ReadonlySet<ProviderId> = new Set(['CALENDLY', 'GOOGLE_CALENDAR', 'SQUARE']);

const PROVIDER_BLURB_KEYS = {
  CALENDLY: 'booking.providerBlurbs.calendly',
  GOOGLE_CALENDAR: 'booking.providerBlurbs.google',
  SQUARE: 'booking.providerBlurbs.square',
  APPLE_CALENDAR: 'booking.providerBlurbs.apple',
  BUILT_IN: 'booking.providerBlurbs.builtIn',
} as const;

interface BookingProviderStepProps {
  onCompleted: () => void;
  /**
   * Optional back handler. Omit when used inside onboarding (no backward
   * navigation). Provide when used inside Settings → Booking panel, where
   * "back" cancels the provider-switch view and returns to the summary.
   */
  onBack?: () => void;
}

export function BookingProviderStep({ onCompleted, onBack }: BookingProviderStepProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { t } = useTranslation(['onboarding', 'common']);
  const [pickedTile, setPickedTile] = useState<ProviderId | null>(null);
  const [showWhyGoogle, setShowWhyGoogle] = useState(false);

  const { data: enabledData, isLoading: isProvidersLoading } = useQuery({
    queryKey: ['booking-enabled-providers'],
    queryFn: () => bookingApi.listEnabledProviders(),
  });
  const enabled: EnabledProviderInfo[] = enabledData?.providers ?? [];

  const { data: status, isLoading: isStatusLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  // In single-provider onboarding mode, if already connected to that
  // provider, show the post-connect window picker instead of re-connecting.
  const singleProvider = enabled.length === 1 ? enabled[0] : null;
  const alreadyConnectedSingle =
    singleProvider &&
    status?.connection &&
    status.activeProvider === singleProvider.slug &&
    status.connection.provider === singleProvider.slug;

  // In settings mode (onBack present) and multi-provider mode, auto-advance
  // when a non-BUILT_IN provider is connected — same as the old behavior.
  useEffect(() => {
    if (onBack) return;
    if (!singleProvider && status?.connection && status.activeProvider !== 'BUILT_IN') {
      onCompleted();
    }
  }, [singleProvider, status?.connection, status?.activeProvider, onCompleted, onBack]);

  const oauthMutation = useMutation({
    mutationFn: async (provider: ProviderId) => {
      const { url } = await bookingApi.getAuthUrl(provider);
      localStorage.setItem(ONBOARDING_FLAG, 'true');
      window.location.href = url;
    },
  });

  const switchMutation = useMutation({
    mutationFn: (provider: ProviderId) => bookingApi.switchProvider(provider),
    onSuccess: (result: SwitchProviderResult) => {
      void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      const label =
        enabled.find((p) => p.slug === result.activeProvider)?.displayName ?? result.activeProvider;
      if (result.reactivatedCount > 0) {
        toast({
          message: t('booking.reactivatedToast', { count: result.reactivatedCount, label }),
        });
      } else if (result.needsImport) {
        toast({
          message: t('booking.connectedToast', { label }),
          action: { label: t('booking.importServices'), onClick: () => {} },
        });
      }
      onCompleted();
    },
  });

  function handleTileClick(id: ProviderId) {
    if (OAUTH_PROVIDERS.has(id)) {
      oauthMutation.mutate(id);
      return;
    }
    if (id === 'BUILT_IN') {
      switchMutation.mutate('BUILT_IN');
      return;
    }
    setPickedTile(id);
  }

  const isLoading =
    isProvidersLoading || isStatusLoading || oauthMutation.isPending || switchMutation.isPending;

  // ── Single-provider connected: show history-window picker ────────
  if (alreadyConnectedSingle && singleProvider) {
    return (
      <PostConnectWindow
        provider={singleProvider}
        accountEmail={status?.connection?.externalDisplayName ?? null}
        onCompleted={onCompleted}
      />
    );
  }

  // ── Single-provider not-yet-connected: single connect card ───────
  if (singleProvider && singleProvider.slug === 'GOOGLE_CALENDAR') {
    return (
      <div className="space-y-10">
        <StepHeader title={t('booking.connectTitle')} blurb={t('booking.googleBlurb')} />

        {oauthMutation.isError && (
          <EditorialFormError>{t('booking.connectError')}</EditorialFormError>
        )}

        <ConnectCard
          title={singleProvider.displayName}
          blurb={t('booking.googleCardBlurb')}
          ctaLabel={t('booking.continueWithGoogle')}
          disabled={isLoading}
          onClick={() => oauthMutation.mutate('GOOGLE_CALENDAR')}
        />

        <button
          type="button"
          onClick={() => setShowWhyGoogle(true)}
          className="text-[12px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          {t('booking.whyGoogle')}
        </button>

        {showWhyGoogle && <WhyGoogleSheet onClose={() => setShowWhyGoogle(false)} />}

        {onBack && (
          <div className="flex items-center justify-start border-t border-border pt-8">
            <EditorialCancelButton type="button" onClick={onBack}>
              {t('booking.back')}
            </EditorialCancelButton>
          </div>
        )}
      </div>
    );
  }

  // ── Fallback: multi-provider picker (single non-Google provider, or
  //    multiple enabled providers). Renders tiles for whatever the API
  //    returned — disabled providers never show up here. ───────────
  return (
    <div className="space-y-10">
      <StepHeader title={t('booking.connectTitle')} blurb={t('booking.pickerBlurb')} />

      {oauthMutation.isError && (
        <EditorialFormError>{t('booking.connectErrorPicker')}</EditorialFormError>
      )}

      <div className="grid grid-cols-1 gap-px bg-border sm:grid-cols-2">
        {enabled.map((p) => (
          <button
            key={p.slug}
            type="button"
            onClick={() => handleTileClick(p.slug)}
            disabled={isLoading}
            className={cn(
              'group flex flex-col items-start gap-2 bg-background p-6 text-left transition-colors',
              'hover:bg-accent/[0.04] disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            <div className="flex w-full items-start justify-between gap-4">
              <span className="text-[14px] font-medium text-foreground">{p.displayName}</span>
              {onBack && status?.activeProvider === p.slug && (
                <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]" />
              )}
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              {t(PROVIDER_BLURB_KEYS[p.slug])}
            </p>
          </button>
        ))}
      </div>

      {pickedTile === 'APPLE_CALENDAR' && (
        <AppleConnectForm
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            onCompleted();
          }}
          onCancel={() => setPickedTile(null)}
        />
      )}

      {onBack && (
        <div className="flex items-center justify-start border-t border-border pt-8">
          <EditorialCancelButton type="button" onClick={onBack}>
            ← Back
          </EditorialCancelButton>
        </div>
      )}
    </div>
  );
}

// ── Shared primitives ─────────────────────────────────────────────

function StepHeader({ title, blurb }: { title: string; blurb: string }) {
  return (
    <header className="space-y-3">
      <h2
        className="font-display text-[28px] font-light leading-tight tracking-[-0.02em] text-foreground"
        style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
      >
        {title}
      </h2>
      <div className="h-px w-8 bg-accent" />
      <p
        className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
      >
        {blurb}
      </p>
    </header>
  );
}

function ConnectCard({
  title,
  blurb,
  ctaLabel,
  disabled,
  onClick,
}: {
  title: string;
  blurb: string;
  ctaLabel: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <div className="border border-border bg-background p-5 sm:p-8">
      <div className="space-y-2">
        <h3 className="text-[16px] font-medium text-foreground">{title}</h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">{blurb}</p>
      </div>
      <div className="mt-6">
        <EditorialSubmitButton type="button" onClick={onClick} loading={disabled}>
          {ctaLabel}
        </EditorialSubmitButton>
      </div>
    </div>
  );
}

// ── Post-connect history window picker ───────────────────────────

const WINDOW_OPTIONS = [
  { value: 30, labelKey: 'booking.window.last30' },
  { value: 90, labelKey: 'booking.window.last90' },
  { value: 180, labelKey: 'booking.window.last180' },
  { value: 'all', labelKey: 'booking.window.all' },
] as const satisfies readonly { value: HistoryWindow; labelKey: string }[];

function PostConnectWindow({
  provider,
  accountEmail,
  onCompleted,
}: {
  provider: EnabledProviderInfo;
  accountEmail: string | null;
  onCompleted: () => void;
}) {
  const [window, setWindow] = useState<HistoryWindow>(90);
  const { toast } = useToast();
  const { t } = useTranslation(['onboarding', 'common']);
  const queryClient = useQueryClient();

  const importMutation = useMutation({
    mutationFn: () => bookingApi.refreshBookings(window),
    onSuccess: (result) => {
      toast({ message: t('booking.importingToast', { count: result.imported }) });
      void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
      onCompleted();
    },
  });

  return (
    <div className="space-y-10">
      <StepHeader
        title={t('booking.postConnect.title')}
        blurb={
          accountEmail
            ? t('booking.postConnect.blurbWithEmail', { email: accountEmail })
            : t('booking.postConnect.blurb')
        }
      />

      <div className="border border-border bg-background p-5 sm:p-8">
        <div className="space-y-2">
          <h3 className="text-[16px] font-medium text-foreground">
            {t('booking.postConnect.importTitle', { provider: provider.displayName })}
          </h3>
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            {t('booking.postConnect.importBlurb')}
          </p>
        </div>

        <fieldset className="mt-6 grid grid-cols-2 gap-px bg-border md:grid-cols-4">
          {WINDOW_OPTIONS.map((opt) => (
            <label
              key={String(opt.value)}
              className={cn(
                'cursor-pointer bg-background p-4 text-center transition-colors',
                window === opt.value
                  ? 'bg-accent/[0.08] text-foreground'
                  : 'text-muted-foreground hover:bg-accent/[0.04]',
              )}
            >
              <input
                type="radio"
                name="history-window"
                value={String(opt.value)}
                checked={window === opt.value}
                onChange={() => setWindow(opt.value)}
                className="sr-only"
              />
              <span className="text-[13px] font-medium">{t(opt.labelKey)}</span>
            </label>
          ))}
        </fieldset>

        {importMutation.isError && (
          <div className="mt-6">
            <EditorialFormError>{t('booking.postConnect.importError')}</EditorialFormError>
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-6">
          <EditorialCancelButton type="button" onClick={onCompleted}>
            {t('booking.postConnect.skipForNow')}
          </EditorialCancelButton>
          <EditorialSubmitButton
            type="button"
            onClick={() => importMutation.mutate()}
            loading={importMutation.isPending}
            loadingText={t('booking.postConnect.starting')}
          >
            {t('booking.postConnect.startImport')}
          </EditorialSubmitButton>
        </div>
      </div>
    </div>
  );
}

// ── "Why Google?" bottom sheet ───────────────────────────────────

function WhyGoogleSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(['onboarding', 'common']);
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md border border-border bg-background p-5 sm:p-8"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-[16px] font-medium text-foreground">
          {t('booking.whyGoogleSheet.title')}
        </h3>
        <div className="mt-4 space-y-3 text-[13px] leading-relaxed text-muted-foreground">
          <p>{t('booking.whyGoogleSheet.intro')}</p>
          <ul className="ml-4 list-disc space-y-1">
            <li>{t('booking.whyGoogleSheet.fresha')}</li>
            <li>{t('booking.whyGoogleSheet.apple')}</li>
            <li>{t('booking.whyGoogleSheet.outlook')}</li>
          </ul>
          <p>{t('booking.whyGoogleSheet.outro')}</p>
        </div>
        <div className="mt-6 flex justify-end">
          <EditorialCancelButton type="button" onClick={onClose}>
            {t('booking.whyGoogleSheet.gotIt')}
          </EditorialCancelButton>
        </div>
      </div>
    </div>
  );
}

// ── Built-in inline business hours form ───────────────────────────

/**
 * When the user picks "Built-in scheduler", reveal this inline editor
 * instead of switching immediately. The built-in scheduler needs working
 * hours to compute free slots — without them, availability queries
 * return empty and the AI can never offer a time.
 *
 * Exported because the Settings → Booking panel renders it directly as
 * the Disconnect flow: clicking Disconnect should land the user on the
 * hours editor, not on the full provider grid.
 */
export function BuiltInConnectForm({
  onSuccess,
  onCancel,
}: {
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['onboarding', 'common']);
  const [hours, setHours] = useState<BusinessHours>(DEFAULT_BUSINESS_HOURS);

  const { data: salon } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
  });
  useEffect(() => {
    const saved = salon?.businessHours as BusinessHours | null | undefined;
    if (saved && Object.keys(saved).length > 0) {
      setHours(saved);
    }
  }, [salon?.businessHours]);

  const { toast } = useToast();
  const mutation = useMutation({
    mutationFn: async () => {
      if (!salon?.id) throw new Error(t('booking.builtIn.salonNotLoaded'));
      await salonApi.updateSalon(salon.id, { businessHours: hours });
      return bookingApi.switchProvider('BUILT_IN');
    },
    onSuccess: () => {
      toast({ message: t('booking.switchedToast') });
      onSuccess();
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  const errorMessage = mutation.error instanceof Error ? mutation.error.message : null;

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-6 border border-border bg-transparent p-5 sm:p-8"
    >
      <div className="space-y-2">
        <h3
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          {t('booking.builtIn.title')}
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          {t('booking.builtIn.blurb')}
        </p>
      </div>

      <EditorialField label={t('booking.builtIn.weeklyHours')}>
        <BusinessHoursEditor value={hours} onChange={setHours} />
      </EditorialField>

      {errorMessage && <EditorialFormError>{errorMessage}</EditorialFormError>}

      <div className="flex items-center justify-end gap-6 pt-2">
        <EditorialCancelButton type="button" onClick={onCancel}>
          {t('common:actions.cancel')}
        </EditorialCancelButton>
        <EditorialSubmitButton
          type="submit"
          loading={mutation.isPending}
          loadingText={t('booking.builtIn.saving')}
        >
          {t('booking.builtIn.use')}
        </EditorialSubmitButton>
      </div>
    </form>
  );
}

// ── Apple inline ASP form ──────────────────────────────────────────

function AppleConnectForm({
  onSuccess,
  onCancel,
}: {
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['onboarding', 'common']);
  const [appleId, setAppleId] = useState('');
  const [asp, setAsp] = useState('');

  const mutation = useMutation({
    mutationFn: () => bookingApi.connectApple(appleId, asp),
    onSuccess,
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-6 border border-border bg-transparent p-5 sm:p-8"
    >
      <div className="space-y-2">
        <h3
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          {t('booking.apple.title')}
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          <Trans i18nKey="booking.apple.blurb" t={t}>
            Apple Calendar uses an app-specific password instead of OAuth. Generate one at{' '}
            <a
              href="https://appleid.apple.com/account/manage"
              target="_blank"
              rel="noreferrer"
              className="text-accent underline underline-offset-2"
            >
              appleid.apple.com
            </a>{' '}
            → Sign-In and Security → App-Specific Passwords. Label it &quot;VibeReception&quot;.
          </Trans>
        </p>
      </div>

      <EditorialField label={t('booking.apple.appleIdLabel')} htmlFor="apple-id">
        <EditorialInput
          id="apple-id"
          type="email"
          value={appleId}
          onChange={(e) => setAppleId(e.target.value)}
          placeholder={t('booking.apple.appleIdPlaceholder')}
          required
        />
      </EditorialField>

      <EditorialField label={t('booking.apple.aspLabel')} htmlFor="apple-asp">
        <EditorialInput
          id="apple-asp"
          type="password"
          value={asp}
          onChange={(e) => setAsp(e.target.value)}
          placeholder={t('booking.apple.aspPlaceholder')}
          required
        />
      </EditorialField>

      {mutation.isError && <EditorialFormError>{t('booking.apple.error')}</EditorialFormError>}

      <div className="flex items-center justify-end gap-6 pt-2">
        <EditorialCancelButton type="button" onClick={onCancel}>
          {t('common:actions.cancel')}
        </EditorialCancelButton>
        <EditorialSubmitButton
          type="submit"
          loading={mutation.isPending}
          loadingText={t('booking.apple.connecting')}
        >
          {t('booking.apple.connect')}
        </EditorialSubmitButton>
      </div>
    </form>
  );
}
