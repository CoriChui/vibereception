import { useEffect, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { conversationApi, salonApi } from '@/lib/api-client';
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from '@/components/ui/dialog';
import { EditorialSubmitButton, EditorialCancelButton } from '@/components/ui/editorial-sheet';
import { StatusBadge } from '@/components/dashboard/status-badge';
import { MessageBubble } from '@/components/dashboard/message-bubble';
import { ReplyForm } from '@/components/dashboard/reply-form';

export default function ConversationDetailPage() {
  // The route is declared as `conversations/:id` in routes.tsx, so the URL
  // param name is `id`. Alias it locally to `conversationId` for readability
  // — using the wrong name here silently disables the entire query (enabled
  // false) and renders a blank detail page with just a back link.
  const { id: conversationId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const [handoffDialogOpen, setHandoffDialogOpen] = useState(false);
  const [handoffReason, setHandoffReason] = useState('');

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const salonId = salon?.id ?? '';

  const {
    data: conversation,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['conversation', salonId, conversationId],
    queryFn: () => conversationApi.getById(salonId, conversationId!),
    enabled: !!salonId && !!conversationId,
    refetchInterval: 30_000,
  });

  const messages = [...(conversation?.messages ?? [])].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const { mutate: triggerHandoff, isPending: isHandoffPending } = useMutation({
    mutationFn: () =>
      conversationApi.triggerHandoff(salonId, conversationId!, { reason: handoffReason }),
    onSuccess: () => {
      setHandoffDialogOpen(false);
      setHandoffReason('');
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const { mutate: returnToAi, isPending: isReturnPending } = useMutation({
    mutationFn: () => conversationApi.resolve(salonId, conversationId!, { action: 'return_to_ai' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const { mutate: closeConversation, isPending: isClosePending } = useMutation({
    mutationFn: () => conversationApi.resolve(salonId, conversationId!, { action: 'close' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const userName = conversation
    ? (conversation.externalUserName ?? conversation.externalUserId)
    : '—';

  const isHuman = conversation?.assignedTo === 'HUMAN';
  const isAi = conversation?.assignedTo === 'AI';
  const isClosed = conversation?.status === 'CLOSED';
  const isHandoff = conversation?.status === 'HANDOFF';

  const replyEnabled = isHuman && isHandoff && !isClosed;

  return (
    <div className="flex h-full flex-col p-10">
      {/* Back link */}
      <Link
        to="/dashboard/conversations"
        className="group mb-8 inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-3 w-3" strokeWidth={1.5} />
        Conversations
      </Link>

      {/* Editorial header */}
      <header className="space-y-6">
        <h1
          className="font-display text-[44px] font-light leading-[0.9] tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {userName}
        </h1>
        <div className="h-px w-12 bg-accent" />
        {conversation && (
          <div className="flex flex-wrap items-center gap-6">
            <StatusBadge status={conversation.status} />
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="block h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
              />
              <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                {isAi ? 'AI' : 'Staff'}
              </span>
            </div>
            <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
              {conversation.channel}
            </span>
            <span className="text-[11px] font-light italic text-muted-foreground">
              {conversation.externalUserId}
            </span>
          </div>
        )}
      </header>

      {/* Loading / error states */}
      {isLoading && (
        <div className="flex flex-1 items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
        </div>
      )}

      {isError && (
        <div className="flex flex-1 items-center justify-center text-sm text-destructive">
          Failed to load conversation.
        </div>
      )}

      {/* Message thread */}
      {!isLoading && !isError && conversation && (
        <>
          <div className="mt-10 border-t border-border" />
          <ScrollArea className="flex-1 py-6">
            <div className="flex flex-col gap-4">
              {messages.length === 0 && (
                <p
                  className="text-center font-display text-[14px] font-light italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  No messages yet.
                </p>
              )}
              {messages.map((msg) => (
                <MessageBubble key={msg.id} message={msg} tz={salon?.timezone} />
              ))}
              <div ref={messagesEndRef} />
            </div>
          </ScrollArea>

          {/* Action bar */}
          <div className="border-t border-border pt-6">
            {isClosed && (
              <p
                className="text-center font-display text-[13px] font-light italic text-muted-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
              >
                This conversation is closed.
              </p>
            )}

            {!isClosed && isAi && (
              <div className="flex justify-center">
                <EditorialSubmitButton
                  type="button"
                  onClick={() => setHandoffDialogOpen(true)}
                  loading={isHandoffPending}
                >
                  Take over
                </EditorialSubmitButton>
              </div>
            )}

            {!isClosed && isHuman && isHandoff && (
              <div className="flex flex-col gap-8">
                <ReplyForm
                  salonId={salonId}
                  conversationId={conversationId!}
                  disabled={!replyEnabled}
                />
                <div className="flex items-center justify-end gap-8">
                  <EditorialCancelButton
                    type="button"
                    onClick={() => returnToAi()}
                    disabled={isReturnPending || isClosePending}
                  >
                    Return to AI
                  </EditorialCancelButton>
                  <EditorialCancelButton
                    type="button"
                    onClick={() => closeConversation()}
                    disabled={isClosePending || isReturnPending}
                    className="text-destructive hover:text-destructive"
                  >
                    Close conversation
                  </EditorialCancelButton>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Handoff dialog */}
      <Dialog open={handoffDialogOpen} onOpenChange={setHandoffDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Take over conversation</DialogTitle>
            <DialogDescription>
              Provide a reason for taking over this conversation from the AI. The AI will stop
              responding until you return control.
            </DialogDescription>
          </DialogHeader>

          <Textarea
            value={handoffReason}
            onChange={(e) => setHandoffReason(e.target.value)}
            placeholder="e.g. Customer has a complex request requiring human judgement"
            rows={3}
            className="resize-none"
          />

          <DialogFooter className="gap-8 sm:gap-8">
            <DialogClose asChild>
              <EditorialCancelButton disabled={isHandoffPending}>Cancel</EditorialCancelButton>
            </DialogClose>
            <EditorialSubmitButton
              type="button"
              onClick={() => triggerHandoff()}
              disabled={!handoffReason.trim()}
              loading={isHandoffPending}
              loadingText="Taking over"
            >
              Take over
            </EditorialSubmitButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
