import { api, problemOf } from './client';
import type { components } from './schema';

// Ask BMS (issue #20, ADR-096; chapter 7 section 7.11.28): whether it is on for the business, and a question answered from the
// help articles. The generated schema marks every field optional; these are the shapes the server always sends
// (core/help/internal/AskApi.java).

export interface AskArticle {
  id: string;
  title: string;
}

/** A screen of the app map (issue #1242, ADR-189): its address (with its search or section), name and one-line hint. */
export interface AskScreen {
  path: string;
  label: string;
  hint?: string | null;
}

export interface AskAnswer {
  /**
   * model: phrased from `cited`; cache: the same answer as before; articles: none phrased, `articles` listed; other_role;
   * app_map: no article answers, `screens` to open, with a line in `answer` when the assistant wrote one (issue #1242); no_match
   */
  source: 'model' | 'cache' | 'articles' | 'other_role' | 'app_map' | 'no_match';
  /** Why no answer was written, for `articles` only (issue #609); absent from a server older than it. */
  reason?: 'not_in_articles' | 'all_failed' | 'no_provider' | 'daily_cap' | null;
  answer: string | null;
  cited: AskArticle | null;
  articles: AskArticle[];
  /** For app_map: the screens the person may open that the question names, best first; absent from an older server. */
  screens?: AskScreen[];
  revision: string;
}

export interface AskStatus {
  enabled: boolean;
  revision: string;
}

// Keeps the generated types honest: a change to the contract that drops one of these breaks this line, not a screen.
export type GeneratedAskAnswer = components['schemas']['AskAnswer'];
export type GeneratedAskStatus = components['schemas']['AskStatus'];

export class AskError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

function unwrap<T>(result: { data?: T; error?: unknown; response: Response }, fallback: string): T {
  if (result.data === undefined || result.error !== undefined || !result.response.ok) {
    const problem = problemOf(result.error);
    throw new AskError(problem.code === 'ask_bms_off' ? 'Ask BMS is not on for your business yet.' : fallback, problem.code);
  }
  return result.data;
}

export const askBms = {
  async status(): Promise<AskStatus> {
    return unwrap(await api.GET('/api/v1/help/ask'), 'Could not reach Ask BMS.') as AskStatus;
  },

  /** `screen` is the address of the screen the question was asked from (its header's ?), so it comes first (issue #1242). */
  async ask(question: string, screen?: string | null): Promise<AskAnswer> {
    const locale = typeof navigator === 'undefined' ? 'en' : navigator.language;
    const body = screen ? { question, locale, screen } : { question, locale };
    return unwrap(await api.POST('/api/v1/help/ask', { body }), 'Could not ask now. The articles below still answer.') as AskAnswer;
  },
};

/** One question the help could not answer from an article (issue #1242, ADR-189): the app's own words, `_` for any other. */
export interface HelpGap {
  words: string;
  asked: number;
  businesses: number;
  app_map: number;
}

export type GeneratedHelpGaps = components['schemas']['PlatformHelpGaps'];

/** The platform operator's list of the week's questions with no answer, every business together, most asked first. */
export async function helpGaps(days = 7): Promise<{ from: string; to: string; items: HelpGap[] }> {
  const result = await api.GET('/api/v1/platform/help-gaps', { params: { query: { days } } });
  if (result.error !== undefined || !result.data || !result.response.ok) {
    throw new AskError('Could not load the questions with no answer.', problemOf(result.error).code);
  }
  return result.data as { from: string; to: string; items: HelpGap[] };
}

