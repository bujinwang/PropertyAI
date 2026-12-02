import { costEstimationService } from './costEstimation.service';
import { aiOrchestrationService } from './aiOrchestration.service';
import { prisma } from '../config/database';
import { jest, describe, afterEach, beforeEach, it, expect } from '@jest/globals';
import { WorkOrder, Priority, WorkOrderStatus } from '@prisma/client';

jest.mock('../config/database', () => ({
  prisma: {
    workOrder: {
      findUnique: jest.fn(),
    },
    costEstimation: {
      create: jest.fn(),
    },
  },
}));

jest.mock('./aiOrchestration.service', () => ({
  aiOrchestrationService: {
    generateText: jest.fn(),
  },
}));

const findUniqueMock = jest.mocked(prisma.workOrder.findUnique);
const createMock = jest.mocked(prisma.costEstimation.create);
const generateTextMock = jest.mocked(aiOrchestrationService.generateText);

describe('CostEstimationService', () => {
  beforeEach(() => {
    findUniqueMock.mockReset();
    createMock.mockReset();
    createMock.mockResolvedValue({} as any);
    generateTextMock.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should return an estimation if work order exists', async () => {
    const mockWorkOrder: WorkOrder = {
      id: 'work-order-1',
      status: WorkOrderStatus.OPEN,
      createdAt: new Date(),
      updatedAt: new Date(),
      title: 'Leaky Faucet',
      description: 'The faucet in the kitchen is leaking.',
      priority: Priority.HIGH,
      completedAt: null,
      maintenanceRequestId: 'maintenance-request-1',
    };
    findUniqueMock.mockResolvedValue(mockWorkOrder);
    generateTextMock.mockResolvedValue(
      JSON.stringify({ estimatedCost: 150, confidence: 0.9 })
    );

    const estimation = await costEstimationService.estimateCost('work-order-1');
    expect(estimation).toBeDefined();
    expect(estimation.workOrderId).toBe('work-order-1');
    expect(estimation.estimatedCost).toBe(150);
    expect(createMock).toHaveBeenCalledWith({
      data: {
        workOrderId: 'work-order-1',
        estimatedCost: 150,
        details: 'Confidence: 0.9',
      },
    });
  });

  it('should return null if work order does not exist', async () => {
    findUniqueMock.mockResolvedValue(null);

    const estimation = await costEstimationService.estimateCost('work-order-1');
    expect(estimation).toBeNull();
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it('should return base estimation for low priority work order', async () => {
    const mockWorkOrder: WorkOrder = {
      id: 'work-order-2',
      status: WorkOrderStatus.OPEN,
      createdAt: new Date(),
      updatedAt: new Date(),
      title: 'Broken Lightbulb',
      description: 'The lightbulb in the living room is broken.',
      priority: Priority.LOW,
      completedAt: null,
      maintenanceRequestId: 'maintenance-request-2',
    };
    findUniqueMock.mockResolvedValue(mockWorkOrder);
    generateTextMock.mockResolvedValue(
      JSON.stringify({ estimatedCost: 100, confidence: 0.8 })
    );

    const estimation = await costEstimationService.estimateCost('work-order-2');
    expect(estimation).toBeDefined();
    expect(estimation.workOrderId).toBe('work-order-2');
    expect(estimation.estimatedCost).toBe(100);
  });
});
