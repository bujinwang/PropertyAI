import { api, ApiEnvelope, unwrap } from './api';

/**
 * Tenant rent ledger client.
 *
 * Mirrors the contract in `backend/src/controllers/rent.controller.ts`:
 *   GET  /rent/my                    -> { charges, totals }
 *   POST /rent/charges/:id/checkout  -> { url, sessionId, paymentId, amount }
 *                                       (503 PAYMENTS_NOT_CONFIGURED when the
 *                                        deployment has no payment provider)
 *
 * Checkout is intentionally provider-agnostic here: the API returns a hosted
 * payment URL, so the app only has to hand it to `Linking.openURL`. No Stripe
 * SDK (or any other payment SDK) is bundled.
 */

export type RentChargeStatus = 'OPEN' | 'PARTIAL' | 'PAID' | 'WAIVED' | 'VOID';

/** One monthly rent obligation, already serialized by the backend. */
export interface RentCharge {
  id: string;
  leaseId: string;
  rentalId: string;
  tenantId: string;
  tenantName: string;
  tenantEmail: string;
  rentalTitle: string;
  unitNumber: string | null;
  /** Billing month, formatted as `YYYY-MM` (e.g. `2026-12`). */
  period: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  amountDue: number;
  amountPaid: number;
  outstanding: number;
  status: RentChargeStatus;
  description: string | null;
  waivedReason: string | null;
  lastPaymentAt: string | null;
  lastPaymentMethod: string | null;
}

export interface RentLedgerTotals {
  amountDue: number;
  amountPaid: number;
  outstanding: number;
  count: number;
}

export interface RentLedger {
  charges: RentCharge[];
  totals: RentLedgerTotals;
}

/** Hosted checkout session returned by POST /rent/charges/:id/checkout. */
export interface RentCheckoutSession {
  url: string;
  sessionId: string | null;
  paymentId: string;
  amount: number;
  expiresAt?: string | null;
}

/**
 * Raised when the deployment has online payments switched off (HTTP 503,
 * code PAYMENTS_NOT_CONFIGURED). Callers show a calm "pay another way" note
 * instead of the generic network-failure copy.
 */
export class RentPaymentNotConfiguredError extends Error {
  constructor(
    message = 'Online rent payment is not configured for this property.'
  ) {
    super(message);
    this.name = 'RentPaymentNotConfiguredError';
  }
}

/**
 * The api service rejects with `ApiError` (which carries status/code) for
 * most failures, but older call paths may produce a bare Error. Read the
 * optional fields without assuming the class is present.
 */
function asHttpError(error: unknown): { status?: number; code?: string } {
  if (error && typeof error === 'object') {
    const candidate = error as { status?: unknown; code?: unknown };
    return {
      status: typeof candidate.status === 'number' ? candidate.status : undefined,
      code: typeof candidate.code === 'string' ? candidate.code : undefined,
    };
  }
  return {};
}

export function isPaymentsNotConfigured(error: unknown): boolean {
  if (error instanceof RentPaymentNotConfiguredError) return true;
  const { status, code } = asHttpError(error);
  // A 503 from this endpoint only means the deployment has no payment provider.
  return code === 'PAYMENTS_NOT_CONFIGURED' || status === 503;
}

function normalizeLedger(body: ApiEnvelope<RentLedger> | RentLedger): RentLedger {
  const ledger = unwrap(body);
  if (!ledger || !Array.isArray(ledger.charges)) {
    throw new Error('The rent ledger response was malformed.');
  }
  return {
    charges: ledger.charges,
    totals: ledger.totals ?? {
      amountDue: 0,
      amountPaid: 0,
      outstanding: 0,
      count: ledger.charges.length,
    },
  };
}

export const rentService = {
  /** GET /rent/my — the signed-in tenant's charges and totals. */
  async getMyRent(): Promise<RentLedger> {
    const body = await api.get<ApiEnvelope<RentLedger> | RentLedger>('/rent/my');
    return normalizeLedger(body);
  },

  /**
   * POST /rent/charges/:id/checkout — create (or reuse) a hosted checkout
   * session for the remaining balance of one charge.
   */
  async createCheckout(chargeId: string): Promise<RentCheckoutSession> {
    try {
      const body = await api.post<ApiEnvelope<RentCheckoutSession> | RentCheckoutSession>(
        `/rent/charges/${encodeURIComponent(chargeId)}/checkout`
      );
      const session = unwrap(body);
      if (!session || typeof session.url !== 'string' || !session.url) {
        throw new Error('The payment provider did not return a checkout URL.');
      }
      return session;
    } catch (error) {
      if (isPaymentsNotConfigured(error)) {
        throw new RentPaymentNotConfiguredError();
      }
      throw error;
    }
  },
};

export default rentService;
