import { Request, Response } from 'express';
import { screeningCriteriaService, ScreeningCriteriaError } from '../services/screeningCriteria.service';

function criteriaStatus(error: any) {
  return error instanceof ScreeningCriteriaError ? error.statusCode : 500;
}

export class ScreeningCriteriaController {
  async create(req: Request, res: Response) {
    try {
      const { rentalId, version, isActive, minCreditScore, maxRentToIncome, maxEvictions, criminalPolicy, incomeVerifiedBy, petPolicy, occupancyStandard, effectiveFrom } = req.body;
      // Authorship comes from the session: a screening policy is only defensible
      // if the person named on it is the person who filed it.
      const writtenById = req.user?.id;
      if (!rentalId || !version || !writtenById) {
        return res.status(400).json({ success: false, message: 'rentalId and version are required' });
      }
      if (req.body.writtenById && req.body.writtenById !== writtenById) {
        return res.status(400).json({ success: false, message: 'writtenById cannot be attributed to another user' });
      }
      if (isActive === true) {
        return res.status(400).json({
          success: false,
          message: 'A new screening criteria version is created inactive; a second operator must approve it before activation.',
        });
      }
      if (req.body.approvedById) {
        return res.status(400).json({
          success: false,
          message: 'approvedById is recorded by the approval endpoint, not on create.',
        });
      }
      const criteria = await screeningCriteriaService.createCriteria({
        rentalId, version, minCreditScore, maxRentToIncome, maxEvictions, criminalPolicy, incomeVerifiedBy, petPolicy, occupancyStandard,
        writtenById,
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
    } catch {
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
    } catch {
      return res.status(500).json({ success: false, message: 'Failed to get active criteria' });
    }
  }

  /**
   * Approval is the second pair of eyes on the written standard. It is recorded
   * against the session user; the author is refused by the service.
   */
  async approve(req: Request, res: Response) {
    const rentalId = (req.body && req.body.rentalId) || (req.query.rentalId as string | undefined);
    const approvedById = req.user?.id;
    if (!rentalId) {
      return res.status(400).json({ success: false, message: 'rentalId is required' });
    }
    if (!approvedById) {
      return res.status(401).json({ success: false, message: 'Not authorized' });
    }
    try {
      const criteria = await screeningCriteriaService.approveCriteria(req.params.id, rentalId, approvedById);
      return res.json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(criteriaStatus(error)).json({ success: false, message: error.message });
    }
  }

  /**
   * Publishing a version is the one mutation that changes what future applicants
   * are judged against, so the criteria row itself is never edited: the service
   * deactivates every other version for the rental and activates this one.
   */
  async activate(req: Request, res: Response) {
    const rentalId = (req.body && req.body.rentalId) || (req.query.rentalId as string | undefined);
    if (!rentalId) {
      return res.status(400).json({ success: false, message: 'rentalId is required' });
    }
    try {
      const criteria = await screeningCriteriaService.activateCriteria(req.params.id, rentalId, req.user?.id);
      return res.json({ success: true, data: criteria });
    } catch (error: any) {
      return res.status(criteriaStatus(error)).json({ success: false, message: error.message });
    }
  }
}
export const screeningCriteriaController = new ScreeningCriteriaController();
