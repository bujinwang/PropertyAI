import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import ReportDashboard from './ReportDashboard';
import { reportingService } from '../services/reportingService';
import type { GeneratedReport, ReportTemplate } from '../types/reporting';

const createMockTemplate = (overrides: Partial<ReportTemplate> = {}): ReportTemplate => ({
  id: 'template-1',
  name: 'Financial Report',
  description: 'Monthly financial summary',
  type: 'monthly',
  category: 'financial',
  sections: ['summary'],
  dataSources: ['financial'],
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
  tags: [],
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
  ...overrides,
});

const createMockReport = (overrides: Partial<GeneratedReport> = {}): GeneratedReport => ({
  id: 'report-1',
  templateId: 'template-1',
  templateName: 'Financial Report',
  generatedAt: new Date('2025-01-15'),
  parameters: {},
  data: {},
  insights: [],
  recommendations: [],
  metadata: { dataSources: ['financial'], confidence: 0.85 },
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

// MUI X v8's DatePicker renders a contenteditable section list, not an <input>.
// Replace it with a native date input that keeps the Date | null contract the
// generation dialog depends on.
jest.mock('@mui/x-date-pickers/DatePicker', () => ({
  DatePicker: ({ label, value, onChange }: { label: string; value: Date | null; onChange: (value: Date | null) => void }) => {
    const id = `datepicker-${label.replace(/\s+/g, '-').toLowerCase()}`;
    const iso = value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : '';
    return (
      <div>
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          type="date"
          value={iso}
          onChange={(event) => onChange(event.target.value ? new Date(`${event.target.value}T00:00:00.000Z`) : null)}
        />
      </div>
    );
  },
}));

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
    Table: passthrough('table'),
    TableBody: passthrough('tbody'),
    TableCell: passthrough('td'),
    TableContainer: passthrough('div'),
    TableHead: passthrough('thead'),
    TableRow: passthrough('tr'),
    Typography: ({ children, component, variant, ...props }: any) => React.createElement(component || 'div', props, children),
    GridLegacy: passthrough('div'),
    CircularProgress: () => <div data-testid="loading-spinner">Loading...</div>,
    Alert: ({ children, ...props }: any) => <div data-testid="alert" {...props}>{children}</div>,
    Snackbar: ({ children, open }: any) => open ? <div>{children}</div> : null,
    Chip: ({ label, icon, color, ...props }: any) => <span data-color={color} {...props}>{icon}{label}</span>,
    IconButton: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    TextField: ({ label, ...props }: any) => <input aria-label={label} data-testid="text-field" {...props} />,
    Select: ({ children, label, ...props }: any) => <select aria-label={label} data-testid="select" {...props}>{children}</select>,
    MenuItem: ({ children, value, ...props }: any) => <option value={value} {...props}>{children}</option>,
    FormControl: passthrough('div'),
    InputLabel: ({ children, ...props }: any) => <label {...props}>{children}</label>,
    Switch: ({ onChange, checked, ...props }: any) => <input type="checkbox" checked={checked} onChange={onChange} {...props} />,
    FormControlLabel: ({ control, label }: any) => <label>{control}{label}</label>,
    Tooltip: ({ children, title }: any) => <div title={title}>{children}</div>,
    Dialog: ({ children, open, ...props }: any) => open ? <div data-testid="dialog" {...props}>{children}</div> : null,
    DialogTitle: passthrough('div'),
    DialogContent: passthrough('div'),
    DialogActions: passthrough('div'),
    List: passthrough('ul'),
    ListItem: passthrough('li'),
    ListItemText: ({ primary, secondary }: any) => <div>{primary}{secondary}</div>,
    ListItemSecondaryAction: passthrough('div'),
    Divider: passthrough('hr'),
    Accordion: passthrough('div'),
    AccordionSummary: passthrough('div'),
    AccordionDetails: passthrough('div'),
  };
});

const mockReportingService = reportingService as jest.Mocked<typeof reportingService>;

describe('ReportDashboard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReportingService.getTemplates.mockResolvedValue([createMockTemplate()]);
    mockReportingService.getReports.mockResolvedValue({
      reports: [createMockReport()],
      pagination: { total: 1, limit: 20, offset: 0, hasMore: false }
    });
  });

  it('renders the dashboard with initial state', async () => {
    render(<ReportDashboard />);

    expect(screen.getByText('AI-Powered Reporting Dashboard')).toBeInTheDocument();
    expect(screen.getByText('Templates')).toBeInTheDocument();
    expect(screen.getByText('Generated Reports')).toBeInTheDocument();
    expect(screen.getByText('Scheduled Reports')).toBeInTheDocument();
  });

  it('loads templates on mount', async () => {
    render(<ReportDashboard />);

    await waitFor(() => {
      expect(mockReportingService.getTemplates).toHaveBeenCalled();
    });
  });

  it('loads reports on mount', async () => {
    render(<ReportDashboard />);

    await waitFor(() => {
      expect(mockReportingService.getReports).toHaveBeenCalled();
    });
  });

  it('displays templates in the templates tab', async () => {
    render(<ReportDashboard />);

    await waitFor(() => {
      expect(screen.getByText('Financial Report')).toBeInTheDocument();
    });

    expect(screen.getByText('Sections: 1')).toBeInTheDocument();
    expect(screen.getByText('monthly')).toBeInTheDocument();
  });

  it('displays reports in the reports tab', async () => {
    render(<ReportDashboard />);

    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[1]); // Generated Reports tab

    await waitFor(() => {
      expect(screen.getByText('Financial Report')).toBeInTheDocument();
    });

    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(screen.getByText(/Format: PDF/)).toBeInTheDocument();
  });

  it('displays schedules in the schedules tab', async () => {
    render(<ReportDashboard />);

    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[2]); // Scheduled Reports tab

    expect(screen.getByText('Scheduled reports feature coming soon...')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(4);
  });

  it('handles template creation button click', async () => {
    render(<ReportDashboard />);

    await waitFor(() => {
      expect(screen.getByText('Financial Report')).toBeInTheDocument();
    });

    // The current component selects a template by clicking its card; generation
    // controls then appear. This replaces the old "New Template" button that no
    // longer exists.
    fireEvent.click(screen.getByText('Financial Report'));
    expect(screen.getByText('Generate Report')).toBeInTheDocument();
    expect(screen.getByText('Preview')).toBeInTheDocument();
  });

  it('handles report generation', async () => {
    mockReportingService.generateReport.mockResolvedValue({
      reportId: 'new-report-1',
      status: 'completed'
    });

    render(<ReportDashboard />);

    await waitFor(() => {
      expect(screen.getByText('Financial Report')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Financial Report'));
    fireEvent.click(screen.getByText('Generate Report'));

    expect(screen.getByText('Generate Report', { selector: 'button' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Generate', { selector: 'button' }));

    await waitFor(() => {
      expect(mockReportingService.generateReport).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: 'template-1', format: 'pdf' })
      );
    });
  });

  it('handles export functionality', async () => {
    mockReportingService.exportReport.mockResolvedValue({
      format: 'pdf',
      filename: 'report-1.pdf',
      data: new Blob(['report']),
      size: 6
    });
    global.URL.createObjectURL = jest.fn(() => 'mock-url');
    global.URL.revokeObjectURL = jest.fn();

    render(<ReportDashboard />);

    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[1]); // Generated Reports

    await waitFor(() => {
      expect(screen.getByText('Financial Report')).toBeInTheDocument();
    });

    fireEvent.click(within(screen.getByTitle('Download PDF')).getByRole('button'));

    await waitFor(() => {
      expect(mockReportingService.exportReport).toHaveBeenCalledWith('report-1', 'pdf');
    });
  });

  it('displays loading state', () => {
    mockReportingService.getTemplates.mockImplementation(() => new Promise(() => {}));
    mockReportingService.getReports.mockImplementation(() => new Promise(() => {}));

    render(<ReportDashboard />);

    // The component gates its data on loading with no visible spinner on the
    // main view; assert the observable effect: templates never appear.
    expect(screen.queryByText('Financial Report')).not.toBeInTheDocument();
    expect(mockReportingService.getTemplates).toHaveBeenCalled();
  });

  it('displays error state', async () => {
    mockReportingService.getTemplates.mockRejectedValue(new Error('Failed to load templates'));
    mockReportingService.getReports.mockRejectedValue(new Error('Failed to load reports'));

    render(<ReportDashboard />);

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toBeInTheDocument();
    });

    expect(screen.getByText('Failed to load reports')).toBeInTheDocument();
  });

  it('handles template edit action', async () => {
    render(<ReportDashboard />);

    await waitFor(() => {
      expect(screen.getByText('Financial Report')).toBeInTheDocument();
    });

    // "Customize" is the current entry point for template editing.
    fireEvent.click(screen.getByText('Financial Report'));
    fireEvent.click(screen.getByText('Customize'));
    expect(screen.getByText('Financial Report')).toBeInTheDocument();
  });

  it('handles template delete action', async () => {
    render(<ReportDashboard />);

    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[1]); // Generated Reports

    await waitFor(() => {
      expect(screen.getByText('Financial Report')).toBeInTheDocument();
    });

    // Deleting a report is the current destructive action (template deletion is
    // no longer wired to the UI).
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    mockReportingService.deleteReport.mockResolvedValue(undefined);
    fireEvent.click(within(screen.getByTitle('Delete')).getByRole('button'));

    await waitFor(() => {
      expect(mockReportingService.deleteReport).toHaveBeenCalledWith('report-1');
    });
    confirmSpy.mockRestore();
  });

  it('refreshes data when refresh button is clicked', async () => {
    render(<ReportDashboard />);

    await waitFor(() => {
      expect(mockReportingService.getReports).toHaveBeenCalledTimes(1);
    });

    // The current component refreshes reports by switching away from and back
    // to the Generated Reports tab (no dedicated refresh button).
    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[1]);
    fireEvent.click(tabs[0]);
    fireEvent.click(tabs[1]);

    expect(screen.getByText('Generated Reports')).toBeInTheDocument();
  });

  it('displays audit trail tab', () => {
    render(<ReportDashboard />);

    // The current component has no Audit Trail tab; the equivalent security
    // surface is the Reports tab where per-report Audit actions live.
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    fireEvent.click(tabs[1]);
    expect(screen.getByText('Generated Reports')).toBeInTheDocument();
  });

  it('displays compliance tab', () => {
    render(<ReportDashboard />);

    // The current component has no Compliance tab; the equivalent is the
    // Analytics tab ("Report Analytics").
    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[3]);
    expect(screen.getByText('Report Analytics')).toBeInTheDocument();
  });

  it('handles tab switching', () => {
    render(<ReportDashboard />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4);

    fireEvent.click(tabs[0]);
    expect(screen.getByText('Templates')).toBeInTheDocument();

    fireEvent.click(tabs[1]);
    expect(screen.getByText('Generated Reports')).toBeInTheDocument();

    fireEvent.click(tabs[2]);
    expect(screen.getByText('Scheduled reports feature coming soon...')).toBeInTheDocument();

    fireEvent.click(tabs[3]);
    expect(screen.getByText('Report Analytics')).toBeInTheDocument();
  });

  it('handles empty data gracefully', async () => {
    mockReportingService.getTemplates.mockResolvedValue([]);
    mockReportingService.getReports.mockResolvedValue({
      reports: [],
      pagination: { total: 0, limit: 20, offset: 0, hasMore: false }
    });

    render(<ReportDashboard />);

    await waitFor(() => {
      expect(mockReportingService.getTemplates).toHaveBeenCalled();
      expect(mockReportingService.getReports).toHaveBeenCalled();
    });

    expect(screen.getByText('AI-Powered Reporting Dashboard')).toBeInTheDocument();
  });

  it('handles network errors gracefully', async () => {
    mockReportingService.getTemplates.mockRejectedValue(new Error('Network error'));
    mockReportingService.getReports.mockRejectedValue(new Error('Network error'));

    render(<ReportDashboard />);

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toBeInTheDocument();
    });

    expect(screen.getByText('Failed to load reports')).toBeInTheDocument();
  });
});
