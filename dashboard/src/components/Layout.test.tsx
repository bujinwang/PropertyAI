import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Layout from './Layout';
import { ThemeProvider } from '../contexts/ThemeContext';

// Mock the AuthContext as the Header component uses it
jest.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { name: 'Test User' },
    logout: jest.fn(),
  }),
}));

describe('Layout Component', () => {
  beforeEach(() => {
    // Header renders ThemeSwitcher, which reads the app-level theme context
    // (`useThemeMode`) and therefore needs the application ThemeProvider, not
    // a bare MUI ThemeProvider.
    render(
      <ThemeProvider>
        <MemoryRouter>
          <Layout />
        </MemoryRouter>
      </ThemeProvider>
    );
  });

  it('renders the header with the application title', () => {
    expect(screen.getByText('PropertyAI Dashboard')).toBeInTheDocument();
  });

  it('renders the main navigation links', () => {
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
    expect(screen.getByText('AI Insights')).toBeInTheDocument();
    expect(screen.getByText('Maintenance')).toBeInTheDocument();
  });

  it('renders the main content area', () => {
    expect(screen.getByRole('main')).toBeInTheDocument();
  });
});
