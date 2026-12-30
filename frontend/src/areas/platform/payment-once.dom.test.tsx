// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1573: a payment the operator enters again after an unsure error is recorded once. The real API client against a stand-in for
// the server that keeps one payment for each key, as Idempotency does, and has no other guard, as the server has none. The stand-in is
// in place before the client is made, which keeps the fetch it finds. Every name and figure is invented.

type Answer = { status: number; body: object };
const server = vi.hoisted(() => {
  const state = {
    payments: new Map<string, string>(),
    /** Answers given in place of the server's own; `after`: the payment is recorded all the same. */
    instead: [] as { status: number; code: string; after: boolean }[],
    /** The answer waits for this. */
    hold: undefined as Promise<void> | undefined,
  };
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
  const pay = (key: string, body: string): Answer => {
    const known = state.payments.get(key);
    if (known !== undefined && known !== body) return { status: 422, body: { code: 'idempotency_key_reused', detail: 'This Idempotency-Key was used for a different request.' } };
    state.payments.set(key, body);
    return { status: known === undefined ? 201 : 200, body: { id: 'p-1' } };
  };
  globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
    const request = input instanceof Base ? input : new Request(input, init);
    let answer: Answer = { status: 404, body: {} };
    if (request.method === 'POST' && request.url.endsWith('/platform/tenants/t-1/payments')) {
      const [key, body] = [request.headers.get('Idempotency-Key') ?? '', await request.text()];
      const instead = state.instead.shift();
      await state.hold;
      if (!instead || instead.after) answer = pay(key, body);
      if (instead) answer = { status: instead.status, body: { code: instead.code, detail: 'Test answer.' } };
    }
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': answer.status < 400 ? 'application/json' : 'application/problem+json', 'Bms-Build': 'test' } });
  }) as typeof fetch;
  return state;
});

const businessOverview = vi.hoisted(() => vi.fn());
vi.mock('../../api/operator', async (original) => ({
  ...(await original<typeof import('../../api/operator')>()),
  businessOverview,
  listPricePlans: async () => [],
}));

const { router: appRouter } = await import('../../app/router');
const { TourProvider } = await import('../../tour/host');
const { OPERATOR } = await import('../../tour/tours-operator');
const { BusinessScreen } = await import('./business');

vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  sessionStorage.clear();
  server.payments.clear();
  server.instead = [];
  server.hold = undefined;
  businessOverview.mockReset().mockResolvedValue({
    tenant: { id: 't-1', name: 'Test Shop One', slug: 'test-shop-one', status: 'active', subscription_status: 'active', plan_code: 'test-small', plan_name: 'Test Small', currency: 'UGX', timezone: 'Africa/Kampala', modules: ['retail'], created_at: '2026-10-01T08:00:00Z' },
    plan_price: { currency: 'UGX', monthly_minor: 10000, annual_months: 11, annual_minor: 110000, effective_from: '2026-10-01' },
    admins: [], payments: [], messages: [], history: [],
  });
});
afterEach(cleanup);

function show() {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/platform/businesses'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
        <TourProvider me={OPERATOR} saveProgress={false}>
          <BusinessScreen tenantId="t-1" />
        </TourProvider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const open = async () => fireEvent.click(await screen.findByRole('button', { name: 'Record a payment' }));
const reason = () => screen.getByLabelText('Why (kept with the change)') as HTMLTextAreaElement;
const amount = () => screen.getByLabelText('Amount received (UGX)') as HTMLInputElement;
const recorded = () => screen.findByText('The payment is recorded.');

/** Sends a first payment whose answer is `instead`, then closes the form. */
async function sendAndClose(instead: { status: number; code: string; after: boolean }, shown: string) {
  server.instead = [instead];
  show();
  await open();
  press('Review');
  fireEvent.change(reason(), { target: { value: 'Test: seen on the statement' } });
  press('Yes, record it');
  await screen.findByText(shown);
  press('Cancel');
  press('Cancel');
}

describe('a payment the operator enters again', () => {
  it('is recorded once after an answer that hid it, with the form closed in between', async () => {
    await sendAndClose({ status: 500, code: 'internal', after: true }, 'Test answer.');
    expect(server.payments.size).toBe(1);
    await open();
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
    press('Review');
    expect(reason().value).toBe('Test: seen on the statement');
    press('Yes, record it');
    await recorded();
    expect(server.payments.size).toBe(1);
  });

  it('is recorded once when Record a payment is pressed again while the first one is being sent', async () => {
    let answer: () => void = () => undefined;
    server.hold = new Promise((done) => { answer = done; });
    server.instead = [{ status: 500, code: 'internal', after: true }];
    show();
    await open();
    press('Review');
    fireEvent.change(reason(), { target: { value: 'Test: seen on the statement' } });
    press('Yes, record it');
    const again = screen.getByRole('button', { name: 'Record a payment' }) as HTMLButtonElement;
    await waitFor(() => expect(again.disabled).toBe(true));
    // Also when the press gets through: the browser's own guard is taken away.
    again.disabled = false;
    fireEvent.click(again);
    answer();
    await screen.findByText('Test answer.');
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
    expect(reason().value).toBe('Test: seen on the statement');
    press('Yes, record it');
    await recorded();
    expect(server.payments.size).toBe(1);
  });

  it('beside the note of one sent more than 6 days ago: it goes after a question that keeps what was typed, which goes under a key of its own', async () => {
    sessionStorage.setItem('retail-draft:sent-earlier:k-old:platform-payment:t-1', JSON.stringify({ key: 'k-old' }));
    sessionStorage.setItem('bms-key-sent:pay-k-old', String(-Date.now()));
    show();
    await open();
    expect(screen.getByTestId('maybe-saved').textContent).toMatch(/^A payment was sent on \d+ [A-Z][a-z]+\. Check/);
    fireEvent.change(amount(), { target: { value: '12,345' } });
    press('Remove this note');
    press('Yes, remove this note');
    await waitFor(() => expect(screen.queryByTestId('maybe-saved')).toBeNull());
    expect(amount().value).toBe('12,345');
    press('Review');
    fireEvent.change(reason(), { target: { value: 'Test: seen on the statement' } });
    press('Yes, record it');
    await recorded();
    expect([...server.payments.keys()]).toHaveLength(1);
    expect([...server.payments.keys()]).not.toContain('pay-k-old');
  });

  it('is recorded once when the page was left and opened again', async () => {
    await sendAndClose({ status: 500, code: 'internal', after: true }, 'Test answer.');
    cleanup();
    show();
    await open();
    press('Review');
    press('Yes, record it');
    await recorded();
    expect(server.payments.size).toBe(1);
  });

  it('is never added with other details: the person is told that the first is there, and may then start a new one', async () => {
    await sendAndClose({ status: 500, code: 'internal', after: true }, 'Test answer.');
    await open();
    fireEvent.change(amount(), { target: { value: '11000' } });
    press('Review');
    press('Yes, record it');
    await screen.findByText(/A payment was already recorded from this form with other details/);
    expect(server.payments.size).toBe(1);
    press('Cancel');
    press('Cancel');
    await open();
    expect(amount().value).toBe('10000');
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
  });

  it('is recorded as a second one once the operator says that it is a new payment', async () => {
    await sendAndClose({ status: 500, code: 'internal', after: true }, 'Test answer.');
    await open();
    press('This is a new payment');
    press('Clear it');
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    press('Review');
    expect(reason().value).toBe('');
    fireEvent.change(reason(), { target: { value: 'Test: a second transfer' } });
    press('Yes, record it');
    await recorded();
    expect(server.payments.size).toBe(2);
  });

  it('keeps its key when the price check, which comes before the key, refuses the second try', async () => {
    await sendAndClose({ status: 500, code: 'internal', after: true }, 'Test answer.');
    server.instead = [{ status: 422, code: 'payment_amount_unusual', after: false }];
    await open();
    press('Review');
    press('Yes, record it');
    await screen.findByLabelText('I checked it: this amount is right');
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
  });

  it('starts new after a refusal, and after one that was recorded', async () => {
    await sendAndClose({ status: 422, code: 'validation_failed', after: false }, 'Test answer.');
    await open();
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    press('Review');
    expect(reason().value).toBe('');
    for (const n of [1, 2]) {
      if (n === 2) {
        await open();
        press('Review');
      }
      fireEvent.change(reason(), { target: { value: 'Test: seen on the statement' } });
      press('Yes, record it');
      await recorded();
      await waitFor(() => expect(server.payments.size).toBe(n));
    }
  });
});
