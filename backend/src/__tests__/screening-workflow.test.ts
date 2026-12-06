import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import {
  evaluateScreeningReport,
  SCREENING_EVALUATION_VERSION,
} from '../services/screeningEvaluation.service';

/**
 * T1.7 screening workflow.
 *
 * Pins the two properties that make the feature a guardrail instead of a
 * scoring toy:
 *   1. The worksheet is a decision aid. It never rejects anyone, and a criminal
 *      record is always REVIEW, never FAIL.
 *   2. A denial cannot be recorded without a written criterion, a human, a
 *      rationale, and (when criminal history is present) an individualized
 *      assessment. A pre-adverse notice cannot exist without that denial.
 */

let server: http.Server;
let counter = 0;

const criteria = (rentalId: string, userId: string, version = 1, active = true) => ({
  rentalId,
  version,
  isActive: active,
  minCreditScore: 620,
  maxRentToIncome: 0.3,
  maxEvictions: 0,
  criminalPolicy: 'Criminal history is reviewed individually; a record is not an automatic denial.',
  writtenById: userId,
  approvedById: userId,
});

const sign = (user: any) =>
  jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET as string, {
    expiresIn: '1h',
  });

describe('T1.7 screening workflow', () => {
  let admin: any;
  let reviewer: any;
  let outsider: any;
  let adminToken: string;
  let reviewerToken: string;
  let outsiderToken: string;
  let rental: any;
  let activeCriteria: any;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    counter = 0;

    admin = await prisma.user.create({
      data: {
        email: 'screening-admin@example.com',
        password: 'not-used',
        role: 'ADMIN',
        firstName: 'Screening',
        lastName: 'Admin',
      },
    });
    reviewer = await prisma.user.create({
      data: {
        email: 'screening-reviewer@example.com',
        password: 'not-used',
        role: 'ADMIN',
        firstName: 'Independent',
        lastName: 'Reviewer',
      },
    });
    outsider = await prisma.user.create({
      data: {
        email: 'screening-outsider@example.com',
        password: 'not-used',
        role: 'PROPERTY_MANAGER',
        firstName: 'Other',
        lastName: 'Manager',
      },
    });

    adminToken = sign(admin);
    reviewerToken = sign(reviewer);
    outsiderToken = sign(outsider);

    rental = await prisma.rental.create({
      data: {
        title: 'Screening Test Unit',
        address: '10 Fair Way',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        rent: 2000,
        slug: 'screening-test-' + Date.now() + '-' + Math.random().toString(36).slice(2),
        managerId: admin.id,
        ownerId: admin.id,
        createdById: admin.id,
      },
    });

    activeCriteria = await prisma.screeningCriteria.create({
      data: criteria(rental.id, admin.id),
    });
  });

  async function reviewDenial(applicationId: string) {
    const res = await request(app)
      .post('/api/screening/' + applicationId + '/decision/review')
      .set('Authorization', 'Bearer ' + reviewerToken)
      .send({ reviewNote: 'Independent review confirms the stated reason.' });
    expect(res.status).toBe(200);
    return res;
  }

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function makeCase(options: {
    score?: number | null;
    creditSummary?: any;
    criminalRecords?: any;
    evictionRecords?: any;
    reportCriteriaId?: string | null;
    pinnedCriteriaId?: string | null;
    role?: 'TENANT' | 'PROPERTY_MANAGER';
  } = {}) {
    counter += 1;
    const applicant = await prisma.user.create({
      data: {
        email: 'screening-applicant-' + counter + '@example.com',
        password: 'not-used',
        role: options.role ?? 'TENANT',
        firstName: 'Applicant',
        lastName: String(counter),
      },
    });
    const application = await prisma.application.create({
      data: {
        rentalId: rental.id,
        applicantId: applicant.id,
        screeningCriteriaId:
          options.pinnedCriteriaId === undefined ? activeCriteria.id : options.pinnedCriteriaId,
      },
    });
    const report = await prisma.screeningReport.create({
      data: {
        applicationId: application.id,
        criteriaId:
          options.reportCriteriaId === undefined ? activeCriteria.id : options.reportCriteriaId,
        provider: 'TEST_CRA',
        permissiblePurpose: 'TENANT_SCREENING',
        score: options.score === undefined ? 700 : options.score,
        creditSummary:
          options.creditSummary === undefined
            ? { monthlyIncome: 7000, employmentVerified: true }
            : options.creditSummary,
        criminalRecords: options.criminalRecords === undefined ? [] : options.criminalRecords,
        evictionRecords: options.evictionRecords === undefined ? [] : options.evictionRecords,
      },
    });
    return { applicant, application, report };
  }

  describe('worksheet', () => {
    const base = (overrides: any = {}) => ({
      score: 700,
      creditSummary: { monthlyIncome: 7000, employmentVerified: true },
      criminalRecords: [],
      evictionRecords: [],
      criteria: {
        id: 'criteria-1',
        version: 1,
        minCreditScore: 620,
        maxRentToIncome: 0.3,
        maxEvictions: 0,
        criminalPolicy: 'Reviewed individually.',
        incomeVerifiedBy: 'Pay stubs',
      },
      rent: 2000,
      ...overrides,
    });

    it('passes a clean applicant and records the version', () => {
      const result = evaluateScreeningReport(base());
      expect(result.version).toBe(SCREENING_EVALUATION_VERSION);
      expect(result.recommendation).toBe('MEETS_CRITERIA');
      expect(result.factors.every((factor) => factor.status === 'PASS')).toBe(true);
      expect(result.adverseReasons).toEqual([]);
    });

    it('compares rent as a share of income against the maximum, not the inverse', () => {
      const lowIncome = evaluateScreeningReport(
        base({ creditSummary: { monthlyIncome: 5000, employmentVerified: true } })
      );
      const factor = lowIncome.factors.find((row) => row.code === 'RENT_TO_INCOME')!;
      expect(factor.status).toBe('FAIL');
      expect(factor.observed).toBe(0.4);
      expect(factor.adverseReason?.code).toBe('RENT_TO_INCOME_ABOVE_MAXIMUM');
      expect(lowIncome.recommendation).toBe('MANUAL_REVIEW');

      const highIncome = evaluateScreeningReport(
        base({ creditSummary: { monthlyIncome: 10000, employmentVerified: true } })
      );
      expect(highIncome.factors.find((row) => row.code === 'RENT_TO_INCOME')!.status).toBe('PASS');
    });

    it('sends a criminal record to individual review and never to FAIL', () => {
      const result = evaluateScreeningReport(
        base({ criminalRecords: [{ offense: 'Theft', disposition: 'Dismissed' }] })
      );
      const factor = result.factors.find((row) => row.code === 'CRIMINAL_RECORD')!;
      expect(factor.status).toBe('REVIEW');
      // A human may deny after reviewing the record; the worksheet supplies the
      // reason code, but it never turns the record itself into an automatic FAIL.
      expect(factor.adverseReason?.code).toBe('CRIMINAL_RECORD_INDIVIDUAL_REVIEW');
      expect(result.recommendation).toBe('MANUAL_REVIEW');
      expect(result.criminalHistoryPresent).toBe(true);
    });

    it('marks missing facts UNKNOWN instead of guessing', () => {
      const result = evaluateScreeningReport(base({ creditSummary: null }));
      expect(result.factors.find((row) => row.code === 'RENT_TO_INCOME')!.status).toBe('UNKNOWN');
      expect(result.factors.find((row) => row.code === 'INCOME_VERIFICATION')!.status).toBe(
        'UNKNOWN'
      );
      expect(result.missingFacts.length).toBeGreaterThan(0);
    });

    it('treats zero income as unverified instead of dividing by it', () => {
      const result = evaluateScreeningReport(
        base({ creditSummary: { monthlyIncome: 0, employmentVerified: true } })
      );
      const factor = result.factors.find((row) => row.code === 'RENT_TO_INCOME')!;
      expect(factor.status).toBe('UNKNOWN');
      expect(factor.observed).toBeNull();
    });

    it('decides on the unrounded ratio so a hair over the maximum still fails', () => {
      const result = evaluateScreeningReport(
        base({
          rent: 3001,
          creditSummary: { monthlyIncome: 10000, employmentVerified: true },
        })
      );
      const factor = result.factors.find((row) => row.code === 'RENT_TO_INCOME')!;
      expect(factor.status).toBe('FAIL');
      // 0.3001 rounds to 0.30 for display, but the displayed detail keeps the
      // precision that explains the failure.
      expect(factor.observed).toBe(0.3);
      expect(factor.detail).toContain('0.3001');
    });

    it('returns NO_WRITTEN_CRITERIA when the version states no standard', () => {
      const result = evaluateScreeningReport(
        base({
          criteria: {
            id: 'criteria-empty',
            version: 2,
            minCreditScore: null,
            maxRentToIncome: null,
            maxEvictions: null,
            criminalPolicy: null,
            incomeVerifiedBy: null,
          },
        })
      );
      expect(result.recommendation).toBe('NO_WRITTEN_CRITERIA');
      expect(result.factors).toEqual([]);
    });
  });

  describe('decision guardrails', () => {
    it('refuses a decision when the report has no written criteria version', async () => {
      const { application } = await makeCase({
        reportCriteriaId: null,
        pinnedCriteriaId: null,
      });
      const res = await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Income too low' });

      expect(res.status).toBe(409);
      expect(res.body.message).toContain('written criteria');
    });

    it('refuses when the application was judged under a different criteria version', async () => {
      const versionTwo = await prisma.screeningCriteria.create({
        data: criteria(rental.id, admin.id, 2, false),
      });
      const { application } = await makeCase({
        pinnedCriteriaId: versionTwo.id,
        reportCriteriaId: activeCriteria.id,
      });
      const res = await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Income too low' });

      expect(res.status).toBe(409);
      expect(res.body.message).toContain('different criteria');
    });

    it('requires a rationale for a denial', async () => {
      const { application } = await makeCase({ score: 540 });
      const res = await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('rationale');
    });

    it('requires an individualized assessment when criminal history is present', async () => {
      const { application } = await makeCase({
        score: 540,
        criminalRecords: [{ offense: 'Theft' }],
      });
      const res = await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Credit below minimum' });

      expect(res.status).toBe(409);
      expect(res.body.message).toContain('individualized assessment');
    });

    it('records a denial with the criteria, reason codes, and worksheet snapshot', async () => {
      const { application, report } = await makeCase({
        score: 540,
        criminalRecords: [{ offense: 'Theft' }],
      });
      const res = await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          decision: 'REJECTED',
          rationale: 'Credit below minimum after reviewing corrected income.',
          individualizedAssessment:
            'The 2019 theft was dismissed; the applicant supplied a landlord reference and stable income.',
          aiAssisted: true,
          modelVersion: 'rules-v1',
        });

      expect(res.status).toBe(201);
      const record = res.body.data.decision;
      expect(record.decision).toBe('REJECTED');
      expect(record.criteriaId).toBe(activeCriteria.id);
      expect(record.reasonCodes).toContain('CREDIT_SCORE_BELOW_MINIMUM');
      expect(record.individualizedAssessment).toContain('dismissed');
      expect(record.evaluationVersion).toBe(SCREENING_EVALUATION_VERSION);
      expect(record.evaluation.factors.length).toBeGreaterThan(0);

      const stored = await prisma.screeningDecisionRecord.findUnique({
        where: { screeningReportId: report.id },
      });
      expect(stored).not.toBeNull();

      // The worksheet never changes the application status. A human does.
      const unchanged = await prisma.application.findUnique({ where: { id: application.id } });
      expect(unchanged!.status).toBe('PENDING');
    });

    it('refuses a duplicate decision on the same report', async () => {
      const { application } = await makeCase();
      const first = await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'RECOMMENDED', rationale: 'Income verified.' });
      expect(first.status).toBe(201);

      const second = await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'RECOMMENDED', rationale: 'Again.' });
      expect(second.status).toBe(409);
      expect(second.body.message).toContain('already recorded');
    });
  });

  describe('status and notice enforcement', () => {
    it('refuses to set REJECTED before a denial exists', async () => {
      const { application } = await makeCase({ score: 540 });
      const res = await request(app)
        .put('/api/applications/' + application.id)
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ status: 'REJECTED' });

      expect(res.status).toBe(409);
      expect(res.body.error).toContain('REJECTED screening decision');
    });

    it('allows REJECTED after the denial is recorded', async () => {
      const { application } = await makeCase({ score: 540 });
      await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Credit below minimum.' })
        .expect(201);

      const res = await request(app)
        .put('/api/applications/' + application.id)
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ status: 'REJECTED' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('REJECTED');
    });

    it('refuses a pre-adverse notice with no recorded denial', async () => {
      const { application } = await makeCase({ score: 540 });
      const res = await request(app)
        .post('/api/compliance/adverse-action/pre-adverse')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          applicationId: application.id,
          rentalId: rental.id,
          screeningReportId: (
            await prisma.screeningReport.findUnique({ where: { applicationId: application.id } })
          )!.id,
          craName: 'Test CRA',
          craAddress: '1 Bureau Way',
          craPhone: '800-555-0100',
          freeCopyRightsUrl: 'https://example.gov/free',
          disputeRightsUrl: 'https://example.gov/dispute',
          reportCopyUrl: 'https://example.test/report.pdf',
          summaryOfRightsUrl: 'https://example.gov/rights',
        });

      expect(res.status).toBe(409);
      expect(res.body.message).toContain('REJECTED');
    });

    it('copies the decision reason codes onto the pre-adverse notice', async () => {
      const { application, report } = await makeCase({ score: 540 });
      await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Credit below minimum.' })
        .expect(201);
      await reviewDenial(application.id);

      const res = await request(app)
        .post('/api/compliance/adverse-action/pre-adverse')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          applicationId: application.id,
          rentalId: rental.id,
          screeningReportId: report.id,
          craName: 'Test CRA',
          craAddress: '1 Bureau Way',
          craPhone: '800-555-0100',
          freeCopyRightsUrl: 'https://example.gov/free',
          disputeRightsUrl: 'https://example.gov/dispute',
          reportCopyUrl: 'https://example.test/report.pdf',
          summaryOfRightsUrl: 'https://example.gov/rights',
        });

      expect(res.status).toBe(201);
      expect(res.body.data.reasonCodes).toContain('CREDIT_SCORE_BELOW_MINIMUM');
    });

    it('refuses a dispute window that is already closed', async () => {
      const { application, report } = await makeCase({ score: 540 });
      await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Credit below minimum.' })
        .expect(201);
      await reviewDenial(application.id);

      const res = await request(app)
        .post('/api/compliance/adverse-action/pre-adverse')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          applicationId: application.id,
          rentalId: rental.id,
          screeningReportId: report.id,
          craName: 'Test CRA',
          craAddress: '1 Bureau Way',
          craPhone: '800-555-0100',
          freeCopyRightsUrl: 'https://example.gov/free',
          disputeRightsUrl: 'https://example.gov/dispute',
          reportCopyUrl: 'https://example.test/report.pdf',
          summaryOfRightsUrl: 'https://example.gov/rights',
          disputeWindowDays: 0,
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('between 1 and 30');
      expect(await prisma.adverseActionNotice.count()).toBe(0);
    });
  });

  describe('separation of duties', () => {
    const noticePayload = (applicationId: string, reportId: string) => ({
      applicationId,
      rentalId: rental.id,
      screeningReportId: reportId,
      craName: 'Test CRA',
      craAddress: '1 Bureau Way',
      craPhone: '800-555-0100',
      freeCopyRightsUrl: 'https://example.gov/free',
      disputeRightsUrl: 'https://example.gov/dispute',
      reportCopyUrl: 'https://example.test/report.pdf',
      summaryOfRightsUrl: 'https://example.gov/rights',
    });

    it('refuses self-approval and requires approval before activation', async () => {
      const created = await request(app)
        .post('/api/compliance/screening-criteria')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id, version: 9, minCreditScore: 640 });
      expect(created.status).toBe(201);

      const selfApprove = await request(app)
        .post('/api/compliance/screening-criteria/' + created.body.data.id + '/approve')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(selfApprove.status).toBe(403);
      expect(selfApprove.body.message).toMatch(/different operator/i);

      const unapprovedActivate = await request(app)
        .post('/api/compliance/screening-criteria/' + created.body.data.id + '/activate')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(unapprovedActivate.status).toBe(409);
      expect(unapprovedActivate.body.message).toMatch(/not been approved/i);

      const approve = await request(app)
        .post('/api/compliance/screening-criteria/' + created.body.data.id + '/approve')
        .set('Authorization', 'Bearer ' + reviewerToken)
        .send({ rentalId: rental.id });
      expect(approve.status).toBe(200);
      expect(approve.body.data.approvedById).toBe(reviewer.id);

      const again = await request(app)
        .post('/api/compliance/screening-criteria/' + created.body.data.id + '/approve')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(again.status).toBe(409);
      expect(again.body.message).toMatch(/already been approved/i);

      const activate = await request(app)
        .post('/api/compliance/screening-criteria/' + created.body.data.id + '/activate')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ rentalId: rental.id });
      expect(activate.status).toBe(200);
      expect(activate.body.data.isActive).toBe(true);
    });

    it('refuses a self-review and blocks the notice until an independent review', async () => {
      const { application, report } = await makeCase({ score: 540 });

      await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Credit below minimum.' })
        .expect(201);

      const selfReview = await request(app)
        .post('/api/screening/' + application.id + '/decision/review')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ reviewNote: 'Looks fine to me.' });
      expect(selfReview.status).toBe(403);
      expect(selfReview.body.message).toMatch(/different operator/i);

      const blocked = await request(app)
        .post('/api/compliance/adverse-action/pre-adverse')
        .set('Authorization', 'Bearer ' + adminToken)
        .send(noticePayload(application.id, report.id));
      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toMatch(/reviewed by a second operator/i);

      const review = await request(app)
        .post('/api/screening/' + application.id + '/decision/review')
        .set('Authorization', 'Bearer ' + reviewerToken)
        .send({ reviewNote: 'Independent review confirms the stated reason.' });
      expect(review.status).toBe(200);
      expect(review.body.data.decision.reviewedById).toBe(reviewer.id);

      const duplicate = await request(app)
        .post('/api/screening/' + application.id + '/decision/review')
        .set('Authorization', 'Bearer ' + reviewerToken)
        .send({});
      expect(duplicate.status).toBe(409);
      expect(duplicate.body.message).toMatch(/already been reviewed/i);

      const notice = await request(app)
        .post('/api/compliance/adverse-action/pre-adverse')
        .set('Authorization', 'Bearer ' + adminToken)
        .send(noticePayload(application.id, report.id));
      expect(notice.status).toBe(201);

      const audit = await prisma.auditEntry.findFirst({
        where: { action: 'SCREENING_DECISION_REVIEWED', entityId: report.id },
      });
      expect(audit).not.toBeNull();
      expect(audit?.userId).toBe(reviewer.id);
      expect(audit?.correlationId).toBe(report.id);
    });

    it('only a denial requires review', async () => {
      const { application } = await makeCase();
      await request(app)
        .post('/api/screening/' + application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'RECOMMENDED', rationale: 'Meets every criterion.' })
        .expect(201);

      const res = await request(app)
        .post('/api/screening/' + application.id + '/decision/review')
        .set('Authorization', 'Bearer ' + reviewerToken)
        .send({});
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/Only a denial/i);
    });
  });

  describe('case file and aggregate report', () => {
    it('returns the queue and one case with a live worksheet', async () => {
      const { application } = await makeCase();

      const queue = await request(app)
        .get('/api/screening')
        .query({ rentalId: rental.id })
        .set('Authorization', 'Bearer ' + adminToken);
      expect(queue.status).toBe(200);
      expect(queue.body.data.items).toHaveLength(1);
      expect(queue.body.data.items[0].canDecide).toBe(true);

      const one = await request(app)
        .get('/api/screening/' + application.id)
        .set('Authorization', 'Bearer ' + adminToken);
      expect(one.status).toBe(200);
      expect(one.body.data.evaluation.recommendation).toBe('MEETS_CRITERIA');
      expect(one.body.data.decision).toBeNull();
    });

    it('refuses the case file to someone who does not operate the rental', async () => {
      const { application } = await makeCase();
      const res = await request(app)
        .get('/api/screening/' + application.id)
        .set('Authorization', 'Bearer ' + outsiderToken);
      expect(res.status).toBe(403);
    });

    it('requires authentication for the queue and refuses another operator rental', async () => {
      await makeCase();

      const anonymous = await request(app).get('/api/screening').query({ rentalId: rental.id });
      expect(anonymous.status).toBe(401);

      const outsiderQueue = await request(app)
        .get('/api/screening')
        .query({ rentalId: rental.id })
        .set('Authorization', 'Bearer ' + outsiderToken);
      expect(outsiderQueue.status).toBe(403);
    });

    it('refuses the aggregate report to someone who does not operate the rental', async () => {
      const res = await request(app)
        .get('/api/compliance/fair-housing-report')
        .query({ rentalId: rental.id })
        .set('Authorization', 'Bearer ' + outsiderToken);
      expect(res.status).toBe(403);
    });

    it('aggregates decisions by factor and reason without protected-class data', async () => {
      const denied = await makeCase({ score: 540 });
      await request(app)
        .post('/api/screening/' + denied.application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'REJECTED', rationale: 'Credit below minimum.' })
        .expect(201);

      const approved = await makeCase();
      await request(app)
        .post('/api/screening/' + approved.application.id + '/decision')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ decision: 'RECOMMENDED', rationale: 'Meets every published criterion.' })
        .expect(201);

      const res = await request(app)
        .get('/api/compliance/fair-housing-report')
        .query({ rentalId: rental.id })
        .set('Authorization', 'Bearer ' + adminToken);

      expect(res.status).toBe(200);
      expect(res.body.data.totals.decisions).toBe(2);
      expect(res.body.data.totals.denied).toBe(1);
      expect(res.body.data.methodology.protectedClassData).toBe('NOT_COLLECTED');
      expect(res.body.data.byReason[0].code).toBe('CREDIT_SCORE_BELOW_MINIMUM');
      expect(res.body.data.warnings[0]).toContain('cannot establish disparate impact');
      expect(res.body.data.warnings.join(' ')).toContain('Below 5');
      expect(res.body.data.totals.deniedWithoutPreAdverseNotice).toBe(1);
    });

    it('rejects an invalid report period', async () => {
      const res = await request(app)
        .get('/api/compliance/fair-housing-report')
        .query({ rentalId: rental.id, from: 'not-a-date' })
        .set('Authorization', 'Bearer ' + adminToken);
      expect(res.status).toBe(400);
    });
  });
});
