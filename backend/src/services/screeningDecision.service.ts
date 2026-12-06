import { Prisma, ScreeningDecision } from '@prisma/client';
import { prisma } from '../config/database';
import { fairHousingAuditService } from './fairHousingAudit.service';
import {
  evaluateScreeningReport,
  type ScreeningEvaluation,
} from './screeningEvaluation.service';

/**
 * Error carrying the HTTP status the controller should surface. A missing
 * report is 404; a decision that contradicts the written criteria or the
 * worksheet is a 409, not a malformed request.
 */
export class ScreeningDecisionError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ScreeningDecisionError';
    this.statusCode = statusCode;
  }
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

export class ScreeningDecisionService {
  /**
   * Record the human decision for a screening report.
   *
   * The evaluation snapshot is produced here, from the report and the criteria
   * version the report was pulled under — not accepted from the client. That
   * keeps the evidence trail independent of whatever the caller claims to have
   * seen, and means a later rule change cannot rewrite the basis of an old
   * decision.
   */
  async createDecision(data: {
    screeningReportId: string;
    decision: ScreeningDecision;
    decidedById: string;
    rationale?: string;
    individualizedAssessment?: string;
    aiAssisted?: boolean;
    modelVersion?: string;
  }) {
    const report = await prisma.screeningReport.findUnique({
      where: { id: data.screeningReportId },
      include: {
        Criteria: true,
        Application: {
          select: {
            id: true,
            rentalId: true,
            screeningCriteriaId: true,
            Rental: { select: { id: true, title: true, rent: true } },
          },
        },
      },
    });
    if (!report) {
      throw new ScreeningDecisionError(404, 'Screening report not found');
    }
    if (!report.Criteria) {
      throw new ScreeningDecisionError(
        409,
        'This screening report is not attached to a written criteria version, so it cannot support a decision.'
      );
    }
    if (
      report.Application.screeningCriteriaId &&
      report.Application.screeningCriteriaId !== report.Criteria.id
    ) {
      throw new ScreeningDecisionError(
        409,
        'The application was filed under a different criteria version than the screening report. Resolve the mismatch before deciding.'
      );
    }

    const evaluation = evaluateScreeningReport({
      score: report.score,
      creditSummary: report.creditSummary,
      criminalRecords: report.criminalRecords,
      evictionRecords: report.evictionRecords,
      criteria: report.Criteria,
      rent: report.Application.Rental?.rent ?? null,
    });

    if (evaluation.recommendation === 'NO_WRITTEN_CRITERIA') {
      throw new ScreeningDecisionError(
        409,
        'The criteria version attached to this report contains no written standard. Publish thresholds before deciding.'
      );
    }

    const rationale = nonEmpty(data.rationale);
    const individualizedAssessment = nonEmpty(data.individualizedAssessment);

    if (data.decision === ScreeningDecision.REJECTED) {
      if (!rationale) {
        throw new ScreeningDecisionError(
          400,
          'REJECTED decisions must have a non-empty rationale (fair-housing compliance)'
        );
      }
      if (evaluation.adverseReasons.length === 0) {
        throw new ScreeningDecisionError(
          409,
          'A denial must cite at least one published criterion that was not met or flagged for individual review.'
        );
      }
      if (evaluation.criminalHistoryPresent && !individualizedAssessment) {
        throw new ScreeningDecisionError(
          409,
          'The report contains criminal history. HUD guidance requires a recorded individualized assessment before an adverse decision.'
        );
      }
    }

    if (
      data.decision === ScreeningDecision.RECOMMENDED &&
      evaluation.recommendation === 'MANUAL_REVIEW' &&
      !rationale
    ) {
      throw new ScreeningDecisionError(
        400,
        'Approving an application that the worksheet flagged for manual review requires a rationale.'
      );
    }

    let decisionRecord;
    try {
      decisionRecord = await prisma.screeningDecisionRecord.create({
        data: {
          screeningReportId: data.screeningReportId,
          // The decision inherits the criteria version the report was pulled
          // under. Storing it here means the standard applied can be read from
          // the decision alone, even if the report were ever unlinked.
          criteriaId: report.Criteria.id,
          decision: data.decision,
          rationale,
          individualizedAssessment,
          aiAssisted: data.aiAssisted ?? false,
          modelVersion: data.modelVersion,
          decidedById: data.decidedById,
          decidedAt: new Date(),
          evaluationVersion: evaluation.version,
          evaluation: evaluation as unknown as Prisma.InputJsonValue,
          reasonCodes: evaluation.adverseReasons.map((reason) => reason.code),
        },
        include: {
          DecidedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
          Criteria: { select: { id: true, version: true, minCreditScore: true, maxRentToIncome: true } },
          AuditRecords: { select: { id: true, action: true, occurredAt: true } },
        },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ScreeningDecisionError(
          409,
          'A decision is already recorded for this screening report. Decision records are immutable.'
        );
      }
      throw error;
    }

    // The decision record is the legal artifact. An evidence-trail write that
    // fails must be logged, never turned into a 500 that invites a retry the
    // immutable record would then reject as a duplicate.
    try {
      await prisma.auditEntry.create({
        data: {
          action: 'SCREENING_DECISION_' + data.decision,
          actionType: 'SCREENING_DECISION',
          // The report id is the correlation key for the whole chain: report ->
          // decision -> adverse-action notice. `GET /api/audit/correlation/:id`
          // returns it in order.
          correlationId: data.screeningReportId,
          entityType: 'ScreeningReport',
          entityId: data.screeningReportId,
          entitySubType: 'ScreeningDecisionRecord',
          complianceType: 'FAIR_HOUSING',
          severity: 'INFO',
          ipAddress: '',
          userAgent: '',
          details: {
            decisionId: decisionRecord.id,
            decision: data.decision,
            rationale,
            criteriaId: report.Criteria.id,
            criteriaVersion: report.Criteria.version,
            evaluationVersion: evaluation.version,
            recommendation: evaluation.recommendation,
            reasonCodes: decisionRecord.reasonCodes,
            individualizedAssessmentRequired: evaluation.criminalHistoryPresent,
          },
        },
      });
    } catch (error) {
      console.error(
        'Failed to record SCREENING_DECISION audit entry for report ' + data.screeningReportId,
        error
      );
    }

    // The fair-housing evidence trail must cover the decision itself, not only
    // its AuditEntry. A failure to append it must not lose the decision.
    try {
      await fairHousingAuditService.record({
        applicationId: report.applicationId,
        rentalId: report.Application.rentalId,
        actorId: data.decidedById,
        action: 'SCREENING_DECISION_RECORDED',
        criteriaId: report.Criteria.id,
        decisionId: decisionRecord.id,
        metadata: {
          decision: data.decision,
          aiAssisted: data.aiAssisted ?? false,
          modelVersion: data.modelVersion ?? null,
          criteriaVersion: report.Criteria.version,
          evaluationVersion: evaluation.version,
          recommendation: evaluation.recommendation,
          reasonCodes: decisionRecord.reasonCodes,
        },
      });
    } catch (error) {
      console.error(
        'Failed to record SCREENING_DECISION_RECORDED fair-housing audit for report ' +
          data.screeningReportId,
        error
      );
    }

    return decisionRecord;
  }

  /**
   * Second-person review of a denial. A rejection may not be turned into an
   * adverse-action notice until someone other than the decision-maker has
   * reviewed and signed off on it. The decision record itself stays immutable
   * in every other respect; only the review columns are appended.
   */
  async reviewDecision(applicationId: string, reviewerId: string, note?: string) {
    const application = await prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        id: true,
        rentalId: true,
        ScreeningReport: {
          select: {
            id: true,
            DecisionRecord: {
              select: {
                id: true,
                decision: true,
                decidedById: true,
                reviewedById: true,
                reviewedAt: true,
                reasonCodes: true,
              },
            },
          },
        },
      },
    });
    if (!application) {
      throw new ScreeningDecisionError(404, 'Application not found');
    }
    const report = application.ScreeningReport;
    if (!report) {
      throw new ScreeningDecisionError(404, 'This application has no screening report to review.');
    }
    const decision = report.DecisionRecord;
    if (!decision) {
      throw new ScreeningDecisionError(404, 'This application has no recorded decision to review.');
    }
    if (decision.decision !== ScreeningDecision.REJECTED) {
      throw new ScreeningDecisionError(409, 'Only a denial requires a second-person review.');
    }
    if (decision.reviewedById || decision.reviewedAt) {
      throw new ScreeningDecisionError(409, 'This denial has already been reviewed.');
    }
    if (decision.decidedById === reviewerId) {
      throw new ScreeningDecisionError(
        403,
        'A denial must be reviewed by a different operator than the one who made the decision.'
      );
    }

    const reviewedAt = new Date();
    const reviewNote = nonEmpty(note);
    const updated = await prisma.screeningDecisionRecord.update({
      where: { id: decision.id },
      data: { reviewedById: reviewerId, reviewedAt, reviewNote },
      include: {
        DecidedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        ReviewedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        Criteria: { select: { id: true, version: true } },
      },
    });

    try {
      await prisma.auditEntry.create({
        data: {
          action: 'SCREENING_DECISION_REVIEWED',
          actionType: 'SCREENING_DECISION_REVIEW',
          correlationId: report.id,
          entityType: 'ScreeningReport',
          entityId: report.id,
          entitySubType: 'ScreeningDecisionRecord',
          complianceType: 'FAIR_HOUSING',
          severity: 'INFO',
          userId: reviewerId,
          ipAddress: '',
          userAgent: '',
          details: {
            decisionId: decision.id,
            applicationId,
            rentalId: application.rentalId,
            decision: decision.decision,
            decidedById: decision.decidedById,
            reviewedById: reviewerId,
            reviewNote: reviewNote ?? null,
            reviewedAt: reviewedAt.toISOString(),
            reasonCodes: decision.reasonCodes,
          },
        },
      });
    } catch (error) {
      console.error('Failed to record SCREENING_DECISION_REVIEWED audit entry for report ' + report.id, error);
    }
    try {
      await fairHousingAuditService.record({
        applicationId,
        rentalId: application.rentalId,
        actorId: reviewerId,
        action: 'SCREENING_DECISION_REVIEWED',
        decisionId: decision.id,
        metadata: {
          decision: decision.decision,
          decidedById: decision.decidedById,
          reviewedById: reviewerId,
          reviewNote: reviewNote ?? null,
        },
      });
    } catch (error) {
      console.error('Failed to record SCREENING_DECISION_REVIEWED fair-housing audit for report ' + report.id, error);
    }

    return updated;
  }

  async getDecision(screeningReportId: string) {
    return prisma.screeningDecisionRecord.findFirst({
      where: { screeningReportId },
      orderBy: { decidedAt: 'desc' },
      include: {
        DecidedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        ReviewedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        Criteria: true,
        AuditRecords: { orderBy: { occurredAt: 'desc' } },
      },
    });
  }

  /**
   * Build the worksheet for an application without recording anything. Returns
   * null when the application has no screening report yet.
   */
  async evaluateApplication(applicationId: string): Promise<{
    reportId: string;
    evaluation: ScreeningEvaluation;
    decision: any;
  } | null> {
    const report = await prisma.screeningReport.findUnique({
      where: { applicationId },
      include: {
        Criteria: true,
        DecisionRecord: true,
        Application: {
          select: { id: true, rentalId: true, Rental: { select: { rent: true } } },
        },
      },
    });
    if (!report) return null;

    if (!report.Criteria) {
      throw new ScreeningDecisionError(
        409,
        'This screening report is not attached to a written criteria version, so it cannot be evaluated.'
      );
    }

    const evaluation = evaluateScreeningReport({
      score: report.score,
      creditSummary: report.creditSummary,
      criminalRecords: report.criminalRecords,
      evictionRecords: report.evictionRecords,
      criteria: report.Criteria,
      rent: report.Application.Rental?.rent ?? null,
    });

    return { reportId: report.id, evaluation, decision: report.DecisionRecord };
  }
}

export const screeningDecisionService = new ScreeningDecisionService();
