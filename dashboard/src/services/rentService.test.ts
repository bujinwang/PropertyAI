/**
 * Contract tests for the rent-collection client. The axios instance is mocked,
 * so these assert URL/body wiring and the discriminated result mapping rather
 * than querying a real ledger.
 */
jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

import api from './api';
import {
  createRentCheckout,
  downloadRentLedgerCsv,
  generateRentCharges,
  getRentLedger,
  isRentChargePayable,
  monthToDateRange,
  recordRentPayment,
  waiveRentCharge,
  type RecordRentPaymentResponse,
  type RentCharge,
  type RentLedger,
} from './rentService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });
const httpError = (status: number, data: unknown) => ({ response: { status, data } });

const charge: RentCharge = {
  id: 'charge-1',
  leaseId: 'lease-1',
  rentalId: 'rental-1',
  tenantId: 'tenant-1',
  tenantName: 'Ada Lovelace',
  tenantEmail: 'ada@example.com',
  rentalTitle: 'Maple Court',
  unitNumber: '4B',
  period: '2026-12',
  periodStart: '2026-12-01',
  periodEnd: '2026-12-31',
  dueDate: '2026-12-15T00:00:00.000Z',
  amountDue: 2000,
  amountPaid: 500,
  outstanding: 1500,
  status: 'PARTIAL',
  description: 'December rent',
  waivedReason: null,
  lastPaymentAt: '2026-12-02T00:00:00.000Z',
  lastPaymentMethod: 'CASH',
};

const ledger: RentLedger = {
  charges: [charge],
  totals: { amountDue: 2000, amountPaid: 500, outstanding: 1500, count: 1 },
  filters: {
    rentalId: 'rental-1',
    from: '2026-12-01',
    to: '2026-12-31',
    status: null,
    limit: 500,
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('getRentLedger', () => {
  it('requests the ledger with rental and date filters and unwraps the envelope', async () => {
    mockedGet.mockResolvedValue(envelope(ledger));

    const result = await getRentLedger({
      rentalId: 'rental-1',
      from: '2026-12-01',
      to: '2026-12-31',
    });

    expect(mockedGet).toHaveBeenCalledWith('/rent/ledger', {
      params: { rentalId: 'rental-1', from: '2026-12-01', to: '2026-12-31' },
    });
    expect(result).toEqual(ledger);
  });

  it('omits empty filters and throws the backend message on failure', async () => {
    mockedGet.mockRejectedValueOnce(
      httpError(403, {
        success: false,
        error: { code: 'FORBIDDEN', message: 'Operator access required.' },
      })
    );

    await expect(getRentLedger()).rejects.toThrow('Operator access required.');
    expect(mockedGet).toHaveBeenCalledWith('/rent/ledger', { params: {} });
  });
});

describe('generateRentCharges', () => {
  it('posts the period and rental and returns the generated summary', async () => {
    const generated = { period: '2026-12', created: 1, skipped: 0, charges: [charge] };
    mockedPost.mockResolvedValue(envelope(generated));

    const result = await generateRentCharges({ period: '2026-12', rentalId: 'rental-1' });

    expect(mockedPost).toHaveBeenCalledWith('/rent/charges/generate', {
      period: '2026-12',
      rentalId: 'rental-1',
    });
    expect(result).toEqual({ outcome: 'success', data: generated });
  });

  it('maps a 400 invalid period to an invalid result', async () => {
    mockedPost.mockRejectedValue(
      httpError(400, {
        success: false,
        error: { code: 'INVALID_PERIOD', message: 'period must be YYYY-MM.' },
      })
    );

    await expect(generateRentCharges({ period: 'bad' })).resolves.toEqual({
      outcome: 'invalid',
      code: 'INVALID_PERIOD',
      message: 'period must be YYYY-MM.',
    });
  });
});

describe('recordRentPayment', () => {
  it('posts the payment body and returns the updated charge and payment', async () => {
    const recorded: RecordRentPaymentResponse = {
      charge: { ...charge, amountPaid: 2000, outstanding: 0, status: 'PAID' },
      payment: {
        id: 'payment-1',
        amount: 1500,
        method: 'CASH',
        status: 'SUCCEEDED',
        paidAt: '2026-12-05T00:00:00.000Z',
        transactionId: 'txn-1',
      },
      transactionId: 'txn-1',
    };
    mockedPost.mockResolvedValue(envelope(recorded));

    const result = await recordRentPayment('charge-1', {
      amount: 1500,
      method: 'CASH',
      note: 'December balance',
    });

    expect(mockedPost).toHaveBeenCalledWith('/rent/charges/charge-1/payments', {
      amount: 1500,
      method: 'CASH',
      note: 'December balance',
    });
    expect(result).toEqual({ outcome: 'success', data: recorded });
  });

  it('maps a 409 already-paid response to a conflict result', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: { code: 'CHARGE_ALREADY_PAID', message: 'This charge is already paid.' },
      })
    );

    await expect(recordRentPayment('charge-1', { amount: 1, method: 'CASH' })).resolves.toEqual({
      outcome: 'conflict',
      code: 'CHARGE_ALREADY_PAID',
      message: 'This charge is already paid.',
    });
  });
});

describe('createRentCheckout', () => {
  it('returns the checkout URL and session details', async () => {
    const session = {
      url: 'https://checkout.stripe.com/c/pay/test-session',
      sessionId: 'cs_test_123',
      paymentId: 'payment-1',
      amount: 1500,
      expiresAt: '2026-12-05T01:00:00.000Z',
    };
    mockedPost.mockResolvedValue(envelope(session));

    const result = await createRentCheckout('charge-1');

    expect(mockedPost).toHaveBeenCalledWith('/rent/charges/charge-1/checkout');
    expect(result).toEqual({ outcome: 'success', data: session });
  });

  it('maps 503 payments-not-configured to an unavailable result', async () => {
    mockedPost.mockRejectedValue(
      httpError(503, {
        success: false,
        error: {
          code: 'PAYMENTS_NOT_CONFIGURED',
          message: 'Online card payments are not configured.',
        },
      })
    );

    await expect(createRentCheckout('charge-1')).resolves.toEqual({
      outcome: 'unavailable',
      code: 'PAYMENTS_NOT_CONFIGURED',
      message: 'Online card payments are not configured.',
    });
  });
});

describe('waiveRentCharge', () => {
  it('posts the reason and returns the waived charge', async () => {
    const waived: RentCharge = {
      ...charge,
      status: 'WAIVED',
      waivedReason: 'Hardship approved by management.',
      outstanding: 1500,
    };
    mockedPost.mockResolvedValue(envelope(waived));

    const result = await waiveRentCharge('charge-1', 'Hardship approved by management.');

    expect(mockedPost).toHaveBeenCalledWith('/rent/charges/charge-1/waive', {
      reason: 'Hardship approved by management.',
    });
    expect(result).toEqual({ outcome: 'success', data: waived });
  });

  it('maps a 400 missing reason to an invalid result', async () => {
    mockedPost.mockRejectedValue(
      httpError(400, {
        success: false,
        error: { code: 'REASON_REQUIRED', message: 'A waive reason is required.' },
      })
    );

    await expect(waiveRentCharge('charge-1', '')).resolves.toEqual({
      outcome: 'invalid',
      code: 'REASON_REQUIRED',
      message: 'A waive reason is required.',
    });
  });
});

describe('downloadRentLedgerCsv', () => {
  it('requests a blob with the same ledger filters', async () => {
    const blob = new Blob(['id,amountDue\ncharge-1,2000'], { type: 'text/csv' });
    mockedGet.mockResolvedValue({ data: blob });

    const result = await downloadRentLedgerCsv({
      rentalId: 'rental-1',
      from: '2026-12-01',
      to: '2026-12-31',
    });

    expect(mockedGet).toHaveBeenCalledWith('/rent/ledger.csv', {
      params: { rentalId: 'rental-1', from: '2026-12-01', to: '2026-12-31' },
      responseType: 'blob',
    });
    expect(result).toBe(blob);
  });

  it('throws a usable message when the export is rejected', async () => {
    mockedGet.mockRejectedValue(
      httpError(403, {
        success: false,
        error: { code: 'FORBIDDEN', message: 'Operator access required.' },
      })
    );

    await expect(downloadRentLedgerCsv()).rejects.toThrow('Operator access required.');
  });
});

describe('monthToDateRange', () => {
  it('returns the first and last day of the month', () => {
    expect(monthToDateRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('handles a leap-year February', () => {
    expect(monthToDateRange('2024-02')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
  });

  it('rejects malformed months', () => {
    expect(monthToDateRange('2026-13')).toBeNull();
    expect(monthToDateRange('2026-1')).toBeNull();
    expect(monthToDateRange('')).toBeNull();
  });
});

describe('isRentChargePayable', () => {
  it('is true only for open or partial charges with an outstanding balance', () => {
    expect(isRentChargePayable(charge)).toBe(true);
    expect(isRentChargePayable({ ...charge, status: 'PAID', outstanding: 0 })).toBe(false);
    expect(isRentChargePayable({ ...charge, status: 'WAIVED' })).toBe(false);
  });
});
