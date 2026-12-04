// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickChoice } from '../../test-utils/item-picker';
import { ChoicePicker } from './ChoicePicker';

// Issue #1007: the category and the item of an expense and the reason of a savings change are picked by typing the first letters
// and tapping the matching name, through the one ItemCombobox. Fabricated names.

const CHOICES = [
  { id: 'a', name: 'Transport' },
  { id: 'b', name: 'Transport insurance' },
  { id: 'c', name: 'Cleaning' },
  { id: 'd', name: 'utilities' },
];

function Host({ disabled = false, onChange = () => undefined }: { disabled?: boolean; onChange?: (id: string) => void }) {
  const [value, setValue] = useState('');
  return <ChoicePicker id="t-cat" label="Category" choices={CHOICES} value={value} prompt="Choose a category" noun={{ one: 'category', many: 'categories' }} disabled={disabled} disabledText="Choose a group first" onChange={(id) => { setValue(id); onChange(id); }} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a short list picked by typing the first letters', () => {
  it('shows every name A to Z when it is opened, then the matching names as letters are typed, and picking one shows it chosen', async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    const box = screen.getByRole('combobox', { name: 'Category' });
    fireEvent.focus(box);
    // Opened with nothing typed: the whole list, alphabetical, capitals ignored (the choices are given out of order).
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Cleaning', 'Transport', 'Transport insurance', 'utilities']);
    fireEvent.change(box, { target: { value: 'tra' } });
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Transport', 'Transport insurance']);
    fireEvent.click(screen.getByRole('option', { name: 'Transport insurance' }));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.getByTestId('t-cat-chosen').textContent).toBe('Chosen: Transport insurance');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('finds a name from any of its words and folds capitals and accents', async () => {
    render(<Host />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'INSUR' } });
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Transport insurance']);
  });

  it('finds an accented name from plain letters', async () => {
    render(<ChoicePicker id="t-acc" label="Item" choices={[{ id: 'x', name: 'Caf\u00e9 supplies' }, { id: 'y', name: 'Rent' }]} value="" onChange={() => undefined} prompt="Choose" noun={{ one: 'item', many: 'items' }} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Item' }), { target: { value: 'cafe' } });
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Caf\u00e9 supplies']);
  });

  it('says in words when no name matches', async () => {
    render(<Host />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'zzz' } });
    expect((await screen.findAllByText('No category matches "zzz".')).length).toBeGreaterThan(0);
  });

  it('picks with the keys: Down then Enter', async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Category' });
    fireEvent.change(box, { target: { value: 'cl' } });
    await screen.findByRole('option', { name: 'Cleaning' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('c');
  });

  it('is a button that names the choice, and opens the full screen picker on a phone', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    render(<Host />);
    const open = screen.getByRole('button', { name: /Category/ });
    expect(open.textContent).toContain('Choose a category');
    fireEvent.click(open);
    // On a phone the whole list is there before anything is typed, A to Z, and each key narrows it at once.
    await screen.findAllByRole('option');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Cleaning', 'Transport', 'Transport insurance', 'utilities']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'ut' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['utilities']);
    fireEvent.click(screen.getByRole('option', { name: 'utilities' }));
    expect(screen.getByRole('button', { name: /Category/ }).textContent).toContain('utilities');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays off, saying why, while the list it depends on is not chosen', () => {
    render(<Host disabled />);
    const off = screen.getByLabelText('Category') as HTMLInputElement;
    expect(off.disabled).toBe(true);
    expect(off.placeholder).toBe('Choose a group first');
  });

  it('the test helper picks a name the way a person does', async () => {
    render(<Host />);
    await pickChoice('Category', 'Cleaning', 'cl');
    expect(screen.getByTestId('t-cat-chosen').textContent).toBe('Chosen: Cleaning');
  });
});
