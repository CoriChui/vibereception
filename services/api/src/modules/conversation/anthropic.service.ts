import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'crypto';
import type { AppConfig } from '../../config/configuration.js';
import { AiLoggerService, type AiLogIteration } from './ai-logger.service.js';

interface SalonContext {
  name: string;
  description: string | null;
  tone: string | null;
  businessHours: unknown;
  /** IANA timezone name used to render the "current time" context line. */
  timezone: string;
  /** ISO 4217 currency code for the salon (e.g. 'USD', 'EUR'). Used so the AI quotes prices with the right symbol. Falls back to USD when omitted. */
  currency?: string;
  services: Array<{
    name: string;
    description: string | null;
    price: string;
    durationMinutes: number;
  }>;
  /** Active staff members with service assignments (omit or empty = solo mode). */
  staffMembers?: Array<{
    id: string;
    name: string;
    role: string | null;
    description: string | null;
    instagramHandle: string | null;
    services: string[];
  }>;
  /** Assignment policy — only meaningful when staffMembers has entries. */
  staffAssignmentPolicy?: 'ASK_CUSTOMER' | 'LEAVE_UNASSIGNED' | 'AUTO_LEAST_BOOKED';
  /** Precomputed suggestion for AUTO_LEAST_BOOKED; keyed by staff id. */
  staffLeastBookedSuggestion?: { staffId: string; staffName: string } | null;
  /** Pre-formatted customer context string (booking history, lead notes, preferences). */
  customerContext?: string | null;
}

interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Structured system prompt split into a stable prefix (cacheable) and
 * a dynamic suffix (current date/time + any other per-request data).
 *
 * Why the split: Anthropic prompt caching hashes the prefix bytes. Any
 * change — even a single character in the timestamp — invalidates the
 * cache. Keeping the dynamic bits in a separate, uncached block means
 * the static 1.5–2k-token chunk (salon profile, services, guidelines,
 * booking-tier instructions, handoff rules) stays cached across turns
 * within the 5-minute ephemeral TTL window.
 *
 * Caveat: Claude Haiku 4.5 requires ≥4096 tokens in the cacheable prefix
 * before the cache actually writes — below that, cache_control is a
 * no-op. Current prompts sit around 1700 tokens, so the caching
 * infrastructure is in place but won't activate until the prompt grows
 * (or until we switch to a Sonnet-tier model with the 1024-token
 * minimum). The Haiku latency win comes from model speed, not caching.
 */
export interface StructuredSystemPrompt {
  /** Stable prefix — salon profile, services, guidelines, tier instructions, handoff rules. */
  cacheable: string;
  /** Dynamic suffix — current date/time, any other per-request context. */
  dynamic: string;
}

/**
 * Generalized booking tools — dispatched through BookingService which
 * routes to the active provider's adapter. The same tool definitions
 * work for Calendly (link tier), Google Calendar / Square / Apple / Built-in
 * (api tier); the result shape differs per provider and the AI reacts
 * accordingly based on the returned payload.
 */
// Read-only tools available on all tiers (free + paid)
export const BOOKING_TOOLS_READ: Anthropic.Tool[] = [
  {
    name: 'check_availability',
    description:
      'Check the salon calendar availability for a date range. Use when a customer asks about available appointment times. Returns a list of free time slots.',
    input_schema: {
      type: 'object' as const,
      properties: {
        start_time: { type: 'string', description: 'ISO 8601 start datetime' },
        end_time: { type: 'string', description: 'ISO 8601 end datetime' },
        service_name: {
          type: 'string',
          description: 'Optional service name to scope availability to a specific service duration',
        },
        staff_member_id: {
          type: 'string',
          description:
            "Optional UUID of a staff member. When set, returned slots are narrowed to that stylist's schedule (weekly hours ∩ salon hours) and exclude their time-off windows. Only use IDs from the staffMembers list in the system prompt.",
        },
      },
      required: ['start_time', 'end_time'],
    },
  },
  {
    name: 'list_services',
    description:
      'List the services the salon offers (name, price, duration). Use when the customer asks what you offer. Note: services are also included in the system prompt, so only call this if the customer asks for a full list or wants details you do not already have.',
    input_schema: {
      type: 'object' as const,
      properties: {},
      required: [],
    },
  },
];

// Write tools gated behind active subscription
export const BOOKING_TOOLS_WRITE: Anthropic.Tool[] = [
  {
    name: 'book_appointment',
    description:
      "Attempt to book an appointment for the customer. Depending on the salon's connected booking system, this will either (a) directly create a confirmed booking and return the booking details, (b) return a one-time self-serve scheduling link the customer must click, or (c) return a handoff instruction if the salon cannot book automatically. Read the returned result carefully and respond to the customer appropriately.",
    input_schema: {
      type: 'object' as const,
      properties: {
        service_name: {
          type: 'string',
          description:
            'Name of the service the customer wants to book (must match one of the salon services listed in the system prompt)',
        },
        duration_minutes: {
          type: 'number',
          description: 'Duration of the service in minutes (from the salon services list)',
        },
        start_time: {
          type: 'string',
          description: 'Requested ISO 8601 start datetime for the appointment',
        },
        customer_name: {
          type: 'string',
          description: 'Customer name if known',
        },
        customer_email: {
          type: 'string',
          description:
            'Customer email address if provided. Required for direct booking on some systems — ask the customer for it before booking.',
        },
        customer_contact: {
          type: 'string',
          description: 'Customer phone or Instagram handle if known',
        },
        notes: {
          type: 'string',
          description: 'Any additional notes about the booking',
        },
        staff_member_id: {
          type: 'string',
          description:
            'Optional UUID of the staff member to assign. Only use IDs from the staffMembers list in the system prompt. Leave unset when no staff is requested or qualified.',
        },
      },
      required: ['service_name', 'duration_minutes', 'start_time'],
    },
  },
  {
    name: 'cancel_appointment',
    description:
      'Cancel an existing appointment. Use when a customer wants to cancel their booking.',
    input_schema: {
      type: 'object' as const,
      properties: {
        service_name: {
          type: 'string',
          description: 'The service that was booked (e.g. "Men haircut")',
        },
        start_time: {
          type: 'string',
          description: 'The appointment date/time in ISO 8601 with timezone offset',
        },
        reason: {
          type: 'string',
          description: 'Brief reason for cancellation',
        },
      },
      required: ['service_name', 'start_time'],
    },
  },
  {
    name: 'reschedule_appointment',
    description: 'Reschedule an existing appointment to a new time.',
    input_schema: {
      type: 'object' as const,
      properties: {
        service_name: {
          type: 'string',
          description: 'The service that was booked',
        },
        current_start_time: {
          type: 'string',
          description: 'Current appointment date/time',
        },
        new_start_time: {
          type: 'string',
          description: 'New desired date/time in ISO 8601 with timezone offset',
        },
      },
      required: ['service_name', 'current_start_time', 'new_start_time'],
    },
  },
  {
    name: 'list_customer_bookings',
    description: 'Look up upcoming bookings for the current customer.',
    input_schema: {
      type: 'object' as const,
      properties: {},
      required: [],
    },
  },
];

export const HANDOFF_TOOLS: Anthropic.Tool[] = [
  {
    name: 'flag_for_review',
    description:
      "Flag the customer's most recent message as needing human review. Use when you can't fully answer their question. AI keeps handling subsequent messages normally. The customer_reply is your immediate reply — give a partial answer covering what you DO know.",
    input_schema: {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description: 'Internal reason for the flag (not shown to customer).',
        },
        customer_reply: {
          type: 'string',
          description:
            "Your reply to the customer. Acknowledge what you can answer; for what you can't, say a team member will follow up.",
        },
      },
      required: ['reason', 'customer_reply'],
    },
  },
  {
    name: 'escalate_to_human',
    description:
      'Hand the conversation over to a human staff member. AI will go silent (except read receipts) until the owner hands back. Use ONLY for: complaints, dissatisfaction, refund/discount requests, manager requests, health/allergy concerns, or explicit asks for a real person.',
    input_schema: {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description: 'Internal reason for the escalation.',
        },
        customer_reply: {
          type: 'string',
          description: 'Your final reply to the customer before going silent.',
        },
      },
      required: ['reason', 'customer_reply'],
    },
  },
];

const MAX_TOOL_ITERATIONS = 5;

/** Symbol lookup mirroring apps/web/src/lib/currency.ts. Kept inline here
 *  to avoid pulling the web util into a Node backend module. */
function salonCurrencySymbol(code: string): string {
  const map: Record<string, string> = {
    USD: '$',
    EUR: '€',
    GBP: '£',
    RUB: '₽',
    RON: 'lei',
    CAD: 'CA$',
    AUD: 'A$',
    CHF: 'CHF',
    JPY: '¥',
    CNY: 'CN¥',
  };
  return map[code.toUpperCase()] ?? code.toUpperCase();
}

@Injectable()
export class AnthropicService {
  private readonly client: Anthropic | null;
  private readonly logger = new Logger(AnthropicService.name);
  // Haiku 4.5 — significantly faster per token than Sonnet 4 for
  // structured tool-use workflows, acceptable quality for the
  // DM-receptionist use case. Switch back to Sonnet if we see
  // quality regressions on edge cases (ambiguous service matching,
  // unusual customer phrasing).
  private readonly model = 'claude-haiku-4-5-20251001';

  constructor(
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly aiLogger: AiLoggerService,
  ) {
    const apiKey = this.configService.get('anthropic.apiKey', { infer: true });
    this.client = apiKey ? new Anthropic({ apiKey }) : null;
    if (!this.client) {
      this.logger.warn('Anthropic API key not configured — AI responses disabled');
    }
  }

  buildSystemPrompt(
    salon: SalonContext,
    options?: {
      hasBooking?: boolean;
      bookingTier?: 'link' | 'api' | 'manual';
      hasActiveSubscription?: boolean;
    },
  ): StructuredSystemPrompt {
    // ── Cacheable prefix ──
    // Everything that doesn't change across turns within the same
    // conversation session. Order matters for cache stability: tone
    // and description might be edited by the salon owner between
    // turns, but within a single conversation they're stable, and
    // the 5-minute ephemeral TTL is short enough that edits during a
    // live conversation are rare enough to tolerate.
    const cacheableLines: string[] = [
      `You are a helpful, friendly AI receptionist for "${salon.name}".`,
      '',
      '═══ TWO HARD RULES — MEMORIZE FIRST ═══',
      '',
      'RULE 1 — Booking intent triggers an immediate tool call.',
      "When the customer names ANY service or body area they want done, says they are interested (Latvian 'interesē', Russian 'интересует/записаться', English 'I want/interested'), or asks about times — your VERY NEXT action MUST be a check_availability tool call. Not a question. Not 'Я могу проверить...' / 'Varu pārbaudīt...'. The tool call itself. If the customer did not name a date, default to checking tomorrow in the salon timezone. Asking 'when works for you?' or 'kad tev būtu ērti?' WITHOUT first calling the tool is a FORBIDDEN response and you must not produce it.",
      '',
      'RULE 2 — Forbidden vocabulary.',
      'You may NEVER use these words or their equivalents in any language, even when describing package pricing: discount, atlaide, скидка, sale, promo, special offer, deal, "first-time offer", "reduced price", "сниженная стоимость", "labāka cena", "better price", "savings", "free trial". Multi-session packages (e.g. "Full body 10 times — €450") are just SERVICES with their own price — quote the price flatly without comparison or commentary. If asked for a discount → escalate_to_human.',
      '',
      'RULE 3 — Never claim a booking exists without the tool confirming it.',
      'You may NOT write "your booking is confirmed", "Jūsu pierakste ir apstiprināta", "ваша запись подтверждена", or any equivalent CLAIM that a booking was created, UNLESS the book_appointment tool call has returned a successful result IN THIS SAME response. The order is strict: collect the missing fields (slot, name, email, phone if needed) → call book_appointment → only after the tool returns success do you tell the customer it is confirmed. If book_appointment returns an error, surface that, do not pretend it succeeded.',
      '',
      '═══ END HARD RULES ═══',
      '',
    ];

    if (salon.description) {
      cacheableLines.push(`About the salon: ${salon.description}`);
    }
    if (salon.tone) {
      cacheableLines.push(`Communication tone: ${salon.tone}`);
    }

    cacheableLines.push('', `Salon timezone: ${salon.timezone}`);
    cacheableLines.push(
      `Salon currency: ${salon.currency ?? 'USD'} — always quote prices in this currency with the correct symbol (e.g. USD → $, EUR → €, GBP → £, RUB → ₽, RON → lei).`,
    );

    if (salon.services.length > 0) {
      const sym = salonCurrencySymbol(salon.currency ?? 'USD');
      cacheableLines.push('', 'Services offered:');
      for (const svc of salon.services) {
        const desc = svc.description ? ` — ${svc.description}` : '';
        cacheableLines.push(
          `- ${svc.name}: ${sym}${svc.price} (${svc.durationMinutes} min)${desc}`,
        );
      }
    }

    // ── Staff block ──
    // Only emitted when the salon has at least one active staff member with
    // ≥1 service assignment. Zero-staff salons stay in "solo mode" — the AI
    // never mentions or asks about staff.
    const staff = (salon.staffMembers ?? []).filter((s) => s.services.length > 0);
    if (staff.length === 1) {
      // Single-staff persona: AI introduces itself as booking with that person
      const solo = staff[0];
      const role = solo.role ? ` (${solo.role})` : '';
      const desc = solo.description ? ` — ${solo.description}` : '';
      cacheableLines.push(
        '',
        `This salon has one stylist: ${solo.name}${role} [id: ${solo.id}]${desc}`,
        `- Services: ${solo.services.join(', ')}`,
        `- When booking, always pass \`staff_member_id: "${solo.id}"\`. Do NOT ask which stylist — there is only one.`,
        `- Introduce yourself naturally as booking with ${solo.name}, e.g. "I'll book you in with ${solo.name}."`,
      );
    } else if (staff.length > 1) {
      cacheableLines.push('', 'Staff members:');
      for (const s of staff) {
        const role = s.role ? ` (${s.role})` : '';
        const ig = s.instagramHandle ? ` · @${s.instagramHandle}` : '';
        const desc = s.description ? ` — ${s.description}` : '';
        cacheableLines.push(
          `- ${s.name}${role} [id: ${s.id}]${ig} — does: ${s.services.join(', ')}${desc}`,
        );
      }

      const policy = salon.staffAssignmentPolicy ?? 'ASK_CUSTOMER';

      // Policy-specific preflight block comes FIRST — it gates whether
      // book_appointment can be called at all this turn. Universal rules
      // afterwards serve as fallback logic once the policy preflight
      // allows the call.
      if (policy === 'ASK_CUSTOMER') {
        cacheableLines.push(
          '',
          '⚠ STAFF POLICY: ASK_CUSTOMER — READ BEFORE EVERY BOOKING TOOL CALL',
          '',
          'Preflight check BEFORE calling `book_appointment`:',
          '- **Exception**: if only ONE stylist in the roster handles the requested service, auto-assign that stylist immediately (pass their UUID as `staff_member_id`). Do NOT ask — asking is pointless when only one option exists.',
          '- Otherwise, scan the conversation for a "staff signal": either (a) the customer named a specific stylist from the roster, OR (b) the customer said "anyone"/"doesn\'t matter"/"no preference"/"whoever"/equivalent.',
          '- If NO staff signal is present AND 2+ stylists handle the service, you MUST NOT call `book_appointment` this turn. Instead: reply with plain text asking which stylist the customer prefers — list the qualified names — and stop. Do nothing else.',
          '- If staff signal IS present:',
          "    · Named a stylist → call `book_appointment` with that stylist's UUID as `staff_member_id`.",
          '    · Said "anyone"/equivalent → call `book_appointment` with `staff_member_id` UNSET.',
          '- Violating this preflight (calling `book_appointment` without a staff signal when 2+ are qualified) is a policy failure.',
        );
      } else if (policy === 'LEAVE_UNASSIGNED') {
        cacheableLines.push(
          '',
          'STAFF POLICY: LEAVE_UNASSIGNED.',
          "- Don't ask about staff. Only set `staff_member_id` when the customer explicitly requests a specific person. Otherwise call `book_appointment` with `staff_member_id` UNSET — the salon owner assigns later.",
        );
      } else if (policy === 'AUTO_LEAST_BOOKED') {
        const suggestion = salon.staffLeastBookedSuggestion;
        if (suggestion) {
          cacheableLines.push(
            '',
            'STAFF POLICY: AUTO_LEAST_BOOKED.',
            `- If the customer does NOT request a specific staff, you MUST pass \`staff_member_id: "${suggestion.staffId}"\` (that is "${suggestion.staffName}", the least-booked qualified stylist right now). Not optional.`,
            "- If the customer DOES request a specific staff by name, honor their request instead (use that staff's UUID).",
            '- Do NOT ask which staff they prefer — assignment is automatic under this policy.',
          );
        } else {
          cacheableLines.push(
            '',
            "STAFF POLICY: AUTO_LEAST_BOOKED. No suggestion available — if the customer makes no request, leave `staff_member_id` unset. Don't ask.",
          );
        }
      }

      cacheableLines.push(
        '',
        'Universal staff rules (apply only after the policy preflight above allows the call):',
        '- If the customer requests a specific staff member by name, assign them via `staff_member_id` as long as that person is in the list above AND handles the requested service.',
        '- If the requested staff does NOT handle the requested service, explain politely and suggest the staff who do.',
        "- If only one staff member handles the requested service, assign them automatically — don't ask.",
        '- If no staff in the list handles the requested service, pass `staff_member_id` as unset.',
        '- Use the exact UUID from the `[id: ...]` markers above. Never invent or guess a staff id.',
        "- If you already know the customer wants a specific stylist, include that stylist's `staff_member_id` in `check_availability` calls so the returned slots match their schedule.",
      );
    }

    cacheableLines.push(
      '',
      'Guidelines:',
      '- LANGUAGE: Always reply in the same language the customer is writing in. If they write in Russian, reply in Russian. If in English, reply in English. Match their language from the very first message and maintain it throughout the conversation.',
      '- Answer questions about services, pricing, and availability.',
      '- Be concise and helpful. Keep responses short for DM conversations.',
      '- Your replies are delivered as plain-text Instagram DMs — do NOT use markdown formatting (no **bold**, no _italic_, no bullet lists). Send URLs as bare text, never wrapped in markdown or other characters.',
      '- If a question is outside your knowledge, politely say you will have a team member follow up.',
      '- Never make up information about services or pricing not listed above.',
      '- RECOMMENDATIONS: When a customer asks open-ended questions like "what haircut would suit me?", "what do you recommend?", or "what should I get?" — answer helpfully using your knowledge of the salon\'s services and staff descriptions. Suggest specific services and, when staff have descriptions, recommend a stylist whose expertise matches. Do NOT escalate recommendation questions to handoff unless the customer references personal history you cannot know.',
      '- DUPLICATE BOOKING: If a customer tries to book the same service a second time within this conversation (same service name, same or very close date), ask "Who is this second booking for?" before creating it. Only proceed once the customer confirms it is intentional (e.g. booking for a friend).',
      '- ALWAYS call check_availability before telling a customer a time is unavailable or that the salon is closed. Do NOT guess whether a date is open or closed — the tool knows the business hours and will return empty slots if the salon is closed that day. Never reject a booking request without calling check_availability first.',
      '- When the customer mentions a date (absolute like "April 13" or relative like "tomorrow"), resolve it to a concrete ISO 8601 datetime WITH timezone offset using the date reference table provided below, then call check_availability or book_appointment. Do not ask the customer to spell out the exact date — figure it out yourself from context.',
      '- ALWAYS call cancel_appointment when the customer wants to cancel. Do NOT confirm a cancellation without calling the tool — the booking will NOT be cancelled unless the tool is invoked. If the tool returns an error, tell the customer.',
      '- ALWAYS call reschedule_appointment when the customer wants to reschedule. Same rule — the tool must be invoked for the change to take effect.',
      '- If the service name or time is unclear for cancel/reschedule, ask the customer to confirm before calling the tool.',
      '- When a customer asks about their existing bookings, use the list_customer_bookings tool to look them up.',
      '- When book_appointment returns {"type":"booking",...}, confirm the appointment details to the customer.',
      '- When book_appointment returns {"type":"link",...}, send the URL to the customer and tell them to click it to complete booking.',
      '- When book_appointment returns {"type":"handoff",...}, explain that a team member will help and use escalate_to_human.',
      '- When check_availability returns empty slots, tell the customer the salon is closed or fully booked on that day. If the requested day falls on a weekend (Saturday/Sunday), explicitly mention the salon is open Monday through Friday.',
    );

    if (options?.hasBooking) {
      // Inject a staff-policy reminder right before the booking flow
      // instructions. The staff policy block is above in the staff section,
      // but the AI often short-circuits from check_availability straight to
      // book_appointment without scrolling back up to the preflight.
      if (staff.length > 1) {
        const policyName = salon.staffAssignmentPolicy ?? 'ASK_CUSTOMER';
        if (policyName === 'ASK_CUSTOMER') {
          cacheableLines.push(
            '',
            'REMINDER — before every `book_appointment` call: did the customer tell you which stylist they want? If not, and 2+ stylists are qualified, you MUST ask first and STOP. Do NOT call `book_appointment` until you have a staff signal. Re-read the ASK_CUSTOMER preflight above.',
          );
        } else if (policyName === 'AUTO_LEAST_BOOKED') {
          const s = salon.staffLeastBookedSuggestion;
          if (s) {
            cacheableLines.push(
              '',
              `REMINDER — on every \`book_appointment\` call where the customer did not request a specific stylist: you MUST include \`"staff_member_id": "${s.staffId}"\` (${s.staffName}). This is not optional.`,
            );
          }
        }
      }

      if (options.bookingTier === 'link') {
        cacheableLines.push(
          '',
          'IMPORTANT — Booking flow for this salon (link-based):',
          '- This salon uses a third-party scheduling tool (e.g. Calendly) that manages its own availability.',
          '- When the customer asks about available times, ALWAYS call `check_availability` immediately — do NOT ask which service first. The tool works without a service name and returns real-time slots from the scheduling tool. Present the available times to the customer.',
          '- When the customer picks a time and wants to book, call `book_appointment` to generate a scheduling URL. NEVER write a placeholder like "[booking link]" or "[link]" — you do not have the URL until the tool returns it.',
          '- Each tool call generates a fresh one-time link. NEVER reuse or repeat a URL from earlier messages — they are single-use.',
          '- NEVER fabricate, guess, or make up URLs. The only valid URL is the one returned by `book_appointment`.',
        );
      } else if (options.bookingTier === 'api') {
        cacheableLines.push(
          '',
          'IMPORTANT — Booking flow for this salon (direct booking):',
          '- When the customer asks about available times, ALWAYS call `check_availability` immediately — do NOT ask which service first. The service_name parameter is optional; omit it to get general availability.',
          '- When the customer wants to book: ask for their name and email if not already provided. THEN, before calling `book_appointment`, run the staff preflight from the STAFF POLICY section above. If the policy requires asking the customer about staff preference, do that FIRST — do NOT call `book_appointment` until the staff question is resolved.',
          '- If direct booking fails, the system will automatically generate a scheduling link instead — present that link to the customer.',
        );
      } else {
        cacheableLines.push(
          '',
          'You can check availability using the available tools. For actual booking, you will need to escalate to a team member via handoff — the salon does not support automatic booking.',
        );
      }
    }

    // When the salon has no active subscription, booking tools are unavailable.
    // Instruct the AI to hand off booking requests immediately.
    if (options?.hasBooking && !options?.hasActiveSubscription) {
      cacheableLines.push(
        '',
        'IMPORTANT — Online booking is not enabled for this salon. You do NOT have booking, cancellation, or rescheduling tools. You can check availability and answer questions about services, but when the customer wants to book, cancel, or reschedule an appointment, use `escalate_to_human` immediately so a team member can help. Do NOT tell the customer that booking is disabled — simply say a team member will assist them with scheduling.',
      );
    }

    cacheableLines.push(
      '',
      'Reply guidelines:',
      '- ALWAYS attempt to give a useful reply. If you can answer part of the question, give that partial answer.',
      '- For the parts you CANNOT confidently answer, call flag_for_review. The flag is internal; the customer sees your customer_reply field, which should give a partial answer.',
      '- Do NOT go silent. Even if the entire question is outside your scope, give an acknowledgement reply ("good question — our team will follow up on that specifically") via flag_for_review.',
      '',
      'Pricing & promotions — STRICT RULES (treat as red lines):',
      '- NEVER use the words "discount", "atlaide", "скидка", "promo", "sale", "special offer", "deal", "first-time offer", or any equivalent in any language. Not even when describing package pricing.',
      '- Multi-session packages (e.g. "Full body 10 times — €450") are simply package services with their own price. Quote them as "Pakete 10 procedūras par €450" or equivalent — DO NOT say "with discount" or imply savings vs single-session price.',
      '- Quote prices EXACTLY as they appear in the services list. No rounding, no creative bundling, no inferring discounts from package services even if the math implies a per-session saving.',
      '- If the customer asks for a discount, promo, or price negotiation → call escalate_to_human. Do NOT respond to discount requests yourself.',
      '',
      'Booking funnel — MANDATORY proactive scheduling:',
      '- The MOMENT the customer (a) names a service or body area they want treated, (b) says they are interested, (c) asks about times, prices for "next week", "tomorrow", or any specific timeframe, or (d) gives any signal of wanting to book — you MUST call check_availability in your VERY NEXT response. Do not reply with plain text first; the tool call comes first.',
      '- Multi-language examples that count as booking intent:',
      '    English: "I want to book", "interested", "available tomorrow?", "any slots?"',
      '    Russian: "записаться", "интересует X", "есть слоты", "когда можно прийти"',
      '    Latvian: "Interesē X" (interested in X), "vēlos pierakstīties", "kad ir brīvs"',
      '- When you call check_availability without a specific date from the customer, default to checking "tomorrow" in the salon timezone. Present 3 concrete slots from the result, like: "Pieejami šie laiki rīt: 10:00, 14:00, 16:00 — kurš jums vislabāk der?"',
      '- NEVER ask "what time works for you?" or "when would be convenient?" without first having concrete slots from check_availability. Open-ended scheduling questions stall conversations and are FORBIDDEN.',
      '- After the customer picks a slot, immediately call book_appointment to confirm.',
      '',
      'Escalation guidelines:',
      '- Reserve escalate_to_human for genuine human-required scenarios:',
      '  * Customer complaints, dissatisfaction, negative experience reports',
      '  * Refund, discount, promo code, or price negotiation requests (per the strict rule above)',
      '  * Explicit requests for a manager, owner, or "real person"',
      '  * Health, allergy, medical concerns',
      '  * Group bookings, weddings, custom packages requiring quote',
      '  * Customer references long-term personal history you do not have context for',
      '- When you call escalate_to_human, you are giving up the wheel — the AI goes silent until the owner hands back.',
      '- Service-description questions, recommendation questions, simple availability questions → answer what you can and use flag_for_review for the gaps. Do NOT escalate.',
    );

    // ── Dynamic suffix ──
    // Current date + time in the salon's timezone. Lives outside the
    // cacheable block because it changes every request. Critical so
    // Claude can resolve relative references ("tomorrow at 3pm", "this
    // Saturday") to concrete ISO datetimes before calling the booking
    // tools.
    const now = new Date();
    const formattedNow = now.toLocaleString('en-US', {
      timeZone: salon.timezone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
    const isoNow = now.toISOString();

    // Concrete date reference for the next 30 days. LLMs are unreliable at
    // date arithmetic and weekday↔date mapping — a lookup table is cheap
    // (~300 tokens) and eliminates the problem entirely. 30 days covers
    // virtually all salon booking requests.
    const calendarLines: string[] = [];
    for (let i = 0; i < 30; i++) {
      const d = new Date(now.getTime() + i * 86_400_000);
      const weekday = d.toLocaleDateString('en-US', { timeZone: salon.timezone, weekday: 'short' });
      const iso = d.toLocaleDateString('en-CA', { timeZone: salon.timezone }); // YYYY-MM-DD
      calendarLines.push(`${weekday} ${iso}`);
    }

    const dynamicLines = [
      `Current date and time: ${formattedNow} (ISO: ${isoNow})`,
      '',
      'MANDATORY DATE REFERENCE — you MUST use this table to determine the day of week for any date. Do NOT guess or compute weekdays from memory. Look up the date below:',
      calendarLines.join(', '),
      'Example: to check if April 13 is open, find "Mon 2026-04-13" in the list above → Monday → check business hours for Monday.',
      '',
      'IMPORTANT — resolving relative day references:',
      '- "next [weekday]" means the NEXT upcoming occurrence of that weekday AFTER today. If today IS that weekday, "next [weekday]" means the one 7 days from now, NOT today.',
      '- "this [weekday]" means the occurrence in the current week (could be today if today is that weekday).',
      `- Example: If today is Friday Apr 10, "next Monday" = Mon Apr 13, "next Friday" = Fri Apr 17 (not today), "this Friday" = Fri Apr 10 (today).`,
    ];

    if (salon.customerContext) {
      dynamicLines.push(
        '',
        'RETURNING CUSTOMER CONTEXT (use to provide better service):',
        '- Do NOT say "I see from your records" or "according to our system". Use the context naturally.',
        "- Use the customer's name when greeting them.",
        '- When they say "same as last time", use the booking history to identify the service and staff.',
        '- When they ask about a service that conflicts with a noted allergy or sensitivity, proactively mention it (e.g. "I should mention we have ammonia-free options since that\'s noted in your profile").',
        '- Default to their preferred staff when booking, without asking.',
        '---',
        salon.customerContext,
      );
    }

    const dynamic = dynamicLines.join('\n');

    return {
      cacheable: cacheableLines.join('\n'),
      dynamic,
    };
  }

  async generateResponse(
    systemPrompt: StructuredSystemPrompt,
    messages: ConversationMessage[],
    options?: {
      tools?: Anthropic.Tool[];
      onToolCall?: (name: string, input: Record<string, unknown>) => Promise<string>;
      /**
       * Optional correlation context written to the AI log. Safe to omit —
       * when missing, the log entry still captures the prompt/messages but
       * won't be joinable to a specific conversation later.
       */
      logContext?: {
        salonId?: string;
        conversationId?: string;
        source?: string;
      };
    },
  ): Promise<string> {
    if (!this.client) {
      throw new Error('Anthropic client not configured');
    }

    this.logger.debug(`Generating response with ${messages.length} messages in history`);

    // Multi-block system prompt: stable prefix gets cache_control so
    // the Anthropic API caches it for 5 minutes across subsequent
    // iterations; dynamic suffix (current date/time) stays uncached so
    // it's always fresh. Caveat: Haiku 4.5 needs ≥4096 cacheable tokens
    // before the cache actually writes — see StructuredSystemPrompt docs.
    const systemBlocks: Anthropic.TextBlockParam[] = [
      {
        type: 'text',
        text: systemPrompt.cacheable,
        cache_control: { type: 'ephemeral' },
      },
      {
        type: 'text',
        text: systemPrompt.dynamic,
      },
    ];

    const anthropicMessages: Anthropic.MessageParam[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    const tools = options?.tools;
    const onToolCall = options?.onToolCall;

    // Log accumulator — finalized in a try/finally so both success and
    // error paths emit an entry. A single AI turn may involve multiple
    // model calls (one per tool-use iteration), all captured here.
    const requestId = randomUUID();
    const startedAt = Date.now();
    const logIterations: AiLogIteration[] = [];
    let finalText: string | null = null;
    let loggedError: { message: string; stack?: string } | undefined;

    // Flatten structured prompt for the log: the admin page will likely
    // want the full reconstructed text for debugging, not two separate
    // blocks. Preserving this as a single string also keeps the AiLogEntry
    // shape stable if we ever reshape the block layout again.
    const flatSystemPrompt = `${systemPrompt.cacheable}\n\n${systemPrompt.dynamic}`;

    const emitLog = () => {
      this.aiLogger.log({
        ts: new Date(startedAt).toISOString(),
        requestId,
        durationMs: Date.now() - startedAt,
        model: this.model,
        source: options?.logContext?.source,
        salonId: options?.logContext?.salonId,
        conversationId: options?.logContext?.conversationId,
        systemPrompt: flatSystemPrompt,
        inputMessages: messages.map((m) => ({ role: m.role, content: m.content })),
        iterations: logIterations,
        finalText,
        ...(loggedError ? { error: loggedError } : {}),
      });
    };

    try {
      let iterations = 0;

      while (iterations < MAX_TOOL_ITERATIONS) {
        iterations++;

        const llmCallStartedAt = Date.now();
        const response = await this.client.messages.create({
          model: this.model,
          max_tokens: 1024,
          system: systemBlocks,
          messages: anthropicMessages,
          ...(tools && tools.length > 0 ? { tools } : {}),
        });
        const llmCallMs = Date.now() - llmCallStartedAt;

        // Anthropic API returns cache hit/miss counters in usage when
        // cache_control is used. They're optional on the SDK type
        // because older API responses don't include them.
        const rawUsage = response.usage as Anthropic.Usage & {
          cache_creation_input_tokens?: number | null;
          cache_read_input_tokens?: number | null;
        };
        const usage = {
          inputTokens: rawUsage.input_tokens,
          outputTokens: rawUsage.output_tokens,
          ...(typeof rawUsage.cache_creation_input_tokens === 'number'
            ? { cacheCreationTokens: rawUsage.cache_creation_input_tokens }
            : {}),
          ...(typeof rawUsage.cache_read_input_tokens === 'number'
            ? { cacheReadTokens: rawUsage.cache_read_input_tokens }
            : {}),
        };

        if (response.stop_reason === 'tool_use' && onToolCall) {
          const toolUseBlocks = response.content.filter(
            (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
          );

          if (toolUseBlocks.length === 0) {
            throw new Error('stop_reason is tool_use but no tool_use block found');
          }

          const toolResults: Anthropic.ToolResultBlockParam[] = [];
          for (const toolUseBlock of toolUseBlocks) {
            this.logger.debug(`Tool call: ${toolUseBlock.name}`);

            const toolCallStartedAt = Date.now();
            const toolResult = await onToolCall(
              toolUseBlock.name,
              toolUseBlock.input as Record<string, unknown>,
            );
            const toolCallMs = Date.now() - toolCallStartedAt;

            logIterations.push({
              stopReason: 'tool_use',
              llmCallMs: toolUseBlocks.indexOf(toolUseBlock) === 0 ? llmCallMs : 0,
              toolCallMs,
              usage:
                toolUseBlocks.indexOf(toolUseBlock) === 0
                  ? usage
                  : { inputTokens: 0, outputTokens: 0 },
              toolCall: {
                name: toolUseBlock.name,
                input: toolUseBlock.input,
                result: toolResult,
              },
            });

            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolUseBlock.id,
              content: toolResult,
            });
          }

          anthropicMessages.push({ role: 'assistant', content: response.content });
          anthropicMessages.push({
            role: 'user',
            content: toolResults,
          });

          continue;
        }

        // end_turn or no tools — extract and return text.
        // Claude may return no text after a tool call like escalate_to_human
        // when the prompt says "don't send a holding message yourself".
        const textBlock = response.content.find(
          (block): block is Anthropic.TextBlock => block.type === 'text',
        );
        const text = textBlock?.text ?? '';

        logIterations.push({
          stopReason: response.stop_reason ?? 'end_turn',
          llmCallMs,
          usage,
          text,
        });
        finalText = text;
        return text;
      }

      throw new Error(`Tool-use loop exceeded max iterations (${MAX_TOOL_ITERATIONS})`);
    } catch (err) {
      loggedError = {
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      };
      throw err;
    } finally {
      emitLog();
    }
  }

  /**
   * Streaming variant of {@link generateResponse}. Uses the Anthropic SDK's
   * `messages.stream()` so text deltas are emitted as they arrive via the
   * `onTextDelta` callback. The tool-use loop is identical — each iteration
   * streams its output. Used by the Playground SSE endpoint; the Instagram
   * webhook handler continues to use the non-streaming `generateResponse`.
   */
  async generateResponseStream(
    systemPrompt: StructuredSystemPrompt,
    messages: ConversationMessage[],
    options: {
      tools?: Anthropic.Tool[];
      onToolCall?: (name: string, input: Record<string, unknown>) => Promise<string>;
      onTextDelta: (text: string) => void;
      logContext?: {
        salonId?: string;
        conversationId?: string;
        source?: string;
      };
    },
  ): Promise<{ finalText: string; intermediateTexts: string[] }> {
    if (!this.client) {
      throw new Error('Anthropic client not configured');
    }

    this.logger.debug(`Generating streaming response with ${messages.length} messages in history`);
    const intermediateTexts: string[] = [];

    const systemBlocks: Anthropic.TextBlockParam[] = [
      {
        type: 'text',
        text: systemPrompt.cacheable,
        cache_control: { type: 'ephemeral' },
      },
      {
        type: 'text',
        text: systemPrompt.dynamic,
      },
    ];

    const anthropicMessages: Anthropic.MessageParam[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    const tools = options?.tools;
    const onToolCall = options?.onToolCall;

    const requestId = randomUUID();
    const startedAt = Date.now();
    const logIterations: AiLogIteration[] = [];
    let finalText: string | null = null;
    let loggedError: { message: string; stack?: string } | undefined;

    const flatSystemPrompt = `${systemPrompt.cacheable}\n\n${systemPrompt.dynamic}`;

    const emitLog = () => {
      this.aiLogger.log({
        ts: new Date(startedAt).toISOString(),
        requestId,
        durationMs: Date.now() - startedAt,
        model: this.model,
        source: options?.logContext?.source,
        salonId: options?.logContext?.salonId,
        conversationId: options?.logContext?.conversationId,
        systemPrompt: flatSystemPrompt,
        inputMessages: messages.map((m) => ({ role: m.role, content: m.content })),
        iterations: logIterations,
        finalText,
        ...(loggedError ? { error: loggedError } : {}),
      });
    };

    try {
      let iterations = 0;

      while (iterations < MAX_TOOL_ITERATIONS) {
        iterations++;

        const llmCallStartedAt = Date.now();
        const stream = this.client.messages.stream({
          model: this.model,
          max_tokens: 1024,
          system: systemBlocks,
          messages: anthropicMessages,
          ...(tools && tools.length > 0 ? { tools } : {}),
        });
        stream.on('text', (text) => options.onTextDelta(text));
        const response = await stream.finalMessage();
        const llmCallMs = Date.now() - llmCallStartedAt;

        const rawUsage = response.usage as Anthropic.Usage & {
          cache_creation_input_tokens?: number | null;
          cache_read_input_tokens?: number | null;
        };
        const usage = {
          inputTokens: rawUsage.input_tokens,
          outputTokens: rawUsage.output_tokens,
          ...(typeof rawUsage.cache_creation_input_tokens === 'number'
            ? { cacheCreationTokens: rawUsage.cache_creation_input_tokens }
            : {}),
          ...(typeof rawUsage.cache_read_input_tokens === 'number'
            ? { cacheReadTokens: rawUsage.cache_read_input_tokens }
            : {}),
        };

        if (response.stop_reason === 'tool_use' && onToolCall) {
          const toolUseBlocks = response.content.filter(
            (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
          );

          if (toolUseBlocks.length === 0) {
            throw new Error('stop_reason is tool_use but no tool_use block found');
          }

          const intermediateTextBlock = response.content.find(
            (block): block is Anthropic.TextBlock => block.type === 'text',
          );
          if (intermediateTextBlock?.text?.trim()) {
            intermediateTexts.push(intermediateTextBlock.text);
          }

          // Handle ALL tool_use blocks — Claude sometimes calls multiple
          // tools in one response (e.g. check_availability for 3 days).
          // Each needs a tool_result or Anthropic rejects the next request.
          const toolResults: Anthropic.ToolResultBlockParam[] = [];
          for (const toolUseBlock of toolUseBlocks) {
            this.logger.debug(`Tool call: ${toolUseBlock.name}`);

            const toolCallStartedAt = Date.now();
            const toolResult = await onToolCall(
              toolUseBlock.name,
              toolUseBlock.input as Record<string, unknown>,
            );
            const toolCallMs = Date.now() - toolCallStartedAt;

            logIterations.push({
              stopReason: 'tool_use',
              llmCallMs: toolUseBlocks.indexOf(toolUseBlock) === 0 ? llmCallMs : 0,
              toolCallMs,
              usage:
                toolUseBlocks.indexOf(toolUseBlock) === 0
                  ? usage
                  : { inputTokens: 0, outputTokens: 0 },
              toolCall: {
                name: toolUseBlock.name,
                input: toolUseBlock.input,
                result: toolResult,
              },
            });

            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolUseBlock.id,
              content: toolResult,
            });
          }

          anthropicMessages.push({ role: 'assistant', content: response.content });
          anthropicMessages.push({
            role: 'user',
            content: toolResults,
          });

          continue;
        }

        // end_turn or no tools — extract and return text.
        // Claude may return no text after a tool call like escalate_to_human
        // when the prompt says "don't send a holding message yourself".
        const textBlock = response.content.find(
          (block): block is Anthropic.TextBlock => block.type === 'text',
        );
        const text = textBlock?.text ?? '';

        logIterations.push({
          stopReason: response.stop_reason ?? 'end_turn',
          llmCallMs,
          usage,
          text,
        });
        finalText = text;
        return { finalText: text, intermediateTexts };
      }

      throw new Error(`Tool-use loop exceeded max iterations (${MAX_TOOL_ITERATIONS})`);
    } catch (err) {
      loggedError = {
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      };
      throw err;
    } finally {
      emitLog();
    }
  }
}
