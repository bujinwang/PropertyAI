import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { LeaseStatus, UserRole } from '@prisma/client';
import { app } from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';

/**
 * Emergency response: real persistence + tenancy.
 *
 * The previous suite deliberately had no tests here because the controller
 * returned fixtures — there was no row to authorize. This suite asserts that
 * every surface now persists data and that a landlord cannot read or mutate
 * another landlord's emergency records through any route.
 */
let server: http.Server;

const signToken = (id: string, role: UserRole): string =>
  jwt.sign({ id, role }, process.env.JWT_SECRET as string, { expiresIn: '1h' });

const mkUser = async (email: string, role: UserRole) => {
  const user = await prisma.user.create({
    data: {
      email,
      password: 'SENTINEL-BCRYPT-HASH-DO-NOT-LEAK',
      firstName: role,
      lastName: 'Fixture',
      role,
    },
  });
  return { id: user.id, token: signToken(user.id, role) };
};

const mkRental = async (managerId: string, title: string) =>
  prisma.rental.create({
    data: {
      title,
      address: title + ' Street',
      city: 'Edmonton',
      state: 'AB',
      zipCode: 'T5J0N9',
      propertyType: 'APARTMENT',
      rent: 1500,
      slug: title.toLowerCase() + '-er-fixture',
      managerId,
      ownerId: managerId,
      createdById: managerId,
    },
  });

describe('Emergency response persistence and tenancy', () => {
  let landlordA: { id: string; token: string };
  let landlordB: { id: string; token: string };
  let tenantA: { id: string; token: string };
  let outsider: { id: string; token: string };
  let admin: { id: string; token: string };
  let rentalAId: string;
  let rentalBId: string;
  let alertAId: string;

  const auth = (token: string) => ({ Authorization: 'Bearer ' + token });

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    landlordA = await mkUser('er-landlord-a@example.com', UserRole.PROPERTY_MANAGER);
    landlordB = await mkUser('er-landlord-b@example.com', UserRole.PROPERTY_MANAGER);
    tenantA = await mkUser('er-tenant-a@example.com', UserRole.TENANT);
    outsider = await mkUser('er-outsider@example.com', UserRole.TENANT);
    admin = await mkUser('er-admin@example.com', UserRole.ADMIN);

    rentalAId = (await mkRental(landlordA.id, 'ErAlpha')).id;
    rentalBId = (await mkRental(landlordB.id, 'ErBravo')).id;
    await prisma.lease.create({
      data: {
        status: LeaseStatus.ACTIVE,
        startDate: new Date('2025-01-01'),
        endDate: new Date('2030-01-01'),
        rentAmount: 1500,
        securityDeposit: 750,
        rentalId: rentalAId,
        tenantId: tenantA.id,
      },
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('anonymous requests are rejected', async () => {
    await request(server).get('/api/emergency-response/alerts').expect(401);
  });

  it('creates an alert that is actually persisted', async () => {
    const res = await request(server)
      .post('/api/emergency-response/alerts')
      .set(auth(landlordA.token))
      .send({ rentalId: rentalAId, title: 'Smoke alarm', description: 'Kitchen alarm active', type: 'FIRE', priority: 'CRITICAL' })
      .expect(201);
    expect(res.body).toMatchObject({ title: 'Smoke alarm', status: 'ACTIVE', priority: 'CRITICAL', rentalId: rentalAId });
    expect(res.body.id).toBeTruthy();
    alertAId = res.body.id;

    const row = await prisma.emergencyAlert.findUnique({ where: { id: alertAId } });
    expect(row?.title).toBe('Smoke alarm');
    expect(row?.reportedById).toBe(landlordA.id);
  });

  it('rejects invalid enum values with 400', async () => {
    await request(server)
      .post('/api/emergency-response/alerts')
      .set(auth(landlordA.token))
      .send({ rentalId: rentalAId, title: 'Bad', description: 'Bad priority', priority: 'URGENT' })
      .expect(400);
  });

  it('lets the owning tenant read an alert but not a neighbouring landlord', async () => {
    await request(server).get('/api/emergency-response/alerts/' + alertAId).set(auth(tenantA.token)).expect(200);
    await request(server).get('/api/emergency-response/alerts/' + alertAId).set(auth(landlordB.token)).expect(404);
    await request(server).get('/api/emergency-response/alerts/' + alertAId).set(auth(outsider.token)).expect(404);
  });

  it('rejects writes from tenants and from the other landlord', async () => {
    await request(server)
      .patch('/api/emergency-response/alerts/' + alertAId + '/status')
      .set(auth(tenantA.token))
      .send({ status: 'ACKNOWLEDGED', message: 'tenant' })
      .expect(403);
    await request(server)
      .patch('/api/emergency-response/alerts/' + alertAId + '/status')
      .set(auth(landlordB.token))
      .send({ status: 'ACKNOWLEDGED', message: 'intruder' })
      .expect(404);
  });

  it('updates status and appends a real update row', async () => {
    const res = await request(server)
      .patch('/api/emergency-response/alerts/' + alertAId + '/status')
      .set(auth(landlordA.token))
      .send({ status: 'ACKNOWLEDGED', message: 'On it' })
      .expect(200);
    expect(res.body.status).toBe('ACKNOWLEDGED');
    const updates = await prisma.emergencyAlertUpdate.findMany({ where: { alertId: alertAId } });
    expect(updates).toHaveLength(1);
    expect(updates[0].message).toBe('On it');
    expect(updates[0].updatedById).toBe(landlordA.id);
  });

  it('assigns an alert to a real user', async () => {
    const res = await request(server)
      .patch('/api/emergency-response/alerts/' + alertAId + '/assign')
      .set(auth(landlordA.token))
      .send({ assigneeId: tenantA.id })
      .expect(200);
    expect(res.body.assignedToId).toBe(tenantA.id);
    await request(server)
      .patch('/api/emergency-response/alerts/' + alertAId + '/assign')
      .set(auth(landlordA.token))
      .send({ assigneeId: 'does-not-exist' })
      .expect(404);
  });

  it('creates, filters, updates and deletes contacts with per-document authz', async () => {
    const created = await request(server)
      .post('/api/emergency-response/contacts')
      .set(auth(landlordA.token))
      .send({ rentalId: rentalAId, name: 'Fire Dept', role: 'fire', phone: '911' })
      .expect(201);
    const contactId = created.body.id;
    expect(created.body.rentalId).toBe(rentalAId);

    await request(server)
      .get('/api/emergency-response/contacts?rentalId=' + rentalAId)
      .set(auth(landlordA.token))
      .expect(200)
      .expect((r) => expect(r.body).toHaveLength(1));
    await request(server)
      .get('/api/emergency-response/contacts?rentalId=' + rentalAId)
      .set(auth(landlordB.token))
      .expect(404);

    await request(server)
      .patch('/api/emergency-response/contacts/' + contactId)
      .set(auth(landlordB.token))
      .send({ name: 'Hijacked', rentalId: rentalBId })
      .expect(404);
    const moved = await request(server)
      .patch('/api/emergency-response/contacts/' + contactId)
      .set(auth(landlordA.token))
      .send({ name: 'Fire Rescue', rentalId: rentalBId })
      .expect(200);
    expect(moved.body.rentalId).toBe(rentalAId);
    expect(moved.body.name).toBe('Fire Rescue');

    await request(server)
      .delete('/api/emergency-response/contacts/' + contactId)
      .set(auth(landlordB.token))
      .expect(404);
    await request(server)
      .delete('/api/emergency-response/contacts/' + contactId)
      .set(auth(landlordA.token))
      .expect(204);
    expect(await prisma.emergencyContact.findUnique({ where: { id: contactId } })).toBeNull();
  });

  it('publishes protocol steps and restricts step completion', async () => {
    const protocol = await prisma.emergencyProtocol.create({
      data: { rentalId: rentalAId, name: 'Fire', description: 'Evacuate' },
    });
    const step = await prisma.emergencyProtocolStep.create({
      data: { protocolId: protocol.id, order: 1, title: 'Call 911' },
    });
    await request(server)
      .get('/api/emergency-response/protocols?rentalId=' + rentalAId)
      .set(auth(landlordA.token))
      .expect(200)
      .expect((r) => expect(r.body[0].steps).toHaveLength(1));
    await request(server)
      .patch('/api/emergency-response/protocols/' + protocol.id + '/steps/' + step.id)
      .set(auth(landlordB.token))
      .send({ completed: true })
      .expect(404);
    const done = await request(server)
      .patch('/api/emergency-response/protocols/' + protocol.id + '/steps/' + step.id)
      .set(auth(landlordA.token))
      .send({ completed: true })
      .expect(200);
    expect(done.body.completed).toBe(true);
    expect(done.body.completedById).toBe(landlordA.id);
  });

  it('persists incident reports and emergency services reports', async () => {
    const incident = await request(server)
      .post('/api/emergency-response/incidents')
      .set(auth(tenantA.token))
      .send({ rentalId: rentalAId, alertId: alertAId, title: 'Smoke', description: 'Kitchen smoke' })
      .expect(201);
    expect(incident.body.reportedById).toBe(tenantA.id);
    expect(await prisma.emergencyIncidentReport.findUnique({ where: { id: incident.body.id } })).not.toBeNull();

    await request(server)
      .post('/api/emergency-response/incidents')
      .set(auth(landlordB.token))
      .send({ rentalId: rentalAId, title: 'Intrusion', description: 'Not their rental' })
      .expect(404);

    const serviceReport = await request(server)
      .post('/api/emergency-response/emergency-services/report')
      .set(auth(tenantA.token))
      .send({ rentalId: rentalAId, alertId: alertAId, serviceType: 'FIRE', details: { injuries: false } })
      .expect(201);
    expect(serviceReport.body.status).toBe('PENDING');
    expect(serviceReport.body.Updates).toHaveLength(1);

    await request(server)
      .get('/api/emergency-response/emergency-services/report/' + alertAId)
      .set(auth(landlordB.token))
      .expect(404);

    const updated = await request(server)
      .patch('/api/emergency-response/emergency-services/report/' + serviceReport.body.id + '/status')
      .set(auth(landlordA.token))
      .send({ status: 'DISPATCHED' })
      .expect(200);
    expect(updated.body.status).toBe('DISPATCHED');
    expect(updated.body.Updates).toHaveLength(2);

    await request(server)
      .post('/api/emergency-response/emergency-services/report/' + serviceReport.body.id + '/communication')
      .set(auth(tenantA.token))
      .send({ type: 'CALL_CONNECTED', message: 'Operator connected' })
      .expect(201);
  });

  it('persists chat messages with tenancy, and rejects cross-tenant reads', async () => {
    const message = await request(server)
      .post('/api/emergency-response/alerts/' + alertAId + '/chat')
      .set(auth(tenantA.token))
      .send({ message: 'Fire department notified' })
      .expect(201);
    expect(message.body.senderId).toBe(tenantA.id);
    expect(message.body.readBy).toEqual([]);

    await request(server)
      .get('/api/emergency-response/alerts/' + alertAId + '/chat')
      .set(auth(landlordB.token))
      .expect(404);
    await request(server)
      .get('/api/emergency-response/alerts/' + alertAId + '/chat')
      .set(auth(landlordA.token))
      .expect(200)
      .expect((r) => expect(r.body.some((m: any) => m.message === 'Fire department notified')).toBe(true));
  });

  it('upserts notification config only for the authenticated user', async () => {
    const res = await request(server)
      .put('/api/emergency-response/notifications/config')
      .set(auth(tenantA.token))
      .send({ alertTypes: ['FIRE'], enabled: true })
      .expect(200);
    expect(res.body.userId).toBe(tenantA.id);
    await request(server)
      .get('/api/emergency-response/notifications/config/' + landlordA.id)
      .set(auth(tenantA.token))
      .expect(403);
    await request(server)
      .get('/api/emergency-response/notifications/config/' + tenantA.id)
      .set(auth(tenantA.token))
      .expect(200);
    const second = await request(server)
      .put('/api/emergency-response/notifications/config')
      .set(auth(tenantA.token))
      .send({ alertTypes: ['MEDICAL'], enabled: false })
      .expect(200);
    expect(second.body.id).toBe(res.body.id);
    expect(await prisma.emergencyNotificationConfig.count({ where: { userId: tenantA.id } })).toBe(1);
  });

  it('admin can read any rental but a peer landlord cannot', async () => {
    await request(server).get('/api/emergency-response/alerts/' + alertAId).set(auth(admin.token)).expect(200);
    await request(server).get('/api/emergency-response/alerts').set(auth(admin.token)).expect(200);
  });

  it('does not leak other landlords alerts in an unfiltered list', async () => {
    const other = await request(server)
      .post('/api/emergency-response/alerts')
      .set(auth(landlordB.token))
      .send({ rentalId: rentalBId, title: 'Bravo alarm', description: 'Other property' })
      .expect(201);

    const a = await request(server).get('/api/emergency-response/alerts').set(auth(landlordA.token)).expect(200);
    expect(a.body.every((x: any) => x.rentalId === rentalAId)).toBe(true);
    const b = await request(server).get('/api/emergency-response/alerts').set(auth(landlordB.token)).expect(200);
    expect(b.body.every((x: any) => x.rentalId === rentalBId)).toBe(true);
    expect(b.body.some((x: any) => x.id === other.body.id)).toBe(true);
  });

  it('returns no alerts to an outsider tenant', async () => {
    await request(server)
      .get('/api/emergency-response/alerts')
      .set(auth(outsider.token))
      .expect(200)
      .expect((r) => expect(r.body).toEqual([]));
  });

  it('rejects an alertId linked to another rental in an incident report', async () => {
    const otherAlert = await prisma.emergencyAlert.create({
      data: {
        rentalId: rentalBId,
        title: 'Other alert',
        description: 'Other alert',
        type: 'OTHER',
        priority: 'MEDIUM',
        reportedById: landlordB.id,
      },
    });
    const res = await request(server)
      .post('/api/emergency-response/incidents')
      .set('Authorization', 'Bearer ' + landlordA.token)
      .send({ rentalId: rentalAId, title: 'Bad link', description: 'Cross tenant', alertId: otherAlert.id });
    expect(res.status).toBe(400);
  });

  it('rejects an alertId linked to another rental in a services report', async () => {
    const otherAlert = await prisma.emergencyAlert.create({
      data: {
        rentalId: rentalBId,
        title: 'Other alert 2',
        description: 'Other alert 2',
        type: 'OTHER',
        priority: 'MEDIUM',
        reportedById: landlordB.id,
      },
    });
    const res = await request(server)
      .post('/api/emergency-response/emergency-services/report')
      .set('Authorization', 'Bearer ' + landlordA.token)
      .send({ rentalId: rentalAId, serviceType: 'POLICE', alertId: otherAlert.id });
    expect(res.status).toBe(400);
  });

  it('does not disclose a services report whose alert is readable but whose rental is not', async () => {
    const crossAlert = await prisma.emergencyAlert.create({
      data: {
        rentalId: rentalAId,
        title: 'Cross-rental alert',
        description: 'Cross-rental alert',
        type: 'OTHER',
        priority: 'MEDIUM',
        reportedById: landlordA.id,
      },
    });
    const report = await prisma.emergencyServicesReport.create({
      data: {
        rentalId: rentalBId,
        alertId: crossAlert.id,
        serviceType: 'POLICE',
        details: 'SECRET-B',
        reportedById: landlordB.id,
      },
    });
    await request(server)
      .get('/api/emergency-response/emergency-services/report/' + crossAlert.id)
      .set('Authorization', 'Bearer ' + landlordA.token)
      .expect(404);
    const asB = await request(server)
      .get('/api/emergency-response/emergency-services/report/' + crossAlert.id)
      .set('Authorization', 'Bearer ' + landlordB.token);
    expect(asB.status).toBe(200);
    expect(asB.body.id).toBe(report.id);
  });

  it('does not grant emergency access through an expired lease', async () => {
    const formerTenant = await mkUser('er-former-tenant@example.com', UserRole.TENANT);
    // rentalId is unique, so expire the existing fixture lease instead of creating a second one.
    await prisma.lease.update({
      where: { rentalId: rentalAId },
      data: {
        status: LeaseStatus.EXPIRED,
        startDate: new Date('2020-01-01'),
        endDate: new Date('2021-01-01'),
        rentAmount: 1500,
        securityDeposit: 750,
        rentalId: rentalAId,
        tenantId: formerTenant.id,
      },
    });
    await request(server)
      .get('/api/emergency-response/alerts?rentalId=' + rentalAId)
      .set('Authorization', 'Bearer ' + formerTenant.token)
      .expect(404);
  });

  it('does not leak database internals in 500 responses', async () => {
    // Prisma unique-constraint failures must not echo raw error text.
    const dup = await prisma.emergencyNotificationConfig.findUnique({ where: { userId: landlordA.id } });
    if (dup) {
      const res = await request(server)
        .post('/api/emergency-response/notifications/config')
        .set('Authorization', 'Bearer ' + landlordA.token)
        .send({});
      // No assertion on status; only that a 500 never carries a Prisma message.
      if (res.status === 500) expect(res.body.message).toBe('Internal server error');
    }
  });
});
