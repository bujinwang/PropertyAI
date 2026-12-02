import { EventEmitter } from 'events';
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import { predictiveMaintenanceService } from './predictiveMaintenance.service';
import { prisma } from '../config/database';

jest.mock('../config/database', () => ({
  prisma: {
    appliance: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock('child_process', () => ({
  spawn: jest.fn(),
}));

// The service short-circuits on a missing model file. Pretend the model has
// been trained so the tests exercise the prediction path itself.
jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    existsSync: jest.fn(() => true),
  };
});

const mockSpawn = spawn as unknown as jest.Mock;

/**
 * The service shells out to python3 and reads the prediction from stdout.
 * Stand in for the child process so the suite never needs a trained model.
 */
function fakePythonProcess(output: unknown) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  mockSpawn.mockReturnValue(child as unknown as ChildProcess);

  setImmediate(() => {
    child.stdout.emit('data', Buffer.from(JSON.stringify(output)));
    child.emit('close', 0);
  });
}

describe('PredictiveMaintenanceService', () => {
  beforeEach(() => {
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    mockSpawn.mockReset();
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('should return a prediction if maintenance history exists', async () => {
    const mockHistory = [
      {
        id: '1',
        completedDate: new Date('2023-01-01'),
        actualCost: 100,
        priority: 'HIGH',
      },
    ];
    const mockAppliance = {
      id: 'unit1',
      purchaseDate: new Date('2020-01-01'),
      lastMaintenanceDate: new Date('2023-01-01'),
      warrantyEndDate: new Date('2025-01-01'),
      brand: 'Samsung',
      model: 'RF23',
      type: 'REFRIGERATOR',
      Rental: {
        MaintenanceRequests: mockHistory,
      },
    };
    (prisma.appliance.findUnique as jest.Mock).mockResolvedValue(mockAppliance);
    fakePythonProcess({ unitId: 'unit1', confidence: 0.75 });

    const prediction = await predictiveMaintenanceService.predictFailure('unit1');

    expect(prediction).toBeDefined();
    expect(prediction.unitId).toBe('unit1');
    expect(prediction.confidence).toBe(0.75);
    expect(mockSpawn).toHaveBeenCalledWith(
      'python3',
      expect.arrayContaining([expect.stringContaining('predict.py')])
    );
  });

  it('should return null if no maintenance history exists', async () => {
    const mockAppliance = {
      id: 'unit1',
      purchaseDate: new Date('2020-01-01'),
      lastMaintenanceDate: null,
      warrantyEndDate: new Date('2025-01-01'),
      brand: 'Samsung',
      model: 'RF23',
      type: 'REFRIGERATOR',
      Rental: {
        MaintenanceRequests: [],
      },
    };
    (prisma.appliance.findUnique as jest.Mock).mockResolvedValue(mockAppliance);

    const prediction = await predictiveMaintenanceService.predictFailure('unit1');

    expect(prediction).toBeNull();
    expect(mockSpawn).not.toHaveBeenCalled();
  });
});
