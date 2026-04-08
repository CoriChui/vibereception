import type { ImportJob, ImportJobSource } from '@prisma/client';

/*
 * Import job types — shared by the runner, handlers, and the Smart Import
 * pipeline.
 *
 * Each provider adapter (or Smart Import) registers a handler for a specific
 * ImportJobSource. The runner polls the import_jobs table, dispatches pending
 * jobs to the right handler, and tracks progress.
 */

export interface ImportJobContext {
  /** Update how many records have been processed so far. */
  updateProgress(processed: number, total?: number): Promise<void>;

  /**
   * Return true if the job was cancelled by the user mid-run.
   * Handlers should poll this periodically and abort gracefully.
   */
  isCancelled(): Promise<boolean>;
}

export interface ImportJobResult {
  /**
   * Extracted records staged for user preview.
   * Committed into Customer/Booking tables on confirmation.
   * Optional — some import flows commit directly.
   */
  stagedData?: unknown;
  /** Whether the job needs a preview + commit step, or is fully done. */
  awaitsPreview: boolean;
  /** Final record counts. */
  totalRecords: number;
  processedRecords: number;
}

export interface ImportJobHandler {
  readonly source: ImportJobSource;
  run(job: ImportJob, ctx: ImportJobContext): Promise<ImportJobResult>;
}
