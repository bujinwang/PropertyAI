import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AIReportingDashboard from './AIReportingDashboard';
import { reportingService } from '../services/reportingService';
import type { GeneratedReport, ReportTemplate } from '../types/reporting';

const createMockTemplate = (overrides: Partial<ReportTemplate> = {}): ReportTemplate => ({
  id: 'template-1',
  name: 'AI Executive Summary',
  type: 'monthly',
  category: 'executive',
  sections: ['summary', 'insights'],
  dataSources: ['financial', 'ai'],
  visualizations: ['text'],
  filters: {},
  styling: {
    theme: 'default',
    colors: { primary: '#000000', secondary: '#666666', success: '#00ff00', warning: '#ffaa00', error: '#ff0000' },
    fonts: { primary: 'sans-serif', secondary: 'serif' },
  },
  isActive: true,
  isPublic: false,
  createdBy: 'user-1',
  version: 1,
  tags: ['ai'],
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
  ...overrides,
});

const createMockReport = (overrides: Partial<GeneratedReport> = {}): GeneratedReport => ({
  id: 'report-1',
  templateId: 'template-1',
  templateName: 'AI Executive Summary',
  generatedAt: new Date('2025-01-15'),
  parameters: {},
  data: {},
  insights: [
    {
      id: 'insight-1',
      type: 'trend',
      title: 'Revenue Growth',
      description: '15% increase in revenue',
      priority: 'high',
      impact: 8,
      confidence: 0.92,
      data: {},
      generatedAt: new Date('2025-01-15'),
    },
  ],
  recommendations: [],
  metadata: { dataSources: ['financial'], confidence: 0.87 },
  status: 'completed',
  format: 'pdf',
  downloadCount: 0,
  isPublic: false,
  createdBy: 'user-1',
  recipientEmails: [],
  tags: [],
  version: 1,
  auditTrail: [],
  ...overrides,
});

// Mock the reporting service
jest.mock('../services/reportingService');
jest.mock('../hooks/useAuth');

// Mock Material-UI components
jest.mock('@mui/material', () => ({
  ...jest.requireActual('@mui/material'),
  Tabs: ({ children, ...props }: any) => <div data-testid="tabs" {...props}>{children}</div>,
  Tab: ({ children, ...props }: any) => <div data-testid="tab" {...props}>{children}</div>,
  Card: ({ children, ...props }: any) => <div data-testid="card" {...props}>{children}</div>,
  CardContent: ({ children, ...props }: any) => <div data-testid="card-content" {...props}>{children}</div>,
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Table: ({ children, ...props }: any) => <table {...props}>{children}</table>,
  TableBody: ({ children, ...props }: any) => <tbody {...props}>{children}</tbody>,
  TableCell: ({ children, ...props }: any) => <td {...props}>{children}</td>,
  TableContainer: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  TableHead: ({ children, ...props }: any) => <thead {...props}>{children}</thead>,
  TableRow: ({ children, ...props }: any) => <tr {...props}>{children}</tr>,
  Typography: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  CircularProgress: () => <div data-testid="loading-spinner">Loading...</div>,
  Alert: ({ children, ...props }: any) => <div data-testid="alert" {...props}>{children}</div>,
  Chip: ({ children, ...props }: any) => <span {...props}>{children}</span>,
  IconButton: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Dialog: ({ children, ...props }: any) => <div data-testid="dialog" {...props}>{children}</div>,
  DialogTitle: ({ children, ...props }: any) => <div data-testid="dialog-title" {...props}>{children}</div>,
  DialogContent: ({ children, ...props }: any) => <div data-testid="dialog-content" {...props}>{children}</div>,
  DialogActions: ({ children, ...props }: any) => <div data-testid="dialog-actions" {...props}>{children}</div>,
  TextField: ({ ...props }: any) => <input data-testid="text-field" {...props} />,
  Select: ({ children, ...props }: any) => <select data-testid="select" {...props}>{children}</select>,
  MenuItem: ({ children, ...props }: any) => <option {...props}>{children}</option>,
  FormControl: ({ children, ...props }: any) => <div data-testid="form-control" {...props}>{children}</div>,
  InputLabel: ({ children, ...props }: any) => <label {...props}>{children}</label>,
}));

const mockReportingService = reportingService as jest.Mocked<typeof reportingService>;

describe('AIReportingDashboard', () => {
  const mockUser = { id: 'user-1', email: 'test@example.com' };

  beforeEach(() => {
    jest.clearAllMocks();

    // Mock useAuth hook
    const mockUseAuth = jest.requireMock('../hooks/useAuth');
    mockUseAuth.useAuth = jest.fn(() => ({ user: mockUser }));

    // Mock reporting service methods
    mockReportingService.getTemplates.mockResolvedValue([
      createMockTemplate()
    ]);

    mockReportingService.getReports.mockResolvedValue({
      reports: [createMockReport()],
      pagination: { total: 1, limit: 20, offset: 0, hasMore: false }
    });

    mockReportingService.getScheduledReports.mockResolvedValue([
      {
        id: 'schedule-1',
        templateId: 'template-1',
        frequency: 'monthly',
        recipients: ['test@example.com'],
        format: 'pdf',
        isActive: true
      }
    ]);

    mockReportingService.getReportAuditTrail.mockResolvedValue({
      logs: [
        {
          id: 'audit-1',
          action: 'generated',
          resourceType: 'report',
          details: {},
          createdAt: '2025-01-15T10:00:00Z',
          user: { id: 'user-1', firstName: 'Test', lastName: 'User', email: 'test@example.com' }
        }
      ],
      total: 1,
      hasMore: false
    });

    mockReportingService.getComplianceReport.mockResolvedValue({
      period: {},
      auditSummary: [],
      complianceIssues: 0,
      complianceDetails: [],
      dataSensitivityStats: [],
      generatedAt: '2025-01-15T10:00:00Z'
    });
  });

  it('renders the AI reporting dashboard with all tabs', async () => {
    render(<AIReportingDashboard />);

    expect(screen.getByText('AI Reporting Dashboard')).toBeInTheDocument();
    expect(screen.getByText('Templates')).toBeInTheDocument();
    expect(screen.getByText('Reports')).toBeInTheDocument();
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByText('Audit Trail')).toBeInTheDocument();
    expect(screen.getByText('Compliance')).toBeInTheDocument();
  });

  it('loads templates on mount', async () => {
    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(mockReportingService.getTemplates).toHaveBeenCalled();
    });
  });

  it('displays AI templates with confidence indicators', async () => {
    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    expect(screen.getByText('2')).toBeInTheDocument(); // sections count
    expect(screen.getByText('AI')).toBeInTheDocument(); // AI indicator
  });

  it('displays reports with AI confidence scores', async () => {
    render(<AIReportingDashboard />);

    // Switch to reports tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]); // Reports tab

    await waitFor(() => {
      expect(screen.getByText('2025-01-15')).toBeInTheDocument();
    });

    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(screen.getByText('87%')).toBeInTheDocument(); // AI confidence
  });

  it('opens report generation dialog', async () => {
    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    const generateButton = screen.getByText('Generate Report');
    fireEvent.click(generateButton);

    expect(screen.getByTestId('dialog')).toBeInTheDocument();
    expect(screen.getByText('Generate AI Report')).toBeInTheDocument();
  });

  it('generates report with AI parameters', async () => {
    mockReportingService.generateReport.mockResolvedValue({
      reportId: 'new-report-1',
      status: 'generating'
    });

    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    const generateButton = screen.getByText('Generate Report');
    fireEvent.click(generateButton);

    // Fill out the form
    const formatSelect = screen.getByTestId('select');
    fireEvent.change(formatSelect, { target: { value: 'pdf' } });

    const generateDialogButton = screen.getByText('Generate');
    fireEvent.click(generateDialogButton);

    await waitFor(() => {
      expect(mockReportingService.generateReport).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'template-1',
          parameters: expect.objectContaining({
            includeAI: true,
            format: 'pdf'
          })
        })
      );
    });
  });

  it('displays AI insights in report details', async () => {
    render(<AIReportingDashboard />);

    // Switch to reports tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('2025-01-15')).toBeInTheDocument();
    });

    // Click on report to view details
    const reportRow = screen.getByText('2025-01-15').closest('tr');
    if (!reportRow) throw new Error('Report row not found');
    const viewButton = within(reportRow).getByRole('button', { name: /view|details/i });
    fireEvent.click(viewButton);

    expect(screen.getByText('AI-generated executive summary')).toBeInTheDocument();
    expect(screen.getByText('Revenue Growth')).toBeInTheDocument();
    expect(screen.getByText('15% increase in revenue')).toBeInTheDocument();
    expect(screen.getByText('92%')).toBeInTheDocument(); // Insight confidence
  });

  it('handles email delivery with AI insights', async () => {
    mockReportingService.deliverReportByEmail.mockResolvedValue({
      reportId: 'report-1',
      totalRecipients: 1,
      successfulDeliveries: 1,
      failedDeliveries: 0,
      results: [{ email: 'recipient@example.com', success: true, notificationId: 'msg-123' }]
    });

    render(<AIReportingDashboard />);

    // Switch to reports tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('2025-01-15')).toBeInTheDocument();
    });

    // Click email button
    const emailButton = screen.getByText('Email');
    fireEvent.click(emailButton);

    // Fill email form
    const emailInput = screen.getByTestId('text-field');
    fireEvent.change(emailInput, { target: { value: 'recipient@example.com' } });

    const sendButton = screen.getByText('Send');
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(mockReportingService.deliverReportByEmail).toHaveBeenCalled();
    });
  });

  it('displays audit trail with AI operations', async () => {
    render(<AIReportingDashboard />);

    // Switch to audit trail tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[3]); // Audit Trail tab

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalled();
    });

    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(screen.getByText('Test User')).toBeInTheDocument();
    expect(screen.getByText('low')).toBeInTheDocument(); // Risk level
  });

  it('displays compliance status for AI content', async () => {
    render(<AIReportingDashboard />);

    // Switch to compliance tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[4]); // Compliance tab

    await waitFor(() => {
      expect(mockReportingService.getComplianceReport).toHaveBeenCalled();
    });

    expect(screen.getByText('gdpr')).toBeInTheDocument();
    expect(screen.getByText('passed')).toBeInTheDocument();
    expect(screen.getByText('low')).toBeInTheDocument(); // Severity
  });

  it('handles AI service errors gracefully', async () => {
    mockReportingService.generateReport.mockRejectedValue(new Error('AI service unavailable'));

    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    const generateButton = screen.getByText('Generate Report');
    fireEvent.click(generateButton);

    const generateDialogButton = screen.getByText('Generate');
    fireEvent.click(generateDialogButton);

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toBeInTheDocument();
    });
  });

  it('displays scheduled reports with AI templates', async () => {
    render(<AIReportingDashboard />);

    // Switch to scheduled tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[2]); // Scheduled tab

    await waitFor(() => {
      expect(mockReportingService.getScheduledReports).toHaveBeenCalled();
    });

    expect(screen.getByText('monthly')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument(); // Recipients count
    expect(screen.getByText('pdf')).toBeInTheDocument(); // Format
  });

  it('filters audit trail by AI operations', async () => {
    render(<AIReportingDashboard />);

    // Switch to audit trail tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[3]);

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalled();
    });

    // Test filtering by action
    const actionFilter = screen.getByTestId('select');
    fireEvent.change(actionFilter, { target: { value: 'generated' } });

    expect(mockReportingService.getReportAuditTrail).toHaveBeenCalledWith(
      'report-1',
      expect.objectContaining({
        actions: ['generated']
      })
    );
  });

  it('exports reports with AI insights', async () => {
    mockReportingService.exportReport.mockResolvedValue({
      format: 'pdf',
      filename: 'report-1.pdf',
      data: new Blob(['report']),
      size: 6
    });

    render(<AIReportingDashboard />);

    // Switch to reports tab
    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('2025-01-15')).toBeInTheDocument();
    });

    // Click export button
    const exportButton = screen.getByText('Export');
    fireEvent.click(exportButton);

    await waitFor(() => {
      expect(mockReportingService.exportReport).toHaveBeenCalledWith('report-1', 'pdf');
    });
  });

  it('handles concurrent operations safely', async () => {
    mockReportingService.generateReport.mockResolvedValue({
      reportId: 'report-1',
      status: 'generating'
    });

    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    // Trigger multiple operations
    const generateButtons = screen.getAllByText('Generate Report');
    generateButtons.forEach(button => fireEvent.click(button));

    // Should handle multiple concurrent operations without crashing
    expect(screen.getByText('AI Reporting Dashboard')).toBeInTheDocument();
  });

  it('displays loading states during AI operations', async () => {
    mockReportingService.generateReport.mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve({
        reportId: 'report-1',
        status: 'generating'
      }), 1000))
    );

    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    const generateButton = screen.getByText('Generate Report');
    fireEvent.click(generateButton);

    const generateDialogButton = screen.getByText('Generate');
    fireEvent.click(generateDialogButton);

    // Should show loading state
    expect(screen.getByTestId('loading-spinner')).toBeInTheDocument();
  });
});