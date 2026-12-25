// @vitest-environment jsdom
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followPages, pageHasWork, pageSaved, watchPageWork } from './page-work';
import { DateField } from './ui/DateField';
import { HowPaid, MONEY_WAYS } from './ui/HowPaid';
import { PeriodButton } from './ui/ReportHead';
import { setUnsavedWork } from './unsaved-work';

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
    render(<input aria-label="Quantity" />);
    typeIn('Quantity', '2');
    setUnsavedWork('sale', true);
    setUnsavedWork('sale', false);
    expect(pageHasWork()).toBe(false);
  });
});
