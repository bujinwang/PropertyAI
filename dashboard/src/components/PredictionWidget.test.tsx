import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import PredictionWidget from './PredictionWidget';

const theme = createTheme();

const mockPrediction: React.ComponentProps<typeof PredictionWidget>['prediction'] = {
  id: 'test-pred',
  metric: 'Occupancy Rate',
  currentValue: 0.75,
  predictedValue: 0.85,
  confidence: 85,
  trend: 'up',
  timeframe: '30 days',
  explanation: 'Based on recent market trends and tenant retention patterns.',
  factors: [
    { name: 'Market Demand', impact: 'positive', weight: 0.4 },
    { name: 'Maintenance Response', impact: 'positive', weight: 0.3 },
    { name: 'Pricing Strategy', impact: 'neutral', weight: 0.2 },
  ],
};

const renderWithTheme = (component: React.ReactElement) =>
  render(<ThemeProvider theme={theme}>{component}</ThemeProvider>);

describe('PredictionWidget', () => {
  test('renders prediction with data', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={jest.fn()}
      />
    );

    expect(screen.getByText('Occupancy Rate Prediction')).toBeInTheDocument();
    // Confidence is shown both on the chip and next to the confidence bar.
    expect(screen.getAllByText('85%')).toHaveLength(2);
    // Predicted value is formatted as a rate (0.85 -> 85.0%).
    expect(screen.getByText('85.0%')).toBeInTheDocument();
    expect(screen.getByText('Current: 75.0% → Predicted (30 days)')).toBeInTheDocument();
    expect(screen.getByText('Prediction Confidence')).toBeInTheDocument();
    // LinearProgress rendered
  });

  test('shows trend icon for up trend', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={jest.fn()}
      />
    );

    // The trend icon is exposed to assistive tech through its titleAccess label.
    expect(screen.getByRole('img', { name: /trending up/i })).toBeInTheDocument();
  });

  test('shows details when toggled', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={jest.fn()}
      />
    );

    const detailsButton = screen.getByLabelText('Prediction Details');
    fireEvent.click(detailsButton);

    expect(screen.getByText('Prediction Explanation')).toBeInTheDocument();
    expect(
      screen.getByText('Based on recent market trends and tenant retention patterns.')
    ).toBeInTheDocument();
    expect(screen.getByText('Key Factors')).toBeInTheDocument();
    expect(screen.getByText('Market Demand (40%)')).toBeInTheDocument();
  });

  test('toggles details on second click', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={jest.fn()}
      />
    );

    const detailsButton = screen.getByLabelText('Prediction Details');
    fireEvent.click(detailsButton); // Show
    fireEvent.click(detailsButton); // Hide

    expect(screen.queryByText('Prediction Explanation')).not.toBeInTheDocument();
  });

  test('shows loading state', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        loading={true}
        onRefresh={jest.fn()}
      />
    );

    // The indeterminate loading bar plus the determinate confidence bar.
    expect(screen.getAllByRole('progressbar')).toHaveLength(2);
  });

  test('shows error state', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        error="Test error"
        onRefresh={jest.fn()}
      />
    );

    expect(screen.getByText('Test error')).toBeInTheDocument();
    const refreshIcon = screen.getByLabelText('Refresh Prediction');
    expect(refreshIcon).toBeInTheDocument();
  });

  test('handles refresh click', () => {
    const mockRefresh = jest.fn();
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={mockRefresh}
      />
    );

    const refreshButton = screen.getByLabelText('Refresh Prediction');
    fireEvent.click(refreshButton);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  test('formats rate values as percentage', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={jest.fn()}
      />
    );

    expect(screen.getByText('Current: 75.0% → Predicted (30 days)')).toBeInTheDocument();
    expect(screen.getAllByText('85%')).toHaveLength(2); // confidence chip + bar caption
  });

  test('formats cost/revenue as currency', () => {
    const costPrediction = {
      ...mockPrediction,
      metric: 'Maintenance Costs',
      currentValue: 1500,
      predictedValue: 1200,
    };
    renderWithTheme(
      <PredictionWidget
        prediction={costPrediction}
        onRefresh={jest.fn()}
      />
    );

    expect(screen.getByText('Current: $1,500 → Predicted (30 days)')).toBeInTheDocument();
    expect(screen.getByText('$1,200')).toBeInTheDocument();
  });

  test('displays factors as chips', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={jest.fn()}
      />
    );

    // After toggle
    const detailsButton = screen.getByLabelText('Prediction Details');
    fireEvent.click(detailsButton);

    expect(screen.getByText('Market Demand (40%)')).toBeInTheDocument();
    // Chip colors via class, but presence
  });

  test('footer shows last updated', () => {
    renderWithTheme(
      <PredictionWidget
        prediction={mockPrediction}
        onRefresh={jest.fn()}
      />
    );

    expect(screen.getByText(/Last updated:/)).toBeInTheDocument();
  });
});