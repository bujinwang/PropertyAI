import http from 'http';
import request from 'supertest';
import app from '../app';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { resetDatabase } from './testDb';
import { auditService } from '../services/audit.service';

const prisma = new PrismaClient();
jest.setTimeout(30000);

let server: http.Server;

function tokenFor(id: string, role: string): string {
  return jwt.sign({ id, role }, process.env.JWT_SECRET || 'secret', { expiresIn: '1h' });
}

describe('Maintenance triage', () => {
  let managerId: string;
  let managerToken: string;
  let otherManagerToken: string;
  let tenantId: string;
  let otherTenantId: string;
  let tenantToken: string;
  let rentalId: string;
  let plumbingVendorId: string;
  let paintingVendorId: string;
  let unavailableVendorId: string;

  async function createRequest(overrides: Record<string, unknown> = {}) {
    return prisma.maintenanceRequest.create({
      data: {
        title: 'Leaky kitchen faucet',
        description: 'The kitchen faucet has been dripping for two days.',
        rentalId,
        requestedById: tenantId,
        priority: 'MEDIUM',
        ...overrides,
      },
    });
  }

  async function createVendor(overrides: Record<string, unknown> = {}) {
    const suffix = Math.random().toString(36).slice(2, 10);
    return prisma.vendor.create({
      data: {
        name: 'Test Vendor ' + suffix,
        phone: '555-0100',
        email: 'vendor-' + suffix + '@example.com',
        address: '10 Vendor Way',
        specialty: 'PLUMBING',
        certifications: [],
        serviceAreas: ['Test City', '12345'],
        availability: 'AVAILABLE',
        hourlyRate: 90,
        standardRate: 100,
        ...overrides,
      },
    });
  }

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const manager = await prisma.user.create({
      data: {
        email: 'triage-manager@example.com',
        password: 'password123',
        firstName: 'Triage',
        lastName: 'Manager',
        role: 'PROPERTY_MANAGER',
      },
    });
    managerId = manager.id;
    managerToken = tokenFor(managerId, 'PROPERTY_MANAGER');

    const otherManager = await prisma.user.create({
      data: {
        email: 'triage-other-manager@example.com',
        password: 'password123',
        firstName: 'Other',
        lastName: 'Manager',
        role: 'PROPERTY_MANAGER',
      },
    });
    otherManagerToken = tokenFor(otherManager.id, 'PROPERTY_MANAGER');

    const tenant = await prisma.user.create({
      data: {
        email: 'triage-tenant@example.com',
        password: 'password123',
        firstName: 'Triage',
        lastName: 'Tenant',
        role: 'TENANT',
      },
    });
    tenantId = tenant.id;
    tenantToken = tokenFor(tenantId, 'TENANT');

    const otherTenant = await prisma.user.create({
      data: {
        email: 'triage-other-tenant@example.com',
        password: 'password123',
        firstName: 'Other',
        lastName: 'Tenant',
        role: 'TENANT',
      },
    });
    otherTenantId = otherTenant.id;

    const rental = await prisma.rental.create({
      data: {
        title: 'Triage Test Unit',
        address: '1 Triage Test St',
        city: 'Test City',
        state: 'TS',
        zipCode: '12345',
        country: 'USA',
        propertyType: 'APARTMENT',
        unitNumber: 'T1',
        bedrooms: 2,
        bathrooms: 1,
        rent: 1500,
        deposit: 1500,
        ownerId: managerId,
        managerId,
        createdById: managerId,
        status: 'ACTIVE',
        isAvailable: true,
        slug: 'triage-test-unit',
      },
    });
    rentalId = rental.id;

    const plumbing = await createVendor({ name: 'Ace Plumbing', specialty: 'PLUMBING' });
    plumbingVendorId = plumbing.id;
    const painting = await createVendor({
      name: 'Bright Paint',
      specialty: 'PAINTING',
      serviceAreas: ['Elsewhere'],
    });
    paintingVendorId = painting.id;
    const unavailable = await createVendor({
      name: 'Closed Plumbing',
      specialty: 'PLUMBING',
      availability: 'UNAVAILABLE',
    });
    unavailableVendorId = unavailable.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('classifies a gas smell as an emergency plumbing request with a one-hour target', async () => {
    const row = await createRequest({
      title: 'Smell of gas in the kitchen',
      description: 'I can smell gas near the stove.',
    });

    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);

    expect(response.status).toBe(200);
    const triage = response.body.data.triage;
    expect(triage.severity).toBe('EMERGENCY');
    expect(triage.recommendedPriority).toBe('EMERGENCY');
    expect(triage.category).toBe('Plumbing');
    expect(triage.responseTargetHours).toBe(1);
    expect(triage.safetyFlags).toContain('GAS_LEAK');
    expect(triage.signals[0]).toMatchObject({ ruleId: 'GAS_LEAK', field: 'title' });
    expect(triage.aiAssisted).toBe(false);

    const persisted = await prisma.maintenanceTriage.findUnique({
      where: { maintenanceRequestId: row.id },
    });
    expect(persisted?.severity).toBe('EMERGENCY');
    expect(auditService.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'MAINTENANCE_TRIAGED', resourceId: row.id })
    );
  });

  it('classifies a cosmetic scuff as low priority with a 72-hour target', async () => {
    const row = await createRequest({
      title: 'Scuff on the hallway wall',
      description: 'There is a small cosmetic scuff from moving furniture.',
    });

    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);

    expect(response.status).toBe(200);
    expect(response.body.data.triage).toMatchObject({
      severity: 'LOW',
      recommendedPriority: 'LOW',
      category: 'Painting',
      responseTargetHours: 72,
      recommendedVendorId: paintingVendorId,
    });
  });

  it('ranks an available matching-trade vendor first and leaves out unavailable vendors', async () => {
    const row = await createRequest({
      title: 'No hot water',
      description: 'The water heater is not working.',
    });

    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);

    expect(response.status).toBe(200);
    const candidates = response.body.data.triage.vendorCandidates;
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0].vendorId).toBe(plumbingVendorId);
    expect(candidates.map((candidate: { vendorId: string }) => candidate.vendorId)).not.toContain(
      unavailableVendorId
    );
    expect(candidates[0].serviceAreaMatch).toBe(true);
  });

  it('re-triages in place instead of appending a second row', async () => {
    const row = await createRequest();

    await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);
    const first = await prisma.maintenanceTriage.findUnique({
      where: { maintenanceRequestId: row.id },
    });

    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);

    expect(response.status).toBe(200);
    expect(response.body.data.triage.id).toBe(first?.id);
    expect(await prisma.maintenanceTriage.count({ where: { maintenanceRequestId: row.id } })).toBe(1);
  });

  it('returns 404 before the request has ever been triaged', async () => {
    const row = await createRequest();
    const response = await request(server)
      .get('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('TRIAGE_NOT_FOUND');
  });

  it('returns the saved triage and marks it stale after the request changes', async () => {
    const row = await createRequest();
    await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);

    const fresh = await request(server)
      .get('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);
    expect(fresh.status).toBe(200);
    expect(fresh.body.data.triage.stale).toBe(false);

    await prisma.maintenanceRequest.update({
      where: { id: row.id },
      data: { title: 'Leak is now much worse' },
    });

    const stale = await request(server)
      .get('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);
    expect(stale.status).toBe(200);
    expect(stale.body.data.triage.stale).toBe(true);
  });

  it('dispatches the recommended vendor and stores the triage priority on the work order', async () => {
    const row = await createRequest({
      title: 'Smell of gas',
      description: 'Strong gas smell by the stove.',
    });
    await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + managerToken);

    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/dispatch')
      .set('Authorization', 'Bearer ' + managerToken)
      .send({});

    expect(response.status).toBe(201);
    expect(response.body.data.vendorId).toBe(plumbingVendorId);
    expect(response.body.data.workOrderId).toBeTruthy();

    const workOrder = await prisma.workOrder.findUnique({
      where: { id: response.body.data.workOrderId },
      include: { WorkOrderAssignment: true },
    });
    expect(workOrder?.priority).toBe('EMERGENCY');
    expect(workOrder?.maintenanceRequestId).toBe(row.id);
    expect(workOrder?.WorkOrderAssignment[0]?.vendorId).toBe(plumbingVendorId);
    expect(auditService.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'MAINTENANCE_DISPATCHED' })
    );
  });

  it('dispatches an explicitly chosen vendor even without a saved triage', async () => {
    const row = await createRequest({ title: 'Paint the bedroom', description: 'Bedroom needs paint.' });

    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/dispatch')
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ vendorId: paintingVendorId });

    expect(response.status).toBe(201);
    expect(response.body.data.vendorName).toBe('Bright Paint');
    const workOrder = await prisma.workOrder.findUnique({
      where: { id: response.body.data.workOrderId },
    });
    expect(workOrder?.priority).toBe('MEDIUM');
  });

  it('refuses to dispatch a closed request', async () => {
    const row = await createRequest({ status: 'COMPLETED' });
    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/dispatch')
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ vendorId: plumbingVendorId });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('REQUEST_NOT_DISPATCHABLE');
  });

  it('refuses to create a second work order for the same request', async () => {
    const row = await createRequest();
    await prisma.workOrder.create({
      data: {
        title: row.title,
        description: row.description,
        priority: 'MEDIUM',
        maintenanceRequestId: row.id,
      },
    });

    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/dispatch')
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ vendorId: plumbingVendorId });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('WORK_ORDER_EXISTS');
  });

  it('refuses when no vendor is selected and no triage recommendation exists', async () => {
    const row = await createRequest();
    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/dispatch')
      .set('Authorization', 'Bearer ' + managerToken)
      .send({});

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('NO_VENDOR_AVAILABLE');
  });

  it('rejects an unknown or unavailable vendor', async () => {
    const row = await createRequest();
    const unknown = await request(server)
      .post('/api/maintenance/' + row.id + '/dispatch')
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ vendorId: 'does-not-exist' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('VENDOR_NOT_FOUND');

    const unavailable = await request(server)
      .post('/api/maintenance/' + row.id + '/dispatch')
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ vendorId: unavailableVendorId });
    expect(unavailable.status).toBe(409);
    expect(unavailable.body.error.code).toBe('VENDOR_UNAVAILABLE');
  });

  it('keeps the vendor bench away from residents, even the resident who reported the request', async () => {
    const row = await createRequest();
    const response = await request(server)
      .post('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + tenantToken);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('requires authentication and rental tenancy', async () => {
    const row = await createRequest();

    const anonymous = await request(server).get('/api/maintenance/' + row.id + '/triage');
    expect(anonymous.status).toBe(401);

    const otherManager = await request(server)
      .get('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + otherManagerToken);
    expect(otherManager.status).toBe(403);

    const otherTenant = await request(server)
      .get('/api/maintenance/' + row.id + '/triage')
      .set('Authorization', 'Bearer ' + tokenFor(otherTenantId, 'TENANT'));
    expect(otherTenant.status).toBe(403);
  });
});
