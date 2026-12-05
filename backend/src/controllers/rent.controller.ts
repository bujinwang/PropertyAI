import { Request, Response } from 'express';
import { RentChargeStatus, RentPaymentMethod } from '@prisma/client';
import logger from '../utils/logger';
import {
  canAccessRental,
  currentUserId,
  isOperator,
  rentalScopeFilter,
} from '../utils/rentalAccess';
import { prisma } from '../config/database';
import {
  parseDateOnly,
  RentLedgerError,
  rentLedgerService,
} from '../services/rentLedger.service';

function fail(res: Response, error: unknown) {
  if (error instanceof RentLedgerError) {
    return res.status(error.statusCode).json({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? error.details : {}),
      },
    });
  }
  logger.error('Rent ledger request failed:', error);
  return res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Rent ledger request failed.' },
  });
}

function requireOperator(req: Request, res: Response): boolean {
  if (!isOperator(req)) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Only a property operator can perform this action.' },
    });
    return false;
  }
  return true;
}

async function loadRental(rentalId: string) {
  return prisma.rental.findUnique({ where: { id: rentalId } });
}

async function loadCharge(chargeId: string) {
  return prisma.rentCharge.findUnique({
    where: { id: chargeId },
    include: { Rental: true, Lease: true },
  });
}

async function assertRentalAccess(req: Request, rentalId: string) {
  const rental = await loadRental(rentalId);
  if (!rental) {
    throw new RentLedgerError(404, 'RENTAL_NOT_FOUND', 'Rental not found.');
  }
  if (!canAccessRental(req, rental)) {
    throw new RentLedgerError(403, 'FORBIDDEN', 'You do not have access to this rental.');
  }
  return rental;
}

async function assertChargeOperatorAccess(req: Request, chargeId: string) {
  const charge = await loadCharge(chargeId);
  if (!charge) throw new RentLedgerError(404, 'CHARGE_NOT_FOUND', 'Rent charge not found.');
  if (!canAccessRental(req, charge.Rental)) {
    throw new RentLedgerError(403, 'FORBIDDEN', 'You do not have access to this charge.');
  }
  return charge;
}

function ledgerFilters(req: Request) {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status && !Object.values(RentChargeStatus).includes(status as RentChargeStatus)) {
    throw new RentLedgerError(400, 'INVALID_STATUS', 'status is not a valid rent charge status.');
  }
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
  return {
    rentalId: typeof req.query.rentalId === 'string' ? req.query.rentalId : undefined,
    from: parseDateOnly(typeof req.query.from === 'string' ? req.query.from : undefined),
    to: parseDateOnly(typeof req.query.to === 'string' ? req.query.to : undefined, true),
    status: status as RentChargeStatus | undefined,
    limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
  };
}

class RentController {
  getLedger = async (req: Request, res: Response) => {
    if (!requireOperator(req, res)) return;
    try {
      const filters = ledgerFilters(req);
      if (filters.rentalId) await assertRentalAccess(req, filters.rentalId);
      const scope = filters.rentalId ? undefined : rentalScopeFilter(req);
      const data = await rentLedgerService.listLedger(filters, scope);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      return fail(res, error);
    }
  };

  getMy = async (req: Request, res: Response) => {
    const userId = currentUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } });
    }
    try {
      const data = await rentLedgerService.listForTenant(userId, 200);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      return fail(res, error);
    }
  };

  generate = async (req: Request, res: Response) => {
    if (!requireOperator(req, res)) return;
    try {
      const rentalId = typeof req.body?.rentalId === 'string' ? req.body.rentalId : undefined;
      if (rentalId) await assertRentalAccess(req, rentalId);
      const period = typeof req.body?.period === 'string' ? req.body.period : undefined;
      const data = await rentLedgerService.generateCharges({
        period,
        rentalId,
        rentalScope: rentalId ? undefined : rentalScopeFilter(req),
        actorId: currentUserId(req) ?? undefined,
      });
      return res.status(200).json({ success: true, data });
    } catch (error) {
      return fail(res, error);
    }
  };

  recordPayment = async (req: Request, res: Response) => {
    if (!requireOperator(req, res)) return;
    try {
      const chargeId = req.params.id;
      await assertChargeOperatorAccess(req, chargeId);
      const amount = Number(req.body?.amount);
      const method = req.body?.method as RentPaymentMethod | undefined;
      if (!method) {
        throw new RentLedgerError(400, 'INVALID_METHOD', 'method is required.');
      }
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : undefined;
      const data = await rentLedgerService.recordManualPayment({
        chargeId,
        amount,
        method,
        note: note || undefined,
        actorId: currentUserId(req)!,
      });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return fail(res, error);
    }
  };

  createCheckout = async (req: Request, res: Response) => {
    try {
      const charge = await loadCharge(req.params.id);
      if (!charge) throw new RentLedgerError(404, 'CHARGE_NOT_FOUND', 'Rent charge not found.');
      const userId = currentUserId(req);
      const isTenantOwner = Boolean(userId && charge.tenantId === userId);
      const isOperatorOnCharge = isOperator(req) && canAccessRental(req, charge.Rental);
      if (!isTenantOwner && !isOperatorOnCharge) {
        throw new RentLedgerError(403, 'FORBIDDEN', 'You do not have access to this charge.');
      }
      const data = await rentLedgerService.createCheckout({
        chargeId: charge.id,
        actorId: userId!,
      });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return fail(res, error);
    }
  };

  waive = async (req: Request, res: Response) => {
    if (!requireOperator(req, res)) return;
    try {
      const chargeId = req.params.id;
      await assertChargeOperatorAccess(req, chargeId);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!reason) {
        throw new RentLedgerError(400, 'REASON_REQUIRED', 'A reason is required to waive a charge.');
      }
      if (reason.length > 500) {
        throw new RentLedgerError(400, 'REASON_TOO_LONG', 'The reason must be 500 characters or fewer.');
      }
      const data = await rentLedgerService.waiveCharge({
        chargeId,
        reason,
        actorId: currentUserId(req)!,
      });
      return res.status(200).json({ success: true, data });
    } catch (error) {
      return fail(res, error);
    }
  };

  exportCsv = async (req: Request, res: Response) => {
    if (!requireOperator(req, res)) return;
    try {
      const filters = ledgerFilters(req);
      if (filters.rentalId) await assertRentalAccess(req, filters.rentalId);
      const scope = filters.rentalId ? undefined : rentalScopeFilter(req);
      const csv = await rentLedgerService.buildCsv(filters, scope);
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="rent-ledger-${stamp}.csv"`);
      return res.status(200).send(csv);
    } catch (error) {
      return fail(res, error);
    }
  };
}

export const rentController = new RentController();
