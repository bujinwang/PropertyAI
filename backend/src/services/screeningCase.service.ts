import { prisma } from '../config/database';
import {
  MINIMUM_FAIR_HOUSING_COHORT,
  SCREENING_EVALUATION_VERSION,
  type ScreeningEvaluation,
} from './screeningEvaluation.service';
import { screeningDecisionService } from './screeningDecision.service';

/**
 * Application-scoped screening case file and the aggregate fair-housing report.
 *
 * The aggregate is intentionally NOT a disparate-impact calculation. The
 * platform does not collect protected-class data and must not infer it from
 * names, addresses, language, or anything else. What it can do is show how the
 * written criteria were actually applied: which rules failed, how often a
 * failure was followed by a denial, and whether denied applicants received the
 * FCRA notices the workflow requires. That is the audit hook; a lawyer or a
 * statistical consultant supplies the protected-class analysis, if any.
 */

export class ScreeningCaseError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ScreeningCaseError';
    this.statusCode = statusCode;
  }
}

const isRecord = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asArray = (value: unknown): any[] => (Array.isArray(value) ? value : []);

const decisionLabel = (decision: string): string =>
  decision === 'RECOMMENDED' ? 'Approved' : decision === 'REJECTED' ? 'Denied' : decision;

const safeRate = (numerator: number, denominator: number): number | null =>
  denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 1000;

export class ScreeningCaseService {
  /** Application queue for one rental. */
  async listCases(rentalId: string) {
    const applications = await prisma.application.findMany({
      where: { rentalId },
      orderBy: [{ appliedDate: 'desc' }, { createdAt: 'desc' }],
      include: {
        User: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        ScreeningCriteria: { select: { id: true, version: true, isActive: true } },
        ScreeningReport: {
          select: {
            id: true,
            provider: true,
            score: true,
            createdAt: true,
            Criteria: { select: { id: true, version: true } },
            DecisionRecord: {
              select: {
                id: true,
                decision: true,
                decidedAt: true,
                reasonCodes: true,
                evaluationVersion: true,
                decidedById: true,
                reviewedById: true,
                reviewedAt: true,
              },
            },
            AdverseActionNotices: {
              select: {
                id: true,
                stage: true,
                occurredAt: true,
                disputeDeadlineAt: true,
                reasonCodes: true,
              },
              orderBy: { occurredAt: 'desc' },
            },
          },
        },
      },
    });

    return applications.map((application) => {
      const report = application.ScreeningReport;
      return {
        id: application.id,
        status: application.status,
        appliedDate: application.appliedDate,
        applicant: {
          id: application.User.id,
          name: [application.User.firstName, application.User.lastName].filter(Boolean).join(' ') || application.User.email,
          email: application.User.email,
        },
        criteria: application.ScreeningCriteria
          ? {
              id: application.ScreeningCriteria.id,
              version: application.ScreeningCriteria.version,
              isActive: application.ScreeningCriteria.isActive,
            }
          : null,
        report: report
          ? {
              id: report.id,
              provider: report.provider,
              score: report.score,
              createdAt: report.createdAt,
              criteriaVersion: report.Criteria?.version ?? null,
            }
          : null,
        decision: report?.DecisionRecord
          ? {
              id: report.DecisionRecord.id,
              decision: report.DecisionRecord.decision,
              label: decisionLabel(report.DecisionRecord.decision),
              decidedAt: report.DecisionRecord.decidedAt,
              reasonCodes: report.DecisionRecord.reasonCodes,
              evaluationVersion: report.DecisionRecord.evaluationVersion,
              reviewedById: report.DecisionRecord.reviewedById,
              reviewedAt: report.DecisionRecord.reviewedAt,
              reviewed: Boolean(report.DecisionRecord.reviewedById && report.DecisionRecord.reviewedAt),
            }
          : null,
        notices: report?.AdverseActionNotices ?? [],
        canDecide: Boolean(report && !report.DecisionRecord),
        canReview: Boolean(
          report?.DecisionRecord &&
            report.DecisionRecord.decision === 'REJECTED' &&
            !report.DecisionRecord.reviewedById &&
            !report.DecisionRecord.reviewedAt
        ),
      };
    });
  }

  /** Full case file for one application, including the live worksheet. */
  async getCase(applicationId: string) {
    const application = await prisma.application.findUnique({
      where: { id: applicationId },
      include: {
        User: { select: { id: true, firstName: true, lastName: true, email: true } },
        Rental: { select: { id: true, title: true, address: true, city: true, state: true, rent: true } },
        ScreeningCriteria: true,
        ScreeningReport: {
          include: {
            Criteria: true,
            // Consent is evidence that authorization existed; the IP address is
            // not needed to decide the case and is not shown to the operator.
            Consent: { select: { id: true, type: true, agreedAt: true } },
            DecisionRecord: {
              include: {
                DecidedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
                ReviewedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
              },
            },
            AdverseActionNotices: { orderBy: { occurredAt: 'desc' } },
          },
        },
      },
    });

    if (!application) {
      throw new ScreeningCaseError(404, 'Application not found');
    }

    const report = application.ScreeningReport;
    let evaluation: ScreeningEvaluation | null = null;
    let evaluationIssue: string | null = null;

    if (report) {
      if (!report.Criteria) {
        evaluationIssue =
          'This screening report is not attached to a written criteria version, so there is no standard to evaluate.';
      } else {
        evaluation = (await screeningDecisionService.evaluateApplication(applicationId))?.evaluation ?? null;
      }
    }

    return {
      application: {
        id: application.id,
        status: application.status,
        appliedDate: application.appliedDate,
        notes: application.notes,
        applicant: {
          id: application.User.id,
          name:
            [application.User.firstName, application.User.lastName].filter(Boolean).join(' ') ||
            application.User.email,
          email: application.User.email,
        },
        rental: application.Rental,
      },
      pinnedCriteria: application.ScreeningCriteria,
      report: report
        ? {
            id: report.id,
            provider: report.provider,
            permissiblePurpose: report.permissiblePurpose,
            score: report.score,
            scoreFactors: report.scoreFactors,
            creditSummary: report.creditSummary,
            criminalRecords: report.criminalRecords,
            evictionRecords: report.evictionRecords,
            rawReportUrl: report.rawReportUrl,
            createdAt: report.createdAt,
            criteria: report.Criteria,
            consent: report.Consent,
          }
        : null,
      decision: report?.DecisionRecord
        ? {
            ...report.DecisionRecord,
            label: decisionLabel(report.DecisionRecord.decision),
          }
        : null,
      notices: report?.AdverseActionNotices ?? [],
      evaluation,
      evaluationIssue,
      evaluationVersion: SCREENING_EVALUATION_VERSION,
    };
  }

  /**
   * Resolve the report for an application, then record the human decision.
   * The report must belong to the application named in the path; a body-supplied
   * report id never moves the tenancy check to another applicant's case.
   */
  async decideForApplication(
    applicationId: string,
    data: {
      decision: 'RECOMMENDED' | 'REJECTED';
      rationale?: string;
      individualizedAssessment?: string;
      aiAssisted?: boolean;
      modelVersion?: string;
    },
    decidedById: string
  ) {
    const application = await prisma.application.findUnique({
      where: { id: applicationId },
      select: { id: true, ScreeningReport: { select: { id: true } } },
    });
    if (!application) throw new ScreeningCaseError(404, 'Application not found');
    if (!application.ScreeningReport) {
      throw new ScreeningCaseError(
        409,
        'This application has no screening report. Record a screening report before deciding.'
      );
    }

    const record = await screeningDecisionService.createDecision({
      screeningReportId: application.ScreeningReport.id,
      decision: data.decision,
      decidedById,
      rationale: data.rationale,
      individualizedAssessment: data.individualizedAssessment,
      aiAssisted: data.aiAssisted,
      modelVersion: data.modelVersion,
    });

    return record;
  }

  /**
   * Second-person review of a denial, keyed by application so the path cannot
   * point at a report belonging to another applicant.
   */
  async reviewForApplication(applicationId: string, reviewerId: string, note?: string) {
    return screeningDecisionService.reviewDecision(applicationId, reviewerId, note);
  }

  /**
   * Aggregate report over decisions recorded in a period. Reads the stored
   * evaluation snapshots — not today's rules — so the report describes what
   * decision-makers actually saw.
   */
  async getFairHousingReport(rentalId: string, from?: Date, to?: Date) {
    const decisionWhere: any = {
      ScreeningReport: { Application: { rentalId } },
    };
    if (from || to) {
      decisionWhere.decidedAt = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      };
    }

    const decisions = await prisma.screeningDecisionRecord.findMany({
      where: decisionWhere,
      orderBy: { decidedAt: 'asc' },
      include: {
        Criteria: { select: { id: true, version: true } },
        ScreeningReport: {
          select: {
            id: true,
            applicationId: true,
            score: true,
            createdAt: true,
            Application: { select: { id: true, status: true } },
            AdverseActionNotices: {
              select: {
                id: true,
                stage: true,
                occurredAt: true,
                disputeDeadlineAt: true,
                reasonCodes: true,
              },
            },
          },
        },
      },
    });

    const dateFilter: any = {};
    if (from) dateFilter.gte = from;
    if (to) dateFilter.lte = to;

    const [applicationCount, reportCount, notices] = await Promise.all([
      prisma.application.count({
        where: {
          rentalId,
          ...(from || to ? { appliedDate: dateFilter } : {}),
        },
      }),
      prisma.screeningReport.count({
        where: {
          Application: { rentalId },
          ...(from || to ? { createdAt: dateFilter } : {}),
        },
      }),
      prisma.adverseActionNotice.findMany({
        where: {
          OR: [{ rentalId }, { Application: { rentalId } }],
          ...(from || to ? { occurredAt: dateFilter } : {}),
        },
        select: { id: true, stage: true, occurredAt: true, reasonCodes: true },
      }),
    ]);

    const approved = decisions.filter((decision) => decision.decision === 'RECOMMENDED').length;
    const denied = decisions.filter((decision) => decision.decision === 'REJECTED').length;

    const criteriaMap = new Map<
      string,
      { criteriaId: string | null; version: number | null; decisions: number; approved: number; denied: number }
    >();
    const factorMap = new Map<
      string,
      {
        code: string;
        label: string;
        evaluated: number;
        passed: number;
        failed: number;
        review: number;
        unknown: number;
        deniedAfterFail: number;
        deniedAfterReview: number;
      }
    >();
    const reasonMap = new Map<
      string,
      { code: string; label: string; decisions: number; denials: number }
    >();

    let decisionsWithoutEvaluation = 0;
    let deniedWithoutPreAdverseNotice = 0;
    let deniedWithoutFinalNotice = 0;
    let deniedWithOpenDisputeWindow = 0;

    for (const decision of decisions) {
      const criteriaKey = decision.criteriaId ?? 'none';
      const criteriaRow = criteriaMap.get(criteriaKey) ?? {
        criteriaId: decision.criteriaId,
        version: decision.Criteria?.version ?? null,
        decisions: 0,
        approved: 0,
        denied: 0,
      };
      criteriaRow.decisions += 1;
      if (decision.decision === 'RECOMMENDED') criteriaRow.approved += 1;
      if (decision.decision === 'REJECTED') criteriaRow.denied += 1;
      criteriaMap.set(criteriaKey, criteriaRow);

      const evaluation = isRecord(decision.evaluation)
        ? (decision.evaluation as Record<string, any>)
        : null;
      if (!evaluation || !Array.isArray(evaluation.factors)) {
        decisionsWithoutEvaluation += 1;
      } else {
        for (const rawFactor of asArray(evaluation.factors)) {
          if (!isRecord(rawFactor) || typeof rawFactor.code !== 'string') continue;
          const status = String(rawFactor.status ?? 'UNKNOWN');
          if (!['PASS', 'FAIL', 'REVIEW', 'UNKNOWN'].includes(status)) continue;

          const row = factorMap.get(rawFactor.code) ?? {
            code: rawFactor.code,
            label: typeof rawFactor.label === 'string' ? rawFactor.label : rawFactor.code,
            evaluated: 0,
            passed: 0,
            failed: 0,
            review: 0,
            unknown: 0,
            deniedAfterFail: 0,
            deniedAfterReview: 0,
          };
          row.evaluated += 1;
          if (status === 'PASS') row.passed += 1;
          if (status === 'FAIL') {
            row.failed += 1;
            if (decision.decision === 'REJECTED') row.deniedAfterFail += 1;
          }
          if (status === 'REVIEW') {
            row.review += 1;
            if (decision.decision === 'REJECTED') row.deniedAfterReview += 1;
          }
          if (status === 'UNKNOWN') row.unknown += 1;
          factorMap.set(rawFactor.code, row);
        }
      }

      for (const code of decision.reasonCodes) {
        const row = reasonMap.get(code) ?? {
          code,
          label: code,
          decisions: 0,
          denials: 0,
        };
        row.decisions += 1;
        if (decision.decision === 'REJECTED') row.denials += 1;
        reasonMap.set(code, row);
      }

      if (decision.decision === 'REJECTED') {
        const noticesForReport = decision.ScreeningReport.AdverseActionNotices;
        // A final notice alone does not prove the applicant ever received the
        // pre-adverse notice the FCRA requires, so look for the stage itself
        // rather than treating any row as evidence that the step happened.
        const hasPreAdverse = noticesForReport.some(
          (notice) => notice.stage === 'PRE_ADVERSE'
        );
        if (!hasPreAdverse) {
          deniedWithoutPreAdverseNotice += 1;
        }

        const hasFinal = noticesForReport.some(
          (notice) => notice.stage === 'ADVERSE' || notice.stage === 'RESCINDED'
        );
        if (!hasFinal) {
          // A pre-adverse notice only keeps the dispute window open until its
          // deadline. Counting a stale PRE_ADVERSE row as "still open" would
          // tell the operator to wait when the window has already elapsed.
          const hasOpenPreAdverse = noticesForReport.some(
            (notice) =>
              notice.stage === 'PRE_ADVERSE' &&
              notice.disputeDeadlineAt !== null &&
              notice.disputeDeadlineAt.getTime() > Date.now()
          );
          if (hasOpenPreAdverse) deniedWithOpenDisputeWindow += 1;
          else deniedWithoutFinalNotice += 1;
        }
      }
    }

    // Fill reason labels from evaluation snapshots where possible.
    for (const decision of decisions) {
      const evaluation = isRecord(decision.evaluation)
        ? (decision.evaluation as Record<string, any>)
        : null;
      for (const reason of asArray(evaluation?.adverseReasons)) {
        if (!isRecord(reason) || typeof reason.code !== 'string') continue;
        const row = reasonMap.get(reason.code);
        if (row && typeof reason.label === 'string') row.label = reason.label;
      }
    }

    const byCriteria = Array.from(criteriaMap.values()).map((row) => ({
      ...row,
      denialRate: safeRate(row.denied, row.decisions),
    }));

    const byFactor = Array.from(factorMap.values()).map((row) => ({
      ...row,
      failureRate: safeRate(row.failed, row.evaluated),
      denialRateAfterFail: safeRate(row.deniedAfterFail, row.failed),
      denialRateAfterReview: safeRate(row.deniedAfterReview, row.review),
    }));

    const byReason = Array.from(reasonMap.values())
      .map((row) => ({
        ...row,
        shareOfDenials: safeRate(row.denials, denied),
      }))
      .sort((a, b) => b.denials - a.denials || a.code.localeCompare(b.code));

    const warnings: string[] = [
      'This report does not collect or infer protected-class data. It cannot establish disparate impact and is not a legal conclusion. It shows how the written criteria were applied and where an adverse decision lacks the FCRA follow-through the workflow requires.',
    ];
    if (decisions.length < MINIMUM_FAIR_HOUSING_COHORT) {
      warnings.push(
        'Only ' +
          decisions.length +
          ' decision(s) fall in this period. Below ' +
          MINIMUM_FAIR_HOUSING_COHORT +
          ', rates are unstable and should not be compared.'
      );
    }
    if (decisionsWithoutEvaluation > 0) {
      warnings.push(
        decisionsWithoutEvaluation +
          ' decision(s) predate the evaluation snapshot and are counted in totals but not in the factor breakdown.'
      );
    }
    if (deniedWithoutPreAdverseNotice > 0) {
      warnings.push(
        deniedWithoutPreAdverseNotice +
          ' denied application(s) have no pre-adverse notice on file. FCRA §615(a) requires one before the adverse action.'
      );
    }
    if (deniedWithOpenDisputeWindow > 0) {
      warnings.push(
        deniedWithOpenDisputeWindow +
          ' denied application(s) have a pre-adverse notice still inside its dispute window.'
      );
    }
    if (deniedWithoutFinalNotice > 0) {
      warnings.push(
        deniedWithoutFinalNotice +
          ' denied application(s) have neither a final adverse notice nor a rescission on file.'
      );
    }

    return {
      rentalId,
      generatedAt: new Date().toISOString(),
      period: {
        from: from ? from.toISOString() : null,
        to: to ? to.toISOString() : null,
      },
      methodology: {
        evaluationVersion: SCREENING_EVALUATION_VERSION,
        minimumCohort: MINIMUM_FAIR_HOUSING_COHORT,
        protectedClassData: 'NOT_COLLECTED',
        note:
          'Decision records store the worksheet the human saw. The aggregate describes rule application, not protected-class outcomes.',
      },
      totals: {
        applications: applicationCount,
        screeningReports: reportCount,
        decisions: decisions.length,
        approved,
        denied,
        denialRate: safeRate(denied, decisions.length),
        decisionsWithoutEvaluation,
        preAdverseNotices: notices.filter((notice) => notice.stage === 'PRE_ADVERSE').length,
        adverseNotices: notices.filter((notice) => notice.stage === 'ADVERSE').length,
        rescindedNotices: notices.filter((notice) => notice.stage === 'RESCINDED').length,
        deniedWithoutPreAdverseNotice,
        deniedWithOpenDisputeWindow,
        deniedWithoutFinalNotice,
      },
      byCriteria,
      byFactor,
      byReason,
      warnings,
    };
  }
}

export const screeningCaseService = new ScreeningCaseService();
