import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, SalonService as PrismaSalonService } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

const salonWithServicesInclude = { services: true } as const;
type SalonWithServices = Prisma.SalonGetPayload<{ include: typeof salonWithServicesInclude }>;

@Injectable()
export class SalonService {
  constructor(private readonly prisma: PrismaService) {}

  async findByUserId(userId: string): Promise<SalonWithServices | null> {
    return this.prisma.salon.findUnique({
      where: { userId },
      include: salonWithServicesInclude,
    });
  }

  async create(
    userId: string,
    data: {
      name: string;
      description?: string;
      phone?: string;
      address?: string;
      timezone?: string;
      tone?: string;
      businessHours?: unknown;
    },
  ): Promise<SalonWithServices> {
    const existing = await this.findByUserId(userId);
    if (existing) {
      throw new ConflictException({
        errors: [
          { code: ErrorCodes.SALON.ALREADY_EXISTS, message: 'Salon already exists for this user' },
        ],
      });
    }
    const { businessHours, ...rest } = data;
    return this.prisma.salon.create({
      data: {
        ...rest,
        userId,
        timezone: data.timezone ?? 'UTC',
        ...(businessHours !== undefined && {
          businessHours: businessHours as Prisma.InputJsonValue,
        }),
      },
      include: salonWithServicesInclude,
    });
  }

  async update(
    userId: string,
    data: {
      name?: string;
      description?: string;
      phone?: string;
      address?: string;
      timezone?: string;
      tone?: string;
      businessHours?: unknown;
    },
  ): Promise<SalonWithServices> {
    const salon = await this.findByUserId(userId);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const { businessHours, ...rest } = data;
    return this.prisma.salon.update({
      where: { id: salon.id },
      data: {
        ...rest,
        ...(businessHours !== undefined && {
          businessHours: businessHours as Prisma.InputJsonValue,
        }),
      },
      include: salonWithServicesInclude,
    });
  }

  async createService(
    userId: string,
    data: {
      name: string;
      description?: string;
      price: string;
      durationMinutes: number;
      isActive?: boolean;
    },
  ): Promise<PrismaSalonService> {
    const salon = await this.findByUserId(userId);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    return this.prisma.salonService.create({
      data: {
        ...data,
        isActive: data.isActive ?? true,
        salonId: salon.id,
      },
    });
  }

  async updateService(
    userId: string,
    serviceId: string,
    data: {
      name?: string;
      description?: string;
      price?: string;
      durationMinutes?: number;
      isActive?: boolean;
    },
  ): Promise<PrismaSalonService> {
    const salon = await this.findByUserId(userId);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const service = salon.services.find((s) => s.id === serviceId);
    if (!service) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.SERVICE_NOT_FOUND, message: 'Service not found' }],
      });
    }
    return this.prisma.salonService.update({
      where: { id: serviceId },
      data,
    });
  }

  async deleteService(userId: string, serviceId: string): Promise<void> {
    const salon = await this.findByUserId(userId);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const service = salon.services.find((s) => s.id === serviceId);
    if (!service) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.SERVICE_NOT_FOUND, message: 'Service not found' }],
      });
    }
    await this.prisma.salonService.delete({ where: { id: serviceId } });
  }
}
