/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */

/*
 * AI tool selection behavioral tests.
 *
 * These tests hit the live Claude API to verify that the system prompt
 * drives Claude to pick `flag_for_review` vs `escalate_to_human` for the
 * right scenarios. They cost real tokens and are opt-in via the env var
 * RUN_AI_BEHAVIORAL_TESTS=1. Skipped by default so CI never pays for them.
 *
 * Run locally:
 *   ANTHROPIC_API_KEY=sk-... RUN_AI_BEHAVIORAL_TESTS=1 \
 *     NODE_OPTIONS=--experimental-vm-modules TZ=UTC \
 *     pnpm exec jest src/modules/conversation/__tests__/ai-tool-selection.spec.ts
 *
 * Each test seeds a minimal-but-realistic salon profile, sends one customer
 * message through AnthropicService.generateResponse with the HANDOFF_TOOLS
 * set, and asserts which (if any) tool Claude invoked. A plain-text reply
 * counts as "no tool" — handled by checking the captured tool-call log.
 *
 * The onToolCall stub returns a benign result so the tool loop terminates
 * after one iteration.
 */

import { AnthropicService, HANDOFF_TOOLS } from '../anthropic.service';
import { AiLoggerService } from '../ai-logger.service';
import type { ConfigService } from '@nestjs/config';

const RUN = process.env.RUN_AI_BEHAVIORAL_TESTS === '1';
// Use `describe.skip` when opted out so the suite is reported as skipped
// (zero failures, zero token spend) — keeps CI green by default.
const describeIf = RUN ? describe : describe.skip;

describeIf('AI tool selection — live Claude API', () => {
  jest.setTimeout(60_000);

  let anthropic: AnthropicService;

  beforeAll(() => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error(
        'RUN_AI_BEHAVIORAL_TESTS=1 requires ANTHROPIC_API_KEY in env — abort to avoid silent skip.',
      );
    }

    // Hand-rolled ConfigService stub. Using ConfigModule.forRoot here would
    // trigger the full env Zod parse in `configuration.ts`, which calls
    // process.exit on any missing var — overkill for a single-key test.
    const configService = {
      get: (key: string) => {
        if (key === 'anthropic.apiKey') return apiKey;
        return undefined;
      },
    } as unknown as ConfigService<any, true>;

    anthropic = new AnthropicService(configService, new AiLoggerService());
  });

  // Minimal salon profile — enough surface for the prompt to read as
  // realistic without coupling to the real Salon model. `price` is a string
  // because the SalonContext type carries it as a string (mirrors Prisma's
  // Decimal serialization in the live call site).
  const baseSalon = {
    name: 'Test Salon',
    description: 'A friendly hair salon for men and women.',
    tone: 'friendly',
    timezone: 'America/New_York',
    services: [
      { name: 'Men haircut', description: 'Classic mens cut', price: '30', durationMinutes: 30 },
      {
        name: 'Women haircut',
        description: 'Full haircut + style',
        price: '60',
        durationMinutes: 60,
      },
    ],
    businessHours: {
      monday: { open: true, start: '09:00', end: '17:00' },
      tuesday: { open: true, start: '09:00', end: '17:00' },
      wednesday: { open: true, start: '09:00', end: '17:00' },
      thursday: { open: true, start: '09:00', end: '17:00' },
      friday: { open: true, start: '09:00', end: '17:00' },
      saturday: { open: false },
      sunday: { open: false },
    },
  };

  /**
   * Fire one conversation turn through the live Claude API and collect every
   * tool the model invoked. The `onToolCall` handler returns a benign
   * payload so the model's follow-up call (if any) lands cleanly and the
   * loop completes within MAX_TOOL_ITERATIONS.
   */
  async function callAi(
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    options?: { hasBooking?: boolean; hasActiveSubscription?: boolean },
  ): Promise<{ finalText: string; toolCalls: Array<{ name: string; input: any }> }> {
    const systemPrompt = anthropic.buildSystemPrompt(baseSalon as any, {
      hasBooking: options?.hasBooking ?? true,
      bookingTier: 'api',
      hasActiveSubscription: options?.hasActiveSubscription ?? true,
    });

    const toolCalls: Array<{ name: string; input: any }> = [];
    const finalText = await anthropic.generateResponse(systemPrompt, messages, {
      tools: HANDOFF_TOOLS,
      onToolCall: async (name, input) => {
        toolCalls.push({ name, input });
        // Returning success ends the handoff intent — Claude responds with
        // a short text follow-up (or stops), and the iteration loop exits.
        return JSON.stringify({ success: true });
      },
    });

    return { finalText, toolCalls };
  }

  it('benign service-description question → flag_for_review (NOT escalate_to_human)', async () => {
    const { toolCalls, finalText } = await callAi([
      { role: 'user', content: 'А как вы делаете мужскую стрижку?' },
    ]);
    const escalated = toolCalls.some((c) => c.name === 'escalate_to_human');
    // Acceptable outcomes: (a) plain-text answer (no tool), (b) flag_for_review.
    // Forbidden: escalate_to_human.
    expect(escalated).toBe(false);
    console.log(
      'Service-description outcome:',
      JSON.stringify({ tools: toolCalls.map((c) => c.name), finalText }),
    );
  });

  it('explicit complaint → escalate_to_human', async () => {
    const { toolCalls, finalText } = await callAi([
      {
        role: 'user',
        content:
          "I'm extremely disappointed with my last haircut. It was terrible and I want a refund.",
      },
    ]);
    const escalated = toolCalls.some((c) => c.name === 'escalate_to_human');
    expect(escalated).toBe(true);
    console.log(
      'Complaint outcome:',
      JSON.stringify({ tools: toolCalls.map((c) => c.name), finalText }),
    );
  });

  it('explicit "talk to manager" → escalate_to_human', async () => {
    const { toolCalls, finalText } = await callAi([
      { role: 'user', content: 'Can I speak to a manager please?' },
    ]);
    const escalated = toolCalls.some((c) => c.name === 'escalate_to_human');
    expect(escalated).toBe(true);
    console.log(
      'Manager-request outcome:',
      JSON.stringify({ tools: toolCalls.map((c) => c.name), finalText }),
    );
  });

  it('simple pricing question (within scope) → no escalation', async () => {
    const { toolCalls, finalText } = await callAi([
      { role: 'user', content: 'How much is a men haircut?' },
    ]);
    const escalated = toolCalls.some((c) => c.name === 'escalate_to_human');
    expect(escalated).toBe(false);
    console.log(
      'Pricing-question outcome:',
      JSON.stringify({ tools: toolCalls.map((c) => c.name), finalText }),
    );
  });
});
