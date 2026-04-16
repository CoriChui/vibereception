import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LeadStatus } from '@receptionist/shared';
import type { ConversationChannel, Lead, LeadLostReason } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

const VALID_TRANSITIONS: Record<LeadStatus, LeadStatus[]> = {
  [LeadStatus.NEW]: [LeadStatus.ENGAGED, LeadStatus.BOOKED, LeadStatus.LOST],
  [LeadStatus.ENGAGED]: [LeadStatus.BOOKED, LeadStatus.LOST],
  [LeadStatus.BOOKED]: [LeadStatus.LOST],
  [LeadStatus.LOST]: [],
};

export interface FindOrCreateLeadParams {
  salonId: string;
  externalUserId: string;
  externalUserName?: string;
  channel: ConversationChannel;
  conversationId?: string | null;
}

export interface FindLeadsBySalonParams {
  status?: LeadStatus;
  search?: string;
  limit: number;
  offset: number;
}

export interface FindLeadsBySalonResult {
  leads: Lead[];
  total: number;
}

export interface UpdateLeadStatusOptions {
  lostReason?: LeadLostReason | null;
  notes?: string | null;
}

@Injectable()
export class LeadService {
  constructor(private readonly prisma: PrismaService) {}

  async findOrCreateLead(params: FindOrCreateLeadParams): Promise<Lead> {
    const { salonId, externalUserId, externalUserName, channel, conversationId } = params;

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
        ...(conversationId !== undefined ? { conversationId } : {}),
      },
      update: {
        lastContactAt: new Date(),
        ...(externalUserName !== undefined ? { externalUserName } : {}),
        // Only overwrite conversationId when a non-null value is passed —
        // allows the upsert path to keep an existing link if the caller
        // didn't provide one, but refresh it to the latest conversation on
        // new inbound messages.
        ...(conversationId ? { conversationId } : {}),
      },
    });
  }

  /**
   * Transition a lead to a new status, optionally capturing a LOST reason
   * and/or free-form notes. Idempotent: a no-op same-status call for
   * terminal transitions returns the current lead without mutation.
   *
   * Backwards compatible — existing callers passing just (id, salonId, status)
   * still work as before.
   */
  async updateLeadStatus(
    leadId: string,
    salonId: string,
    newStatus: LeadStatus,
    options: UpdateLeadStatusOptions = {},
  ): Promise<Lead> {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, salonId } });
    if (!lead) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.LEAD.NOT_FOUND, message: 'Lead not found' }],
      });
    }

    const currentStatus = lead.status as LeadStatus;

    // Idempotency: allow same-status calls without tripping the transition
    // table. This makes booking-time auto-advance safe to re-run.
    if (currentStatus === newStatus) {
      // Still let optional fields (notes/lostReason) update.
      if (options.lostReason !== undefined || options.notes !== undefined) {
        return this.prisma.lead.update({
          where: { id: leadId },
          data: {
            ...(options.lostReason !== undefined ? { lostReason: options.lostReason } : {}),
            ...(options.notes !== undefined ? { notes: options.notes } : {}),
          },
        });
      }
      return lead;
    }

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

    // Clear any stale lostReason when leaving LOST (guarded by the
    // transition table — LOST is terminal, but keep the guard for safety).
    const lostReasonPatch =
      newStatus === LeadStatus.LOST
        ? options.lostReason !== undefined
          ? { lostReason: options.lostReason }
          : {}
        : { lostReason: null };

    return this.prisma.lead.update({
      where: { id: leadId },
      data: {
        status: newStatus,
        ...lostReasonPatch,
        ...(options.notes !== undefined ? { notes: options.notes } : {}),
      },
    });
  }

  async findLeadsBySalon(
    salonId: string,
    params: FindLeadsBySalonParams,
  ): Promise<FindLeadsBySalonResult> {
    const { status, search, limit, offset } = params;

    const where = {
      salonId,
      ...(status !== undefined ? { status } : {}),
      ...(search
        ? {
            OR: [
              { externalUserName: { contains: search, mode: 'insensitive' as const } },
              { externalUserId: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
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

  /**
   * Advance a lead to BOOKED by (salonId, externalUserId, channel) dedup key.
   * Idempotent — if the lead is already BOOKED, does nothing. Used by
   * BookingService after a successful booking via a DM channel.
   *
   * Silently returns when no matching lead exists (e.g. a manual dashboard
   * booking that never went through a conversation).
   */
  async markBookedByDedupKey(
    salonId: string,
    externalUserId: string,
    channel: ConversationChannel,
  ): Promise<void> {
    const lead = await this.prisma.lead.findUnique({
      where: {
        salonId_externalUserId_channel: { salonId, externalUserId, channel },
      },
    });
    if (!lead) return;
    if (lead.status === LeadStatus.BOOKED || lead.status === LeadStatus.LOST) return;
    await this.updateLeadStatus(lead.id, salonId, LeadStatus.BOOKED);
  }
}
