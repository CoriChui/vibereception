import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { StaffAssignmentPolicy } from '@prisma/client';
import { Type } from 'class-transformer';
import { ErrorCodes } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SalonService } from './salon.service.js';

class CreateSalonDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  phone?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  address?: string;

  @IsString()
  @IsOptional()
  timezone?: string;

  @IsString()
  @IsOptional()
  @MaxLength(3)
  currency?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  tone?: string;

  @IsOptional()
  businessHours?: unknown;
}

class UpdateSalonDto {
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  phone?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  address?: string;

  @IsString()
  @IsOptional()
  timezone?: string;

  @IsString()
  @IsOptional()
  @MaxLength(3)
  currency?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  tone?: string;

  @IsOptional()
  businessHours?: unknown;

  @IsEnum(StaffAssignmentPolicy)
  @IsOptional()
  staffAssignmentPolicy?: StaffAssignmentPolicy;

  @IsBoolean()
  @IsOptional()
  emailOnHandoff?: boolean;

  @IsBoolean()
  @IsOptional()
  emailOnBooking?: boolean;

  @IsBoolean()
  @IsOptional()
  aiAutoReplyEnabled?: boolean;

  @IsInt()
  @Min(0)
  @Max(1440)
  @IsOptional()
  aiReengageMinutes?: number;
}

class CreateSalonServiceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'Price must be a positive decimal with up to 2 decimal places',
  })
  price!: string;

  @IsNumber()
  @IsInt()
  @IsPositive()
  durationMinutes!: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

class ImportedServiceRowDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'Price must be a positive decimal with up to 2 decimal places',
  })
  price!: string;

  @IsNumber()
  @IsInt()
  @IsPositive()
  durationMinutes!: number;

  /** Provider-native ID (Calendly event type URI, Square catalog object ID). */
  @IsString()
  @IsNotEmpty()
  externalServiceId!: string;
}

class BatchImportServicesDto {
  @IsString()
  @IsNotEmpty()
  provider!: string; // BookingProvider enum value, validated in the service

  // ValidateNested + @Type are required so class-transformer instantiates
  // each row as ImportedServiceRowDto before class-validator checks its
  // decorators. Without @Type, the rows are plain objects and all row-level
  // decorators are silently skipped. IsArray + ArrayMinSize is also required
  // because the global ValidationPipe runs with forbidNonWhitelisted: true —
  // any property missing class-validator metadata is treated as unknown and
  // the request is rejected with "property X should not exist".
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ImportedServiceRowDto)
  services!: ImportedServiceRowDto[];
}

class UpdateSalonServiceDto {
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'Price must be a positive decimal with up to 2 decimal places',
  })
  price?: string;

  @IsNumber()
  @IsInt()
  @IsPositive()
  @IsOptional()
  durationMinutes?: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

@ApiTags('salon')
@Controller('salon')
// SalonController is a configuration surface, not a paid feature — users must be able to
// manage their salon profile during onboarding (before they've paid). The subscription
// requirement is enforced at the AI processing layer instead.
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class SalonController {
  constructor(
    private readonly salonService: SalonService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Get current user salon' })
  async getSalon(@CurrentUser() user: User) {
    const salon = await this.salonService.findByUserId(user.id);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    return ApiResponseDto.ok(salon);
  }

  @Post()
  @ApiOperation({ summary: 'Create salon for current user' })
  async createSalon(@CurrentUser() user: User, @Body() dto: CreateSalonDto) {
    const salon = await this.salonService.create(user.id, dto);
    return ApiResponseDto.ok(salon);
  }

  @Patch()
  @ApiOperation({ summary: 'Update current user salon' })
  async updateSalon(@CurrentUser() user: User, @Body() dto: UpdateSalonDto) {
    const salon = await this.salonService.update(user.id, dto);
    return ApiResponseDto.ok(salon);
  }

  @Delete()
  @ApiOperation({ summary: 'Delete all salon data for current user' })
  async deleteSalon(@CurrentUser() user: User) {
    await this.salonService.deleteAllData(user.id);
    return ApiResponseDto.ok({ deleted: true });
  }

  @Post('services')
  @ApiOperation({ summary: 'Create a service for current user salon' })
  async createService(@CurrentUser() user: User, @Body() dto: CreateSalonServiceDto) {
    const service = await this.salonService.createService(user.id, dto);
    return ApiResponseDto.ok(service);
  }

  @Patch('services/:id')
  @ApiOperation({ summary: 'Update a service for current user salon' })
  async updateService(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() dto: UpdateSalonServiceDto,
  ) {
    const service = await this.salonService.updateService(user.id, id, dto);
    return ApiResponseDto.ok(service);
  }

  @Delete('services/:id')
  @ApiOperation({ summary: 'Delete a service for current user salon' })
  async deleteService(@CurrentUser() user: User, @Param('id') id: string) {
    await this.salonService.deleteService(user.id, id);
    return ApiResponseDto.ok({ deleted: true });
  }

  /**
   * Batch-import services from a provider catalog (Calendly event types,
   * Square catalog items) after the salon owner has reviewed the list
   * and added prices. Idempotent: uses the external_service_idempotency
   * unique index to upsert on (salonId, provider, externalServiceId).
   * Re-running the import (e.g. after adding a new Calendly event type)
   * updates existing rows and inserts new ones without duplicating.
   */
  @Post('services/batch-import')
  @ApiOperation({ summary: 'Batch-import services from the active provider catalog' })
  async batchImportServices(@CurrentUser() user: User, @Body() dto: BatchImportServicesDto) {
    // Look up the active connection's externalAccountId so we can stamp
    // each imported service — used to auto-reactivate on reconnect.
    const salon = await this.salonService.findByUserId(user.id);
    const connection = salon
      ? await this.prisma.bookingConnection.findUnique({
          where: { salonId: salon.id },
          select: { externalAccountId: true },
        })
      : null;

    const imported = await this.salonService.batchImportServices(user.id, {
      provider: dto.provider,
      externalAccountId: connection?.externalAccountId ?? undefined,
      services: dto.services,
    });
    return ApiResponseDto.ok({ imported: imported.length, services: imported });
  }
}
