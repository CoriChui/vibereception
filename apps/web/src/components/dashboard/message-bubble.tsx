import { cn } from '@/lib/utils';
import type { Message } from '@receptionist/shared';

interface MessageBubbleProps {
  message: Message;
  tz?: string;
}

function formatTime(dateStr: string, tz?: string): string {
  return new Date(dateStr).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    ...(tz && { timeZone: tz }),
  });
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

export function MessageBubble({ message, tz }: MessageBubbleProps) {
  const { role, content, createdAt, metadata } = message;

  if (role === 'SYSTEM') {
    return (
      <div className="flex justify-center py-1">
        <p className="text-[11px] italic text-muted-foreground">{content}</p>
      </div>
    );
  }

  const isUser = role === 'USER';
  const sentBy = getMetadataSentBy(metadata);
  const roleLabel = isUser ? 'User' : sentBy === 'staff' ? 'Staff' : 'AI';

  return (
    <div className={cn('flex flex-col gap-0.5', isUser ? 'items-start' : 'items-end')}>
      <span className="px-1 text-[10px] font-medium text-muted-foreground">{roleLabel}</span>
      <div
        className={cn(
          'max-w-[75%] rounded-2xl px-3.5 py-2 text-sm',
          isUser
            ? 'bg-muted text-foreground rounded-tl-sm'
            : 'bg-primary text-primary-foreground rounded-tr-sm',
        )}
      >
        {content}
      </div>
      <span className="px-1 text-[10px] text-muted-foreground">{formatTime(createdAt, tz)}</span>
    </div>
  );
}
