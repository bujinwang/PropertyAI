import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import { sendEmail } from '../services/emailService';
import { rentCollectionService } from '../services/rentCollection.service';

jest.mock('../services/emailService', () => ({
  sendEmail: jest.fn().mockResolvedValue(undefined),
}));

const emailMock = sendEmail as jest.Mock;

describe('Rent reminder job', () => {
  let leaseId: string;
  let rentalId: string;
  let tenantId: string;
  let dueSoonId: string;

  beforeAll(async () => {
    await resetDatabase(prisma);

    const manager = await prisma.user.create({
      data: {
        email: 'reminder-manager@example.com',
        password: 'not-used',
        firstName: 'Rae',
        lastName: 'Manager',
        role: 'PROPERTY_MANAGER',
      },
    });
    const tenant = await prisma.user.create({
      data: {
        email: 'reminder-tenant@example.com',
        password: 'not-used',
        firstName: 'Tess',
        lastName: 'Tenant',
        role: 'TENANT',
      },
    });
    tenantId = tenant.id;

    const rental = await prisma.rental.create({
      data: {
        title: 'Pine Ridge',
        address: '9 Pine Ridge',
        city: 'Austin',
        state: 'TX',
        zipCode: '78704',
        propertyType: 'HOUSE',
        slug: 'pine-ridge-9',
        rent: 1000,
        managerId: manager.id,
        ownerId: manager.id,
        createdById: manager.id,
      },
    });
    rentalId = rental.id;

    const lease = await prisma.lease.create({
      data: {
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        rentAmount: 1000,
        securityDeposit: 1000,
        rentalId: rental.id,
        tenantId: tenant.id,
      },
    });
    leaseId = lease.id;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  it('reminds open charges due soon or overdue, once per cooldown', async () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const day = 24 * 60 * 60 * 1000;

    const dueSoon = await prisma.rentCharge.create({
      data: {
        leaseId,
        rentalId,
        tenantId,
        periodStart: new Date('2026-12-01T00:00:00.000Z'),
        periodEnd: new Date('2027-01-01T00:00:00.000Z'),
        dueDate: new Date(now.getTime() + day),
        amountDue: 1000,
      },
    });
    dueSoonId = dueSoon.id;

    const overdue = await prisma.rentCharge.create({
      data: {
        leaseId,
        rentalId,
        tenantId,
        periodStart: new Date('2026-11-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-01T00:00:00.000Z'),
        dueDate: new Date(now.getTime() - 2 * day),
        amountDue: 500,
        amountPaid: 200,
        status: 'PARTIAL',
      },
    });

    await prisma.rentCharge.create({
      data: {
        leaseId,
        rentalId,
        tenantId,
        periodStart: new Date('2027-01-01T00:00:00.000Z'),
        periodEnd: new Date('2027-02-01T00:00:00.000Z'),
        dueDate: new Date(now.getTime() + 30 * day),
        amountDue: 1000,
      },
    });

    await prisma.rentCharge.create({
      data: {
        leaseId,
        rentalId,
        tenantId,
        periodStart: new Date('2026-10-01T00:00:00.000Z'),
        periodEnd: new Date('2026-11-01T00:00:00.000Z'),
        dueDate: new Date(now.getTime() + day),
        amountDue: 1000,
        amountPaid: 1000,
        status: 'PAID',
      },
    });

    const first = await rentCollectionService.collectDueRents(now);
    expect(first).toEqual({ considered: 2, sent: 2 });
    expect(emailMock).toHaveBeenCalledTimes(2);

    const amounts = emailMock.mock.calls.map((call) => call[2] as string);
    expect(amounts.some((text) => text.includes('$1000.00'))).toBe(true);
    expect(amounts.some((text) => text.includes('$300.00'))).toBe(true);
    const subjects = emailMock.mock.calls.map((call) => call[1] as string);
    expect(subjects).toContain('Rent payment overdue');

    const stamped = await prisma.rentCharge.findUnique({ where: { id: dueSoonId } });
    expect(stamped?.lastReminderAt).not.toBeNull();
    const overdueRow = await prisma.rentCharge.findUnique({ where: { id: overdue.id } });
    expect(overdueRow?.lastReminderAt).not.toBeNull();

    const second = await rentCollectionService.collectDueRents(now);
    expect(second).toEqual({ considered: 0, sent: 0 });
    expect(emailMock).toHaveBeenCalledTimes(2);
  });
});
