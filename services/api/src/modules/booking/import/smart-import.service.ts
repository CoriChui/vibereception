import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { DateTime } from 'luxon';
import {
  BookingCreatedVia,
  BookingStatus,
  type ImportJob,
  type ImportJobSource,
  type Prisma,
} from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { ImportJobRunner } from './import-job-runner.service.js';
import type { ImportJobContext, ImportJobHandler, ImportJobResult } from './import-job.types.js';
import { ExtractorService, type ExtractedBooking } from './extractor.service.js';
import { normalizeCsv } from './normalizers/csv.normalizer.js';
import { normalizePasteText } from './normalizers/paste-text.normalizer.js';
import { normalizePdf, PdfHasNoTextError } from './normalizers/pdf.normalizer.js';
import {
  ImageNormalizerService,
  isSupportedImageMediaType,
} from './normalizers/image.normalizer.js';

/*
 * SmartImportService — orchestrates the universal "Smart Import" pipeline
 * for unsupported booking systems.
 *
 * Flow:
 *   1. enqueue(): caller (the controller) hands off raw text + source. We
 *      stage the input on the import job row under stagedData.phase=input
 *      and create a PENDING import_jobs row.
 *   2. ImportJobRunner picks the job up and dispatches it to one of the
 *      handlers we register on init (one per Smart Import source).
 *   3. The handler normalizes the input → calls Haiku for extraction →
 *      stores the extracted records back on stagedData.phase=staged →
 *      returns awaitsPreview=true.
 *   4. The user previews the staged records on the frontend and either
 *      commits or cancels. commit() merges the records into the live
 *      Customer + Booking tables and marks the job COMPLETED.
 *
 * Supported sources: CSV, paste-text, PDF (text-layer), and image (via
 * Claude vision OCR). For PDF + image the raw upload is persisted on the
 * job as a base64 payload so the runner can pick it up asynchronously —
 * same contract as the text sources, just a different phase shape.
 */

const SUPPORTED_SOURCES: ImportJobSource[] = [
  'SMART_IMPORT_CSV',
  'SMART_IMPORT_PASTE',
  'SMART_IMPORT_PDF',
  'SMART_IMPORT_IMAGE',
];

interface InputPhasePayload {
  phase: 'input';
  rawText: string;
}

interface BinaryInputPayload {
  phase: 'binary-input';
  /** Base64-encoded upload — decoded back to Buffer on pickup. */
  base64: string;
  /** MIME type (e.g. application/pdf, image/png). */
  mediaType: string;
  /** Original filename for logging — never used as a URL. */
  filename?: string;
}

interface StagedPhasePayload {
  phase: 'staged';
  bookings: ExtractedBooking[];
  skipped: Array<{ reason: string; raw: string }>;
  tokenUsage: { inputTokens: number; outputTokens: number };
}

type StagedDataValue = InputPhasePayload | BinaryInputPayload | StagedPhasePayload;

@Injectable()
export class SmartImportService implements OnModuleInit, ImportJobHandler {
  private readonly logger = new Logger(SmartImportService.name);

  /** ImportJobHandler.source — we register the same handler instance under multiple sources via a wrapper. */
  readonly source: ImportJobSource = 'SMART_IMPORT_CSV';

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ImportJobRunner,
    private readonly extractor: ExtractorService,
    private readonly imageNormalizer: ImageNormalizerService,
  ) {}

  onModuleInit(): void {
    // Register one handler per supported source so the runner's source→handler
    // map dispatches both CSV and paste-text uploads to this same service.
    for (const source of SUPPORTED_SOURCES) {
      this.runner.register({
        source,
        run: (job, ctx) => this.run(job, ctx),
      });
    }
  }

  // ── Public API used by the controller ────────────────────────────

  /**
   * Stage a new Smart Import job. The raw text is persisted on the job row
   * so the runner can pick it up asynchronously even if the API restarts.
   */
  async enqueue(params: {
    salonId: string;
    source: ImportJobSource;
    rawText: string;
  }): Promise<ImportJob> {
    if (!SUPPORTED_SOURCES.includes(params.source)) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.IMPORT_FAILED,
            message: `Smart Import source ${params.source} is not yet supported`,
          },
        ],
      });
    }
    if (!params.rawText || params.rawText.trim().length === 0) {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.BOOKING.IMPORT_FAILED, message: 'No content provided to import' },
        ],
      });
    }

    const inputPayload: InputPhasePayload = { phase: 'input', rawText: params.rawText };
    const job = await this.prisma.importJob.create({
      data: {
        salonId: params.salonId,
        source: params.source,
        status: 'PENDING',
        stagedData: inputPayload as unknown as Prisma.InputJsonValue,
      },
    });
    this.logger.log(`Smart Import enqueued: job=${job.id} source=${params.source}`);
    return job;
  }

  /**
   * Stage a binary Smart Import job (PDF or image upload). We persist the
   * raw bytes as base64 on the job row so the background runner can pick it
   * up independently of this request. Logged as type + size only — never
   * the bytes themselves.
   */
  async enqueueBinary(params: {
    salonId: string;
    source: ImportJobSource;
    buffer: Buffer;
    mediaType: string;
    filename?: string;
  }): Promise<ImportJob> {
    if (params.source !== 'SMART_IMPORT_PDF' && params.source !== 'SMART_IMPORT_IMAGE') {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.IMPORT_FAILED,
            message: `Binary upload is not supported for source ${params.source}`,
          },
        ],
      });
    }
    if (!params.buffer || params.buffer.length === 0) {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.BOOKING.IMPORT_FAILED, message: 'No file content provided to import' },
        ],
      });
    }

    const payload: BinaryInputPayload = {
      phase: 'binary-input',
      base64: params.buffer.toString('base64'),
      mediaType: params.mediaType,
      filename: params.filename,
    };
    const job = await this.prisma.importJob.create({
      data: {
        salonId: params.salonId,
        source: params.source,
        status: 'PENDING',
        stagedData: payload as unknown as Prisma.InputJsonValue,
      },
    });
    this.logger.log(
      `Smart Import binary enqueued: job=${job.id} source=${params.source} mediaType=${params.mediaType} bytes=${params.buffer.length}`,
    );
    return job;
  }

  /**
   * Commit a staged Smart Import to the Customer + Booking tables.
   * The user must have already previewed the staged records and given
   * explicit consent (enforced at the controller layer).
   */
  async commit(params: {
    salonId: string;
    jobId: string;
  }): Promise<{ customersCreated: number; bookingsCreated: number; bookingsSkipped: number }> {
    const job = await this.prisma.importJob.findFirst({
      where: { id: params.jobId, salonId: params.salonId },
    });
    if (!job) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.IMPORT_FAILED, message: 'Import job not found' }],
      });
    }
    if (job.status !== 'AWAITING_PREVIEW') {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.IMPORT_FAILED,
            message: `Import job is not awaiting preview (status: ${job.status})`,
          },
        ],
      });
    }

    const staged = job.stagedData as unknown as StagedDataValue | null;
    if (!staged || staged.phase !== 'staged') {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.BOOKING.IMPORT_FAILED, message: 'Import job has no staged records' },
        ],
      });
    }

    const salon = await this.prisma.salon.findUnique({
      where: { id: params.salonId },
      select: { timezone: true },
    });
    const salonTimezone = salon?.timezone ?? 'UTC';

    let customersCreated = 0;
    let bookingsCreated = 0;
    let bookingsSkipped = 0;

    for (const record of staged.bookings) {
      try {
        const customer = await this.upsertCustomer(params.salonId, record);
        if (customer.created) customersCreated += 1;

        if (!record.startTime) {
          // No parseable start time → just keep the customer record but
          // skip booking creation. Common case: imported from a "list of
          // clients" rather than appointment list.
          bookingsSkipped += 1;
          continue;
        }

        const rawStart = record.startTime;
        let start: Date;
        if (/[Zz]$/.test(rawStart) || /[+-]\d{2}:\d{2}$/.test(rawStart)) {
          start = new Date(rawStart);
        } else {
          start = DateTime.fromISO(rawStart, { zone: salonTimezone }).toJSDate();
        }
        if (Number.isNaN(start.getTime())) {
          bookingsSkipped += 1;
          continue;
        }
        const duration =
          record.durationMinutes && record.durationMinutes > 0 ? record.durationMinutes : 60;
        const end = new Date(start.getTime() + duration * 60_000);

        try {
          await this.prisma.booking.create({
            data: {
              salonId: params.salonId,
              customerId: customer.id,
              provider: 'BUILT_IN',
              serviceName: record.serviceName ?? 'Imported booking',
              durationMinutes: duration,
              startTime: start,
              endTime: end,
              status: BookingStatus.CONFIRMED,
              createdVia: BookingCreatedVia.IMPORTED,
              notes: record.notes ?? null,
            },
          });
          bookingsCreated += 1;
        } catch (err) {
          // P2002 → already booked from a previous import run. We swallow
          // the conflict so re-running an import is idempotent.
          const code = (err as { code?: string }).code;
          if (code === 'P2002') {
            bookingsSkipped += 1;
          } else {
            throw err;
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Skipping import row: ${message}`);
        bookingsSkipped += 1;
      }
    }

    await this.runner.markCompleted(params.jobId);
    this.logger.log(
      `Smart Import committed job=${params.jobId} customers=${customersCreated} bookings=${bookingsCreated} skipped=${bookingsSkipped}`,
    );
    return { customersCreated, bookingsCreated, bookingsSkipped };
  }

  /**
   * Cancel a pending or staged import. The runner uses this to mark the
   * job CANCELLED — running handlers will see isCancelled() return true.
   */
  async cancel(params: { salonId: string; jobId: string }): Promise<void> {
    const job = await this.prisma.importJob.findFirst({
      where: { id: params.jobId, salonId: params.salonId },
    });
    if (!job) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.IMPORT_FAILED, message: 'Import job not found' }],
      });
    }
    await this.runner.cancel(params.jobId);
  }

  // ── ImportJobHandler implementation ──────────────────────────────

  async run(job: ImportJob, ctx: ImportJobContext): Promise<ImportJobResult> {
    const staged = job.stagedData as unknown as StagedDataValue | null;
    if (!staged || (staged.phase !== 'input' && staged.phase !== 'binary-input')) {
      throw new Error('Smart Import job has no input payload');
    }

    if (await ctx.isCancelled()) {
      return { awaitsPreview: false, totalRecords: 0, processedRecords: 0 };
    }

    const salon = await this.prisma.salon.findUnique({
      where: { id: job.salonId },
      select: { name: true, timezone: true, services: true },
    });
    if (!salon) {
      throw new Error(`Salon ${job.salonId} not found`);
    }

    // Normalize: route by source to the right normalizer.
    const normalized = await this.normalizeForSource(job.source, staged);

    await ctx.updateProgress(0, 1);

    const extracted = await this.extractor.extract({
      rawText: normalized,
      salonTimezone: salon.timezone,
      salonName: salon.name,
      knownServices: salon.services.map((s) => ({
        name: s.name,
        durationMinutes: s.durationMinutes,
      })),
    });

    if (await ctx.isCancelled()) {
      return { awaitsPreview: false, totalRecords: 0, processedRecords: 0 };
    }

    const stagedPayload: StagedPhasePayload = {
      phase: 'staged',
      bookings: extracted.bookings,
      skipped: extracted.skipped,
      tokenUsage: extracted.usage,
    };

    return {
      awaitsPreview: true,
      totalRecords: extracted.bookings.length,
      processedRecords: extracted.bookings.length,
      stagedData: stagedPayload,
    };
  }

  // ── Helpers ──────────────────────────────────────────────────────

  /**
   * Route a staged input payload to the correct normalizer based on the
   * job source. Returns plain text suitable for the Haiku extractor.
   */
  private async normalizeForSource(
    source: ImportJobSource,
    staged: InputPhasePayload | BinaryInputPayload,
  ): Promise<string> {
    if (staged.phase === 'input') {
      return source === 'SMART_IMPORT_CSV'
        ? normalizeCsv(staged.rawText).rawText
        : normalizePasteText(staged.rawText).rawText;
    }

    const buffer = Buffer.from(staged.base64, 'base64');

    if (source === 'SMART_IMPORT_PDF') {
      try {
        const result = await normalizePdf(buffer);
        return result.rawText;
      } catch (err) {
        if (err instanceof PdfHasNoTextError) {
          throw new Error(
            'PDF has no extractable text layer. Re-upload each page as an image for OCR.',
          );
        }
        throw err;
      }
    }

    if (source === 'SMART_IMPORT_IMAGE') {
      if (!isSupportedImageMediaType(staged.mediaType)) {
        throw new Error(
          `Unsupported image media type: ${staged.mediaType} (expected image/jpeg, image/png, image/gif, or image/webp)`,
        );
      }
      const result = await this.imageNormalizer.normalize({
        buffer,
        mediaType: staged.mediaType,
      });
      return result.rawText;
    }

    throw new Error(`Unsupported binary source: ${source}`);
  }

  /**
   * Upsert a Customer row keyed by the same fuzzy dedupe logic as
   * BuiltInBookingProvider — see HANDOFF.md note on dedup key format.
   * Returns whether a new row was created so the caller can count.
   */
  private async upsertCustomer(
    salonId: string,
    record: ExtractedBooking,
  ): Promise<{ id: string; created: boolean }> {
    const dedupeKey = buildDedupeKey({
      name: record.customerName ?? undefined,
      phone: record.customerPhone ?? undefined,
      email: record.customerEmail ?? undefined,
    });

    if (dedupeKey) {
      const existing = await this.prisma.customer.findFirst({
        where: { salonId, dedupeKey, deletedAt: null },
      });
      if (existing) {
        await this.prisma.customer.update({
          where: { id: existing.id },
          data: {
            lastSeenAt: new Date(),
            // Backfill any fields the existing row was missing
            name: existing.name ?? record.customerName ?? null,
            phone: existing.phone ?? record.customerPhone ?? null,
            email: existing.email ?? record.customerEmail ?? null,
          },
        });
        return { id: existing.id, created: false };
      }
    }

    const created = await this.prisma.customer.create({
      data: {
        salonId,
        name: record.customerName ?? null,
        phone: record.customerPhone ?? null,
        email: record.customerEmail ?? null,
        provider: 'BUILT_IN',
        dedupeKey,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return { id: created.id, created: true };
  }
}

/** Fuzzy dedupe key — must stay byte-identical to utils/dedupe.ts buildDedupeKey. */
function buildDedupeKey(input: {
  name?: string;
  phone?: string;
  email?: string;
  instagramId?: string;
}): string | null {
  const name = input.name?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  const phoneDigits = (input.phone ?? '').replace(/\D/g, '');
  const lastFour = phoneDigits.slice(-4);
  const emailDomain = input.email?.split('@')[1]?.toLowerCase() ?? '';
  const ig = input.instagramId?.toLowerCase() ?? '';
  const parts = [name, lastFour, emailDomain, ig].filter(Boolean);
  return parts.length > 0 ? parts.join('|') : null;
}
