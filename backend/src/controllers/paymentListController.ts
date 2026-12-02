import { Request, Response } from 'express';
import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { prisma } from '../config/database';
import { isOperator } from '../utils/rentalAccess';
import { clampInt, optionalInt, parseDateBound, parsePage, queryString } from '../utils/listQuery';

/**
 * Prisma-backed list endpoints for the dashboard's payment screens.
 *
 * These live beside (not inside) the Stripe billing controller: that one talks
 * to the Stripe SDK and owns money-moving operations, while these are read-only
 * projections of the local `Transaction` table. Keeping them separate stops the
 * Stripe controller from growing a database dependency it does not otherwise
 * need.
 *
 * NOTE ON MISSING COLUMNS
 * ------------------------
 * `Transaction` has no due-date column and no payment-method column. The
 * dashboard contract still asks for both:
 *   - `dueDate` is `transactionDate` — on this schema the transaction date IS
 *     the date the money was due.
 *   - `paymentMethod` is always the literal 'unknown'.
 */

const DAY_MS = 86_400_000;

/** Dashboard status labels -> the TransactionStatus values they cover. */
const PAYMENT_STATUS_MAP: Record<string, TransactionStatus[]> = {
  pending: [TransactionStatus.PENDING],
  completed: [TransactionStatus.COMPLETED],
  failed: [TransactionStatus.FAILED, TransactionStatus.REFUNDED],
};

const TRANSACTION_INCLUDE = {
  Lease: {
    select: {
      id: true,
      tenantId: true,
      User: { select: { firstName: true, lastName: true, email: true } },
      Rental: { select: { id: true, unitNumber: true, title: true } },
    },
  },
} as const;

type TransactionWithLease = Prisma.TransactionGetPayload<{
  include: typeof TRANSACTION_INCLUDE;
}>;

/** Midnight at the start of "today" in the server's local timezone. */
function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function tenantName(user: { firstName: string; lastName: string; email: string }): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email;
}

function paymentStatus(status: TransactionStatus): 'pending' | 'completed' | 'failed' {
  switch (status) {
    case TransactionStatus.PENDING:
      return 'pending';
    case TransactionStatus.COMPLETED:
      return 'completed';
    default:
      // FAILED and REFUNDED both surface as a failed payment: the dashboard has
      // no "refunded" bucket, and a refund is not money the landlord kept.
      return 'failed';
  }
}

function mapOverduePayment(txn: TransactionWithLease, now: number) {
  const lease = txn.Lease;
  const rental = lease.Rental;

  return {
    id: txn.id,
    tenantId: lease.tenantId,
    tenantName: tenantName(lease.User),
    unitNumber: rental.unitNumber ?? rental.title,
    propertyId: rental.id,
    amount: txn.amount,
    dueDate: txn.transactionDate.toISOString(),
    daysOverdue: Math.floor((now - txn.transactionDate.getTime()) / DAY_MS),
    paymentMethod: 'unknown',
  };
}

function mapPaymentRecord(txn: TransactionWithLease) {
  const lease = txn.Lease;
  const rental = lease.Rental;

  return {
    id: txn.id,
    tenantId: lease.tenantId,
    leaseId: txn.leaseId,
    amount: txn.amount,
    paymentMethod: 'unknown',
    paymentDate: txn.transactionDate.toISOString(),
    status: paymentStatus(txn.status),
    notes: txn.description ?? null,
    createdAt: txn.createdAt.toISOString(),
    updatedAt: txn.updatedAt.toISOString(),
    tenantName: tenantName(lease.User),
    leaseDetails: `Lease ${lease.id.slice(0, 8)} • ${rental.unitNumber ?? rental.title}`,
  };
}

/**
 * GET /api/payments/overdue
 *
 * A pending transaction counts as overdue when its transactionDate falls before
 * the start of today (that guarantees daysOverdue >= 1). min/maxDaysOverdue are
 * applied in memory because the contract defines daysOverdue with
 * `Math.floor((Date.now() - transactionDate) / 86400000)`; translating that to
 * timestamp cut-offs would make the boundary depend on query execution time.
 *
 * Only `sort=daysOverdue:desc` is supported. The rows are queried in
 * transactionDate ascending order, which is exactly daysOverdue descending;
 * any other/absent sort value falls back to that same order.
 */
export async function getOverduePayments(req: Request, res: Response): Promise<Response> {
  try {
    const limit = clampInt(req.query.limit, 100, 1, 500);

    const dateFrom = parseDateBound(req.query.dateFrom, false);
    const dateTo = parseDateBound(req.query.dateTo, true);

    const transactionDate: Prisma.DateTimeFilter = { lt: startOfToday() };
    if (dateFrom) transactionDate.gte = dateFrom;
    if (dateTo) transactionDate.lte = dateTo;

    const where: Prisma.TransactionWhereInput = {
      status: TransactionStatus.PENDING,
      transactionDate,
    };

    const leaseFilter: Prisma.LeaseWhereInput = {};
    const propertyId = queryString(req.query.propertyId);
    if (propertyId) leaseFilter.rentalId = propertyId;
    const tenantId = queryString(req.query.tenantId);
    if (tenantId) leaseFilter.tenantId = tenantId;
    if (Object.keys(leaseFilter).length > 0) where.Lease = leaseFilter;

    const rows = await prisma.transaction.findMany({
      where,
      orderBy: [{ transactionDate: 'asc' }, { id: 'asc' }],
      include: TRANSACTION_INCLUDE,
    });

    const minDays = optionalInt(req.query.minDaysOverdue);
    const maxDays = optionalInt(req.query.maxDaysOverdue);
    const now = Date.now();

    const overdue = rows
      .map((txn) => mapOverduePayment(txn, now))
      .filter((payment) => minDays === undefined || payment.daysOverdue >= minDays)
      .filter((payment) => maxDays === undefined || payment.daysOverdue <= maxDays)
      .slice(0, limit);

    return res.status(200).json(overdue);
  } catch (error) {
    console.error('Failed to list overdue payments', error);
    return res.status(500).json({ status: 'error', message: 'Failed to list overdue payments' });
  }
}

/**
 * GET /api/payments
 *
 * Paginated transaction list for the dashboard Payments page.
 *
 * The `method` filter is deliberately answered with an empty page rather than
 * ignored: `Transaction` stores no payment method, so no row can ever match a
 * requested method. Returning unrelated rows would misrepresent the filter.
 * Likewise an unrecognised `status` yields an empty page instead of silently
 * dropping the filter.
 */
export async function getPaymentRecords(req: Request, res: Response): Promise<Response> {
  try {
    const page = parsePage(req.query.page);
    const limit = clampInt(req.query.limit, 10, 1, 100);

    const where: Prisma.TransactionWhereInput = {};

    const statusParam = queryString(req.query.status)?.toLowerCase();
    if (statusParam) {
      const statuses = PAYMENT_STATUS_MAP[statusParam];
      if (!statuses) {
        return res.status(200).json({ data: [], total: 0 });
      }
      where.status = { in: statuses };
    }

    if (queryString(req.query.method)) {
      return res.status(200).json({ data: [], total: 0 });
    }

    const dateFrom = parseDateBound(req.query.dateFrom, false);
    const dateTo = parseDateBound(req.query.dateTo, true);
    if (dateFrom || dateTo) {
      where.transactionDate = {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo ? { lte: dateTo } : {}),
      };
    }

    const search = queryString(req.query.search);
    if (search) {
      where.OR = [
        { description: { contains: search, mode: 'insensitive' } },
        {
          Lease: {
            User: {
              OR: [
                { firstName: { contains: search, mode: 'insensitive' } },
                { lastName: { contains: search, mode: 'insensitive' } },
              ],
            },
          },
        },
      ];
    }

    const leaseFilter: Prisma.LeaseWhereInput = {};
    const tenantId = queryString(req.query.tenantId);
    if (tenantId) leaseFilter.tenantId = tenantId;
    const propertyId = queryString(req.query.propertyId);
    if (propertyId) leaseFilter.rentalId = propertyId;
    if (Object.keys(leaseFilter).length > 0) where.Lease = leaseFilter;

    const skip = (page - 1) * limit;
    const [total, rows] = await Promise.all([
      prisma.transaction.count({ where }),
      prisma.transaction.findMany({
        where,
        orderBy: [{ transactionDate: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        include: TRANSACTION_INCLUDE,
      }),
    ]);

    return res.status(200).json({ data: rows.map(mapPaymentRecord), total });
  } catch (error) {
    console.error('Failed to list payment records', error);
    return res.status(500).json({ status: 'error', message: 'Failed to list payment records' });
  }
}

/** Dashboard status labels -> the single TransactionStatus they write. */
const WRITE_STATUS_MAP: Record<string, TransactionStatus> = {
  pending: TransactionStatus.PENDING,
  completed: TransactionStatus.COMPLETED,
  failed: TransactionStatus.FAILED,
};

/** Parse an ISO date or `YYYY-MM-DD` (local midnight) into a Date. */
function parsePaymentDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00`)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function writeStatus(value: unknown): TransactionStatus | undefined {
  if (typeof value !== 'string') return undefined;
  return WRITE_STATUS_MAP[value.toLowerCase()];
}

/**
 * POST /api/payments
 *
 * Creates a rent transaction for a lease. The dashboard's Add Payment form sends
 * a tenantId as well, but the lease already determines the tenant, so the lease
 * is authoritative and the field is ignored.
 *
 * Writes require an operator role: the global auth middleware authenticates but
 * does not authorise, and a tenant must not be able to invent payments.
 */
export async function createPaymentRecord(req: Request, res: Response): Promise<Response> {
  try {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may record payments' });
    }

    const leaseId = queryString(req.body?.leaseId);
    const amount = Number(req.body?.amount);
    const status = writeStatus(req.body?.status) ?? TransactionStatus.PENDING;
    const paymentDate = parsePaymentDate(req.body?.paymentDate) ?? new Date();
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : null;

    if (!leaseId) {
      return res.status(400).json({ error: 'leaseId is required' });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'amount must be a positive number' });
    }

    const lease = await prisma.lease.findUnique({ where: { id: leaseId }, select: { id: true } });
    if (!lease) {
      return res.status(404).json({ error: 'Lease not found' });
    }

    const created = await prisma.transaction.create({
      data: {
        leaseId,
        amount,
        status,
        // The dashboard's Payment form only records rent; a generic ledger UI
        // would need to send a type.
        type: TransactionType.RENT_PAYMENT,
        description: notes,
        transactionDate: paymentDate,
      },
      include: TRANSACTION_INCLUDE,
    });

    return res.status(201).json(mapPaymentRecord(created));
  } catch (error) {
    console.error('Failed to create payment record', error);
    return res.status(500).json({ status: 'error', message: 'Failed to create payment record' });
  }
}

/**
 * PUT /api/payments/:id
 *
 * Partial update of a recorded payment. Only the fields the dashboard can edit
 * are writable: amount, status, date, notes and leaseId. Unrecognised status
 * values are rejected rather than coerced, so a typo cannot mark rent as paid.
 */
export async function updatePaymentRecord(req: Request, res: Response): Promise<Response> {
  try {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may edit payments' });
    }

    const { id } = req.params;
    const existing = await prisma.transaction.findUnique({ where: { id }, select: { id: true } });
    if (!existing) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    const data: Prisma.TransactionUpdateInput = {};

    if (req.body?.amount !== undefined) {
      const amount = Number(req.body.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ error: 'amount must be a positive number' });
      }
      data.amount = amount;
    }

    if (req.body?.status !== undefined) {
      const status = writeStatus(req.body.status);
      if (!status) {
        return res.status(400).json({ error: 'status must be pending, completed or failed' });
      }
      data.status = status;
    }

    if (req.body?.paymentDate !== undefined) {
      const paymentDate = parsePaymentDate(req.body.paymentDate);
      if (!paymentDate) {
        return res.status(400).json({ error: 'paymentDate must be an ISO date' });
      }
      data.transactionDate = paymentDate;
    }

    if (req.body?.notes !== undefined) {
      data.description = typeof req.body.notes === 'string' ? req.body.notes : null;
    }

    if (req.body?.leaseId !== undefined) {
      const leaseId = queryString(req.body.leaseId);
      if (!leaseId) {
        return res.status(400).json({ error: 'leaseId cannot be empty' });
      }
      const lease = await prisma.lease.findUnique({ where: { id: leaseId }, select: { id: true } });
      if (!lease) {
        return res.status(404).json({ error: 'Lease not found' });
      }
      data.Lease = { connect: { id: leaseId } };
    }

    const updated = await prisma.transaction.update({
      where: { id },
      data,
      include: TRANSACTION_INCLUDE,
    });

    return res.status(200).json(mapPaymentRecord(updated));
  } catch (error) {
    console.error('Failed to update payment record', error);
    return res.status(500).json({ status: 'error', message: 'Failed to update payment record' });
  }
}

/** DELETE /api/payments/:id */
export async function deletePaymentRecord(req: Request, res: Response): Promise<Response> {
  try {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may delete payments' });
    }

    const { id } = req.params;
    const existing = await prisma.transaction.findUnique({ where: { id }, select: { id: true } });
    if (!existing) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    await prisma.transaction.delete({ where: { id } });
    return res.status(200).json({ success: true, id });
  } catch (error) {
    console.error('Failed to delete payment record', error);
    return res.status(500).json({ status: 'error', message: 'Failed to delete payment record' });
  }
}

export default {
  getOverduePayments,
  getPaymentRecords,
  createPaymentRecord,
  updatePaymentRecord,
  deletePaymentRecord,
};
