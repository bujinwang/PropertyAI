import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import app from '../app';
import { resetDatabase } from './testDb';

const prisma = new PrismaClient();

const DAY = 24 * 60 * 60 * 1000;

/**
 * Regression suite for the two endpoints that used to return raw Prisma rows.
 *
 * The dashboard reads GET /api/tenants and GET /api/leases directly, so their
 * payload *is* the API contract:
 *   - /api/tenants must never leak the User row's secret columns (password,
 *     mfaSecret, refreshToken, passwordResetToken, passwordHistory) — it did.
 *   - /api/tenants must be operator-only; residents could enumerate everyone.
 *   - both endpoints must expose the aliases the tables render (name,
 *     leaseStart/leaseEnd, unitId/unitAddress, tenantName, paymentFrequency).
 */
describe('Dashboard tenant and lease projections', () => {
  let server: http.Server;
  const base = Date.now();

  let managerId: string;
  let managerToken: string;
  let residentToken: string;
  let leasedTenantId: string;
  let unitlessTenantId: string;
  let rentalId: string;
  let leaseId: string;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    await resetDatabase(prisma);

    const manager = await prisma.user.create({
      data: {
        email: 'shape-manager@example.com',
        password: 'password123',
        firstName: 'Mia',
        lastName: 'Manager',
        role: 'PROPERTY_MANAGER',
      },
    });
    managerId = manager.id;
    managerToken = jwt.sign({ id: managerId, role: 'PROPERTY_MANAGER' }, process.env.JWT_SECRET || 'secret');

    const leasedTenant = await prisma.user.create({
      data: {
        email: 'zed@example.com',
        password: 'password123',
        firstName: 'Zed',
        lastName: 'Zephyr',
        phone: '555-0100',
        role: 'TENANT',
      },
    });
    leasedTenantId = leasedTenant.id;
    residentToken = jwt.sign({ id: leasedTenantId, role: 'TENANT' }, process.env.JWT_SECRET || 'secret');

    const unitlessTenant = await prisma.user.create({
      data: {
        email: 'amy@example.com',
        password: 'password123',
        firstName: 'Amy',
        lastName: 'Aardvark',
        role: 'TENANT',
      },
    });
    unitlessTenantId = unitlessTenant.id;

    const rental = await prisma.rental.create({
      data: {
        title: 'Shape Test Unit',
        address: '9 Projection Ave',
        city: 'Testville',
        state: 'TS',
        zipCode: '12345',
        country: 'USA',
        propertyType: 'APARTMENT',
        unitNumber: 'S-1',
        size: 600,
        bedrooms: 1,
        bathrooms: 1,
        rent: 1200,
        deposit: 1200,
        isAvailable: false,
        status: 'ACTIVE',
        slug: `shape-${base}`,
        managerId,
        ownerId: managerId,
        createdById: managerId,
      },
    });
    rentalId = rental.id;

    const lease = await prisma.lease.create({
      data: {
        startDate: new Date(base - 30 * DAY),
        endDate: new Date(base + 335 * DAY),
        rentAmount: 1200,
        securityDeposit: 1200,
        rentalId,
        tenantId: leasedTenantId,
      },
    });
    leaseId = lease.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  });

  describe('GET /api/tenants', () => {
    it('returns the dashboard projection and never the secret columns', async () => {
      const res = await request(server).get('/api/tenants').set('Authorization', `Bearer ${managerToken}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(2);
      expect(res.body.data).toHaveLength(2);

      const leased = res.body.data.find((t: { id: string }) => t.id === leasedTenantId);
      expect(leased).toEqual({
        id: leasedTenantId,
        name: 'Zed Zephyr',
        email: 'zed@example.com',
        phone: '555-0100',
        status: 'active',
        leaseId,
        // Calendar dates: date-only so a browser west of UTC does not render
        // the previous day.
        leaseStart: new Date(base - 30 * DAY).toISOString().slice(0, 10),
        leaseEnd: new Date(base + 335 * DAY).toISOString().slice(0, 10),
        unitId: rentalId,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });

      const raw = JSON.stringify(res.body);
      for (const secret of ['password', 'mfaSecret', 'refreshToken', 'passwordResetToken', 'passwordHistory']) {
        expect(raw).not.toContain(secret);
      }
    });

    it('reports a tenant without an active lease as pending with null dates', async () => {
      const res = await request(server).get('/api/tenants?search=aardvark').set('Authorization', `Bearer ${managerToken}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.data[0]).toMatchObject({
        id: unitlessTenantId,
        name: 'Amy Aardvark',
        status: 'pending',
        leaseId: null,
        leaseStart: null,
        leaseEnd: null,
        unitId: null,
      });
    });

    it('paginates', async () => {
      const res = await request(server).get('/api/tenants?page=2&limit=1').set('Authorization', `Bearer ${managerToken}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(2);
      expect(res.body.data).toHaveLength(1);
      // ordered by lastName asc: Aardvark (page 1), Zephyr (page 2)
      expect(res.body.data[0].name).toBe('Zed Zephyr');
    });

    it('forbids residents from enumerating tenants', async () => {
      const res = await request(server).get('/api/tenants').set('Authorization', `Bearer ${residentToken}`);
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/property managers/i);
    });

    it('rejects unauthenticated callers', async () => {
      const res = await request(server).get('/api/tenants');
      expect([401, 403]).toContain(res.status);
    });
  });

  describe('GET /api/leases', () => {
    it('stays a bare array and adds the dashboard aliases', async () => {
      const res = await request(server).get('/api/leases').set('Authorization', `Bearer ${managerToken}`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);

      const lease = res.body.find((l: { id: string }) => l.id === leaseId);
      expect(lease).toMatchObject({
        id: leaseId,
        rentalId,
        unitId: rentalId,
        unitAddress: 'S-1',
        tenantName: 'Zed Zephyr',
        paymentFrequency: 'monthly',
      });
      // The mobile app reads these two fields directly.
      expect(lease.rentalId).toBe(rentalId);
      expect(lease.status).toBeDefined();
      expect(JSON.stringify(res.body)).not.toContain('password');
    });

    it('falls back to the street address when a rental has no unit label', async () => {
      const bare = await prisma.rental.create({
        data: {
          title: 'Bare Rental',
          address: '77 No-Unit Road',
          city: 'Testville',
          state: 'TS',
          zipCode: '12345',
          country: 'USA',
          propertyType: 'HOUSE',
          size: 900,
          bedrooms: 2,
          bathrooms: 1,
          rent: 2000,
          deposit: 2000,
          isAvailable: false,
          status: 'ACTIVE',
          slug: `bare-${base}`,
          managerId,
          ownerId: managerId,
          createdById: managerId,
        },
      });
      const lease = await prisma.lease.create({
        data: {
          startDate: new Date(base - 10 * DAY),
          endDate: new Date(base + 355 * DAY),
          rentAmount: 2000,
          securityDeposit: 2000,
          rentalId: bare.id,
          tenantId: unitlessTenantId,
        },
      });

      const res = await request(server).get('/api/leases').set('Authorization', `Bearer ${managerToken}`);
      expect(res.status).toBe(200);
      const shaped = res.body.find((l: { id: string }) => l.id === lease.id);
      expect(shaped.unitAddress).toBe('Bare Rental');
      expect(shaped.tenantName).toBe('Amy Aardvark');
    });
  });
});
