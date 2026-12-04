import { Request, Response } from 'express';
import { adverseActionService } from '../services/adverseAction.service';

export class AdverseActionController {
  async createPreAdverse(req: Request, res: Response) {
    try {
      const data = req.body;
      const required = ['applicationId', 'rentalId', 'screeningReportId', 'craName', 'craAddress', 'craPhone', 'freeCopyRightsUrl', 'disputeRightsUrl', 'reportCopyUrl', 'summaryOfRightsUrl'];
      for (const field of required) {
        if (!data[field]) return res.status(400).json({ success: false, message: field + ' is required' });
      }
      const notice = await adverseActionService.createPreAdverseNotice(data);
      return res.status(201).json({ success: true, data: notice });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async advanceToAdverse(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const notice = await adverseActionService.advanceToAdverseNotice(id);
      return res.json({ success: true, data: notice });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async rescind(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const notice = await adverseActionService.rescindNotice(id);
      return res.json({ success: true, data: notice });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async listForApplication(req: Request, res: Response) {
    try {
      const notices = await adverseActionService.getNoticesForApplication(req.params.applicationId);
      return res.json({ success: true, data: notices });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to list notices' });
    }
  }
}

export const adverseActionController = new AdverseActionController();