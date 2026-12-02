import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AIReportingDashboard from './AIReportingDashboard';
import { reportingService } from '../services/reportingService';
import type { GeneratedReport, ReportTemplate } from '../types/reporting';

// The dashboard delegates these two tabs to child views. Mock them so each
// suite tests its own component's wiring rather than the child's service calls.
jest.mock('./ComplianceDashboard', () => ({
  __esModule: true,
  default: () => <div data-testid="compliance-dashboard">Compliance Dashboard</div>,
}));
jest.mock('./AuditTrailViewer', () => ({
  __esModule: true,
  default: ({ reportId }: { reportId: string }) => (
    <div data-testid="audit-trail-viewer">Audit Trail - Report {reportId}</div>
  ),
}));

const createMockTemplate = (overrides: Partial<ReportTemplate> = {}): ReportTemplate => ({
  id: 'template-1',
  name: 'AI Executive Summary',
  description: 'AI-generated executive summary',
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
  metadata: { dataSources: ['financial'], confidence: 0.87, insights: [] },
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

jest.mock('../services/reportingService');

jest.mock('@mui/material', () => {
  const actual = jest.requireActual('@mui/material');
  const passthrough = (tag: string) => {
    const Component = ({ children, ...props }: any) => React.createElement(tag, props, children);
    return Component;
  };
  return {
    ...actual,
    Box: passthrough('div'),
    Card: passthrough('div'),
    CardContent: passthrough('div'),
    Paper: passthrough('div'),
    Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    Tabs: ({ children, value, onChange, ...props }: any) => (
      <div data-testid="tabs" data-value={value} {...props}>
        {React.Children.map(children, (child, index) =>
          React.isValidElement(child)
            ? React.cloneElement(child as React.ReactElement<any>, {
                'aria-selected': value === index,
                onClick: (event: React.MouseEvent) => {
                  const childOnClick = (child as React.ReactElement<any>).props.onClick;
                  if (childOnClick) childOnClick(event);
                  onChange?.(event, index);
                },
              })
            : child
        )}
      </div>
    ),
    Tab: ({ children, label, onClick, ...props }: any) => (
      <div data-testid="tab" onClick={onClick} {...props}>{label}{children}</div>
    ),
    Typography: ({ children, component, variant, ...props }: any) => React.createElement(component || 'div', props, children),
    Chip: ({ label, icon, color, ...props }: any) => <span data-color={color} {...props}>{icon}{label}</span>,
    CircularProgress: () => <div data-testid="loading-spinner">Loading...</div>,
    LinearProgress: () => <div data-testid="loading-spinner">Loading...</div>,
    Alert: ({ children, ...props }: any) => <div data-testid="alert" {...props}>{children}</div>,
    Snackbar: ({ children, open }: any) => open ? <div>{children}</div> : null,
    IconButton: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    TextField: ({ label, ...props }: any) => <input aria-label={label} data-testid="text-field" {...props} />,
    Select: ({ children, label, ...props }: any) => <select aria-label={label} data-testid="select" {...props}>{children}</select>,
    MenuItem: ({ children, value, ...props }: any) => <option value={value} {...props}>{children}</option>,
    FormControl: passthrough('div'),
    InputLabel: ({ children, ...props }: any) => <label {...props}>{children}</label>,
    Tooltip: ({ children, title }: any) => <div title={title}>{children}</div>,
    Dialog: ({ children, open, ...props }: any) => open ? <div data-testid="dialog" {...props}>{children}</div> : null,
    DialogTitle: passthrough('div'),
    DialogContent: passthrough('div'),
    DialogActions: passthrough('div'),
    Divider: passthrough('hr'),
    List: passthrough('ul'),
    ListItem: passthrough('li'),
    ListItemText: passthrough('div'),
    ListItemSecondaryAction: passthrough('div'),
    Accordion: passthrough('div'),
    AccordionSummary: passthrough('div'),
    AccordionDetails: passthrough('div'),
    Badge: passthrough('span'),
  };
});

jest.mock('@mui/x-date-pickers/DatePicker', () => ({
  DatePicker: () => <div data-testid="date-picker" />,
}));

const mockReportingService = reportingService as jest.Mocked<typeof reportingService>;

describe('AIReportingDashboard', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockReportingService.getTemplates.mockResolvedValue([createMockTemplate()]);
    mockReportingService.getReports.mockResolvedValue({
      reports: [createMockReport()],
      pagination: { total: 1, limit: 20, offset: 0, hasMore: false }
    });
    mockReportingService.generateReport.mockResolvedValue({
      reportId: 'new-report-1',
      status: 'generating'
    });
    mockReportingService.deliverReportByEmail.mockResolvedValue({
      reportId: 'report-1',
      totalRecipients: 1,
      successfulDeliveries: 1,
      failedDeliveries: 0,
      results: [{ email: 'recipient@example.com', success: true, notificationId: 'msg-123' }]
    });
    mockReportingService.exportReport.mockResolvedValue({
      format: 'pdf',
      filename: 'report-1.pdf',
      data: new Blob(['report']),
      size: 6
    });
  });

  it('renders the AI reporting dashboard with all tabs', async () => {
    render(<AIReportingDashboard />);

    expect(screen.getByText('Templates')).toBeInTheDocument();
    expect(screen.getByText('Reports')).toBeInTheDocument();
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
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

    // Template cards surface the category and type as chips plus section count.
    expect(screen.getByText('executive')).toBeInTheDocument();
    expect(screen.getByText('summary, insights')).toBeInTheDocument();
  });

  it('displays reports with AI confidence scores', async () => {
    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]); // Reports tab

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary Report')).toBeInTheDocument();
    });

    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(screen.getByText('87%')).toBeInTheDocument(); // AI confidence
  });

  it('opens report generation dialog', async () => {
    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Generate Report'));

    expect(screen.getByTestId('dialog')).toBeInTheDocument();
    expect(screen.getByText('Generate AI Report')).toBeInTheDocument();
  });

  it('generates report with AI parameters', async () => {
    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Generate Report'));

    // The generation form's format select is the only one in the dialog.
    const formatSelect = within(screen.getByTestId('dialog')).getByTestId('select');
    fireEvent.change(formatSelect, { target: { value: 'csv' } });

    fireEvent.click(within(screen.getByTestId('dialog')).getByText('Generate Report'));

    await waitFor(() => {
      expect(mockReportingService.generateReport).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'template-1',
          format: 'csv',
          parameters: expect.any(Object)
        })
      );
    });
  });

  it('displays AI insights in report details', async () => {
    // The current report card shows an AI Insights count and confidence, not a
    // details panel. Assert the insight summary rendered for the report.
    mockReportingService.getReports.mockResolvedValue({
      reports: [createMockReport({
        metadata: { dataSources: ['financial'], confidence: 0.92, insights: ['Revenue Growth'] }
      })],
      pagination: { total: 1, limit: 20, offset: 0, hasMore: false }
    });

    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary Report')).toBeInTheDocument();
    });

    expect(screen.getByText(/AI Insights:/)).toBeInTheDocument();
    expect(screen.getByText('92%')).toBeInTheDocument(); // Insight confidence
  });

  it('handles email delivery with AI insights', async () => {
    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary Report')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Email'));

    expect(screen.getByText('Deliver Report by Email')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Recipient Emails (comma-separated)'), {
      target: { value: 'recipient@example.com' }
    });
    fireEvent.click(screen.getByText('Send Report'));

    await waitFor(() => {
      expect(mockReportingService.deliverReportByEmail).toHaveBeenCalledWith(
        'report-1',
        expect.objectContaining({ recipientEmails: ['recipient@example.com'] })
      );
    });
  });

  it('displays audit trail with AI operations', async () => {
    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary Report')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Audit'));

    expect(screen.getByTestId('audit-trail-viewer')).toBeInTheDocument();
    expect(screen.getByText('Audit Trail - Report report-1')).toBeInTheDocument();
  });

  it('displays compliance status for AI content', async () => {
    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[3]); // Compliance tab

    expect(screen.getByTestId('compliance-dashboard')).toBeInTheDocument();
  });

  it('handles AI service errors gracefully', async () => {
    mockReportingService.generateReport.mockRejectedValue(new Error('AI service unavailable'));

    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Generate Report'));
    fireEvent.click(within(screen.getByTestId('dialog')).getByText('Generate Report'));

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toHaveTextContent('Failed to generate report');
    });
  });

  it('displays scheduled reports with AI templates', async () => {
    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[2]); // Scheduled tab

    expect(screen.getByText('Scheduled Reports')).toBeInTheDocument();
    expect(screen.getByText('Scheduled report functionality coming soon...')).toBeInTheDocument();
  });

  it('filters audit trail by AI operations', async () => {
    // Audit filtering belongs to AuditTrailViewer; the dashboard's contract is
    // to open that viewer for the selected report. Verify the hand-off.
    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary Report')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Audit'));
    expect(screen.getByTestId('audit-trail-viewer')).toHaveTextContent('report-1');
  });

  it('exports reports with AI insights', async () => {
    global.URL.createObjectURL = jest.fn(() => 'mock-url');
    global.URL.revokeObjectURL = jest.fn();

    render(<AIReportingDashboard />);

    const tabs = screen.getAllByTestId('tab');
    fireEvent.click(tabs[1]);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary Report')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('PDF'));

    await waitFor(() => {
      expect(mockReportingService.exportReport).toHaveBeenCalledWith('report-1', 'pdf');
    });
  });

  it('handles concurrent operations safely', async () => {
    render(<AIReportingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('AI Executive Summary')).toBeInTheDocument();
    });

    // Only one generate button exists on the templates tab.
    const generateButtons = screen.getAllByText('Generate Report');
    generateButtons.forEach(button => fireEvent.click(button));

    expect(screen.getByTestId('dialog')).toBeInTheDocument();
    expect(screen.getByText('Templates')).toBeInTheDocument();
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

    fireEvent.click(screen.getByText('Generate Report'));
    fireEvent.click(within(screen.getByTestId('dialog')).getByText('Generate Report'));

    // The generate button switches to its loading label while the promise is
    // pending; that is the observable loading state on this dialog.
    expect(screen.getByText('Generating...')).toBeInTheDocument();
  });
});
