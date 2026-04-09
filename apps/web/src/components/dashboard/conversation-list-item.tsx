import { Link } from 'react-router-dom';
import type { Conversation } from '@receptionist/shared';
import { cn } from '@/lib/utils';
import { StatusBadge } from './status-badge';

interface ConversationListItemProps {
  conversation: Conversation;
  /** Salon IANA timezone (e.g. "America/New_York"). Falls back to browser TZ when omitted. */
  tz?: string;
}

function formatRelativeTime(dateStr: string, tz?: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);

  if (diffSec < 60) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHr < 24) return `${diffHr}h ago`;
  if (diffDay < 7) return `${diffDay}d ago`;
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(tz && { timeZone: tz }),
  });
}

function getLastMessagePreview(conversation: Conversation): string {
  if (!conversation.messages || conversation.messages.length === 0) return '';
  const sorted = [...conversation.messages].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const last = sorted[0];
  if (!last) return '';
  const prefix = last.role === 'ASSISTANT' ? 'AI: ' : last.role === 'USER' ? '' : '';
  return prefix + last.content;
}

export function ConversationListItem({ conversation, tz }: ConversationListItemProps) {
  const isHandoff = conversation.status === 'HANDOFF';
  const userName = conversation.externalUserName ?? conversation.externalUserId;
  const lastPreview = getLastMessagePreview(conversation);

  return (
    <Link
      to={`/dashboard/conversations/${conversation.id}`}
      className={cn(
        'flex items-start gap-4 border-b border-border px-2 py-5 transition-colors hover:bg-muted/40',
        isHandoff && 'border-l border-l-destructive pl-4',
      )}
    >
      {/* Monogram — hairline ring circle */}
      <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ring-1 ring-border/70 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
        {userName.slice(0, 2)}
      </div>

      {/* Main content */}
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate text-[15px] font-medium text-foreground">{userName}</span>
          <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            {formatRelativeTime(conversation.updatedAt, tz)}
          </span>
        </div>

        {/* Marker row */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <StatusBadge status={conversation.status} size="sm" />
          <span className="inline-flex items-center gap-2.5 text-[9px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
            <span
              aria-hidden="true"
              className="block h-[6px] w-[6px] rounded-full border border-muted-foreground/40"
            />
            {conversation.channel}
          </span>
          {conversation.assignedTo === 'HUMAN' && (
            <span className="inline-flex items-center gap-2.5 text-[9px] font-medium uppercase tracking-[0.22em] text-foreground">
              <span
                aria-hidden="true"
                className="block h-[6px] w-[6px] rounded-full border border-destructive"
              />
              Human
            </span>
          )}
          {conversation.isSandbox && (
            <span className="inline-flex items-center gap-2.5 text-[9px] font-medium uppercase tracking-[0.22em] text-accent/70">
              <span
                aria-hidden="true"
                className="block h-[6px] w-[6px] rounded-full bg-accent/40"
              />
              Sandbox
            </span>
          )}
        </div>

        {/* Last message preview */}
        {lastPreview && <p className="truncate text-[13px] text-muted-foreground">{lastPreview}</p>}
      </div>
    </Link>
  );
}
