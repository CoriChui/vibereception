import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { Conversation, Message } from '@receptionist/shared';
import { cn } from '@/lib/utils';
import { formatRelativeShort } from '@/lib/date-utils';
import { DateTime } from 'luxon';
import { StatusBadge } from './status-badge';

interface ConversationListItemProps {
  conversation: Conversation;
  /** Salon IANA timezone (e.g. "America/New_York"). Falls back to browser TZ when omitted. */
  tz?: string;
}

function getLastMessagePreview(conversation: Conversation, t: TFunction<'dashboard'>): string {
  if (!conversation.messages || conversation.messages.length === 0) return '';
  const sorted = [...conversation.messages].sort((a: Message, b: Message) => {
    const ta = DateTime.fromISO(b.createdAt).toMillis();
    const tb = DateTime.fromISO(a.createdAt).toMillis();
    return ta - tb;
  });
  const last = sorted[0];
  if (!last) return '';
  return last.role === 'ASSISTANT'
    ? t('conversations.aiPrefix', { content: last.content })
    : last.content;
}

export function ConversationListItem({ conversation, tz }: ConversationListItemProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const isHumanAssigned = conversation.assignedTo === 'HUMAN' && conversation.status !== 'CLOSED';
  const userName = conversation.externalUserName ?? conversation.externalUserId;
  const lastPreview = getLastMessagePreview(conversation, t);

  return (
    <Link
      to={`/dashboard/conversations/${conversation.id}`}
      className={cn(
        'group relative flex items-start gap-4 border-b border-border px-3 sm:px-2 py-4 sm:py-5 min-h-[44px] transition-colors hover:bg-accent/[0.03] focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/40',
        isHumanAssigned && 'border-l border-l-destructive pl-4',
      )}
    >
      {/* Left-edge accent bar reveals on hover — matches staff row */}
      <span
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 h-full w-[2px] origin-center scale-y-0 bg-accent transition-transform duration-200 group-hover:scale-y-100"
      />

      {/* Monogram — hairline ring circle */}
      <div className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-1 ring-border/70 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
        {userName.slice(0, 2)}
      </div>

      {/* Main content */}
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate text-[15px] font-medium text-foreground">{userName}</span>
          <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            {formatRelativeShort(conversation.updatedAt, tz)}
          </span>
        </div>

        {/* Marker row */}
        <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-6 gap-y-2">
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
              {t('conversations.human')}
            </span>
          )}
          {conversation.isSandbox && (
            <span className="inline-flex items-center gap-2.5 text-[9px] font-medium uppercase tracking-[0.22em] text-accent/70">
              <span
                aria-hidden="true"
                className="block h-[6px] w-[6px] rounded-full bg-accent/40"
              />
              {t('conversations.sandbox')}
            </span>
          )}
        </div>

        {/* Last message preview */}
        {lastPreview && <p className="truncate text-[13px] text-muted-foreground">{lastPreview}</p>}
      </div>
    </Link>
  );
}
