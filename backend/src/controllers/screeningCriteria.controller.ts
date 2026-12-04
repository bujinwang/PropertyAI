import { Request, Response } from 'express';
import { screeningCriteriaService } from '../services/screeningCriteria.service';

export class ScreeningCriteriaController {
  async create(req: Request, res: Response) {
    try {
      const { rentalId, version, isActive, minCreditScore, maxRentToIncome, maxEvictions, criminalPolicy, incomeVerifiedBy, petPolicy, occupancyStandard, approvedById, effectiveFrom } = req.body;
      // Authorship comes from the session: a screening policy is only defensible
      // if the person named on it is the person who filed it.
      const writtenById = req.user?.id;
      if (!rentalId || !version || !writtenById) {
        return res.status(400).json({ success: false, message: 'rentalId and version are required' });
      }
      if (req.body.writtenById && req.body.writtenById !== writtenById) {
        return res.status(400).json({ success: false, message: 'writtenById cannot be attributed to another user' });
      }
      const criteria = await screeningCriteriaService.createCriteria({
        rentalId, version, isActive, minCreditScore, maxRentToIncome, maxEvictions, criminalPolicy, incomeVerifiedBy, petPolicy, occupancyStandard,
        writtenById,
        approvedById,
        effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : undefined,
      });
      return res.status(201).json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async list(req: Request, res: Response) {
    try {
      const rentalId = req.query.rentalId;
      if (!rentalId) {
        return res.status(400).json({ success: false, message: 'rentalId is required' });
      }
      const criteria = await screeningCriteriaService.listCriteria(rentalId as string);
      return res.json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to list criteria' });
    }
  }

  async getActive(req: Request, res: Response) {
    try {
      const rentalId = req.query.rentalId;
      if (!rentalId) {
        return res.status(400).json({ success: false, message: 'rentalId is required' });
      }
      const criteria = await screeningCriteriaService.getActiveCriteria(rentalId as string);
      return res.json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get active criteria' });
    }
  }

  /**
   * Publishing a version is the one mutation that changes what future applicants
   * are judged against, so the criteria row itself is never edited: the service
   * deactivates every other version for the rental and activates this one.
   */
  async activate(req: Request, res: Response) {
    try {
      const rentalId = (req.body && req.body.rentalId) || (req.query.rentalId as string | undefined);
      if (!rentalId) {
        return res.status(400).json({ success: false, message: 'rentalId is required' });
      }
      const criteria = await screeningCriteriaService.activateCriteria(req.params.id, rentalId);
      if (!criteria) {
        return res.status(404).json({ success: false, message: 'Screening criteria not found' });
      }
      return res.json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to activate criteria' });
    }
  }
}
export const screeningCriteriaController = new ScreeningCriteriaController();
