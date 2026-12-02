import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { render } from '../../../utils/test-utils';
import SuggestionChip from './SuggestionChip';
import { AIFeedback } from '../../../types/ai';

describe('SuggestionChip', () => {
  it('renders the label and confidence, exposed through an accessible name', () => {
    render(
      <SuggestionChip
        label="Raise the rent threshold"
        confidence={87}
        showFeedback
        onFeedback={jest.fn()}
      />
    );

    // The chip text shows the rounded confidence percentage...
    expect(screen.getByText(/Raise the rent threshold \(87%\)/)).toBeInTheDocument();
    // ...and its accessible name carries the confidence description
    // (the chip is a div, so query by label rather than by button role).
    expect(
      screen.getByLabelText('AI suggestion: Raise the rent threshold, High confidence')
    ).toBeInTheDocument();
  });

  it('opens the feedback popover from the "Provide detailed feedback" button', async () => {
    render(
      <SuggestionChip label="Offer a payment plan" showFeedback onFeedback={jest.fn()} />
    );

    const trigger = screen.getByRole('button', { name: 'Provide detailed feedback' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', {
      name: 'How helpful was this suggestion?',
    });
    expect(dialog).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Submit positive feedback with comment' })).toBeDisabled();
  });

  it('submits a comment containing spaces through the real onFeedback callback', async () => {
    const onFeedback = jest.fn((_feedback: AIFeedback) => Promise.resolve());
    render(<SuggestionChip label="Schedule a inspection" showFeedback onFeedback={onFeedback} />);

    fireEvent.click(screen.getByRole('button', { name: 'Provide detailed feedback' }));

    const comment = 'This suggestion covers spaces and punctuation.';
    const textarea = await screen.findByRole('textbox', { name: 'Additional feedback comment' });
    // userEvent.type would exercise real keystrokes; fireEvent.change with the
    // same string also verifies that spaces survive into the controlled value.
    fireEvent.change(textarea, { target: { value: comment } });
    expect(textarea).toHaveValue(comment);

    fireEvent.click(screen.getByRole('button', { name: 'Submit positive feedback with comment' }));

    // Feedback is debounced by 300ms in the component.
    await waitFor(() => expect(onFeedback).toHaveBeenCalledTimes(1));
    expect(onFeedback.mock.calls[0][0]).toEqual(
      expect.objectContaining({ type: 'positive', comment })
    );
    expect(onFeedback.mock.calls[0][0].comment).toContain(' ');
    expect(onFeedback.mock.calls[0][0].timestamp).toBeInstanceOf(Date);
  });

  it('closes the popover on Escape without submitting feedback', async () => {
    const onFeedback = jest.fn((_feedback: AIFeedback) => Promise.resolve());
    render(<SuggestionChip label="Approve the vendor" showFeedback onFeedback={onFeedback} />);

    const trigger = screen.getByRole('button', { name: 'Provide detailed feedback' });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(onFeedback).not.toHaveBeenCalled();
  });
});
