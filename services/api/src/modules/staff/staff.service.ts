import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StaffMember, StaffAvailability, StaffTimeOff } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

/*
 * StaffService — salon-scoped CRUD + service assignments.
 *
 * Every query filters on salonId so cross-salon reads/writes are
 * impossible even if a bad ID sneaks through the controller.
 *
 * Name normalization: we trim + collapse internal whitespace on write.
 * The DB expression unique index on (salon_id, lower(btrim(name)))
 * handles case — no lowercased shadow column needed.
 */

type StaffWithServices = Prisma.StaffMemberGetPayload<{
  include: { serviceAssignments: { include: { salonService: true } } };
}>;

const staffWithServicesInclude = {
  serviceAssignments: {
    include: { salonService: true },
  },
} as const;

function normalizeName(input: string): string {
  return input.trim().replace(/\s+/g, ' ');
}

function stripInstagramHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^@/, '');
  return trimmed.length === 0 ? null : trimmed;
}

@Injectable()
export class StaffService {
  constructor(private readonly prisma: PrismaService) {}

  async list(salonId: string, opts?: { isActive?: boolean }): Promise<StaffWithServices[]> {
    return this.prisma.staffMember.findMany({
      where: {
        salonId,
        ...(opts?.isActive !== undefined && { isActive: opts.isActive }),
      },
      include: staffWithServicesInclude,
      orderBy: { name: 'asc' },
    });
  }

  async get(salonId: string, id: string): Promise<StaffWithServices> {
    const staff = await this.prisma.staffMember.findFirst({
      where: { id, salonId },
      include: staffWithServicesInclude,
    });
    if (!staff) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.STAFF.NOT_FOUND, message: 'Staff member not found' }],
      });
    }
    return staff;
  }

  async create(
    salonId: string,
    data: {
      name: string;
      role?: string;
      description?: string | null;
      instagramHandle?: string | null;
    },
  ): Promise<StaffWithServices> {
    const name = normalizeName(data.name);
    const role = data.role ? data.role.trim() : null;
    const description = data.description?.trim() || null;
    const instagramHandle = stripInstagramHandle(data.instagramHandle);

    try {
      return await this.prisma.staffMember.create({
        data: {
          salonId,
          name,
          role,
          description,
          instagramHandle,
        },
        include: staffWithServicesInclude,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          errors: [
            {
              code: ErrorCodes.STAFF.DUPLICATE_NAME,
              message: 'Another staff member at this salon already has that name',
            },
          ],
        });
      }
      throw err;
    }
  }

  async update(
    salonId: string,
    id: string,
    data: {
      name?: string;
      role?: string;
      description?: string | null;
      instagramHandle?: string | null;
      isActive?: boolean;
    },
  ): Promise<StaffWithServices> {
    // Verify membership before update so callers get STAFF.NOT_FOUND instead
    // of a silent no-op.
    await this.get(salonId, id);

    const patch: Prisma.StaffMemberUpdateInput = {};
    if (data.name !== undefined) patch.name = normalizeName(data.name);
    if (data.role !== undefined) patch.role = data.role ? data.role.trim() : null;
    if (data.description !== undefined) patch.description = data.description?.trim() || null;
    if (data.instagramHandle !== undefined) {
      patch.instagramHandle = stripInstagramHandle(data.instagramHandle);
    }
    if (data.isActive !== undefined) patch.isActive = data.isActive;

    try {
      return await this.prisma.staffMember.update({
        where: { id },
        data: patch,
        include: staffWithServicesInclude,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          errors: [
            {
              code: ErrorCodes.STAFF.DUPLICATE_NAME,
              message: 'Another staff member at this salon already has that name',
            },
          ],
        });
      }
      throw err;
    }
  }

  /**
   * Soft-delete: flip isActive to false. Preserves serviceAssignments so
   * reactivation is seamless. Hard-delete is available via the raw
   * Prisma API if the owner ever wants it, but we don't expose it
   * through the HTTP surface — too easy to lose booking attribution.
   */
  async softDelete(salonId: string, id: string): Promise<StaffMember> {
    await this.get(salonId, id);
    return this.prisma.staffMember.update({
      where: { id },
      data: { isActive: false },
    });
  }

  /**
   * Replace the full set of service assignments for a staff member.
   * Runs in a transaction so the set is atomic — partial failures
   * never leave the join table in an intermediate state.
   *
   * Every serviceId must belong to the same salon as the staff member
   * or we throw CROSS_SALON_ASSIGNMENT. Duplicates in the input are
   * collapsed (Set).
   */
  async replaceServiceAssignments(
    salonId: string,
    staffMemberId: string,
    serviceIds: string[],
  ): Promise<StaffWithServices> {
    await this.get(salonId, staffMemberId);

    const uniqueIds = Array.from(new Set(serviceIds));

    if (uniqueIds.length > 0) {
      const services = await this.prisma.salonService.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true, salonId: true },
      });
      if (services.length !== uniqueIds.length) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.STAFF.INVALID_SERVICE,
              message: 'One or more services could not be found',
            },
          ],
        });
      }
      const alien = services.find((s) => s.salonId !== salonId);
      if (alien) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.STAFF.CROSS_SALON_ASSIGNMENT,
              message: 'Cannot assign services that belong to a different salon',
            },
          ],
        });
      }
    }

    await this.prisma.$transaction([
      this.prisma.staffServiceAssignment.deleteMany({ where: { staffMemberId } }),
      ...(uniqueIds.length > 0
        ? [
            this.prisma.staffServiceAssignment.createMany({
              data: uniqueIds.map((salonServiceId) => ({ staffMemberId, salonServiceId })),
            }),
          ]
        : []),
    ]);

    return this.get(salonId, staffMemberId);
  }

  /**
   * Validate a staffMemberId for booking assignment.
   *
   * Returns the StaffMember if it exists, belongs to the given salon, and
   * is active. Throws CROSS_SALON_ASSIGNMENT or INACTIVE_CANNOT_ASSIGN
   * otherwise. Used by BookingService.
   */
  async assertAssignable(salonId: string, staffMemberId: string): Promise<StaffMember> {
    const staff = await this.prisma.staffMember.findUnique({ where: { id: staffMemberId } });
    if (!staff) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.STAFF.NOT_FOUND, message: 'Staff member not found' }],
      });
    }
    if (staff.salonId !== salonId) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.STAFF.CROSS_SALON_ASSIGNMENT,
            message: 'Staff member does not belong to this salon',
          },
        ],
      });
    }
    if (!staff.isActive) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.STAFF.INACTIVE_CANNOT_ASSIGN,
            message: 'Cannot assign an inactive staff member to a booking',
          },
        ],
      });
    }
    return staff;
  }

  // ── Per-staff availability ─────────────────────────────────────────

  async listAvailability(salonId: string, staffMemberId: string): Promise<StaffAvailability[]> {
    await this.get(salonId, staffMemberId);
    return this.prisma.staffAvailability.findMany({
      where: { staffMemberId },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  /**
   * Replace the full weekly availability set atomically.
   *
   * The input array may contain 0–7 rows, one per distinct dayOfWeek. We
   * delete the existing set and re-create it in a single transaction so
   * callers never observe a partial write. Duplicate dayOfWeek entries
   * are rejected at the Zod layer; we add a defensive check here too.
   */
  async replaceAvailability(
    salonId: string,
    staffMemberId: string,
    availability: Array<{
      dayOfWeek: number;
      open: boolean;
      startTime: string;
      endTime: string;
    }>,
  ): Promise<StaffAvailability[]> {
    await this.get(salonId, staffMemberId);

    const seen = new Set<number>();
    for (const a of availability) {
      if (a.dayOfWeek < 0 || a.dayOfWeek > 6) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.VALIDATION.INVALID_INPUT,
              message: `dayOfWeek must be 0..6 (got ${a.dayOfWeek})`,
              field: 'dayOfWeek',
            },
          ],
        });
      }
      if (seen.has(a.dayOfWeek)) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.VALIDATION.INVALID_INPUT,
              message: `Duplicate dayOfWeek entry: ${a.dayOfWeek}`,
              field: 'dayOfWeek',
            },
          ],
        });
      }
      seen.add(a.dayOfWeek);
      if (a.open && a.startTime >= a.endTime) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.VALIDATION.INVALID_INPUT,
              message: 'startTime must be earlier than endTime',
              field: 'endTime',
            },
          ],
        });
      }
    }

    await this.prisma.$transaction([
      this.prisma.staffAvailability.deleteMany({ where: { staffMemberId } }),
      ...(availability.length > 0
        ? [
            this.prisma.staffAvailability.createMany({
              data: availability.map((a) => ({
                staffMemberId,
                dayOfWeek: a.dayOfWeek,
                open: a.open,
                startTime: a.startTime,
                endTime: a.endTime,
              })),
            }),
          ]
        : []),
    ]);

    return this.prisma.staffAvailability.findMany({
      where: { staffMemberId },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  async listTimeOff(salonId: string, staffMemberId: string): Promise<StaffTimeOff[]> {
    await this.get(salonId, staffMemberId);
    return this.prisma.staffTimeOff.findMany({
      where: { staffMemberId },
      orderBy: { startAt: 'asc' },
    });
  }

  async createTimeOff(
    salonId: string,
    staffMemberId: string,
    startAt: Date,
    endAt: Date,
    reason?: string | null,
  ): Promise<StaffTimeOff> {
    await this.get(salonId, staffMemberId);
    if (startAt.getTime() >= endAt.getTime()) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.VALIDATION.INVALID_INPUT,
            message: 'startAt must be before endAt',
            field: 'endAt',
          },
        ],
      });
    }
    const cleanReason = reason && reason.trim().length > 0 ? reason.trim() : null;
    return this.prisma.staffTimeOff.create({
      data: { staffMemberId, startAt, endAt, reason: cleanReason },
    });
  }

  async deleteTimeOff(salonId: string, staffMemberId: string, timeOffId: string): Promise<void> {
    await this.get(salonId, staffMemberId);
    const row = await this.prisma.staffTimeOff.findFirst({
      where: { id: timeOffId, staffMemberId },
      select: { id: true },
    });
    if (!row) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.STAFF.NOT_FOUND, message: 'Time-off entry not found' }],
      });
    }
    await this.prisma.staffTimeOff.delete({ where: { id: timeOffId } });
  }
}
