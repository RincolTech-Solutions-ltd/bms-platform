// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskError, type AskForm, type AskPage } from '../../api/ask-for-a-loan';
import { AskForALoan } from './ask-for-a-loan';
import { askBody, askProblems, BLANK_ASK } from './ask-for-a-loan-state';

// The page a lender's customer opens from a link (issue #1823, FR-ORG-10, FR-ORG-11): what it asks, what it says after, that a lost
// answer is sent again as the same request, and that a page that is not open never says why. Names and numbers are fabricated.

afterEach(cleanup);

const OPEN: AskPage = { open: true, business_name: 'Test Lender', currency: 'UGX' };

function mount({ load = async () => OPEN, send = async () => undefined }: { load?: () => Promise<AskPage>; send?: (form: AskForm) => Promise<void> } = {}) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } })}><AskForALoan load={load} send={send} /></QueryClientProvider>);
}

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function fill() {
  await screen.findByLabelText(/^Your name/);
  type(/^Your name/, ' Test Borrower 01 ');
  type(/^Your phone number/, '0700 000 001');
  type(/^How much do you need/, '500000');
  type(/^What is it for/, 'business');
  type(/^For how long/, '3');
}
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('asking for a loan from the link', () => {
  it('sends the answers and says only that the business has them and will call', async () => {
    const send = vi.fn(async (_: AskForm) => undefined);
    mount({ send });
    await fill();
    tap('Send');
    expect(await screen.findByText('Test Lender has your request and will call you.')).toBeTruthy();
    const { request_key: key, ...sent } = send.mock.calls[0]?.[0] as AskForm;
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent).toEqual({ full_name: 'Test Borrower 01', phone: '0700 000 001', amount_minor: 500_000, purpose_category: 'business', purpose_text: undefined, term_count: 3, term_unit: 'month' });
    expect(document.body.textContent).not.toMatch(/approv|accept|granted|qualif/i);
  });

  it('says who gets the details and why before Send', async () => {
    mount();
    expect(await screen.findByText(/When you tap Send, Test Lender gets these details so that they can call you about a loan/)).toBeTruthy();
  });

  it('marks what is missing under each box, goes to the first, and sends nothing', async () => {
    const send = vi.fn(async (_: AskForm) => undefined);
    mount({ send });
    await screen.findByLabelText(/^Your name/);
    tap('Send');
    for (const words of ['Type your name.', 'Type your phone number.', 'Type how much you need.', 'Choose what it is for.', 'Type a number.']) expect(screen.getByText(words)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Your name/)));
    expect(send).not.toHaveBeenCalled();
  });

  it('asks for words only when the purpose is something else', async () => {
    mount();
    await fill();
    expect(screen.queryByLabelText(/^Say what it is for/)).toBeNull();
    type(/^What is it for/, 'other');
    tap('Send');
    expect(await screen.findByText('Say what it is for.')).toBeTruthy();
  });

  it('keeps what was typed when the connection drops, and Send again is the same request until something changes', async () => {
    const send = vi.fn<(form: AskForm) => Promise<void>>().mockRejectedValue(new AskError('Your request was not sent. Check the connection and tap Send again.', 0));
    mount({ send });
    await fill();
    tap('Send');
    expect(await screen.findByText(/was not sent/)).toBeTruthy();
    expect((screen.getByLabelText(/^How much do you need/) as HTMLInputElement).value).toBe('500,000');
    tap('Send');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-busy')).not.toBe('true'));
    type(/^For how long/, '4');
    tap('Send');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    const keys = send.mock.calls.map(([form]) => form.request_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('shows what the server refused under its box, until it is changed', async () => {
    mount({ send: async () => { throw new AskError('Your request was not sent. Check what is marked below.', 422, false, { phone: 'Use a Uganda mobile number, for example 0712 345 678.' }); } });
    await fill();
    tap('Send');
    expect(await screen.findByText('Use a Uganda mobile number, for example 0712 345 678.')).toBeTruthy();
    type(/^Your phone number/, '0700 000 002');
    expect(screen.queryByText('Use a Uganda mobile number, for example 0712 345 678.')).toBeNull();
  });

  it('sends plain text, whatever was pasted, and takes blank text for no answer', () => {
    const typed = { ...BLANK_ASK, name: ' Test\u0000 Borrower\t01\ud83d', phone: '0700000001', amount: '1000', purpose: 'other', purposeText: 'A\u0007 test', term: '3' };
    expect(askBody(typed, 'UGX', 'k')).toMatchObject({ full_name: 'Test Borrower 01', purpose_text: 'A test' });
    expect(askProblems({ ...typed, name: '\u0000\u0007' }, 'UGX').full_name).toBe('Type your name.');
  });

  it('says how long the request is kept, and what a block keeps', async () => {
    mount();
    await screen.findByRole('button', { name: 'Send' });
    expect(screen.getByRole('main').textContent).toContain('If no loan is started, your request is deleted within 6 months. If they block your number, they keep the number until they unblock it.');
  });

  it('can be corrected after it was sent', async () => {
    mount();
    await fill();
    tap('Send');
    fireEvent.click(await screen.findByRole('button', { name: 'Change my request' }));
    expect((screen.getByLabelText(/^For how long/) as HTMLInputElement).value).toBe('3');
  });

  it.each([
    ['the link is off', async () => ({ ...OPEN, open: false })],
    ['the business does not lend or is not active', async () => { throw new AskError('This page is not open.', 404, true); }],
  ])('says the same words when %s', async (_, load) => {
    mount({ load });
    expect(await screen.findByRole('heading', { name: 'This page is not open' })).toBeTruthy();
    expect(screen.getByRole('main').textContent).toBe('This page is not openYou cannot ask for a loan here now. Call or visit the business instead.');
  });

  it('closes when the link was switched off while the form was filled in', async () => {
    mount({ send: async () => { throw new AskError('This page is not open.', 404, true); } });
    await fill();
    tap('Send');
    expect(await screen.findByRole('heading', { name: 'This page is not open' })).toBeTruthy();
  });

  it('offers another try when the page cannot be read', async () => {
    const load = vi.fn<() => Promise<AskPage>>().mockRejectedValue(new AskError('This page could not be loaded. Check the connection.', 0));
    mount({ load });
    const again = await screen.findByRole('button', { name: 'Try again' });
    load.mockResolvedValue(OPEN);
    fireEvent.click(again);
    expect(await screen.findByLabelText(/^Your name/)).toBeTruthy();
  });
});

describe('the rules of the request', () => {
  const good = { ...BLANK_ASK, name: 'Test Borrower 01', phone: '0700000001', amount: '500', purpose: 'business', term: '6', unit: 'week' as const };

  it('counts money in the smallest unit of the business currency', () => {
    expect(askBody(good, 'UGX', 'k').amount_minor).toBe(500);
    expect(askBody(good, 'KES', 'k').amount_minor).toBe(50_000);
  });

  it('leaves out words typed for something else when another purpose is chosen after', () => {
    expect(askBody({ ...good, purposeText: 'Test' }, 'UGX', 'k').purpose_text).toBeUndefined();
  });

  it('takes no zero, no wrong number and no endless time', () => {
    expect(askProblems(good, 'UGX')).toEqual({});
    expect(Object.keys(askProblems({ ...good, amount: '0', phone: '12', term: '521' }, 'UGX')).sort()).toEqual(['amount_minor', 'phone', 'term_count']);
  });
});
