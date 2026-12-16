// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { daysBefore, businessToday, retail, type CashGapExplanation } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { CashWhyScreen, WhyLink } from './cash-why';

// Issue #1146: the why page lists what looks wrong and the likely causes the server found, each one tap from its record, and
// the one small Why? shows only on a day the server flagged. Fabricated data.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    useRouter: () => ({}),
    Link: ({ children, to, search, className, ...rest }: { children: unknown; to: string; search?: Record<string, string>; className?: string }) => (
      <a href={search ? `${to}?${new URLSearchParams(search).toString()}` : to} className={className} aria-label={(rest as { 'aria-label'?: string })['aria-label']}>{children as never}</a>
    ),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const me = mockMe('admin');
const shop = me.branches?.[0]?.id ?? '';

function draw(node: ReactElement, who = me) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: who, branch: shop }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const day = daysBefore(businessToday(), 1);
const words = 'An expense of UGX 400,000 (Rent) is saved as paid from shop cash, but the shop took no cash that day. If savings or the bank paid it, change Paid from.';

function answer(over: Partial<CashGapExplanation> = {}): CashGapExplanation {
  return {
    branch_id: shop,
    business_date: day,
    currency: 'UGX',
    signals: [{ code: 'opening_below_zero', amount_minor: -400000, since: day }],
    causes: [{ code: 'cash_expense_on_small_day', signal: 'opening_below_zero', business_date: day, amount_minor: 400000, record_kind: 'expense', record_id: 'e0000000-0000-4000-8000-000000000001', words }],
    ...over,
  } as CashGapExplanation;
}

describe('the why page (issue #1146)', () => {
  it('lists what looks wrong, then each likely cause as one tap to its record', async () => {
    window.history.replaceState(null, '', `/staff/retail/cash-summary/why?branch=${shop}&day=${day}`);
    const asked = vi.spyOn(retail, 'cashGaps').mockResolvedValue(answer());
    vi.spyOn(retail, 'cashGapSentence').mockResolvedValue({});
    draw(<CashWhyScreen />);
    expect(await screen.findByText(/Opening cash is below zero/)).toBeTruthy();
    expect(asked).toHaveBeenCalledWith({ branchId: shop, date: day });
    const fix = screen.getByText('Change the expense').closest('a');
    expect(fix?.getAttribute('href')).toContain('/staff/retail/expenses/new?edit=e0000000-0000-4000-8000-000000000001');
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByTestId('why-sentence')).toBeNull();
  });

  it('shows the causes at once and adds the short sentence when it arrives', async () => {
    window.history.replaceState(null, '', `/staff/retail/cash-summary/why?branch=${shop}&day=${day}`);
    vi.spyOn(retail, 'cashGaps').mockResolvedValue(answer());
    let arrive: (v: { sentence?: string }) => void = () => undefined;
    const asked = vi.spyOn(retail, 'cashGapSentence').mockReturnValue(new Promise((done) => { arrive = done; }));
    draw(<CashWhyScreen />);
    expect(await screen.findByText('Change the expense')).toBeTruthy();
    expect(screen.queryByTestId('why-sentence')).toBeNull();
    expect(asked).toHaveBeenCalledWith({ branchId: shop, date: day });
    arrive({ sentence: 'The UGX 400,000 expense was likely paid from savings.' });
    expect((await screen.findByTestId('why-sentence')).textContent).toContain('UGX 400,000 expense');
  });

  it('asks for no sentence when no record stands out', async () => {
    window.history.replaceState(null, '', `/staff/retail/cash-summary/why?branch=${shop}&day=${day}`);
    vi.spyOn(retail, 'cashGaps').mockResolvedValue(answer({ causes: [] }));
    const asked = vi.spyOn(retail, 'cashGapSentence');
    draw(<CashWhyScreen />);
    expect(await screen.findByText(/No record stands out/)).toBeTruthy();
    expect(asked).not.toHaveBeenCalled();
  });

  it('says so when nothing looks wrong', async () => {
    window.history.replaceState(null, '', `/staff/retail/cash-summary/why?branch=${shop}&day=${day}`);
    vi.spyOn(retail, 'cashGaps').mockResolvedValue(answer({ signals: [], causes: [] }));
    draw(<CashWhyScreen />);
    expect(await screen.findByText('Nothing looks wrong on this day.')).toBeTruthy();
  });

  it('asks nothing without a shop in the address', () => {
    const asked = vi.spyOn(retail, 'cashGaps');
    draw(<CashWhyScreen />);
    expect(screen.getByText('Open it from a day of the Cash summary.')).toBeTruthy();
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('the one small Why? (issue #1146)', () => {
  it('shows only on a day the server flagged, for someone who may open the page', () => {
    draw(<WhyLink branchId={shop} day={day} checks={['banked_differs']} shop="Test Shop A" />);
    const link = screen.getByText('Why?').closest('a');
    expect(link?.getAttribute('href')).toBe(`/staff/retail/cash-summary/why?branch=${shop}&day=${day}`);
    expect(link?.getAttribute('aria-label')).toContain('Test Shop A');
    cleanup();
    draw(<WhyLink branchId={shop} day={day} checks={[]} shop="Test Shop A" />);
    expect(screen.queryByText('Why?')).toBeNull();
    cleanup();
    draw(<WhyLink branchId={shop} day={day} checks={undefined} shop="Test Shop A" />);
    expect(screen.queryByText('Why?')).toBeNull();
    cleanup();
    draw(<WhyLink branchId={shop} day={day} checks={['banked_differs']} shop="Test Shop A" />, { ...me, permissions: ['retail.cashbook.read'] });
    expect(screen.queryByText('Why?')).toBeNull();
  });
});
