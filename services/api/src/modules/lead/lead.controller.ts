import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ErrorCodes, LeadLostReason, LeadStatus } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { LeadService } from './lead.service.js';

class ListLeadsQueryDto {
  @IsOptional()
  @IsEnum(LeadStatus)
  status?: LeadStatus;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

class UpdateLeadStatusDto {
  @IsEnum(LeadStatus)
  status!: LeadStatus;

  @IsOptional()
  @IsEnum(LeadLostReason)
  lostReason?: LeadLostReason | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

@ApiTags('leads')
@Controller('salons/:salonId/leads')
// Subscription gating happens at the AI processing layer, not the dashboard read API.
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class LeadController {
  constructor(
    private readonly leadService: LeadService,
    private readonly prisma: PrismaService,
  ) {}

  private async verifySalonOwnership(salonId: string, user: User): Promise<void> {
    const salon = await this.prisma.salon.findUnique({ where: { id: salonId } });
    if (!salon || salon.userId !== user.id) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
  }

  @Get()
  @ApiOperation({ summary: 'List leads for a salon' })
  async listLeads(
    @Param('salonId') salonId: string,
    @Query() query: ListLeadsQueryDto,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user);

    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;

    const { leads, total } = await this.leadService.findLeadsBySalon(salonId, {
      status: query.status,
      search: query.search,
      limit,
      offset,
    });

    return ApiResponseDto.paginated(leads, total, offset, limit);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a lead by ID' })
  async getLead(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user);
    const lead = await this.leadService.findLeadById(id, salonId);
    return ApiResponseDto.ok(lead);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update lead status (optionally with lost reason + notes)' })
  async updateLeadStatus(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @Body() dto: UpdateLeadStatusDto,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user);
    const updatedLead = await this.leadService.updateLeadStatus(id, salonId, dto.status, {
      ...(dto.lostReason !== undefined ? { lostReason: dto.lostReason } : {}),
      ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
    });
    return ApiResponseDto.ok(updatedLead);
  }
}
