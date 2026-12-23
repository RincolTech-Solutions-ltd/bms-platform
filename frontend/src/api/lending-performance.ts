import { api, problemOf } from './client';
import type { components } from './schema';

// How my lending is doing (issue #1256, ADR-199): the portfolio cards, one level of the income drill, the statement of a period
// and Explain this, all under lending.reports.portfolio and narrowed by the server to the person's branches. Money is integer
// minor units in the business's currency. The generated schema marks every field optional; these are the shapes the server
// always sends (lending/insights/internal/PerformanceApi.java and lending/advisor/internal/ExplainLendingService.java).

export interface PortfolioCard {
  branch_id: string | null;
  name: string | null;
  principal_outstanding_minor: number;
  interest_expected_minor: number;
  to_collect_minor: number;
  par30_minor: number;
  /** Null when nothing is outstanding. */
  par30_bp: number | null;
  active_loans: number;
  active_borrowers: number;
  collected_this_month_minor: number;
  arrears_minor: number;
  arrears_loans: number;
}

export interface PortfolioCards {
  as_of: string;
  currency: string;
  /** One card per branch, only when there are two or more. */
  branches: PortfolioCard[];
  together: PortfolioCard;
  /** all: the person sees every branch (All branches together); yours: some branches only (Your branch). */
  together_label: 'all' | 'yours';
  /** The branches counted, as the server says them (issue #1401) */
  covers?: components['schemas']['FiguresCover'];
}

export interface IncomePeriod {
  start: string;
  end: string;
  interest_minor: number;
  fees_minor: number;
  penalties_minor: number;
  gross_minor: number;
  recovered_minor: number;
  written_off_minor: number;
  expenses_minor: number;
  net_minor: number;
  collected_minor: number;
  disbursed_minor: number;
  disbursed_loans: number;
}

export type Grain = 'year' | 'month' | 'week' | 'day';

export interface IncomePeriods {
  grain: Grain;
  from: string;
  to: string;
  currency: string;
  rows: IncomePeriod[];
  total: IncomePeriod;
}

export interface LendingStatement {
  from: string;
  to: string;
  currency: string;
  figures: IncomePeriod;
  expense_kinds: { name: string; amount_minor: number }[];
  arrears_now_minor: number;
  arrears_now_loans: number;
  covers?: components['schemas']['FiguresCover'];
}

export interface LendingExplanation {
  from: string;
  to: string;
  compared_from: string;
  compared_to: string;
  sentences: string[];
  /** ai: written by the assistant from the figures; template: the fixed wording. */
  source: 'ai' | 'template';
  /** Why the template is shown: off, daily_cap, refused or unavailable; null for an answer. */
  reason: string | null;
  kept: boolean;
}

// Keeps the generated types honest: a change to the contract that drops one of these breaks this line, not a screen.
export type GeneratedCards = components['schemas']['LendingPortfolioCards'];
export type GeneratedPeriods = components['schemas']['LendingIncomePeriods'];
export type GeneratedStatement = components['schemas']['LendingStatement'];
export type GeneratedExplanation = components['schemas']['LendingExplanation'];

function unwrap<T>(result: { data?: unknown; error?: unknown; response: Response }, fallback: string): T {
  if (result.data === undefined || result.error !== undefined || !result.response.ok) {
    const problem = problemOf(result.error);
    throw new Error(problem.code === 'app_updating' ? 'The app is updating. Try again in a moment.' : problem.detail ?? fallback);
  }
  return result.data as T;
}

const LOAD = 'Could not load the figures. Check the connection and try again.';

/** The query keys, so a test can seed them and the screen reads the same entries. */
export const performanceKeys = {
  cards: (branchIds: string[] | undefined) => ['lending', 'performance', 'cards', branchIds?.join(',') ?? 'all'] as const,
  periods: (grain: Grain, from: string | undefined, to: string | undefined, branchIds: string[] | undefined) =>
    ['lending', 'performance', 'periods', grain, from ?? '', to ?? '', branchIds?.join(',') ?? 'all'] as const,
  statement: (from: string | undefined, to: string | undefined, branchIds: string[] | undefined) =>
    ['lending', 'performance', 'statement', from ?? '', to ?? '', branchIds?.join(',') ?? 'all'] as const,
  explain: (from: string, to: string, branchIds: string[] | undefined) =>
    ['lending', 'performance', 'explain', from, to, branchIds?.join(',') ?? 'all'] as const,
};

export const lendingPerformance = {
  async cards(branchIds?: string[], signal?: AbortSignal): Promise<PortfolioCards> {
    return unwrap(await api.GET('/api/v1/lending/performance/cards', { params: { query: { branch_id: branchIds } }, signal }), LOAD);
  },

  async periods(grain: Grain, range: { from?: string; to?: string }, branchIds?: string[], signal?: AbortSignal): Promise<IncomePeriods> {
    return unwrap(
      await api.GET('/api/v1/lending/performance/periods', { params: { query: { grain, from: range.from, to: range.to, branch_id: branchIds } }, signal }),
      LOAD,
    );
  },

  async statement(range: { from?: string; to?: string }, branchIds?: string[], signal?: AbortSignal): Promise<LendingStatement> {
    return unwrap(await api.GET('/api/v1/lending/performance/statement', { params: { query: { from: range.from, to: range.to, branch_id: branchIds } }, signal }), LOAD);
  },

  async explain(from: string, to: string, branchIds?: string[]): Promise<LendingExplanation> {
    return unwrap(
      await api.POST('/api/v1/lending/performance/explain', { body: { from, to, branch_id: branchIds } }),
      'Could not explain this period now. Try again in a moment.',
    );
  },
};
