import { CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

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
  return (
    <div className="rounded-lg border border-border bg-card p-6 space-y-4">
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-foreground">Connect {platform}</h3>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>

      {connected ? (
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-green-500 shrink-0" />
            <span className="text-sm font-medium text-foreground">
              {username ? `Connected as @${username}` : 'Connected'}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={onDisconnect}
            disabled={isLoading}
            className="text-destructive hover:text-destructive"
          >
            {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Disconnect'}
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <Button onClick={onConnect} disabled={isLoading} className="gap-2">
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Connecting…
              </>
            ) : (
              `Connect ${platform}`
            )}
          </Button>
          {isOptional && onSkip && (
            <button
              type="button"
              onClick={onSkip}
              className="text-sm text-muted-foreground underline-offset-4 hover:underline"
            >
              Skip for now
            </button>
          )}
        </div>
      )}
    </div>
  );
}
