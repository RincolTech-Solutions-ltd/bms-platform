// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { FigureAnswer } from '../../../api/figures';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';

// Ask about your figures (FR-AIA-11, issue #1148, ADR-176): the box shows only while the server says the assistant may be
// asked and only to someone with figures to ask about; a figure shows with a link to the report behind it; no figure is said
// in one line with the closest report linked; the question goes to the shops' route for a shop and to the advisor's for a
// lender. The server is a mock: no network, no model. Every shop and amount is fabricated.

const figures = vi.hoisted(() => ({ status: vi.fn(), ask: vi.fn() }));

vi.mock('../../../api/figures', async (original) => {
  const real = await original<typeof import('../../../api/figures')>();
  return { ...real, askFigures: figures };
});

const business = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock('../../../api/ask-business', async (original) => {
  const real = await original<typeof import('../../../api/ask-business')>();
  return { ...real, askBusiness: { ...real.askBusiness, status: business.status } };
});

const help = vi.hoisted(() => ({ status: vi.fn(), ask: vi.fn() }));

vi.mock('../../../api/help', async (original) => {
  const real = await original<typeof import('../../../api/help')>();
  return { ...real, askBms: help };
});

const { figuresArea } = await import('./ask-figures');
const { HowDoIPage } = await import('./page');

// Ask your business (issue #1393) is offered to nobody here unless a test says so.
beforeEach(() => {
  business.status.mockResolvedValue({ on: false, reason: 'off', text: '', left: 0, examples: [] });
  help.status.mockResolvedValue({ enabled: false, revision: 'r' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
});

const shopOwner = { ...(mockMe('admin') as Me), permissions: ['retail.sale.read', 'retail.profit.read'] } as Me;
const lender = { ...(mockMe('admin') as Me), permissions: ['lending.advisor.use', 'lending.insights.read'] } as Me;

function show(me: Me) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/help'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>
          <HowDoIPage />
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const reply = (over: Partial<FigureAnswer>): FigureAnswer => ({ source: 'figure', reason: null, answer: '', link: null, ...over });

async function askQuestion(text: string) {
  const get = await screen.findByRole('button', { name: 'Get the figure' });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } });
  fireEvent.click(get);
}

describe('Ask about your figures', () => {
  it('links Ask your business for a lender who is offered it, and lets a shop ask for a figure in the one box', async () => {
    business.status.mockResolvedValue({ on: true, left: 40, examples: [] });
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    show(lender);
    expect((await screen.findByRole('link', { name: /Ask about your loans and members/ })).getAttribute('href')).toBe('/staff');
    expect(screen.queryByRole('button', { name: 'Get the figure' })).toBeNull();
    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
    cleanup();
    business.status.mockClear();
    show(shopOwner);
    expect(await screen.findByRole('button', { name: 'Get the figure' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Ask about your loans/ })).toBeNull();
    expect(business.status).not.toHaveBeenCalled();
  });

  it('picks the shops for a reader of sales and profit, the loan book for a lender, and nothing for anyone else', () => {
    expect(figuresArea(['retail.sale.read', 'retail.profit.read'])).toBe('retail');
    // A seller or cashier reads sales but not profit: most answers would say no, so there is no box.
    expect(figuresArea(['retail.sale.read'])).toBeNull();
    // Someone with the lending assistant who does not read the shops' profit asks about the loan book.
    expect(figuresArea(['retail.sale.read', 'lending.advisor.use'])).toBe('lending');
    expect(figuresArea(['lending.advisor.use'])).toBe('lending');
    expect(figuresArea(['core.users.read'])).toBeNull();
    expect(figuresArea(undefined)).toBeNull();
  });

  it('is not drawn while the assistant may not be asked', async () => {
    figures.status.mockResolvedValue({ enabled: false, reason: 'ai_off' });
    show(shopOwner);
    await waitFor(() => expect(figures.status).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Get the figure' })).toBeNull();
  });

  it('is not drawn and asks nothing for someone with no figures to ask about', async () => {
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    show({ ...shopOwner, permissions: ['core.users.read'] } as Me);
    await new Promise((r) => setTimeout(r, 0));
    expect(figures.status).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Get the figure' })).toBeNull();
  });

  it("shows the shop's figure with the report it comes from", async () => {
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    figures.ask.mockResolvedValue(
      reply({ answer: 'Test Shop One sold UGX 1,250,000 this week (42 sales).', link: { to: '/staff/retail/sales-analysis', label: 'Sales analysis' } }),
    );
    show(shopOwner);
    await askQuestion("How much did Test Shop One's shop make this week?");
    expect(figures.ask).toHaveBeenCalledWith('retail', "How much did Test Shop One's shop make this week?");
    expect((await screen.findByTestId('figures-answer')).textContent).toBe('Test Shop One sold UGX 1,250,000 this week (42 sales).');
    const report = screen.getByRole('link', { name: /Sales analysis/ });
    expect(report.getAttribute('href')).toBe('/staff/retail/sales-analysis');
  });

  it('says plainly when there is no figure and links the closest report', async () => {
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    figures.ask.mockResolvedValue(
      reply({
        source: 'unanswered',
        reason: 'unknown',
        answer: 'I can only answer questions about sales, profit, money and stock figures yet. This report may have it.',
        link: { to: '/staff/insights', label: 'Insights' },
      }),
    );
    show(lender);
    await askQuestion('what is the weather in Gulu?');
    expect(figures.ask).toHaveBeenCalledWith('lending', 'what is the weather in Gulu?');
    const none = await screen.findByTestId('figures-unanswered');
    expect(within(none).getByRole('note').textContent).toMatch(/I can only answer questions about/);
    expect(within(none).getByRole('link', { name: /Insights/ }).getAttribute('href')).toBe('/staff/insights');
    expect(screen.queryByTestId('figures-answer')).toBeNull();
  });

  // JUSTIFICATION-A3: the two cases the #1148 review asked for (the profit gate, the question not sent).
  it('is not drawn and asks nothing for a seller who reads sales but not profit', async () => {
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    show({ ...shopOwner, permissions: ['retail.sale.read'] } as Me);
    await new Promise((r) => setTimeout(r, 0));
    expect(figures.status).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Get the figure' })).toBeNull();
  });

  it('says why a question with a word that may be a name was not sent', async () => {
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    figures.ask.mockResolvedValue(
      reply({
        source: 'unanswered',
        reason: 'not_sent',
        answer: 'Your question was not sent. The assistant cannot tell what "brontu" means here, and it may be a name. Take it out or use an everyday word, then ask again.',
        link: { to: '/staff/retail', label: 'Retail home' },
      }),
    );
    show(shopOwner);
    await askQuestion('how much does brontu owe?');
    const none = await screen.findByTestId('figures-unanswered');
    expect(within(none).getByRole('note').textContent).toMatch(/was not sent.*then ask again/);
    expect(screen.queryByTestId('figures-answer')).toBeNull();
  });

  it('sends the same words to Ask BMS or to the figures, one answer at a time (issue #1412)', async () => {
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    help.status.mockResolvedValue({ enabled: true, revision: 'r' });
    help.ask.mockResolvedValue({ source: 'model', answer: 'Open All sales.', cited: { id: 'read-all-sales', title: 'How do I see my sales?' }, articles: [], revision: 'r' });
    figures.ask.mockResolvedValue(reply({ answer: 'Test Shop One sold UGX 1,250,000 this week.', link: { to: '/staff/retail/sales-analysis', label: 'Sales analysis' } }));
    show(shopOwner);
    await askQuestion('how much did we sell this week');
    expect(await screen.findByTestId('figures-answer')).toBeTruthy();
    expect(help.ask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByTestId('ask-answer')).toBeTruthy();
    expect(help.ask).toHaveBeenCalledWith('how much did we sell this week');
    expect(screen.queryByTestId('figures-answer')).toBeNull();
    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
  });

  it('asks for a question before sending one', async () => {
    figures.status.mockResolvedValue({ enabled: true, reason: null });
    show(shopOwner);
    await askQuestion('  ');
    expect(await screen.findByText('Type your question, in your own words.')).toBeTruthy();
    expect(figures.ask).not.toHaveBeenCalled();
  });
});
