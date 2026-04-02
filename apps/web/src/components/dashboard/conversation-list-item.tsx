import { Link } from 'react-router-dom';
import type { Conversation } from '@receptionist/shared';
import { cn } from '@/lib/utils';
import { StatusBadge } from './status-badge';
import { Badge } from '@/components/ui/badge';

interface ConversationListItemProps {
  conversation: Conversation;
}

function formatRelativeTime(dateStr: string): string {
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
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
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

export function ConversationListItem({ conversation }: ConversationListItemProps) {
  const isHandoff = conversation.status === 'HANDOFF';
  const userName = conversation.externalUserName ?? conversation.externalUserId;
  const lastPreview = getLastMessagePreview(conversation);

  return (
    <Link
      to={`/dashboard/conversations/${conversation.id}`}
      className={cn(
        'flex items-start gap-3 border-b px-4 py-3 transition-colors hover:bg-accent/50',
        isHandoff && 'border-l-2 border-l-amber-400',
      )}
    >
      {/* Avatar placeholder */}
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground uppercase">
        {userName.slice(0, 2)}
      </div>

      {/* Main content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">{userName}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {formatRelativeTime(conversation.updatedAt)}
          </span>
        </div>

        {/* Badges row */}
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <StatusBadge status={conversation.status} size="sm" />
          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
            {conversation.channel}
          </Badge>
          {conversation.assignedTo === 'HUMAN' && (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px] text-amber-600 border-amber-400">
              Human
            </Badge>
          )}
        </div>

        {/* Last message preview */}
        {lastPreview && (
          <p className="mt-1 truncate text-xs text-muted-foreground">{lastPreview}</p>
        )}
      </div>
    </Link>
  );
}
