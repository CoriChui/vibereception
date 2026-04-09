# Playground: Persistent History, Optimistic UI & Streaming

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Playground feel like a real chat — persist conversation across page navigations, show user messages instantly, and stream AI tokens as they arrive.

**Architecture:** Add a GET `/api/playground/history` endpoint for loading existing sandbox conversations. Convert the POST `/api/playground/try` endpoint from returning a JSON response to streaming Server-Sent Events (SSE). Add a `generateResponseStream` method to `AnthropicService` that uses the Anthropic SDK's `client.messages.stream()` per iteration in the tool-use loop, emitting text deltas via a callback. The frontend loads history on mount via `useQuery`, appends the user message optimistically on send, then consumes the SSE stream via `fetch` + `ReadableStream` to render tokens incrementally.

**Tech Stack:** Anthropic SDK streaming (`client.messages.stream()`), NestJS `@Res()` for raw SSE writing, `fetch` + `ReadableStream` + `TextDecoder` on frontend.

---

## File Map

| File | Action | Responsibility |
|------|--------|---------------|
| `services/api/src/modules/conversation/playground.controller.ts` | Modify | Add `GET /history`, convert `POST /try` to SSE stream |
| `services/api/src/modules/conversation/anthropic.service.ts` | Modify | Add `generateResponseStream()` with `onTextDelta` callback |
| `apps/web/src/lib/api-client.ts` | Modify | Add `playgroundApi.history()`, add `playgroundApi.sendStream()` |
| `apps/web/src/pages/dashboard/playground.tsx` | Modify | Load history on mount, optimistic user message, consume SSE stream |

---

### Task 1: Backend — Add `generateResponseStream` to AnthropicService

**Files:**
- Modify: `services/api/src/modules/conversation/anthropic.service.ts`

This adds a streaming variant of `generateResponse` that uses the Anthropic SDK's `client.messages.stream()` and emits text deltas via callback. The tool-use loop works identically — only the final text iteration is streamed token-by-token. Tool-use iterations use non-streaming `messages.create()` because there's nothing useful to stream while the AI is deciding to call a tool.

- [ ] **Step 1: Add `generateResponseStream` method**

Add this method after the existing `generateResponse` method (after line ~464):

```typescript
/**
 * Streaming variant of generateResponse. Identical tool-use loop, but
 * the final text response is streamed token-by-token via onTextDelta.
 * Tool-use iterations remain non-streaming (nothing useful to stream
 * while the AI is deciding to call a tool).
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
): Promise<string> {
  if (!this.client) {
    throw new Error('Anthropic client not configured');
  }

  this.logger.debug(
    `Generating streamed response with ${messages.length} messages in history`,
  );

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

  const tools = options.tools;
  const onToolCall = options.onToolCall;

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
      source: options.logContext?.source,
      salonId: options.logContext?.salonId,
      conversationId: options.logContext?.conversationId,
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

      // Use streaming for every iteration — text deltas during tool-use
      // iterations are typically empty or a short preamble ("Let me check
      // that for you...") which is fine to stream to the user.
      const stream = this.client.messages.stream({
        model: this.model,
        max_tokens: 1024,
        system: systemBlocks,
        messages: anthropicMessages,
        ...(tools && tools.length > 0 ? { tools } : {}),
      });

      // Emit text deltas as they arrive
      stream.on('text', (text) => {
        options.onTextDelta(text);
      });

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
        const toolUseBlock = response.content.find(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        );

        if (!toolUseBlock) {
          throw new Error('stop_reason is tool_use but no tool_use block found');
        }

        this.logger.debug(`Tool call: ${toolUseBlock.name}`);

        const toolCallStartedAt = Date.now();
        const toolResult = await onToolCall(
          toolUseBlock.name,
          toolUseBlock.input as Record<string, unknown>,
        );
        const toolCallMs = Date.now() - toolCallStartedAt;

        logIterations.push({
          stopReason: 'tool_use',
          llmCallMs,
          toolCallMs,
          usage,
          toolCall: {
            name: toolUseBlock.name,
            input: toolUseBlock.input,
            result: toolResult,
          },
        });

        anthropicMessages.push({ role: 'assistant', content: response.content });
        anthropicMessages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: toolUseBlock.id,
              content: toolResult,
            },
          ],
        });

        continue;
      }

      // end_turn — extract final text
      const textBlock = response.content.find(
        (block): block is Anthropic.TextBlock => block.type === 'text',
      );
      if (!textBlock) {
        throw new Error('No text content in Anthropic response');
      }

      logIterations.push({
        stopReason: response.stop_reason ?? 'end_turn',
        llmCallMs,
        usage,
        text: textBlock.text,
      });
      finalText = textBlock.text;
      return textBlock.text;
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
```

- [ ] **Step 2: Typecheck**

Run: `pnpm --filter @receptionist/api check-types`
Expected: Clean (no errors)

- [ ] **Step 3: Commit**

```bash
git add services/api/src/modules/conversation/anthropic.service.ts
git commit -m "feat(playground): add generateResponseStream with text delta callback"
```

---

### Task 2: Backend — Add GET `/history` endpoint + convert POST `/try` to SSE

**Files:**
- Modify: `services/api/src/modules/conversation/playground.controller.ts`

The `GET /history` endpoint returns the current sandbox conversation (if any) so the frontend can restore state on page load. The `POST /try` endpoint is converted from a JSON response to an SSE stream with three event types:
- `text_delta` — a chunk of streamed text
- `tool_call` — a tool is being executed (frontend can show a "checking..." indicator)
- `done` — final event with full message list, handoff state, and conversationId

- [ ] **Step 1: Add imports and update controller**

Replace the entire `playground.controller.ts` with:

```typescript
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConversationChannel, type User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import type { Response } from 'express';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ConversationService } from './conversation.service.js';

const SANDBOX_EXTERNAL_USER_ID = 'playground-tester';
const SANDBOX_EXTERNAL_USER_NAME = 'You (Playground)';
const MAX_TURNS = 3;
const MAX_VISIBLE = MAX_TURNS * 2; // user + assistant per turn

interface TryMessageBody {
  message: string;
}

@ApiTags('playground')
@Controller('playground')
export class PlaygroundController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly conversationService: ConversationService,
  ) {}

  private async getSalonForUser(userId: string) {
    const salon = await this.prisma.salon.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    return salon;
  }

  /**
   * Trim the conversation to the last MAX_TURNS exchange turns.
   * Returns the trimmed message list.
   */
  private async trimAndFetch(conversationId: string) {
    const allMsgs = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, role: true, createdAt: true },
    });
    const visible = allMsgs.filter(
      (m) => m.role === 'USER' || m.role === 'ASSISTANT',
    );
    if (visible.length > MAX_VISIBLE) {
      const cutoff = visible[visible.length - MAX_VISIBLE].createdAt;
      await this.prisma.message.deleteMany({
        where: {
          conversationId,
          createdAt: { lt: cutoff },
        },
      });
    }

    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    return conversation?.messages ?? [];
  }

  @Get('history')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Load the current sandbox conversation (if any)' })
  async history(@CurrentUser() user: User) {
    const salon = await this.getSalonForUser(user.id);

    const conversation = await this.prisma.conversation.findFirst({
      where: { salonId: salon.id, isSandbox: true },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });

    return ApiResponseDto.ok({
      conversationId: conversation?.id ?? null,
      messages: conversation?.messages ?? [],
    });
  }

  @Post('try')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Send a test message through the AI pipeline (SSE stream)' })
  async tryMessage(
    @CurrentUser() user: User,
    @Body() body: TryMessageBody,
    @Res() res: Response,
  ) {
    const message = (body?.message ?? '').trim();
    if (!message) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.VALIDATION.INVALID_INPUT,
            message: 'message is required',
            field: 'message',
          },
        ],
      });
    }

    const salon = await this.getSalonForUser(user.id);

    // SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // disable nginx buffering
    res.flushHeaders();

    const sendEvent = (type: string, data: unknown) => {
      res.write(`data: ${JSON.stringify({ type, ...data as Record<string, unknown> })}\n\n`);
    };

    try {
      const result = await this.conversationService.processInboundMessageStream({
        salonId: salon.id,
        externalUserId: SANDBOX_EXTERNAL_USER_ID,
        externalUserName: SANDBOX_EXTERNAL_USER_NAME,
        channel: ConversationChannel.INSTAGRAM,
        content: message,
        externalMessageId: `playground_${Date.now()}`,
        isSandbox: true,
        onTextDelta: (text: string) => sendEvent('text_delta', { text }),
        onToolCall: (name: string) => sendEvent('tool_call', { name }),
      });

      const messages = await this.trimAndFetch(result.conversationId);

      sendEvent('done', {
        conversationId: result.conversationId,
        assistantMessage: result.assistantContent,
        handedOff: result.handedOff ?? false,
        messages,
      });
    } catch (err) {
      sendEvent('error', {
        message: err instanceof Error ? err.message : 'Internal server error',
      });
    } finally {
      res.end();
    }
  }

  @Delete('reset')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Clear the sandbox conversation for the current salon' })
  async reset(@CurrentUser() user: User) {
    const salon = await this.getSalonForUser(user.id);

    await this.prisma.$transaction([
      this.prisma.conversation.deleteMany({
        where: { salonId: salon.id, isSandbox: true },
      }),
      this.prisma.booking.deleteMany({
        where: { salonId: salon.id, isSandbox: true },
      }),
      this.prisma.customer.deleteMany({
        where: { salonId: salon.id, isSandbox: true },
      }),
    ]);

    return ApiResponseDto.ok({ reset: true });
  }
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm --filter @receptionist/api check-types`
Expected: Will fail — `processInboundMessageStream` doesn't exist yet. That's Task 3.

---

### Task 3: Backend — Add `processInboundMessageStream` to ConversationService

**Files:**
- Modify: `services/api/src/modules/conversation/conversation.service.ts`

This is a thin variant of `processInboundMessage` that passes `onTextDelta` and `onToolCall` callbacks through to `AnthropicService.generateResponseStream`. Everything else (conversation lookup, message saving, tool dispatch, handoff) is identical.

- [ ] **Step 1: Add `processInboundMessageStream` method**

Add this method directly after the existing `processInboundMessage` method. It reuses all the same internal logic but calls `generateResponseStream` instead of `generateResponse`.

Find the line where `processInboundMessage` returns its result (around line 330-340, the `return { conversationId, ... }` block) and after the closing brace of that method, add:

```typescript
/**
 * Streaming variant of processInboundMessage. Identical conversation
 * setup, message saving, and tool dispatch — but uses the streaming
 * Anthropic call so the Playground can emit SSE text deltas.
 */
async processInboundMessageStream(
  params: InboundMessageParams & {
    onTextDelta: (text: string) => void;
    onToolCall?: (name: string) => void;
  },
): Promise<{
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string | null;
  assistantContent: string | null;
  handedOff: boolean;
}> {
  const {
    salonId,
    externalUserId,
    externalUserName,
    channel,
    content,
    externalMessageId,
    isSandbox = false,
    onTextDelta,
    onToolCall: onToolCallNotify,
  } = params;

  // 1-4: Identical to processInboundMessage
  const salon = await this.prisma.salon.findUnique({
    where: { id: salonId },
    include: salonWithActiveServicesInclude,
  });
  if (!salon) {
    throw new NotFoundException({
      errors: [{ code: ErrorCodes.CONVERSATION.SALON_NOT_FOUND, message: 'Salon not found' }],
    });
  }

  const conversation = await this.findOrCreateConversation(
    salonId, externalUserId, externalUserName, channel, isSandbox,
  );

  let lead: Awaited<ReturnType<LeadService['findOrCreateLead']>> | null = null;
  try {
    lead = await this.leadService.findOrCreateLead({
      salonId, externalUserId, externalUserName, channel,
    });
  } catch (err) {
    this.logger.error('Failed to find or create lead', err);
  }

  const userMessage = await this.prisma.message.create({
    data: {
      conversationId: conversation.id,
      content,
      role: MessageRole.USER,
      ...(externalMessageId !== undefined && { externalMessageId }),
    },
  });

  if (conversation.status === ConversationStatus.HANDOFF) {
    this.logger.log(
      `Conversation ${conversation.id} is in HANDOFF — message queued for staff, skipping AI`,
    );
    return {
      conversationId: conversation.id,
      userMessageId: userMessage.id,
      assistantMessageId: null,
      assistantContent: null,
      handedOff: true,
    };
  }

  // 5-8: Load history, build prompt, build messages
  const history = await this.prisma.message.findMany({
    where: { conversationId: conversation.id },
    orderBy: { createdAt: 'asc' },
  });

  const bookingCapabilities = await this.bookingService
    .getCapabilities(salonId)
    .catch(() => null);
  const hasBooking = bookingCapabilities?.canCheckAvailability ?? false;
  const bookingTier = bookingCapabilities?.tier ?? 'manual';

  const systemPrompt = this.anthropic.buildSystemPrompt(
    {
      name: salon.name,
      description: salon.description,
      tone: salon.tone,
      businessHours: salon.businessHours,
      timezone: salon.timezone,
      services: salon.services.map((svc) => ({
        name: svc.name,
        description: svc.description,
        price: svc.price.toString(),
        durationMinutes: svc.durationMinutes,
      })),
    },
    { hasBooking, bookingTier },
  );

  const redactBookingLinks = bookingTier === 'link';
  const llmMessages = history
    .filter((msg) => msg.role === MessageRole.USER || msg.role === MessageRole.ASSISTANT)
    .map((msg) => ({
      role: msg.role === MessageRole.USER ? ('user' as const) : ('assistant' as const),
      content:
        redactBookingLinks && msg.role === MessageRole.ASSISTANT
          ? msg.content.replace(
              /https?:\/\/[^\s]+/g,
              '[link expired — call book_appointment for a fresh one]',
            )
          : msg.content,
    }));

  // 9-10: Tools + handoff tracking
  const tools = hasBooking ? [...HANDOFF_TOOLS, ...BOOKING_TOOLS] : [...HANDOFF_TOOLS];
  let handoffTriggered = false;

  // 11: Tool call handler — identical to processInboundMessage
  const handleToolCall = async (name: string, input: Record<string, unknown>): Promise<string> => {
    // Notify frontend that a tool is being called
    onToolCallNotify?.(name);

    if (name === 'request_handoff') {
      const reason = (input.reason as string | undefined) ?? 'No reason provided';
      try {
        await this.triggerHandoff(conversation.id, salonId, reason);
        handoffTriggered = true;
      } catch (err) {
        this.logger.error('triggerHandoff failed during tool call', err);
      }
      return JSON.stringify({
        success: true,
        message: 'Handoff triggered. Staff will follow up.',
      });
    }

    if (name === 'check_availability') {
      try {
        const slots = await this.bookingService.listAvailability(salonId, {
          start: new Date(input.start_time as string),
          end: new Date(input.end_time as string),
        });
        return JSON.stringify({
          slots: slots.slice(0, 20).map((s) => ({
            start: s.start.toISOString(),
            end: s.end.toISOString(),
          })),
          count: slots.length,
        });
      } catch (err) {
        this.logger.error('check_availability failed', err);
        return JSON.stringify({
          error: 'Could not check availability',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (name === 'book_appointment') {
      try {
        const serviceName = input.service_name as string;
        const service = salon.services.find(
          (s) => s.name.toLowerCase() === serviceName.toLowerCase(),
        );
        const result = await this.bookingService.createBookingOrLink(salonId, {
          serviceId: service?.id,
          serviceName,
          durationMinutes: (input.duration_minutes as number) ?? service?.durationMinutes ?? 60,
          startTime: new Date(input.start_time as string),
          customerName: input.customer_name as string | undefined,
          customerInstagramId: externalUserId,
          conversationId: conversation.id,
          notes: input.notes as string | undefined,
          isSandbox,
        });
        return JSON.stringify(result);
      } catch (err) {
        this.logger.error('book_appointment failed', err);
        return JSON.stringify({
          error: 'Could not create booking',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (name === 'list_services') {
      return JSON.stringify({
        services: salon.services.map((s) => ({
          name: s.name,
          price: s.price.toString(),
          durationMinutes: s.durationMinutes,
          description: s.description,
        })),
      });
    }

    return JSON.stringify({ error: 'Unknown tool' });
  };

  // 12: Call streaming variant
  let assistantContent: string;
  try {
    assistantContent = await this.anthropic.generateResponseStream(systemPrompt, llmMessages, {
      tools,
      onToolCall: handleToolCall,
      onTextDelta,
      logContext: {
        salonId: salon.id,
        conversationId: conversation.id,
        source: isSandbox ? 'playground' : channel,
      },
    });
  } catch (err) {
    this.logger.error('AI generation failed', err);
    throw new InternalServerErrorException({
      errors: [
        {
          code: ErrorCodes.CONVERSATION.AI_GENERATION_FAILED,
          message: 'Failed to generate AI response',
        },
      ],
    });
  }

  // 13: Save assistant message
  const assistantMessage = await this.prisma.message.create({
    data: {
      conversationId: conversation.id,
      content: assistantContent,
      role: MessageRole.ASSISTANT,
    },
  });

  // 14: Update lead status
  if (lead) {
    try {
      await this.prisma.lead.update({
        where: { id: lead.id },
        data: { status: handoffTriggered ? LeadStatus.HANDOFF : LeadStatus.ENGAGED },
      });
    } catch {
      // Non-critical — don't fail the conversation
    }
  }

  return {
    conversationId: conversation.id,
    userMessageId: userMessage.id,
    assistantMessageId: assistantMessage.id,
    assistantContent,
    handedOff: handoffTriggered,
  };
}
```

**Note:** This method duplicates the tool-call handler from `processInboundMessage`. That's intentional for now — the non-streaming path (used by the real Instagram webhook) must not be touched. Once streaming is validated in production, the two can be consolidated by extracting the shared tool handler into a private method.

- [ ] **Step 2: Verify `InboundMessageParams` type is accessible**

The type `InboundMessageParams` is the parameter shape of `processInboundMessage`. Check if it's already an extracted type. If `processInboundMessage` uses an inline object type, extract it:

Find the method signature of `processInboundMessage` and check if the param type is named. If it's inline, add this above the method:

```typescript
interface InboundMessageParams {
  salonId: string;
  externalUserId: string;
  externalUserName: string;
  channel: ConversationChannel;
  content: string;
  externalMessageId?: string;
  isSandbox?: boolean;
}
```

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @receptionist/api check-types`
Expected: Clean

- [ ] **Step 4: Commit**

```bash
git add services/api/src/modules/conversation/conversation.service.ts services/api/src/modules/conversation/playground.controller.ts services/api/src/modules/conversation/anthropic.service.ts
git commit -m "feat(playground): SSE streaming endpoint + history loader"
```

---

### Task 4: Frontend — Update API client

**Files:**
- Modify: `apps/web/src/lib/api-client.ts`

Add `playgroundApi.history()` for loading saved conversations and `playgroundApi.sendStream()` that returns a `ReadableStream` reader for SSE consumption.

- [ ] **Step 1: Add types and methods**

Find the `playgroundApi` object (around line 552) and replace it entirely:

```typescript
export interface PlaygroundHistoryResponse {
  conversationId: string | null;
  messages: PlaygroundMessage[];
}

export interface PlaygroundStreamEvent {
  type: 'text_delta' | 'tool_call' | 'done' | 'error';
  text?: string;
  name?: string;
  conversationId?: string;
  assistantMessage?: string | null;
  handedOff?: boolean;
  messages?: PlaygroundMessage[];
  message?: string; // error message
}

export const playgroundApi = {
  /** Load the current sandbox conversation (if any). */
  history(): Promise<PlaygroundHistoryResponse> {
    return apiClient<PlaygroundHistoryResponse>('/playground/history');
  },

  /**
   * Send a test message and receive an SSE stream of events.
   * Returns an async generator that yields PlaygroundStreamEvents.
   */
  async *sendStream(message: string): AsyncGenerator<PlaygroundStreamEvent> {
    const BASE_URL = import.meta.env.VITE_API_URL || '/api';
    const token = localStorage.getItem('auth_token');

    const response = await fetch(`${BASE_URL}/playground/try`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message }),
    });

    if (!response.ok || !response.body) {
      throw new Error(`Playground request failed: ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // SSE format: "data: {...}\n\n"
        const lines = buffer.split('\n\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          try {
            const event = JSON.parse(trimmed.slice(6)) as PlaygroundStreamEvent;
            yield event;
          } catch {
            // Skip malformed events
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },

  /** Clear the sandbox conversation + any sandbox bookings/customers. */
  reset(): Promise<{ reset: boolean }> {
    return apiClient<{ reset: boolean }>('/playground/reset', {
      method: 'DELETE',
    });
  },
};
```

- [ ] **Step 2: Remove old types that are no longer needed**

Remove the `PlaygroundTryResponse` interface (the old non-streaming response type) since `sendStream` replaces `send`. The `done` event in the stream carries the same data.

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @receptionist/web check-types`
Expected: Will fail — `playground.tsx` still references old `playgroundApi.send`. That's Task 5.

---

### Task 5: Frontend — Rewrite Playground page

**Files:**
- Modify: `apps/web/src/pages/dashboard/playground.tsx`

Three behavioral changes:
1. **Load history on mount** — `useQuery` fetches `/playground/history`, populates messages
2. **Optimistic user message** — append user bubble immediately on send (before API responds)
3. **Stream tokens** — consume `sendStream()` async generator, append text deltas to a growing assistant message

- [ ] **Step 1: Rewrite the page component**

Replace the entire `PlaygroundPage` function (keep the `MessageBubble` and `renderMessageContent` functions unchanged at the bottom):

```tsx
export default function PlaygroundPage() {
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<PlaygroundMessage[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [handedOff, setHandedOff] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const threadEndRef = useRef<HTMLDivElement>(null);

  // Load existing sandbox conversation on mount
  const { data: historyData } = useQuery({
    queryKey: ['playground', 'history'],
    queryFn: () => playgroundApi.history(),
    staleTime: Infinity, // Only fetch once on mount; mutations update local state
  });

  // Seed messages from history on first load
  useEffect(() => {
    if (historyData?.messages?.length) {
      setMessages(historyData.messages);
    }
  }, [historyData]);

  // Auto-scroll to bottom when messages change or streaming text updates
  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingText]);

  const resetMutation = useMutation({
    mutationFn: () => playgroundApi.reset(),
    onSuccess: () => {
      setMessages([]);
      setHandedOff(false);
      setStreamingText(null);
      setInput('');
      void queryClient.invalidateQueries({ queryKey: ['playground', 'history'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
  });

  const isResetting = resetMutation.isPending;
  const hasConversation = messages.length > 0 || streamingText !== null;

  const visibleMessages = useMemo(
    () => messages.filter((m) => m.role === 'USER' || m.role === 'ASSISTANT'),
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

    // Start streaming
    setStreamingText('');

    try {
      for await (const event of playgroundApi.sendStream(trimmed)) {
        if (event.type === 'text_delta' && event.text) {
          setStreamingText((prev) => (prev ?? '') + event.text);
        } else if (event.type === 'done') {
          // Replace all messages with the authoritative server state
          setMessages(event.messages ?? []);
          setHandedOff(event.handedOff ?? false);
          setStreamingText(null);
        } else if (event.type === 'error') {
          setStreamingText(null);
        }
      }
    } catch {
      setStreamingText(null);
    } finally {
      setIsSending(false);
    }
  }

  function handleSuggestedPrompt(prompt: string) {
    if (isSending) return;
    setInput(prompt);
    // Can't call handleSend() directly since setInput is async;
    // instead, duplicate the core logic inline
    setIsSending(true);
    setInput('');
    setHandedOff(false);
    const optimisticUserMsg: PlaygroundMessage = {
      id: `optimistic_${Date.now()}`,
      role: 'USER',
      content: prompt,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    setStreamingText('');

    (async () => {
      try {
        for await (const event of playgroundApi.sendStream(prompt)) {
          if (event.type === 'text_delta' && event.text) {
            setStreamingText((prev) => (prev ?? '') + event.text);
          } else if (event.type === 'done') {
            setMessages(event.messages ?? []);
            setHandedOff(event.handedOff ?? false);
            setStreamingText(null);
          } else if (event.type === 'error') {
            setStreamingText(null);
          }
        }
      } catch {
        setStreamingText(null);
      } finally {
        setIsSending(false);
      }
    })();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  return (
    <div className="p-10 space-y-10 max-w-4xl">
      <PageHeader
        title="Playground"
        description="Try your AI with realistic customer messages. Nothing here affects your real metrics, bookings, or customers — it's a safe space to preview how VibeReception will reply when a customer DMs your Instagram."
      />

      {/* Suggested prompts */}
      {!hasConversation && (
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
          {/* Streaming assistant message */}
          {streamingText !== null && (
            <div className={cn('flex items-start gap-4')}>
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
                  renderMessageContent(streamingText)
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
          {/* Handoff notice */}
          {handedOff && !isSending && (
            <div className="flex items-start gap-4 pl-[34px]">
              <div className="flex flex-col gap-1 border-l-2 border-accent/40 pl-4">
                <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-accent">
                  Handoff triggered
                </p>
                <p className="text-[12px] leading-relaxed text-muted-foreground">
                  The AI decided this conversation needs a human — in
                  production, a holding message would go out to the customer
                  and you'd get a notification email. In Playground these
                  side effects are suppressed.
                </p>
              </div>
            </div>
          )}
          <div ref={threadEndRef} />
        </div>
      )}

      {/* Input row */}
      <div className="space-y-4 border-t border-border pt-8">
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
```

- [ ] **Step 2: Update imports**

Update the imports at the top of the file — add `useQuery` and the new API types, remove `useMutation` for send (replaced by manual async), keep `useMutation` for reset:

```tsx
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
```

- [ ] **Step 3: Typecheck both packages**

Run: `pnpm --filter @receptionist/web check-types && pnpm --filter @receptionist/api check-types`
Expected: Clean

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/pages/dashboard/playground.tsx apps/web/src/lib/api-client.ts
git commit -m "feat(playground): persistent history, optimistic UI, streaming tokens"
```

---

### Task 6: Verify end-to-end

- [ ] **Step 1: Start dev servers**

Run: `turbo dev` (if not already running)

- [ ] **Step 2: Test history persistence**

1. Open Playground, send a message, see the AI stream its response
2. Navigate to Settings, then back to Playground
3. Previous conversation should still be visible (loaded from GET /history)

- [ ] **Step 3: Test optimistic user message**

1. Type a message and send
2. User bubble should appear IMMEDIATELY (before AI starts responding)
3. AI response should stream in token-by-token below the user bubble

- [ ] **Step 4: Test streaming**

1. Send a message that triggers a tool call (e.g. "Book a haircut tomorrow at 3pm")
2. Should see the AI start typing (possibly a preamble), then the tool executes, then final text streams in
3. After `done` event, the full message list replaces optimistic state

- [ ] **Step 5: Test clear conversation**

1. Click "Clear Conversation"
2. All messages removed, suggested prompts reappear
3. Navigate away and back — Playground is empty

- [ ] **Step 6: Check AI log**

Run: `tail -1 services/api/logs/ai.log | jq '{ts, tools: [.iterations[].toolCall.name // empty], finalText: .finalText[:80]}'`
Verify the log still captures the full exchange correctly.
