import { aiRoutingService } from './aiRouting.service';
import { prisma } from '../config/database';

jest.mock('../config/database', () => ({
  prisma: {
    workOrder: {
      findUnique: jest.fn(),
    },
    vendor: {
      findMany: jest.fn(),
    },
    vendorPerformanceRating: {
      findMany: jest.fn(),
    },
    workOrderAssignment: {
      count: jest.fn(),
    },
  },
}));

const mockWorkOrder = {
  id: 'work-order-1',
  MaintenanceRequest: {
    categoryId: 'category-plumbing',
    Rental: { zipCode: '12345' },
    MaintenanceRequestCategory: { name: 'Plumbing' },
  },
};

describe('AIRoutingService', () => {
  beforeEach(() => {
    (prisma.workOrder.findUnique as jest.Mock).mockResolvedValue(mockWorkOrder);
    (prisma.vendorPerformanceRating.findMany as jest.Mock).mockResolvedValue(
      []
    );
    (prisma.workOrderAssignment.count as jest.Mock).mockResolvedValue(0);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should return a vendor ID if vendors exist', async () => {
    const mockVendors = [
      { id: 'vendor1', specialty: 'Plumbing', serviceAreas: ['12345'] },
      { id: 'vendor2', specialty: 'Plumbing', serviceAreas: ['12345'] },
    ];
    (prisma.vendor.findMany as jest.Mock).mockResolvedValue(mockVendors);

    const vendorId = await aiRoutingService.findBestVendor('work-order-1');
    expect(vendorId).toBeDefined();
    expect(mockVendors.map((v) => v.id)).toContain(vendorId);
  });

  it('should return null if no vendors exist', async () => {
    (prisma.vendor.findMany as jest.Mock).mockResolvedValue([]);

    const vendorId = await aiRoutingService.findBestVendor('work-order-1');
    expect(vendorId).toBeNull();
  });
});
