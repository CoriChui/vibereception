import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { ImportJobSource, User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { ApiResponseDto } from '../../../common/dto/api-response.dto.js';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { isSupportedImageMediaType } from './normalizers/image.normalizer.js';
import { SmartImportService } from './smart-import.service.js';

/*
 * SmartImportController — REST surface for the universal Smart Import
 * pipeline. Two-phase upload → preview → commit flow:
 *
 *   POST   /api/booking/import/upload         -> JSON body: CSV text / pasted text
 *   POST   /api/booking/import/upload/file    -> multipart: PDF or image file
 *   GET    /api/booking/import/jobs/:id       -> poll job state + staged preview
 *   POST   /api/booking/import/jobs/:id/commit -> apply staged records
 *   DELETE /api/booking/import/jobs/:id       -> cancel a pending or staged job
 *
 * Text sources (CSV + paste) use the JSON /upload endpoint; the frontend
 * reads CSV files client-side via FileReader and posts the text content.
 *
 * Binary sources (PDF + image) use the multipart /upload/file endpoint.
 * MIME type dispatch maps to the right SMART_IMPORT_* source:
 *   application/pdf → SMART_IMPORT_PDF
 *   image/*         → SMART_IMPORT_IMAGE
 */

const SUPPORTED_SOURCES: ImportJobSource[] = ['SMART_IMPORT_CSV', 'SMART_IMPORT_PASTE'];

/** Hard cap on uploaded file size. 10MB is plenty for a PDF page or image. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

interface UploadedFileLike {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

interface UploadBody {
  source: ImportJobSource;
  rawText: string;
}

interface CommitBody {
  consent: boolean;
}

@ApiTags('booking')
@Controller('booking/import')
export class SmartImportController {
  private readonly logger = new Logger(SmartImportController.name);

  constructor(
    private readonly smartImport: SmartImportService,
    private readonly prisma: PrismaService,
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

  @Post('upload')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Stage a Smart Import job (CSV text or pasted text)' })
  async upload(@CurrentUser() user: User, @Body() body: UploadBody) {
    if (!body.source || !SUPPORTED_SOURCES.includes(body.source)) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.IMPORT_FAILED,
            message: 'source must be SMART_IMPORT_CSV or SMART_IMPORT_PASTE',
          },
        ],
      });
    }
    const salon = await this.getSalonForUser(user.id);
    const job = await this.smartImport.enqueue({
      salonId: salon.id,
      source: body.source,
      rawText: body.rawText,
    });
    return ApiResponseDto.ok({ jobId: job.id, status: job.status });
  }

  /**
   * Multipart file upload for PDF + image sources. Dispatches on the
   * uploaded file's MIME type:
   *   application/pdf → SMART_IMPORT_PDF
   *   image/jpeg|png|gif|webp → SMART_IMPORT_IMAGE
   * Anything else is rejected. Raw bytes are never logged — only the
   * MIME type and size.
   */
  @Post('upload/file')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Stage a Smart Import job from a PDF or image upload' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async uploadFile(@CurrentUser() user: User, @UploadedFile() file: UploadedFileLike | undefined) {
    if (!file || !file.buffer || file.size === 0) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.BOOKING.IMPORT_FAILED, message: 'No file provided' }],
      });
    }

    const mimetype = (file.mimetype ?? '').toLowerCase();
    let source: ImportJobSource;
    if (mimetype === 'application/pdf') {
      source = 'SMART_IMPORT_PDF';
    } else if (mimetype.startsWith('image/') && isSupportedImageMediaType(mimetype)) {
      source = 'SMART_IMPORT_IMAGE';
    } else {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.IMPORT_FAILED,
            message: `Unsupported file type: ${file.mimetype}. Expected application/pdf or image/(jpeg|png|gif|webp).`,
          },
        ],
      });
    }

    this.logger.log(
      `Smart Import file upload: userId=${user.id} source=${source} mimetype=${mimetype} bytes=${file.size}`,
    );

    const salon = await this.getSalonForUser(user.id);
    const job = await this.smartImport.enqueueBinary({
      salonId: salon.id,
      source,
      buffer: file.buffer,
      mediaType: mimetype,
      filename: file.originalname,
    });
    return ApiResponseDto.ok({ jobId: job.id, status: job.status });
  }

  @Get('jobs/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get an import job state and staged preview' })
  async getJob(@CurrentUser() user: User, @Param('id') id: string) {
    const salon = await this.getSalonForUser(user.id);
    const job = await this.prisma.importJob.findFirst({
      where: { id, salonId: salon.id },
    });
    if (!job) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.IMPORT_FAILED, message: 'Import job not found' }],
      });
    }
    // Only expose stagedData when in AWAITING_PREVIEW (so the input phase
    // doesn't accidentally leak the raw upload back to the frontend).
    const preview = job.status === 'AWAITING_PREVIEW' ? job.stagedData : null;
    return ApiResponseDto.ok({
      id: job.id,
      source: job.source,
      status: job.status,
      totalRecords: job.totalRecords,
      processedRecords: job.processedRecords,
      errorMessage: job.errorMessage,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      preview,
    });
  }

  @Post('jobs/:id/commit')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Commit a staged Smart Import to Customer + Booking tables' })
  async commit(@CurrentUser() user: User, @Param('id') id: string, @Body() body: CommitBody) {
    if (!body?.consent) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.IMPORT_FAILED,
            message: 'Explicit consent is required to commit imported data',
          },
        ],
      });
    }
    const salon = await this.getSalonForUser(user.id);
    const result = await this.smartImport.commit({ salonId: salon.id, jobId: id });
    return ApiResponseDto.ok(result);
  }

  @Delete('jobs/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cancel a pending or staged Smart Import job' })
  async cancel(@CurrentUser() user: User, @Param('id') id: string) {
    const salon = await this.getSalonForUser(user.id);
    await this.smartImport.cancel({ salonId: salon.id, jobId: id });
    return ApiResponseDto.ok({ id, status: 'CANCELLED' });
  }
}
