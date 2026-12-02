import { paymentService } from './payment.service';

// `payment.service` constructs its own Stripe client at import time, so mocking
// the module as a singleton is what makes assertions against that client's
// methods meaningful (a second `new Stripe(...)` in the test would be a different
// mock instance). `processPayment` no longer exists on the service; the current
// payment-processing entry point is `createPaymentIntent`.
jest.mock('stripe', () => {
  const instance = {
    paymentIntents: { create: jest.fn() },
    customers: { create: jest.fn() },
  };
  return { __esModule: true, default: jest.fn(() => instance), instance };
});

const stripeMock = jest.requireMock('stripe').instance as {
  paymentIntents: { create: jest.Mock };
};

describe('Payment Service', () => {
  it('should process a payment', async () => {
    stripeMock.paymentIntents.create.mockResolvedValue({
      id: 'pi_123456789',
      status: 'requires_payment_method',
    });

    const paymentIntent = await paymentService.createPaymentIntent(1000, 'usd', 'cus_123');

    expect(stripeMock.paymentIntents.create).toHaveBeenCalledWith({
      amount: 1000,
      currency: 'usd',
      customer: 'cus_123',
    });
    expect(paymentIntent).toEqual({
      id: 'pi_123456789',
      status: 'requires_payment_method',
    });
  });
});
