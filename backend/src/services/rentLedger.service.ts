import {
  LeaseStatus,
  Prisma,
  RentChargeStatus,
  RentPaymentMethod,
  RentPaymentStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../config/database';
import { paymentService } from './payment.service';

/**
 * Rent ledger service.
 *
 * The ledger is deliberately small and explicit: a RentCharge is a monthly
 * obligation, a RentPayment is an attempt to settle it, and a successful
 * payment also writes the existing Transaction row so the rest of the platform
 * (and the CSV accounting handoff) keeps one money trail.
 *
 * It does NOT implement trust accounting, autopay, late fees, or a live
 * QuickBooks sync. Those are separate products; this is the part a small
 * landlord can trust today.
 */

export const RENT_LEDGER_VERSION = '1.0.0';
const MONEY_EPSILON = 0.005;
// A local PENDING payment whose provider call has not yet stored a URL is an
// in-flight attempt. The Stripe SDK gives up well before five minutes, so a row
// still incomplete after that window is a crashed attempt, not a live request.
const CHECKOUT_RESERVATION_MS = 5 * 60 * 1000;

export class RentLedgerError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(statusCode: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'RentLedgerError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

type LedgerFilters = {
  rentalId?: string;
  from?: Date;
  to?: Date;
  status?: RentChargeStatus;
  limit?: number;
};

const chargeInclude = {
  Tenant: { select: { id: true, firstName: true, lastName: true, email: true } },
  Rental: { select: { id: true, title: true, unitNumber: true } },
  Payments: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { paidAt: true, status: true, method: true, amount: true, appliedAmount: true },
  },
} satisfies Prisma.RentChargeInclude;

type ChargeWithRelations = Prisma.RentChargeGetPayload<{ include: typeof chargeInclude }>;

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function overpaymentNote(existing: string | null, unappliedAmount: number): string {
  const note = `Overpayment of $${unappliedAmount.toFixed(2)} was received but not applied to this charge.`;
  return existing ? `${existing}\n${note}` : note;
}

/**
 * Best-effort expiry of checkout sessions the ledger has superseded.
 *
 * The ledger decision (manual payment / waiver) has already committed; a
 * provider failure here must not fail it. A session that still completes
 * despite the expiry attempt is handled by the applied-amount cap in
 * applySuccessfulPayment, so money is never silently double-applied.
 */
async function expireSupersededCheckouts(sessionIds: string[]): Promise<void> {
  if (sessionIds.length === 0 || !paymentService.isConfigured()) return;
  const results = await Promise.allSettled(
    sessionIds.map((sessionId) => paymentService.expireCheckoutSession(sessionId))
  );
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error(
        'Stripe Checkout expiry failed:',
        result.reason instanceof Error ? result.reason.name : 'unknown'
      );
    }
  }
}

export function outstandingFor(charge: {
  amountDue: number;
  amountPaid: number;
  status: RentChargeStatus | string;
}): number {
  if (charge.status === RentChargeStatus.WAIVED || charge.status === RentChargeStatus.VOID) {
    return 0;
  }
  return Math.max(0, roundMoney(charge.amountDue - charge.amountPaid));
}

export function nextChargeStatus(
  amountDue: number,
  amountPaid: number,
  current?: RentChargeStatus | string
): RentChargeStatus {
  if (current === RentChargeStatus.WAIVED) return RentChargeStatus.WAIVED;
  if (current === RentChargeStatus.VOID) return RentChargeStatus.VOID;
  if (amountPaid + MONEY_EPSILON >= amountDue) return RentChargeStatus.PAID;
  if (amountPaid > MONEY_EPSILON) return RentChargeStatus.PARTIAL;
  return RentChargeStatus.OPEN;
}

export function serializeCharge(charge: ChargeWithRelations) {
  const lastPayment = charge.Payments[0];
  return {
    id: charge.id,
    leaseId: charge.leaseId,
    rentalId: charge.rentalId,
    tenantId: charge.tenantId,
    tenantName: `${charge.Tenant.firstName} ${charge.Tenant.lastName}`.trim(),
    tenantEmail: charge.Tenant.email,
    rentalTitle: charge.Rental.title,
    unitNumber: charge.Rental.unitNumber,
    period: charge.periodStart.toISOString().slice(0, 7),
    periodStart: charge.periodStart.toISOString(),
    periodEnd: charge.periodEnd.toISOString(),
    dueDate: charge.dueDate.toISOString(),
    amountDue: roundMoney(charge.amountDue),
    amountPaid: roundMoney(charge.amountPaid),
    outstanding: outstandingFor(charge),
    status: charge.status,
    description: charge.description,
    waivedReason: charge.waivedReason,
    lastPaymentAt: lastPayment?.paidAt ? lastPayment.paidAt.toISOString() : null,
    lastPaymentMethod: lastPayment?.method ?? null,
    lastPaymentAmount: lastPayment ? roundMoney(lastPayment.amount) : null,
    lastPaymentAppliedAmount: lastPayment ? roundMoney(lastPayment.appliedAmount) : null,
    lastPaymentUnappliedAmount: lastPayment
      ? roundMoney(Math.max(0, lastPayment.amount - lastPayment.appliedAmount))
      : null,
  };
}

function totalsFor(charges: ReturnType<typeof serializeCharge>[]) {
  return charges.reduce(
    (totals, charge) => {
      totals.amountDue = roundMoney(totals.amountDue + charge.amountDue);
      totals.amountPaid = roundMoney(totals.amountPaid + charge.amountPaid);
      totals.outstanding = roundMoney(totals.outstanding + charge.outstanding);
      totals.count += 1;
      return totals;
    },
    { amountDue: 0, amountPaid: 0, outstanding: 0, count: 0 }
  );
}

export function parsePeriod(period?: string): { period: string; periodStart: Date; periodEnd: Date } {
  const now = new Date();
  const value = period && period.trim()
    ? period.trim()
    : `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) {
    throw new RentLedgerError(400, 'INVALID_PERIOD', 'period must be formatted as YYYY-MM.');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new RentLedgerError(400, 'INVALID_PERIOD', 'period must be a real calendar month.');
  }
  return {
    period: value,
    periodStart: new Date(Date.UTC(year, month - 1, 1)),
    periodEnd: new Date(Date.UTC(year, month, 1)),
  };
}

export function parseDateOnly(value: string | undefined, endOfDay = false): Date | undefined {
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RentLedgerError(400, 'INVALID_DATE', 'Dates must be formatted as YYYY-MM-DD.');
  }
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0));
  // Date.UTC silently rolls 2026-02-31 into March; compare the components
  // back so a calendar-invalid input is a 400, not a shifted due date.
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new RentLedgerError(400, 'INVALID_DATE', 'Dates must be real calendar dates.');
  }
  return parsed;
}

async function writeAudit(input: {
  action: string;
  entityType: string;
  entityId: string;
  correlationId?: string;
  userId?: string;
  details?: Record<string, unknown>;
  severity?: 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';
}) {
  try {
    await prisma.auditEntry.create({
      data: {
        action: input.action,
        userId: input.userId,
        actionType: 'RENT_LEDGER',
        entityType: input.entityType,
        entityId: input.entityId,
        correlationId: input.correlationId,
        details: input.details as Prisma.InputJsonValue,
        severity: input.severity ?? 'INFO',
      },
    });
  } catch (error) {
    // A ledger write must not fail because the audit sink is unavailable.
    console.error('Rent ledger audit write failed:', error instanceof Error ? error.name : 'unknown');
  }
}

function scopeWhere(scope?: Record<string, unknown>): Prisma.RentalWhereInput | undefined {
  return scope as Prisma.RentalWhereInput | undefined;
}

function ledgerWhere(filters: LedgerFilters, rentalScope?: Record<string, unknown>): Prisma.RentChargeWhereInput {
  return {
    ...(filters.rentalId ? { rentalId: filters.rentalId } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.from || filters.to
      ? {
          dueDate: {
            ...(filters.from ? { gte: filters.from } : {}),
            ...(filters.to ? { lte: filters.to } : {}),
          },
        }
      : {}),
    ...(rentalScope && !filters.rentalId ? { Rental: scopeWhere(rentalScope) } : {}),
  };
}

export const rentLedgerService = {
  async listLedger(filters: LedgerFilters, rentalScope?: Record<string, unknown>) {
    const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500);
    const where = ledgerWhere(filters, rentalScope);

    const charges = await prisma.rentCharge.findMany({
      where,
      include: chargeInclude,
      orderBy: [{ dueDate: 'desc' }, { createdAt: 'desc' }],
      take: limit,
    });
    const serialized = charges.map(serializeCharge);
    return {
      charges: serialized,
      totals: totalsFor(serialized),
      filters: {
        rentalId: filters.rentalId ?? null,
        from: filters.from ? filters.from.toISOString() : null,
        to: filters.to ? filters.to.toISOString() : null,
        status: filters.status ?? null,
        limit,
      },
    };
  },

  async listForTenant(tenantId: string, limit = 200) {
    const charges = await prisma.rentCharge.findMany({
      where: { tenantId },
      include: chargeInclude,
      orderBy: [{ dueDate: 'desc' }, { createdAt: 'desc' }],
      take: Math.min(Math.max(limit, 1), 500),
    });
    const serialized = charges.map(serializeCharge);
    return { charges: serialized, totals: totalsFor(serialized) };
  },

  async generateCharges(input: {
    period?: string;
    rentalId?: string;
    rentalScope?: Record<string, unknown>;
    actorId?: string;
  }) {
    const { period, periodStart, periodEnd } = parsePeriod(input.period);

    const leases = await prisma.lease.findMany({
      where: {
        status: LeaseStatus.ACTIVE,
        startDate: { lt: periodEnd },
        endDate: { gte: periodStart },
        ...(input.rentalId ? { rentalId: input.rentalId } : {}),
        ...(!input.rentalId && input.rentalScope
          ? { Rental: scopeWhere(input.rentalScope) }
          : {}),
      },
      select: {
        id: true,
        rentalId: true,
        tenantId: true,
        rentAmount: true,
        startDate: true,
        endDate: true,
      },
    });

    if (leases.length === 0) {
      return { period, created: 0, skipped: 0, charges: [] };
    }

    const DAY_MS = 24 * 60 * 60 * 1000;
    const daysInPeriod = Math.round((periodEnd.getTime() - periodStart.getTime()) / DAY_MS);
    const result = await prisma.rentCharge.createMany({
      data: leases.map((lease) => {
        // A lease that starts or ends mid-month is billed pro rata. The lease
        // end date is inclusive, so the active window ends the following day.
        const activeStart = lease.startDate > periodStart ? lease.startDate : periodStart;
        const leaseEndExclusive = new Date(lease.endDate.getTime() + DAY_MS);
        const activeEnd = leaseEndExclusive < periodEnd ? leaseEndExclusive : periodEnd;
        const activeDays = Math.max(
          1,
          Math.min(daysInPeriod, Math.round((activeEnd.getTime() - activeStart.getTime()) / DAY_MS)),
        );
        const prorated = activeDays < daysInPeriod;
        return {
          leaseId: lease.id,
          rentalId: lease.rentalId,
          tenantId: lease.tenantId,
          periodStart,
          periodEnd,
          dueDate: lease.startDate > periodStart ? lease.startDate : periodStart,
          amountDue: roundMoney((lease.rentAmount * activeDays) / daysInPeriod),
          description: prorated
            ? `Rent for ${period} (${activeDays} of ${daysInPeriod} days)`
            : `Rent for ${period}`,
        };
      }),
      skipDuplicates: true,
    });

    const charges = await prisma.rentCharge.findMany({
      where: {
        leaseId: { in: leases.map((lease) => lease.id) },
        periodStart,
      },
      include: chargeInclude,
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
    });

    if (result.count > 0) {
      await writeAudit({
        action: 'RENT_CHARGE_GENERATED',
        entityType: 'RentCharge',
        entityId: input.rentalId ?? 'PORTFOLIO',
        correlationId: input.rentalId,
        userId: input.actorId,
        details: { period, created: result.count, skipped: leases.length - result.count },
      });
    }

    return {
      period,
      created: result.count,
      skipped: leases.length - result.count,
      charges: charges.map(serializeCharge),
    };
  },

  async recordManualPayment(input: {
    chargeId: string;
    amount: number;
    method: RentPaymentMethod;
    note?: string;
    actorId: string;
  }) {
    const amount = roundMoney(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new RentLedgerError(400, 'INVALID_AMOUNT', 'amount must be greater than zero.');
    }
    if (!Object.values(RentPaymentMethod).includes(input.method)) {
      throw new RentLedgerError(400, 'INVALID_METHOD', 'method is not a supported payment method.');
    }

    const supersededSessionIds: string[] = [];
    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; amountDue: number; amountPaid: number; status: RentChargeStatus; leaseId: string; periodStart: Date; description: string | null }>
      >`SELECT id, "amountDue", "amountPaid", status, "leaseId", "periodStart", description
          FROM "RentCharge" WHERE id = ${input.chargeId} FOR UPDATE`;

      const charge = locked[0];
      if (!charge) {
        throw new RentLedgerError(404, 'CHARGE_NOT_FOUND', 'Rent charge not found.');
      }
      if (charge.status === RentChargeStatus.WAIVED || charge.status === RentChargeStatus.VOID) {
        throw new RentLedgerError(409, 'CHARGE_NOT_PAYABLE', 'This charge is no longer payable.');
      }

      const outstanding = outstandingFor(charge);
      if (outstanding <= 0) {
        throw new RentLedgerError(409, 'CHARGE_ALREADY_PAID', 'This charge is already paid.');
      }
      if (amount > outstanding + MONEY_EPSILON) {
        throw new RentLedgerError(400, 'OVERPAYMENT', 'Payment exceeds the outstanding balance.', {
          outstanding,
          amount,
        });
      }

      const paidAt = new Date();
      const payment = await tx.rentPayment.create({
        data: {
          chargeId: charge.id,
          amount,
          appliedAmount: amount,
          method: input.method,
          status: RentPaymentStatus.SUCCEEDED,
          note: input.note,
          recordedById: input.actorId,
          paidAt,
        },
      });

      const transaction = await tx.transaction.create({
        data: {
          amount,
          type: TransactionType.RENT_PAYMENT,
          status: TransactionStatus.COMPLETED,
          description: `Rent payment for ${charge.periodStart.toISOString().slice(0, 7)}`,
          leaseId: charge.leaseId,
          approvedById: input.actorId,
          transactionDate: paidAt,
        },
      });

      const amountPaid = roundMoney(charge.amountPaid + amount);
      const status = nextChargeStatus(charge.amountDue, amountPaid, charge.status);
      const updatedCharge = await tx.rentCharge.update({
        where: { id: charge.id },
        data: { amountPaid, status },
        include: chargeInclude,
      });

      const updatedPayment = await tx.rentPayment.update({
        where: { id: payment.id },
        data: { transactionId: transaction.id },
      });

      // A manual payment supersedes any checkout the tenant still has open.
      // Capture the sessions first so they can be expired at the provider after
      // this transaction commits; leaving one live invites a second payment.
      const pending = await tx.rentPayment.findMany({
        where: { chargeId: charge.id, status: RentPaymentStatus.PENDING },
        select: { stripeCheckoutSessionId: true },
      });
      supersededSessionIds.push(
        ...pending
          .map((row) => row.stripeCheckoutSessionId)
          .filter((sessionId): sessionId is string => Boolean(sessionId))
      );
      await tx.rentPayment.updateMany({
        where: { chargeId: charge.id, status: RentPaymentStatus.PENDING },
        data: { status: RentPaymentStatus.FAILED },
      });

      return {
        charge: serializeCharge(updatedCharge),
        payment: {
          id: updatedPayment.id,
          amount: roundMoney(updatedPayment.amount),
          appliedAmount: roundMoney(updatedPayment.appliedAmount),
          method: updatedPayment.method,
          status: updatedPayment.status,
          paidAt: updatedPayment.paidAt?.toISOString() ?? null,
          transactionId: updatedPayment.transactionId,
        },
        transactionId: transaction.id,
      };
    });

    await expireSupersededCheckouts(supersededSessionIds);

    await writeAudit({
      action: 'RENT_PAYMENT_SUCCEEDED',
      entityType: 'RentPayment',
      entityId: result.payment.id,
      correlationId: result.charge.id,
      userId: input.actorId,
      details: {
        chargeId: result.charge.id,
        amount,
        method: input.method,
        transactionId: result.transactionId,
        recordedBy: input.actorId,
      },
    });

    return result;
  },

  async waiveCharge(input: { chargeId: string; reason: string; actorId: string }) {
    const supersededSessionIds: string[] = [];
    const result = await prisma.$transaction(async (tx) => {
      // Lock the charge before deciding it is waivable so a concurrent manual
      // payment cannot land between the check and the waiver.
      const locked = await tx.$queryRaw<Array<{ id: string; status: RentChargeStatus }>>`
        SELECT id, status FROM "RentCharge" WHERE id = ${input.chargeId} FOR UPDATE`;
      const charge = locked[0];
      if (!charge) throw new RentLedgerError(404, 'CHARGE_NOT_FOUND', 'Rent charge not found.');
      if (charge.status !== RentChargeStatus.OPEN && charge.status !== RentChargeStatus.PARTIAL) {
        throw new RentLedgerError(409, 'CHARGE_NOT_WAIVABLE', 'Only an open or partially paid charge can be waived.');
      }
      const pending = await tx.rentPayment.findMany({
        where: { chargeId: charge.id, status: RentPaymentStatus.PENDING },
        select: { stripeCheckoutSessionId: true },
      });
      supersededSessionIds.push(
        ...pending
          .map((row) => row.stripeCheckoutSessionId)
          .filter((sessionId): sessionId is string => Boolean(sessionId))
      );
      const updated = await tx.rentCharge.update({
        where: { id: charge.id },
        data: { status: RentChargeStatus.WAIVED, waivedReason: input.reason },
        include: chargeInclude,
      });
      await tx.rentPayment.updateMany({
        where: { chargeId: charge.id, status: RentPaymentStatus.PENDING },
        data: { status: RentPaymentStatus.FAILED },
      });
      return updated;
    });

    await expireSupersededCheckouts(supersededSessionIds);

    await writeAudit({
      action: 'RENT_CHARGE_WAIVED',
      entityType: 'RentCharge',
      entityId: result.id,
      correlationId: result.id,
      userId: input.actorId,
      details: { reason: input.reason, amountDue: result.amountDue, amountPaid: result.amountPaid },
      severity: 'WARNING',
    });

    return serializeCharge(result);
  },

  async createCheckout(input: { chargeId: string; actorId: string }) {
    if (!paymentService.isConfigured()) {
      throw new RentLedgerError(503, 'PAYMENTS_NOT_CONFIGURED', 'Online rent payment is not configured for this deployment.');
    }

    const charge = await prisma.rentCharge.findUnique({ where: { id: input.chargeId }, include: chargeInclude });
    if (!charge) throw new RentLedgerError(404, 'CHARGE_NOT_FOUND', 'Rent charge not found.');
    const outstanding = outstandingFor(charge);
    if (charge.status === RentChargeStatus.PAID || charge.status === RentChargeStatus.WAIVED || charge.status === RentChargeStatus.VOID || outstanding <= 0) {
      throw new RentLedgerError(409, 'CHARGE_NOT_PAYABLE', 'This charge is not payable.');
    }
    const amountCents = Math.round(outstanding * 100);
    if (amountCents < 50) {
      throw new RentLedgerError(400, 'AMOUNT_TOO_SMALL', 'The outstanding balance is below the card minimum.');
    }

    const now = new Date();
    const pending = await prisma.rentPayment.findMany({
      where: { chargeId: charge.id, status: RentPaymentStatus.PENDING },
      select: {
        id: true,
        amount: true,
        checkoutUrl: true,
        checkoutExpiresAt: true,
        stripeCheckoutSessionId: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    // Reuse the newest session that is still payable. Sessions created before
    // checkoutExpiresAt was written have no expiry; Stripe still owns the
    // authoritative expiry, so returning the URL is safe and avoids a duplicate.
    const reusable = pending.find(
      (row) => row.checkoutUrl && (!row.checkoutExpiresAt || row.checkoutExpiresAt > now)
    );
    if (reusable?.checkoutUrl) {
      return {
        url: reusable.checkoutUrl,
        sessionId: reusable.stripeCheckoutSessionId,
        paymentId: reusable.id,
        amount: roundMoney(reusable.amount),
        expiresAt: reusable.checkoutExpiresAt?.toISOString() ?? null,
      };
    }

    // A PENDING row without a URL is a request currently between "reserve the
    // row" and "create the Stripe session". It must NOT be stolen: doing so was
    // how two live sessions could be created for one charge. Only a row that has
    // been in that state for over five minutes is treated as a crashed attempt.
    const inFlightCutoff = new Date(now.getTime() - CHECKOUT_RESERVATION_MS);
    const inFlight = pending.find(
      (row) => !row.checkoutUrl && row.createdAt > inFlightCutoff
    );
    if (inFlight) {
      throw new RentLedgerError(
        409,
        'CHECKOUT_IN_PROGRESS',
        'A payment session is already being created for this charge.'
      );
    }

    // Expire stale attempts so the partial unique index can admit a new one.
    const stale = pending.filter((row) => !row.checkoutUrl || (row.checkoutExpiresAt && row.checkoutExpiresAt <= now));
    if (stale.length > 0) {
      await prisma.rentPayment.updateMany({
        where: { id: { in: stale.map((row) => row.id) }, status: RentPaymentStatus.PENDING },
        data: { status: RentPaymentStatus.FAILED },
      });
      await expireSupersededCheckouts(
        stale
          .map((row) => row.stripeCheckoutSessionId)
          .filter((sessionId): sessionId is string => Boolean(sessionId))
      );
    }

    let payment;
    try {
      payment = await prisma.rentPayment.create({
        data: {
          chargeId: charge.id,
          amount: outstanding,
          method: RentPaymentMethod.CARD,
          status: RentPaymentStatus.PENDING,
          // Stripe requires at least 30 minutes; use 31 so request latency
          // cannot push the value below its minimum.
          checkoutExpiresAt: new Date(now.getTime() + 31 * 60 * 1000),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new RentLedgerError(409, 'CHECKOUT_IN_PROGRESS', 'A payment session is already being created for this charge.');
      }
      throw error;
    }

    const dashboardUrl = (process.env.DASHBOARD_URL || 'http://localhost:3002').replace(/\/$/, '');
    const successUrl = `${dashboardUrl}/rent-collection?rent=success&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${dashboardUrl}/rent-collection?rent=cancelled`;

    let session: Awaited<ReturnType<typeof paymentService.createCheckoutSession>> | null = null;
    try {
      session = await paymentService.createCheckoutSession({
        amountCents,
        description: `Rent for ${charge.periodStart.toISOString().slice(0, 7)} — ${charge.Rental.title}`,
        rentChargeId: charge.id,
        rentPaymentId: payment.id,
        successUrl,
        cancelUrl,
        expiresAt: Math.floor(now.getTime() / 1000) + 31 * 60,
        idempotencyKey: `rent-checkout-${payment.id}`,
      });
      if (!session.url) {
        throw new Error('Stripe returned a checkout session without a URL');
      }
      const expiresAt = session.expires_at ? new Date(session.expires_at * 1000) : payment.checkoutExpiresAt;
      const updated = await prisma.rentPayment.update({
        where: { id: payment.id },
        data: {
          stripeCheckoutSessionId: session.id,
          checkoutUrl: session.url,
          checkoutExpiresAt: expiresAt,
        },
      });
      return {
        url: updated.checkoutUrl,
        sessionId: updated.stripeCheckoutSessionId,
        paymentId: updated.id,
        amount: roundMoney(updated.amount),
        expiresAt: updated.checkoutExpiresAt?.toISOString() ?? null,
      };
    } catch (error) {
      // If Stripe created the session but persisting its URL failed, expire it so
      // the tenant cannot pay through a session the ledger cannot reconcile.
      if (session?.id) {
        await expireSupersededCheckouts([session.id]);
      }
      await prisma.rentPayment.updateMany({
        where: { id: payment.id, status: RentPaymentStatus.PENDING },
        data: { status: RentPaymentStatus.FAILED },
      });
      console.error('Stripe Checkout creation failed:', error instanceof Error ? error.name : 'unknown');
      throw new RentLedgerError(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Online rent payment is unavailable right now.');
    }
  },

  async reconcileCheckoutCompleted(session: {
    id: string;
    payment_status?: string | null;
    payment_intent?: string | { id?: string } | null;
  }) {
    if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
      return null;
    }
    const payment = await prisma.rentPayment.findUnique({
      where: { stripeCheckoutSessionId: session.id },
    });
    if (!payment) return null;

    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id;

    return this.applySuccessfulPayment(payment.id, paymentIntentId, new Date());
  },

  async reconcileCheckoutExpired(session: { id: string }) {
    const result = await prisma.rentPayment.updateMany({
      where: { stripeCheckoutSessionId: session.id, status: RentPaymentStatus.PENDING },
      data: { status: RentPaymentStatus.FAILED },
    });
    return result.count;
  },

  async applySuccessfulPayment(paymentId: string, paymentIntentId?: string, paidAt = new Date()) {
    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.rentPayment.findUnique({ where: { id: paymentId } });
      if (!payment) return null;

      // Lock the charge before touching the payment. A manual payment takes the
      // same charge lock, so the two writers cannot both read the old
      // amountPaid and lose one increment. Lock order is identical in both
      // paths (charge, then payment) to avoid a deadlock.
      const locked = await tx.$queryRaw<
        Array<{ id: string; amountDue: number; amountPaid: number; status: RentChargeStatus; leaseId: string; periodStart: Date }>
      >`SELECT id, "amountDue", "amountPaid", status, "leaseId", "periodStart"
          FROM "RentCharge" WHERE id = ${payment.chargeId} FOR UPDATE`;
      const lockedCharge = locked[0];
      if (!lockedCharge) return null;

      // Re-read after the lock: a manual payment may have completed while this
      // transaction waited, and the payment row may since be SUCCEEDED.
      const current = await tx.rentPayment.findUnique({ where: { id: payment.id } });
      if (!current) return null;
      if (current.status === RentPaymentStatus.SUCCEEDED) {
        return {
          paymentId: current.id,
          chargeId: current.chargeId,
          transactionId: current.transactionId,
          alreadyApplied: true,
          appliedAmount: current.appliedAmount,
          unappliedAmount: roundMoney(Math.max(0, current.amount - current.appliedAmount)),
        };
      }

      // A webhook can arrive for a checkout that a manual payment or waiver
      // already superseded. The cash is real, but only the still-outstanding
      // balance may be applied; applying the full session amount would mark a
      // settled charge paid twice and overstate the ledger.
      const appliedAmount = roundMoney(
        Math.min(current.amount, outstandingFor(lockedCharge))
      );
      const unappliedAmount = roundMoney(Math.max(0, current.amount - appliedAmount));

      const claimed = await tx.rentPayment.updateMany({
        where: { id: current.id, status: { not: RentPaymentStatus.SUCCEEDED } },
        data: {
          status: RentPaymentStatus.SUCCEEDED,
          appliedAmount,
          paidAt,
          ...(unappliedAmount > 0
            ? { note: overpaymentNote(current.note, unappliedAmount) }
            : {}),
          ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        },
      });
      if (claimed.count === 0) {
        return {
          paymentId: current.id,
          chargeId: current.chargeId,
          transactionId: current.transactionId,
          alreadyApplied: true,
          appliedAmount: current.appliedAmount,
          unappliedAmount: roundMoney(Math.max(0, current.amount - current.appliedAmount)),
        };
      }

      const amountPaid = roundMoney(lockedCharge.amountPaid + appliedAmount);
      const status = nextChargeStatus(lockedCharge.amountDue, amountPaid, lockedCharge.status);
      const charge = appliedAmount > 0
        ? await tx.rentCharge.update({
            where: { id: current.chargeId },
            data: { amountPaid, status },
          })
        : { id: lockedCharge.id, periodStart: lockedCharge.periodStart };
      const transaction = await tx.transaction.create({
        data: {
          amount: payment.amount,
          type: TransactionType.RENT_PAYMENT,
          status: TransactionStatus.COMPLETED,
          description: `Rent payment for ${charge.periodStart.toISOString().slice(0, 7)}`,
          leaseId: lockedCharge.leaseId,
          transactionDate: paidAt,
        },
      });
      await tx.rentPayment.update({
        where: { id: current.id },
        data: { transactionId: transaction.id, paidAt },
      });
      return {
        paymentId: current.id,
        chargeId: charge.id,
        transactionId: transaction.id,
        alreadyApplied: false,
        appliedAmount,
        unappliedAmount,
      };
    });

    if (result && !result.alreadyApplied) {
      await writeAudit({
        action: 'RENT_PAYMENT_SUCCEEDED',
        entityType: 'RentPayment',
        entityId: result.paymentId,
        correlationId: result.chargeId,
        details: {
          chargeId: result.chargeId,
          transactionId: result.transactionId,
          appliedAmount: result.appliedAmount,
          unappliedAmount: result.unappliedAmount,
          provider: 'stripe',
        },
      });
    }
    return result;
  },

  async buildCsv(filters: LedgerFilters, rentalScope?: Record<string, unknown>) {
    // Exports are not paginated like the on-screen ledger. Reuse the same
    // tenancy predicate but apply a high, explicit ceiling so a runaway export
    // cannot load an unbounded number of rows into memory.
    const charges = await prisma.rentCharge.findMany({
      where: ledgerWhere(filters, rentalScope),
      include: chargeInclude,
      orderBy: [{ dueDate: 'desc' }, { createdAt: 'desc' }],
      take: 10000,
    });
    const header = ['chargeId', 'period', 'dueDate', 'rental', 'unit', 'tenant', 'leaseId', 'amountDue', 'amountPaid', 'outstanding', 'status', 'paidAt'];
    const rows = charges.map(serializeCharge).map((charge) => [
      charge.id,
      charge.period,
      charge.dueDate.slice(0, 10),
      charge.rentalTitle,
      charge.unitNumber ?? '',
      charge.tenantName,
      charge.leaseId,
      charge.amountDue.toFixed(2),
      charge.amountPaid.toFixed(2),
      charge.outstanding.toFixed(2),
      charge.status,
      charge.lastPaymentAt ? charge.lastPaymentAt.slice(0, 10) : '',
    ]);
    return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
  },
};

function csvCell(value: string): string {
  let text = String(value ?? '');
  // Spreadsheet formula injection: a tenant named "=cmd..." must not execute.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export type RentLedgerService = typeof rentLedgerService;
