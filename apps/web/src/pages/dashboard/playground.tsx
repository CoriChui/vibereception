import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Sparkles } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import {
  EditorialCancelButton,
  EditorialSubmitButton,
  EditorialTextarea,
} from '@/components/ui/editorial-sheet';
import { playgroundApi, type PlaygroundMessage } from '@/lib/api-client';
import { cn } from '@/lib/utils';

/*
 * Playground — the in-app "Try your AI" sandbox.
 *
 * Lets the salon owner (and, critically, Meta app reviewers during app
 * review) exercise the full AI + booking pipeline by typing a message
 * directly into the dashboard. Everything created here is flagged
 * `isSandbox: true` on the backend and excluded from the real dashboard
 * metrics, conversation list, bookings calendar, and customers list.
 *
 * The AI response is real — same Claude Sonnet 4 call, same tool use,
 * same salon context — the only difference from production is that the
 * outbound Instagram DM is skipped (there's no real thread to deliver
 * to) and the assistant text is returned synchronously so the chat
 * renders inline.
 */

const SUGGESTED_PROMPTS = [
  'Hi, do you have availability for a haircut tomorrow at 3pm?',
  'What are your prices?',
  'Are you open on Sunday?',
  'I need to cancel my 3pm appointment, can you help?',
] as const;

export default function PlaygroundPage() {
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<PlaygroundMessage[]>([]);
  // Tracks whether the most recent turn triggered a handoff, so the UI
  // can render a visible badge below the AI reply. Reset on each new send.
  const [handedOff, setHandedOff] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [pendingBubbles, setPendingBubbles] = useState<string[]>([]);
  const streamingRef = useRef('');
  const threadEndRef = useRef<HTMLDivElement>(null);

  const { data: historyData, isLoading: isLoadingHistory } = useQuery({
    queryKey: ['playground', 'history'],
    queryFn: () => playgroundApi.history(),
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnMount: 'always',
  });

  const isSendingRef = useRef(false);
  isSendingRef.current = isSending;
  useEffect(() => {
    if (isSendingRef.current) return;
    if (historyData?.messages?.length) {
      setMessages(historyData.messages);
    }
  }, [historyData]);

  const resetMutation = useMutation({
    mutationFn: () => playgroundApi.reset(),
    onSuccess: () => {
      setMessages([]);
      setHandedOff(false);
      setStreamingText(null);
      setInput('');
      void queryClient.invalidateQueries({ queryKey: ['playground', 'history'] });
      // Real conversations/bookings/customers lists aren't affected (they
      // filter out sandbox rows already), but invalidate them anyway in
      // case something downstream read from the sandbox by accident.
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
  });

  const isResetting = resetMutation.isPending;

  // Auto-scroll to bottom on new messages and periodically while streaming
  // (not on every token — that causes jittery scrolling)
  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);
  useEffect(() => {
    if (streamingText === null) return;
    const id = setInterval(() => {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 400);
    return () => clearInterval(id);
  }, [streamingText !== null]);

  const hasConversation =
    messages.length > 0 || streamingText !== null || (historyData?.messages?.length ?? 0) > 0;

  const visibleMessages = useMemo(
    () =>
      messages.filter(
        (m) => (m.role === 'USER' || m.role === 'ASSISTANT') && m.content.trim() !== '',
      ),
    [messages],
  );

  async function handleSend() {
    const trimmed = input.trim();
    if (!trimmed || isSending) return;

    setIsSending(true);
    setInput('');
    setHandedOff(false);

    // Optimistic: show user message immediately
    const optimisticUserMsg: PlaygroundMessage = {
      id: `optimistic_${Date.now()}`,
      role: 'USER',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    streamingRef.current = '';
    setStreamingText('');
    setPendingBubbles([]);

    try {
      for await (const event of playgroundApi.sendStream(trimmed)) {
        if (event.type === 'text_delta' && event.text) {
          streamingRef.current += event.text;
          setStreamingText(streamingRef.current);
        } else if (event.type === 'tool_call') {
          const snap = streamingRef.current;
          if (snap?.trim()) {
            setPendingBubbles((b) => {
              return [...b, snap];
            });
          }
          streamingRef.current = '';
          setStreamingText('');
        } else if (event.type === 'done') {
          setPendingBubbles([]);
          setMessages(event.messages ?? []);
          setHandedOff(event.handedOff ?? false);
          setStreamingText(null);
        } else if (event.type === 'error') {
          setPendingBubbles([]);
          setStreamingText(null);
        }
      }
    } catch {
      setPendingBubbles([]);
      setStreamingText(null);
    } finally {
      setIsSending(false);
    }
  }

  function handleSuggestedPrompt(prompt: string) {
    if (isSending) return;
    setInput('');
    setIsSending(true);
    setHandedOff(false);
    const optimisticUserMsg: PlaygroundMessage = {
      id: `optimistic_${Date.now()}`,
      role: 'USER',
      content: prompt,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    streamingRef.current = '';
    setStreamingText('');
    setPendingBubbles([]);

    (async () => {
      try {
        for await (const event of playgroundApi.sendStream(prompt)) {
          if (event.type === 'text_delta' && event.text) {
            streamingRef.current += event.text;
            setStreamingText(streamingRef.current);
          } else if (event.type === 'tool_call') {
            const snap = streamingRef.current;
            if (snap?.trim()) {
              setPendingBubbles((b) => {
                return [...b, snap];
              });
            }
            streamingRef.current = '';
            setStreamingText('');
          } else if (event.type === 'done') {
            setPendingBubbles([]);
            setMessages(event.messages ?? []);
            setHandedOff(event.handedOff ?? false);
            setStreamingText(null);
          } else if (event.type === 'error') {
            setPendingBubbles([]);
            setStreamingText(null);
          }
        }
      } catch {
        setPendingBubbles([]);
        setStreamingText(null);
      } finally {
        setIsSending(false);
      }
    })();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Enter submits, Shift+Enter inserts a newline
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  return (
    <div className="flex flex-col h-full max-w-4xl">
      <div className="shrink-0 p-4 sm:p-6 md:p-10 pb-4 sm:pb-6">
        <PageHeader
          title="Playground"
          description="Try your AI with realistic customer messages. Nothing here affects your real metrics, bookings, or customers — it's a safe space to preview how VibeReception will reply when a customer DMs your Instagram."
        />
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 md:p-10 pt-4 sm:pt-6 space-y-6 sm:space-y-8 md:space-y-10">
        {/* Loading skeleton — shown while history query is in flight */}
        {isLoadingHistory && (
          <div className="space-y-6 border-t border-border pt-8 animate-pulse">
            {[...Array(6)].map((_, i) => (
              <div
                key={i}
                className={cn(
                  'flex items-start gap-4',
                  i % 2 === 0 ? 'flex-row-reverse' : 'flex-row',
                )}
              >
                <div className="mt-2 h-3 w-6 rounded bg-muted-foreground/10" />
                <div
                  className={cn(
                    'max-w-[60%] space-y-2 border px-5 py-4',
                    i % 2 === 0 ? 'border-border' : 'border-accent/20 bg-accent/[0.02]',
                  )}
                >
                  <div className="h-3 w-48 rounded bg-muted-foreground/10" />
                  <div className="h-3 w-32 rounded bg-muted-foreground/10" />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Suggested prompts — only when not loading and no conversation */}
        {!isLoadingHistory && !hasConversation && (
          <div className="space-y-4">
            <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
              Suggested prompts
            </p>
            <div className="grid grid-cols-1 gap-px bg-border sm:grid-cols-2">
              {SUGGESTED_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => handleSuggestedPrompt(prompt)}
                  disabled={isSending}
                  className={cn(
                    'group flex items-start gap-3 bg-background p-5 text-left transition-colors',
                    'hover:bg-accent/[0.04] disabled:cursor-not-allowed disabled:opacity-50',
                  )}
                >
                  <Sparkles
                    className="mt-[3px] h-3 w-3 shrink-0 text-accent/60 transition-colors group-hover:text-accent"
                    strokeWidth={1.5}
                  />
                  <span className="text-[13px] leading-snug text-muted-foreground group-hover:text-foreground">
                    {prompt}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Conversation thread */}
        {hasConversation && (
          <div className="space-y-6 border-t border-border pt-8">
            {visibleMessages.map((msg) => (
              <MessageBubble key={msg.id} message={msg} />
            ))}
            {/* Handoff notice — shown after the AI reply when the AI chose to
              escalate this turn to a human via escalate_to_human. In real
              Instagram this state triggers an outbound holding DM + email
              to the salon owner; in Playground both are suppressed so the
              salon owner can preview the handoff UX without triggering
              real side effects. */}
            {handedOff && !isSending && (
              <div className="flex items-start gap-4 pl-[34px]">
                <div className="flex flex-col gap-1 border-l-2 border-accent/40 pl-4">
                  <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-accent">
                    Handoff triggered
                  </p>
                  <p className="text-[12px] leading-relaxed text-muted-foreground">
                    The AI decided this conversation needs a human — in production, a holding
                    message would go out to the customer and you'd get a notification email. In
                    Playground these side effects are suppressed.
                  </p>
                </div>
              </div>
            )}
            {pendingBubbles.map((text, i) => (
              <div key={`pb-${i}`} className="flex items-start gap-4">
                <span className="mt-2 text-[10px] font-medium uppercase tracking-[0.25em] text-accent">
                  AI
                </span>
                <div className="max-w-[80%] whitespace-pre-wrap break-words border px-5 py-4 text-[14px] leading-relaxed border-accent/20 bg-accent/[0.04] text-foreground">
                  {renderMessageContent(text)}
                </div>
              </div>
            ))}
            {streamingText !== null && (
              <div className="flex items-start gap-4 animate-in fade-in duration-300">
                <span className="mt-2 text-[10px] font-medium uppercase tracking-[0.25em] text-accent">
                  AI
                </span>
                <div
                  className={cn(
                    'max-w-[80%] whitespace-pre-wrap break-words border px-5 py-4 text-[14px] leading-relaxed',
                    'border-accent/20 bg-accent/[0.04] text-foreground',
                  )}
                >
                  {streamingText ? (
                    <>
                      {renderMessageContent(streamingText)}
                      <span className="inline-block w-[2px] h-[1em] ml-0.5 align-middle bg-accent/50 animate-pulse" />
                    </>
                  ) : (
                    <span className="flex items-center gap-3">
                      <Loader2
                        className="h-4 w-4 animate-spin text-muted-foreground"
                        strokeWidth={1.5}
                      />
                      <span className="text-[13px] italic text-muted-foreground">thinking…</span>
                    </span>
                  )}
                </div>
              </div>
            )}
            <div ref={threadEndRef} />
          </div>
        )}
      </div>

      {/* Input row — pinned to bottom */}
      <div className="shrink-0 px-4 sm:px-6 md:px-10 pb-4 sm:pb-6 md:pb-10 pt-4 space-y-4 border-t border-border">
        <div className="flex items-end gap-4">
          <div className="flex-1">
            <EditorialTextarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type a message as a customer…"
              rows={2}
              disabled={isSending}
              aria-label="Playground message input"
            />
          </div>
          <EditorialSubmitButton
            type="button"
            onClick={handleSend}
            loading={isSending}
            loadingText="Sending"
            disabled={!input.trim()}
          >
            Send
          </EditorialSubmitButton>
        </div>
        <div className="flex items-center justify-between">
          <p className="text-[10px] italic text-muted-foreground/60">
            Press Enter to send · Shift + Enter for a new line
          </p>
          {hasConversation && (
            <EditorialCancelButton
              type="button"
              onClick={() => resetMutation.mutate()}
              disabled={isResetting || isSending}
            >
              {isResetting ? 'Clearing…' : 'Clear conversation'}
            </EditorialCancelButton>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Message bubble ─────────────────────────────────────────────────

function MessageBubble({ message }: { message: PlaygroundMessage }) {
  const isUser = message.role === 'USER';
  return (
    <div className={cn('flex items-start gap-4', isUser ? 'flex-row-reverse' : 'flex-row')}>
      <span
        className={cn(
          'mt-2 text-[10px] font-medium uppercase tracking-[0.25em]',
          isUser ? 'text-muted-foreground' : 'text-accent',
        )}
      >
        {isUser ? 'You' : 'AI'}
      </span>
      <div
        className={cn(
          'max-w-[80%] whitespace-pre-wrap break-words border px-5 py-4 text-[14px] leading-relaxed',
          isUser
            ? 'border-border bg-background text-foreground'
            : 'border-accent/20 bg-accent/[0.04] text-foreground',
        )}
      >
        {renderMessageContent(message.content)}
      </div>
    </div>
  );
}

// Render message content with inline URL auto-linking.
//
// We split on a conservative http(s):// regex and wrap each match in an
// <a> tag. The regex scheme-gate prevents `javascript:` and other unsafe
// URIs from ever reaching href. Trailing sentence punctuation is stripped
// off the match so "visit https://foo.com." doesn't link the period.
// Markdown bold (**...**) is stripped before matching so that AI-generated
// emphasis markers never leak into the href (which would cause 404s).
function renderMessageContent(text: string): React.ReactNode {
  // Strip markdown bold markers first — DMs are plain text, and ** around
  // URLs breaks the href when the regex captures them.
  const cleaned = text.replace(/\*\*(.*?)\*\*/g, '$1');
  const urlRegex = /(https?:\/\/[^\s<>]+)/g;
  const parts = cleaned.split(urlRegex);
  return parts.map((part, i) => {
    // String.split with a capturing group: even indices are text, odd are matches.
    if (i % 2 === 0) {
      return <span key={i}>{part}</span>;
    }
    const trailingMatch = part.match(/^(.*?)([.,!?;:)\]}*]*)$/);
    const url = trailingMatch?.[1] ?? part;
    const trailing = trailingMatch?.[2] ?? '';
    return (
      <span key={i}>
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="text-accent underline underline-offset-2 decoration-accent/40 transition-colors hover:decoration-accent"
        >
          {url}
        </a>
        {trailing}
      </span>
    );
  });
}
