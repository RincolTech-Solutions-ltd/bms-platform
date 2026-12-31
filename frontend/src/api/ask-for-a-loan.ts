import { api, problemOf } from './client';
import type { components } from './schema';

// The customer's side of a loan request (issue #1823, ADR-256): what the public page needs to show itself, and the request it sends.
// No sign-in. The server's answer to a request is the same words whatever the business knows of the number, so nothing here can tell more.

export type AskPage = components['schemas']['PublicLoanRequestPage'];
export type AskForm = components['schemas']['PublicLoanRequestForm'];

export class AskError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The page is not open: switched off, or no business here takes requests. Never why. */
    readonly closed = false,
    /** What is wrong with a field, by its name in the request. */
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

const FAILED = 'Your request was not sent. Check the connection and tap Send again.';
const FIELD: Record<string, string> = { full_name: 'Use letters and numbers only.', purpose_text: 'Use letters and numbers only.', phone: 'Use a Uganda mobile number, for example 0712 345 678.', amount_minor: 'Type a smaller amount.', term_count: 'Type a shorter time.' };

function refusal(error: unknown, status: number, otherwise: string): AskError {
  const problem = problemOf(error);
  // The link is off, or the business does not lend or is not active: the same for each.
  if (status === 404) return new AskError('This page is not open.', status, true);
  if (problem.code === 'too_many_today') return new AskError('No more requests can be taken today. Try again tomorrow, or call the business.', status);
  if (status === 429) return new AskError('Too many tries from here. Wait a while and try again.', status);
  if (status === 422 || status === 400) {
    const fields = Object.fromEntries((problem.errors ?? []).map((e) => [e.field, FIELD[e.field] ?? 'Check this.']));
    return new AskError('Your request was not sent. Check what is marked below.', status, false, fields);
  }
  return new AskError(otherwise, status);
}

export async function fetchAskPage(): Promise<AskPage> {
  const { data, error, response } = await api.GET('/api/v1/lending/public/loan-requests').catch(() => { throw new AskError('This page could not be loaded. Check the connection.', 0); });
  if (data === undefined || !response.ok) throw refusal(error, response.status, 'This page could not be loaded. Try again.');
  return data;
}

export async function sendAsk(form: AskForm): Promise<void> {
  const { error, response } = await api.POST('/api/v1/lending/public/loan-requests', { body: form }).catch(() => { throw new AskError(FAILED, 0); });
  if (!response.ok) throw refusal(error, response.status, FAILED);
}
