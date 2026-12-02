import { PrismaClient } from '@prisma/client';
import { TenantRatingService } from '../services/tenantRating.service';

// `TenantRatingService` owns its own module-level `new PrismaClient()`. Spying on
// a client that the test constructs itself never intercepts those calls (the
// service was hitting the real database), so the module itself has to be mocked
// and every `new PrismaClient()` handed the same fake delegate.
jest.mock('@prisma/client', () => {
  const prisma = {
    tenantRating: {
      create: jest.fn(),
      findMany: jest.fn(),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  return { PrismaClient: jest.fn(() => prisma) };
});

const prisma = new PrismaClient();

describe('TenantRatingService', () => {
  let service: TenantRatingService;

  beforeEach(() => {
    service = new TenantRatingService();
  });

  afterEach(async () => {
    await prisma.tenantRating.deleteMany();
  });

  describe('createTenantRating', () => {
    it('should create a new tenant rating', async () => {
      const categories = {
        cleanliness: 5,
        communication: 5,
        paymentHistory: 5,
        propertyCare: 5,
      };
      // The current service derives `rating`/`overallRating` from `categories`,
      // so the payload must carry the category breakdown, not just a score.
      const ratingData = {
        leaseId: 'lease1',
        tenantId: 'tenant1',
        raterId: 'rater1',
        categories,
        comment: 'Great tenant!',
      };

      const createSpy = jest.spyOn(prisma.tenantRating, 'create').mockResolvedValue({
        id: '1',
        leaseId: 'lease1',
        tenantId: 'tenant1',
        raterId: 'rater1',
        rating: 5,
        overallRating: 5,
        categories,
        tags: [],
        attachments: [],
        comment: 'Great tenant!',
        createdAt: new Date(),
        updatedAt: new Date(),
        User_TenantRating_raterIdToUser: null,
      } as Awaited<ReturnType<typeof prisma.tenantRating.create>>);

      const result = await service.createTenantRating(ratingData);

      expect(result).toHaveProperty('id');
      expect(result.rating).toBe(5);
      expect(prisma.tenantRating.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            leaseId: 'lease1',
            tenantId: 'tenant1',
            raterId: 'rater1',
            rating: 5,
            overallRating: 5,
            categories,
            tags: [],
            attachments: [],
          }),
        })
      );
      createSpy.mockRestore();
    });
  });

  describe('getTenantRatings', () => {
    it('should get all ratings for a tenant', async () => {
      const tenantId = 'tenant1';
      const findManySpy = jest.spyOn(prisma.tenantRating, 'findMany').mockResolvedValue([
        {
          id: '1',
          leaseId: 'l1',
          tenantId,
          raterId: 'r1',
          rating: 5,
          overallRating: 5,
          categories: null,
          comment: 'c1',
          tags: [],
          attachments: [],
          createdAt: new Date(),
          updatedAt: new Date(),
          User_TenantRating_raterIdToUser: { firstName: 'Test', lastName: 'Tenant' },
        },
      ] as Awaited<ReturnType<typeof prisma.tenantRating.findMany>>);

      const result = await service.getTenantRatings(tenantId);

      expect(result.length).toBe(1);
      expect(result[0].tenantId).toBe(tenantId);
      // The service flattens the renamed user relation into a `rater` object.
      expect(result[0].rater).toEqual({ firstName: 'Test', lastName: 'Tenant' });
      expect(prisma.tenantRating.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId } })
      );
      findManySpy.mockRestore();
    });
  });
});
