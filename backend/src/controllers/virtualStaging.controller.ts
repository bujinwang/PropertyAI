import { Request, Response } from 'express';
import {
  VirtualStagingError,
  virtualStagingService,
} from '../services/virtualStaging.service';

/**
 * HTTP shell for virtual staging. All policy (fair housing, structural claims,
 * provider config) lives in the service; this class only translates errors
 * into the contract's {success,error:{code,message}} envelope.
 */
export class VirtualStagingController {
  async listSources(req: Request, res: Response) {
    try {
      const rentalId = String(req.params.rentalId ?? '');
      const items = await virtualStagingService.listSources(rentalId);
      return res.json({ success: true, data: { items } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async list(req: Request, res: Response) {
    try {
      const rentalId = String(req.params.rentalId ?? '');
      const items = await virtualStagingService.list(rentalId);
      return res.json({ success: true, data: { items } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async create(req: Request, res: Response) {
    try {
      const rentalId = String(req.params.rentalId ?? '');
      const userId = req.user?.id;
      if (!userId) {
        // authenticateToken should already have rejected this; keep a real 401
        // here so the service's requestedById requirement is never bypassed.
        return res.status(401).json({ success: false, message: 'Not authorized' });
      }

      const body = req.body ?? {};
      const staging = await virtualStagingService.create({
        rentalId,
        requestedById: userId,
        sourceImageId: body.sourceImageId,
        roomType: body.roomType,
        style: body.style,
        notes: body.notes,
        ipAddress: req.ip || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });

      return res.status(201).json({ success: true, data: { staging } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  private handleError(res: Response, error: unknown) {
    if (error instanceof VirtualStagingError) {
      const payload: {
        success: false;
        error: { code: string; message: string; violations?: unknown };
      } = {
        success: false,
        error: { code: error.code, message: error.message },
      };
      if (error.violations && error.violations.length > 0) {
        payload.error.violations = error.violations;
      }
      return res.status(error.statusCode).json(payload);
    }

    console.error('Virtual staging request failed:', error);
    return res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong while staging this image.',
      },
    });
  }
}

export const virtualStagingController = new VirtualStagingController();
