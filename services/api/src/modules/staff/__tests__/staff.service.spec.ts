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

  // ── Per-staff availability ────────────────────────────────────────

  it('replaceAvailability stores and returns weekly rows atomically', async () => {
    const { salonId } = await createUserAndSalon();
    const staff = await service.create(salonId, { name: 'Rose' });

    const rows = await service.replaceAvailability(salonId, staff.id, [
      { dayOfWeek: 1, open: true, startTime: '09:00', endTime: '17:00' },
      { dayOfWeek: 3, open: true, startTime: '10:00', endTime: '14:00' },
      { dayOfWeek: 0, open: false, startTime: '09:00', endTime: '17:00' },
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.dayOfWeek)).toEqual([0, 1, 3]);

    // Replace with a smaller set — old rows must disappear.
    const next = await service.replaceAvailability(salonId, staff.id, [
      { dayOfWeek: 2, open: true, startTime: '08:00', endTime: '12:00' },
    ]);
    expect(next).toHaveLength(1);
    expect(next[0].dayOfWeek).toBe(2);

    // Empty set clears everything.
    const cleared = await service.replaceAvailability(salonId, staff.id, []);
    expect(cleared).toHaveLength(0);
  });

  it('replaceAvailability rejects invalid windows', async () => {
    const { salonId } = await createUserAndSalon();
    const staff = await service.create(salonId, { name: 'Sam' });

    // start >= end
    await expect(
      service.replaceAvailability(salonId, staff.id, [
        { dayOfWeek: 1, open: true, startTime: '17:00', endTime: '09:00' },
      ]),
    ).rejects.toThrow(BadRequestException);

    // duplicate dayOfWeek
    await expect(
      service.replaceAvailability(salonId, staff.id, [
        { dayOfWeek: 1, open: true, startTime: '09:00', endTime: '12:00' },
        { dayOfWeek: 1, open: true, startTime: '13:00', endTime: '17:00' },
      ]),
    ).rejects.toThrow(BadRequestException);
  });

  it('createTimeOff + listTimeOff + deleteTimeOff roundtrip', async () => {
    const { salonId } = await createUserAndSalon();
    const staff = await service.create(salonId, { name: 'Tina' });

    const start = new Date('2026-05-01T00:00:00Z');
    const end = new Date('2026-05-02T00:00:00Z');
    const created = await service.createTimeOff(salonId, staff.id, start, end, 'Vacation');
    expect(created.reason).toBe('Vacation');

    const list = await service.listTimeOff(salonId, staff.id);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(created.id);

    await service.deleteTimeOff(salonId, staff.id, created.id);
    const after = await service.listTimeOff(salonId, staff.id);
    expect(after).toHaveLength(0);
  });

  it('createTimeOff rejects inverted range', async () => {
    const { salonId } = await createUserAndSalon();
    const staff = await service.create(salonId, { name: 'Uma' });
    await expect(
      service.createTimeOff(
        salonId,
        staff.id,
        new Date('2026-05-02T00:00:00Z'),
        new Date('2026-05-01T00:00:00Z'),
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
