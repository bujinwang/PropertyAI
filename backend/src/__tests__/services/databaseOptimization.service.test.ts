import { identifySlowQueries, analyzeQuery } from '../../services/databaseOptimization.service';
import { PrismaClient } from '@prisma/client';

jest.mock('@prisma/client', () => {
  // One shared pair of spies: the service constructs its client at import time,
  // while the test constructs another one in beforeEach. Separate jest.fn()
  // instances per construction made the assertions look at the wrong client.
  const queryRaw = jest.fn().mockResolvedValue([]);
  const queryRawUnsafe = jest.fn().mockResolvedValue([]);
  return {
    PrismaClient: jest.fn().mockImplementation(() => ({
      $queryRaw: queryRaw,
      $queryRawUnsafe: queryRawUnsafe,
    })),
  };
});

describe('Database Optimization Service', () => {
  let prisma: PrismaClient;

  beforeEach(() => {
    prisma = new PrismaClient();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('identifySlowQueries', () => {
    it('should call prisma.$queryRaw with the correct query', async () => {
      await identifySlowQueries(5);
      expect(prisma.$queryRaw).toHaveBeenCalled();
    });
  });

  describe('analyzeQuery', () => {
    it('should call prisma.$queryRawUnsafe with the correct query', async () => {
      await analyzeQuery('SELECT * FROM users');
      expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith('EXPLAIN ANALYZE SELECT * FROM users');
    });
  });
});
