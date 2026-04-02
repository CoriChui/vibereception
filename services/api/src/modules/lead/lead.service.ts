import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LeadStatus } from '@receptionist/shared';
import type { ConversationChannel, Lead } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

const VALID_TRANSITIONS: Record<LeadStatus, LeadStatus[]> = {
  [LeadStatus.NEW]: [LeadStatus.ENGAGED, LeadStatus.LOST],
  [LeadStatus.ENGAGED]: [LeadStatus.BOOKED, LeadStatus.LOST],
  [LeadStatus.BOOKED]: [LeadStatus.LOST],
  [LeadStatus.LOST]: [],
};

export interface FindOrCreateLeadParams {
  salonId: string;
  externalUserId: string;
  externalUserName?: string;
  channel: ConversationChannel;
}

export interface FindLeadsBySalonParams {
  status?: LeadStatus;
  limit: number;
  offset: number;
}

export interface FindLeadsBySalonResult {
  leads: Lead[];
  total: number;
}

@Injectable()
export class LeadService {
  constructor(private readonly prisma: PrismaService) {}

  async findOrCreateLead(params: FindOrCreateLeadParams): Promise<Lead> {
    const { salonId, externalUserId, externalUserName, channel } = params;

    return this.prisma.lead.upsert({
      where: {
        salonId_externalUserId_channel: {
          salonId,
          externalUserId,
          channel,
        },
      },
      create: {
        salonId,
        externalUserId,
        externalUserName: externalUserName ?? null,
        channel,
        status: 'NEW',
      },
      update: {
        lastContactAt: new Date(),
        ...(externalUserName !== undefined ? { externalUserName } : {}),
      },
    });
  }

  async updateLeadStatus(leadId: string, salonId: string, newStatus: LeadStatus): Promise<Lead> {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, salonId } });
    if (!lead) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.LEAD.NOT_FOUND, message: 'Lead not found' }],
      });
    }

    const currentStatus = lead.status as LeadStatus;
    const allowedTransitions = VALID_TRANSITIONS[currentStatus];
    if (!allowedTransitions.includes(newStatus)) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.LEAD.INVALID_STATUS_TRANSITION,
            message: `Cannot transition from ${currentStatus} to ${newStatus}`,
          },
        ],
      });
    }

    return this.prisma.lead.update({
      where: { id: leadId },
      data: { status: newStatus },
    });
  }

  async findLeadsBySalon(
    salonId: string,
    params: FindLeadsBySalonParams,
  ): Promise<FindLeadsBySalonResult> {
    const { status, limit, offset } = params;

    const where = {
      salonId,
      ...(status !== undefined ? { status } : {}),
    };

    const [leads, total] = await this.prisma.$transaction([
      this.prisma.lead.findMany({
        where,
        orderBy: { lastContactAt: 'desc' },
        skip: offset,
        take: limit,
      }),
      this.prisma.lead.count({ where }),
    ]);

    return { leads, total };
  }

  async findLeadById(id: string, salonId: string): Promise<Lead> {
    const lead = await this.prisma.lead.findFirst({ where: { id, salonId } });
    if (!lead) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.LEAD.NOT_FOUND, message: 'Lead not found' }],
      });
    }
    return lead;
  }

  async touchLead(
    salonId: string,
    externalUserId: string,
    channel: ConversationChannel,
  ): Promise<void> {
    await this.prisma.lead.updateMany({
      where: { salonId, externalUserId, channel },
      data: { lastContactAt: new Date() },
    });
  }
}
