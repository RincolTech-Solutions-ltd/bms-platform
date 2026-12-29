// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followPages, followSaves, pageHasWork, pageSaved, pageSending, watchPageWork } from './page-work';
import { DateField } from './ui/DateField';
import { HowPaid, MONEY_WAYS } from './ui/HowPaid';
import { PeriodButton } from './ui/ReportHead';
import { hasUnsavedWork, onUnsavedWorkChange, useUnsavedWork } from './unsaved-work';

// What holds the app's own reload back when no form registered it (issue #1519). The real pages are in page-work-pages.dom.test.tsx.

const history = createMemoryHistory({ initialEntries: ['/staff/test'] });
let ends: (() => void)[] = [];
beforeEach(() => {
  ends = [watchPageWork(), followPages(history)];
});
afterEach(() => {
  cleanup();
  ends.forEach((end) => end());
});

const typeIn = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const units = <><option>a</option><option>b</option></>;

/** A form that registers what it holds and stays on the page: Save keeps what was typed, Cancel puts back what was saved. */
function Piece({ name }: { name: string }) {
  const [saved, setSaved] = useState('');
  const [text, setText] = useState('');
  useUnsavedWork(text !== saved, text);
  return (
    <form>
      <input aria-label={name} value={text} onChange={(e) => setText(e.target.value)} />
      {/* Kept by the field alone, as an amount that cannot be read yet. */}
      <input aria-label={`${name} note`} />
      <button type="button" onClick={() => setSaved(text)}>Save {name}</button>
      <button type="button" onClick={() => setText(saved)}>Cancel {name}</button>
    </form>
  );
}
/** A link shown once: work of its own, with no field in it. */
function ShownLink() {
  useUnsavedWork(true);
  return <p>Link</p>;
}
const held = () => hasUnsavedWork() || pageHasWork();

describe('two pieces of work on one page (issue #1651)', () => {
  it.each([['A', 'B'], ['B', 'A']])('%s saved or cancelled leaves %s its hold, and the page is free with the last one', (first, last) => {
    render(<><Piece name="A" /><Piece name="B" /></>);
    typeIn('A', 'one');
    typeIn('B', 'two');
    typeIn('A note', 'three');
    typeIn('B note', 'four');
    fireEvent.click(screen.getByText(`Save ${first}`));
    expect(hasUnsavedWork()).toBe(true);
    expect(pageHasWork()).toBe(true);
    fireEvent.click(screen.getByText(`Cancel ${last}`));
    expect(hasUnsavedWork()).toBe(false);
    expect(pageHasWork()).toBe(false);
  });

  it.each(['the form first', 'the link first'])('a link that is closed leaves what was typed in a form that registers nothing: %s', (order) => {
    const page = (link: boolean) => <><form><input aria-label="Email" /></form>{link && <ShownLink />}</>;
    const view = render(page(order === 'the link first'));
    typeIn('Email', 'a@example.test');
    if (order === 'the form first') view.rerender(page(true));
    expect(hasUnsavedWork()).toBe(true);
    view.rerender(page(false));
    expect(hasUnsavedWork()).toBe(false);
    expect(pageHasWork()).toBe(true);
    view.rerender(<p>Another view</p>);
    expect(pageHasWork()).toBe(false);
  });

  it('a form taken off the page lets go of its own work only, once', () => {
    const ended: (string | null)[] = [];
    ends.push(onUnsavedWorkChange((id) => id !== null && ended.push(id)));
    const view = render(<><Piece key="a" name="A" /><Piece key="b" name="B" /></>);
    typeIn('A', 'one');
    typeIn('B', 'two');
    view.rerender(<Piece key="b" name="B" />);
    expect(ended).toHaveLength(1);
    expect(held()).toBe(true);
    fireEvent.click(screen.getByText('Save B'));
    expect(ended).toHaveLength(2);
    expect(held()).toBe(false);
    // Saved already, so its end on the way out is no second one.
    view.unmount();
    expect(ended).toHaveLength(2);
  });

  it('what a form changes later by itself is not the work of the field typed in before it', async () => {
    let fill: (text: string) => void = () => undefined;
    function Filled() {
      const [text, setText] = useState('');
      fill = setText;
      useUnsavedWork(text !== '', text);
      return <p>{text}</p>;
    }
    render(<><form><input aria-label="Email" /></form><Filled /></>);
    typeIn('Email', 'a@example.test');
    await new Promise((done) => setTimeout(done, 5));
    act(() => fill('from the server'));
    expect(hasUnsavedWork()).toBe(true);
    act(() => fill(''));
    expect(hasUnsavedWork()).toBe(false);
    expect(pageHasWork()).toBe(true);
  });

  it('a tick taken away again holds nothing, though the browser tells of it after the click', () => {
    function Tick() {
      const [on, setOn] = useState(false);
      useUnsavedWork(on, on);
      return <form><input type="checkbox" aria-label="Active" checked={on} onChange={(e) => setOn(e.target.checked)} /></form>;
    }
    render(<Tick />);
    fireEvent.click(screen.getByLabelText('Active'));
    expect(hasUnsavedWork()).toBe(true);
    expect(pageHasWork()).toBe(true);
    fireEvent.click(screen.getByLabelText('Active'));
    expect(held()).toBe(false);
  });
});

describe('work on the page', () => {
  it('is what is typed, ticked, chosen or attached for a form, and ends the moment another address opens', () => {
    render(<form><input aria-label="Name" /><input aria-label="Active" type="checkbox" /><select aria-label="Unit">{units}</select><input aria-label="Due" type="date" /><input aria-label="Photo" type="file" /></form>);
    for (const act of [
      () => typeIn('Name', 'Test'),
      () => fireEvent.click(screen.getByLabelText('Active')),
      () => typeIn('Unit', 'b'),
      () => typeIn('Due', '2026-01-05'),
      () => fireEvent.change(screen.getByLabelText('Photo'), { target: { files: [new File(['x'], 'x.png')] } }),
    ]) {
      expect(pageHasWork()).toBe(false);
      act();
      expect(pageHasWork()).toBe(true);
      // Away and back before anybody asks: nothing of it is left.
      history.push('/staff/other');
      history.back();
      expect(pageHasWork()).toBe(false);
    }
  });

  it('is a way to pay chosen by an arrow key, as one tapped (review of #1534)', async () => {
    function Pay() {
      const [way, setWay] = useState('cash');
      return <form><HowPaid ways={MONEY_WAYS} value={way} onChange={setWay} /></form>;
    }
    render(<Pay />);
    screen.getByRole('radio', { name: 'Cash' }).focus();
    expect(pageHasWork()).toBe(false);
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
      await new Promise((done) => setTimeout(done, 5));
    });
    expect(screen.getByRole('radio', { name: 'Mobile money' }).getAttribute('aria-checked')).toBe('true');
    expect(pageHasWork()).toBe(true);
  });

  it('typed words count with no form around them; a choice, a date or a tick there is only another view', () => {
    render(<><textarea aria-label="Note" /><select aria-label="Status">{units}</select><input aria-label="From" type="date" /><input aria-label="Late only" type="checkbox" /><button type="button" aria-pressed="false">7 days</button></>);
    typeIn('Status', 'b');
    typeIn('From', '2026-01-05');
    fireEvent.click(screen.getByLabelText('Late only'));
    fireEvent.click(screen.getByText('7 days'));
    expect(pageHasWork()).toBe(false);
    typeIn('Note', 'Test');
    expect(pageHasWork()).toBe(true);
  });

  it('is never a search, nor anything in the filters of a page, in a sheet too and beside a form', () => {
    render(
      <>
        <form><input type="search" aria-label="Search" /><input role="combobox" aria-label="Item" /></form>
        <form className="iv-filters"><select aria-label="Status">{units}</select><input aria-label="At least" /></form>
        <div role="dialog"><div className="lh-sheet"><input aria-label="Buyer" /><select aria-label="Paid by">{units}</select><button type="button" aria-pressed="false">Late</button></div></div>
      </>,
    );
    typeIn('Search', 'soap');
    typeIn('Item', 'soap');
    typeIn('Status', 'b');
    typeIn('At least', '5');
    typeIn('Buyer', 'Test');
    typeIn('Paid by', 'b');
    fireEvent.click(screen.getByText('Late'));
    expect(pageHasWork()).toBe(false);
  });

  it('is never the days of a page, taken by one tap or as two dates, the button standing in a form or not (issue #1507)', async () => {
    const took = vi.fn();
    render(<form><PeriodButton from="2026-12-01" to="2026-12-25" onChange={took} /></form>);
    fireEvent.click(screen.getByRole('button', { name: /^Days/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Last month' }));
    expect(took).toHaveBeenCalledTimes(1);
    expect(pageHasWork()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Days/ }));
    fireEvent.click(await screen.findByRole('button', { name: /More choices/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yesterday' }));
    typeIn('From', '2026-01-05');
    expect(pageHasWork()).toBe(false);
  });

  it('is a date and how it is paid in a form (issue #1507)', () => {
    render(<form><DateField label="Date" value="2026-12-25" onChange={() => {}} /><HowPaid ways={MONEY_WAYS} value="cash" onChange={() => {}} /></form>);
    typeIn('Date', '2026-12-24');
    expect(pageHasWork()).toBe(true);
    history.push('/staff/other');
    history.back();
    expect(pageHasWork()).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'Bank' }));
    expect(pageHasWork()).toBe(true);
  });

  it('a choice in a sheet is work when a form opened the sheet, and still is once the sheet closed', () => {
    const page = (sheet: boolean) => (
      <><form><button type="button">Category</button></form><button type="button">Sort by</button>{sheet && <div role="dialog"><button type="button" aria-pressed="false">Drinks</button></div>}</>
    );
    const view = render(page(false));
    fireEvent.click(screen.getByText('Sort by'));
    view.rerender(page(true));
    fireEvent.click(screen.getByText('Drinks'));
    expect(pageHasWork()).toBe(false);
    view.rerender(page(false));
    fireEvent.click(screen.getByText('Category'));
    view.rerender(page(true));
    fireEvent.click(screen.getByText('Drinks'));
    view.rerender(page(false));
    expect(pageHasWork()).toBe(true);
    pageSaved();
    expect(pageHasWork()).toBe(false);
  });

  it('a field that is gone from the page holds nothing any more', () => {
    const view = render(<input aria-label="Name" />);
    typeIn('Name', 'Test');
    view.rerender(<p>Another view</p>);
    expect(pageHasWork()).toBe(false);
  });

  it('a save ends it for what is empty again, never for the half filled form beside it', () => {
    render(<><input aria-label="Name" /><input aria-label="Category" /></>);
    typeIn('Name', 'Test');
    typeIn('Category', 'Drinks');
    typeIn('Category', '');
    pageSaved();
    expect(pageHasWork()).toBe(true);
    typeIn('Name', '');
    pageSaved();
    expect(pageHasWork()).toBe(false);
  });

  it('a registered form with nothing unsaved any more answers for its page, so an empty Sell screen updates by itself', () => {
    render(<Piece name="Quantity" />);
    typeIn('Quantity', '2');
    expect(pageHasWork()).toBe(true);
    fireEvent.click(screen.getByText('Save Quantity'));
    expect(pageHasWork()).toBe(false);
  });

  it('a save sent from one form says nothing of what was chosen in a sheet for another (issue #1651)', () => {
    const page = (sheet: boolean) => (
      <><form><button type="button">Role</button></form><form><input aria-label="Name" /><button type="button">Add</button></form>{sheet && <div role="dialog"><button type="button" aria-pressed="false">Seller</button></div>}</>
    );
    const view = render(page(false));
    fireEvent.click(screen.getByText('Role'));
    view.rerender(page(true));
    fireEvent.click(screen.getByText('Seller'));
    view.rerender(page(false));
    typeIn('Name', 'Test');
    typeIn('Name', '');
    fireEvent.click(screen.getByText('Add'));
    pageSaved();
    expect(pageHasWork()).toBe(true);
    fireEvent.click(screen.getByText('Role'));
    pageSaved();
    expect(pageHasWork()).toBe(false);
  });

  it('nor when the form that sent it is gone before the answer (issue #1665)', () => {
    const page = (sheet: boolean, adding: boolean) => (
      <><form><button type="button">Role</button></form>{adding && <form><input aria-label="Name" /><button type="button">Add</button></form>}{sheet && <div role="dialog"><button type="button" aria-pressed="false">Seller</button></div>}</>
    );
    const view = render(page(false, true));
    fireEvent.click(screen.getByText('Role'));
    view.rerender(page(true, true));
    fireEvent.click(screen.getByText('Seller'));
    view.rerender(page(false, true));
    typeIn('Name', 'Test');
    fireEvent.click(screen.getByText('Add'));
    view.rerender(page(false, false));
    pageSaved();
    expect(pageHasWork(), 'the role chosen for the other form').toBe(true);
    fireEvent.click(screen.getByText('Role'));
    pageSaved();
    expect(pageHasWork()).toBe(false);
  });

  it('a save lets go only of the form it was sent from, whatever is pressed before its answer (issue #1675)', () => {
    const page = (sheet: boolean) => (
      <><form><input aria-label="Name" /><button type="button">Add</button></form><form><button type="button">Role</button></form>
        <button type="button">Help</button>{sheet && <div role="dialog"><button type="button" aria-pressed="false">Seller</button></div>}</>
    );
    const view = render(page(false));
    typeIn('Name', 'Test');
    fireEvent.click(screen.getByText('Add'));
    const save = {};
    pageSending(save);
    typeIn('Name', '');
    fireEvent.click(screen.getByText('Role'));
    view.rerender(page(true));
    fireEvent.click(screen.getByText('Seller'));
    view.rerender(page(false));
    fireEvent.click(screen.getByText('Help'));
    pageSending(save);
    pageSaved(save);
    expect(pageHasWork(), 'the role chosen for the other form').toBe(true);
    fireEvent.click(screen.getByText('Role'));
    const role = {};
    pageSending(role);
    pageSaved(role);
    expect(pageHasWork()).toBe(false);
  });

  it('a real save is tied to its form as it is sent, and lets go when it goes through (issue #1675)', async () => {
    const client = new QueryClient();
    ends.push(followSaves(client.getMutationCache()));
    render(<><form><input aria-label="Name" /><button type="button">Add</button></form><form><input aria-label="Phone" /><button type="button">Call</button></form></>);
    typeIn('Name', 'Test');
    typeIn('Phone', '0700');
    fireEvent.click(screen.getByText('Add'));
    let answer = () => undefined as void;
    const save = client.getMutationCache().build(client, { mutationFn: () => new Promise<void>((done) => { answer = done; }) }).execute(undefined);
    await vi.waitFor(() => expect(client.isMutating()).toBe(1));
    fireEvent.click(screen.getByText('Call'));
    typeIn('Phone', '');
    typeIn('Name', '');
    await act(async () => { answer(); await save; });
    expect(pageHasWork(), 'the phone emptied in the other form').toBe(true);
    fireEvent.click(screen.getByText('Call'));
    await act(async () => { await client.getMutationCache().build(client, { mutationFn: async () => undefined }).execute(undefined); });
    expect(pageHasWork()).toBe(false);
  });

  it('a search sent with Enter is not the form a save was sent from (issue #1675)', () => {
    render(<><form role="search" aria-label="Find"><input type="search" aria-label="Words" /></form><form><input aria-label="Name" /><button type="button">Add</button></form></>);
    typeIn('Name', 'Drinks');
    fireEvent.click(screen.getByText('Add'));
    fireEvent.submit(screen.getByRole('search'));
    typeIn('Name', '');
    pageSaved();
    expect(pageHasWork()).toBe(false);
  });

  it('a form sent with Enter lets go of what is empty in it, though the last button pressed was of another form (issue #1665)', () => {
    render(<><form><button type="button">Role</button></form><form aria-label="Group"><input aria-label="Name" /></form></>);
    typeIn('Name', 'Drinks');
    fireEvent.click(screen.getByText('Role'));
    // The save empties the field, as forms do that stay for the next one.
    fireEvent.submit(screen.getByRole('form', { name: 'Group' }));
    typeIn('Name', '');
    pageSaved();
    expect(pageHasWork()).toBe(false);
  });
});
