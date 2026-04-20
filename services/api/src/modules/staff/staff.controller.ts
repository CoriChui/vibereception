import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ErrorCodes } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StaffService } from './staff.service.js';

class CreateStaffDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  role?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(30)
  @Matches(/^@?[a-zA-Z0-9._]{1,30}$/, {
    message: 'Instagram handle must be alphanumeric, underscores, or dots (max 30 chars)',
  })
  instagramHandle?: string;
}

class UpdateStaffDto {
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  role?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(30)
  @Matches(/^@?[a-zA-Z0-9._]{1,30}$/, {
    message: 'Instagram handle must be alphanumeric, underscores, or dots (max 30 chars)',
  })
  instagramHandle?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

class AssignServicesDto {
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  serviceIds!: string[];
}

class StaffAvailabilityEntryDto {
  @IsInt()
  @Min(0)
  @Max(6)
  dayOfWeek!: number;

  @IsBoolean()
  open!: boolean;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'startTime must be HH:MM' })
  startTime!: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'endTime must be HH:MM' })
  endTime!: string;
}

class ReplaceStaffAvailabilityDto {
  @IsArray()
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => StaffAvailabilityEntryDto)
  availability!: StaffAvailabilityEntryDto[];
}

class CreateStaffTimeOffDto {
  @IsISO8601()
  startAt!: string;

  @IsISO8601()
  endAt!: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  reason?: string;
}

/*
 * StaffController — salon-scoped CRUD for staff members.
 *
 * Routes are singular-scope ("/staff") rather than "/salons/:salonId/staff"
 * to match the existing SalonController pattern, where the salon is
 * implicit from the JWT. All endpoints resolve salonId via PrismaService
 * before dispatching to StaffService.
 */

@ApiTags('staff')
@Controller('staff')
export class StaffController {
  constructor(
    private readonly staffService: StaffService,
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

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List staff members (default: all)' })
  async list(@CurrentUser() user: User, @Query('isActive') isActive?: string) {
    const salon = await this.getSalonForUser(user.id);
    const filter =
      isActive === 'true' ? { isActive: true } : isActive === 'false' ? { isActive: false } : {};
    const staff = await this.staffService.list(salon.id, filter);
    return ApiResponseDto.ok({ staff });
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a staff member with service assignments' })
  async get(@CurrentUser() user: User, @Param('id') id: string) {
    const salon = await this.getSalonForUser(user.id);
    const staff = await this.staffService.get(salon.id, id);
    return ApiResponseDto.ok({ staff });
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a staff member' })
  async create(@CurrentUser() user: User, @Body() body: CreateStaffDto) {
    const salon = await this.getSalonForUser(user.id);
    const staff = await this.staffService.create(salon.id, body);
    return ApiResponseDto.ok({ staff });
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a staff member' })
  async update(@CurrentUser() user: User, @Param('id') id: string, @Body() body: UpdateStaffDto) {
    const salon = await this.getSalonForUser(user.id);
    const staff = await this.staffService.update(salon.id, id, body);
    return ApiResponseDto.ok({ staff });
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Soft-delete a staff member (isActive=false)' })
  async softDelete(@CurrentUser() user: User, @Param('id') id: string) {
    const salon = await this.getSalonForUser(user.id);
    const staff = await this.staffService.softDelete(salon.id, id);
    return ApiResponseDto.ok({ staff });
  }

  @Put(':id/services')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Replace a staff member’s service assignments' })
  async assignServices(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: AssignServicesDto,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const staff = await this.staffService.replaceServiceAssignments(salon.id, id, body.serviceIds);
    return ApiResponseDto.ok({ staff });
  }

  // ── Per-staff availability ──────────────────────────────────────────

  @Get(':id/availability')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List a staff member’s weekly availability rows' })
  async listAvailability(@CurrentUser() user: User, @Param('id') id: string) {
    const salon = await this.getSalonForUser(user.id);
    const availability = await this.staffService.listAvailability(salon.id, id);
    return ApiResponseDto.ok({ availability });
  }

  @Put(':id/availability')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Replace a staff member’s weekly availability (atomic)' })
  async replaceAvailability(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: ReplaceStaffAvailabilityDto,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const availability = await this.staffService.replaceAvailability(
      salon.id,
      id,
      body.availability,
    );
    return ApiResponseDto.ok({ availability });
  }

  @Get(':id/time-off')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List a staff member’s time-off windows' })
  async listTimeOff(@CurrentUser() user: User, @Param('id') id: string) {
    const salon = await this.getSalonForUser(user.id);
    const timeOff = await this.staffService.listTimeOff(salon.id, id);
    return ApiResponseDto.ok({ timeOff });
  }

  @Post(':id/time-off')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a time-off window for a staff member' })
  async createTimeOff(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: CreateStaffTimeOffDto,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const timeOff = await this.staffService.createTimeOff(
      salon.id,
      id,
      new Date(body.startAt),
      new Date(body.endAt),
      body.reason ?? null,
    );
    return ApiResponseDto.ok({ timeOff });
  }

  @Delete(':id/time-off/:timeOffId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a time-off window' })
  async deleteTimeOff(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Param('timeOffId') timeOffId: string,
  ) {
    const salon = await this.getSalonForUser(user.id);
    await this.staffService.deleteTimeOff(salon.id, id, timeOffId);
    return ApiResponseDto.ok({ deleted: true });
  }
}
