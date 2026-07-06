import { useMutation } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { billingApi } from '@/lib/api-client';
import { useSubscription } from '@/lib/hooks/use-subscription';

/**
 * UpgradeGate — renders children normally for paid users. For free users,
 * replaces the content with an editorial upgrade prompt. The gated content
 * is never rendered (no DOM, no queries, no side effects).
 *
 * Usage:
 *   <UpgradeGate feature="AI auto-reply">
 *     <ExpensiveComponent />
 *   </UpgradeGate>
 */
export function UpgradeGate({ children, feature }: { children: React.ReactNode; feature: string }) {
  const { isPaid } = useSubscription();

  if (isPaid) return <>{children}</>;

  return <UpgradePrompt feature={feature} />;
}

/**
 * Inline upgrade banner — smaller, fits inside a page section.
 * Use when you want to show the page but lock one section.
 */
export function UpgradeBanner({ feature }: { feature: string }) {
  const { isPaid } = useSubscription();
  if (isPaid) return null;
  return <UpgradePrompt feature={feature} compact />;
}

function UpgradePrompt({ feature, compact }: { feature: string; compact?: boolean }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const checkoutMutation = useMutation({
    mutationFn: () => billingApi.createCheckoutSession(),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
  });

  if (compact) {
    return (
      <div className="flex items-center gap-4 border border-border bg-accent/[0.03] px-4 py-3 sm:px-6">
        <div className="flex-1 min-w-0">
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            <Trans
              t={t}
              i18nKey="upgrade.compact"
              values={{ feature }}
              components={{ strong: <span className="font-medium text-foreground" /> }}
            />
          </p>
        </div>
        <button
          type="button"
          onClick={() => checkoutMutation.mutate()}
          disabled={checkoutMutation.isPending}
          className="shrink-0 bg-accent px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.15em] text-background transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {checkoutMutation.isPending ? (
            <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
          ) : (
            t('upgrade.startTrialShort')
          )}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-16 sm:py-24 px-4">
      <p className="mb-3 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
        {t('upgrade.proFeature')}
      </p>
      <h2
        className="mb-3 text-center font-display text-[28px] font-light italic leading-tight text-foreground sm:text-[36px]"
        style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
      >
        {feature}
      </h2>
      <div className="mb-6 h-px w-12 bg-accent" />
      <p className="mb-8 max-w-[400px] text-center text-[13px] leading-relaxed text-muted-foreground">
        {t('upgrade.unlockBody', { feature })}
      </p>
      <button
        type="button"
        onClick={() => checkoutMutation.mutate()}
        disabled={checkoutMutation.isPending}
        className="bg-accent px-8 py-3 text-[11px] font-semibold uppercase tracking-[0.15em] text-background transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {checkoutMutation.isPending ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
        ) : (
          t('upgrade.startTrial')
        )}
      </button>
      <p className="mt-3 text-[11px] italic text-muted-foreground/60">
        {t('upgrade.cardRequired')}
      </p>
    </div>
  );
}
