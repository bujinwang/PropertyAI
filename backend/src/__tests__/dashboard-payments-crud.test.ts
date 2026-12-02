import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import app from '../app';
import { resetDatabase } from './testDb';

const prisma = new PrismaClient();

const DAY = 24 * 60 * 60 * 1000;

/**
 * Write path for the dashboard Payments page (Add / Edit / Delete).
 *
 * The reads are covered by dashboard-endpoints.test.ts; this file pins the CRUD
 * contract the Payment form actually calls (POST / PUT / DELETE /api/payments).
 */
describe('Dashboard payment CRUD', () => {
  let server: http.Server;
  const base = Date.now();

  let managerId: string;
  let managerToken: string;
  let residentToken: string;
  let tenantId: string;
  let leaseId: string;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    await resetDatabase(prisma);

    const manager = await prisma.user.create({
      data: {
        email: 'pay-manager@example.com',
        password: 'password123',
        firstName: 'Pat',
        lastName: 'Payne',
        role: 'PROPERTY_MANAGER',
      },
    });
    managerId = manager.id;
    managerToken = jwt.sign({ id: managerId, role: 'PROPERTY_MANAGER' }, process.env.JWT_SECRET || 'secret');

    const tenant = await prisma.user.create({
      data: {
        email: 'pay-tenant@example.com',
        password: 'password123',
        firstName: 'Tina',
        lastName: 'Tenant',
        role: 'TENANT',
      },
    });
    tenantId = tenant.id;
    residentToken = jwt.sign({ id: tenantId, role: 'TENANT' }, process.env.JWT_SECRET || 'secret');

    const rental = await prisma.rental.create({
      data: {
        title: 'CRUD Court',
        address: '12 Ledger Lane',
        city: 'Testville',
        state: 'TS',
        zipCode: '12345',
        country: 'USA',
        propertyType: 'APARTMENT',
        unitNumber: 'C-1',
        size: 500,
        bedrooms: 1,
        bathrooms: 1,
        rent: 1100,
        deposit: 1100,
        isAvailable: false,
        status: 'ACTIVE',
        slug: `crud-${base}`,
        managerId,
        ownerId: managerId,
        createdById: managerId,
      },
    });

    const lease = await prisma.lease.create({
      data: {
        startDate: new Date(base - 20 * DAY),
        endDate: new Date(base + 345 * DAY),
        rentAmount: 1100,
        securityDeposit: 1100,
        rentalId: rental.id,
        tenantId,
      },
    });
    leaseId = lease.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  });

  function createPayment(body: Record<string, unknown>, token = managerToken) {
    return request(server).post('/api/payments').set('Authorization', `Bearer ${token}`).send(body);
  }

  it('records a payment and returns the dashboard record shape', async () => {
    const res = await createPayment({ tenantId, leaseId, amount: 1100, status: 'pending', notes: 'December rent' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId,
      leaseId,
      amount: 1100,
      status: 'pending',
      notes: 'December rent',
      tenantName: 'Tina Tenant',
      leaseDetails: `Lease ${leaseId.slice(0, 8)} • C-1`,
      paymentMethod: 'unknown',
    });
    expect(typeof res.body.id).toBe('string');

    const stored = await prisma.transaction.findUnique({ where: { id: res.body.id } });
    expect(stored?.status).toBe('PENDING');
    expect(stored?.type).toBe('RENT_PAYMENT');
  });

  it('accepts a completed payment dated with a bare YYYY-MM-DD', async () => {
    const date = new Date(base - 3 * DAY).toISOString().slice(0, 10);
    const res = await createPayment({ leaseId, amount: 25.5, status: 'completed', paymentDate: date });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('completed');
    expect(res.body.paymentDate).toBe(new Date(`${date}T00:00:00`).toISOString());
  });

  it('rejects invalid input with 400 and a resident with 403', async () => {
    expect((await createPayment({ leaseId, amount: 0 })).status).toBe(400);
    expect((await createPayment({ leaseId, amount: -5 })).status).toBe(400);
    expect((await createPayment({ amount: 100 })).status).toBe(400);
    expect((await createPayment({ leaseId: 'does-not-exist', amount: 100 })).status).toBe(404);
    expect((await createPayment({ leaseId, amount: 100 }, residentToken)).status).toBe(403);
  });

  it('updates a payment and refuses unknown statuses', async () => {
    const created = await createPayment({ leaseId, amount: 1100, status: 'pending' });
    const id = created.body.id;

    const markPaid = await request(server)
      .put(`/api/payments/${id}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'completed', notes: 'Paid by cheque' });
    expect(markPaid.status).toBe(200);
    expect(markPaid.body).toMatchObject({ status: 'completed', notes: 'Paid by cheque' });

    const typo = await request(server)
      .put(`/api/payments/${id}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'paid' });
    expect(typo.status).toBe(400);

    const missing = await request(server)
      .put('/api/payments/nope')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'completed' });
    expect(missing.status).toBe(404);
  });

  it('deletes a payment', async () => {
    const created = await createPayment({ leaseId, amount: 40 });
    const id = created.body.id;

    const del = await request(server)
      .delete(`/api/payments/${id}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(del.status).toBe(200);
    expect(await prisma.transaction.findUnique({ where: { id } })).toBeNull();

    const again = await request(server)
      .delete(`/api/payments/${id}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(again.status).toBe(404);
  });
});
