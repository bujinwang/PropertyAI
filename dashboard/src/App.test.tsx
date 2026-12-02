import React from 'react';
import { render, screen } from '@testing-library/react';
import App from './App';

test('renders the dashboard sign-in shell', () => {
  render(<App />);
  const headingElement = screen.getByText(/PropertyAI Dashboard/i);
  expect(headingElement).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
});
