import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';

/**
 * Compliance API authorization (rental tenancy).
 *
 * WHAT THIS PINS
 * --------------
 * `compliance.routes.ts` used to mount only `authMiddleware.protect`. Every
 * authenticated caller could therefore publish screening criteria for any
 * rental, scan any listing, resolve flags, read any rental's fair-housing audit
 * trail, and read another applicant's adverse-action notices. These cases pin
 * the Phase 1 guardrail layer:
 *
 *  1. A manager cannot operate another manager's rental (criteria/scans/reads).
 *  2. The owning manager, the owner, and ADMIN can.
 *  3. A missing rental reference is a 400 at the middleware, never a 500.
 *  4. A tenant cannot run scans or read the internal fair-housing trail.
 *  5. A tenant CAN read notices for their OWN application, but not for another
 *     applicant's application on the same rental.
 *  6. The internal screening-decision record (which carries the denial
 *     rationale) is operator-only: the applicant is refused.
 *  7. Anonymous access is still 401 everywhere.
 *
 * No provider calls: fixtures are created directly with Prisma and JWTs are
 * signed locally, so the login throttle is out of the picture.
 */

let server: http.Server;

interface Actor {
  id: string;
  token: string;
}

describe('Compliance API authorization (rental tenancy)', () => {
  let admin: Actor;
  let managerA: Actor;
  let managerB: Actor;
  let ownerA: Actor;
  let tenant: Actor;
  let otherTenant: Actor;

  let rentalA: { id: string };
  let rentalB: { id: string };
  let ownApplication: { id: string };
  let otherApplication: { id: string };
  let ownNotice: { id: string };
  let ownReport: { id: string };
  let criteriaA: any;

  const signToken = (id: string, role: UserRole): string =>
    jwt.sign({ id, role }, process.env.JWT_SECRET as string, { expiresIn: '1h' });

  const mkUser = async (email: string, role: UserRole): Promise<Actor> => {
    const user = await prisma.user.create({
      data: {
        email,
        // Never used for a login in this suite; JWTs are signed directly.
        password: 'test-password-hash',
        firstName: role,
        lastName: 'Fixture',
        role,
      },
    });
    return { id: user.id, token: signToken(user.id, role) };
  };

  const auth = (actor: Actor) => ({ Authorization: 'Bearer ' + actor.token });

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    admin = await mkUser('authz-admin@example.com', 'ADMIN');
    managerA = await mkUser('authz-manager-a@example.com', 'PROPERTY_MANAGER');
    managerB = await mkUser('authz-manager-b@example.com', 'PROPERTY_MANAGER');
    ownerA = await mkUser('authz-owner-a@example.com', 'OWNER');
    tenant = await mkUser('authz-tenant@example.com', 'TENANT');
    otherTenant = await mkUser('authz-other-tenant@example.com', 'TENANT');

    rentalA = await prisma.rental.create({
      data: {
        title: 'Authz Rental A',
        address: '1 Tenancy Way',
        city: 'Springfield',
        state: 'IL',
        zipCode: '62701',
        propertyType: 'APARTMENT',
        rent: 1500,
        slug: 'authz-rental-a-' + Date.now(),
        managerId: managerA.id,
        ownerId: ownerA.id,
        createdById: managerA.id,
      },
      select: { id: true },
    });

    rentalB = await prisma.rental.create({
      data: {
        title: 'Authz Rental B',
        address: '2 Tenancy Way',
        city: 'Springfield',
        state: 'IL',
        zipCode: '62701',
        propertyType: 'APARTMENT',
        rent: 1600,
        slug: 'authz-rental-b-' + Date.now(),
        managerId: managerB.id,
        ownerId: managerB.id,
        createdById: managerB.id,
      },
      select: { id: true },
    });

    ownApplication = await prisma.application.create({
      data: { rentalId: rentalA.id, applicantId: tenant.id },
      select: { id: true },
    });

    // A second applicant on the SAME rental: the tenant in this suite is a
    // non-owner stranger with respect to this application.
    otherApplication = await prisma.application.create({
      data: { rentalId: rentalA.id, applicantId: otherTenant.id },
      select: { id: true },
    });

    ownNotice = await prisma.adverseActionNotice.create({
      data: {
        applicationId: ownApplication.id,
        rentalId: rentalA.id,
        stage: 'PRE_ADVERSE',
      },
      select: { id: true },
    });

    // Screening report + internal decision record for the tenant's own
    // application, used to prove the applicant is refused the rationale.
    ownReport = await prisma.screeningReport.create({
      data: {
        applicationId: ownApplication.id,
        provider: 'TEST_CRA',
        permissiblePurpose: 'TENANT_SCREENING',
        score: 700,
      },
      select: { id: true },
    });

    await prisma.screeningDecisionRecord.create({
      data: {
        screeningReportId: ownReport.id,
        decision: 'RECOMMENDED',
        decidedById: managerA.id,
      },
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // -------------------------------------------------------------------------
  // Screening criteria: who may publish the standard applicants are judged by
  // -------------------------------------------------------------------------

  it("refuses manager B publishing screening criteria for manager A's rental", async () => {
    const res = await request(app)
      .post('/api/compliance/screening-criteria')
      .set(auth(managerB))
      .send({ rentalId: rentalA.id, version: 1 });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      success: false,
      message: 'You do not have access to this rental',
    });
    expect(await prisma.screeningCriteria.count({ where: { rentalId: rentalA.id } })).toBe(0);
  });

  it('lets the managing manager publish criteria for their own rental', async () => {
    const res = await request(app)
      .post('/api/compliance/screening-criteria')
      .set(auth(managerA))
      .send({ rentalId: rentalA.id, version: 1, minCreditScore: 650 });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.rentalId).toBe(rentalA.id);
    expect(res.body.data.writtenById).toBe(managerA.id);
    expect(res.body.data.isActive).toBe(false);
    criteriaA = res.body.data;

    // A version becomes activatable only after a different operator approves it.
    const approve = await request(app)
      .post('/api/compliance/screening-criteria/' + criteriaA.id + '/approve')
      .set(auth(admin))
      .send({ rentalId: rentalA.id });
    expect(approve.status).toBe(200);
    expect(approve.body.data.approvedById).toBe(admin.id);
  });

  it("lets the owner of rental A create and activate criteria", async () => {
    const create = await request(app)
      .post('/api/compliance/screening-criteria')
      .set(auth(ownerA))
      .send({ rentalId: rentalA.id, version: 2, minCreditScore: 680 });
    expect(create.status).toBe(201);

    // The :id resolver loads the criteria row to find the rental, so the body
    // rentalId is only the controller's own consistency check.
    const activate = await request(app)
      .post('/api/compliance/screening-criteria/' + criteriaA.id + '/activate')
      .set(auth(ownerA))
      .send({ rentalId: rentalA.id });

    expect(activate.status).toBe(200);
    expect(activate.body.data.id).toBe(criteriaA.id);
    expect(activate.body.data.isActive).toBe(true);
  });

  it("lets ADMIN publish criteria for any rental (rental B)", async () => {
    const res = await request(app)
      .post('/api/compliance/screening-criteria')
      .set(auth(admin))
      .send({ rentalId: rentalB.id, version: 1 });

    expect(res.status).toBe(201);
    expect(res.body.data.rentalId).toBe(rentalB.id);
  });

  it('answers 400 (not 500) when no rentalId can be resolved', async () => {
    const res = await request(app)
      .post('/api/compliance/screening-criteria')
      .set(auth(managerA))
      .send({ version: 50 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: 'rentalId is required' });
  });

  // -------------------------------------------------------------------------
  // Scans / flags / audit trail
  // -------------------------------------------------------------------------

  it('refuses a tenant running a scan', async () => {
    const res = await request(app)
      .post('/api/compliance/scans')
      .set(auth(tenant))
      .send({ rentalId: rentalA.id });

    expect(res.status).toBe(403);
    expect(res.body.message).toBe('You do not have access to this rental');
    expect(await prisma.complianceScan.count({ where: { rentalId: rentalA.id } })).toBe(0);
  });

  it("refuses a tenant reading rental A's fair-housing audit trail", async () => {
    const res = await request(app)
      .get('/api/compliance/fair-housing-audit/' + rentalA.id)
      .set(auth(tenant));

    expect(res.status).toBe(403);
  });

  it("gates scan reads to the rental's operator side", async () => {
    const crossManager = await request(app)
      .get('/api/compliance/scans/' + rentalA.id)
      .set(auth(managerB));
    expect(crossManager.status).toBe(403);

    const managingManager = await request(app)
      .get('/api/compliance/scans/' + rentalA.id)
      .set(auth(managerA));
    expect(managingManager.status).toBe(200);
    expect(Array.isArray(managingManager.body.data)).toBe(true);
  });

  it('serves the application-scoped audit trail to the manager and refuses the applicant', async () => {
    const managerRes = await request(app)
      .get('/api/compliance/fair-housing-audit/application/' + ownApplication.id)
      .set(auth(managerA));
    expect(managerRes.status).toBe(200);
    expect(Array.isArray(managerRes.body.data)).toBe(true);

    const tenantRes = await request(app)
      .get('/api/compliance/fair-housing-audit/application/' + ownApplication.id)
      .set(auth(tenant));
    expect(tenantRes.status).toBe(403);
  });

  // -------------------------------------------------------------------------
  // Adverse-action notices: applicant self-service, nobody else's
  // -------------------------------------------------------------------------

  it("lets an applicant read their own notices but not another applicant's", async () => {
    const own = await request(app)
      .get('/api/compliance/adverse-action/application/' + ownApplication.id)
      .set(auth(tenant));

    expect(own.status).toBe(200);
    expect(own.body.success).toBe(true);
    expect(own.body.data.map((n: any) => n.id)).toContain(ownNotice.id);

    // A second applicant on the SAME rental: tenancy alone grants nothing.
    const other = await request(app)
      .get('/api/compliance/adverse-action/application/' + otherApplication.id)
      .set(auth(tenant));
    expect(other.status).toBe(403);
  });

  // -------------------------------------------------------------------------
  // Internal screening decision record (contains the rationale)
  // -------------------------------------------------------------------------

  it('refuses the applicant the internal screening-decision record but allows the manager', async () => {
    const tenantRes = await request(app)
      .get('/api/compliance/screening-decisions/' + ownReport.id)
      .set(auth(tenant));
    expect(tenantRes.status).toBe(403);

    const managerRes = await request(app)
      .get('/api/compliance/screening-decisions/' + ownReport.id)
      .set(auth(managerA));
    expect(managerRes.status).toBe(200);
    expect(managerRes.body.data.decision).toBe('RECOMMENDED');
  });

  // -------------------------------------------------------------------------
  // Authentication boundary
  // -------------------------------------------------------------------------

  it('still rejects anonymous scan reads with 401', async () => {
    const res = await request(app).get('/api/compliance/scans/' + rentalA.id);
    expect(res.status).toBe(401);
  });
});
