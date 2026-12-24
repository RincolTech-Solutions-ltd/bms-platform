// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pageHasWork, pageSaved, watchPageWork } from './page-work';
import { setUnsavedWork } from './unsaved-work';

// What holds the app's own reload back when no form registered it (issue #1519).

let end = () => {};
beforeEach(() => {
  history.replaceState(null, '', '/staff/test');
  end = watchPageWork();
});
afterEach(() => {
  cleanup();
  end();
});

const typeIn = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('work on the page', () => {
  it('is anything typed, ticked, chosen or attached, and ends when the page is left', () => {
    render(<><input aria-label="Name" /><input aria-label="Active" type="checkbox" /><select aria-label="Unit"><option>a</option><option>b</option></select><input aria-label="Photo" type="file" /></>);
    for (const act of [
      () => typeIn('Name', 'Test'),
      () => fireEvent.click(screen.getByLabelText('Active')),
      () => typeIn('Unit', 'b'),
      () => fireEvent.change(screen.getByLabelText('Photo'), { target: { files: [new File(['x'], 'x.png')] } }),
    ]) {
      expect(pageHasWork()).toBe(false);
      act();
      expect(pageHasWork()).toBe(true);
      history.pushState(null, '', `${location.pathname}x`);
    }
    expect(pageHasWork()).toBe(false);
  });

  it('is not a search, nor a choice of view on a page with no form; a choice in a form is', () => {
    const view = render(<><input type="search" aria-label="Search" /><input role="combobox" aria-label="Item" /><button type="button" aria-pressed="false">7 days</button></>);
    typeIn('Search', 'soap');
    typeIn('Item', 'soap');
    fireEvent.click(screen.getByText('7 days'));
    expect(pageHasWork()).toBe(false);
    view.unmount();
    render(<form><button type="button" aria-pressed="false">Cash</button></form>);
    fireEvent.click(screen.getByText('Cash'));
    expect(pageHasWork()).toBe(true);
  });

  it('a save ends it for what is gone or empty again, never for the half filled form beside it', () => {
    const page = (sheet: boolean) => <><input aria-label="Name" />{sheet && <input aria-label="Category" />}</>;
    const view = render(page(true));
    typeIn('Name', 'Test');
    typeIn('Category', 'Drinks');
    view.rerender(page(false));
    pageSaved();
    expect(pageHasWork()).toBe(true);
    typeIn('Name', '');
    pageSaved();
    expect(pageHasWork()).toBe(false);
  });

  it('a step that is gone from the page is still work until it is saved', () => {
    const view = render(<input aria-label="Step one" />);
    typeIn('Step one', 'Test');
    view.rerender(<p>Step two</p>);
    expect(pageHasWork()).toBe(true);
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
