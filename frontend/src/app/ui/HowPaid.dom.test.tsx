// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusFirstMissing } from './Field';
import { HowPaid, MONEY_WAYS, type PaidWay } from './HowPaid';
import { Segmented } from './Segmented';
import { PAYMENT_METHODS } from '../../api/lending';
import { PAY_CHOICES } from '../../areas/staff/retail/orders-state';
import { REFUND_WAYS } from '../../areas/staff/retail/returns-state';
import { REFUND_METHODS } from '../../areas/staff/payments/state';

// Issue #1507, ADR-231: how money is paid is asked in one way, as Sell asks it.

afterEach(cleanup);

/** Presses a key on the option in focus, and lets the focus move as it does in a browser. */
async function press(key: string) {
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key });
    await new Promise((done) => setTimeout(done, 5));
  });
}
const chosen = () => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent);

describe('the arrow keys', () => {
  function Form({ ways }: { ways: readonly PaidWay<string>[] }) {
    const [value, setValue] = useState('cash');
    return <HowPaid ways={ways} value={value} onChange={setValue} />;
  }

  it('choose the way they land on, as native radios do, and go round', async () => {
    render(<Form ways={MONEY_WAYS} />);
    screen.getByRole('radio', { name: 'Cash' }).focus();
    await press('ArrowRight');
    expect([document.activeElement?.textContent, chosen()]).toEqual(['Mobile money', ['Mobile money']]);
    await press('ArrowDown');
    await press('ArrowRight');
    expect(chosen()).toEqual(['Cash']);
    await press('ArrowLeft');
    expect(chosen()).toEqual(['Bank']);
  });

  it('pass over a way that cannot be chosen now', async () => {
    render(<Form ways={MONEY_WAYS.map((w) => ({ ...w, disabled: w.value === 'mobile_money' }))} />);
    screen.getByRole('radio', { name: 'Cash' }).focus();
    await press('ArrowRight');
    expect([document.activeElement?.textContent, chosen()]).toEqual(['Bank', ['Bank']]);
  });

  it('only move on every other choice, which may open a report', async () => {
    const open = vi.fn();
    render(<Segmented label="Show" options={MONEY_WAYS} value="cash" onChange={open} />);
    screen.getByRole('radio', { name: 'Cash' }).focus();
    await press('ArrowRight');
    expect(document.activeElement?.textContent).toBe('Mobile money');
    expect(open).not.toHaveBeenCalled();
  });
});

describe('how it is paid', () => {
  it('says it is needed to a screen reader too', () => {
    const { rerender } = render(<HowPaid ways={MONEY_WAYS} value="cash" onChange={() => {}} required />);
    expect(screen.getByRole('radiogroup').getAttribute('aria-required')).toBe('true');
    rerender(<HowPaid ways={MONEY_WAYS} value="cash" onChange={() => {}} />);
    expect(screen.getByRole('radiogroup').getAttribute('aria-required')).toBeNull();
  });

  it('has a spoken name that holds the words shown', () => {
    const ways: readonly { label: string; short?: string }[] = [...PAY_CHOICES, ...REFUND_WAYS, ...PAYMENT_METHODS, ...REFUND_METHODS];
    for (const w of ways) expect(w.label.toLowerCase(), w.label).toContain((w.short ?? w.label).toLowerCase());
  });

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
