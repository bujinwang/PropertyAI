import React from 'react';
import { fireEvent, screen, act } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import AICommunicationTrainingScreen from '../../pages/AICommunicationTrainingScreen';
import { ResponseSettings } from '../../types/communication-training';

// The screen has no service calls of its own; its only external dependencies
// are the two heavyweight child components with their own service/AuthContext
// dependencies. Mock them at the boundary so this suite tests the screen and
// never reaches the network.
jest.mock('../communication-training/AutomatedResponseSettings', () => ({
  __esModule: true,
  default: ({ settings, onSettingsChange, isLoading }: {
    settings: ResponseSettings;
    onSettingsChange: (value: ResponseSettings) => void;
    isLoading: boolean;
  }) => (
    <div data-testid="automated-response-settings">
      <span data-testid="settings-delay">{settings.delayMinutes}</span>
      <span data-testid="settings-loading">{String(isLoading)}</span>
      <button
        onClick={() => onSettingsChange({ ...settings, delayMinutes: 45, businessHoursOnly: true })}
      >
        Emit settings change
      </button>
    </div>
  ),
}));

jest.mock('../communication-training/TemplateApprovalWorkflow', () => ({
  __esModule: true,
  default: ({ pendingTemplates, onTemplateUpdate, isLoading }: {
    pendingTemplates: Array<{ id: string; status: string }>;
    onTemplateUpdate: (id: string, status: string, comments?: string) => void;
    isLoading: boolean;
  }) => (
    <div data-testid="template-approval-workflow">
      <span data-testid="template-count">{pendingTemplates.length}</span>
      <span data-testid="first-template-status">{pendingTemplates[0]?.status}</span>
      <span data-testid="approval-loading">{String(isLoading)}</span>
      <button onClick={() => onTemplateUpdate('1', 'approved', 'Looks good')}>
        Approve first template
      </button>
    </div>
  ),
}));

describe('AICommunicationTrainingScreen', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
  });

  const renderScreen = () => render(<AICommunicationTrainingScreen />);

  const finishLoading = () => {
    act(() => {
      jest.advanceTimersByTime(1000);
    });
  };

  it('shows a loading state before the simulated initial load completes', () => {
    renderScreen();

    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'AI Communication Training' })).not.toBeInTheDocument();
  });

  it('renders the page heading and description after loading', () => {
    renderScreen();
    finishLoading();

    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'AI Communication Training' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Configure how the AI communicates with tenants/i)
    ).toBeInTheDocument();
  });

  it('renders both child sections with the initial state', () => {
    renderScreen();
    finishLoading();

    expect(screen.getByTestId('automated-response-settings')).toBeInTheDocument();
    expect(screen.getByTestId('template-approval-workflow')).toBeInTheDocument();
    expect(screen.getByTestId('settings-delay')).toHaveTextContent('15');
    expect(screen.getByTestId('template-count')).toHaveTextContent('3');
    expect(screen.getByTestId('first-template-status')).toHaveTextContent('pending');
  });

  it('passes the loaded (not loading) flag to both children', () => {
    renderScreen();
    finishLoading();

    expect(screen.getByTestId('settings-loading')).toHaveTextContent('false');
    expect(screen.getByTestId('approval-loading')).toHaveTextContent('false');
  });

  it('renders the informational placeholder for upcoming components', () => {
    renderScreen();
    finishLoading();

    expect(screen.getByRole('alert')).toHaveTextContent(
      /Additional components \(Scenario Review, Tone & Style Configuration\)/
    );
  });

  it('updates the review state when the template workflow reports an approval', () => {
    renderScreen();
    finishLoading();

    expect(screen.getByTestId('first-template-status')).toHaveTextContent('pending');
    fireEvent.click(screen.getByRole('button', { name: 'Approve first template' }));

    // The screen maps over pendingTemplates and stamps the reviewed template.
    expect(screen.getByTestId('first-template-status')).toHaveTextContent('approved');
  });

  it('keeps the settings child driven by screen state after a change', () => {
    renderScreen();
    finishLoading();

    fireEvent.click(screen.getByRole('button', { name: 'Emit settings change' }));

    expect(screen.getByTestId('settings-delay')).toHaveTextContent('45');
  });
});
