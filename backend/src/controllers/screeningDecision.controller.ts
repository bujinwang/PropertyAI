import { Request, Response } from 'express';
import { screeningDecisionService } from '../services/screeningDecision.service';

export class ScreeningDecisionController {
  async create(req: Request, res: Response) {
    try {
      const { screeningReportId, decision, decidedById, rationale, aiAssisted, modelVersion } = req.body;
      if (!screeningReportId || !decision || !decidedById) {
        return res.status(400).json({ success: false, message: 'screeningReportId, decision, decidedById are required' });
      }
      const record = await screeningDecisionService.createDecision({
        screeningReportId, decision, decidedById, rationale, aiAssisted: aiAssisted ?? false, modelVersion,
      });
      return res.status(201).json({ success: true, data: record });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async get(req: Request, res: Response) {
    try {
      const record = await screeningDecisionService.getDecision(req.params.screeningReportId);
      if (!record) return res.status(404).json({ success: false, message: 'Decision record not found' });
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get decision' });
    }
  }
}

export const screeningDecisionController = new ScreeningDecisionController();