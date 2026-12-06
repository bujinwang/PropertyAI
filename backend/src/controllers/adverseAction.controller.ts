import { Request, Response } from 'express';
import { AdverseActionError, adverseActionService } from '../services/adverseAction.service';

/** Map a service failure onto its HTTP status (unknown errors stay 400). */
function errorStatus(error: unknown): number {
  return error instanceof AdverseActionError ? error.statusCode : 400;
}

export class AdverseActionController {
  async createPreAdverse(req: Request, res: Response) {
    try {
      const data = req.body;
      const required = ['applicationId', 'rentalId', 'screeningReportId', 'craName', 'craAddress', 'craPhone', 'freeCopyRightsUrl', 'disputeRightsUrl', 'reportCopyUrl', 'summaryOfRightsUrl'];
      for (const field of required) {
        if (!data[field]) return res.status(400).json({ success: false, message: field + ' is required' });
      }
      // The issuer is the session user, never a body field; the notice trail
      // must record who actually sent it.
      const notice = await adverseActionService.createPreAdverseNotice({
        ...data,
        actorId: req.user?.id,
      });
      return res.status(201).json({ success: true, data: notice });
    } catch (error: any) {
      return res.status(errorStatus(error)).json({ success: false, message: error.message });
    }
  }

  async advanceToAdverse(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const notice = await adverseActionService.advanceToAdverseNotice(id, req.user?.id);
      return res.json({ success: true, data: notice });
    } catch (error: any) {
      return res.status(errorStatus(error)).json({ success: false, message: error.message });
    }
  }

  async rescind(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const notice = await adverseActionService.rescindNotice(id, req.body?.reason, req.user?.id);
      return res.json({ success: true, data: notice });
    } catch (error: any) {
      return res.status(errorStatus(error)).json({ success: false, message: error.message });
    }
  }

  async listForApplication(req: Request, res: Response) {
    try {
      const notices = await adverseActionService.getNoticesForApplication(req.params.applicationId);
      return res.json({ success: true, data: notices });
    } catch (error) {
      // Generic message on purpose: the failure may name a record the caller is
      // not entitled to see. The trace goes to the server log, not the client.
      console.error('Failed to list adverse-action notices:', error);
      return res.status(500).json({ success: false, message: 'Failed to list notices' });
    }
  }
}

export const adverseActionController = new AdverseActionController();
