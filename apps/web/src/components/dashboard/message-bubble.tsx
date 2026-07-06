import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { formatClock } from '@/lib/date-utils';
import type { Message } from '@receptionist/shared';

interface MessageBubbleProps {
  message: Message;
  tz?: string;
  needsReview?: boolean;
  reviewReason?: string | null;
}

function getMetadataSentBy(metadata: unknown): string | undefined {
  if (
    metadata !== null &&
    typeof metadata === 'object' &&
    'sentBy' in metadata &&
    typeof (metadata as Record<string, unknown>).sentBy === 'string'
  ) {
    return (metadata as Record<string, unknown>).sentBy as string;
  }
  return undefined;
}

/**
 * Editorial message row.
 *
 * Full-width rows with a small uppercase kicker ("CUSTOMER · HH:MM",
 * "AI · HH:MM", "STAFF · HH:MM"). Assistant/staff rows get a 2px accent
 * left-edge bar to mark authorship. System rows render as centered
 * italic marginalia.
 */
export function MessageBubble({ message, tz, needsReview, reviewReason }: MessageBubbleProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const { role, content, createdAt, metadata } = message;

  if (role === 'SYSTEM') {
    return (
      <div className="flex justify-center py-2">
        <p
          className="font-display text-[12px] font-light italic text-muted-foreground/80"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {content}
        </p>
      </div>
    );
  }

  const isUser = role === 'USER';
  const sentBy = getMetadataSentBy(metadata);
  const kickerRole = isUser
    ? t('messageBubble.customer')
    : sentBy && sentBy !== 'ai'
      ? sentBy === 'staff'
        ? t('messageBubble.staff')
        : sentBy
      : t('messageBubble.ai');
  const clock = formatClock(createdAt, tz);

  return (
    <div
      className={cn(
        'group relative border-t border-border/60 py-4 sm:py-5 pl-3 sm:pl-5 pr-1 first:border-t-0',
        // 2px left-edge accent bar for assistant/staff messages
        !isUser &&
          'before:absolute before:left-0 before:top-0 before:h-full before:w-[2px] before:bg-accent/60 before:content-[""]',
      )}
    >
      <div className="flex items-baseline justify-between gap-2 sm:gap-4">
        <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          {kickerRole}
          <span className="mx-2 text-muted-foreground/40">·</span>
          <span className="tabular-nums">{clock}</span>
          {needsReview && (
            <span
              className="ml-1 inline-flex items-center"
              title={reviewReason ?? t('messageBubble.flagged')}
              aria-label={reviewReason ?? t('messageBubble.flagged')}
            >
              <span className="block h-[6px] w-[6px] rounded-full bg-destructive shadow-[0_0_0_3px_hsl(var(--destructive)/0.18)]" />
            </span>
          )}
        </span>
        <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100 tabular-nums">
          {clock}
        </span>
      </div>
      <p className="mt-1.5 sm:mt-2 whitespace-pre-wrap text-[14px] leading-relaxed text-foreground">
        {content}
      </p>
    </div>
  );
}
