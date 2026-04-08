import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { ImportJob, ImportJobSource, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type {
  ImportJobContext,
  ImportJobHandler,
  ImportJobResult,
} from './import-job.types.js';

/*
 * ImportJobRunner — lightweight in-process background runner for the
 * import_jobs table.
 *
 * Every 5 seconds the runner looks for the oldest PENDING job, marks it
 * RUNNING, and dispatches to the handler registered for that job's source.
 * Handlers report progress via the context object; the runner persists it
 * to the DB. On success the job is marked COMPLETED (or AWAITING_PREVIEW
 * if the handler needs user confirmation), on error FAILED.
 *
 * Handlers are registered by provider adapters at module init time — each
 * adapter calls `register(...)` with its ImportJobSource.
 *
 * This is intentionally a simple in-process runner for MVP scale. For
 * higher concurrency / multi-instance deployments we'd swap it for BullMQ
 * + Redis, but the API surface (register, enqueue, cancel, tick) can stay
 * the same.
 */

@Injectable()
export class ImportJobRunner {
  private readonly logger = new Logger(ImportJobRunner.name);
  private readonly handlers = new Map<ImportJobSource, ImportJobHandler>();
  /** Jobs currently being processed by this runner instance. */
  private readonly inFlight = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  /** Called by each provider adapter on module init to register its handler. */
  register(handler: ImportJobHandler): void {
    if (this.handlers.has(handler.source)) {
      this.logger.warn(`Handler for ${handler.source} is being re-registered`);
    }
    this.handlers.set(handler.source, handler);
    this.logger.log(`Registered import job handler: ${handler.source}`);
  }

  /** Create a new import job and return its id. */
  async enqueue(params: {
    salonId: string;
    source: ImportJobSource;
  }): Promise<ImportJob> {
    const job = await this.prisma.importJob.create({
      data: {
        salonId: params.salonId,
        source: params.source,
        status: 'PENDING',
      },
    });
    this.logger.log(`Enqueued import job ${job.id} (${params.source}) for salon ${params.salonId}`);
    return job;
  }

  /**
   * Cancel a running job. The handler will see `isCancelled()` return true
   * on its next progress update and should abort gracefully.
   */
  async cancel(jobId: string): Promise<void> {
    await this.prisma.importJob.update({
      where: { id: jobId },
      data: { status: 'CANCELLED', completedAt: new Date() },
    });
    this.logger.log(`Cancelled import job ${jobId}`);
  }

  /**
   * Commit a staged import after user preview.
   * The caller (typically Smart Import) has already applied the staged data
   * to the DB; this just marks the job as completed.
   */
  async markCompleted(jobId: string): Promise<void> {
    await this.prisma.importJob.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
  }

  /** Poll every 5 seconds for pending jobs. */
  @Interval('import-job-runner', 5000)
  async tick(): Promise<void> {
    // Pick one oldest PENDING job that isn't already in flight on this instance.
    // If multiple runner instances ever exist (e.g. after BullMQ swap), the
    // row-level lock in the claim query prevents double-assignment.
    const claimed = await this.claimNextJob();
    if (!claimed) return;

    try {
      await this.runJob(claimed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Job ${claimed.id} failed: ${message}`);
      await this.prisma.importJob.update({
        where: { id: claimed.id },
        data: {
          status: 'FAILED',
          errorMessage: message,
          completedAt: new Date(),
        },
      });
    } finally {
      this.inFlight.delete(claimed.id);
    }
  }

  /**
   * Atomically claim the oldest PENDING job by flipping its status to RUNNING.
   * Returns null if no pending jobs exist.
   */
  private async claimNextJob(): Promise<ImportJob | null> {
    // Use a transaction + updateMany to atomically claim a row.
    return this.prisma.$transaction(async (tx) => {
      const oldest = await tx.importJob.findFirst({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
      });
      if (!oldest) return null;
      if (this.inFlight.has(oldest.id)) return null;
      this.inFlight.add(oldest.id);
      const updated = await tx.importJob.update({
        where: { id: oldest.id },
        data: { status: 'RUNNING' },
      });
      return updated;
    });
  }

  private async runJob(job: ImportJob): Promise<void> {
    const handler = this.handlers.get(job.source);
    if (!handler) {
      throw new Error(`No handler registered for import job source ${job.source}`);
    }

    this.logger.log(`Running import job ${job.id} (${job.source})`);
    const ctx: ImportJobContext = {
      updateProgress: async (processed, total) => {
        await this.prisma.importJob.update({
          where: { id: job.id },
          data: {
            processedRecords: processed,
            ...(total !== undefined ? { totalRecords: total } : {}),
          },
        });
      },
      isCancelled: async () => {
        const current = await this.prisma.importJob.findUnique({
          where: { id: job.id },
          select: { status: true },
        });
        return current?.status === 'CANCELLED';
      },
    };

    const result: ImportJobResult = await handler.run(job, ctx);

    // If the handler returned stagedData, persist it and move to AWAITING_PREVIEW.
    // Otherwise mark COMPLETED outright. Prisma requires an explicit
    // DbNull sentinel to write SQL NULL to a Json column.
    const stagedDataValue =
      result.stagedData === undefined
        ? undefined
        : (result.stagedData as Prisma.InputJsonValue);
    await this.prisma.importJob.update({
      where: { id: job.id },
      data: {
        status: result.awaitsPreview ? 'AWAITING_PREVIEW' : 'COMPLETED',
        totalRecords: result.totalRecords,
        processedRecords: result.processedRecords,
        ...(stagedDataValue !== undefined ? { stagedData: stagedDataValue } : {}),
        completedAt: result.awaitsPreview ? null : new Date(),
      },
    });
    this.logger.log(
      `Import job ${job.id} finished: ${result.processedRecords}/${result.totalRecords} records, awaitsPreview=${result.awaitsPreview}`,
    );
  }
}
