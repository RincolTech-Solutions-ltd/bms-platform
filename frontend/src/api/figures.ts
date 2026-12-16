import { api, problemOf } from './client';
import type { components } from './schema';

// Ask about your figures (issue #1148, ADR-176): whether questions about the business's own figures may be asked now, and one
// question answered by the application from a report, with a link to that report. The model only picks the report; the
// sentence is the server's own. The generated schema marks every field optional; these are the shapes the server always
// sends (core/help/FigureQuestions.java).

export interface FigureLink {
  to: string;
  label: string;
}

export interface FigureAnswer {
  /** figure: holds a figure; not_allowed: the asker may not see it; unanswered: no figure, `reason` says why */
  source: 'figure' | 'not_allowed' | 'unanswered';
  reason: string | null;
  answer: string;
  link: FigureLink | null;
}

export interface FiguresStatus {
  enabled: boolean;
  reason: string | null;
}

// Keeps the generated types honest: a change to the contract that drops one of these breaks this line, not a screen.
export type GeneratedFigureAnswer = components['schemas']['FigureAnswer'];
export type GeneratedFiguresStatus = components['schemas']['AskFiguresStatus'];

/** Which figures a person asks about: the shops (retail) or the loan book (lending). */
export type FiguresArea = 'retail' | 'lending';

function unwrap<T>(result: { data?: T; error?: unknown; response: Response }, fallback: string): T {
  if (result.data === undefined || result.error !== undefined || !result.response.ok) {
    throw new Error(problemOf(result.error).code === 'app_updating' ? 'The app is updating. Try again in a moment.' : fallback);
  }
  return result.data;
}

export const askFigures = {
  async status(): Promise<FiguresStatus> {
    return unwrap(await api.GET('/api/v1/help/ask/figures'), 'Could not reach the assistant.') as FiguresStatus;
  },

  async ask(area: FiguresArea, question: string): Promise<FigureAnswer> {
    const fallback = 'Could not ask now. Try again in a moment.';
    const result =
      area === 'retail'
        ? await api.POST('/api/v1/retail/reports/ask', { body: { question } })
        : await api.POST('/api/v1/lending/advisor/questions', { body: { question } });
    return unwrap(result, fallback) as FigureAnswer;
  },
};
