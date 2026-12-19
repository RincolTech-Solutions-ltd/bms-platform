// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retailLeakage, type ProfitExplanation } from '../../../api/retail-leakage';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { ExplainProfit } from './explain-profit';

// Issue #1152 (ADR-195, FR-RET-137): Explain this asks nothing until it is tapped, then shows the server's sentences, each one
// tap to its records; the AI assistant's words carry one line saying so, the fixed sentences a line only when the assistant
// was on and did not write them; a new period puts the button back; someone who may not read profit sees nothing. Every
// figure is fabricated.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, className }: { children: unknown; to: string; className?: string }) => (
      <a href={to} className={className}>{children as never}</a>
    ),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const owner = mockMe('admin');

const PROFIT = 'Profit from sales was UGX 600,000 from 1 Dec 2026 to 10 Dec 2026, against UGX 500,000 from 21 Nov 2026 to 30 Nov 2026: up 20%.';
const CREDIT = 'UGX 500,000 of the sales were on credit and UGX 300,000 was collected on credit sales, so the cash that came in was UGX 200,000 less than the sales show.';

function explanation(over: Partial<ProfitExplanation> = {}): ProfitExplanation {
  return {
    from: '2026-12-01',
    to: '2026-12-10',
    previous_from: '2026-11-21',
    previous_to: '2026-11-30',
    source: 'rules',
    status: 'off',
    lines: [
      { text: PROFIT, link: '/staff/retail/profit', kind: 'profit' },
      { text: CREDIT, link: '/staff/retail/credit-control', kind: 'credit' },
    ],
    ...over,
  };
}

function draw(props: { from: string; to: string; branchId?: string } = { from: '2026-12-01', to: '2026-12-10' }, who = owner) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (p: typeof props) => (
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: who, branch: null }}>
        <ExplainProfit {...p} />
      </StaffContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree(props));
  return { rerender: (p: typeof props) => view.rerender(tree(p)) };
}

describe('Explain this on Business evaluation (issue #1152)', () => {
  it('asks nothing until Explain this is tapped, then shows the fixed sentences with their records', async () => {
    const asked = vi.spyOn(retailLeakage, 'explainProfit').mockResolvedValue(explanation());
    draw();
    expect(asked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(await screen.findByText(PROFIT)).toBeTruthy();
    expect(asked).toHaveBeenCalledWith({ from: '2026-12-01', to: '2026-12-10', branchId: undefined });
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/staff/retail/profit', '/staff/retail/credit-control']);
    // With the assistant simply off, the plain figures need no note.
    expect(screen.queryByText(/AI assistant/)).toBeNull();
  });

  it('says when the AI assistant wrote the words', async () => {
    vi.spyOn(retailLeakage, 'explainProfit').mockResolvedValue(explanation({
      source: 'ai',
      status: undefined,
      lines: [{ text: 'Profit rose 20% to UGX 600,000.', link: '/staff/retail/profit', kind: 'profit' }],
    }));
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(await screen.findByText('Profit rose 20% to UGX 600,000.')).toBeTruthy();
    expect(screen.getByText(/Written by the AI assistant/)).toBeTruthy();
  });

  it('says plainly when the daily allowance is used and shows the fixed sentences', async () => {
    vi.spyOn(retailLeakage, 'explainProfit').mockResolvedValue(explanation({ status: 'daily_cap' }));
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(await screen.findByText(PROFIT)).toBeTruthy();
    expect(screen.getByText(/used its allowance for today/)).toBeTruthy();
  });

  it('puts the button back for a new period, so a change of dates spends no AI call by itself', async () => {
    const asked = vi.spyOn(retailLeakage, 'explainProfit').mockResolvedValue(explanation());
    const view = draw();
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(await screen.findByText(PROFIT)).toBeTruthy();
    view.rerender({ from: '2026-11-01', to: '2026-11-30' });
    expect(screen.getByRole('button', { name: 'Explain this' })).toBeTruthy();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('is not drawn for someone who may not read profit', () => {
    const asked = vi.spyOn(retailLeakage, 'explainProfit');
    draw(undefined, { ...owner, permissions: ['retail.sale.read'] } as typeof owner);
    expect(screen.queryByRole('button', { name: 'Explain this' })).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });
});
