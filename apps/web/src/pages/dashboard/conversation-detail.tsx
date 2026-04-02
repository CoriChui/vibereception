import { useEffect, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bot, User } from 'lucide-react';
import { conversationApi, salonApi } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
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
import { StatusBadge } from '@/components/dashboard/status-badge';
import { MessageBubble } from '@/components/dashboard/message-bubble';
import { ReplyForm } from '@/components/dashboard/reply-form';
import { Badge } from '@/components/ui/badge';

export default function ConversationDetailPage() {
  const { conversationId } = useParams<{ conversationId: string }>();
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
    mutationFn: () =>
      conversationApi.resolve(salonId, conversationId!, { action: 'return_to_ai' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const { mutate: closeConversation, isPending: isClosePending } = useMutation({
    mutationFn: () =>
      conversationApi.resolve(salonId, conversationId!, { action: 'close' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const userName = conversation
    ? (conversation.externalUserName ?? conversation.externalUserId)
    : '…';

  const isHuman = conversation?.assignedTo === 'HUMAN';
  const isAi = conversation?.assignedTo === 'AI';
  const isClosed = conversation?.status === 'CLOSED';
  const isHandoff = conversation?.status === 'HANDOFF';

  const replyEnabled = isHuman && isHandoff && !isClosed;

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <Button variant="ghost" size="icon" asChild>
          <Link to="/dashboard/conversations" aria-label="Back to conversations">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-semibold">{userName}</span>
            {conversation && (
              <>
                <StatusBadge status={conversation.status} size="sm" />
                <Badge
                  variant="outline"
                  className="flex items-center gap-1 px-1.5 py-0 text-[10px]"
                >
                  {isAi ? (
                    <>
                      <Bot className="h-3 w-3" />
                      AI
                    </>
                  ) : (
                    <>
                      <User className="h-3 w-3" />
                      Staff
                    </>
                  )}
                </Badge>
              </>
            )}
          </div>
          {conversation && (
            <p className="text-[11px] text-muted-foreground">
              {conversation.channel} · {conversation.externalUserId}
            </p>
          )}
        </div>
      </div>

      {/* Loading / error states */}
      {isLoading && (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          Loading conversation…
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
          <ScrollArea className="flex-1 px-4 py-3">
            <div className="flex flex-col gap-3">
              {messages.length === 0 && (
                <p className="text-center text-sm text-muted-foreground">No messages yet.</p>
              )}
              {messages.map((msg) => (
                <MessageBubble key={msg.id} message={msg} />
              ))}
              <div ref={messagesEndRef} />
            </div>
          </ScrollArea>

          {/* Action bar */}
          <div className="border-t px-4 py-3">
            {isClosed && (
              <p className="text-center text-sm text-muted-foreground">
                This conversation is closed.
              </p>
            )}

            {!isClosed && isAi && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  onClick={() => setHandoffDialogOpen(true)}
                  disabled={isHandoffPending}
                >
                  Take Over
                </Button>
              </div>
            )}

            {!isClosed && isHuman && isHandoff && (
              <div className="flex flex-col gap-3">
                <ReplyForm
                  salonId={salonId}
                  conversationId={conversationId!}
                  disabled={!replyEnabled}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => returnToAi()}
                    disabled={isReturnPending || isClosePending}
                  >
                    Return to AI
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => closeConversation()}
                    disabled={isClosePending || isReturnPending}
                  >
                    Close Conversation
                  </Button>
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

          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={isHandoffPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              onClick={() => triggerHandoff()}
              disabled={!handoffReason.trim() || isHandoffPending}
            >
              {isHandoffPending ? 'Taking over…' : 'Take Over'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
