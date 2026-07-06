/**
 * Timeline marker — a centered hairline-flanked pill with an accent dot.
 *
 * Used between message rows to surface tool-call events the AI performed
 * during a conversation turn (bookings, availability checks, escalations,
 * cancellations). Text is uppercase, letter-tracked, and separated with
 * editorial dots, e.g.:
 *
 *   — AI BOOKED HAIRCUT · PETYA IVANOV · APR 23 10:00 AM —
 *
 * Pure presentational — parent decides when to render, based on message
 * metadata (see conversation-detail).
 */

import type { TFunction } from 'i18next';
import { cn } from '@/lib/utils';

export interface TimelineMarkerProps {
  /** Ordered text segments, rendered separated by editorial middle dots. */
  segments: string[];
  className?: string;
}

export function TimelineMarker({ segments, className }: TimelineMarkerProps) {
  const parts = segments.filter((s) => s && s.trim().length > 0);
  if (parts.length === 0) return null;

  return (
    <div className={cn('flex items-center gap-2 sm:gap-4 py-3', className)}>
      <span aria-hidden className="hidden sm:block h-px flex-1 bg-border/60" />
      <span className="inline-flex items-center gap-2 sm:gap-3 flex-wrap sm:flex-nowrap px-1 text-[9px] sm:text-[10px] font-medium uppercase tracking-[0.2em] sm:tracking-[0.25em] text-muted-foreground">
        <span
          aria-hidden
          className="block h-[6px] w-[6px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]"
        />
        <span className="inline-flex items-center">
          {parts.map((part, idx) => (
            <span key={idx} className="inline-flex items-center">
              {idx > 0 && <span className="mx-2 text-muted-foreground/40">·</span>}
              {part}
            </span>
          ))}
        </span>
      </span>
      <span aria-hidden className="hidden sm:block h-px flex-1 bg-border/60" />
    </div>
  );
}

// ─── Metadata parsing helpers ──────────────────────────────────────

interface ToolCallShape {
  name?: string;
  input?: unknown;
  result?: unknown;
}

/**
 * Extract an array of tool calls from a Message.metadata blob.
 *
 * Looks for both `metadata.toolCalls[]` (preferred) and a singular
 * `metadata.toolCall` (matches the ai-logger shape). Returns [] when
 * nothing usable is present — today most assistant messages store a
 * null metadata blob, so markers will simply not render. Once the
 * conversation service persists tool-call info on the assistant row,
 * the markers will light up without any frontend change.
 */
export function extractToolCalls(metadata: unknown): ToolCallShape[] {
  if (metadata === null || typeof metadata !== 'object') return [];
  const m = metadata as Record<string, unknown>;
  const calls: ToolCallShape[] = [];
  if (Array.isArray(m.toolCalls)) {
    for (const raw of m.toolCalls) {
      if (raw !== null && typeof raw === 'object') {
        calls.push(raw as ToolCallShape);
      }
    }
  }
  if (m.toolCall !== undefined && m.toolCall !== null && typeof m.toolCall === 'object') {
    calls.push(m.toolCall as ToolCallShape);
  }
  return calls;
}

/** Safely read a string field out of an unknown record. */
function str(input: unknown, key: string): string | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  const v = (input as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : undefined;
}

/** Safely read a number field out of an unknown record. */
function num(input: unknown, key: string): number | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  const v = (input as Record<string, unknown>)[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * Render a single tool call into the segment list expected by
 * TimelineMarker. Returns `null` when the call isn't worth surfacing
 * (e.g. internal retrieval, unknown shape).
 */
export function toolCallSegments(
  call: ToolCallShape,
  opts: { formatMoment: (iso: string) => string; t: TFunction<'dashboard'> },
): string[] | null {
  const name = call.name;
  if (!name) return null;
  const input = call.input;
  const { t } = opts;
  const fallbackService = t('timeline.serviceFallback');

  switch (name) {
    case 'book_appointment':
    case 'create_booking': {
      const service = str(input, 'serviceName') ?? str(input, 'service') ?? fallbackService;
      const customer = str(input, 'customerName') ?? str(input, 'customer');
      const startTime = str(input, 'startTime') ?? str(input, 'start');
      const segs = [t('timeline.booked', { service })];
      if (customer) segs.push(customer);
      if (startTime) segs.push(opts.formatMoment(startTime));
      return segs;
    }
    case 'cancel_booking': {
      const service = str(input, 'serviceName') ?? str(input, 'service') ?? fallbackService;
      const startTime = str(input, 'startTime') ?? str(input, 'start');
      const segs = [t('timeline.cancelled', { service })];
      if (startTime) segs.push(opts.formatMoment(startTime));
      return segs;
    }
    case 'reschedule_booking': {
      const service = str(input, 'serviceName') ?? fallbackService;
      const newStart = str(input, 'newStartTime') ?? str(input, 'startTime');
      const segs = [t('timeline.rescheduled', { service })];
      if (newStart) segs.push(opts.formatMoment(newStart));
      return segs;
    }
    case 'escalate_to_human': {
      const reason = str(input, 'reason') ?? str(input, 'summary');
      const segs = [t('timeline.escalated')];
      if (reason) segs.push(reason);
      return segs;
    }
    case 'check_availability': {
      const slotCount =
        num(call.result, 'slotCount') ??
        num(call.result, 'count') ??
        (Array.isArray((call.result as { slots?: unknown[] } | null)?.slots)
          ? (call.result as { slots: unknown[] }).slots.length
          : undefined);
      const segs = [t('timeline.checkedAvailability')];
      if (slotCount !== undefined) segs.push(t('timeline.slotsFound', { count: slotCount }));
      return segs;
    }
    default:
      return null;
  }
}
