import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EditorialTextarea, EditorialSubmitButton } from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import { conversationApi } from '@/lib/api-client';

interface ReplyFormProps {
  salonId: string;
  conversationId: string;
  disabled?: boolean;
}

export function ReplyForm({ salonId, conversationId, disabled = false }: ReplyFormProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const [content, setContent] = useState('');
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { mutate: sendReply, isPending } = useMutation({
    mutationFn: () => conversationApi.sendReply(salonId, conversationId, { content }),
    onSuccess: () => {
      setContent('');
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
    },
    onError: () => {
      toast({ message: t('replyForm.sendError') });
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

  const isDisabled = disabled || isPending || !content.trim();

  return (
    <form onSubmit={handleSubmit} className="space-y-4 sm:space-y-6">
      <div className="editorial-field">
        <label
          htmlFor="reply-content"
          className="block text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground"
        >
          {t('replyForm.label')}
        </label>
        <div className="mt-3 sm:mt-4">
          <EditorialTextarea
            id="reply-content"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              disabled ? t('replyForm.placeholderDisabled') : t('replyForm.placeholderActive')
            }
            disabled={disabled || isPending}
            rows={3}
          />
        </div>
      </div>
      <div className="flex items-center justify-end">
        <EditorialSubmitButton type="submit" loading={isPending} disabled={isDisabled}>
          {t('replyForm.submit')}
        </EditorialSubmitButton>
      </div>
    </form>
  );
}
