import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';

/*
 * AiLoggerService — fire-and-forget NDJSON logger for AI interactions.
 *
 * Appends one JSON entry per AI request to services/api/logs/ai.log. Each
 * entry captures the full system prompt, input messages, every tool-call
 * iteration, token usage, the final text response, and any error. This is
 * a temporary facility — the plan is to feed these entries into an
 * internal admin page later. Until then, tail the file:
 *
 *     tail -f services/api/logs/ai.log | jq .
 *
 * The logger is deliberately fire-and-forget: callers call `log()` and
 * continue immediately. A failure to write the log file must never block
 * or break an AI response — the write happens in a detached promise and
 * any error is swallowed (after being surfaced to the Nest Logger at warn
 * level) so the conversation pipeline stays unaffected.
 *
 * No rotation yet. The file grows until manually truncated or until the
 * admin-page integration replaces this.
 */

export interface AiLogIteration {
  /** Anthropic stop_reason for this iteration (tool_use | end_turn | max_tokens | …). */
  stopReason: string;
  /** Wall-clock time for the Claude API call in this iteration. */
  llmCallMs: number;
  /** Wall-clock time for the tool handler (only present on tool_use iterations). */
  toolCallMs?: number;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    /** Tokens written to the prompt cache on this call (cache MISS / write). */
    cacheCreationTokens?: number;
    /** Tokens read from the prompt cache on this call (cache HIT). */
    cacheReadTokens?: number;
  };
  /** Present on tool_use iterations. */
  toolCall?: { name: string; input: unknown; result: string };
  /** Present on end_turn iterations. */
  text?: string;
}

export interface AiLogEntry {
  ts: string;
  requestId: string;
  durationMs: number;
  model: string;
  source?: string;
  salonId?: string;
  conversationId?: string;
  systemPrompt: string;
  inputMessages: Array<{ role: string; content: string }>;
  iterations: AiLogIteration[];
  finalText: string | null;
  error?: { message: string; stack?: string };
}

@Injectable()
export class AiLoggerService {
  private readonly logger = new Logger(AiLoggerService.name);
  private readonly logPath: string;
  private ensureDirPromise: Promise<void> | null = null;

  constructor() {
    // Resolved relative to the API process cwd — in dev that's
    // services/api/, so the final path is services/api/logs/ai.log.
    // No env var yet (see class-level comment).
    this.logPath = path.resolve(process.cwd(), 'logs', 'ai.log');
  }

  /**
   * Append a log entry. Returns immediately; the actual write happens in
   * the background. Safe to call from hot paths — errors are swallowed.
   */
  log(entry: AiLogEntry): void {
    void this.writeEntry(entry);
  }

  private async writeEntry(entry: AiLogEntry): Promise<void> {
    try {
      await this.ensureLogDir();
      const line = JSON.stringify(entry) + '\n';
      await fs.appendFile(this.logPath, line, 'utf8');
    } catch (err) {
      this.logger.warn(
        `Failed to write AI log entry (${entry.requestId}): ${(err as Error).message}`,
      );
    }
  }

  private ensureLogDir(): Promise<void> {
    if (this.ensureDirPromise) return this.ensureDirPromise;
    this.ensureDirPromise = fs
      .mkdir(path.dirname(this.logPath), { recursive: true })
      .then(() => undefined);
    return this.ensureDirPromise;
  }
}
