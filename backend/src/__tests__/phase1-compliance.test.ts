import http from 'http';
import express from 'express';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import {
  setAIDisclosureMetadata,
  aiDisclosureMiddleware,
} from '../middleware/aiDisclosure.middleware';

/**
 * Phase 1 compliance guardrail layer — HTTP-level behaviour.
 *
 * WHAT THIS PINS
 * --------------
 *  1. Every compliance endpoint is authenticated (401 without a bearer token).
 *  2. Screening criteria are versioned per rental with exactly one active row;
 *     publishing a new active version deactivates the previous one.
 *  3. A REJECTED screening decision is refused unless a non-empty rationale is
 *     present (fair-housing: the reason for denial must be articulated), and an
 *     accepted decision is persisted against its screening report.
 *  4. Adverse action notices follow PRE_ADVERSE -> ADVERSE -> RESCINDED and
 *     cannot skip PRE_ADVERSE; the FCRA §615(a) field set is mandatory.
 *  5. The fair-housing audit trail is queryable per application and per rental.
 *  6. AI disclosures can be listed, fetched, acknowledged (stamping
 *     acknowledgedAt/acknowledgedById plus an immutable AuditEntry), and the
 *     static routes are not shadowed by /disclosures/:id.
 *  7. The disclosure middleware writes the row before the response goes out, so
 *     the body field and the X-AI-* headers are present on the wire.
 */

let server: http.Server;

describe('Phase 1 compliance guardrails', () => {
  let adminToken: string;
  let reviewerToken: string;
  let tenantToken: string;
  let adminUser: any;
  let reviewerUser: any;
  let tenantUser: any;
  let rental: any;
  let application: any;
  let consent: any;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const hashedPassword = await bcrypt.hash('password123', 10);

    adminUser = await prisma.user.create({
      data: {
        email: 'compliance-admin@example.com',
        password: hashedPassword,
        role: 'ADMIN',
        firstName: 'Compliance',
        lastName: 'Admin',
      },
    });

    reviewerUser = await prisma.user.create({
      data: {
        email: 'compliance-reviewer@example.com',
        password: hashedPassword,
        role: 'ADMIN',
        firstName: 'Independent',
        lastName: 'Reviewer',
      },
    });

    tenantUser = await prisma.user.create({
      data: {
        email: 'compliance-tenant@example.com',
        password: hashedPassword,
        role: 'TENANT',
        firstName: 'Applicant',
        lastName: 'Tenant',
      },
    });

    // JWT signed directly: independent of the login throttle and bcrypt cost.
    adminToken = jwt.sign({ id: adminUser.id, role: adminUser.role }, process.env.JWT_SECRET as string, {
      expiresIn: '1h',
    });
    reviewerToken = jwt.sign({ id: reviewerUser.id, role: reviewerUser.role }, process.env.JWT_SECRET as string, {
      expiresIn: '1h',
    });
    tenantToken = jwt.sign({ id: tenantUser.id, role: tenantUser.role }, process.env.JWT_SECRET as string, {
      expiresIn: '1h',
    });

    rental = await prisma.rental.create({
      data: {
        title: 'Compliance Test Unit',
        address: '1 Fair Housing Way',
        city: 'Springfield',
        state: 'IL',
        zipCode: '62701',
        propertyType: 'APARTMENT',
        rent: 1500,
        slug: 'compliance-test-unit-' + Date.now(),
        managerId: adminUser.id,
        ownerId: adminUser.id,
        createdById: adminUser.id,
      },
    });

    application = await prisma.application.create({
      data: {
        rentalId: rental.id,
        applicantId: tenantUser.id,
      },
    });

    consent = await prisma.consent.create({
      data: {
        userId: tenantUser.id,
        type: 'FCRA_SCREENING',
        agreedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function buildScreeningReport(reportId?: string) {
    return prisma.screeningReport.create({
      data: {
        id: reportId,
        applicationId: application.id,
        criteriaId: criteria.id,
        consentId: consent.id,
        provider: 'TEST_CRA',
        permissiblePurpose: 'TENANT_SCREENING',
        score: 700,
        creditSummary: { monthlyIncome: 6000 },
      },
    });
  }

  let criteria: any;

  describe('authentication boundary', () => {
    it('rejects anonymous access to compliance endpoints', async () => {
      const res = await request(app).get('/api/compliance/screening-criteria').query({ rentalId: rental.id });
      expect(res.status).toBe(401);
      // authMiddleware.protect answers with { message } only — the contract the
      // rest of the API already relies on.
      expect(res.body.message).toMatch(/Not authorized/i);
    });

    it('rejects anonymous access to AI disclosure endpoints', async () => {
      const res = await request(app).get('/api/ai/disclosures');
      expect(res.status).toBe(401);
    });
  });

  describe('screening criteria', () => {
    it('rejects a payload missing rentalId or version', async () => {
      const missingVersion = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(missingVersion.status).toBe(400);

      const missingRental = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ version: 99 });
      expect(missingRental.status).toBe(400);
    });

    it('attributes authorship to the session, refusing a body-supplied writtenById for someone else', async () => {
      const res = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id, version: 98, writtenById: tenantUser.id });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/another user/i);
      expect(await prisma.screeningCriteria.count({ where: { rentalId: rental.id, version: 98 } })).toBe(0);
    });

    it('creates version 1 as inactive and refuses a client-supplied isActive', async () => {
      const forced = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id, version: 1, isActive: true });
      expect(forced.status).toBe(400);
      expect(forced.body.message).toMatch(/inactive/i);

      const res = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          rentalId: rental.id,
          version: 1,
          minCreditScore: 650,
          maxRentToIncome: 3,
          criminalPolicy: 'Individualized assessment; no automatic denial.',
          writtenById: adminUser.id,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.isActive).toBe(false);
      expect(res.body.data.approvedAt).toBeNull();
      expect(res.body.data.version).toBe(1);
      criteria = res.body.data;

      const selfApprove = await request(app)
        .post('/api/compliance/screening-criteria/' + criteria.id + '/approve')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(selfApprove.status).toBe(403);
      expect(selfApprove.body.message).toMatch(/different operator/i);

      const approve = await request(app)
        .post('/api/compliance/screening-criteria/' + criteria.id + '/approve')
        .set('Authorization', 'Bearer ' + reviewerToken)
        .send({ rentalId: rental.id });
      expect(approve.status).toBe(200);
      expect(approve.body.data.approvedById).toBe(reviewerUser.id);
      expect(approve.body.data.approvedAt).toBeTruthy();

      const activate = await request(app)
        .post('/api/compliance/screening-criteria/' + criteria.id + '/activate')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(activate.status).toBe(200);
      expect(activate.body.data.isActive).toBe(true);
    });

    it('refuses to activate an unapproved version', async () => {
      const created = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id, version: 3, minCreditScore: 640 });
      expect(created.status).toBe(201);

      const activate = await request(app)
        .post('/api/compliance/screening-criteria/' + created.body.data.id + '/activate')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(activate.status).toBe(409);
      expect(activate.body.message).toMatch(/not been approved/i);

      await prisma.screeningCriteria.delete({ where: { id: created.body.data.id } });
    });

    it('deactivates the previous version when a new approved version is activated', async () => {
      const res = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          rentalId: rental.id,
          version: 2,
          minCreditScore: 680,
          writtenById: adminUser.id,
        });

      expect(res.status).toBe(201);

      const approve = await request(app)
        .post('/api/compliance/screening-criteria/' + res.body.data.id + '/approve')
        .set('Authorization', 'Bearer ' + reviewerToken)
        .send({ rentalId: rental.id });
      expect(approve.status).toBe(200);

      const activate = await request(app)
        .post('/api/compliance/screening-criteria/' + res.body.data.id + '/activate')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(activate.status).toBe(200);

      const rows = await prisma.screeningCriteria.findMany({ where: { rentalId: rental.id } });
      expect(rows).toHaveLength(2);
      expect(rows.filter((r) => r.isActive)).toHaveLength(1);
      expect(rows.find((r) => r.isActive)?.version).toBe(2);

      const active = await request(app)
        .get('/api/compliance/screening-criteria/active')
        .set('Authorization', 'Bearer ' + adminToken)
        .query({ rentalId: rental.id });
      expect(active.status).toBe(200);
      expect(active.body.data.version).toBe(2);

      // Restore approved v1 through the API for the decision tests.
      const reactivate = await request(app)
        .post('/api/compliance/screening-criteria/' + criteria.id + '/activate')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(reactivate.status).toBe(200);
    });

    it('lists all versions newest first', async () => {
      const res = await request(app)
        .get('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .query({ rentalId: rental.id });
      expect(res.status).toBe(200);
      expect(res.body.data.map((c: any) => c.version)).toEqual([2, 1]);
    });
  });

  describe('screening decisions', () => {
    let report: any;

    beforeAll(async () => {
      report = await buildScreeningReport();
    });

    it('refuses a REJECTED decision with no rationale', async () => {
      const res = await request(app)
        .post('/api/compliance/screening-decisions')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          screeningReportId: report.id,
          decision: 'REJECTED',
          decidedById: adminUser.id,
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('rationale');
      const stored = await prisma.screeningDecisionRecord.count({ where: { screeningReportId: report.id } });
      expect(stored).toBe(0);
    });

    it('refuses a REJECTED decision whose rationale is only whitespace', async () => {
      const res = await request(app)
        .post('/api/compliance/screening-decisions')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          screeningReportId: report.id,
          decision: 'REJECTED',
          decidedById: adminUser.id,
          rationale: '   ',
        });
      expect(res.status).toBe(400);
    });

    it('records a RECOMMENDED decision and its immutable audit entry', async () => {
      const res = await request(app)
        .post('/api/compliance/screening-decisions')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          screeningReportId: report.id,
          decision: 'RECOMMENDED',
          decidedById: adminUser.id,
          rationale: 'Income verified at 4x rent; no disqualifying history.',
          aiAssisted: true,
          modelVersion: 'rules-v1',
        });

      expect(res.status).toBe(201);
      expect(res.body.data.screeningReportId).toBe(report.id);
      expect(res.body.data.decision).toBe('RECOMMENDED');
      // The decision carries the criteria version the report was pulled under, so
      // the standard applied is readable from the decision alone.
      expect(res.body.data.criteriaId).toBe(report.criteriaId);
      expect(res.body.data.decidedById).toBe(adminUser.id);

      const audit = await prisma.auditEntry.findFirst({
        where: { entityType: 'ScreeningReport', entityId: report.id, action: 'SCREENING_DECISION_RECOMMENDED' },
      });
      expect(audit).not.toBeNull();
      expect(audit?.complianceType).toBe('FAIR_HOUSING');
      // The report id is the correlation key for report -> decision -> notice.
      expect(audit?.correlationId).toBe(report.id);
    });

    it('preserves 409 when a second decision is attempted through the legacy route', async () => {
      const res = await request(app)
        .post('/api/compliance/screening-decisions')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          screeningReportId: report.id,
          decision: 'RECOMMENDED',
          decidedById: adminUser.id,
          rationale: 'Second pass.',
        });

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/immutable/i);
    });

    it('returns the decision for a screening report and 404s for an unknown one', async () => {
      const found = await request(app)
        .get('/api/compliance/screening-decisions/' + report.id)
        .set('Authorization', 'Bearer ' + adminToken);
      expect(found.status).toBe(200);
      expect(found.body.data.decision).toBe('RECOMMENDED');

      const missing = await request(app)
        .get('/api/compliance/screening-decisions/does-not-exist')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(missing.status).toBe(404);
    });
  });

  describe('adverse action notices', () => {
    let report: any;
    let notice: any;

    const craPayload = () => ({
      craName: 'Test Credit Bureau',
      craAddress: '2 Bureau Plaza, Austin, TX',
      craPhone: '800-555-0100',
      freeCopyRightsUrl: 'https://example.gov/free-copy',
      disputeRightsUrl: 'https://example.gov/dispute',
      reportCopyUrl: 'https://example.test/report.pdf',
      summaryOfRightsUrl: 'https://example.gov/summary-of-rights',
    });

    // ScreeningReport.applicationId is unique, and the screening-decision block
    // already owns application.id, so the denial path gets its own application.
    let denialApplication: any;

    beforeAll(async () => {
      denialApplication = await prisma.application.create({
        data: { rentalId: rental.id, applicantId: adminUser.id },
      });

      report = await prisma.screeningReport.create({
        data: {
          applicationId: denialApplication.id,
          criteriaId: criteria.id,
          consentId: consent.id,
          provider: 'TEST_CRA',
          permissiblePurpose: 'TENANT_SCREENING',
          score: 540,
        },
      });

      // A pre-adverse notice requires a recorded denial. The enforcement suite
      // covers the decision API; this fixture only needs the upstream record.
      await prisma.screeningDecisionRecord.create({
        data: {
          screeningReportId: report.id,
          criteriaId: criteria.id,
          decision: 'REJECTED',
          decidedById: adminUser.id,
          reviewedById: reviewerUser.id,
          reviewedAt: new Date(),
          rationale: 'Credit score below the published minimum',
          reasonCodes: ['CREDIT_SCORE_BELOW_MINIMUM'],
        },
      });
    });

    it('rejects a pre-adverse notice missing FCRA fields', async () => {
      const res = await request(app)
        .post('/api/compliance/adverse-action/pre-adverse')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ applicationId: denialApplication.id, rentalId: rental.id, screeningReportId: report.id, craName: 'Only this' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('required');
    });

    it('creates a PRE_ADVERSE notice with a dispute deadline', async () => {
      const res = await request(app)
        .post('/api/compliance/adverse-action/pre-adverse')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          applicationId: denialApplication.id,
          rentalId: rental.id,
          screeningReportId: report.id,
          ...craPayload(),
          disputeWindowDays: 5,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.stage).toBe('PRE_ADVERSE');
      expect(res.body.data.disputeDeadlineAt).toBeTruthy();

      const windowMs = new Date(res.body.data.disputeDeadlineAt).getTime() - Date.now();
      expect(windowMs).toBeGreaterThan(4 * 24 * 60 * 60 * 1000);
      expect(windowMs).toBeLessThan(6 * 24 * 60 * 60 * 1000);

      notice = res.body.data;

      const audit = await prisma.auditEntry.findFirst({
        where: { entityType: 'AdverseActionNotice', entityId: notice.id },
      });
      expect(audit?.complianceType).toBe('FCRA');
    });

    it('advances PRE_ADVERSE to ADVERSE exactly once', async () => {
      // FCRA: the final adverse action may not issue before the dispute window
      // closes. The notice just created has a five-day window, so this must be
      // refused rather than treated as a formality.
      const tooEarly = await request(app)
        .post('/api/compliance/adverse-action/' + notice.id + '/advance')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(tooEarly.status).toBe(409);
      expect(tooEarly.body.message).toContain('dispute window');

      const stillPre = await prisma.adverseActionNotice.findUnique({ where: { id: notice.id } });
      expect(stillPre?.stage).toBe('PRE_ADVERSE');

      // Backdate the deadline to simulate the window having elapsed.
      await prisma.adverseActionNotice.update({
        where: { id: notice.id },
        data: { disputeDeadlineAt: new Date(Date.now() - 60_000) },
      });

      const advance = await request(app)
        .post('/api/compliance/adverse-action/' + notice.id + '/advance')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(advance.status).toBe(200);
      expect(advance.body.data.stage).toBe('ADVERSE');

      const again = await request(app)
        .post('/api/compliance/adverse-action/' + notice.id + '/advance')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(again.status).toBe(400);
      expect(again.body.message).toContain('PRE_ADVERSE');
    });

    it('rescinds a notice without deleting it', async () => {
      const res = await request(app)
        .post('/api/compliance/adverse-action/' + notice.id + '/rescind')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(200);
      expect(res.body.data.stage).toBe('RESCINDED');

      const stillThere = await prisma.adverseActionNotice.findUnique({ where: { id: notice.id } });
      expect(stillThere).not.toBeNull();
    });

    it('lists notices for an application', async () => {
      const res = await request(app)
        .get('/api/compliance/adverse-action/application/' + denialApplication.id)
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('fair housing audit trail', () => {
    beforeAll(async () => {
      await prisma.fairHousingAudit.create({
        data: {
          applicationId: application.id,
          rentalId: rental.id,
          actorId: adminUser.id,
          action: 'CRITERIA_REVIEWED',
          criteriaId: criteria.id,
          metadata: { note: 'Reviewed for disparate impact' },
        },
      });
    });

    it('returns the rental-wide trail newest first', async () => {
      const res = await request(app)
        .get('/api/compliance/fair-housing-audit/' + rental.id)
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data[0].action).toBe('CRITERIA_REVIEWED');
    });

    it('returns the application-scoped trail', async () => {
      const res = await request(app)
        .get('/api/compliance/fair-housing-audit/application/' + application.id)
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(200);
      expect(res.body.data.every((e: any) => e.applicationId === application.id)).toBe(true);
    });
  });

  describe('AI disclosure ledger', () => {
    let disclosure: any;

    beforeAll(async () => {
      disclosure = await prisma.aIDisclosure.create({
        data: {
          outputType: 'TEXT_GENERATION',
          provider: 'OPENAI',
          modelName: 'gpt-4o-mini',
          outputEntityType: 'RentalDescription',
          outputId: 'out-1',
          shownToUserId: tenantUser.id,
          disclosureShown: true,
          disclosureShownAt: new Date(),
          acknowledgmentRequired: true,
        },
      });
      await prisma.aIInteractionLog.create({
        data: {
          disclosureId: disclosure.id,
          userId: tenantUser.id,
          toolName: 'property-description',
          provider: 'OPENAI',
          modelName: 'gpt-4o-mini',
          inputTokens: 120,
          outputTokens: 240,
          latencyMs: 870,
        },
      });
    });

    it('lists disclosures with pagination metadata', async () => {
      const res = await request(app)
        .get('/api/ai/disclosures')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.pagination.total).toBeGreaterThanOrEqual(1);
    });

    it('serves /disclosures/audit-trail before /disclosures/:id can swallow it', async () => {
      const res = await request(app)
        .get('/api/ai/disclosures/audit-trail')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('returns the banner of unacknowledged disclosures for the current user', async () => {
      const res = await request(app)
        .get('/api/ai/disclosures/banner')
        .set('Authorization', 'Bearer ' + tenantToken);
      expect(res.status).toBe(200);
      expect(res.body.data.map((d: any) => d.id)).toContain(disclosure.id);
    });

    it('refuses an acknowledgment from someone the disclosure was not shown to', async () => {
      const stranger = await prisma.user.create({
        data: {
          email: 'unrelated-reviewer@example.com',
          password: await bcrypt.hash('Password123!', 10),
          firstName: 'Unrelated',
          lastName: 'Reviewer',
          role: 'OWNER',
        },
      });
      const strangerToken = jwt.sign(
        { id: stranger.id, email: stranger.email, role: stranger.role },
        process.env.JWT_SECRET as string,
        { expiresIn: '1h' }
      );

      const res = await request(app)
        .post('/api/ai/disclosures/' + disclosure.id + '/acknowledge')
        .set('Authorization', 'Bearer ' + strangerToken);

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/not shown to you/i);

      const stored = await prisma.aIDisclosure.findUnique({ where: { id: disclosure.id } });
      expect(stored?.acknowledgedAt).toBeNull();
      expect(stored?.acknowledgedById).toBeNull();
    });

    it('acknowledges a disclosure and records an immutable audit entry', async () => {
      const res = await request(app)
        .post('/api/ai/disclosures/' + disclosure.id + '/acknowledge')
        .set('Authorization', 'Bearer ' + tenantToken);

      expect(res.status).toBe(200);
      expect(res.body.data.acknowledgedAt).toBeTruthy();
      expect(res.body.data.acknowledgedById).toBe(tenantUser.id);

      const audit = await prisma.auditEntry.findFirst({
        where: { action: 'AI_DISCLOSURE_ACKNOWLEDGED', entityId: disclosure.id },
      });
      expect(audit).not.toBeNull();
      // AI transparency is its own obligation; recording it as ADA would hide it
      // inside accessibility reporting.
      expect(audit?.complianceType).toBe('AI_DISCLOSURE');

      const after = await request(app)
        .get('/api/ai/disclosures/banner')
        .set('Authorization', 'Bearer ' + tenantToken);
      expect(after.body.data.map((d: any) => d.id)).not.toContain(disclosure.id);
    });

    it('404s for an unknown disclosure id', async () => {
      const res = await request(app)
        .get('/api/ai/disclosures/nope')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(404);
    });

    it('lists interaction logs', async () => {
      const res = await request(app)
        .get('/api/ai/interactions')
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(200);
      expect(res.body.pagination.total).toBeGreaterThanOrEqual(1);
      expect(res.body.data[0].toolName).toBe('property-description');
    });
  });

  describe('disclosure middleware', () => {
    it('writes the disclosure row and stamps headers before responding', async () => {
      const mini = express();
      mini.use(express.json());
      mini.use((req, _res, next) => {
        (req as any).user = { id: adminUser.id };
        next();
      });
      mini.use(aiDisclosureMiddleware);
      mini.post('/generate', setAIDisclosureMetadata({
        outputType: 'TEXT_GENERATION',
        provider: 'OPENAI',
        modelName: 'gpt-4o-mini',
        outputEntityType: 'LeaseSummary',
        outputId: 'lease-1',
        toolName: 'lease-summary',
      }), (_req, res) => {
        res.json({ success: true, data: { summary: 'ok' } });
      });

      const miniServer = await new Promise<http.Server>((resolve) => {
        const s = mini.listen(0, () => resolve(s));
      });

      try {
        const res = await request(miniServer).post('/generate').send({ prompt: 'summarize' });

        expect(res.status).toBe(200);
        expect(res.body.aiDisclosure).toBeTruthy();
        expect(res.body.aiDisclosure.acknowledgmentRequired).toBe(true);
        expect(res.headers['x-ai-disclosure-id']).toBe(res.body.aiDisclosure.id);
        expect(res.headers['x-ai-model']).toBe('OPENAI:gpt-4o-mini');
        expect(res.headers['x-ai-acknowledgment-required']).toBe('true');

        const stored = await prisma.aIDisclosure.findUnique({ where: { id: res.headers['x-ai-disclosure-id'] } });
        expect(stored).not.toBeNull();
        expect(stored?.outputEntityType).toBe('LeaseSummary');
        expect(stored?.shownToUserId).toBe(adminUser.id);

        const log = await prisma.aIInteractionLog.findFirst({ where: { disclosureId: stored?.id } });
        expect(log).not.toBeNull();
        expect(log?.toolName).toBe('lease-summary');
        // No usage facts were supplied, so the columns stay null rather than
        // being filled with zeroes that look like measurements.
        expect(log?.inputTokens).toBeNull();
        expect(log?.latencyMs).toBeNull();
      } finally {
        await new Promise<void>((resolve) => miniServer.close(() => resolve()));
      }
    });

    it('does not invent an interaction row when the caller supplies no tool name', async () => {
      const mini = express();
      mini.use(express.json());
      mini.use((req, _res, next) => {
        (req as any).user = { id: adminUser.id };
        next();
      });
      mini.use(aiDisclosureMiddleware);
      mini.post('/anonymous-surface', setAIDisclosureMetadata({
        outputType: 'OTHER',
        provider: 'OPENAI',
        modelName: 'gpt-4o-mini',
        outputEntityType: 'Unknown',
      }), (_req, res) => {
        res.json({ success: true });
      });

      const miniServer = await new Promise<http.Server>((resolve) => {
        const s = mini.listen(0, () => resolve(s));
      });

      try {
        const res = await request(miniServer).post('/anonymous-surface').send({});
        expect(res.status).toBe(200);
        const disclosureId = res.headers['x-ai-disclosure-id'];
        expect(disclosureId).toBeTruthy();
        expect(await prisma.aIInteractionLog.count({ where: { disclosureId } })).toBe(0);
      } finally {
        await new Promise<void>((resolve) => miniServer.close(() => resolve()));
      }
    });
  });

  describe('AI disclosure read scoping', () => {
    let otherUser: any;
    let ownDisclosure: any;
    let otherDisclosure: any;

    beforeAll(async () => {
      otherUser = await prisma.user.create({
        data: {
          email: 'disclosure-other@example.com',
          password: await bcrypt.hash('password123', 10),
          role: 'TENANT',
          firstName: 'Other',
          lastName: 'Tenant',
        },
      });

      const base = {
        outputType: 'OTHER' as const,
        provider: 'OPENAI' as const,
        modelName: 'gpt-4o-mini',
        outputEntityType: 'Unknown',
        disclosureShown: true,
        disclosureShownAt: new Date(),
      };

      ownDisclosure = await prisma.aIDisclosure.create({
        data: { ...base, shownToUserId: tenantUser.id },
      });
      otherDisclosure = await prisma.aIDisclosure.create({
        data: { ...base, shownToUserId: otherUser.id },
      });

      await prisma.aIInteractionLog.create({
        data: {
          disclosureId: ownDisclosure.id,
          userId: tenantUser.id,
          toolName: 'generate',
          provider: 'OPENAI',
          modelName: 'gpt-4o-mini',
          disclosureShown: true,
        },
      });
      await prisma.aIInteractionLog.create({
        data: {
          disclosureId: otherDisclosure.id,
          userId: otherUser.id,
          toolName: 'generate',
          provider: 'OPENAI',
          modelName: 'gpt-4o-mini',
          disclosureShown: true,
        },
      });
    });

    it('confines a non-admin listing to their own rows, ignoring a foreign shownToUserId', async () => {
      const res = await request(app)
        .get('/api/ai/disclosures')
        .query({ shownToUserId: otherUser.id })
        .set('Authorization', 'Bearer ' + tenantToken);

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);
      for (const row of res.body.data) {
        expect(row.shownToUserId).toBe(tenantUser.id);
      }
      expect(res.body.data.map((d: any) => d.id)).not.toContain(otherDisclosure.id);
    });

    it('refuses to serve another user’s disclosure by id', async () => {
      const res = await request(app)
        .get('/api/ai/disclosures/' + otherDisclosure.id)
        .set('Authorization', 'Bearer ' + tenantToken);

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/not shown to you/i);
    });

    it('confines the interaction list and the audit trail to the caller', async () => {
      const interactions = await request(app)
        .get('/api/ai/interactions')
        .query({ userId: otherUser.id })
        .set('Authorization', 'Bearer ' + tenantToken);
      expect(interactions.status).toBe(200);
      expect(interactions.body.data.length).toBeGreaterThan(0);
      for (const row of interactions.body.data) {
        expect(row.userId).toBe(tenantUser.id);
      }

      const trail = await request(app)
        .get('/api/ai/disclosures/audit-trail')
        .set('Authorization', 'Bearer ' + tenantToken);
      expect(trail.status).toBe(200);
      expect(trail.body.data.map((d: any) => d.id)).not.toContain(otherDisclosure.id);
    });

    it('lets an admin read across users', async () => {
      const res = await request(app)
        .get('/api/ai/disclosures')
        .set('Authorization', 'Bearer ' + adminToken);

      expect(res.status).toBe(200);
      const ids = res.body.data.map((d: any) => d.id);
      expect(ids).toContain(ownDisclosure.id);
      expect(ids).toContain(otherDisclosure.id);
    });
  });
});
