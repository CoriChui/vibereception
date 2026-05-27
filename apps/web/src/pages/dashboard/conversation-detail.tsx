import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useMobileTitle } from '@/layouts/dashboard-layout';
import { DateTime } from 'luxon';
import { bookingApi, conversationApi, salonApi, type BookingRecord } from '@/lib/api-client';
import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialSheetFooter,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialField,
  EditorialTextarea,
} from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import { StatusBadge } from '@/components/dashboard/status-badge';
import { MessageBubble } from '@/components/dashboard/message-bubble';
import {
  TimelineMarker,
  extractToolCalls,
  toolCallSegments,
} from '@/components/dashboard/timeline-marker';
import { ReplyForm } from '@/components/dashboard/reply-form';
import { formatTime, formatDateLong, formatTimelineMoment } from '@/lib/date-utils';
import { cn } from '@/lib/utils';
import type { Message } from '@receptionist/shared';

type ConfirmAction = 'close' | 'return' | null;

export default function ConversationDetailPage() {
  // The route is declared as `conversations/:id` in routes.tsx, so the URL
  // param name is `id`. Alias it locally to `conversationId` for readability
  // — using the wrong name here silently disables the entire query (enabled
  // false) and renders a blank detail page with just a back link.
  const { id: conversationId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [handoffSheetOpen, setHandoffSheetOpen] = useState(false);
  const [handoffReason, setHandoffReason] = useState('');
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const salonId = salon?.id ?? '';
  const salonTz = salon?.timezone;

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

  const messages: Message[] = useMemo(
    () =>
      [...(conversation?.messages ?? [])].sort(
        (a, b) =>
          DateTime.fromISO(a.createdAt).toMillis() - DateTime.fromISO(b.createdAt).toMillis(),
      ),
    [conversation?.messages],
  );

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  // Bookings tied to this conversation (filtered client-side by matching
  // customer name / phone / email — see listByConversation helper).
  const { data: bookings = [] } = useQuery({
    queryKey: [
      'conversation-bookings',
      conversation?.externalUserName,
      conversation?.externalUserId,
    ],
    queryFn: () =>
      bookingApi.listByConversation({
        externalUserName: conversation?.externalUserName ?? null,
        externalUserId: conversation?.externalUserId ?? null,
      }),
    enabled: !!conversation,
  });

  const { mutate: triggerHandoff, isPending: isHandoffPending } = useMutation({
    mutationFn: () =>
      conversationApi.triggerHandoff(salonId, conversationId!, { reason: handoffReason }),
    onSuccess: () => {
      setHandoffSheetOpen(false);
      setHandoffReason('');
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: () => {
      toast({ message: "Couldn't hand off. Try again." });
    },
  });

  const { mutate: returnToAi, isPending: isReturnPending } = useMutation({
    mutationFn: () => conversationApi.resolve(salonId, conversationId!, { action: 'return_to_ai' }),
    onSuccess: () => {
      setConfirmAction(null);
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: () => {
      toast({ message: "Couldn't return to AI. Try again." });
    },
  });

  const { mutate: closeConversation, isPending: isClosePending } = useMutation({
    mutationFn: () => conversationApi.resolve(salonId, conversationId!, { action: 'close' }),
    onSuccess: () => {
      setConfirmAction(null);
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: () => {
      toast({ message: "Couldn't close conversation. Try again." });
    },
  });

  const takeOverMutation = useMutation({
    mutationFn: () => conversationApi.takeOver(salonId, conversationId!),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const handBackMutation = useMutation({
    mutationFn: () => conversationApi.handBackToAi(salonId, conversationId!),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', salonId, conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const userName = conversation
    ? (conversation.externalUserName ?? conversation.externalUserId)
    : '—';

  useMobileTitle(conversation ? userName : null);

  const isHuman = conversation?.assignedTo === 'HUMAN';
  const isAi = conversation?.assignedTo === 'AI';
  const isClosed = conversation?.status === 'CLOSED';
  const isHandoff = conversation?.status === 'HANDOFF';

  const replyEnabled = isHuman && isHandoff && !isClosed;

  return (
    <div className="flex h-full flex-col overflow-hidden p-4 pb-16 sm:p-6 md:p-10 lg:pb-10">
      <header className="hidden space-y-4 md:space-y-6 lg:block">
        <div className="flex items-start justify-between gap-6">
          <h1
            className="font-display text-[36px] md:text-[44px] font-light leading-[0.9] tracking-[-0.02em] text-foreground"
            style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
          >
            {userName}
          </h1>
          {conversation && (
            <div className="pt-2">
              {conversation.assignedTo === 'AI' ? (
                <button
                  type="button"
                  onClick={() => takeOverMutation.mutate()}
                  disabled={takeOverMutation.isPending}
                  className="text-[10px] uppercase tracking-[0.2em] text-accent hover:underline disabled:opacity-50"
                >
                  {takeOverMutation.isPending ? 'Taking over…' : 'Take over →'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handBackMutation.mutate()}
                  disabled={handBackMutation.isPending}
                  className="text-[10px] uppercase tracking-[0.2em] text-accent hover:underline disabled:opacity-50"
                >
                  {handBackMutation.isPending ? 'Handing back…' : 'Hand back to AI →'}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="h-px w-12 bg-accent" />
      </header>

      {conversation && (
        <div className="flex flex-wrap items-center gap-3 sm:gap-4 md:gap-6 lg:hidden">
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
          <div className="ml-auto">
            {conversation.assignedTo === 'AI' ? (
              <button
                type="button"
                onClick={() => takeOverMutation.mutate()}
                disabled={takeOverMutation.isPending}
                className="text-[10px] uppercase tracking-[0.2em] text-accent hover:underline disabled:opacity-50"
              >
                {takeOverMutation.isPending ? 'Taking over…' : 'Take over →'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handBackMutation.mutate()}
                disabled={handBackMutation.isPending}
                className="text-[10px] uppercase tracking-[0.2em] text-accent hover:underline disabled:opacity-50"
              >
                {handBackMutation.isPending ? 'Handing back…' : 'Hand back to AI →'}
              </button>
            )}
          </div>
        </div>
      )}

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
          {bookings.length > 0 && (
            <div className="mt-10 space-y-4">
              <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                Bookings from this conversation
              </p>
              <div className="border border-border">
                {bookings.map((b, idx) => (
                  <BookingContextRow
                    key={b.id}
                    booking={b}
                    tz={salonTz}
                    first={idx === 0}
                    onClick={() => navigate(`/dashboard/bookings?id=${b.id}`)}
                  />
                ))}
              </div>
            </div>
          )}
          <div className="mt-10 border-t border-border" />
          <div className="flex-1 min-h-0 overflow-y-auto py-2">
            <div className="flex flex-col">
              {messages.length === 0 && (
                <p
                  className="py-10 text-center font-display text-[14px] font-light italic text-muted-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                >
                  No messages yet.
                </p>
              )}
              {messages.map((msg) => (
                <MessageWithMarkers key={msg.id} message={msg} tz={salonTz} />
              ))}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Action bar */}
          <div className="border-t border-border pt-4 sm:pt-6">
            {isClosed && (
              <p
                className="text-center font-display text-[13px] font-light italic text-muted-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
              >
                This conversation is closed.
              </p>
            )}

            {!isClosed && isAi && (
              <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-border bg-background/95 px-4 py-3 backdrop-blur-sm lg:static lg:flex lg:justify-center lg:border-t-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none">
                <EditorialSubmitButton
                  type="button"
                  onClick={() => setHandoffSheetOpen(true)}
                  loading={isHandoffPending}
                  className="w-full lg:w-auto"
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
                    onClick={() => setConfirmAction('return')}
                    disabled={isReturnPending || isClosePending}
                  >
                    Return to AI
                  </EditorialCancelButton>
                  <EditorialCancelButton
                    type="button"
                    onClick={() => setConfirmAction('close')}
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

      {/* Handoff editorial sheet */}
      <EditorialSheet open={handoffSheetOpen} onOpenChange={setHandoffSheetOpen}>
        <EditorialSheetContent
          title="Take over"
          subtitle="Reason shown on the timeline — the AI will stop responding until you return control."
        >
          <EditorialSheetBody>
            <EditorialField label="Reason" htmlFor="handoff-reason">
              <EditorialTextarea
                id="handoff-reason"
                value={handoffReason}
                onChange={(e) => setHandoffReason(e.target.value)}
                placeholder="e.g. Customer has a complex request requiring human judgement"
                rows={4}
              />
            </EditorialField>
          </EditorialSheetBody>
          <EditorialSheetFooter>
            <div className="flex-1" />
            <EditorialCancelButton
              type="button"
              onClick={() => setHandoffSheetOpen(false)}
              disabled={isHandoffPending}
            >
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => triggerHandoff()}
              disabled={!handoffReason.trim() || isHandoffPending}
              loading={isHandoffPending}
              loadingText="Taking over"
            >
              Take over
            </EditorialSubmitButton>
          </EditorialSheetFooter>
        </EditorialSheetContent>
      </EditorialSheet>

      {/* Confirm close / return-to-AI editorial sheet */}
      <EditorialSheet
        open={confirmAction !== null}
        onOpenChange={(open) => !open && setConfirmAction(null)}
      >
        <EditorialSheetContent
          title={confirmAction === 'close' ? 'Close conversation?' : 'Return to AI?'}
          subtitle={
            confirmAction === 'close'
              ? 'The customer cannot reach you through this thread after it closes.'
              : 'The AI will resume responding on your behalf from the next message.'
          }
        >
          <EditorialSheetBody>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {confirmAction === 'close'
                ? 'Use this when the issue is resolved — closed conversations are read-only and surface in the Closed filter.'
                : 'Use this when you want the AI to handle follow-ups again. Your reply history stays visible to the customer.'}
            </p>
          </EditorialSheetBody>
          <EditorialSheetFooter>
            <div className="flex-1" />
            <EditorialCancelButton
              type="button"
              onClick={() => setConfirmAction(null)}
              disabled={isClosePending || isReturnPending}
            >
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => (confirmAction === 'close' ? closeConversation() : returnToAi())}
              loading={confirmAction === 'close' ? isClosePending : isReturnPending}
              loadingText={confirmAction === 'close' ? 'Closing' : 'Returning'}
              className={cn(
                confirmAction === 'close' &&
                  'bg-destructive text-destructive-foreground hover:bg-destructive/90',
              )}
            >
              {confirmAction === 'close' ? 'Confirm close' : 'Confirm return to AI'}
            </EditorialSubmitButton>
          </EditorialSheetFooter>
        </EditorialSheetContent>
      </EditorialSheet>
    </div>
  );
}

// ─── Message + inline tool-call markers ────────────────────────────────

function MessageWithMarkers({ message, tz }: { message: Message; tz?: string }) {
  const calls = message.role === 'ASSISTANT' ? extractToolCalls(message.metadata) : [];
  const markers = calls
    .map((c) =>
      toolCallSegments(c, {
        formatMoment: (iso) => formatTimelineMoment(iso, tz),
      }),
    )
    .filter((segs): segs is string[] => segs !== null && segs.length > 0);

  return (
    <>
      {markers.map((segs, idx) => (
        <TimelineMarker key={`marker-${message.id}-${idx}`} segments={segs} />
      ))}
      <MessageBubble
        message={message}
        tz={tz}
        needsReview={message.needsReview}
        reviewReason={message.reviewReason}
      />
    </>
  );
}

// ─── Booking context row ───────────────────────────────────────────────

function BookingContextRow({
  booking,
  tz,
  first,
  onClick,
}: {
  booking: BookingRecord;
  tz?: string;
  first: boolean;
  onClick: () => void;
}) {
  const effectiveTz = tz ?? 'UTC';
  const dateLabel = formatDateLong(booking.startTime, effectiveTz);
  const timeLabel = formatTime(booking.startTime, effectiveTz);

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group relative flex w-full flex-col items-stretch gap-3 bg-background px-8 py-5 text-left transition-colors focus:outline-none focus-visible:bg-accent/[0.03]',
        !first && 'border-t border-border',
        'hover:bg-accent/[0.03]',
      )}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 h-full w-[2px] origin-center scale-y-0 bg-accent transition-transform duration-200 group-hover:scale-y-100"
      />
      <div className="flex flex-col sm:flex-row items-baseline justify-between gap-3 sm:gap-4 md:gap-6">
        <span
          className="font-display text-[20px] font-light italic leading-[1.15] text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 330" }}
        >
          {booking.serviceName}
        </span>
        <BookingStatusChip status={booking.status} />
      </div>
      <div className="h-px w-8 bg-accent/60" />
      <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 md:gap-x-6 gap-y-2 text-[12px] text-muted-foreground">
        <span className="tabular-nums">{dateLabel}</span>
        <span className="text-muted-foreground/40">·</span>
        <span className="tabular-nums">{timeLabel}</span>
        {booking.staffMemberName && (
          <>
            <span className="text-muted-foreground/40">·</span>
            <span className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.22em]">
              <span
                aria-hidden
                className="block h-[6px] w-[6px] rounded-full border border-muted-foreground/40"
              />
              {booking.staffMemberName}
            </span>
          </>
        )}
      </div>
    </button>
  );
}

// Inline status chip for bookings — StatusBadge is keyed to conversation
// statuses only, so we render a tiny editorial dot + label directly
// instead of extending the badge component.
function BookingStatusChip({ status }: { status: BookingRecord['status'] }) {
  const label = status.replace(/_/g, ' ').toLowerCase();
  const dot =
    status === 'CONFIRMED' || status === 'PENDING'
      ? 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]'
      : status === 'CANCELLED' || status === 'NO_SHOW'
        ? 'border border-destructive'
        : 'border border-muted-foreground/40';
  return (
    <span className="inline-flex items-center gap-2.5 text-[9px] font-medium uppercase tracking-[0.22em] text-foreground">
      <span aria-hidden="true" className={cn('block h-[6px] w-[6px] rounded-full', dot)} />
      {label}
    </span>
  );
}
