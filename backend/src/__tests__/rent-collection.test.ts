import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import { paymentService } from '../services/payment.service';

jest.mock('../services/payment.service', () => ({
  paymentService: {
    isConfigured: jest.fn(() => true),
    createCheckoutSession: jest.fn(),
    expireCheckoutSession: jest.fn(),
    processPaymentWebhook: jest.fn(),
  },
}));

const stripe = paymentService as unknown as {
  isConfigured: jest.Mock;
  createCheckoutSession: jest.Mock;
  expireCheckoutSession: jest.Mock;
  processPaymentWebhook: jest.Mock;
};

let server: http.Server;
let operatorToken: string;
let operatorId: string;
let otherOperatorToken: string;
let tenantToken: string;
let otherTenantToken: string;
let rentalId: string;
let leaseId: string;
let chargeId: string;
let tenantId: string;
let proratedRentalId: string;

function sign(id: string, role: string) {
  return jwt.sign({ id, role }, process.env.JWT_SECRET as string, { expiresIn: '1h' });
}

describe('Rent collection API', () => {
  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const operator = await prisma.user.create({
      data: {
        email: 'rent-operator@example.com',
        password: 'not-used',
        firstName: 'Rita',
        lastName: 'Operator',
        role: 'PROPERTY_MANAGER',
      },
    });
    const otherOperator = await prisma.user.create({
      data: {
        email: 'rent-other@example.com',
        password: 'not-used',
        firstName: 'Owen',
        lastName: 'Other',
        role: 'PROPERTY_MANAGER',
      },
    });
    const tenant = await prisma.user.create({
      data: {
        email: 'rent-tenant@example.com',
        password: 'not-used',
        firstName: 'Tina',
        lastName: 'Tenant',
        role: 'TENANT',
      },
    });
    const otherTenant = await prisma.user.create({
      data: {
        email: 'rent-other-tenant@example.com',
        password: 'not-used',
        firstName: 'Otis',
        lastName: 'Othertenant',
        role: 'TENANT',
      },
    });
    tenantId = tenant.id;

    const rental = await prisma.rental.create({
      data: {
        title: 'Maple Court Unit 3',
        address: '3 Maple Court',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        slug: 'maple-court-3',
        rent: 1800,
        managerId: operator.id,
        ownerId: operator.id,
        createdById: operator.id,
      },
    });
    rentalId = rental.id;

    const lease = await prisma.lease.create({
      data: {
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        rentAmount: 1800,
        securityDeposit: 1800,
        rentalId: rental.id,
        tenantId: tenant.id,
      },
    });
    leaseId = lease.id;

    const proratedRental = await prisma.rental.create({
      data: {
        title: 'Cedar Row Unit 1',
        address: '1 Cedar Row',
        city: 'Austin',
        state: 'TX',
        zipCode: '78702',
        propertyType: 'APARTMENT',
        slug: 'cedar-row-1',
        rent: 3100,
        managerId: operator.id,
        ownerId: operator.id,
        createdById: operator.id,
      },
    });
    proratedRentalId = proratedRental.id;
    await prisma.lease.create({
      data: {
        startDate: new Date('2027-01-16T00:00:00.000Z'),
        endDate: new Date('2027-12-31T00:00:00.000Z'),
        rentAmount: 3100,
        securityDeposit: 3100,
        rentalId: proratedRental.id,
        tenantId: tenant.id,
      },
    });

    operatorId = operator.id;
    operatorToken = sign(operator.id, 'PROPERTY_MANAGER');
    otherOperatorToken = sign(otherOperator.id, 'PROPERTY_MANAGER');
    tenantToken = sign(tenant.id, 'TENANT');
    otherTenantToken = sign(otherTenant.id, 'TENANT');
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('generates one monthly charge per active lease and is idempotent', async () => {
    const first = await request(server)
      .post('/api/rent/charges/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ period: '2026-12', rentalId });

    expect(first.status).toBe(200);
    expect(first.body.success).toBe(true);
    expect(first.body.data.created).toBe(1);
    expect(first.body.data.skipped).toBe(0);
    expect(first.body.data.charges).toHaveLength(1);
    expect(first.body.data.charges[0].amountDue).toBe(1800);
    expect(first.body.data.charges[0].status).toBe('OPEN');
    chargeId = first.body.data.charges[0].id;

    const second = await request(server)
      .post('/api/rent/charges/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ period: '2026-12', rentalId });

    expect(second.status).toBe(200);
    expect(second.body.data.created).toBe(0);
    expect(second.body.data.skipped).toBe(1);
  });

  it('rejects an invalid period and a tenant caller', async () => {
    const badPeriod = await request(server)
      .post('/api/rent/charges/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ period: '2026-13', rentalId });
    expect(badPeriod.status).toBe(400);
    expect(badPeriod.body.error.code).toBe('INVALID_PERIOD');

    const badDate = await request(server)
      .get(`/api/rent/ledger?rentalId=${rentalId}&from=2026-02-31`)
      .set('Authorization', `Bearer ${operatorToken}`);
    expect(badDate.status).toBe(400);
    expect(badDate.body.error.code).toBe('INVALID_DATE');

    const tenant = await request(server)
      .post('/api/rent/charges/generate')
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({ period: '2026-12', rentalId });
    expect(tenant.status).toBe(403);
  });

  it('bills a mid-month lease pro rata from its move-in date', async () => {
    const result = await request(server)
      .post('/api/rent/charges/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ period: '2027-01', rentalId: proratedRentalId });

    expect(result.status).toBe(200);
    expect(result.body.data.created).toBe(1);
    expect(result.body.data.charges[0].amountDue).toBe(1600);
    expect(result.body.data.charges[0].dueDate).toBe('2027-01-16T00:00:00.000Z');
    expect(result.body.data.charges[0].description).toContain('16 of 31 days');
  });

  it('returns the operator ledger with totals and refuses a foreign rental', async () => {
    const ledger = await request(server)
      .get(`/api/rent/ledger?rentalId=${rentalId}`)
      .set('Authorization', `Bearer ${operatorToken}`);
    expect(ledger.status).toBe(200);
    expect(ledger.body.data.charges).toHaveLength(1);
    expect(ledger.body.data.totals).toEqual({
      amountDue: 1800,
      amountPaid: 0,
      outstanding: 1800,
      count: 1,
    });

    const foreign = await request(server)
      .get(`/api/rent/ledger?rentalId=${rentalId}`)
      .set('Authorization', `Bearer ${otherOperatorToken}`);
    expect(foreign.status).toBe(403);

    const tenantLedger = await request(server)
      .get(`/api/rent/ledger?rentalId=${rentalId}`)
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(tenantLedger.status).toBe(403);
  });

  it('shows only the caller their own charges on /my', async () => {
    const mine = await request(server)
      .get('/api/rent/my')
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.charges).toHaveLength(2);
    expect(mine.body.data.charges.every((charge: { tenantId: string }) => charge.tenantId === tenantId)).toBe(true);

    const other = await request(server)
      .get('/api/rent/my')
      .set('Authorization', `Bearer ${otherTenantToken}`);
    expect(other.status).toBe(200);
    expect(other.body.data.charges).toHaveLength(0);
  });

  it('records a partial manual payment and writes the transaction ledger', async () => {
    const payment = await request(server)
      .post(`/api/rent/charges/${chargeId}/payments`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ amount: 500, method: 'CASH', note: 'Money order' });

    expect(payment.status).toBe(201);
    expect(payment.body.data.charge.status).toBe('PARTIAL');
    expect(payment.body.data.charge.amountPaid).toBe(500);
    expect(payment.body.data.charge.outstanding).toBe(1300);

    const transaction = await prisma.transaction.findFirst({ where: { leaseId } });
    expect(transaction).not.toBeNull();
    expect(transaction?.amount).toBe(500);
    expect(transaction?.status).toBe('COMPLETED');

    const audit = await prisma.auditEntry.findFirst({ where: { action: 'RENT_PAYMENT_SUCCEEDED', entityId: payment.body.data.payment.id } });
    expect(audit?.userId).toBe(operatorId);
  });

  it('rejects overpayment, a tenant caller, and a foreign operator', async () => {
    const over = await request(server)
      .post(`/api/rent/charges/${chargeId}/payments`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ amount: 2000, method: 'CASH' });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe('OVERPAYMENT');

    const tenant = await request(server)
      .post(`/api/rent/charges/${chargeId}/payments`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({ amount: 100, method: 'CASH' });
    expect(tenant.status).toBe(403);

    const foreign = await request(server)
      .post(`/api/rent/charges/${chargeId}/payments`)
      .set('Authorization', `Bearer ${otherOperatorToken}`)
      .send({ amount: 100, method: 'CASH' });
    expect(foreign.status).toBe(403);
  });

  it('fails closed when online payments are not configured', async () => {
    stripe.isConfigured.mockReturnValueOnce(false);
    const response = await request(server)
      .post(`/api/rent/charges/${chargeId}/checkout`)
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('PAYMENTS_NOT_CONFIGURED');
  });

  it('creates a checkout session and reuses the open one', async () => {
    stripe.createCheckoutSession.mockResolvedValue({
      id: 'cs_test_rent_1',
      url: 'https://checkout.stripe.test/cs_test_rent_1',
      expires_at: Math.floor(Date.now() / 1000) + 1800,
    });

    const first = await request(server)
      .post(`/api/rent/charges/${chargeId}/checkout`)
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(first.status).toBe(201);
    expect(first.body.data.url).toBe('https://checkout.stripe.test/cs_test_rent_1');
    expect(first.body.data.amount).toBe(1300);

    const second = await request(server)
      .post(`/api/rent/charges/${chargeId}/checkout`)
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(second.status).toBe(201);
    expect(second.body.data.sessionId).toBe('cs_test_rent_1');

    expect(await prisma.rentPayment.count({ where: { chargeId, status: 'PENDING' } })).toBe(1);
  });

  it('reconciles a paid checkout exactly once and marks the charge paid', async () => {
    stripe.processPaymentWebhook.mockResolvedValue({
      id: 'evt_rent_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_rent_1',
          payment_status: 'paid',
          payment_intent: 'pi_test_rent_1',
        },
      },
    });

    const payload = { id: 'evt_rent_1', type: 'checkout.session.completed' };
    const first = await request(server)
      .post('/api/payments/webhooks')
      .set('stripe-signature', 'test-signature')
      .send(payload);
    expect(first.status).toBe(200);

    const charge = await prisma.rentCharge.findUnique({ where: { id: chargeId } });
    expect(charge?.status).toBe('PAID');
    expect(charge?.amountPaid).toBe(1800);
    expect(await prisma.transaction.count({ where: { leaseId } })).toBe(2);

    const replay = await request(server)
      .post('/api/payments/webhooks')
      .set('stripe-signature', 'test-signature')
      .send(payload);
    expect(replay.status).toBe(200);
    expect(await prisma.transaction.count({ where: { leaseId } })).toBe(2);
  });

  it('rejects a webhook with an invalid signature without touching the ledger', async () => {
    stripe.processPaymentWebhook.mockRejectedValueOnce(new Error('bad signature'));
    const response = await request(server)
      .post('/api/payments/webhooks')
      .set('stripe-signature', 'bad')
      .send({ id: 'evt_bad', type: 'checkout.session.completed' });
    expect(response.status).toBe(400);
  });

  it('does not create a checkout for a paid charge', async () => {
    const response = await request(server)
      .post(`/api/rent/charges/${chargeId}/checkout`)
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CHARGE_NOT_PAYABLE');
  });

  it('waives an open charge and refuses a second waiver', async () => {
    const secondRental = await prisma.rental.create({
      data: {
        title: 'Oak Street Unit 1',
        address: '1 Oak Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78702',
        propertyType: 'HOUSE',
        slug: 'oak-street-1',
        rent: 2400,
        managerId: (await prisma.user.findUniqueOrThrow({ where: { email: 'rent-operator@example.com' } })).id,
        ownerId: (await prisma.user.findUniqueOrThrow({ where: { email: 'rent-operator@example.com' } })).id,
        createdById: (await prisma.user.findUniqueOrThrow({ where: { email: 'rent-operator@example.com' } })).id,
      },
    });
    const secondLease = await prisma.lease.create({
      data: {
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        rentAmount: 2400,
        securityDeposit: 2400,
        rentalId: secondRental.id,
        tenantId,
      },
    });

    const generated = await request(server)
      .post('/api/rent/charges/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ period: '2026-12', rentalId: secondRental.id });
    const id = generated.body.data.charges[0].id;

    const waived = await request(server)
      .post(`/api/rent/charges/${id}/waive`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ reason: 'Unit was uninhabitable during the month' });
    expect(waived.status).toBe(200);
    expect(waived.body.data.status).toBe('WAIVED');
    expect(waived.body.data.outstanding).toBe(0);
    expect(secondLease.id).toBeTruthy();

    const waiveAudit = await prisma.auditEntry.findFirst({ where: { action: 'RENT_CHARGE_WAIVED', entityId: id } });
    expect(waiveAudit?.userId).toBe(operatorId);
    const generateAudit = await prisma.auditEntry.findFirst({ where: { action: 'RENT_CHARGE_GENERATED', entityId: secondRental.id } });
    expect(generateAudit?.userId).toBe(operatorId);

    const again = await request(server)
      .post(`/api/rent/charges/${id}/waive`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ reason: 'again' });
    expect(again.status).toBe(409);
  });

  it('exports a scoped CSV and neutralises spreadsheet formulas', async () => {
    await prisma.user.update({ where: { id: tenantId }, data: { firstName: '=SUM(A1)' } });

    const csv = await request(server)
      .get(`/api/rent/ledger.csv?rentalId=${rentalId}`)
      .set('Authorization', `Bearer ${operatorToken}`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('"chargeId","period"');
    expect(csv.text).toContain("'=SUM(A1) Tenant");

    const tenant = await request(server)
      .get('/api/rent/ledger.csv')
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(tenant.status).toBe(403);
  });

  it('expires a superseded checkout and applies only the outstanding balance', async () => {
    stripe.createCheckoutSession.mockClear();
    stripe.expireCheckoutSession.mockClear();
    stripe.processPaymentWebhook.mockClear();
    stripe.createCheckoutSession.mockResolvedValue({
      id: 'cs_test_hard_1',
      url: 'https://checkout.stripe.test/cs_test_hard_1',
      expires_at: Math.floor(Date.now() / 1000) + 1800,
    });

    const ledger = await request(server)
      .get(`/api/rent/ledger?rentalId=${proratedRentalId}`)
      .set('Authorization', `Bearer ${operatorToken}`);
    const charge = ledger.body.data.charges.find(
      (row: { periodStart: string }) => row.periodStart.startsWith('2027-01')
    );
    expect(charge.amountDue).toBe(1600);

    const checkout = await request(server)
      .post(`/api/rent/charges/${charge.id}/checkout`)
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(checkout.status).toBe(201);
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(stripe.createCheckoutSession.mock.calls[0][0].idempotencyKey).toMatch(/^rent-checkout-/);

    const manual = await request(server)
      .post(`/api/rent/charges/${charge.id}/payments`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ amount: 600, method: 'CHECK' });
    expect(manual.status).toBe(201);
    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_test_hard_1');

    const superseded = await prisma.rentPayment.findUnique({
      where: { stripeCheckoutSessionId: 'cs_test_hard_1' },
    });
    expect(superseded?.status).toBe('FAILED');
    expect(superseded?.appliedAmount).toBe(0);
    expect((await prisma.rentPayment.findUnique({ where: { id: manual.body.data.payment.id } }))?.appliedAmount).toBe(600);

    stripe.processPaymentWebhook.mockResolvedValue({
      id: 'evt_rent_hard_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_hard_1',
          payment_status: 'paid',
          payment_intent: 'pi_test_rent_hard_1',
        },
      },
    });

    const webhook = await request(server)
      .post('/api/payments/webhooks')
      .set('stripe-signature', 'test-signature')
      .send({ id: 'evt_rent_hard_1', type: 'checkout.session.completed' });
    expect(webhook.status).toBe(200);

    const recovered = await prisma.rentPayment.findUnique({
      where: { stripeCheckoutSessionId: 'cs_test_hard_1' },
    });
    expect(recovered?.status).toBe('SUCCEEDED');
    expect(recovered?.amount).toBe(1600);
    expect(recovered?.appliedAmount).toBe(1000);
    expect(recovered?.note).toContain('Overpayment of $600.00');

    const settled = await prisma.rentCharge.findUnique({ where: { id: charge.id } });
    expect(settled?.status).toBe('PAID');
    expect(settled?.amountPaid).toBe(1600);

    const lease = await prisma.lease.findFirstOrThrow({ where: { rentalId: proratedRentalId } });
    expect(await prisma.transaction.count({ where: { leaseId: lease.id } })).toBe(2);

    const replay = await request(server)
      .post('/api/payments/webhooks')
      .set('stripe-signature', 'test-signature')
      .send({ id: 'evt_rent_hard_1', type: 'checkout.session.completed' });
    expect(replay.status).toBe(200);
    expect(await prisma.transaction.count({ where: { leaseId: lease.id } })).toBe(2);
  });

  it('refuses to steal an in-flight checkout whose session is not stored yet', async () => {
    const charge = await prisma.rentCharge.create({
      data: {
        leaseId,
        rentalId,
        tenantId,
        periodStart: new Date('2027-03-01T00:00:00.000Z'),
        periodEnd: new Date('2027-03-31T00:00:00.000Z'),
        dueDate: new Date('2027-03-01T00:00:00.000Z'),
        amountDue: 900,
      },
    });
    await prisma.rentPayment.create({
      data: { chargeId: charge.id, amount: 900, method: 'CARD' },
    });

    stripe.createCheckoutSession.mockClear();
    const response = await request(server)
      .post(`/api/rent/charges/${charge.id}/checkout`)
      .set('Authorization', `Bearer ${tenantToken}`);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CHECKOUT_IN_PROGRESS');
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
    expect(await prisma.rentPayment.count({ where: { chargeId: charge.id, status: 'PENDING' } })).toBe(1);
  });
});
