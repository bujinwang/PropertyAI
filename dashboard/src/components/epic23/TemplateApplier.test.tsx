import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import TemplateApplier from './TemplateApplier';

// The component loads the accessible templates and applies the layout through
// `fetch`, so the suite drives those calls through a mocked global fetch.
const mockFetch = jest.fn();
const availableComponents = ['MaintenanceAlerts', 'Chart'];

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

describe('TemplateApplier', () => {
  const userId = 'test-user';
  const role = 'manager';

  beforeEach(() => {
    mockFetch.mockReset();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('renders children when no template', async () => {
    render(<TemplateApplier userId={userId} role={role} availableComponents={availableComponents}>
      <div data-testid="default-content">Default Content</div>
    </TemplateApplier>);

    expect(screen.getByTestId('default-content')).toBeInTheDocument();
  });

  it('loads and applies template layout', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({
        data: [{ id: 'test-template', layout: [{ type: 'alerts' }, { type: 'unknown' }] }],
      }))
      .mockResolvedValueOnce(jsonResponse({ data: [{ type: 'alerts' }] }));

    render(<TemplateApplier templateId="test-template" userId={userId} role={role} availableComponents={availableComponents}>
      <div data-testid="default">Default</div>
    </TemplateApplier>);

    await waitFor(() => {
      expect(screen.getByText('Maintenance Alerts Component')).toBeInTheDocument(); // From layout
    });
    expect(screen.queryByTestId('default')).not.toBeInTheDocument(); // Overridden
  });

  it('falls back to children when template load fails', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Load failed'));
    render(<TemplateApplier templateId="fail" userId={userId} role={role} availableComponents={availableComponents}>
      <div data-testid="fallback">Fallback Content</div>
    </TemplateApplier>);

    await waitFor(() => {
      expect(screen.getByTestId('fallback')).toBeInTheDocument();
    });
  });

  it('renders loading state while fetching template', () => {
    mockFetch.mockImplementation(() => new Promise(() => {})); // Pending
    const { container } = render(<TemplateApplier templateId="loading" userId={userId} role={role} availableComponents={availableComponents}>
      <div>Content</div>
    </TemplateApplier>);

    expect(container.textContent).toContain('Loading template...');
  });
});