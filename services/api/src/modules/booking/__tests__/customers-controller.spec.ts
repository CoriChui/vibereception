/**
 * CustomersController GET /:id + PATCH /:id tests.
 *
 * Covers:
 *   - detail payload shape (customer + bookings + conversations + stats)
 *   - lifetime value sums the right statuses and skips CANCELLED / NO_SHOW
 *   - conversations are joined via instagramId + channel
 *   - cross-salon lookup returns 404 (no data leak)
 *   - PATCH merges notes + tags into attributes without clobbering
 *     unrelated keys
 *
 * Runs against the live dev database — mirrors the other __tests__ files
 * in this directory. Each test creates a fresh salon via randomUUID so
 * the rows don't collide with concurrent runs.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CustomersController } from '../customers.controller';
import { PrismaService } from '../../../prisma/prisma.service';
import { PrismaModule } from '../../../prisma/prisma.module';
import type { User } from '@prisma/client';

const TEST_PREFIX = 'test-customer-detail';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

let prisma: PrismaService;

async function createSalon(): Promise<{ userId: string; salonId: string }> {
  const userId = testId();
  const salonId = testId();
  await prisma.user.create({
    data: { id: userId, email: `${userId}@test.local`, name: 'Detail Test' },
  });
  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'Detail Test Salon',
      userId,
      timezone: 'UTC',
      activeBookingProvider: 'BUILT_IN',
      businessHours: {
        monday: { open: true, start: '00:00', end: '23:59' },
        tuesday: { open: true, start: '00:00', end: '23:59' },
        wednesday: { open: true, start: '00:00', end: '23:59' },
        thursday: { open: true, start: '00:00', end: '23:59' },
        friday: { open: true, start: '00:00', end: '23:59' },
        saturday: { open: true, start: '00:00', end: '23:59' },
        sunday: { open: true, start: '00:00', end: '23:59' },
      },
    },
  });
  return { userId, salonId };
}

describe('CustomersController /:id', () => {
  let controller: CustomersController;

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [PrismaModule],
      controllers: [CustomersController],
    }).compile();

    controller = module.get<CustomersController>(CustomersController);
    prisma = module.get<PrismaService>(PrismaService);
  });

  afterAll(async () => {
    // Soft-cleanup: delete everything we created via the TEST_PREFIX.
    // Uses raw delete because cascades take care of bookings + messages.
    await prisma.booking.deleteMany({ where: { salonId: { startsWith: TEST_PREFIX } } });
    await prisma.message.deleteMany({
      where: { conversation: { salonId: { startsWith: TEST_PREFIX } } },
    });
    await prisma.conversation.deleteMany({ where: { salonId: { startsWith: TEST_PREFIX } } });
    await prisma.customer.deleteMany({ where: { salonId: { startsWith: TEST_PREFIX } } });
    await prisma.salon.deleteMany({ where: { id: { startsWith: TEST_PREFIX } } });
    await prisma.user.deleteMany({ where: { id: { startsWith: TEST_PREFIX } } });
  });

  it('returns customer + bookings + conversations + stats', async () => {
    const { userId, salonId } = await createSalon();
    const service = await prisma.salonService.create({
      data: { salonId, name: 'Cut', price: '50', durationMinutes: 30 },
    });

    const customer = await prisma.customer.create({
      data: {
        salonId,
        name: 'Ada Lovelace',
        phone: '+14155551234',
        email: 'ada@example.com',
        instagramId: 'ada_ig',
      },
    });

    // Two completed bookings (priced) + one cancelled (should be skipped
    // from lifetime value).
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    await prisma.booking.createMany({
      data: [
        {
          salonId,
          customerId: customer.id,
          serviceId: service.id,
          serviceName: 'Cut',
          durationMinutes: 30,
          startTime: new Date(now - 7 * 24 * hour),
          endTime: new Date(now - 7 * 24 * hour + 30 * 60 * 1000),
          status: 'COMPLETED',
        },
        {
          salonId,
          customerId: customer.id,
          serviceId: service.id,
          serviceName: 'Cut',
          durationMinutes: 30,
          startTime: new Date(now + 2 * 24 * hour),
          endTime: new Date(now + 2 * 24 * hour + 30 * 60 * 1000),
          status: 'CONFIRMED',
        },
        {
          salonId,
          customerId: customer.id,
          serviceId: service.id,
          serviceName: 'Cut',
          durationMinutes: 30,
          startTime: new Date(now - 14 * 24 * hour),
          endTime: new Date(now - 14 * 24 * hour + 30 * 60 * 1000),
          status: 'CANCELLED',
        },
      ],
    });

    // One Instagram conversation tied to the customer via instagramId.
    const conv = await prisma.conversation.create({
      data: {
        salonId,
        externalUserId: 'ada_ig',
        externalUserName: 'Ada',
        channel: 'INSTAGRAM',
        status: 'ACTIVE',
      },
    });
    await prisma.message.create({
      data: {
        conversationId: conv.id,
        content: 'Hi! Book me in for tomorrow.',
        role: 'USER',
      },
    });

    const result = await controller.getOne({ id: userId } as User, customer.id);

    expect(result.data.customer.id).toBe(customer.id);
    expect(result.data.customer.name).toBe('Ada Lovelace');

    expect(result.data.bookings).toHaveLength(3);
    // Ordered startTime DESC — the future booking comes first.
    expect(result.data.bookings[0].status).toBe('CONFIRMED');
    // priceCents pulled from the SalonService row.
    expect(result.data.bookings[0].priceCents).toBe(5000);

    expect(result.data.conversations).toHaveLength(1);
    expect(result.data.conversations[0].id).toBe(conv.id);
    expect(result.data.conversations[0].messageCount).toBe(1);
    expect(result.data.conversations[0].lastMessageSnippet).toContain('Book me in');

    // Stats: 3 bookings total, $100 lifetime value (only the two
    // non-cancelled rows contribute), 1 upcoming, 1 cancelled, 0 no-show.
    expect(result.data.stats.lifetimeBookingCount).toBe(3);
    expect(result.data.stats.lifetimeValueCents).toBe(10_000);
    expect(result.data.stats.upcomingCount).toBe(1);
    expect(result.data.stats.cancelledCount).toBe(1);
    expect(result.data.stats.noShowCount).toBe(0);
  });

  it('returns 404 for cross-salon lookup', async () => {
    const salonA = await createSalon();
    const salonB = await createSalon();

    const customerA = await prisma.customer.create({
      data: { salonId: salonA.salonId, name: 'Salon A Customer' },
    });

    // Salon B's owner tries to read salon A's customer.
    await expect(
      controller.getOne({ id: salonB.userId } as User, customerA.id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('PATCH /:id merges notes and tags into attributes', async () => {
    const { userId, salonId } = await createSalon();

    const customer = await prisma.customer.create({
      data: {
        salonId,
        name: 'Merge Test',
        // Pre-existing unrelated attribute — must survive the patch.
        attributes: { dedupeSource: 'IMPORT_CSV' },
      },
    });

    const patched = await controller.update({ id: userId } as User, customer.id, {
      notes: 'Prefers afternoon slots',
      tags: ['vip', 'referral'],
    });

    const attrs = patched.data.attributes as Record<string, unknown>;
    expect(attrs.notes).toBe('Prefers afternoon slots');
    expect(attrs.tags).toEqual(['vip', 'referral']);
    // Unrelated key preserved:
    expect(attrs.dedupeSource).toBe('IMPORT_CSV');

    // Second patch — only tags change; notes stays; dedupeSource stays.
    const patched2 = await controller.update({ id: userId } as User, customer.id, {
      tags: ['returning'],
    });
    const attrs2 = patched2.data.attributes as Record<string, unknown>;
    expect(attrs2.notes).toBe('Prefers afternoon slots');
    expect(attrs2.tags).toEqual(['returning']);
    expect(attrs2.dedupeSource).toBe('IMPORT_CSV');
  });
});
