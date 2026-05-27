import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Message } from '@receptionist/shared';
import { MessageBubble } from '../message-bubble';

const baseMessage: Message = {
  id: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  role: 'USER',
  content: 'Hello',
  externalMessageId: null,
  metadata: null,
  createdAt: '2026-05-26T12:00:00.000Z',
};

describe('MessageBubble', () => {
  it('does not render the review flag indicator when needsReview is false/undefined', () => {
    const { container } = render(<MessageBubble message={baseMessage} tz="UTC" />);
    // No element with the flagged tooltip should be present
    expect(container.querySelector('[title*="flagged" i]')).toBeNull();
    expect(container.querySelector('[aria-label*="flagged" i]')).toBeNull();
    expect(container.querySelector('.bg-destructive')).toBeNull();
  });

  it('renders the review flag indicator with reviewReason as tooltip + aria-label when needsReview is true', () => {
    render(
      <MessageBubble
        message={baseMessage}
        tz="UTC"
        needsReview
        reviewReason="no technique data"
      />,
    );
    const flag = screen.getByLabelText('no technique data');
    expect(flag).toBeInTheDocument();
    expect(flag).toHaveAttribute('title', 'no technique data');
    // The red dot itself
    expect(flag.querySelector('.bg-destructive')).toBeInTheDocument();
  });

  it('falls back to generic flagged text when reviewReason is null', () => {
    render(<MessageBubble message={baseMessage} tz="UTC" needsReview reviewReason={null} />);
    const flag = screen.getByLabelText(/flagged/i);
    expect(flag).toBeInTheDocument();
    expect(flag).toHaveAttribute('title', expect.stringMatching(/flagged/i));
  });

  it('falls back to generic flagged text when reviewReason is omitted entirely', () => {
    render(<MessageBubble message={baseMessage} tz="UTC" needsReview />);
    expect(screen.getByLabelText(/flagged/i)).toBeInTheDocument();
  });

  it('does not render flag indicator on SYSTEM messages (system rows take a different render branch)', () => {
    const systemMessage: Message = { ...baseMessage, role: 'SYSTEM', content: 'AI took over' };
    const { container } = render(
      <MessageBubble
        message={systemMessage}
        tz="UTC"
        needsReview
        reviewReason="ignored on system rows"
      />,
    );
    // SYSTEM messages render a centered italic marginalia node — no flag indicator
    expect(container.querySelector('[aria-label*="flagged" i]')).toBeNull();
    expect(container.querySelector('[aria-label="ignored on system rows"]')).toBeNull();
    expect(container.querySelector('.bg-destructive')).toBeNull();
  });

  it('renders an ASSISTANT message with the review flag when needsReview is true', () => {
    const assistantMessage: Message = {
      ...baseMessage,
      role: 'ASSISTANT',
      content: "I'm not sure — let me get a human.",
    };
    render(
      <MessageBubble
        message={assistantMessage}
        tz="UTC"
        needsReview
        reviewReason="low confidence"
      />,
    );
    const flag = screen.getByLabelText('low confidence');
    expect(flag).toBeInTheDocument();
    // Content still rendered
    expect(screen.getByText("I'm not sure — let me get a human.")).toBeInTheDocument();
  });
});
