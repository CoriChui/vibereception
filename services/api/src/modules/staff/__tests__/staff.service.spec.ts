import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { StaffService } from '../staff.service.js';

/*
 * Staff service integration tests. Run against the real dev DB — the
 * expression unique index and foreign-key cascades can't be faithfully
 * mocked, and the rest of the booking suite already relies on the live
 * database.
 */

describe('StaffService', () => {
  let prisma: PrismaService;
  let service: StaffService;
  let moduleRef: TestingModule;

  async function createUserAndSalon() {
    const user = await prisma.user.create({
      data: {
        email: `staff-test-${randomUUID()}@example.com`,
        name: 'Staff Test User',
      },
    });
    const salon = await prisma.salon.create({
      data: {
        name: 'Staff Test Salon',
        userId: user.id,
      },
    });
    return { userId: user.id, salonId: salon.id };
  }

  async function createService(salonId: string, name = 'Haircut') {
    return prisma.salonService.create({
      data: {
        salonId,
        name,
        price: '25.00',
        durationMinutes: 30,
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    moduleRef = await Test.createTestingModule({
      providers: [{ provide: PrismaService, useValue: prisma }, StaffService],
    }).compile();

    service = moduleRef.get(StaffService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: 'staff-test-' } } });
    await prisma.$disconnect();
    await moduleRef.close();
  });

  it('create + list returns the staff member with normalized name', async () => {
    const { salonId } = await createUserAndSalon();
    const created = await service.create(salonId, { name: '  Maria  Smith  ', role: 'Stylist' });
    expect(created.name).toBe('Maria Smith');
    expect(created.role).toBe('Stylist');
    expect(created.isActive).toBe(true);

    const list = await service.list(salonId);
    expect(list.map((s) => s.id)).toContain(created.id);
  });

  it('case-insensitive name uniqueness per salon', async () => {
    const { salonId } = await createUserAndSalon();
    await service.create(salonId, { name: 'Anna' });
    await expect(service.create(salonId, { name: 'anna' })).rejects.toThrow(ConflictException);
    await expect(service.create(salonId, { name: ' ANNA ' })).rejects.toThrow(ConflictException);
  });

  it('same name allowed across different salons', async () => {
    const { salonId: a } = await createUserAndSalon();
    const { salonId: b } = await createUserAndSalon();
    await service.create(a, { name: 'Jamie' });
    await expect(service.create(b, { name: 'Jamie' })).resolves.toMatchObject({ name: 'Jamie' });
  });

  it('soft-delete sets isActive=false but keeps row', async () => {
    const { salonId } = await createUserAndSalon();
    const s = await service.create(salonId, { name: 'Leo' });
    await service.softDelete(salonId, s.id);
    const after = await prisma.staffMember.findUnique({ where: { id: s.id } });
    expect(after?.isActive).toBe(false);
  });

  it('replaceServiceAssignments rejects cross-salon service', async () => {
    const { salonId: a } = await createUserAndSalon();
    const { salonId: b } = await createUserAndSalon();
    const staff = await service.create(a, { name: 'Nico' });
    const alien = await createService(b);
    await expect(service.replaceServiceAssignments(a, staff.id, [alien.id])).rejects.toThrow(
      BadRequestException,
    );
  });

  it('replaceServiceAssignments replaces full set atomically', async () => {
    const { salonId } = await createUserAndSalon();
    const staff = await service.create(salonId, { name: 'Olivia' });
    const s1 = await createService(salonId, 'Haircut');
    const s2 = await createService(salonId, 'Color');

    let result = await service.replaceServiceAssignments(salonId, staff.id, [s1.id, s2.id]);
    expect(result.serviceAssignments).toHaveLength(2);

    result = await service.replaceServiceAssignments(salonId, staff.id, [s1.id]);
    expect(result.serviceAssignments).toHaveLength(1);
    expect(result.serviceAssignments[0].salonServiceId).toBe(s1.id);

    result = await service.replaceServiceAssignments(salonId, staff.id, []);
    expect(result.serviceAssignments).toHaveLength(0);
  });

  it('assertAssignable throws on cross-salon, inactive, or unknown staff', async () => {
    const { salonId: a } = await createUserAndSalon();
    const { salonId: b } = await createUserAndSalon();
    const staffA = await service.create(a, { name: 'Priya' });

    // Cross-salon
    await expect(service.assertAssignable(b, staffA.id)).rejects.toThrow(BadRequestException);

    // Inactive
    await service.softDelete(a, staffA.id);
    await expect(service.assertAssignable(a, staffA.id)).rejects.toThrow(BadRequestException);

    // Unknown id
    await expect(service.assertAssignable(a, randomUUID())).rejects.toThrow(NotFoundException);
  });
});
