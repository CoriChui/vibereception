import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StaffMember } from '@prisma/client';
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
    data: { name: string; role?: string; instagramHandle?: string | null },
  ): Promise<StaffWithServices> {
    const name = normalizeName(data.name);
    const role = data.role ? data.role.trim() : null;
    const instagramHandle = stripInstagramHandle(data.instagramHandle);

    try {
      return await this.prisma.staffMember.create({
        data: {
          salonId,
          name,
          role,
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
}
