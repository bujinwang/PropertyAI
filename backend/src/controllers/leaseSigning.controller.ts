import { Request, Response } from 'express';
import logger from '../utils/logger';
import { LeaseSigningError, leaseSigningService } from '../services/leaseSigning.service';

/**
 * HTTP shell for the lease e-signature workflow (Phase 1 T1.11).
 *
 * Authorization, hashing, tamper checks and state transitions all live in the
 * service; this class only maps HTTP params/body onto those calls and translates
 * LeaseSigningError into the shared {success:false,error:{code,message}} shape.
 *
 * The operator routes carry the leaseId in the PATH and the service re-derives
 * tenancy from the lease's rental. The public routes carry nothing but the
 * capability token: an envelopeId from the client is never accepted.
 */
export class LeaseSigningController {
  async createEnvelope(req: Request, res: Response) {
    try {
      const result = await leaseSigningService.createEnvelope({
        leaseId: String(req.params.leaseId ?? ''),
        actor: { id: req.user!.id, role: req.user!.role },
        expiresInDays: (req.body ?? {}).expiresInDays,
      });
      return res.status(201).json({ success: true, data: result });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async listEnvelopes(req: Request, res: Response) {
    try {
      const items = await leaseSigningService.listEnvelopes(String(req.params.leaseId ?? ''), {
        id: req.user!.id,
        role: req.user!.role,
      });
      return res.json({ success: true, data: { items } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async getEnvelope(req: Request, res: Response) {
    try {
      const envelope = await leaseSigningService.getEnvelope(
        String(req.params.leaseId ?? ''),
        String(req.params.envelopeId ?? ''),
        { id: req.user!.id, role: req.user!.role }
      );
      return res.json({ success: true, data: { envelope } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async signEnvelope(req: Request, res: Response) {
    try {
      const body = req.body ?? {};
      const result = await leaseSigningService.signAsLandlord(
        String(req.params.leaseId ?? ''),
        String(req.params.envelopeId ?? ''),
        { id: req.user!.id, role: req.user!.role },
        {
          typedName: body.typedName,
          consent: body.consent,
          ipAddress: req.ip,
          userAgent: req.get('user-agent') ?? undefined,
        }
      );
      return res.json({ success: true, data: result });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async voidEnvelope(req: Request, res: Response) {
    try {
      const envelope = await leaseSigningService.voidEnvelope(
        String(req.params.leaseId ?? ''),
        String(req.params.envelopeId ?? ''),
        { id: req.user!.id, role: req.user!.role },
        (req.body ?? {}).reason
      );
      return res.json({ success: true, data: { envelope } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async getCertificate(req: Request, res: Response) {
    try {
      const result = await leaseSigningService.getCertificate(
        String(req.params.leaseId ?? ''),
        String(req.params.envelopeId ?? ''),
        { id: req.user!.id, role: req.user!.role }
      );
      return res.json({ success: true, data: result });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  // --- Public capability-token routes -------------------------------------

  async getPublicEnvelope(req: Request, res: Response) {
    try {
      const data = await leaseSigningService.getPublicEnvelope(String(req.params.token ?? ''));
      return res.json({ success: true, data });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async viewPublicEnvelope(req: Request, res: Response) {
    try {
      const data = await leaseSigningService.viewPublicEnvelope(String(req.params.token ?? ''), {
        ipAddress: req.ip,
        userAgent: req.get('user-agent') ?? undefined,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async signPublicEnvelope(req: Request, res: Response) {
    try {
      const body = req.body ?? {};
      const data = await leaseSigningService.signPublicEnvelope(
        String(req.params.token ?? ''),
        { typedName: body.typedName, consent: body.consent },
        { ipAddress: req.ip, userAgent: req.get('user-agent') ?? undefined }
      );
      return res.json({ success: true, data });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async declinePublicEnvelope(req: Request, res: Response) {
    try {
      const data = await leaseSigningService.declinePublicEnvelope(
        String(req.params.token ?? ''),
        {
          reason: (req.body ?? {}).reason,
          ipAddress: req.ip,
          userAgent: req.get('user-agent') ?? undefined,
        }
      );
      return res.status(200).json({ success: true, data });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  private handleError(res: Response, error: unknown) {
    if (error instanceof LeaseSigningError) {
      return res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
    }

    logger.error('Lease signing request failed:', error);
    return res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong while processing the signing request.',
      },
    });
  }
}

export const leaseSigningController = new LeaseSigningController();
