// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CountChips } from './CountChips';
import { FoldedRow, FoldedRows } from './FoldedRow';
import { KeyFigure } from './KeyFigure';
import { ListRow, RowList } from './ListRow';
import { PickOne } from './PickOne';
import { Segmented } from './Segmented';

// The parts of the daily screens (issue #1502): what a person sees and can tap, by name. Every name and figure is invented.

afterEach(cleanup);

const row = (name: RegExp) => screen.getByRole('button', { name });

describe('FoldedRow', () => {
  function Form({ forced = false }: { forced?: boolean }) {
    const [name, setName] = useState('');
    return (
      <FoldedRows label="More about this sale">
        <FoldedRow label="Customer" value={name || 'None'} forced={forced}>
          {(close) => <><label htmlFor="n">Name</label><input id="n" value={name} onChange={(e) => setName(e.target.value)} /><button type="button" onClick={close}>Done</button></>}
        </FoldedRow>
      </FoldedRows>
    );
  }

  it('opens in one tap, keeps what was typed when it folds, and shows it on the row', () => {
    render(<Form />);
    expect(row(/^Customer None$/).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    fireEvent.click(row(/^Customer/));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Test Buyer 01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    fireEvent.click(row(/^Customer Test Buyer 01$/));
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Test Buyer 01');
  });

  it('is held open by an error, and does not fold under a person who is in it when the error goes', () => {
    const { rerender } = render(<Form forced />);
    fireEvent.click(row(/^Customer/));
    const field = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.focus(field);
    rerender(<Form />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toBe(field);
  });

  it('opens but takes no typing while its fields are locked', () => {
    render(<FoldedRows label="More"><FoldedRow label="Customer" disabled><label htmlFor="n">Name</label><input id="n" /></FoldedRow></FoldedRows>);
    fireEvent.click(row(/^Customer/));
    expect(screen.getByRole('textbox', { name: 'Name' }).closest('fieldset')?.disabled).toBe(true);
  });
});

describe('PickOne', () => {
  const lists = ['Retail', 'Wholesale', 'List C', 'List D'].map((label) => ({ value: label, label }));

  it('has up to three options in sight, one tap each', () => {
    const onChange = vi.fn();
    render(<PickOne label="Prices for this sale" options={lists.slice(0, 3)} value="Retail" onChange={onChange} />);
    expect(screen.getByRole('radiogroup', { name: 'Prices for this sale' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Retail' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Wholesale' }));
    expect(onChange).toHaveBeenCalledWith('Wholesale');
  });

  it('opens more than three in a sheet, and says on the button what is chosen', () => {
    const onChange = vi.fn();
    render(<PickOne label="Prices for this sale" options={lists} value="Retail" onChange={onChange} />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prices for this sale: Retail' }));
    fireEvent.click(screen.getByText('List D'));
    expect(onChange).toHaveBeenCalledWith('List D');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Segmented with a second line', () => {
  it('names each option with its price, and one that is out of reach cannot be chosen', () => {
    const onChange = vi.fn();
    render(<Segmented label="Sell by" heading value="" onChange={onChange} options={[{ value: '', label: 'By the piece', note: 'UGX 1,000' }, { value: 'c', label: 'By the carton', note: 'UGX 22,000' }, { value: 'x', label: 'By the pallet', disabled: true }]} />);
    expect(screen.getByRole('radiogroup', { name: 'Sell by' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'By the pallet' }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'By the carton UGX 22,000' }));
    expect(onChange).toHaveBeenCalledWith('c');
  });
});

describe('CountChips', () => {
  it('says how many each part holds, and a tap on the chosen one changes nothing', () => {
    const onChange = vi.fn();
    render(<CountChips label="How it was paid" value="all" onChange={onChange} chips={[{ value: 'all', label: 'All', count: 20 }, { value: 'cash', label: 'Cash', count: 13 }]} />);
    fireEvent.click(screen.getByRole('radio', { name: 'All 20' }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'Cash 13' }));
    expect(onChange).toHaveBeenCalledWith('cash');
  });
});

describe('ListRow and KeyFigure', () => {
  it('put the tag under the amount, as a badge where the person must act, and the grey line under the figure', () => {
    render(<>
      <KeyFigure label="Owed" covers="one record" value="UGX 96,000" note="1 sale" />
      <RowList><ListRow title="Test Buyer 01" amount="UGX 96,000" tag="12 days late" tone="warning" onClick={() => undefined} /><ListRow title="Sale 2" amount="UGX 1,000" tag="Cash" /></RowList>
    </>);
    expect(screen.getByText('1 sale').className).toBe('key-figure-note');
    expect(screen.getByRole('button', { name: 'Test Buyer 01 UGX 96,000 12 days late' })).toBeTruthy();
    expect(screen.getByText('12 days late').className).toContain('badge-warning');
    expect(screen.getByText('Cash').className).toBe('list-row-tag');
  });
});
