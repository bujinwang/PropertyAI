import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import app from '../app';
import { resetDatabase } from './testDb';

const prisma = new PrismaClient();

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Local midnight, matching the controllers' startOfToday(). */
function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Dashboard endpoint suite.
 *
 * One listener for the whole file: passing the app to supertest makes it bind
 * and close a listener per request, which can race the previous close. The
 * database is reset exactly once in beforeAll; every assertion is scoped to the
 * rows this suite created (mostly by propertyId) so the tests do not depend on
 * execution order.
 *
 * NOTE: rentals that are NOT supposed to be vacant are created with
 * isAvailable: false, otherwise they would pollute the vacant-units assertions,
 * which are intentionally global.
 */
describe('Dashboard list endpoints', () => {
  let server: http.Server;
  let managerId: string;
  let tenantAId: string;
  let tenantBId: string;
  let tenantCId: string;
  let tenantDId: string;
  let authToken: string;

  const base = Date.now();

  async function makeUser(email: string, firstName: string, lastName: string, role: string) {
    return prisma.user.create({
      data: { email, password: 'password123', firstName, lastName, role: role as never },
    });
  }

  async function makeRental(options: {
    slug: string;
    title?: string;
    unitNumber?: string | null;
    availableDate?: Date | null;
    createdAt?: Date;
    isAvailable?: boolean;
    status?: string;
    description?: string | null;
  }) {
    return prisma.rental.create({
      data: {
        title: options.title ?? options.slug,
        description: options.description ?? null,
        address: '1 Dashboard Way',
        city: 'Testville',
        state: 'TS',
        zipCode: '12345',
        country: 'USA',
        propertyType: 'APARTMENT',
        unitNumber: options.unitNumber === undefined ? options.slug : options.unitNumber,
        size: 750.5,
        bedrooms: 2,
        bathrooms: 1.5,
        rent: 1500,
        deposit: 1500,
        availableDate: options.availableDate === undefined ? null : options.availableDate,
        isAvailable: options.isAvailable ?? true,
        status: (options.status ?? 'ACTIVE') as never,
        slug: options.slug,
        managerId,
        ownerId: managerId,
        createdById: managerId,
        ...(options.createdAt ? { createdAt: options.createdAt } : {}),
      },
    });
  }

  async function makeLease(rentalId: string, tenantId: string) {
    return prisma.lease.create({
      data: {
        startDate: new Date(base - 365 * DAY),
        endDate: new Date(base + 365 * DAY),
        rentAmount: 1500,
        securityDeposit: 1500,
        rentalId,
        tenantId,
      },
    });
  }

  // ----- fixtures created in beforeAll -----
  let vacant: Awaited<ReturnType<typeof makeRental>>;
  let vacantOrdered: string[] = [];

  let overdueRentalId: string;
  let overdueOtherLeaseId: string;
  let t10: { id: string; transactionDate: Date };
  let t2: { id: string; transactionDate: Date };
  let t7: { id: string; transactionDate: Date };

  let paymentsRentalId: string;
  let paymentsLeaseId: string;
  let pPending: { id: string; transactionDate: Date };
  let pCompleted: { id: string };
  let pFailed: { id: string };
  let pRefunded: { id: string };

  let docsRentalId: string;
  let docsLeaseId: string;
  let maintenanceRequestId: string;
  let d1: { id: string };
  let d2: { id: string };
  let d3: { id: string };

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    await resetDatabase(prisma);

    const manager = await makeUser('dashboard-manager@example.com', 'Docs', 'Manager', 'PROPERTY_MANAGER');
    managerId = manager.id;
    authToken = jwt.sign({ id: managerId, role: 'PROPERTY_MANAGER' }, process.env.JWT_SECRET || 'secret');

    tenantAId = (await makeUser('nora@example.com', 'Nora', 'Tenant', 'TENANT')).id;
    tenantBId = (await makeUser('bob@example.com', 'Bob', 'Other', 'TENANT')).id;
    tenantCId = (await makeUser('paula@example.com', 'Paula', 'Payer', 'TENANT')).id;
    tenantDId = (await makeUser('dana@example.com', 'Dana', 'Doc', 'TENANT')).id;

    // --- vacant fixtures: 6 eligible (two of them edge cases) + 2 excluded ---
    const v1 = await makeRental({
      slug: 'vacant-1',
      unitNumber: 'V-101',
      availableDate: new Date(base - 3 * DAY),
      description: 'Sunny corner unit',
    });
    const v2 = await makeRental({
      slug: 'vacant-2',
      title: 'Fallback Title Unit',
      unitNumber: null,
      availableDate: new Date(base - 2 * DAY),
    });
    const v3 = await makeRental({ slug: 'vacant-3', availableDate: new Date(base - 1 * DAY) });
    const v4 = await makeRental({ slug: 'vacant-4', availableDate: new Date(base + 1 * DAY) });
    const v5 = await makeRental({ slug: 'vacant-5', availableDate: new Date(base + 2 * DAY) });
    const v6 = await makeRental({
      slug: 'vacant-6',
      availableDate: null,
      createdAt: new Date(base - 30 * DAY),
    });
    const unavailable = await makeRental({
      slug: 'vacant-unavailable',
      availableDate: new Date(base - 4 * DAY),
      isAvailable: false,
    });
    const nonActive = await makeRental({
      slug: 'vacant-pending-status',
      availableDate: new Date(base - 4 * DAY),
      status: 'PENDING',
    });

    vacant = v1;
    vacantOrdered = [v1.id, v2.id, v3.id, v4.id, v5.id, v6.id];
    expect(unavailable.id).toBeTruthy();
    expect(nonActive.id).toBeTruthy();

    // --- overdue fixtures ---
    const overdueRental = await makeRental({
      slug: 'overdue-rental',
      unitNumber: 'OV-1',
      isAvailable: false,
    });
    overdueRentalId = overdueRental.id;
    const overdueLease = await makeLease(overdueRental.id, tenantAId);

    const now = Date.now();
    // .5-day offsets keep Math.floor((now - transactionDate) / DAY) stable even
    // if the request runs a few seconds later.
    t10 = await prisma.transaction.create({
      data: {
        amount: 1000,
        type: 'RENT_PAYMENT',
        status: 'PENDING',
        description: 'Overdue rent, oldest',
        leaseId: overdueLease.id,
        transactionDate: new Date(now - (10 * DAY + 12 * HOUR)),
      },
    });
    t2 = await prisma.transaction.create({
      data: {
        amount: 2000,
        type: 'RENT_PAYMENT',
        status: 'PENDING',
        leaseId: overdueLease.id,
        transactionDate: new Date(now - (2 * DAY + 12 * HOUR)),
      },
    });
    // Today-dated pending transaction: must NOT count as overdue.
    await prisma.transaction.create({
      data: {
        amount: 3000,
        type: 'RENT_PAYMENT',
        status: 'PENDING',
        leaseId: overdueLease.id,
        transactionDate: new Date(startOfToday().getTime() + HOUR),
      },
    });
    await prisma.transaction.create({
      data: {
        amount: 4000,
        type: 'RENT_PAYMENT',
        status: 'COMPLETED',
        leaseId: overdueLease.id,
        transactionDate: new Date(now - (5 * DAY + 12 * HOUR)),
      },
    });
    await prisma.transaction.create({
      data: {
        amount: 5000,
        type: 'RENT_PAYMENT',
        status: 'FAILED',
        leaseId: overdueLease.id,
        transactionDate: new Date(now - (5 * DAY + 12 * HOUR)),
      },
    });

    const overdueOtherRental = await makeRental({
      slug: 'overdue-other-rental',
      unitNumber: 'OV-2',
      isAvailable: false,
    });
    overdueOtherLeaseId = (await makeLease(overdueOtherRental.id, tenantBId)).id;
    t7 = await prisma.transaction.create({
      data: {
        amount: 700,
        type: 'RENT_PAYMENT',
        status: 'PENDING',
        leaseId: overdueOtherLeaseId,
        transactionDate: new Date(now - (7 * DAY + 12 * HOUR)),
      },
    });

    // --- payments list fixtures: dated today so they never look overdue ---
    const paymentsRental = await makeRental({
      slug: 'payments-rental',
      unitNumber: 'PAY-1',
      isAvailable: false,
    });
    paymentsRentalId = paymentsRental.id;
    paymentsLeaseId = (await makeLease(paymentsRental.id, tenantCId)).id;

    const today = startOfToday().getTime();
    pPending = await prisma.transaction.create({
      data: {
        amount: 100,
        type: 'RENT_PAYMENT',
        status: 'PENDING',
        description: 'Boiler repair invoice',
        leaseId: paymentsLeaseId,
        transactionDate: new Date(today + 10 * HOUR),
      },
    });
    pCompleted = await prisma.transaction.create({
      data: {
        amount: 200,
        type: 'SECURITY_DEPOSIT',
        status: 'COMPLETED',
        leaseId: paymentsLeaseId,
        transactionDate: new Date(today + 9 * HOUR),
      },
    });
    pFailed = await prisma.transaction.create({
      data: {
        amount: 300,
        type: 'RENT_PAYMENT',
        status: 'FAILED',
        leaseId: paymentsLeaseId,
        transactionDate: new Date(today + 8 * HOUR),
      },
    });
    pRefunded = await prisma.transaction.create({
      data: {
        amount: 400,
        type: 'REFUND',
        status: 'REFUNDED',
        leaseId: paymentsLeaseId,
        transactionDate: new Date(today + 7 * HOUR),
      },
    });

    // --- documents + maintenance fixtures ---
    const docsRental = await makeRental({
      slug: 'documents-rental',
      unitNumber: 'DOC-9',
      isAvailable: false,
    });
    docsRentalId = docsRental.id;
    docsLeaseId = (await makeLease(docsRental.id, tenantDId)).id;

    const maintenance = await prisma.maintenanceRequest.create({
      data: {
        title: 'Leaky faucet',
        description: 'Kitchen faucet drips constantly',
        rentalId: docsRental.id,
        requestedById: managerId,
      },
    });
    maintenanceRequestId = maintenance.id;

    d1 = await prisma.document.create({
      data: {
        name: 'Lease Agreement',
        type: 'LEASE',
        url: 'https://files.example.com/lease.pdf',
        description: 'Signed lease',
        mimeType: 'application/pdf',
        size: 2048,
        rentalId: docsRental.id,
        leaseId: docsLeaseId,
        uploadedById: managerId,
        uploadedAt: new Date(base - 1 * HOUR),
      },
    });
    d2 = await prisma.document.create({
      data: {
        name: 'Invoice 2026-01',
        type: 'INVOICE',
        url: 'https://files.example.com/invoice.pdf',
        rentalId: docsRental.id,
        uploadedById: managerId,
        uploadedAt: new Date(base - 2 * HOUR),
      },
    });
    d3 = await prisma.document.create({
      data: {
        name: 'Maintenance photo',
        type: 'MAINTENANCE_REPORT',
        url: 'https://files.example.com/photo.png',
        mimeType: 'image/png',
        size: 512,
        rentalId: docsRental.id,
        maintenanceRequestId: maintenance.id,
        uploadedById: managerId,
        uploadedAt: new Date(base - 3 * HOUR),
      },
    });
  });

  describe('GET /api/units/vacant', () => {
    it('returns a bare array with the exact dashboard shape', async () => {
      const response = await request(server)
        .get('/api/units/vacant?limit=50')
        .set('Authorization', `Bearer ${authToken}`);

      expect(response.status).toBe(200);
      expect(Array.isArray(response.body)).toBe(true);
      // Bare array, NOT the legacy { data } envelope.
      expect(response.body).not.toHaveProperty('data');
      expect(response.body).toHaveLength(6);

      expect(Object.keys(response.body[0]).sort()).toEqual(
        [
          'id',
          'propertyId',
          'unitNumber',
          'address',
          'city',
          'state',
          'size',
          'bedrooms',
          'bathrooms',
          'rent',
          'availableDate',
          'description',
        ].sort()
      );

      expect(response.body[0]).toMatchObject({
        id: vacant.id,
        propertyId: vacant.id,
        unitNumber: 'V-101',
        address: '1 Dashboard Way',
        city: 'Testville',
        state: 'TS',
        size: 750.5,
        bedrooms: 2,
        bathrooms: 1.5,
        rent: 1500,
        description: 'Sunny corner unit',
      });
      expect(response.body[0].availableDate).toBe(vacant.availableDate!.toISOString());
    });

    it('orders by availableDate ascending, falls back to title and createdAt, and filters non-vacant rows', async () => {
      const response = await request(server)
        .get('/api/units/vacant?limit=50')
        .set('Authorization', `Bearer ${authToken}`);

      expect(response.status).toBe(200);
      expect(response.body.map((unit: any) => unit.id)).toEqual(vacantOrdered);

      // unitNumber null -> title
      expect(response.body[1].unitNumber).toBe('Fallback Title Unit');
      // availableDate null -> createdAt
      const last = response.body[5];
      expect(last.availableDate).toBe(new Date(base - 30 * DAY).toISOString());
      expect(last.description).toBeNull();
    });

    it('defaults to 5 and clamps limit to the 1..50 range', async () => {
      const defaulted = await request(server)
        .get('/api/units/vacant')
        .set('Authorization', `Bearer ${authToken}`);

      expect(defaulted.status).toBe(200);
      expect(defaulted.body).toHaveLength(5);

      const two = await request(server)
        .get('/api/units/vacant?limit=2')
        .set('Authorization', `Bearer ${authToken}`);
      expect(two.body).toHaveLength(2);
      expect(two.body.map((u: any) => u.id)).toEqual(vacantOrdered.slice(0, 2));

      const zero = await request(server)
        .get('/api/units/vacant?limit=0')
        .set('Authorization', `Bearer ${authToken}`);
      expect(zero.body).toHaveLength(1);
    });

    it('is not swallowed by GET /api/units/:id', async () => {
      const response = await request(server)
        .get('/api/units/vacant')
        .set('Authorization', `Bearer ${authToken}`);

      // A /:id match would 404 because no rental has the id "vacant".
      expect(response.status).toBe(200);
      expect(Array.isArray(response.body)).toBe(true);
    });
  });

  describe('GET /api/payments/overdue', () => {
    it('returns pending transactions dated before today with the dashboard shape', async () => {
      const response = await request(server)
        .get(`/api/payments/overdue?propertyId=${overdueRentalId}&limit=100`)
        .set('Authorization', `Bearer ${authToken}`);

      expect(response.status).toBe(200);
      expect(Array.isArray(response.body)).toBe(true);
      expect(response.body).toHaveLength(2);
      // Ascending transactionDate === descending daysOverdue.
      expect(response.body.map((p: any) => p.id)).toEqual([t10.id, t2.id]);

      expect(Object.keys(response.body[0]).sort()).toEqual(
        [
          'id',
          'tenantId',
          'tenantName',
          'unitNumber',
          'propertyId',
          'amount',
          'dueDate',
          'daysOverdue',
          'paymentMethod',
        ].sort()
      );

      expect(response.body[0]).toMatchObject({
        id: t10.id,
        tenantId: tenantAId,
        tenantName: 'Nora Tenant',
        unitNumber: 'OV-1',
        propertyId: overdueRentalId,
        amount: 1000,
        daysOverdue: 10,
        paymentMethod: 'unknown',
      });
      expect(response.body[0].dueDate).toBe(t10.transactionDate.toISOString());
      expect(response.body[1].daysOverdue).toBe(2);
    });

    it('filters by propertyId, tenantId, date ranges, min/max days overdue and limit', async () => {
      const byTenant = await request(server)
        .get(`/api/payments/overdue?tenantId=${tenantBId}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byTenant.body).toHaveLength(1);
      expect(byTenant.body[0].id).toBe(t7.id);
      expect(byTenant.body[0].unitNumber).toBe('OV-2');

      const byOtherProperty = await request(server)
        .get(`/api/payments/overdue?propertyId=${docsRentalId}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byOtherProperty.body).toEqual([]);

      const minDays = await request(server)
        .get(`/api/payments/overdue?propertyId=${overdueRentalId}&minDaysOverdue=5`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(minDays.body.map((p: any) => p.id)).toEqual([t10.id]);

      const maxDays = await request(server)
        .get(`/api/payments/overdue?propertyId=${overdueRentalId}&maxDaysOverdue=5`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(maxDays.body.map((p: any) => p.id)).toEqual([t2.id]);

      const fromDate = new Date(startOfToday().getTime() - 3 * DAY).toISOString();
      const dateFrom = await request(server)
        .get(`/api/payments/overdue?propertyId=${overdueRentalId}&dateFrom=${fromDate}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(dateFrom.body.map((p: any) => p.id)).toEqual([t2.id]);

      const toDate = new Date(startOfToday().getTime() - 5 * DAY + DAY - 1).toISOString();
      const dateTo = await request(server)
        .get(`/api/payments/overdue?propertyId=${overdueRentalId}&dateTo=${toDate}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(dateTo.body.map((p: any) => p.id)).toEqual([t10.id]);

      const limited = await request(server)
        .get('/api/payments/overdue?limit=1')
        .set('Authorization', `Bearer ${authToken}`);
      expect(limited.body).toHaveLength(1);
      expect(limited.body[0].id).toBe(t10.id);
      expect(limited.body[0].daysOverdue).toBe(10);
    });
  });

  describe('GET /api/payments', () => {
    const scoped = () => `/api/payments?propertyId=${paymentsRentalId}`;

    it('maps transactions to PaymentRecord and paginates', async () => {
      const response = await request(server)
        .get(`${scoped()}&limit=10`)
        .set('Authorization', `Bearer ${authToken}`);

      expect(response.status).toBe(200);
      expect(response.body.total).toBe(4);
      expect(response.body.data).toHaveLength(4);
      expect(response.body.data.map((p: any) => p.id)).toEqual([
        pPending.id,
        pCompleted.id,
        pFailed.id,
        pRefunded.id,
      ]);

      expect(Object.keys(response.body.data[0]).sort()).toEqual(
        [
          'id',
          'tenantId',
          'leaseId',
          'amount',
          'paymentMethod',
          'paymentDate',
          'status',
          'notes',
          'createdAt',
          'updatedAt',
          'tenantName',
          'leaseDetails',
        ].sort()
      );

      const pending = response.body.data[0];
      expect(pending).toMatchObject({
        tenantId: tenantCId,
        leaseId: paymentsLeaseId,
        amount: 100,
        paymentMethod: 'unknown',
        status: 'pending',
        notes: 'Boiler repair invoice',
        tenantName: 'Paula Payer',
      });
      expect(pending.paymentDate).toBe(pPending.transactionDate.toISOString());
      expect(pending.leaseDetails).toBe(
        `Lease ${paymentsLeaseId.slice(0, 8)} • PAY-1`
      );
      expect(response.body.data.map((p: any) => p.status)).toEqual([
        'pending',
        'completed',
        'failed',
        'failed',
      ]);
      expect(response.body.data[1].notes).toBeNull();

      const page2 = await request(server)
        .get(`${scoped()}&page=2&limit=3`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(page2.body.total).toBe(4);
      expect(page2.body.data).toHaveLength(1);
      expect(page2.body.data[0].id).toBe(pRefunded.id);
    });

    it('applies search, status, method, date and unknown-value filters', async () => {
      const byTenant = await request(server)
        .get(`${scoped()}&search=PAULA`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byTenant.body.total).toBe(4);

      const byDescription = await request(server)
        .get(`${scoped()}&search=boiler`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byDescription.body.total).toBe(1);
      expect(byDescription.body.data[0].id).toBe(pPending.id);

      const failed = await request(server)
        .get(`${scoped()}&status=failed`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(failed.body.total).toBe(2);

      const pending = await request(server)
        .get(`${scoped()}&status=pending`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(pending.body.total).toBe(1);

      // No payment-method column exists, so a method filter must not be ignored.
      const byMethod = await request(server)
        .get(`${scoped()}&method=card`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byMethod.body).toEqual({ data: [], total: 0 });

      const bogusStatus = await request(server)
        .get(`${scoped()}&status=nonsense`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(bogusStatus.body).toEqual({ data: [], total: 0 });

      const dateFrom = new Date(startOfToday().getTime() + 8 * HOUR + 30 * 60 * 1000).toISOString();
      const byDate = await request(server)
        .get(`${scoped()}&dateFrom=${dateFrom}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byDate.body.total).toBe(2);
      expect(byDate.body.data.map((p: any) => p.id)).toEqual([pPending.id, pCompleted.id]);
    });
  });

  describe('GET /api/documents', () => {
    const scoped = () => `/api/documents?propertyId=${docsRentalId}`;

    it('maps documents and paginates', async () => {
      const response = await request(server)
        .get(`${scoped()}&limit=10`)
        .set('Authorization', `Bearer ${authToken}`);

      expect(response.status).toBe(200);
      expect(response.body.total).toBe(3);
      expect(response.body.data.map((d: any) => d.id)).toEqual([d1.id, d2.id, d3.id]);

      expect(Object.keys(response.body.data[0]).sort()).toEqual(
        [
          'id',
          'name',
          'description',
          'fileUrl',
          'fileType',
          'fileSize',
          'uploadedBy',
          'propertyId',
          'tenantId',
          'leaseId',
          'maintenanceId',
          'folderId',
          'folderName',
          'tags',
          'sharedWith',
          'sharedWithNames',
          'version',
          'permissions',
          'uploadedAt',
          'updatedAt',
          'uploadedByName',
          'propertyName',
        ].sort()
      );

      expect(response.body.data[0]).toMatchObject({
        id: d1.id,
        name: 'Lease Agreement',
        fileUrl: 'https://files.example.com/lease.pdf',
        fileType: 'application/pdf',
        fileSize: 2048,
        uploadedBy: managerId,
        propertyId: docsRentalId,
        tenantId: tenantDId,
        leaseId: docsLeaseId,
        maintenanceId: null,
        tags: [],
        sharedWith: [],
        version: 1,
        permissions: 'private',
        uploadedByName: 'Docs Manager',
      });

      // mimeType null -> type enum; size null -> 0; no lease -> tenantId null.
      expect(response.body.data[1]).toMatchObject({
        fileType: 'INVOICE',
        fileSize: 0,
        tenantId: null,
        leaseId: null,
      });
      // maintenanceRequestId -> maintenanceId
      expect(response.body.data[2].maintenanceId).toBe(maintenanceRequestId);

      const page2 = await request(server)
        .get(`${scoped()}&page=2&limit=2`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(page2.body.total).toBe(3);
      expect(page2.body.data).toHaveLength(1);
      expect(page2.body.data[0].id).toBe(d3.id);
    });

    it('applies search, type, entity, tenant, lease and date filters', async () => {
      const byName = await request(server)
        .get(`${scoped()}&search=invoice`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byName.body.total).toBe(1);

      const byDescription = await request(server)
        .get(`${scoped()}&search=SIGNED`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byDescription.body.total).toBe(1);

      const byType = await request(server)
        .get(`${scoped()}&type=invoice`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byType.body.total).toBe(1);
      expect(byType.body.data[0].id).toBe(d2.id);

      const unknownType = await request(server)
        .get(`${scoped()}&type=not-a-type`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(unknownType.body).toEqual({ data: [], total: 0 });

      const byEntity = await request(server)
        .get(`/api/documents?entityId=${docsRentalId}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byEntity.body.total).toBe(3);

      const byTenant = await request(server)
        .get(`${scoped()}&tenantId=${tenantDId}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byTenant.body.total).toBe(1);
      expect(byTenant.body.data[0].id).toBe(d1.id);

      const byLease = await request(server)
        .get(`${scoped()}&leaseId=${docsLeaseId}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byLease.body.total).toBe(1);

      const byDate = await request(server)
        .get(`${scoped()}&dateFrom=${new Date(base - 2 * HOUR - 30 * 60 * 1000).toISOString()}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(byDate.body.total).toBe(2);
      expect(byDate.body.data.map((d: any) => d.id)).toEqual([d1.id, d2.id]);
    });
  });

  describe('GET /api/maintenance-requests', () => {
    it('returns the same payload as /api/maintenance', async () => {
      const canonical = await request(server)
        .get('/api/maintenance')
        .set('Authorization', `Bearer ${authToken}`);
      const alias = await request(server)
        .get('/api/maintenance-requests')
        .set('Authorization', `Bearer ${authToken}`);

      expect(canonical.status).toBe(200);
      expect(alias.status).toBe(200);
      expect(alias.body).toEqual(canonical.body);
      expect(Array.isArray(alias.body.data)).toBe(true);
      expect(alias.body.data.map((m: any) => m.id)).toContain(maintenanceRequestId);
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
