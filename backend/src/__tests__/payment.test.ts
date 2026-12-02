import { TransactionStatus } from '@prisma/client';
import { paymentService } from '../services/payment.service';

// `payment.service` creates its own Prisma client at import time, so the module
// has to be mocked and every `new PrismaClient()` handed the same fake. The real
// enums are kept (`...actual`) because the service compares against
// `TransactionStatus` at runtime.
jest.mock('@prisma/client', () => {
  const actual = jest.requireActual('@prisma/client');
  const prisma = {
    transaction: {
      findUnique: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
  };
  return { ...actual, PrismaClient: jest.fn(() => prisma), __prisma: prisma };
});

jest.mock('stripe', () => {
  const instance = {
    paymentIntents: { create: jest.fn() },
    customers: { create: jest.fn() },
  };
  return { __esModule: true, default: jest.fn(() => instance), instance };
});

const prismaMock = jest.requireMock('@prisma/client').__prisma as {
  transaction: { findUnique: jest.Mock; update: jest.Mock; findMany: jest.Mock };
  user: { findUnique: jest.Mock };
};

describe('Payment Approval Service', () => {
  const userId = 'user_owner_1';

  // The `Transaction` model has no `approvalStatus`/`approvedAt` columns: approval
  // is recorded as `status` (COMPLETED / FAILED) plus `approvedById`.
  const pendingTransaction = {
    id: 'tx_1',
    amount: 1000,
    type: 'RENT_PAYMENT',
    status: TransactionStatus.PENDING,
    description: null,
    leaseId: 'lease_1',
    approvedById: null,
    createdAt: new Date(),
    transactionDate: new Date(),
    updatedAt: new Date(),
  };

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('should approve a transaction', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(pendingTransaction);
    prismaMock.transaction.update.mockResolvedValue({
      ...pendingTransaction,
      status: TransactionStatus.COMPLETED,
      approvedById: userId,
    });

    const updatedTransaction = await paymentService.approveTransaction('tx_1', userId);

    expect(prismaMock.transaction.findUnique).toHaveBeenCalledWith({
      where: { id: 'tx_1' },
    });
    expect(prismaMock.transaction.update).toHaveBeenCalledWith({
      where: { id: 'tx_1' },
      data: {
        status: TransactionStatus.COMPLETED,
        approvedById: userId,
      },
    });
    expect(updatedTransaction.status).toBe(TransactionStatus.COMPLETED);
    expect(updatedTransaction.approvedById).toBe(userId);
    expect(updatedTransaction.updatedAt).toBeDefined();
  });

  test('should reject a transaction', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(pendingTransaction);
    prismaMock.transaction.update.mockResolvedValue({
      ...pendingTransaction,
      status: TransactionStatus.FAILED,
      approvedById: userId,
    });

    const updatedTransaction = await paymentService.rejectTransaction('tx_1', userId);

    expect(prismaMock.transaction.update).toHaveBeenCalledWith({
      where: { id: 'tx_1' },
      data: {
        status: TransactionStatus.FAILED,
        approvedById: userId,
      },
    });
    expect(updatedTransaction.status).toBe(TransactionStatus.FAILED);
    expect(updatedTransaction.approvedById).toBe(userId);
    expect(updatedTransaction.updatedAt).toBeDefined();
  });

  test('should get pending transactions for owner', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      rentalsOwned: [{ id: 'rental_1' }, { id: 'rental_2' }],
    });
    prismaMock.transaction.findMany.mockResolvedValue([pendingTransaction]);

    const pendingTransactions = await paymentService.getPendingTransactions(userId);

    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: userId },
      include: { rentalsOwned: true },
    });
    expect(prismaMock.transaction.findMany).toHaveBeenCalledWith({
      where: {
        status: TransactionStatus.PENDING,
        Lease: {
          Rental: {
            id: { in: ['rental_1', 'rental_2'] },
          },
        },
      },
      include: {
        Lease: {
          include: {
            Rental: true,
            User: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(Array.isArray(pendingTransactions)).toBe(true);
    expect(pendingTransactions).toHaveLength(1);
  });
});
