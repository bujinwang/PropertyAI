import api from './api';

export type RentChargeStatus = 'OPEN' | 'PARTIAL' | 'PAID' | 'WAIVED' | 'VOID';
export type RentPaymentMethod = 'CARD' | 'BANK_TRANSFER' | 'CASH' | 'CHECK' | 'OTHER';
export type RentPaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export interface RentCharge {
  id: string;
  leaseId: string;
  rentalId: string;
  tenantId: string;
  tenantName: string;
  tenantEmail: string;
  rentalTitle: string;
  unitNumber: string | null;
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
  lastPaymentMethod: RentPaymentMethod | null;
}

export interface RentLedgerTotals {
  amountDue: number;
  amountPaid: number;
  outstanding: number;
  count: number;
}

export interface RentLedgerFiltersEcho {
  rentalId: string | null;
  from: string | null;
  to: string | null;
  status: RentChargeStatus | null;
  limit: number;
}

export interface RentLedger {
  charges: RentCharge[];
  totals: RentLedgerTotals;
  filters: RentLedgerFiltersEcho;
}

export interface RentLedgerFilters {
  rentalId?: string;
  from?: string;
  to?: string;
}

export interface GenerateRentChargesPayload {
  period: string;
  rentalId?: string;
}

export interface GenerateRentChargesResponse {
  period: string;
  created: number;
  skipped: number;
  charges: RentCharge[];
}

export interface RecordRentPaymentPayload {
  amount: number;
  method: RentPaymentMethod;
  note?: string;
}

export interface RecordedRentPayment {
  id: string;
  amount: number;
  method: RentPaymentMethod;
  status: RentPaymentStatus;
  paidAt: string | null;
  transactionId: string | null;
}

export interface RecordRentPaymentResponse {
  charge: RentCharge;
  payment: RecordedRentPayment;
  transactionId: string;
}

export interface RentCheckoutSession {
  url: string;
  sessionId: string | null;
  paymentId: string;
  amount: number;
  expiresAt: string | null;
}

/**
 * Mutations return a discriminated result instead of throwing so dialogs can
 * explain backend validation, permission, and provider states without losing
 * the specific error code.
 */
export type RentActionResult<T> =
  | { outcome: 'success'; data: T }
  | { outcome: 'invalid'; code: string; message: string }
  | { outcome: 'conflict'; code: string; message: string }
  | { outcome: 'unavailable'; code: string; message: string }
  | { outcome: 'forbidden'; code: string; message: string }
  | { outcome: 'notFound'; code: string; message: string }
  | { outcome: 'error'; code: string; status: number | null; message: string };

export type GenerateRentChargesResult = RentActionResult<GenerateRentChargesResponse>;
export type RecordRentPaymentResult = RentActionResult<RecordRentPaymentResponse>;
export type RentCheckoutResult = RentActionResult<RentCheckoutSession>;
export type WaiveRentChargeResult = RentActionResult<RentCharge>;

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown };
  message?: unknown;
}

interface ErrorEnvelope {
  response?: { status?: number; data?: unknown };
  message?: unknown;
}

interface FailureDetails {
  status: number | null;
  code: string;
  message: string;
}

function unwrap<T>(payload: ApiEnvelope<T> | null | undefined): T {
  if (!payload || payload.success !== true) {
    throw new Error('The server returned an unexpected response.');
  }
  if (payload.data === undefined) {
    throw new Error('The server returned no data.');
  }
  return payload.data;
}

function describeFailure(error: unknown, fallback: string): FailureDetails {
  const candidate = error as ErrorEnvelope | null;
  const status =
    typeof candidate?.response?.status === 'number' ? candidate.response.status : null;
  const body = candidate?.response?.data;

  let code = 'REQUEST_FAILED';
  let message: string | null = null;

  if (body && typeof body === 'object') {
    const record = body as ErrorBody;
    if (record.error && typeof record.error === 'object') {
      if (typeof record.error.code === 'string' && record.error.code.trim() !== '') {
        code = record.error.code;
      }
      if (typeof record.error.message === 'string' && record.error.message.trim() !== '') {
        message = record.error.message;
      }
    }
    if (!message && typeof record.message === 'string' && record.message.trim() !== '') {
      message = record.message;
    }
  }

  if (!message) {
    if (status === 403) {
      message = 'You do not have permission to manage rent collection.';
    } else if (status === 404) {
      message = 'The requested rent record could not be found.';
    } else if (status === 409) {
      message = 'This charge cannot be changed in its current state.';
    } else if (status === 502 || status === 503) {
      message = 'Online rent payments are not available right now.';
    } else if (status === null && typeof candidate?.message === 'string' && candidate.message.trim() !== '') {
      message = candidate.message;
    } else {
      message = fallback;
    }
  }

  return { status, code, message };
}

function mapFailure<T>(error: unknown, fallback: string): RentActionResult<T> {
  const { status, code, message } = describeFailure(error, fallback);

  if (status === 400 || status === 422) {
    return { outcome: 'invalid', code, message };
  }
  if (status === 409) {
    return { outcome: 'conflict', code, message };
  }
  if (status === 502 || status === 503) {
    return { outcome: 'unavailable', code, message };
  }
  if (status === 401 || status === 403) {
    return { outcome: 'forbidden', code, message };
  }
  if (status === 404) {
    return { outcome: 'notFound', code, message };
  }
  return { outcome: 'error', code, status, message };
}

function buildLedgerParams(filters: RentLedgerFilters): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.rentalId) params.rentalId = filters.rentalId;
  if (filters.from) params.from = filters.from;
  if (filters.to) params.to = filters.to;
  return params;
}

/**
 * Convert a YYYY-MM billing month to the inclusive date-only range the ledger
 * API expects. Returns null for malformed values so the page can show a
 * validation message instead of requesting a bad range.
 */
export function monthToDateRange(month: string): { from: string; to: string } | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return null;
  }
  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return {
    from: month + '-01',
    to: month + '-' + String(lastDay).padStart(2, '0'),
  };
}

export function isRentChargePayable(charge: RentCharge): boolean {
  return (charge.status === 'OPEN' || charge.status === 'PARTIAL') && charge.outstanding > 0.005;
}

export function isRentChargeWaivable(charge: RentCharge): boolean {
  return isRentChargePayable(charge);
}

export async function getRentLedger(filters: RentLedgerFilters = {}): Promise<RentLedger> {
  try {
    const response = await api.get<ApiEnvelope<RentLedger>>('/rent/ledger', {
      params: buildLedgerParams(filters),
    });
    return unwrap(response.data);
  } catch (error) {
    throw new Error(describeFailure(error, 'Failed to load the rent ledger.').message);
  }
}

export async function generateRentCharges(
  payload: GenerateRentChargesPayload
): Promise<GenerateRentChargesResult> {
  try {
    const response = await api.post<ApiEnvelope<GenerateRentChargesResponse>>(
      '/rent/charges/generate',
      payload
    );
    return { outcome: 'success', data: unwrap(response.data) };
  } catch (error) {
    return mapFailure(error, 'Failed to generate rent charges.');
  }
}

export async function recordRentPayment(
  chargeId: string,
  payload: RecordRentPaymentPayload
): Promise<RecordRentPaymentResult> {
  try {
    const response = await api.post<ApiEnvelope<RecordRentPaymentResponse>>(
      '/rent/charges/' + encodeURIComponent(chargeId) + '/payments',
      payload
    );
    return { outcome: 'success', data: unwrap(response.data) };
  } catch (error) {
    return mapFailure(error, 'Failed to record the rent payment.');
  }
}

export async function createRentCheckout(chargeId: string): Promise<RentCheckoutResult> {
  try {
    const response = await api.post<ApiEnvelope<RentCheckoutSession>>(
      '/rent/charges/' + encodeURIComponent(chargeId) + '/checkout'
    );
    return { outcome: 'success', data: unwrap(response.data) };
  } catch (error) {
    return mapFailure(error, 'Failed to create a payment link.');
  }
}

export async function waiveRentCharge(
  chargeId: string,
  reason: string
): Promise<WaiveRentChargeResult> {
  try {
    const response = await api.post<ApiEnvelope<RentCharge>>(
      '/rent/charges/' + encodeURIComponent(chargeId) + '/waive',
      { reason }
    );
    return { outcome: 'success', data: unwrap(response.data) };
  } catch (error) {
    return mapFailure(error, 'Failed to waive the rent charge.');
  }
}

export async function downloadRentLedgerCsv(filters: RentLedgerFilters = {}): Promise<Blob> {
  try {
    const response = await api.get<Blob>('/rent/ledger.csv', {
      params: buildLedgerParams(filters),
      responseType: 'blob',
    });
    if (!(response.data instanceof Blob)) {
      throw new Error('The rent ledger export returned an unexpected response.');
    }
    return response.data;
  } catch (error) {
    throw new Error(describeFailure(error, 'Failed to export the rent ledger.').message);
  }
}

export default {
  getRentLedger,
  generateRentCharges,
  recordRentPayment,
  createRentCheckout,
  waiveRentCharge,
  downloadRentLedgerCsv,
  monthToDateRange,
  isRentChargePayable,
  isRentChargeWaivable,
};
