import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import ChartWidget from './ChartWidget';
import { WidgetConfig, TrendData } from '../services/dashboardService';

// Mock the canvas-based chart components. The real data adapters
// (`trendToSeries` / `trendToBarSeries`) are kept so the widget still exercises
// the actual trend -> series conversion instead of a hand-rolled duplicate.
jest.mock('./charts', () => {
  const actual = jest.requireActual('./charts');
  return {
    ...actual,
    LineChart: ({ title, series, height }: any) => (
      <div
        data-testid="line-chart"
        data-title={title}
        data-series-count={series?.length ?? 0}
        data-points={series?.[0]?.data?.length ?? 0}
      >
        Line Chart Mock, height {height}
      </div>
    ),
    BarChart: ({ title, series, height }: any) => (
      <div
        data-testid="bar-chart"
        data-title={title}
        data-series-count={series?.length ?? 0}
      >
        Bar Chart Mock, height {height}
      </div>
    ),
    PieChart: ({ title, data, height }: any) => (
      <div data-testid="pie-chart" data-title={title} data-data-count={data?.length ?? 0}>
        Pie Chart Mock, height {height}
      </div>
    ),
    HeatMap: ({ title, data, height }: any) => (
      <div data-testid="heat-map" data-title={title} data-data-count={data?.length ?? 0}>
        Heat Map Mock, height {height}
      </div>
    ),
  };
});

const theme = createTheme();

const mockWidget: WidgetConfig = {
  id: 'test-widget',
  type: 'line-chart',
  title: 'Test Chart',
  position: { x: 0, y: 0, w: 4, h: 3 },
  dataSource: 'test-source',
  filters: {},
  settings: { showFooter: true },
};

const mockData: TrendData[] = [
  { date: '2023-01-01', value: 100, label: 'Jan' },
  { date: '2023-01-02', value: 150, label: 'Feb' },
];

const renderWithTheme = (component: React.ReactElement) =>
  render(<ThemeProvider theme={theme}>{component}</ThemeProvider>);

describe('ChartWidget', () => {
  test('renders line chart with data', () => {
    renderWithTheme(
      <ChartWidget
        widget={mockWidget}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    const chart = screen.getByTestId('line-chart');
    expect(chart).toBeInTheDocument();
    expect(chart).toHaveAttribute('data-title', '');
    // Both trend points were adapted into a single series.
    expect(chart).toHaveAttribute('data-series-count', '1');
    expect(chart).toHaveAttribute('data-points', '2');
    expect(screen.getByText('Test Chart')).toBeInTheDocument();
  });

  test('renders bar chart when type is bar-chart', () => {
    const barWidget: WidgetConfig = { ...mockWidget, type: 'bar-chart' };
    renderWithTheme(
      <ChartWidget
        widget={barWidget}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    expect(screen.getByTestId('bar-chart')).toHaveAttribute('data-series-count', '1');
  });

  test('renders pie chart when type is pie-chart', () => {
    const pieWidget: WidgetConfig = { ...mockWidget, type: 'pie-chart' };
    renderWithTheme(
      <ChartWidget
        widget={pieWidget}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    expect(screen.getByTestId('pie-chart')).toBeInTheDocument();
  });

  test('renders heat map when type is heat-map', () => {
    const heatWidget: WidgetConfig = { ...mockWidget, type: 'heat-map' };
    renderWithTheme(
      <ChartWidget
        widget={heatWidget}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    expect(screen.getByTestId('heat-map')).toBeInTheDocument();
  });

  test('shows loading state', () => {
    renderWithTheme(
      <ChartWidget
        widget={mockWidget}
        data={mockData}
        loading={true}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    // While loading the chart is replaced by MUI Skeletons.
    expect(screen.queryByTestId('line-chart')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThan(0);
  });

  test('shows error state', () => {
    renderWithTheme(
      <ChartWidget
        widget={mockWidget}
        data={mockData}
        error="Test error"
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    expect(screen.getByText('Test error')).toBeInTheDocument();
  });

  test('shows unsupported type message', () => {
    const unsupportedWidget = { ...mockWidget, type: 'unsupported' as any };
    renderWithTheme(
      <ChartWidget
        widget={unsupportedWidget}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    expect(screen.getByText('Unsupported chart type: unsupported')).toBeInTheDocument();
  });

  test('action buttons appear on hover (via class)', () => {
    renderWithTheme(
      <ChartWidget
        widget={mockWidget}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    // Since hover is CSS, test presence
    const refreshIcon = screen.getByLabelText('Refresh');
    const settingsIcon = screen.getByLabelText('Settings');
    const fullscreenIcon = screen.getByLabelText('Fullscreen');

    expect(refreshIcon).toBeInTheDocument();
    expect(settingsIcon).toBeInTheDocument();
    expect(fullscreenIcon).toBeInTheDocument();
  });

  test('handles refresh click', () => {
    const mockRefresh = jest.fn();
    renderWithTheme(
      <ChartWidget
        widget={mockWidget}
        data={mockData}
        onRefresh={mockRefresh}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    const refreshButton = screen.getByLabelText('Refresh');
    fireEvent.click(refreshButton);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  test('shows footer when enabled', () => {
    const widgetWithFooter = { ...mockWidget, settings: { showFooter: true } };
    renderWithTheme(
      <ChartWidget
        widget={widgetWithFooter}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    expect(screen.getByText(/Last updated:/)).toBeInTheDocument();
  });

  test('footer not shown when disabled', () => {
    const widgetNoFooter = { ...mockWidget, settings: { showFooter: false } };
    renderWithTheme(
      <ChartWidget
        widget={widgetNoFooter}
        data={mockData}
        onRefresh={jest.fn()}
        onFullscreen={jest.fn()}
        onSettings={jest.fn()}
      />
    );

    expect(screen.queryByText(/Last updated:/)).not.toBeInTheDocument();
  });
});