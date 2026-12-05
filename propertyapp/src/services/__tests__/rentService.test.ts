// `api` imports secureStorage, which imports AsyncStorage's native module.
// Jest has no native runtime, so install the package's documented mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { api, ApiError } from '../api';
import {
  isPaymentsNotConfigured,
  RentCharge,
  rentService,
  RentPaymentNotConfiguredError,
} from '../rentService';

const charge: RentCharge = {
  id: 'charge-1',
  leaseId: 'lease-1',
  rentalId: 'rental-1',
  tenantId: 'tenant-1',
  tenantName: 'Test Tenant',
  tenantEmail: 'tenant@example.com',
  rentalTitle: 'Maple Court',
  unitNumber: '4B',
  period: '2026-12',
  periodStart: '2026-12-01T00:00:00.000Z',
  periodEnd: '2026-12-31T00:00:00.000Z',
  dueDate: '2026-12-01T00:00:00.000Z',
  amountDue: 1800,
  amountPaid: 500,
  outstanding: 1300,
  status: 'PARTIAL',
  description: 'December rent',
  waivedReason: null,
  lastPaymentAt: '2026-12-02T00:00:00.000Z',
  lastPaymentMethod: 'card',
};

const totals = {
  amountDue: 1800,
  amountPaid: 500,
  outstanding: 1300,
  count: 1,
};

describe('rentService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getMyRent', () => {
    it('unwraps the charges/totals envelope', async () => {
      jest.spyOn(api, 'get').mockResolvedValue({
        success: true,
        data: { charges: [charge], totals },
      });

      const ledger = await rentService.getMyRent();

      expect(api.get).toHaveBeenCalledWith('/rent/my');
      expect(ledger.charges).toEqual([charge]);
      expect(ledger.totals).toEqual(totals);
    });

    it('accepts a bare payload and fills in missing totals', async () => {
      jest.spyOn(api, 'get').mockResolvedValue({ charges: [charge] });

      const ledger = await rentService.getMyRent();

      expect(ledger.charges).toEqual([charge]);
      expect(ledger.totals).toEqual({
        amountDue: 0,
        amountPaid: 0,
        outstanding: 0,
        count: 1,
      });
    });

    it('rejects a malformed ledger', async () => {
      jest.spyOn(api, 'get').mockResolvedValue({ data: {} });

      await expect(rentService.getMyRent()).rejects.toThrow(
        'The rent ledger response was malformed.'
      );
    });
  });

  describe('createCheckout', () => {
    it('posts to the charge checkout endpoint and returns the session', async () => {
      const session = {
        url: 'https://pay.example.com/session/abc',
        sessionId: 'cs_test_123',
        paymentId: 'pay_123',
        amount: 1300,
      };
      jest.spyOn(api, 'post').mockResolvedValue({ success: true, data: session });

      await expect(
        rentService.createCheckout('charge/with space')
      ).resolves.toEqual(session);

      expect(api.post).toHaveBeenCalledWith(
        '/rent/charges/charge%2Fwith%20space/checkout'
      );
    });

    it('maps 503 PAYMENTS_NOT_CONFIGURED to a calm, typed error', async () => {
      jest
        .spyOn(api, 'post')
        .mockRejectedValue(
          new ApiError(
            'Online rent payment is not configured for this deployment.',
            503,
            'PAYMENTS_NOT_CONFIGURED'
          )
        );

      await expect(rentService.createCheckout('charge-1')).rejects.toBeInstanceOf(
        RentPaymentNotConfiguredError
      );
    });

    it('rethrows transient payment errors unchanged', async () => {
      const providerError = new ApiError(
        'The payment provider is temporarily unavailable.',
        502,
        'PAYMENT_PROVIDER_UNAVAILABLE'
      );
      jest.spyOn(api, 'post').mockRejectedValue(providerError);

      await expect(rentService.createCheckout('charge-1')).rejects.toBe(
        providerError
      );
    });

    it('rejects a session that has no checkout URL', async () => {
      jest
        .spyOn(api, 'post')
        .mockResolvedValue({ data: { sessionId: 'cs_1', paymentId: 'pay_1', amount: 1300 } });

      await expect(rentService.createCheckout('charge-1')).rejects.toThrow(
        'The payment provider did not return a checkout URL.'
      );
    });
  });

  describe('isPaymentsNotConfigured', () => {
    it('recognizes the typed error, the machine code, and a 503', () => {
      expect(isPaymentsNotConfigured(new RentPaymentNotConfiguredError())).toBe(true);
      expect(
        isPaymentsNotConfigured(new ApiError('not configured', 503))
      ).toBe(true);
      expect(
        isPaymentsNotConfigured(new ApiError('not configured', 503, 'PAYMENTS_NOT_CONFIGURED'))
      ).toBe(true);
    });

    it('does not classify transient provider failures as unconfigured', () => {
      expect(
        isPaymentsNotConfigured(
          new ApiError('provider down', 502, 'PAYMENT_PROVIDER_UNAVAILABLE')
        )
      ).toBe(false);
      expect(isPaymentsNotConfigured(new Error('network'))).toBe(false);
    });
  });
});
