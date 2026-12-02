import { Readable } from 'stream';
import { analyzeImage, storeAnalysisResult } from './photoAnalysis.service';

jest.mock('@prisma/client', () => {
  const create = jest.fn().mockResolvedValue({});
  return {
    PrismaClient: jest.fn().mockImplementation(() => ({
      photoAnalysis: { create },
    })),
    __create: create,
  };
});

jest.mock('@aws-sdk/client-s3', () => {
  const send = jest.fn();
  return {
    S3Client: jest.fn().mockImplementation(() => ({ send })),
    PutObjectCommand: jest.fn(),
    GetObjectCommand: jest.fn(),
    __send: send,
  };
});

jest.mock('@aws-sdk/client-rekognition', () => {
  const send = jest.fn();
  return {
    RekognitionClient: jest.fn().mockImplementation(() => ({ send })),
    DetectLabelsCommand: jest.fn(),
    DetectTextCommand: jest.fn(),
    DetectFacesCommand: jest.fn(),
    DetectModerationLabelsCommand: jest.fn(),
    __send: send,
  };
});

jest.mock('sharp', () => {
  const chain = {
    resize: jest.fn().mockReturnThis(),
    jpeg: jest.fn().mockReturnThis(),
    toBuffer: jest.fn().mockResolvedValue(Buffer.from('optimized')),
    stats: jest.fn().mockResolvedValue({
      // sharp's ChannelStats field is `stdev` (not `standardDeviation`).
      channels: [{ mean: 128, stdev: 32 }],
    }),
  };
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => chain),
  };
});

const prismaMock = jest.requireMock('@prisma/client') as unknown as {
  __create: jest.Mock;
};
const s3Mock = jest.requireMock('@aws-sdk/client-s3') as unknown as {
  __send: jest.Mock;
};
const rekognitionMock = jest.requireMock(
  '@aws-sdk/client-rekognition'
) as unknown as { __send: jest.Mock };

describe('Photo Analysis Service', () => {
  beforeEach(() => {
    prismaMock.__create.mockReset();
    prismaMock.__create.mockResolvedValue({});
    s3Mock.__send.mockReset();
    rekognitionMock.__send.mockReset();
  });

  it('should analyze an image and return a result', async () => {
    const request = {
      rentalId: 'rental-1',
      file: {
        originalname: 'kitchen.jpg',
        buffer: Buffer.from('raw-image'),
      } as unknown as Express.Multer.File,
    };

    // 1st S3 call: PutObject; 2nd: GetObject for the analysis bytes.
    s3Mock.__send
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        Body: Readable.from([Buffer.from('image-bytes')]),
      });

    // Labels, text, faces, moderation, then the quality face pass.
    rekognitionMock.__send
      .mockResolvedValueOnce({
        Labels: [{ Name: 'Sink', Confidence: 95 }],
      })
      .mockResolvedValueOnce({ TextDetections: [] })
      .mockResolvedValueOnce({
        FaceDetails: [
          {
            AgeRange: { Low: 20, High: 40 },
            Gender: { Value: 'Male', Confidence: 99 },
            Emotions: [],
            Landmarks: [],
            Quality: { Brightness: 0.5, Sharpness: 0.5 },
          },
        ],
      })
      .mockResolvedValueOnce({ ModerationLabels: [] })
      .mockResolvedValueOnce({
        FaceDetails: [{ Quality: { Brightness: 0.5, Sharpness: 0.5 } }],
      });

    const result = await analyzeImage(request);

    expect(result).toHaveProperty('analysis');
    expect(result.analysis.labels[0].name).toBe('Sink');
    expect(result.analysis.labels[0].confidence).toBe(95);
    expect(result).toHaveProperty('recommendations');
    expect(Array.isArray(result.recommendations)).toBe(true);
    expect(result.rentalId).toBe('rental-1');
    expect(result.imageUrl).toContain('rental-1');
    expect(prismaMock.__create).toHaveBeenCalledTimes(1);
  });

  it('computes a finite sharpness when Rekognition returns no faces', async () => {
    const request = {
      rentalId: 'rental-2',
      file: {
        originalname: 'blurry.jpg',
        buffer: Buffer.from('raw-image'),
      } as unknown as Express.Multer.File,
    };

    s3Mock.__send
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        Body: Readable.from([Buffer.from('image-bytes')]),
      });

    // The final quality pass returns no faces, so the sharp fallback runs.
    rekognitionMock.__send
      .mockResolvedValueOnce({ Labels: [] })
      .mockResolvedValueOnce({ TextDetections: [] })
      .mockResolvedValueOnce({ FaceDetails: [] })
      .mockResolvedValueOnce({ ModerationLabels: [] })
      .mockResolvedValueOnce({ FaceDetails: [] });

    const result = await analyzeImage(request);

    expect(Number.isFinite(result.analysis.quality.sharpness)).toBe(true);
    // 32 / 128, clamped to the 0..1 range.
    expect(result.analysis.quality.sharpness).toBeCloseTo(0.25, 5);
  });

  it('reads the sharp ChannelStats contract (stdev) from the real module', async () => {
    const realSharp = jest.requireActual('sharp');
    const buffer = await realSharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();
    const stats = await realSharp(buffer).stats();

    expect(stats.channels[0]).toHaveProperty('stdev');
    expect(typeof stats.channels[0].stdev).toBe('number');
    expect(Number.isFinite(stats.channels[0].stdev)).toBe(true);
  });

  it('should store an analysis result', async () => {
    const analysisResult = {
      issuesDetected: ['Plumbing'],
      severity: 'High',
      recommendations: 'Detected a significant water leak under the sink.',
    };

    await storeAnalysisResult('maintenance-request-1', analysisResult);

    expect(prismaMock.__create).toHaveBeenCalledWith({
      data: {
        maintenanceRequestId: 'maintenance-request-1',
        analysisResult,
      },
    });
  });
});
