import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import { adverseActionService } from '../services/adverseAction.service';

/**
 * Adverse-action enforcement (FCRA §615(a)) + fair-housing audit coverage.
 *
 * WHAT THIS PINS
 * --------------
 *  1. A PRE_ADVERSE notice cannot advance while its dispute window is open: 409
 *     and the stage stays PRE_ADVERSE.
 *  2. Once the window closes, advance flips the stage to ADVERSE and appends
 *     both evidence rows (AuditEntry actionType ADVERSE_ACTION and
 *     FairHousingAudit action ADVERSE_ACTION_ISSUED).
 *  3. Advance is one-way: a second advance is 400.
 *  4. Rescind accepts PRE_ADVERSE and ADVERSE, writes ADVERSE_ACTION_RESCIND
 *     evidence, and a second rescind is 400.
 *  5. A screening decision also writes FairHousingAudit
 *     SCREENING_DECISION_RECORDED with rental/application/actor/decision ids.
 *
 * NOTE: the global jest setup mocks ../services/audit.service, so AuditEntry
 * rows are asserted by reading prisma.auditEntry directly.
 */

let server: http.Server;

describe('Adverse-action enforcement', () => {
  let adminUser: any;
  let tenantUser: any;
  let rental: any;
  let application: any;
  let report: any;
  let criteria: any;
  let adminToken: string;

  const craFields = () => ({
    craName: 'Test Credit Bureau',
    craAddress: '2 Bureau Plaza, Austin, TX',
    craPhone: '800-555-0100',
    freeCopyRightsUrl: 'https://example.gov/free-copy',
    disputeRightsUrl: 'https://example.gov/dispute',
    reportCopyUrl: 'https://example.test/report.pdf',
    summaryOfRightsUrl: 'https://example.gov/summary-of-rights',
  });

  const daysFromNow = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
  });

  beforeEach(async () => {
    await resetDatabase(prisma);

    adminUser = await prisma.user.create({
      data: {
        email: 'adverse-admin@example.com',
        password: 'not-used-by-these-tests',
        role: 'ADMIN',
        firstName: 'Adverse',
        lastName: 'Admin',
      },
    });
    tenantUser = await prisma.user.create({
      data: {
        email: 'adverse-tenant@example.com',
        password: 'not-used-by-these-tests',
        role: 'TENANT',
        firstName: 'Adverse',
        lastName: 'Applicant',
      },
    });

    adminToken = jwt.sign(
      { id: adminUser.id, role: adminUser.role },
      process.env.JWT_SECRET as string,
      { expiresIn: '1h' }
    );

    rental = await prisma.rental.create({
      data: {
        title: 'Adverse Action Test Unit',
        address: '1 Enforcement Way',
        city: 'Springfield',
        state: 'IL',
        zipCode: '62701',
        propertyType: 'APARTMENT',
        rent: 1500,
        slug: 'adverse-action-test-' + Date.now() + '-' + Math.random().toString(36).slice(2),
        managerId: adminUser.id,
        ownerId: adminUser.id,
        createdById: adminUser.id,
      },
    });

    criteria = await prisma.screeningCriteria.create({
      data: {
        rentalId: rental.id,
        version: 1,
        isActive: true,
        minCreditScore: 620,
        maxRentToIncome: 0.4,
        writtenById: adminUser.id,
      },
    });

    application = await prisma.application.create({
      data: {
        rentalId: rental.id,
        applicantId: tenantUser.id,
        screeningCriteriaId: criteria.id,
      },
    });

    report = await prisma.screeningReport.create({
      data: {
        applicationId: application.id,
        criteriaId: criteria.id,
        provider: 'TEST_CRA',
        permissiblePurpose: 'TENANT_SCREENING',
        score: 540,
      },
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function createNotice(overrides: {
    disputeDeadlineAt?: Date | null;
    stage?: 'PRE_ADVERSE' | 'ADVERSE' | 'RESCINDED';
    craPhone?: string | null;
  } = {}) {
    return prisma.adverseActionNotice.create({
      data: {
        applicationId: application.id,
        rentalId: rental.id,
        screeningReportId: report.id,
        stage: overrides.stage ?? 'PRE_ADVERSE',
        disputeDeadlineAt:
          overrides.disputeDeadlineAt === undefined ? daysFromNow(5) : overrides.disputeDeadlineAt,
        occurredAt: new Date('2026-12-01T00:00:00.000Z'),
        ...craFields(),
        craPhone: overrides.craPhone === undefined ? craFields().craPhone : overrides.craPhone,
      },
    });
  }

  it('404s when advancing a notice that does not exist', async () => {
    // Asserted on the service: the route's tenancy middleware (owned by the
    // parallel authorization work) answers 400 before a missing notice reaches
    // the controller, while the service contract is 404.
    await expect(
      adverseActionService.advanceToAdverseNotice('does-not-exist')
    ).rejects.toMatchObject({ statusCode: 404, message: 'Notice not found' });
  });

  it('409s while the dispute window is still open and leaves the stage PRE_ADVERSE', async () => {
    const notice = await createNotice({ disputeDeadlineAt: daysFromNow(5) });

    const res = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/advance')
      .set('Authorization', 'Bearer ' + adminToken);

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('The dispute window has not closed yet');

    const after = await prisma.adverseActionNotice.findUnique({ where: { id: notice.id } });
    expect(after!.stage).toBe('PRE_ADVERSE');
    expect(after!.occurredAt.toISOString()).toBe(notice.occurredAt.toISOString());

    const audit = await prisma.auditEntry.findFirst({
      where: { entityType: 'AdverseActionNotice', entityId: notice.id, actionType: 'ADVERSE_ACTION' },
    });
    expect(audit).toBeNull();
  });

  it('advances once the window has closed and appends both evidence rows', async () => {
    const notice = await createNotice({ disputeDeadlineAt: daysFromNow(-1) });

    const res = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/advance')
      .set('Authorization', 'Bearer ' + adminToken);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.stage).toBe('ADVERSE');

    const audit = await prisma.auditEntry.findFirst({
      where: { entityType: 'AdverseActionNotice', entityId: notice.id, actionType: 'ADVERSE_ACTION' },
    });
    expect(audit).not.toBeNull();
    expect(audit!.action).toBe('ADVERSE_ACTION_ISSUED');
    expect(audit!.complianceType).toBe('FCRA');
    expect(audit!.severity).toBe('WARNING');
    expect(audit!.correlationId).toBe(report.id);
    expect((audit!.details as any).stage).toBe('ADVERSE');
    expect((audit!.details as any).disputeDeadlineAt).toBe(notice.disputeDeadlineAt!.toISOString());

    const fairHousing = await prisma.fairHousingAudit.findFirst({
      where: { action: 'ADVERSE_ACTION_ISSUED', rentalId: rental.id },
    });
    expect(fairHousing).not.toBeNull();
    expect(fairHousing!.applicationId).toBe(application.id);
    expect(fairHousing!.actorId).toBe(adminUser.id);
    expect(fairHousing!.metadata).toMatchObject({
      noticeId: notice.id,
      stage: 'ADVERSE',
      disputeDeadlineAt: notice.disputeDeadlineAt!.toISOString(),
    });
  });

  it('rejects a second advance with 400', async () => {
    const notice = await createNotice({ disputeDeadlineAt: daysFromNow(-1) });

    const first = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/advance')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(first.status).toBe(200);

    const second = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/advance')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(second.status).toBe(400);
    expect(second.body.message).toContain('PRE_ADVERSE');

    const audits = await prisma.auditEntry.count({
      where: { entityType: 'AdverseActionNotice', entityId: notice.id, actionType: 'ADVERSE_ACTION' },
    });
    expect(audits).toBe(1);
  });

  it('still refuses to advance when a required FCRA field is missing', async () => {
    const notice = await createNotice({ disputeDeadlineAt: daysFromNow(-1), craPhone: null });

    const res = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/advance')
      .set('Authorization', 'Bearer ' + adminToken);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('FCRA');

    const after = await prisma.adverseActionNotice.findUnique({ where: { id: notice.id } });
    expect(after!.stage).toBe('PRE_ADVERSE');
  });

  it('rescinds an ADVERSE notice and records ADVERSE_ACTION_RESCIND evidence', async () => {
    const notice = await createNotice({ disputeDeadlineAt: daysFromNow(-1) });
    const advanced = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/advance')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(advanced.status).toBe(200);

    const res = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/rescind')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ reason: 'Applicant supplied corrected income documentation' });

    expect(res.status).toBe(200);
    expect(res.body.data.stage).toBe('RESCINDED');

    const audit = await prisma.auditEntry.findFirst({
      where: { entityType: 'AdverseActionNotice', entityId: notice.id, actionType: 'ADVERSE_ACTION_RESCIND' },
    });
    expect(audit).not.toBeNull();
    expect(audit!.action).toBe('ADVERSE_ACTION_RESCINDED');
    expect(audit!.correlationId).toBe(report.id);
    expect((audit!.details as any).reason).toContain('corrected income');

    const fairHousing = await prisma.fairHousingAudit.findFirst({
      where: { action: 'ADVERSE_ACTION_RESCINDED', rentalId: rental.id },
    });
    expect(fairHousing).not.toBeNull();
    expect(fairHousing!.actorId).toBe(adminUser.id);
    expect(fairHousing!.metadata).toMatchObject({ noticeId: notice.id, stage: 'RESCINDED' });
  });

  it('rejects a double rescind with 400', async () => {
    const notice = await createNotice({ disputeDeadlineAt: daysFromNow(-1) });

    const first = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/rescind')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(first.status).toBe(200);

    const second = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/rescind')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(second.status).toBe(400);
    expect(second.body.message).toContain('already been rescinded');

    const audits = await prisma.auditEntry.count({
      where: { entityType: 'AdverseActionNotice', entityId: notice.id, actionType: 'ADVERSE_ACTION_RESCIND' },
    });
    expect(audits).toBe(1);
  });

  it('allows rescinding a PRE_ADVERSE notice', async () => {
    const notice = await createNotice({ disputeDeadlineAt: daysFromNow(5) });

    const res = await request(app)
      .post('/api/compliance/adverse-action/' + notice.id + '/rescind')
      .set('Authorization', 'Bearer ' + adminToken);

    expect(res.status).toBe(200);
    expect(res.body.data.stage).toBe('RESCINDED');

    const fairHousing = await prisma.fairHousingAudit.findFirst({
      where: { action: 'ADVERSE_ACTION_RESCINDED', rentalId: rental.id },
    });
    expect(fairHousing).not.toBeNull();
    expect((fairHousing!.metadata as any).stage).toBe('RESCINDED');
  });

  it('writes a SCREENING_DECISION_RECORDED fair-housing row for a rejected decision', async () => {
    const res = await request(app)
      .post('/api/compliance/screening-decisions')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({
        screeningReportId: report.id,
        decision: 'REJECTED',
        rationale: 'Income below the published rent-to-income standard',
        aiAssisted: true,
        modelVersion: 'test-model-1.0',
      });

    expect(res.status).toBe(201);
    const decisionRecord = res.body.data;

    const fairHousing = await prisma.fairHousingAudit.findFirst({
      where: { action: 'SCREENING_DECISION_RECORDED', rentalId: rental.id },
    });
    expect(fairHousing).not.toBeNull();
    expect(fairHousing!.applicationId).toBe(application.id);
    expect(fairHousing!.actorId).toBe(adminUser.id);
    expect(fairHousing!.decisionId).toBe(decisionRecord.id);
    expect(fairHousing!.criteriaId).toBe(criteria.id);
    expect(fairHousing!.metadata).toMatchObject({
      decision: 'REJECTED',
      aiAssisted: true,
      modelVersion: 'test-model-1.0',
    });

    const audit = await prisma.auditEntry.findFirst({
      where: { actionType: 'SCREENING_DECISION', entityId: report.id },
    });
    expect(audit).not.toBeNull();
  });

  it('does not write a fair-housing row when a REJECTED decision has no rationale', async () => {
    const res = await request(app)
      .post('/api/compliance/screening-decisions')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ screeningReportId: report.id, decision: 'REJECTED', rationale: '   ' });

    expect(res.status).toBe(400);

    const fairHousing = await prisma.fairHousingAudit.count({
      where: { action: 'SCREENING_DECISION_RECORDED' },
    });
    expect(fairHousing).toBe(0);
  });
});
