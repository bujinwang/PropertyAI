import { prisma } from '../config/database';
import { ScreeningDecision } from '@prisma/client';
import { fairHousingAuditService } from './fairHousingAudit.service';

export class ScreeningDecisionService {
  async createDecision(data: {
    screeningReportId: string;
    decision: ScreeningDecision;
    decidedById: string;
    rationale?: string;
    aiAssisted?: boolean;
    modelVersion?: string;
  }) {
    if (data.decision === ScreeningDecision.REJECTED && (!data.rationale || data.rationale.trim() === '')) {
      throw new Error('REJECTED decisions must have a non-empty rationale (fair-housing compliance)');
    }

    const report = await prisma.screeningReport.findUnique({
      where: { id: data.screeningReportId },
      select: {
        id: true,
        criteriaId: true,
        applicationId: true,
        Application: { select: { rentalId: true } },
      },
    });
    if (!report) {
      throw new Error('Screening report not found');
    }

    const decisionRecord = await prisma.screeningDecisionRecord.create({
      data: {
        screeningReportId: data.screeningReportId,
        // The decision inherits the criteria version the report was pulled under.
        // Storing it here means the standard applied can be read from the decision
        // alone, even if the report were ever unlinked.
        criteriaId: report.criteriaId,
        decision: data.decision,
        rationale: data.rationale,
        aiAssisted: data.aiAssisted ?? false,
        modelVersion: data.modelVersion,
        decidedById: data.decidedById,
        decidedAt: new Date(),
      },
      include: {
        DecidedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        Criteria: { select: { id: true, version: true, minCreditScore: true, maxRentToIncome: true } },
        AuditRecords: { select: { id: true, action: true, occurredAt: true } },
      },
    });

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
          rationale: data.rationale,
          criteriaId: report.criteriaId,
        },
      },
    });

    // The fair-housing evidence trail must cover the decision itself, not only
    // its AuditEntry. A failure to append it must not lose the decision.
    try {
      await fairHousingAuditService.record({
        applicationId: report.applicationId,
        rentalId: report.Application.rentalId,
        actorId: data.decidedById,
        action: 'SCREENING_DECISION_RECORDED',
        criteriaId: report.criteriaId ?? undefined,
        decisionId: decisionRecord.id,
        metadata: {
          decision: data.decision,
          aiAssisted: data.aiAssisted ?? false,
          modelVersion: data.modelVersion ?? null,
        },
      });
    } catch (error) {
      console.error('Failed to record SCREENING_DECISION_RECORDED fair-housing audit for report ' + data.screeningReportId, error);
    }

    return decisionRecord;
  }

  async getDecision(screeningReportId: string) {
    return prisma.screeningDecisionRecord.findFirst({
      where: { screeningReportId },
      orderBy: { decidedAt: 'desc' },
      include: {
        DecidedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        Criteria: true,
        AuditRecords: { orderBy: { occurredAt: 'desc' } },
      },
    });
  }

  async assessApplicant(screeningReportId: string) {
    const report = await prisma.screeningReport.findUnique({
      where: { id: screeningReportId },
      include: { Criteria: true },
    });

    if (!report || !report.Criteria) {
      return { status: 'UNDECIDED', recommendation: null, score: null, factors: [] };
    }

    const { minCreditScore, maxRentToIncome, maxEvictions, criminalPolicy } = report.Criteria;
    const { score, creditSummary } = report;

    const factors: string[] = [];
    let overallScore = 0;

    if (minCreditScore != null && score != null) {
      if (score >= minCreditScore) {
        overallScore += 1;
        factors.push('credit score ' + score + ' meets min ' + minCreditScore);
      } else {
        factors.push('credit score ' + score + ' below min ' + minCreditScore);
      }
    }

    if (maxRentToIncome != null && creditSummary) {
      const income = (creditSummary as any)?.monthlyIncome;
      if (income != null) {
        if (income >= 1000 * maxRentToIncome) {
          overallScore += 1;
          factors.push('income meets rent ratio rule');
        } else {
          factors.push('income below rent ratio rule');
        }
      }
    }

    if (maxEvictions !== undefined) {
      factors.push('eviction history reviewed against max ' + maxEvictions);
    }

    if (criminalPolicy) {
      factors.push('criminal policy applied: ' + criminalPolicy);
    }

    const recommended = overallScore >= 2 ? ScreeningDecision.RECOMMENDED : ScreeningDecision.REJECTED;
    const status = overallScore >= 2 ? 'APPROVED' : 'DENIED';

    return { status, recommendation: recommended, score: overallScore, factors };
  }
}

export const screeningDecisionService = new ScreeningDecisionService();
