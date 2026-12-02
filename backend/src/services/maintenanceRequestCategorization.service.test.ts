import { maintenanceRequestCategorizationService } from './maintenanceRequestCategorization.service';
import { generativeAIService } from './generativeAI.service';
import { prisma } from '../config/database';

jest.mock('../config/database', () => ({
  prisma: {
    maintenanceRequest: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    maintenanceRequestCategory: {
      findFirst: jest.fn(),
    },
  },
}));

jest.mock('./generativeAI.service', () => ({
  generativeAIService: {
    generateText: jest.fn(),
  },
}));

describe('MaintenanceRequestCategorizationService', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should categorize a maintenance request', async () => {
    const mockRequest = {
      id: 'request1',
      title: 'Leaking tap',
      description: 'The kitchen tap will not stop dripping.',
    };
    const mockCategory = { id: 'category1', name: 'Plumbing' };
    (prisma.maintenanceRequest.findUnique as jest.Mock).mockResolvedValue(
      mockRequest
    );
    (prisma.maintenanceRequestCategory.findFirst as jest.Mock).mockResolvedValue(
      mockCategory
    );
    (prisma.maintenanceRequest.update as jest.Mock).mockResolvedValue({
      ...mockRequest,
      categoryId: mockCategory.id,
    });
    (generativeAIService.generateText as jest.Mock).mockResolvedValue(
      'Plumbing'
    );

    const category =
      await maintenanceRequestCategorizationService.categorizeRequest(
        'request1'
      );

    expect(category).toEqual(mockCategory);
    expect(prisma.maintenanceRequest.update).toHaveBeenCalledWith({
      where: { id: 'request1' },
      data: { categoryId: 'category1' },
    });
  });

  it('should return null if maintenance request does not exist', async () => {
    (prisma.maintenanceRequest.findUnique as jest.Mock).mockResolvedValue(null);

    const category =
      await maintenanceRequestCategorizationService.categorizeRequest(
        'request1'
      );
    expect(category).toBeNull();
    expect(generativeAIService.generateText).not.toHaveBeenCalled();
  });

  it('should return null if no categories exist', async () => {
    const mockRequest = {
      id: 'request1',
      title: 'Leaking tap',
      description: 'The kitchen tap will not stop dripping.',
    };
    (prisma.maintenanceRequest.findUnique as jest.Mock).mockResolvedValue(
      mockRequest
    );
    (prisma.maintenanceRequestCategory.findFirst as jest.Mock).mockResolvedValue(
      null
    );
    (generativeAIService.generateText as jest.Mock).mockResolvedValue(
      'Plumbing'
    );

    const category =
      await maintenanceRequestCategorizationService.categorizeRequest(
        'request1'
      );
    expect(category).toBeNull();
    expect(prisma.maintenanceRequest.update).not.toHaveBeenCalled();
  });
});
