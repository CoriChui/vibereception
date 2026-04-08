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
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { ErrorCodes } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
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
  @MaxLength(500)
  tone?: string;

  @IsOptional()
  businessHours?: unknown;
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
  constructor(private readonly salonService: SalonService) {}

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
}
