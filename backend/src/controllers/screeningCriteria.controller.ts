import { Request, Response } from 'express';
import { screeningCriteriaService } from '../services/screeningCriteria.service';

export class ScreeningCriteriaController {
  async create(req: Request, res: Response) {
    try {
      const { rentalId, version, isActive, minCreditScore, maxRentToIncome, maxEvictions, criminalPolicy, incomeVerifiedBy, petPolicy, occupancyStandard } = req.body;
      if (!rentalId || !version || !req.body.writtenById) {
        return res.status(400).json({ success: false, message: 'rentalId, version, writtenById are required' });
      }
      const criteria = await screeningCriteriaService.createCriteria({
        rentalId, version, isActive, minCreditScore, maxRentToIncome, maxEvictions, criminalPolicy, incomeVerifiedBy, petPolicy, occupancyStandard,
        writtenById: req.body.writtenById,
      });
      return res.status(201).json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async list(req: Request, res: Response) {
    try {
      const rentalId = req.query.rentalId;
      const criteria = await screeningCriteriaService.listCriteria(rentalId as string);
      return res.json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to list criteria' });
    }
  }

  async getActive(req: Request, res: Response) {
    try {
      const rentalId = req.query.rentalId;
      const criteria = await screeningCriteriaService.getActiveCriteria(rentalId as string);
      return res.json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get active criteria' });
    }
  }
}
export const screeningCriteriaController = new ScreeningCriteriaController();




