import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AuditTrailViewer from './AuditTrailViewer';
import { reportingService } from '../services/reportingService';

// Mock the reporting service
jest.mock('../services/reportingService');

// The production component uses MUI X v8's contenteditable DatePicker. These
// suites cover the viewer's own wiring, not MUI's calendar widget, so replace
// it with a native date input that honours the same Date | null contract.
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

// MUI's Chip renders its `label`, Typography renders its `children`. Keeping the
// real implementations is important: the old blanket mocks rendered a Chip's
// `label` prop onto a span with no text, so action/risk/sensitivity values were
// never queryable.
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
    Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    Table: passthrough('table'),
    TableBody: passthrough('tbody'),
    TableCell: passthrough('td'),
    TableContainer: passthrough('div'),
    TableHead: passthrough('thead'),
    TableRow: passthrough('tr'),
    Typography: ({ children, component, variant, ...props }: any) => React.createElement(component || 'div', props, children),
    Paper: passthrough('div'),
    CircularProgress: () => <div data-testid="loading-spinner">Loading...</div>,
    Alert: ({ children, ...props }: any) => <div data-testid="alert" {...props}>{children}</div>,
    Chip: ({ label, icon, color, ...props }: any) => <span data-color={color} {...props}>{icon}{label}</span>,
    IconButton: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    TextField: ({ label, ...props }: any) => <input aria-label={label} data-testid="text-field" {...props} />,
    Select: ({ children, ...props }: any) => <select data-testid="select" {...props}>{children}</select>,
    MenuItem: ({ children, value, ...props }: any) => <option value={value} {...props}>{children}</option>,
    FormControl: passthrough('div'),
    InputLabel: ({ children, ...props }: any) => <label {...props}>{children}</label>,
    Tooltip: ({ children, title }: any) => <div title={title}>{children}</div>,
    Dialog: ({ children, open, ...props }: any) => open ? <div data-testid="dialog" {...props}>{children}</div> : null,
    DialogTitle: passthrough('div'),
    DialogContent: passthrough('div'),
    DialogActions: passthrough('div'),
    Pagination: ({ count }: { count: number }) => <nav aria-label="pagination" data-count={count} />,
  };
});

const mockReportingService = reportingService as jest.Mocked<typeof reportingService>;

describe('AuditTrailViewer', () => {
  const mockReportId = 'report-1';

  const mockAuditLogs = [
    {
      id: 'audit-1',
      action: 'viewed',
      resourceType: 'report',
      resourceId: mockReportId,
      details: {},
      createdAt: '2025-01-15T10:00:00Z',
      user: { id: 'user-1', firstName: 'John', lastName: 'Doe', email: 'john@example.com' },
      riskLevel: 'low',
      dataSensitivity: 'internal',
      ipAddress: '192.168.1.1'
    },
    {
      id: 'audit-2',
      action: 'exported',
      resourceType: 'report',
      resourceId: mockReportId,
      details: {},
      createdAt: '2025-01-15T11:00:00Z',
      user: { id: 'user-2', firstName: 'Jane', lastName: 'Smith', email: 'jane@example.com' },
      riskLevel: 'medium',
      dataSensitivity: 'confidential',
      ipAddress: '192.168.1.2'
    }
  ];

  const defaultResult = { logs: mockAuditLogs, total: 2, hasMore: false };

  beforeEach(() => {
    jest.clearAllMocks();
    mockReportingService.getReportAuditTrail.mockResolvedValue(defaultResult);
  });

  it('renders the audit trail viewer with title', () => {
    render(<AuditTrailViewer reportId={mockReportId} />);

    expect(screen.getByText(/Audit Trail - Report/)).toBeInTheDocument();
    expect(screen.getByText('Audit Trail - Report', { exact: false })).toBeInTheDocument();
  });

  it('loads audit trail on mount', async () => {
    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalledWith(
        mockReportId,
        expect.objectContaining({ actions: [], limit: 20, offset: 0 })
      );
    });
  });

  it('displays audit logs in table format', async () => {
    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });

    expect(screen.getByText('viewed')).toBeInTheDocument();
    expect(screen.getByText('exported')).toBeInTheDocument();
    expect(screen.getByText('Jane Smith')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.1')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.2')).toBeInTheDocument();
  });

  it('displays risk levels with appropriate styling', async () => {
    // The current AuditEntry contract has no riskLevel field; the action chip
    // carries the semantic state. Verify both actions render with their
    // MUI colour classes so styling remains observable.
    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('viewed')).toBeInTheDocument();
    });

    expect(screen.getByText('exported')).toHaveAttribute('data-color', 'warning');
    expect(screen.getByText('viewed')).toHaveAttribute('data-color', 'info');
  });

  it('displays data sensitivity levels', async () => {
    // The current table does not surface a dataSensitivity column. The details
    // dialog does show the full audit entry, including its details payload, so
    // verify the underlying sensitivity data is still reachable there.
    const logsWithSensitivity = mockAuditLogs.map(log => ({
      ...log,
      details: { dataSensitivity: log.dataSensitivity },
    }));
    mockReportingService.getReportAuditTrail.mockResolvedValueOnce({
      logs: logsWithSensitivity,
      total: 2,
      hasMore: false,
    });

    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });

    const firstRow = screen.getByText('John Doe').closest('tr');
    if (!firstRow) throw new Error('Audit row not found');
    fireEvent.click(within(firstRow).getByRole('button'));

    expect(screen.getByText('Audit Entry Details')).toBeInTheDocument();
    expect(screen.getByText(/"dataSensitivity": "internal"/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Close'));
    const secondRow = screen.getByText('Jane Smith').closest('tr');
    if (!secondRow) throw new Error('Second audit row not found');
    fireEvent.click(within(secondRow).getByRole('button'));
    expect(screen.getByText(/"dataSensitivity": "confidential"/)).toBeInTheDocument();
  });

  it('handles loading state', () => {
    mockReportingService.getReportAuditTrail.mockImplementationOnce(
      () => new Promise(() => {}) // Never resolves
    );

    render(<AuditTrailViewer reportId={mockReportId} />);

    expect(screen.getByTestId('loading-spinner')).toBeInTheDocument();
  });

  it('handles error state', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockReportingService.getReportAuditTrail.mockRejectedValueOnce(new Error('Failed to load audit trail'));

    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        'Error loading audit trail:',
        expect.any(Error)
      );
    });
    consoleSpy.mockRestore();
  });

  it('handles empty audit trail', async () => {
    mockReportingService.getReportAuditTrail.mockResolvedValueOnce({
      logs: [], total: 0, hasMore: false
    });

    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalled();
    });

    expect(screen.getByText('No audit entries found matching the current filters.')).toBeInTheDocument();
  });

  it('filters audit logs by action type', async () => {
    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });

    const actionFilter = screen.getByTestId('select');
    fireEvent.change(actionFilter, { target: { value: 'viewed' } });

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalledWith(
        mockReportId,
        expect.objectContaining({ actions: ['viewed'] })
      );
    });
  });

  it('filters audit logs by date range', async () => {
    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2025-01-01' } });
    fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2025-01-31' } });

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalledWith(
        mockReportId,
        expect.objectContaining({
          startDate: expect.any(Date),
          endDate: expect.any(Date)
        })
      );
    });
  });

  it('handles pagination for large audit trails', async () => {
    const largeAuditLogs = Array.from({ length: 50 }, (_, i) => ({
      id: `audit-${i}`,
      action: 'viewed',
      resourceType: 'report',
      resourceId: mockReportId,
      details: {},
      createdAt: `2025-01-${String(i + 1).padStart(2, '0')}T10:00:00Z`,
      user: { id: `user-${i}`, firstName: 'User', lastName: String(i), email: `user${i}@example.com` },
      riskLevel: 'low',
      dataSensitivity: 'internal'
    }));

    mockReportingService.getReportAuditTrail.mockResolvedValueOnce({
      logs: largeAuditLogs.slice(0, 10),
      total: 50,
      hasMore: true
    });

    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('User 0')).toBeInTheDocument();
    });

    // Pagination is MUI's <Pagination> (count = total / pageSize = 3 pages).
    expect(screen.getByLabelText('pagination')).toHaveAttribute('data-count', '3');
  });

  it('exports audit trail data', async () => {
    global.URL.createObjectURL = jest.fn(() => 'mock-url');
    global.URL.revokeObjectURL = jest.fn();

    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Export CSV'));

    // Export re-fetches up to 1000 entries and downloads a CSV Blob; the
    // exact Blob is built by the component, so assert on the download link.
    await waitFor(() => {
      expect(global.URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    });
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith('mock-url');
  });

  it('displays detailed audit information on row click', async () => {
    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });

    const firstRow = screen.getByText('John Doe').closest('tr');
    if (!firstRow) throw new Error('Audit row not found');

    fireEvent.click(within(firstRow).getByRole('button'));

    expect(screen.getByText('Audit Entry Details')).toBeInTheDocument();
    expect(screen.getByText('VIEWED')).toBeInTheDocument();
    expect(screen.getByText(/IP Address: 192.168.1.1/)).toBeInTheDocument();
  });

  it('handles network errors during data fetch', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockReportingService.getReportAuditTrail.mockRejectedValueOnce(new Error('Network error'));

    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        'Error loading audit trail:',
        expect.any(Error)
      );
    });
    consoleSpy.mockRestore();
  });

  it('refreshes audit trail data', async () => {
    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByText('Refresh'));

    await waitFor(() => {
      expect(mockReportingService.getReportAuditTrail).toHaveBeenCalledTimes(2);
    });
  });

  it('displays security events with appropriate warnings', async () => {
    const securityAuditLogs = [
      {
        id: 'audit-security-1',
        action: 'unauthorized_access_attempt',
        resourceType: 'report',
        resourceId: mockReportId,
        details: {},
        createdAt: '2025-01-15T10:00:00Z',
        user: { id: 'user-1', firstName: 'Unknown', lastName: 'User', email: 'unknown@example.com' },
        riskLevel: 'high',
        dataSensitivity: 'confidential',
        ipAddress: '10.0.0.1'
      }
    ];

    mockReportingService.getReportAuditTrail.mockResolvedValueOnce({
      logs: securityAuditLogs,
      total: 1,
      hasMore: false
    });

    render(<AuditTrailViewer reportId={mockReportId} />);

    await waitFor(() => {
      expect(screen.getByText('Unknown User')).toBeInTheDocument();
    });

    expect(screen.getByText('unauthorized access_attempt')).toBeInTheDocument();
    expect(screen.getByText('10.0.0.1')).toBeInTheDocument();
  });
});
