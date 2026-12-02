import { aiOrchestrationService } from './aiOrchestration.service';
import { dataIngestionService } from './dataIngestion.service';
import { prisma } from '../config/database';

interface ScreeningSignals {
  creditScore?: number;
  income?: number;
  employmentStatus?: string;
  rentalHistory?: string;
  criminalHistory?: string;
}

type ApplicationWithScreening = {
  screening?: ScreeningSignals;
  Screening?: ScreeningSignals;
};

class RiskAssessmentService {
  async getRiskAssessment(applicantId: string): Promise<any> {
    const applicantData = await dataIngestionService.getApplicantData(applicantId);
    const preprocessedData = await dataIngestionService.preprocessData(applicantData);

    const workflow = { name: 'risk-assessment' };
    const result = await aiOrchestrationService.submitWorkflow(workflow, preprocessedData);

    return result;
  }

  async assessRisk(applicationId: string): Promise<any> {
    const application = await prisma.application.findUnique({
      where: { id: applicationId },
    });

    if (!application) {
      return null;
    }

    const signals =
      (application as typeof application & ApplicationWithScreening).screening ??
      (application as typeof application & ApplicationWithScreening).Screening ??
      {};

    const score = this.scoreApplication(signals);
    const summary =
      score >= 0.7 ? 'Low risk' : score >= 0.4 ? 'Medium risk' : 'High risk';

    const assessment = await prisma.riskAssessment.create({
      data: {
        applicationId,
        score,
        details: {
          summary,
          factors: [
            'credit_score',
            'income_verification',
            'employment_history',
          ],
        },
      },
    });

    return { ...assessment, summary };
  }

  private scoreApplication(signals: ScreeningSignals): number {
    let score = 0.5;

    if (typeof signals.creditScore === 'number') {
      if (signals.creditScore >= 700) {
        score += 0.25;
      } else if (signals.creditScore < 600) {
        score -= 0.25;
      }
    }

    if (typeof signals.income === 'number') {
      if (signals.income >= 4000) {
        score += 0.1;
      } else if (signals.income < 2000) {
        score -= 0.1;
      }
    }

    if (signals.employmentStatus === 'employed') {
      score += 0.05;
    }

    if (signals.criminalHistory && signals.criminalHistory !== 'none') {
      score -= 0.2;
    }

    return Math.min(1, Math.max(0, Number(score.toFixed(2))));
  }
}

export const riskAssessmentService = new RiskAssessmentService();
