/**
 * Mobile Camera Component Tests with AI Integration
 * Epic 21.5.3 - Advanced Features Integration
 */

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import MobileCamera from './MobileCamera';

// Mock the services
jest.mock('../services/aiPhotoAnalysisService', () => ({
  aiPhotoAnalysisService: {
    analyzePhoto: jest.fn().mockResolvedValue({
      id: 'test-analysis-1',
      timestamp: Date.now(),
      confidence: 0.85,
      analysis: {
        propertyType: 'residential',
        condition: 'good',
        features: [
          { type: 'roof', condition: 'good', confidence: 0.9, description: 'Roof in good condition' }
        ],
        issues: [],
        recommendations: [
          { title: 'Regular maintenance', priority: 'low', estimatedCost: 500, timeframe: '6_months' }
        ]
      },
      metadata: {
        processingTime: 1500,
        modelVersion: 'v2.1.0',
        imageQuality: 'high'
      }
    })
  }
}));

jest.mock('../services/propertyTaggingService', () => ({
  propertyTaggingService: {
    generateTags: jest.fn().mockResolvedValue({
      propertyId: 'test-property-1',
      tags: [
        {
          id: 'tag-1',
          category: { id: 'condition', name: 'Property Condition', color: '#2196f3', icon: '🏠', priority: 'high' },
          value: 'Condition: good',
          confidence: 0.85,
          source: 'ai_analysis',
          timestamp: Date.now()
        }
      ],
      summary: {
        totalTags: 1,
        categories: { condition: 1 },
        lastUpdated: Date.now(),
        confidence: 0.85
      }
    })
  }
}));

jest.mock('../services/predictiveMaintenanceService', () => ({
  predictiveMaintenanceService: {
    generatePredictions: jest.fn().mockResolvedValue([]),
    generateAlerts: jest.fn().mockResolvedValue([])
  }
}));

// Mock camera service
jest.mock('../utils/cameraService', () => ({
  __esModule: true,
  default: {
    getCapabilities: jest.fn().mockReturnValue({
      hasCamera: true,
      hasFrontCamera: true,
      hasBackCamera: true,
      supportsFlash: true
    }),
    requestPermission: jest.fn().mockResolvedValue(true),
    startCamera: jest.fn().mockResolvedValue(true),
    capturePhoto: jest.fn().mockResolvedValue({
      blob: new Blob(['test'], { type: 'image/jpeg' }),
      dataUrl: 'data:image/jpeg;base64,test',
      timestamp: Date.now(),
      metadata: { width: 1920, height: 1080 }
    }),
    stopCamera: jest.fn()
  }
}));

// Mock location service
jest.mock('../utils/locationService', () => ({
  __esModule: true,
  default: {
    getCurrentPosition: jest.fn().mockResolvedValue({
      latitude: 40.7128,
      longitude: -74.0060,
      accuracy: 10
    })
  }
}));

// Mock performance optimizer
jest.mock('../utils/cameraPerformance', () => ({
  __esModule: true,
  cameraPerformanceOptimizer: {
    lazyLoadCameraResources: jest.fn().mockResolvedValue(undefined)
  }
}));

// Mock accessibility utils
jest.mock('../utils/accessibilityUtils', () => ({
  __esModule: true,
  a11y: {
    announce: jest.fn()
  }
}));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('MobileCamera with AI Integration', () => {
  const defaultProps = {
    enableAIAnalysis: true,
    propertyId: 'test-property-1',
    onPhotoCapture: jest.fn(),
    onAIAnalysisComplete: jest.fn()
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const renderCamera = async (props: Partial<React.ComponentProps<typeof MobileCamera>> = {}) => {
    render(<MobileCamera {...defaultProps} {...props} />);
    // Camera initialisation is asynchronous; wait until the interface is ready.
    await screen.findByRole('application', { name: /Mobile Camera/i });
  };

  it('renders camera interface with AI features enabled', async () => {
    await renderCamera();

    expect(screen.getByLabelText(/Camera preview/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Take photo/i)).toBeInTheDocument();
  });

  it('shows AI analysis progress during photo capture', async () => {
    const { aiPhotoAnalysisService } = jest.requireMock('../services/aiPhotoAnalysisService');
    const { propertyTaggingService } = jest.requireMock('../services/propertyTaggingService');
    const { predictiveMaintenanceService } = jest.requireMock('../services/predictiveMaintenanceService');

    const analysisDeferred = deferred<any>();
    const tagsDeferred = deferred<any>();
    const predictionsDeferred = deferred<any[]>();

    aiPhotoAnalysisService.analyzePhoto.mockReturnValueOnce(analysisDeferred.promise);
    propertyTaggingService.generateTags.mockReturnValueOnce(tagsDeferred.promise);
    predictiveMaintenanceService.generatePredictions.mockReturnValueOnce(predictionsDeferred.promise);

    await renderCamera();
    fireEvent.click(screen.getByLabelText(/Take photo/i));

    expect(await screen.findByText(/🤖 Analyzing photo with AI/)).toBeInTheDocument();

    analysisDeferred.resolve({
      id: 'deferred-analysis',
      timestamp: Date.now(),
      confidence: 0.5,
      analysis: { propertyType: 'residential', condition: 'good', features: [], issues: [], recommendations: [] },
      metadata: { processingTime: 0, modelVersion: 'test', imageQuality: 'high' }
    });
    expect(await screen.findByText(/🏷️ Generating property tags/)).toBeInTheDocument();

    tagsDeferred.resolve({
      propertyId: 'test-property-1',
      tags: [],
      summary: { totalTags: 0, categories: {}, lastUpdated: Date.now(), confidence: 0.5 }
    });
    expect(await screen.findByText(/🔧 Checking maintenance needs/)).toBeInTheDocument();

    predictionsDeferred.resolve([]);
    expect(await screen.findByText(/✅ AI Analysis Complete/)).toBeInTheDocument();
  });

  it('displays AI analysis results overlay after analysis', async () => {
    await renderCamera();
    fireEvent.click(screen.getByLabelText(/Take photo/i));

    // Wait for AI analysis to complete
    expect(await screen.findByText(/✅ AI Analysis Complete/i)).toBeInTheDocument();

    // Should show AI analysis overlay
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/🤖 AI Analysis Results/i)).toBeInTheDocument();

    // Check analysis results are displayed
    expect(screen.getByText('Property Type:')).toBeInTheDocument();
    expect(screen.getByText('residential')).toBeInTheDocument();
    expect(screen.getByText('Condition:')).toBeInTheDocument();
    // The condition appears both in the summary and on the detected feature.
    expect(screen.getAllByText('good')).toHaveLength(2);
  });

  it('calls onAIAnalysisComplete callback with analysis results', async () => {
    const mockOnAIAnalysisComplete = jest.fn();
    await renderCamera({ onAIAnalysisComplete: mockOnAIAnalysisComplete });

    fireEvent.click(screen.getByLabelText(/Take photo/i));

    await waitFor(() => {
      expect(mockOnAIAnalysisComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'test-analysis-1',
          confidence: 0.85,
          analysis: expect.objectContaining({
            propertyType: 'residential',
            condition: 'good'
          })
        }),
        expect.objectContaining({
          propertyId: 'test-property-1',
          tags: expect.any(Array),
          summary: expect.any(Object)
        })
      );
    });
  });

  it('handles AI analysis errors gracefully', async () => {
    // Mock AI service to throw error once
    const { aiPhotoAnalysisService } = jest.requireMock('../services/aiPhotoAnalysisService');
    aiPhotoAnalysisService.analyzePhoto.mockRejectedValueOnce(new Error('AI analysis failed'));

    await renderCamera();
    fireEvent.click(screen.getByLabelText(/Take photo/i));

    // Should show error message but still capture photo
    expect(await screen.findByText(/⚠️ AI Analysis failed/i)).toBeInTheDocument();
  });

  it('disables AI analysis when enableAIAnalysis is false', async () => {
    await renderCamera({ enableAIAnalysis: false });

    fireEvent.click(screen.getByLabelText(/Take photo/i));

    // The photo is still captured, without running the AI pipeline.
    await waitFor(
      () => {
        expect(defaultProps.onPhotoCapture).toHaveBeenCalled();
      },
      { timeout: 2000 }
    );
    expect(screen.queryByText(/🤖 Analyzing photo with AI/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes AI analysis overlay when close button is clicked', async () => {
    await renderCamera();
    fireEvent.click(screen.getByLabelText(/Take photo/i));

    // Wait for overlay to appear
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Click close button
    fireEvent.click(screen.getByLabelText(/Close AI analysis/i));

    // Overlay should be closed
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('shows property tags in AI analysis overlay', async () => {
    await renderCamera();
    fireEvent.click(screen.getByLabelText(/Take photo/i));

    // Wait for overlay to appear
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Check tags are displayed
    expect(screen.getByText('🏷️ Property Tags')).toBeInTheDocument();
    expect(screen.getByText('🏠 Condition: good')).toBeInTheDocument();
  });

  it('displays maintenance recommendations in AI analysis overlay', async () => {
    await renderCamera();
    fireEvent.click(screen.getByLabelText(/Take photo/i));

    // Wait for overlay to appear
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Check recommendations are displayed
    expect(screen.getByText('💡 Recommendations')).toBeInTheDocument();
    expect(screen.getByText('Regular maintenance')).toBeInTheDocument();
  });

  it('handles keyboard accessibility for AI analysis overlay', async () => {
    await renderCamera();
    fireEvent.click(screen.getByLabelText(/Take photo/i));

    // Wait for overlay to appear
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Test escape key closes overlay
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
