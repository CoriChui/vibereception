import { useCallback, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { Instagram, Loader2 } from 'lucide-react';

import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { EditorialSubmitButton, EditorialToggle } from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import { SalonProfileForm } from '@/components/salon/salon-profile-form';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import { AiToneForm } from '@/components/salon/ai-tone-form';
import { BookingProviderPanel } from '@/components/dashboard/booking-provider-panel';
import { SmartImportForm } from '@/components/salon/smart-import-form';
import { EditorialCancelButton } from '@/components/ui/editorial-sheet';
import { apiClient, salonApi, instagramApi, billingApi } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type {
  SalonProfileFormValues,
  InstagramAutoFill,
} from '@/components/salon/salon-profile-form';

// ── Helpers ──────────────────────────────────────────────────────────────────

function getDaysRemaining(dateStr: string | null): number {
  if (!dateStr) return 0;
  const end = new Date(dateStr).getTime();
  const now = Date.now();
  return Math.max(0, Math.ceil((end - now) / (1000 * 60 * 60 * 24)));
}

function formatDate(dateStr: string, tz?: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    ...(tz && { timeZone: tz }),
  });
}

// ── Settings page ─────────────────────────────────────────────────────────────

const PROVIDER_LABELS: Record<string, string> = {
  instagram: 'Instagram',
  calendly: 'Calendly',
  google_calendar: 'Google Calendar',
  square: 'Square Appointments',
};

export default function SettingsPage() {
  const { t } = useTranslation(['settings', 'common']);
  const { user, logout } = useAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const toastFired = useRef(false);
  const [smartImportOpen, setSmartImportOpen] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');

  // Show toast when returning from OAuth callback
  useEffect(() => {
    if (toastFired.current) return;
    const connected = searchParams.get('connected');
    if (!connected) return;
    toastFired.current = true;

    const label = PROVIDER_LABELS[connected] ?? connected;
    const reactivated = parseInt(searchParams.get('reactivated') ?? '0', 10);
    const needsImport = searchParams.get('needsImport') === '1';

    if (reactivated > 0) {
      toast({
        message: t('oauth.reactivated', { count: reactivated, provider: label }),
      });
    } else if (needsImport) {
      toast({
        message: t('oauth.connectedNeedsImport', { provider: label }),
        action: { label: t('oauth.importServices'), onClick: () => {} },
      });
    } else {
      toast({ message: t('oauth.connected', { provider: label }) });
    }

    // Clean up URL params
    searchParams.delete('connected');
    searchParams.delete('reactivated');
    searchParams.delete('needsImport');
    setSearchParams(searchParams, { replace: true });
  }, [searchParams, setSearchParams, toast, t]);

  // ── Salon query ──────────────────────────────────────────────────────────

  const { data: salon, isLoading: salonLoading } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  // ── Instagram auto-fill ─────────────────────────────────────────────────

  const [igExtracted, setIgExtracted] = useState(false);

  const { data: igStatus } = useQuery({
    queryKey: ['instagram', 'status'],
    queryFn: () =>
      apiClient<{ connected: boolean; connection: { instagramUsername: string | null } | null }>(
        '/instagram/status',
      ),
    retry: false,
  });

  const igConnected = igStatus?.connected ?? false;
  const igUsername = igStatus?.connection?.instagramUsername ?? null;

  const extractMutation = useMutation({
    mutationFn: () => instagramApi.extractProfile(),
    onSuccess: (data) => {
      setIgExtracted(true);
      // Merge extracted data into the salon via update
      if (salon?.id) {
        const patch: Record<string, string | undefined> = {};
        if (!salon.name && data.name) patch.name = data.name;
        if (!salon.description && data.description) patch.description = data.description;
        if (!salon.phone && data.phone) patch.phone = data.phone;
        if (!salon.address && data.address) patch.address = data.address;
        if (!salon.tone && data.tone) patch.tone = data.tone;
        if (Object.keys(patch).length > 0) {
          void salonApi.updateSalon(salon.id, patch).then(() => {
            void queryClient.invalidateQueries({ queryKey: ['salon'] });
          });
        }
      }
      toast({
        message: t('instagram.imported', {
          handle: data.instagramBio ? (igUsername ?? 'Instagram') : 'Instagram',
        }),
      });
    },
  });

  const handleExtract = useCallback(() => {
    extractMutation.mutate();
  }, [extractMutation]);

  const instagramAutoFill: InstagramAutoFill | undefined = igConnected
    ? {
        connected: true,
        username: igUsername,
        extracting: extractMutation.isPending,
        extracted: igExtracted,
        onExtract: handleExtract,
      }
    : undefined;

  // ── Profile save ─────────────────────────────────────────────────────────

  const profileMutation = useMutation({
    mutationFn: (values: SalonProfileFormValues) =>
      salonApi.updateSalon(salon!.id, {
        name: values.name,
        description: values.description,
        phone: values.phone,
        address: values.address,
        timezone: values.timezone,
        currency: values.currency,
        // Business hours are NOT updated from the profile form anymore.
        // They live on the Booking tab (editable only when the active
        // provider is Built-in) — see Settings → Booking.
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
    },
  });

  async function handleProfileSave(values: SalonProfileFormValues): Promise<void> {
    await profileMutation.mutateAsync(values);
  }

  // ── AI tone save ─────────────────────────────────────────────────────────

  const toneMutation = useMutation({
    mutationFn: (tone: string) => salonApi.updateSalon(salon!.id, { tone }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
    },
  });

  async function handleToneSave(tone: string): Promise<void> {
    await toneMutation.mutateAsync(tone);
  }

  // ── Billing ──────────────────────────────────────────────────────────────

  const billingPortalMutation = useMutation({
    mutationFn: () => billingApi.createPortalSession(),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
  });

  const checkoutMutation = useMutation({
    mutationFn: () => billingApi.createCheckoutSession(),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
  });

  // ── Delete all data ──────────────────────────────────────────────────────

  const deleteMutation = useMutation({
    mutationFn: () => salonApi.deleteSalon(),
    onSuccess: async () => {
      await logout();
      navigate('/login', { replace: true });
    },
  });

  // ── Subscription state ───────────────────────────────────────────────────

  const subscription = user?.subscriptions?.[0] ?? null;
  const subStatus = subscription?.status ?? null;
  const isTrialing = subStatus === 'trialing';
  const isActive = subStatus === 'active';
  const daysRemaining = isTrialing ? getDaysRemaining(subscription?.trialEnd ?? null) : 0;

  // ── Profile default values ───────────────────────────────────────────────

  const profileDefaultValues: Partial<SalonProfileFormValues> | undefined = salon
    ? {
        name: salon.name,
        description: salon.description ?? '',
        phone: salon.phone ?? '',
        address: salon.address ?? '',
        timezone: salon.timezone,
        currency: salon.currency ?? 'USD',
      }
    : undefined;

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="px-4 pt-2 sm:px-6 sm:pt-6 md:px-10 md:pt-10 pb-0 space-y-2 sm:space-y-6 md:space-y-8 lg:space-y-10 max-w-4xl">
      <header className="hidden lg:block space-y-4 md:space-y-6">
        <h1
          className="font-display text-[36px] md:text-[44px] font-light leading-[0.9] tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {t('header.title')}
        </h1>
        <div className="h-px w-12 bg-accent" />
      </header>

      <Tabs defaultValue="profile">
        <TabsList>
          <TabsTrigger value="profile">{t('tabs.profile')}</TabsTrigger>
          <TabsTrigger value="services">{t('tabs.services')}</TabsTrigger>
          <TabsTrigger value="booking">{t('tabs.booking')}</TabsTrigger>
          <TabsTrigger value="voice">{t('tabs.voice')}</TabsTrigger>
          <TabsTrigger value="billing">{t('tabs.billing')}</TabsTrigger>
        </TabsList>

        {/* ── Profile ── */}
        <TabsContent value="profile" className="mt-4 sm:mt-6 md:mt-10 pb-20">
          <p
            className="mb-4 sm:mb-6 md:mb-10 font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {t('profile.description')}
          </p>
          {salonLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          ) : (
            <SalonProfileForm
              defaultValues={profileDefaultValues}
              onSubmit={handleProfileSave}
              isPending={profileMutation.isPending}
              submitLabel={t('saveChanges')}
              error={profileMutation.error instanceof Error ? profileMutation.error : null}
              instagramAutoFill={instagramAutoFill}
            />
          )}

          {/* ── Notifications ── */}
          <NotificationToggles salon={salon} />

          {/* ── Instagram connection ── */}
          <div className="mt-10 border-t border-border pt-8 sm:pt-10 space-y-4">
            <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
              Instagram
            </p>
            {igConnected ? (
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Instagram className="h-4 w-4 text-accent/70" strokeWidth={1.5} />
                  <span className="text-[13px] text-foreground">
                    <Trans
                      t={t}
                      i18nKey="instagram.connectedAs"
                      values={{ handle: igUsername ?? 'unknown' }}
                      components={{ u: <span className="font-medium" /> }}
                    />
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await apiClient('/instagram/disconnect', { method: 'DELETE' });
                    void queryClient.invalidateQueries({ queryKey: ['instagram'] });
                    toast({ message: t('instagram.disconnected') });
                  }}
                  className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {t('common:actions.disconnect')}
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <p className="text-[13px] text-muted-foreground">{t('instagram.notConnected')}</p>
                <button
                  type="button"
                  onClick={async () => {
                    const { url } = await apiClient<{ url: string }>('/instagram/auth-url');
                    window.location.href = url;
                  }}
                  className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {t('common:actions.connect')}
                </button>
              </div>
            )}
          </div>

          {/* ── Danger zone (Profile tab only) ── */}
          <div className="mt-10 border-t border-border pt-8 sm:pt-10 space-y-4">
            <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
              {t('danger.title')}
            </p>
            <div className="space-y-2">
              <p className="text-[15px] font-medium text-foreground">{t('danger.deleteAllData')}</p>
              <p className="max-w-[520px] text-[13px] leading-relaxed text-muted-foreground">
                {t('danger.deleteAllBody')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setDeleteConfirmInput('');
                setShowDeleteConfirm(true);
              }}
              className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
            >
              {t('danger.deleteEverything')}
            </button>
          </div>
        </TabsContent>

        {/* ── Services ── */}
        <TabsContent
          value="services"
          className="mt-6 sm:mt-8 md:mt-10 space-y-6 sm:space-y-8 md:space-y-10"
        >
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {t('services.description')}
          </p>
          {salonLoading || !salon ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          ) : (
            <ServicesCatalog salonId={salon.id} />
          )}
        </TabsContent>

        {/* ── Booking ── */}
        <TabsContent
          value="booking"
          className="mt-6 sm:mt-8 md:mt-10 space-y-6 sm:space-y-8 md:space-y-10"
        >
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {t('booking.description')}
          </p>
          <BookingProviderPanel tz={salon?.timezone} />

          {/* Smart Import — data migration tool */}
          <div className="space-y-4 border-t border-border pt-6 sm:pt-8 md:pt-10">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-[14px] font-medium text-foreground">
                  {t('booking.importTitle')}
                </p>
                <p className="text-[12px] text-muted-foreground">{t('booking.importBody')}</p>
              </div>
              {!smartImportOpen && (
                <button
                  type="button"
                  onClick={() => setSmartImportOpen(true)}
                  className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {t('booking.importCta')}
                </button>
              )}
            </div>
            {smartImportOpen && (
              <SmartImportForm
                onSuccess={() => {
                  setSmartImportOpen(false);
                  toast({ message: t('booking.importSuccess') });
                }}
                onCancel={() => setSmartImportOpen(false)}
              />
            )}
          </div>
        </TabsContent>

        {/* ── Voice ── */}
        <TabsContent value="voice" className="mt-4 sm:mt-6 md:mt-10">
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {t('voice.description')}
          </p>
          <div className="h-4 sm:h-6 md:h-10" />
          {salonLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          ) : (
            <AiToneForm
              defaultTone={salon?.tone ?? ''}
              salonName={salon?.name ?? ''}
              onSubmit={handleToneSave}
              isPending={toneMutation.isPending}
              submitLabel={t('saveChanges')}
            />
          )}
        </TabsContent>

        {/* ── Billing ── */}
        <TabsContent
          value="billing"
          className="mt-6 sm:mt-8 md:mt-10 pb-8 sm:pb-10 md:pb-12 space-y-6 sm:space-y-8 md:space-y-12"
        >
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {t('billing.description')}
          </p>

          {/* Current plan card — editorial title + hairline + status */}
          <div className="space-y-8 border border-border bg-transparent p-4 sm:p-6 md:p-8">
            <div className="space-y-3">
              <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                {t('billing.currentPlan')}
              </p>
              <p
                className="font-display text-[26px] font-light italic leading-tight text-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
              >
                {isActive && !isTrialing
                  ? t('billing.planPro')
                  : isTrialing
                    ? t('billing.planFreeTrial')
                    : t('billing.planNotSubscribed')}
              </p>
              <div className="h-px w-12 bg-accent" />
            </div>

            <div className="space-y-4 text-[13px] leading-relaxed">
              {isTrialing && (
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="block h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
                  />
                  <span className="text-muted-foreground">
                    {subscription?.trialEnd ? (
                      <Trans
                        t={t}
                        i18nKey="billing.trialEndsWithDate"
                        count={daysRemaining}
                        values={{ date: formatDate(subscription.trialEnd, salon?.timezone) }}
                        components={{ b: <span className="font-medium text-foreground" /> }}
                      />
                    ) : (
                      <Trans
                        t={t}
                        i18nKey="billing.trialEnds"
                        count={daysRemaining}
                        components={{ b: <span className="font-medium text-foreground" /> }}
                      />
                    )}
                  </span>
                </div>
              )}

              {isActive && !isTrialing && (
                <>
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="block h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
                    />
                    <span className="text-muted-foreground">
                      {subscription?.currentPeriodEnd ? (
                        <Trans
                          t={t}
                          i18nKey="billing.activePlanRenews"
                          values={{
                            date: formatDate(subscription.currentPeriodEnd, salon?.timezone),
                          }}
                          components={{ b: <span className="font-medium text-foreground" /> }}
                        />
                      ) : (
                        <Trans
                          t={t}
                          i18nKey="billing.activePlan"
                          components={{ b: <span className="font-medium text-foreground" /> }}
                        />
                      )}
                    </span>
                  </div>
                  {subscription?.cancelAtPeriodEnd && (
                    <p className="text-[12px] italic text-destructive">
                      {t('billing.cancelNotice')}
                    </p>
                  )}
                </>
              )}

              {!isTrialing && !isActive && (
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="block h-[7px] w-[7px] rounded-full border border-muted-foreground/40"
                  />
                  <span className="text-muted-foreground">{t('billing.noSubscription')}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-6 pt-2">
              {isActive || isTrialing ? (
                <EditorialSubmitButton
                  type="button"
                  onClick={() => billingPortalMutation.mutate()}
                  loading={billingPortalMutation.isPending}
                >
                  {t('billing.manageBilling')}
                </EditorialSubmitButton>
              ) : (
                <>
                  <EditorialSubmitButton
                    type="button"
                    onClick={() => checkoutMutation.mutate()}
                    loading={checkoutMutation.isPending}
                  >
                    {t('billing.startTrial')}
                  </EditorialSubmitButton>
                  <span className="text-[11px] italic text-muted-foreground/70">
                    {t('billing.trialNote')}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Benefits — shown for trialing / inactive / cancelling users
              to reinforce value. Hidden from active paying users, who
              already know what they're paying for and just want the
              Manage billing button above. */}
          {(!isActive || isTrialing || subscription?.cancelAtPeriodEnd) && (
            <div className="space-y-8">
              <div className="space-y-3">
                <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                  {t('billing.whatYouGet')}
                </p>
                <h2
                  className="font-display text-[28px] font-light italic leading-tight text-foreground"
                  style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
                >
                  {t('billing.headline')}
                </h2>
                <div className="h-px w-12 bg-accent" />
                <p
                  className="max-w-[540px] font-display text-[14px] font-light italic leading-relaxed text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  {t('billing.subheadline')}
                </p>
              </div>

              <ol className="space-y-8">
                <BenefitItem
                  numeral="I"
                  title={t('billing.benefits.answer.title')}
                  description={t('billing.benefits.answer.description')}
                />
                <BenefitItem
                  numeral="II"
                  title={t('billing.benefits.convert.title')}
                  description={t('billing.benefits.convert.description')}
                />
                <BenefitItem
                  numeral="III"
                  title={t('billing.benefits.tone.title')}
                  description={t('billing.benefits.tone.description')}
                />
                <BenefitItem
                  numeral="IV"
                  title={t('billing.benefits.calendar.title')}
                  description={t('billing.benefits.calendar.description')}
                />
                <BenefitItem
                  numeral="V"
                  title={t('billing.benefits.afterHours.title')}
                  description={t('billing.benefits.afterHours.description')}
                />
                <BenefitItem
                  numeral="VI"
                  title={t('billing.benefits.handoff.title')}
                  description={t('billing.benefits.handoff.description')}
                />
              </ol>

              <div className="flex flex-col gap-4 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6 border-t border-border pt-6 sm:pt-8">
                <div className="space-y-1">
                  <p
                    className="font-display text-[36px] font-light leading-none text-foreground"
                    style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
                  >
                    $399
                    <span className="text-[14px] font-light italic text-muted-foreground">
                      {t('billing.perMonth')}
                    </span>
                  </p>
                  <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground/70">
                    {t('billing.trialTagline')}
                  </p>
                </div>
                {!isActive && !isTrialing && (
                  <EditorialSubmitButton
                    type="button"
                    onClick={() => billingPortalMutation.mutate()}
                    loading={billingPortalMutation.isPending}
                  >
                    {t('billing.startFreeTrial')}
                  </EditorialSubmitButton>
                )}
              </div>
            </div>
          )}
        </TabsContent>
      </Tabs>

      {showDeleteConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40"
          onClick={() => setShowDeleteConfirm(false)}
        >
          <div
            className="w-full max-w-md border border-border bg-background p-8"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[16px] font-medium text-foreground">{t('danger.confirmTitle')}</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
              {t('danger.confirmBody')}
            </p>
            <div className="mt-6 space-y-6">
              <div className="space-y-2">
                <label
                  htmlFor="delete-confirm-input"
                  className="block text-[11px] font-medium uppercase tracking-[0.15em] text-muted-foreground"
                >
                  {t('danger.salonNameLabel')}
                </label>
                <input
                  id="delete-confirm-input"
                  type="text"
                  autoComplete="off"
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder={salon?.name ?? ''}
                  className="w-full border border-border bg-transparent px-3 py-2 text-[14px] text-foreground placeholder:text-muted-foreground/40 focus:border-accent focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-6">
                <EditorialCancelButton onClick={() => setShowDeleteConfirm(false)}>
                  {t('common:actions.cancel')}
                </EditorialCancelButton>
                <button
                  type="button"
                  disabled={
                    deleteConfirmInput.trim().toLowerCase() !==
                      (salon?.name ?? '').trim().toLowerCase() || deleteMutation.isPending
                  }
                  onClick={() => deleteMutation.mutate()}
                  className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                >
                  {deleteMutation.isPending ? t('danger.deleting') : t('danger.deleteEverything')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Benefit list item for the billing tab ───────────────────────────

/**
 * Single numbered benefit in the billing tab's "What you get" section.
 * Editorial magazine-style layout: large italic Roman numeral on the
 * left, title + description on the right, with a vertical rhythm that
 * matches the rest of the settings page.
 */
function BenefitItem({
  numeral,
  title,
  description,
}: {
  numeral: string;
  title: string;
  description: string;
}) {
  return (
    <li className="flex items-start gap-4 sm:gap-6">
      <span
        aria-hidden="true"
        className="w-8 shrink-0 pt-1 font-display text-[22px] font-light italic leading-none text-accent/80 tabular-nums"
        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
      >
        {numeral}.
      </span>
      <div className="space-y-2">
        <p className="text-[15px] font-medium leading-snug text-foreground">{title}</p>
        <p className="max-w-[520px] text-[13px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>
    </li>
  );
}

// ── Notification toggles ─────────────────────────────────────────────────

function NotificationToggles({ salon }: { salon: Record<string, unknown> | undefined }) {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const mutation = useMutation({
    mutationFn: (body: {
      emailOnHandoff?: boolean;
      emailOnBooking?: boolean;
      aiAutoReplyEnabled?: boolean;
      aiReengageMinutes?: number;
    }) => salonApi.updateSalon('', body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      toast({ message: t('saved') });
    },
  });

  const emailOnHandoff = (salon?.emailOnHandoff as boolean) ?? true;
  const emailOnBooking = (salon?.emailOnBooking as boolean) ?? true;
  const aiAutoReply = (salon?.aiAutoReplyEnabled as boolean) ?? true;
  const aiReengageMinutes = (salon?.aiReengageMinutes as number | undefined) ?? 60;

  return (
    <div className="mt-10 border-t border-border pt-8 sm:pt-10 space-y-6">
      <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
        {t('notifications.aiHeading')}
      </p>
      <div className="space-y-2">
        <EditorialToggle
          checked={aiAutoReply}
          onChange={(v) => mutation.mutate({ aiAutoReplyEnabled: v })}
          label={t('notifications.autoReply.label')}
        />
        <p className="text-[12px] text-muted-foreground/60 pl-[42px]">
          {t('notifications.autoReply.hint')}
        </p>
      </div>

      <div className="space-y-2 pt-2">
        <label
          htmlFor="ai-reengage-minutes"
          className="block text-[11px] font-medium uppercase tracking-[0.15em] text-muted-foreground"
        >
          {t('notifications.reengage.label')}
        </label>
        <input
          id="ai-reengage-minutes"
          type="number"
          min={0}
          max={1440}
          defaultValue={aiReengageMinutes}
          onBlur={(e) => {
            const value = parseInt(e.target.value, 10);
            if (
              !Number.isNaN(value) &&
              value >= 0 &&
              value <= 1440 &&
              value !== aiReengageMinutes
            ) {
              mutation.mutate({ aiReengageMinutes: value });
            }
          }}
          className="block w-full max-w-[180px] border border-border bg-transparent px-3 py-2 text-[14px] text-foreground placeholder:text-muted-foreground/40 focus:border-accent focus:outline-none"
        />
        <p className="text-[12px] text-muted-foreground/60">{t('notifications.reengage.hint')}</p>
      </div>

      <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground pt-4">
        {t('notifications.heading')}
      </p>
      <div className="space-y-2">
        <EditorialToggle
          checked={emailOnHandoff}
          onChange={(v) => mutation.mutate({ emailOnHandoff: v })}
          label={t('notifications.handoff.label')}
        />
        <p className="text-[12px] text-muted-foreground/60 pl-[42px]">
          {t('notifications.handoff.hint')}
        </p>
      </div>
      <div className="space-y-2">
        <EditorialToggle
          checked={emailOnBooking}
          onChange={(v) => mutation.mutate({ emailOnBooking: v })}
          label={t('notifications.booking.label')}
        />
        <p className="text-[12px] text-muted-foreground/60 pl-[42px]">
          {t('notifications.booking.hint')}
        </p>
      </div>
    </div>
  );
}
