import { Request, Response } from 'express';
import { prisma } from '../config/database';
import { maintenanceTriageService, MaintenanceTriageError } from '../services/maintenanceTriage.service';
import { canModifyMaintenanceRequest, currentUserId } from '../utils/rentalAccess';

const ACCESS_INCLUDE = {
  Rental: { select: { managerId: true, ownerId: true, createdById: true } },
} as const;

type ApiError = {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
};

function toApiError(error: unknown): ApiError {
  if (error instanceof MaintenanceTriageError) {
    return {
      status: error.statusCode,
      code: error.code,
      message: error.message,
      details: error.details,
    };
  }
  console.error('Maintenance triage failed:', error);
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'Maintenance triage failed.',
  };
}

function sendError(res: Response, error: unknown): void {
  const apiError = toApiError(error);
  res.status(apiError.status).json({
    success: false,
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details ? { details: apiError.details } : {}),
    },
  });
}

async function loadRequestForActor(req: Request, res: Response): Promise<string | null> {
  const actorId = currentUserId(req);
  if (!actorId) {
    res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } });
    return null;
  }

  const request = await prisma.maintenanceRequest.findUnique({
    where: { id: req.params.id },
    include: ACCESS_INCLUDE,
  });
  if (!request) {
    res.status(404).json({
      success: false,
      error: { code: 'MAINTENANCE_REQUEST_NOT_FOUND', message: 'Maintenance request not found.' },
    });
    return null;
  }

  // Triage exposes vendor names, rates and operator workload. A resident may
  // read their own request but not the operator's vendor bench.
  if (!canModifyMaintenanceRequest(req, request)) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'You do not have access to triage this maintenance request.' },
    });
    return null;
  }

  return actorId;
}

class MaintenanceTriageController {
  public async triage(req: Request, res: Response): Promise<void> {
    try {
      const actorId = await loadRequestForActor(req, res);
      if (!actorId) return;
      const triage = await maintenanceTriageService.triage(req.params.id, actorId);
      res.status(200).json({ success: true, data: { triage } });
    } catch (error) {
      sendError(res, error);
    }
  }

  public async getTriage(req: Request, res: Response): Promise<void> {
    try {
      const actorId = await loadRequestForActor(req, res);
      if (!actorId) return;
      const triage = await maintenanceTriageService.getTriage(req.params.id);
      if (!triage) {
        res.status(404).json({
          success: false,
          error: {
            code: 'TRIAGE_NOT_FOUND',
            message: 'This maintenance request has not been triaged yet.',
          },
        });
        return;
      }
      res.status(200).json({ success: true, data: { triage } });
    } catch (error) {
      sendError(res, error);
    }
  }

  public async dispatch(req: Request, res: Response): Promise<void> {
    try {
      const actorId = await loadRequestForActor(req, res);
      if (!actorId) return;

      const vendorId =
        typeof req.body?.vendorId === 'string' && req.body.vendorId.trim()
          ? req.body.vendorId.trim()
          : undefined;

      const result = await maintenanceTriageService.dispatch(req.params.id, actorId, vendorId);
      res.status(201).json({ success: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  }
}

export const maintenanceTriageController = new MaintenanceTriageController();
export default maintenanceTriageController;
