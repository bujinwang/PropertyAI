import { Request, Response } from 'express';
import { screeningCaseService, ScreeningCaseError } from '../services/screeningCase.service';
import { ScreeningDecisionError } from '../services/screeningDecision.service';

const cleanString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const parseDate = (value: unknown): Date | null | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const handleError = (res: Response, error: any, fallback: string) => {
  if (error instanceof ScreeningCaseError) {
    return res.status(error.statusCode).json({ success: false, message: error.message });
  }
  if (error instanceof ScreeningDecisionError) {
    return res.status(error.statusCode).json({ success: false, message: error.message });
  }
  console.error(fallback, error);
  return res.status(500).json({ success: false, message: fallback });
};

export class ScreeningCaseController {
  /** GET /api/screening?rentalId=... — the application queue for one rental. */
  async list(req: Request, res: Response) {
    try {
      const rentalId = cleanString(req.query.rentalId);
      if (!rentalId) {
        return res.status(400).json({ success: false, message: 'rentalId is required' });
      }
      const items = await screeningCaseService.listCases(rentalId);
      return res.json({ success: true, data: { items } });
    } catch (error: any) {
      return handleError(res, error, 'Failed to load screening cases');
    }
  }

  /** GET /api/screening/:applicationId — one case file plus the live worksheet. */
  async get(req: Request, res: Response) {
    try {
      const applicationId = cleanString(req.params.applicationId);
      if (!applicationId) {
        return res.status(400).json({ success: false, message: 'applicationId is required' });
      }
      const data = await screeningCaseService.getCase(applicationId);
      return res.json({ success: true, data });
    } catch (error: any) {
      return handleError(res, error, 'Failed to load the screening case');
    }
  }

  /**
   * POST /api/screening/:applicationId/decision
   * The report is resolved from the application in the path. A report id in the
   * body is ignored, so the tenancy check and the decision cannot point at two
   * different applicants.
   */
  async decide(req: Request, res: Response) {
    try {
      const applicationId = cleanString(req.params.applicationId);
      const decision = cleanString(req.body?.decision).toUpperCase();
      const decidedById = req.user?.id;

      if (!applicationId) {
        return res.status(400).json({ success: false, message: 'applicationId is required' });
      }
      if (!decidedById) {
        return res.status(401).json({ success: false, message: 'Authentication required' });
      }
      if (decision !== 'RECOMMENDED' && decision !== 'REJECTED') {
        return res.status(400).json({
          success: false,
          message: 'decision must be RECOMMENDED or REJECTED',
        });
      }
      if (req.body?.decidedById && req.body.decidedById !== decidedById) {
        return res.status(400).json({
          success: false,
          message: 'decidedById cannot be attributed to another user',
        });
      }
      if (req.body?.rationale !== undefined && typeof req.body.rationale !== 'string') {
        return res.status(400).json({ success: false, message: 'rationale must be a string' });
      }
      if (
        req.body?.individualizedAssessment !== undefined &&
        typeof req.body.individualizedAssessment !== 'string'
      ) {
        return res.status(400).json({
          success: false,
          message: 'individualizedAssessment must be a string',
        });
      }

      const record = await screeningCaseService.decideForApplication(
        applicationId,
        {
          decision,
          rationale: req.body?.rationale,
          individualizedAssessment: req.body?.individualizedAssessment,
          aiAssisted: req.body?.aiAssisted === true,
          modelVersion:
            typeof req.body?.modelVersion === 'string' ? req.body.modelVersion : undefined,
        },
        decidedById
      );

      // The decision is already immutable at this point. A failure to re-read the
      // case file must not return 500 and invite a retry, which would 409 as a
      // duplicate decision. The record is the response; the case is a convenience.
      let caseFile: Awaited<ReturnType<typeof screeningCaseService.getCase>> | null = null;
      try {
        caseFile = await screeningCaseService.getCase(applicationId);
      } catch (caseError) {
        console.error('Decision recorded but the case file could not be reloaded:', caseError);
      }
      return res.status(201).json({ success: true, data: { decision: record, case: caseFile } });
    } catch (error: any) {
      return handleError(res, error, 'Failed to record the screening decision');
    }
  }

  /**
   * POST /api/screening/:applicationId/decision/review
   * A denial needs a second operator's sign-off before any adverse-action
   * notice. The reviewer comes from the session; the decision-maker is refused
   * by the service.
   */
  async review(req: Request, res: Response) {
    try {
      const applicationId = cleanString(req.params.applicationId);
      const reviewerId = req.user?.id;
      if (!applicationId) {
        return res.status(400).json({ success: false, message: 'applicationId is required' });
      }
      if (!reviewerId) {
        return res.status(401).json({ success: false, message: 'Authentication required' });
      }
      if (req.body?.reviewedById && req.body.reviewedById !== reviewerId) {
        return res.status(400).json({
          success: false,
          message: 'reviewedById cannot be attributed to another user',
        });
      }
      if (req.body?.reviewNote !== undefined && typeof req.body.reviewNote !== 'string') {
        return res.status(400).json({ success: false, message: 'reviewNote must be a string' });
      }

      const decision = await screeningCaseService.reviewForApplication(
        applicationId,
        reviewerId,
        req.body?.reviewNote
      );

      let caseFile: Awaited<ReturnType<typeof screeningCaseService.getCase>> | null = null;
      try {
        caseFile = await screeningCaseService.getCase(applicationId);
      } catch (caseError) {
        console.error('Review recorded but the case file could not be reloaded:', caseError);
      }
      return res.json({ success: true, data: { decision, case: caseFile } });
    } catch (error: any) {
      return handleError(res, error, 'Failed to record the screening review');
    }
  }

  /** GET /api/compliance/fair-housing-report?rentalId=&from=&to= */
  async fairHousingReport(req: Request, res: Response) {
    try {
      const rentalId = cleanString(req.query.rentalId);
      if (!rentalId) {
        return res.status(400).json({ success: false, message: 'rentalId is required' });
      }
      const from = parseDate(req.query.from);
      const to = parseDate(req.query.to);
      if (from === null || to === null) {
        return res.status(400).json({
          success: false,
          message: 'from and to must be valid ISO dates when provided',
        });
      }
      if (from && to && from.getTime() > to.getTime()) {
        return res.status(400).json({ success: false, message: 'from must not be after to' });
      }

      const data = await screeningCaseService.getFairHousingReport(rentalId, from, to);
      return res.json({ success: true, data });
    } catch (error: any) {
      return handleError(res, error, 'Failed to build the fair-housing report');
    }
  }
}

export const screeningCaseController = new ScreeningCaseController();
