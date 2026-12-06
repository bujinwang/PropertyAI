import { Request, Response } from 'express';
import { screeningDecisionService } from '../services/screeningDecision.service';

export class ScreeningDecisionController {
  async create(req: Request, res: Response) {
    try {
      const {
        screeningReportId,
        decision,
        rationale,
        individualizedAssessment,
        aiAssisted,
        modelVersion,
      } = req.body;
      // The decider is the authenticated caller. Accepting decidedById from the
      // body let one user file a screening decision under another's name — the
      // single most damaging thing to get wrong in an FCRA record.
      const decidedById = req.user?.id;
      if (!screeningReportId || !decision || !decidedById) {
        return res.status(400).json({ success: false, message: 'screeningReportId and decision are required' });
      }
      if (req.body.decidedById && req.body.decidedById !== decidedById) {
        return res.status(400).json({ success: false, message: 'decidedById cannot be attributed to another user' });
      }
      const record = await screeningDecisionService.createDecision({
        screeningReportId,
        decision,
        decidedById,
        rationale,
        individualizedAssessment,
        aiAssisted: aiAssisted ?? false,
        modelVersion,
      });
      return res.status(201).json({ success: true, data: record });
    } catch (error: any) {
      // createDecision distinguishes a missing report (404) and a guardrail
      // refusal (409) from a malformed request (400). Flattening every failure
      // to 400 made a duplicate decision look like bad input.
      const statusCode = typeof error?.statusCode === 'number' ? error.statusCode : 400;
      return res.status(statusCode).json({ success: false, message: error.message });
    }
  }

  async get(req: Request, res: Response) {
    try {
      const record = await screeningDecisionService.getDecision(req.params.screeningReportId);
      if (!record) return res.status(404).json({ success: false, message: 'Decision record not found' });
      return res.json({ success: true, data: record });
    } catch {
      return res.status(500).json({ success: false, message: 'Failed to get decision' });
    }
  }
}

export const screeningDecisionController = new ScreeningDecisionController();
