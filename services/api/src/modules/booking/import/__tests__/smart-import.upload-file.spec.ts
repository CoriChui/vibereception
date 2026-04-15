/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await */
/**
 * Integration-ish test for the /upload/file endpoint.
 *
 * Rather than spinning a full Nest HTTP server + supertest (which isn't
 * wired up in this project), we directly invoke the controller method with
 * a faked multer file and assert the full pipeline wiring:
 *
 *   uploadFile(file) → smartImport.enqueueBinary(...) → importJob row
 *                                                        with phase=binary-input
 *
 * We then run the job through SmartImportService.run() with a mocked
 * extractor + image normalizer and verify the PDF path actually reaches
 * normalizePdf. This is the closest we can get to an end-to-end assertion
 * without standing up Postgres / the HTTP stack.
 */

import { promises as fs } from 'fs';
import { resolve } from 'path';
import { ConfigService } from '@nestjs/config';
import type { ImportJob } from '@prisma/client';
import { SmartImportController } from '../smart-import.controller';
import { SmartImportService } from '../smart-import.service';
import { ExtractorService } from '../extractor.service';
import { ImageNormalizerService } from '../normalizers/image.normalizer';
import type { PrismaService } from '../../../../prisma/prisma.service';
import type { ImportJobRunner } from '../import-job-runner.service';
import type { ImportJobContext } from '../import-job.types';

function makePrismaMock(): {
  prisma: PrismaService;
  createdJobs: Array<{ source: string; stagedData: unknown; salonId: string }>;
} {
  const createdJobs: Array<{ source: string; stagedData: unknown; salonId: string }> = [];
  const prisma = {
    salon: {
      findUnique: jest
        .fn()
        .mockImplementation(async (args: { where: { id?: string; userId?: string } }) => {
          if (args.where.userId) return { id: 'salon-1' };
          return { id: 'salon-1', name: 'Test Salon', timezone: 'UTC', services: [] };
        }),
    },
    importJob: {
      create: jest
        .fn()
        .mockImplementation(
          async (args: { data: { source: string; salonId: string; stagedData: unknown } }) => {
            const job = {
              id: `job-${createdJobs.length + 1}`,
              salonId: args.data.salonId,
              source: args.data.source,
              status: 'PENDING',
              stagedData: args.data.stagedData,
              totalRecords: 0,
              processedRecords: 0,
              errorMessage: null,
              createdAt: new Date(),
              completedAt: null,
            };
            createdJobs.push({
              source: args.data.source,
              stagedData: args.data.stagedData,
              salonId: args.data.salonId,
            });
            return job;
          },
        ),
    },
  } as unknown as PrismaService;
  return { prisma, createdJobs };
}

function makeRunnerMock(): ImportJobRunner {
  return {
    register: jest.fn(),
    enqueue: jest.fn(),
    cancel: jest.fn(),
    markCompleted: jest.fn(),
  } as unknown as ImportJobRunner;
}

function makeExtractorMock(): ExtractorService {
  return {
    extract: jest.fn().mockResolvedValue({
      bookings: [
        {
          customerName: 'Sarah Smith',
          customerPhone: null,
          customerEmail: null,
          serviceName: 'haircut',
          durationMinutes: 60,
          startTime: '2026-04-16T14:00:00+00:00',
          notes: null,
        },
      ],
      skipped: [],
      usage: { inputTokens: 10, outputTokens: 5 },
    }),
  } as unknown as ExtractorService;
}

function makeImageNormalizerMock(): ImageNormalizerService {
  const cfg = { get: jest.fn().mockReturnValue('test-key') } as unknown as ConfigService;
  const svc = new ImageNormalizerService(cfg as never);
  (svc as unknown as { client: unknown }).client = {
    messages: {
      create: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'OCR: Alice Brown, coloring, Friday 3pm' }],
        usage: { input_tokens: 50, output_tokens: 12 },
      }),
    },
  };
  return svc;
}

function makeCtx(): ImportJobContext {
  return {
    updateProgress: jest.fn().mockResolvedValue(undefined),
    isCancelled: jest.fn().mockResolvedValue(false),
  };
}

describe('SmartImportController.uploadFile', () => {
  const fixturesDir = resolve(__dirname, 'fixtures');
  let pdfBuffer: Buffer;
  let pngBuffer: Buffer;

  beforeAll(async () => {
    pdfBuffer = await fs.readFile(resolve(fixturesDir, 'sample-booking.pdf'));
    pngBuffer = await fs.readFile(resolve(fixturesDir, 'sample-booking.png'));
  });

  it('dispatches application/pdf uploads to SMART_IMPORT_PDF and stages them as binary-input', async () => {
    const { prisma, createdJobs } = makePrismaMock();
    const runner = makeRunnerMock();
    const extractor = makeExtractorMock();
    const image = makeImageNormalizerMock();
    const service = new SmartImportService(prisma, runner, extractor, image);
    const controller = new SmartImportController(service, prisma);

    const response = await controller.uploadFile({ id: 'user-1' } as never, {
      buffer: pdfBuffer,
      mimetype: 'application/pdf',
      originalname: 'bookings.pdf',
      size: pdfBuffer.length,
    });

    expect((response as { data: { jobId: string; status: string } }).data.status).toBe('PENDING');
    expect(createdJobs).toHaveLength(1);
    expect(createdJobs[0].source).toBe('SMART_IMPORT_PDF');
    const staged = createdJobs[0].stagedData as {
      phase: string;
      base64: string;
      mediaType: string;
    };
    expect(staged.phase).toBe('binary-input');
    expect(staged.mediaType).toBe('application/pdf');
    expect(Buffer.from(staged.base64, 'base64').equals(pdfBuffer)).toBe(true);
  });

  it('dispatches image/png uploads to SMART_IMPORT_IMAGE', async () => {
    const { prisma, createdJobs } = makePrismaMock();
    const runner = makeRunnerMock();
    const extractor = makeExtractorMock();
    const image = makeImageNormalizerMock();
    const service = new SmartImportService(prisma, runner, extractor, image);
    const controller = new SmartImportController(service, prisma);

    await controller.uploadFile({ id: 'user-1' } as never, {
      buffer: pngBuffer,
      mimetype: 'image/png',
      originalname: 'shot.png',
      size: pngBuffer.length,
    });

    expect(createdJobs[0].source).toBe('SMART_IMPORT_IMAGE');
    const staged = createdJobs[0].stagedData as { mediaType: string };
    expect(staged.mediaType).toBe('image/png');
  });

  it('rejects unsupported file types', async () => {
    const { prisma } = makePrismaMock();
    const runner = makeRunnerMock();
    const extractor = makeExtractorMock();
    const image = makeImageNormalizerMock();
    const service = new SmartImportService(prisma, runner, extractor, image);
    const controller = new SmartImportController(service, prisma);

    const err = await controller
      .uploadFile({ id: 'user-1' } as never, {
        buffer: Buffer.from('hello'),
        mimetype: 'application/zip',
        originalname: 'x.zip',
        size: 5,
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeTruthy();
    const body = (err as { response: { errors: Array<{ message: string }> } }).response;
    expect(body.errors[0].message).toMatch(/Unsupported file type/);
  });

  it('rejects an empty file', async () => {
    const { prisma } = makePrismaMock();
    const runner = makeRunnerMock();
    const extractor = makeExtractorMock();
    const image = makeImageNormalizerMock();
    const service = new SmartImportService(prisma, runner, extractor, image);
    const controller = new SmartImportController(service, prisma);

    const err = await controller
      .uploadFile({ id: 'user-1' } as never, {
        buffer: Buffer.alloc(0),
        mimetype: 'application/pdf',
        originalname: 'x.pdf',
        size: 0,
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeTruthy();
    const body = (err as { response: { errors: Array<{ message: string }> } }).response;
    expect(body.errors[0].message).toMatch(/No file provided/);
  });
});

describe('SmartImportService.run — binary pipeline', () => {
  const fixturesDir = resolve(__dirname, 'fixtures');

  it('PDF job: normalizePdf → extractor.extract → staged bookings', async () => {
    const { prisma } = makePrismaMock();
    const runner = makeRunnerMock();
    const extractor = makeExtractorMock();
    const image = makeImageNormalizerMock();
    const service = new SmartImportService(prisma, runner, extractor, image);
    const pdfBuffer = await fs.readFile(resolve(fixturesDir, 'sample-booking.pdf'));

    const job: ImportJob = {
      id: 'job-pdf',
      salonId: 'salon-1',
      source: 'SMART_IMPORT_PDF',
      status: 'RUNNING',
      stagedData: {
        phase: 'binary-input',
        base64: pdfBuffer.toString('base64'),
        mediaType: 'application/pdf',
      },
      totalRecords: 0,
      processedRecords: 0,
      errorMessage: null,
      createdAt: new Date(),
      completedAt: null,
    } as unknown as ImportJob;

    const result = await service.run(job, makeCtx());

    expect(result.awaitsPreview).toBe(true);
    expect(result.totalRecords).toBe(1);
    // Extractor must have received the extracted PDF text
    const extractCall = (extractor.extract as jest.Mock).mock.calls[0][0] as { rawText: string };
    expect(extractCall.rawText).toContain('Sarah Smith');
  });

  it('IMAGE job: imageNormalizer.normalize → extractor.extract → staged bookings', async () => {
    const { prisma } = makePrismaMock();
    const runner = makeRunnerMock();
    const extractor = makeExtractorMock();
    const image = makeImageNormalizerMock();
    const service = new SmartImportService(prisma, runner, extractor, image);
    const pngBuffer = await fs.readFile(resolve(fixturesDir, 'sample-booking.png'));

    const job: ImportJob = {
      id: 'job-img',
      salonId: 'salon-1',
      source: 'SMART_IMPORT_IMAGE',
      status: 'RUNNING',
      stagedData: {
        phase: 'binary-input',
        base64: pngBuffer.toString('base64'),
        mediaType: 'image/png',
      },
      totalRecords: 0,
      processedRecords: 0,
      errorMessage: null,
      createdAt: new Date(),
      completedAt: null,
    } as unknown as ImportJob;

    const result = await service.run(job, makeCtx());

    expect(result.awaitsPreview).toBe(true);
    // The mocked image normalizer returned 'OCR: Alice Brown, coloring, Friday 3pm'
    const extractCall = (extractor.extract as jest.Mock).mock.calls[0][0] as { rawText: string };
    expect(extractCall.rawText).toContain('Alice Brown');
  });
});
