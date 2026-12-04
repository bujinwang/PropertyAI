import http from 'http';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import { backgroundCheckService } from '../services/backgroundCheck.service';

/**
 * Screening enforcement — the two places Phase 1 compliance changed behaviour:
 *
 *  A. Filing an application pins the version of the rental's screening criteria
 *     that was active at submission (and refuses to file against a rental whose
 *     criteria exist but are all inactive), so a later version cannot
 *     retroactively change the standard the applicant was measured against.
 *  B. Running a background check is an authenticated operator action that
 *     requires a recorded FCRA authorisation from the applicant, persists a
 *     ScreeningReport, and never echoes the raw consumer-report payload (or a
 *     provider error containing applicant data) back to the caller.
 */

jest.mock('../services/backgroundCheck.service', () => ({
  backgroundCheckService: {
    runTransunionCheck: jest.fn(),
    runExperianCheck: jest.fn(),
  },
}));

const runTransunionCheck = backgroundCheckService.runTransunionCheck as unknown as jest.Mock;
const runExperianCheck = backgroundCheckService.runExperianCheck as unknown as jest.Mock;

// Deliberately hostile provider payload: every field here must stay server-side.
const RAW_PROVIDER_RESULT = {
  status: 'CLEAR',
  ssn: '123-45-6789',
  criminalRecords: [{ offense: 'NONE', disposition: 'closed' }],
};

let server: http.Server;

describe('Screening enforcement', () => {
  let adminUser: any;
  let tenantUser: any;
  let unconsentedTenant: any;
  let adminToken: string;
  let tenantToken: string;

  let rentalNoCriteria: any;
  let rentalInactiveCriteria: any;
  let rentalActiveCriteria: any;
  let rentalForChecks: any;

  let inactiveCriteria: any;
  let activeCriteria: any;

  let consent: any;
  let applicationWithConsent: any;
  let applicationWithoutConsent: any;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const hashedPassword = await bcrypt.hash('password123', 10);

    adminUser = await prisma.user.create({
      data: {
        email: 'screening-admin@example.com',
        password: hashedPassword,
        role: 'ADMIN',
        firstName: 'Screening',
        lastName: 'Admin',
      },
    });

    tenantUser = await prisma.user.create({
      data: {
        email: 'screening-tenant@example.com',
        password: hashedPassword,
        role: 'TENANT',
        firstName: 'Authorized',
        lastName: 'Tenant',
      },
    });

    unconsentedTenant = await prisma.user.create({
      data: {
        email: 'screening-no-consent@example.com',
        password: hashedPassword,
        role: 'TENANT',
        firstName: 'Unauthorized',
        lastName: 'Tenant',
      },
    });

    // Signed directly so the tests do not depend on the login throttle.
    adminToken = jwt.sign(
      { id: adminUser.id, role: adminUser.role },
      process.env.JWT_SECRET as string,
      { expiresIn: '1h' }
    );
    tenantToken = jwt.sign(
      { id: tenantUser.id, role: tenantUser.role },
      process.env.JWT_SECRET as string,
      { expiresIn: '1h' }
    );

    const rentalData = (title: string, slug: string) => ({
      title,
      address: '1 Screening Way',
      city: 'Springfield',
      state: 'IL',
      zipCode: '62701',
      propertyType: 'APARTMENT' as const,
      rent: 1500,
      slug,
      managerId: adminUser.id,
      ownerId: adminUser.id,
      createdById: adminUser.id,
    });

    rentalNoCriteria = await prisma.rental.create({
      data: rentalData('No Criteria Unit', 'screening-no-criteria'),
    });
    rentalInactiveCriteria = await prisma.rental.create({
      data: rentalData('Inactive Criteria Unit', 'screening-inactive-criteria'),
    });
    rentalActiveCriteria = await prisma.rental.create({
      data: rentalData('Active Criteria Unit', 'screening-active-criteria'),
    });
    rentalForChecks = await prisma.rental.create({
      data: rentalData('Background Check Unit', 'screening-bg-checks'),
    });

    inactiveCriteria = await prisma.screeningCriteria.create({
      data: {
        rentalId: rentalInactiveCriteria.id,
        version: 1,
        isActive: false,
        minCreditScore: 620,
        writtenById: adminUser.id,
      },
    });

    activeCriteria = await prisma.screeningCriteria.create({
      data: {
        rentalId: rentalActiveCriteria.id,
        version: 1,
        isActive: true,
        minCreditScore: 650,
        writtenById: adminUser.id,
      },
    });

    consent = await prisma.consent.create({
      data: {
        userId: tenantUser.id,
        type: 'FCRA_SCREENING',
        agreedAt: new Date(),
      },
    });

    applicationWithConsent = await prisma.application.create({
      data: { rentalId: rentalForChecks.id, applicantId: tenantUser.id },
    });
    applicationWithoutConsent = await prisma.application.create({
      data: { rentalId: rentalForChecks.id, applicantId: unconsentedTenant.id },
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  describe('A. application submission pins the screening criteria version', () => {
    it('files the application unscreened when the rental has no criteria at all', async () => {
      const res = await request(app)
        .post('/api/applications')
        .set('Authorization', 'Bearer ' + tenantToken)
        .send({ rentalId: rentalNoCriteria.id });

      expect(res.status).toBe(201);
      // The response is the raw Application object, not an { data } envelope.
      expect(res.body.rentalId).toBe(rentalNoCriteria.id);
      expect(res.body.screeningCriteriaId).toBeNull();
    });

    it('refuses an application when the rental has criteria but none is active', async () => {
      const res = await request(app)
        .post('/api/applications')
        .set('Authorization', 'Bearer ' + tenantToken)
        .send({ rentalId: rentalInactiveCriteria.id });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/none is active/i);

      const created = await prisma.application.count({
        where: { rentalId: rentalInactiveCriteria.id },
      });
      expect(created).toBe(0);
      // The inactive row really exists — this is a misconfiguration, not an
      // unscreened rental.
      expect(inactiveCriteria.id).toBeTruthy();
    });

    it('pins the active criteria id on the created application', async () => {
      const res = await request(app)
        .post('/api/applications')
        .set('Authorization', 'Bearer ' + tenantToken)
        .send({ rentalId: rentalActiveCriteria.id });

      expect(res.status).toBe(201);
      expect(res.body.screeningCriteriaId).toBe(activeCriteria.id);

      const stored = await prisma.application.findUnique({ where: { id: res.body.id } });
      expect(stored).not.toBeNull();
      expect(stored?.screeningCriteriaId).toBe(activeCriteria.id);
    });
  });

  describe('B. background check governance', () => {
    const postCheck = (applicationId: string) =>
      request(app)
        .post('/api/background-checks')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ applicationId });

    it('rejects anonymous callers', async () => {
      const res = await request(app)
        .post('/api/background-checks')
        .send({ applicationId: applicationWithConsent.id });
      expect(res.status).toBe(401);
    });

    it('rejects a TENANT caller', async () => {
      const res = await request(app)
        .post('/api/background-checks')
        .set('Authorization', 'Bearer ' + tenantToken)
        .send({ applicationId: applicationWithConsent.id });
      expect(res.status).toBe(403);
    });

    it('404s for an unknown application', async () => {
      const res = await postCheck('does-not-exist');
      expect(res.status).toBe(404);
    });

    it('refuses to pull a report without FCRA consent and never calls the provider', async () => {
      const res = await postCheck(applicationWithoutConsent.id);

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/authoriz/i);
      expect(runTransunionCheck).not.toHaveBeenCalled();
      expect(runExperianCheck).not.toHaveBeenCalled();

      const reports = await prisma.screeningReport.count({
        where: { applicationId: applicationWithoutConsent.id },
      });
      expect(reports).toBe(0);
    });

    it('persists the report and never leaks the raw provider payload', async () => {
      runTransunionCheck.mockResolvedValue(RAW_PROVIDER_RESULT);
      runExperianCheck.mockResolvedValue(RAW_PROVIDER_RESULT);

      const res = await postCheck(applicationWithConsent.id);

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.screeningReportId).toBeTruthy();
      expect(res.body.data.providers.transunion.status).toBe('CLEAR');
      expect(res.body.data.providers.experian.status).toBe('CLEAR');

      const report = await prisma.screeningReport.findUnique({
        where: { applicationId: applicationWithConsent.id },
      });
      expect(report).not.toBeNull();
      expect(report?.id).toBe(res.body.data.screeningReportId);
      expect(report?.consentId).toBe(consent.id);
      expect(report?.applicationId).toBe(applicationWithConsent.id);

      // The consumer report body stays server-side.
      const wire = JSON.stringify(res.body);
      expect(wire).not.toContain('123-45-6789');
      expect(wire).not.toContain('criminalRecords');
      expect(wire).not.toContain('transunionResult');
      expect(wire).not.toContain('experianResult');

      expect(runTransunionCheck).toHaveBeenCalledWith(tenantUser.id);
      expect(runExperianCheck).toHaveBeenCalledWith(tenantUser.id);
    });

    it('returns 502 without echoing the provider error', async () => {
      runTransunionCheck.mockRejectedValue(new Error('provider down: ssn 123-45-6789'));

      const res = await postCheck(applicationWithConsent.id);

      expect(res.status).toBe(502);
      expect(res.body.message).toMatch(/unavailable/i);

      const wire = JSON.stringify(res.body);
      expect(wire).not.toContain('provider down');
      expect(wire).not.toContain('123-45-6789');
    });
  });
});
