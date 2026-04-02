import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { conversationApi } from '@/lib/api-client';
import { SendHorizonal } from 'lucide-react';

interface ReplyFormProps {
  salonId: string;
  conversationId: string;
  disabled?: boolean;
}

export function ReplyForm({ salonId, conversationId, disabled = false }: ReplyFormProps) {
  const [content, setContent] = useState('');
  const queryClient = useQueryClient();

  const { mutate: sendReply, isPending } = useMutation({
    mutationFn: () =>
      conversationApi.sendReply(salonId, conversationId, { content }),
    onSuccess: () => {
      setContent('');
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || isPending || disabled) return;
    sendReply();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      const trimmed = content.trim();
      if (!trimmed || isPending || disabled) return;
      sendReply();
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex gap-2 items-end">
      <Textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={disabled ? 'Conversation is read-only' : 'Type a reply… (⌘+Enter to send)'}
        disabled={disabled || isPending}
        rows={2}
        className="flex-1 resize-none"
      />
      <Button
        type="submit"
        size="icon"
        disabled={disabled || isPending || !content.trim()}
        aria-label="Send reply"
      >
        <SendHorizonal className="h-4 w-4" />
      </Button>
    </form>
  );
}
