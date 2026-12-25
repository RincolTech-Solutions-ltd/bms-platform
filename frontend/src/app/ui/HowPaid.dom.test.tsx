// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusFirstMissing } from './Field';
import { HowPaid, MONEY_WAYS } from './HowPaid';

// Issue #1507, ADR-231: how money is paid is asked in one way, as Sell asks it.

afterEach(cleanup);

describe('how it is paid', () => {
  it('asks How is it paid? over the ways, the chosen one on', () => {
    render(<HowPaid ways={MONEY_WAYS} value="cash" onChange={() => {}} />);
    expect(screen.getByRole('radiogroup', { name: 'How is it paid?' })).toBeTruthy();
    expect(screen.getAllByRole('radio').map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([['Cash', 'true'], ['Mobile money', 'false'], ['Bank', 'false']]);
  });

  it('shows the short name of a long way and keeps the full one for a screen reader', () => {
    const chosen = vi.fn();
    render(<HowPaid ways={[...MONEY_WAYS, { value: 'credit', label: 'Credit (pay later)', short: 'Credit' }]} value="cash" onChange={chosen} />);
    const credit = screen.getByRole('radio', { name: 'Credit (pay later)' });
    expect(credit.textContent).toBe('Credit');
    fireEvent.click(credit);
    expect(chosen).toHaveBeenCalledWith('credit');
  });

  it('is where Save goes while nothing is chosen, and says it was left only when it is', () => {
    const left = vi.fn();
    const { container } = render(<><HowPaid id="how" ways={MONEY_WAYS} value="" onChange={() => {}} needed invalid onBlur={left} /><button type="button">Save</button></>);
    expect(focusFirstMissing(container)).toBe(true);
    const group = screen.getByRole('radiogroup');
    expect(group.contains(document.activeElement)).toBe(true);
    expect(group.getAttribute('aria-invalid')).toBe('true');
    screen.getByRole('radio', { name: 'Bank' }).focus();
    expect(left).not.toHaveBeenCalled();
    screen.getByRole('button', { name: 'Save' }).focus();
    expect(left).toHaveBeenCalledTimes(1);
  });
});
