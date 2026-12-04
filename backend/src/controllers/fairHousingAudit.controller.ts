import { Request, Response } from 'express';
import { fairHousingAuditService } from '../services/fairHousingAudit.service';

export class FairHousingAuditController {
  async getTrail(req: Request, res: Response) {
    try {
      // The route passes the rental in the path; older callers sent it as a query
      // param. Accept both so neither shape silently reads `undefined`.
      const rentalId = (req.params.rentalId || req.query.rentalId) as string | undefined;
      if (!rentalId) {
        return res.status(400).json({ success: false, message: 'rentalId is required' });
      }
      const from = req.query.from as string | undefined;
      const to = req.query.to as string | undefined;
      const fromDate = from ? new Date(from) : undefined;
      const toDate = to ? new Date(to) : undefined;
      if ((fromDate && isNaN(fromDate.getTime())) || (toDate && isNaN(toDate.getTime()))) {
        return res.status(400).json({ success: false, message: 'from and to must be valid dates' });
      }
      const trail = await fairHousingAuditService.getAuditTrail(rentalId, fromDate, toDate);
      return res.json({ success: true, data: trail });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get audit trail' });
    }
  }

  async getForApplication(req: Request, res: Response) {
    try {
      const trail = await fairHousingAuditService.getApplicationAuditTrail(req.params.applicationId);
      return res.json({ success: true, data: trail });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get audit trail' });
    }
  }
}

export const fairHousingAuditController = new FairHousingAuditController();
