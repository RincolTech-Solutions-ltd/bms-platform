// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataPicker, type Choice } from './DataPicker';
import { focusFirstMissing } from './Field';

// The one picker for a list of data (issue #1008, ADR-138): every entry A to Z on open, typing filters, a pick sets the value.
// Fabricated names.

const SHOPS: Choice[] = [
  { value: 'b', label: 'test shop beta' },
  { value: 'a', label: 'Test Shop Alpha', hint: 'Main shop' },
  { value: 'c', label: 'Test Shop Gamma' },
];

function Harness({ options = SHOPS, loading = false, blank, add, start = '' }: { options?: Choice[]; loading?: boolean; blank?: string; add?: { label: string; onAdd: () => void }; start?: string }) {
  const [value, setValue] = useState(start);
  return <DataPicker id="t-shop" label="Shop" noun={{ one: 'shop', many: 'shops' }} options={loading ? undefined : options} value={value} onChange={setValue} blank={blank} add={add} placeholder="Choose a shop" required />;
}

const open = () => fireEvent.click(screen.getByRole('button', { name: /Shop/ }));
const names = () => within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the data picker', () => {
  it('shows a value the list does not hold as it is, or in the words given for it (issue #1095)', () => {
    const { unmount } = render(<DataPicker id="t-gone" label="Shop" noun={{ one: 'shop', many: 'shops' }} options={SHOPS} value="x-gone" onChange={() => undefined} />);
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('x-gone');
    unmount();
    render(<DataPicker id="t-gone" label="Shop" noun={{ one: 'shop', many: 'shops' }} options={SHOPS} value="x-gone" onChange={() => undefined} missing="Shop no longer listed" />);
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('Shop no longer listed');
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).not.toContain('x-gone');
  });

  it('opens on every entry A to Z, name and case blind, before anything is typed', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('Choose a shop');
    open();
    expect(names()).toEqual(['Test Shop AlphaMain shop', 'test shop beta', 'Test Shop Gamma']);
    expect(screen.getByRole('status').textContent).toBe('3 shops');
  });

  it('filters as you type, words in any order, and says when nothing matches', () => {
    render(<Harness />);
    open();
    const box = screen.getByRole('combobox', { name: 'Shop' });
    fireEvent.change(box, { target: { value: 'gamma shop' } });
    expect(names()).toEqual(['Test Shop Gamma']);
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getAllByText('No shop matches "zzz".').length).toBeGreaterThan(0);
  });

  it('a pick sets the value, closes the screen and shows the chosen name on the button', () => {
    render(<Harness />);
    open();
    fireEvent.click(screen.getByRole('option', { name: /test shop beta/ }));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('test shop beta');
  });

  it('offers the blank row first, only before anything is typed, and a pick of it clears the value', () => {
    render(<Harness blank="Every shop" start="a" />);
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('Test Shop Alpha');
    open();
    expect(names()[0]).toBe('Every shop');
    fireEvent.click(screen.getByRole('option', { name: 'Every shop' }));
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('Every shop');
    open();
    fireEvent.change(screen.getByRole('combobox', { name: 'Shop' }), { target: { value: 'alpha' } });
    expect(names()).toEqual(['Test Shop AlphaMain shop']);
  });

  it('ends the list with the add row, which calls the add and leaves the value alone', () => {
    const onAdd = vi.fn();
    render(<Harness add={{ label: '+ Add a shop', onAdd }} />);
    open();
    expect(names().at(-1)).toBe('+ Add a shop');
    fireEvent.click(screen.getByRole('option', { name: '+ Add a shop' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('Choose a shop');
  });

  it('says it is loading while the list is, and that there are none when it is empty', () => {
    const { rerender } = render(<Harness loading />);
    open();
    expect(screen.getByText('Loading shops')).toBeTruthy();
    rerender(<Harness options={[]} />);
    expect(screen.getAllByText('No shops yet.').length).toBeGreaterThan(0);
  });

  it('is a required, nameable button and shows its error under it', () => {
    render(<DataPicker id="t-x" label="Shop" noun={{ one: 'shop', many: 'shops' }} options={SHOPS} value="" onChange={() => undefined} error="Choose a shop." />);
    const button = screen.getByRole('button', { name: /Shop/ });
    expect(button.getAttribute('aria-invalid')).toBe('true');
    expect(button.getAttribute('aria-describedby')).toBe('t-x-error');
    expect(screen.getByText('Choose a shop.')).toBeTruthy();
  });

  it('lists a disabled entry that a tap does not choose, and shows a value the list no longer holds as it is', () => {
    const onChange = vi.fn();
    render(<DataPicker id="t-d" label="Shop" noun={{ one: 'shop', many: 'shops' }} options={[{ value: 'a', label: 'Test Shop Alpha' }, { value: 'old', label: 'Test Old (closed)', disabled: true }]} value="gone-key" onChange={onChange} />);
    expect(screen.getByRole('button', { name: /Shop/ }).textContent).toContain('gone-key');
    open();
    fireEvent.click(screen.getByRole('option', { name: 'Test Old (closed)' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('calls onOpen each time it opens, and a disabled picker does not open', () => {
    const onOpen = vi.fn();
    const { rerender } = render(<DataPicker id="t-y" label="Shop" noun={{ one: 'shop', many: 'shops' }} options={SHOPS} value="" onChange={() => undefined} onOpen={onOpen} />);
    open();
    expect(onOpen).toHaveBeenCalledTimes(1);
    act(() => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); });
    rerender(<DataPicker id="t-y" label="Shop" noun={{ one: 'shop', many: 'shops' }} options={SHOPS} value="" onChange={() => undefined} onOpen={onOpen} disabled />);
    open();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Issue #1049: Save on a form goes to the first required field left empty (focusFirstMissing). A required picker with a value
  // chosen is filled, so Save never sends the person back to it (Buy stock with a supplier chosen and no item yet).
  it('reads as filled to the form once a value is chosen, and as missing before', () => {
    const { container } = render(<Harness />);
    expect(focusFirstMissing(container)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Shop/ }));
    cleanup();
    const chosen = render(<Harness start="a" />);
    expect(focusFirstMissing(chosen.container)).toBe(false);
  });
});
