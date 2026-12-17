// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Field, FieldsNeededNote, focusFirstMissing } from './Field';

// The one form field (#520): label above, hint, the error only once the field is left, described and marked invalid.

afterEach(cleanup);

function Phone({ showError = false }: { showError?: boolean }) {
  const [phone, setPhone] = useState('');
  const error = /^0\d{9}$/.test(phone) ? null : 'Type the 10 digits of the phone number, starting with 0.';
  return <Field label="Phone number" hint="The buyer gets the receipt here." inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} error={error} showError={showError} />;
}

const input = () => screen.getByLabelText('Phone number') as HTMLInputElement;
const describedBy = () => document.getElementById(input().getAttribute('aria-describedby') ?? '')?.textContent;

describe('Field', () => {
  it('labels the input, passes its props, and is described by the hint', () => {
    render(<Phone />);
    expect(input().getAttribute('inputmode')).toBe('tel');
    expect(input().getAttribute('autocomplete')).toBe('tel');
    expect(input().getAttribute('aria-invalid')).toBe('false');
    expect(describedBy()).toBe('The buyer gets the receipt here.');
  });

  it('keeps the error back while the person types, and shows it in place of the hint once they leave', () => {
    render(<Phone />);
    input().focus();
    fireEvent.change(input(), { target: { value: '07' } });
    expect(screen.queryByText(/Type the 10 digits/)).toBeNull();
    fireEvent.blur(input());
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(describedBy()).toBe('Type the 10 digits of the phone number, starting with 0.');
    expect(screen.queryByText('The buyer gets the receipt here.')).toBeNull();
    fireEvent.change(input(), { target: { value: '0700000001' } });
    expect(input().getAttribute('aria-invalid')).toBe('false');
    expect(describedBy()).toBe('The buyer gets the receipt here.');
  });

  it('shows the error at once after a send', () => {
    render(<Phone showError />);
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/Type the 10 digits/).className).toBe('field-error');
  });

  // Issue #1153: "A shop name has at least 3 letters." flashed under each key while "Mango Tree Shop" was typed after a refused
  // Save; the rule is to flag a field when it is left or the form sent, never on each key.
  it('keeps the words of the last leave or send while a flagged field is typed in again, and drops them once it is right', () => {
    function Name({ showError }: { showError: boolean }) {
      const [name, setName] = useState('Shop 1');
      const error = name.trim() === '' ? 'Type the name.' : name === 'Shop 1' ? 'Shop 1 is not a shop name.' : name.length < 3 ? 'A shop name has at least 3 letters.' : null;
      return (
        <form onSubmit={(e) => e.preventDefault()}>
          <Field label="Shop name" value={name} onChange={(e) => setName(e.target.value)} error={error} showError={showError} />
          <button type="submit">Save</button>
        </form>
      );
    }
    const { rerender } = render(<Name showError={false} />);
    const box = () => screen.getByLabelText('Shop name') as HTMLInputElement;
    expect(screen.queryByText('Shop 1 is not a shop name.')).toBeNull();
    rerender(<Name showError />);
    expect(screen.getByText('Shop 1 is not a shop name.')).toBeTruthy();
    box().focus();
    for (const typed of ['', 'M', 'Ma']) {
      fireEvent.change(box(), { target: { value: typed } });
      expect(screen.queryByText('Type the name.'), typed).toBeNull();
      expect(screen.queryByText('A shop name has at least 3 letters.'), typed).toBeNull();
      expect(screen.getByText('Shop 1 is not a shop name.')).toBeTruthy();
    }
    fireEvent.change(box(), { target: { value: 'Man' } });
    expect(screen.queryByText('Shop 1 is not a shop name.')).toBeNull();
    expect(box().getAttribute('aria-invalid')).toBe('false');
    // Wrong again while typing: nothing until the box is left, then the words of now.
    fireEvent.change(box(), { target: { value: 'Ma' } });
    expect(screen.queryByText('A shop name has at least 3 letters.')).toBeNull();
    fireEvent.blur(box());
    expect(screen.getByText('A shop name has at least 3 letters.')).toBeTruthy();
    // A second Save says the error as it is then.
    fireEvent.change(box(), { target: { value: '' } });
    expect(screen.getByText('A shop name has at least 3 letters.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Type the name.')).toBeTruthy();
  });

  // Review of #1208, must-fix 1: the render that turns showError on (the first Save) already draws the error, marks the field
  // invalid and describes it by the error, in that same commit, before any effect runs: a "go to the first error" step run then
  // finds it, and a screen reader hears it with the field.
  it('draws the error in the very commit a Save turns showError on', () => {
    const atCommit: { invalid: string | null; describedBy: string | null; error: string | null }[] = [];
    function Form({ showError }: { showError: boolean }) {
      useLayoutEffect(() => {
        const box = document.getElementById('shop-name');
        atCommit.push({
          invalid: box?.getAttribute('aria-invalid') ?? null,
          describedBy: document.getElementById(box?.getAttribute('aria-describedby') ?? '')?.textContent ?? null,
          error: document.getElementById('shop-name-error')?.textContent ?? null,
        });
      }, [showError]);
      return <Field id="shop-name" label="Shop name" hint="As customers know it." value="" onChange={() => undefined} error="Type the name." showError={showError} />;
    }
    const { rerender } = render(<Form showError={false} />);
    expect(atCommit[0]).toEqual({ invalid: 'false', describedBy: 'As customers know it.', error: null });
    rerender(<Form showError />);
    expect(atCommit[1]).toEqual({ invalid: 'true', describedBy: 'Type the name.', error: 'Type the name.' });
    expect(screen.getByText('Type the name.')).toBeTruthy();
    expect(screen.getByLabelText('Shop name').getAttribute('aria-invalid')).toBe('true');
  });

  // Review of #1208, confirm B: a flagged field that went right and then wrong again while typed in is marked invalid at once, so
  // a press of Save leads to it during the click itself; its words still wait for the leave or the send.
  it('marks a flagged field invalid as soon as it goes wrong again, so a Save in that click finds it', () => {
    render(
      <form>
        <Phone />
        <button type="submit">Save</button>
      </form>,
    );
    input().focus();
    fireEvent.change(input(), { target: { value: '07' } });
    fireEvent.blur(input());
    expect(input().getAttribute('aria-invalid')).toBe('true');
    input().focus();
    fireEvent.change(input(), { target: { value: '0700000001' } });
    expect(input().getAttribute('aria-invalid')).toBe('false');
    fireEvent.change(input(), { target: { value: '070000000' } });
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText(/Type the 10 digits/)).toBeNull();
    screen.getByRole('button', { name: 'Save' }).focus();
    expect(focusFirstMissing(document.body)).toBe(true);
    expect(document.activeElement).toBe(input());
  });

  it('puts a red asterisk, hidden from a screen reader, after the label of a required field and marks it aria-required', () => {
    render(<Field label="Buyer's name" required value="" onChange={() => undefined} />);
    const input = screen.getByLabelText(/Buyer's name/) as HTMLInputElement;
    const star = input.closest('.field')?.querySelector('label .field-star');
    expect(star?.textContent).toBe(' *');
    expect(star?.getAttribute('aria-hidden')).toBe('true');
    expect(input.getAttribute('aria-required')).toBe('true');
    expect(input.required).toBe(false);
  });

  it('marks an optional field "(optional)" instead, on a form where most are needed', () => {
    render(<Field label="Note" optional value="" onChange={() => undefined} />);
    expect(screen.getByText('(optional)', { exact: false }).className).toBe('field-optional');
    expect(screen.getByLabelText(/Note/).hasAttribute('aria-required')).toBe(false);
  });

  it('leads the error with the error icon', () => {
    render(<Phone showError />);
    expect(document.querySelector('.field-error svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('gives a form the line "Fields marked * are needed." and focuses the first missing or wrong field on a send', () => {
    render(
      <form>
        <FieldsNeededNote />
        <Field label="Name" required defaultValue="Sample Buyer" />
        <Field label="Phone" required defaultValue="" />
        <Field label="Town" required defaultValue="" />
      </form>,
    );
    expect(document.querySelector('.fields-needed')?.textContent).toBe('Fields marked * are needed.');
    expect(focusFirstMissing(document.querySelector('form')!)).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText(/^Phone/));
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: '0700000001' } });
    fireEvent.change(screen.getByLabelText(/^Town/), { target: { value: 'Sample Town' } });
    expect(focusFirstMissing(document.querySelector('form')!)).toBe(false);
  });

  it('wires another control through control', () => {
    render(
      <Field
        label="Branch"
        hint="Where the stock is."
        required
        control={(props) => (
          <select {...props}>
            <option>Main shop</option>
          </select>
        )}
      />,
    );
    const select = screen.getByLabelText(/^Branch/);
    expect(select.tagName).toBe('SELECT');
    expect(select.getAttribute('aria-required')).toBe('true');
    expect(document.getElementById(select.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Where the stock is.');
  });
});
