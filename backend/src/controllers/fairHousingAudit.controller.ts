import { Request, Response } from 'express';
import { fairHousingAuditService } from '../services/fairHousingAudit.service';

export class FairHousingAuditController {
  async getTrail(req: Request, res: Response) {
    try {
      const { rentalId, from, to } = req.query;
      const fromDate = from ? new Date(from as string) : undefined;
      const toDate = to ? new Date(to as string) : undefined;
      const trail = await fairHousingAuditService.getAuditTrail(rentalId as string, fromDate, toDate);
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