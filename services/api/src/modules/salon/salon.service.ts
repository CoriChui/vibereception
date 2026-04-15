import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingProvider,
  Prisma,
  SalonService as PrismaSalonService,
  StaffAssignmentPolicy,
} from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

const salonWithServicesInclude = {
  services: { where: { isActive: true }, orderBy: { createdAt: 'asc' as const } },
} as const;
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
      staffAssignmentPolicy?: StaffAssignmentPolicy;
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
    // Imported services (provider-linked) cannot have their name changed —
    // the name must stay in sync with the external catalog for booking
    // routing to work (Calendly event type matching, Square catalog lookup).
    if (service.provider) {
      if (data.name && data.name !== service.name) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.SALON.CANNOT_RENAME_IMPORTED_SERVICE,
              message:
                'Imported services cannot be renamed. Update the name in the provider and re-import.',
              field: 'name',
            },
          ],
        });
      }
      if (data.durationMinutes && data.durationMinutes !== service.durationMinutes) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.SALON.CANNOT_RENAME_IMPORTED_SERVICE,
              message:
                'Imported service duration is managed by the provider. Update it there and re-import.',
              field: 'durationMinutes',
            },
          ],
        });
      }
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

  /**
   * Upsert a batch of services imported from a provider's native catalog.
   *
   * Idempotent on (salonId, provider, externalServiceId): re-running the
   * import after adding new Calendly event types or Square catalog items
   * updates existing rows (name/price/duration/description) and inserts
   * new ones, without duplicating. Manually-created services (no
   * provider + no externalServiceId) are left alone.
   */
  async batchImportServices(
    userId: string,
    data: {
      provider: string;
      externalAccountId?: string;
      services: Array<{
        name: string;
        description?: string;
        price: string;
        durationMinutes: number;
        externalServiceId: string;
      }>;
    },
  ): Promise<PrismaSalonService[]> {
    const salon = await this.findByUserId(userId);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }

    // Validate the provider enum — controller receives it as a string
    // so we check it here against Prisma's generated enum values.
    const validProviders = Object.values(BookingProvider);
    if (!validProviders.includes(data.provider as BookingProvider)) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_NOT_CONFIGURED,
            message: `Invalid provider: ${data.provider}`,
          },
        ],
      });
    }
    const provider = data.provider as BookingProvider;

    if (data.services.length === 0) {
      return [];
    }

    // Transaction: each row is an upsert keyed on the unique index.
    // We return the final rows in one array for the controller to
    // respond with. Prisma doesn't support bulk upsert natively, so
    // this is N individual upserts wrapped in $transaction.
    const upserts = data.services.map((svc) =>
      this.prisma.salonService.upsert({
        where: {
          external_service_idempotency: {
            salonId: salon.id,
            provider,
            externalServiceId: svc.externalServiceId,
          },
        },
        create: {
          salonId: salon.id,
          provider,
          externalServiceId: svc.externalServiceId,
          externalAccountId: data.externalAccountId ?? null,
          name: svc.name,
          description: svc.description ?? null,
          price: svc.price,
          durationMinutes: svc.durationMinutes,
          isActive: true,
        },
        update: {
          name: svc.name,
          description: svc.description ?? null,
          price: svc.price,
          durationMinutes: svc.durationMinutes,
          externalAccountId: data.externalAccountId ?? null,
          isActive: true,
        },
      }),
    );
    return this.prisma.$transaction(upserts);
  }
}
