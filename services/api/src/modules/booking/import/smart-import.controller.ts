import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { ImportJobSource, User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { ApiResponseDto } from '../../../common/dto/api-response.dto.js';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { SmartImportService } from './smart-import.service.js';

/*
 * SmartImportController — REST surface for the universal Smart Import
 * pipeline. Two-phase upload → preview → commit flow:
 *
 *   POST   /api/booking/import/upload      -> create job, queue for extraction
 *   GET    /api/booking/import/jobs/:id    -> poll job state + staged preview
 *   POST   /api/booking/import/jobs/:id/commit -> apply staged records
 *   DELETE /api/booking/import/jobs/:id    -> cancel a pending or staged job
 *
 * MVP scope: only CSV and paste-text uploads. The frontend reads CSV files
 * client-side via FileReader and posts the text content — keeps the API
 * surface a single JSON shape and avoids multipart for now.
 */

const SUPPORTED_SOURCES: ImportJobSource[] = ['SMART_IMPORT_CSV', 'SMART_IMPORT_PASTE'];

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
