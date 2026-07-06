import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EditorialSubmitButton } from '@/components/ui/editorial-sheet';

interface OAuthConnectionCardProps {
  platform: string;
  description: string;
  connected: boolean;
  username?: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
  isLoading: boolean;
  isOptional?: boolean;
  onSkip?: () => void;
}

export function OAuthConnectionCard({
  platform,
  description,
  connected,
  username,
  onConnect,
  onDisconnect,
  isLoading,
  isOptional = false,
  onSkip,
}: OAuthConnectionCardProps) {
  const { t } = useTranslation(['onboarding', 'common']);
  return (
    <div className="border border-border bg-transparent p-5 space-y-6 sm:p-8 sm:space-y-7">
      <div className="space-y-3">
        <h3
          className="font-display text-[22px] font-light leading-tight tracking-[-0.02em] text-foreground sm:text-[26px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {t('oauthCard.connect', { platform })}
        </h3>
        <div className="h-px w-8 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {description}
        </p>
      </div>

      {connected ? (
        <div className="flex items-center justify-between gap-4 pt-2">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="block h-1.5 w-1.5 rounded-full bg-accent" />
            <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
              {username ? t('oauthCard.connectedAs', { username }) : t('oauthCard.connected')}
            </span>
          </div>
          <button
            type="button"
            onClick={onDisconnect}
            disabled={isLoading}
            className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50"
          >
            {isLoading ? (
              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.5} />
            ) : (
              t('common:actions.disconnect')
            )}
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-4 pt-2">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="block h-1.5 w-1.5 rounded-full border border-muted-foreground/40"
            />
            <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
              {t('oauthCard.notConnected')}
            </span>
          </div>
          <div className="flex items-center gap-6">
            {isOptional && onSkip && (
              <button
                type="button"
                onClick={onSkip}
                className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
              >
                {t('oauthCard.skip')}
              </button>
            )}
            <EditorialSubmitButton
              type="button"
              onClick={onConnect}
              loading={isLoading}
              loadingText={t('oauthCard.connecting')}
            >
              {t('oauthCard.connect', { platform })}
            </EditorialSubmitButton>
          </div>
        </div>
      )}
    </div>
  );
}
