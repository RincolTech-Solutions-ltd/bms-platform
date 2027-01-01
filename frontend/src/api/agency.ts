import { api } from './client';
import { guarded, unwrapForm } from './lending-forms';

// Agent banking and mobile money counted every morning and evening (issue #1878, ADR-260, chapter 7 section 7.11.29). The types are
// written here to the server's answers (AgencyApi.java) until the next `make openapi` brings them into schema.d.ts; the calls go through
// the one client, its sign-in and its retry of a keyed write included.

export interface AgencyLine { id: string; name: string; active: boolean; last_float_minor?: number | null }
export interface AgencyFloat { line_id: string; name?: string; amount_minor: number }
export interface AgencyCount {
  revision: number;
  cash_minor: number;
  floats: AgencyFloat[];
  total_minor: number;
  counted_by?: string;
  counted_by_name?: string | null;
  counted_at: string;
  earlier: AgencyCount[];
}
export type Purpose = 'own_money' | 'from_bank' | 'commission' | 'to_owner' | 'to_bank' | 'expense' | 'other';
export interface AgencyMovement {
  id: string;
  direction: 'in' | 'out';
  amount_minor: number;
  purpose: Purpose;
  note?: string | null;
  made_by_name?: string | null;
  made_at: string;
}
export interface AgencySums {
  start_minor?: number | null;
  put_in_minor: number;
  taken_out_minor: number;
  expected_minor?: number | null;
  counted_minor?: number | null;
  difference_minor?: number | null;
  result?: 'correct' | 'short' | 'over' | null;
}
export interface AgencyDay {
  day_id?: string | null;
  branch_id: string;
  business_date: string;
  currency: string;
  state: 'not_started' | 'open' | 'closed';
  lines: AgencyLine[];
  hint?: { business_date: string; cash_minor: number; floats: AgencyFloat[]; total_minor: number } | null;
  start_differs_minor?: number | null;
  morning?: AgencyCount | null;
  evening?: AgencyCount | null;
  movements: AgencyMovement[];
  sums: AgencySums;
  open_yesterday?: string | null;
  may_correct_morning: boolean;
  may_correct_evening: boolean;
}
export interface AgencyDayRow {
  day_id: string;
  branch_id: string;
  branch_name: string;
  business_date: string;
  state: 'open' | 'closed';
  difference_minor?: number | null;
  result?: 'correct' | 'short' | 'over' | null;
  opened_by_name?: string | null;
  closed_by_name?: string | null;
}
export interface AgencyDayList {
  currency: string;
  items: AgencyDayRow[];
  totals: { short_minor: number; over_minor: number; commission_minor: number; not_closed: number };
  covers?: { branch?: string; every?: boolean; people?: string };
}
export interface CountBody {
  branch_id: string;
  business_date: string;
  kind: 'morning' | 'evening';
  revision: number;
  cash_minor: number;
  floats: { line_id: string; amount_minor: number }[];
}
export interface MovementBody {
  branch_id: string;
  business_date: string;
  direction: 'in' | 'out';
  amount_minor: number;
  purpose: Purpose;
  note?: string;
}

type Result<T> = Promise<{ data?: T; error?: unknown; response: Response }>;
/** The one client, used before its paths are generated: the same middleware, the same answers. */
const loose = api as unknown as {
  GET<T>(path: string, init?: { params?: { query?: Record<string, string | undefined>; path?: Record<string, string> } }): Result<T>;
  POST<T>(path: string, init: { body: unknown; headers?: Record<string, string> }): Result<T>;
  PATCH<T>(path: string, init: { body: unknown; params: { path: Record<string, string> } }): Result<T>;
};

const keyed = (key: string) => ({ 'Idempotency-Key': key });

export interface AgencyApi {
  lines(): Promise<AgencyLine[]>;
  addLine(name: string): Promise<AgencyLine>;
  changeLine(id: string, change: { name?: string; active?: boolean }): Promise<AgencyLine>;
  today(branchId: string, businessDate?: string): Promise<AgencyDay>;
  /** `key` is made once per form, so a press sent again is the same count. */
  count(body: CountBody, key: string): Promise<AgencyDay>;
  move(body: MovementBody, key: string): Promise<AgencyDay>;
  days(month: string, branchId?: string): Promise<AgencyDayList>;
  day(id: string): Promise<AgencyDay>;
}

const raw: AgencyApi = {
  async lines() {
    return unwrapForm(await loose.GET<{ items: AgencyLine[] }>('/api/v1/agency/lines')).items;
  },
  async addLine(name) {
    return unwrapForm(await loose.POST<AgencyLine>('/api/v1/agency/lines', { body: { name } }));
  },
  async changeLine(id, change) {
    return unwrapForm(await loose.PATCH<AgencyLine>('/api/v1/agency/lines/{line_id}', { body: change, params: { path: { line_id: id } } }));
  },
  async today(branchId, businessDate) {
    return unwrapForm(await loose.GET<AgencyDay>('/api/v1/agency/today', { params: { query: { branch_id: branchId, business_date: businessDate } } }));
  },
  async count(body, key) {
    return unwrapForm(await loose.POST<AgencyDay>('/api/v1/agency/counts', { body, headers: keyed(key) }));
  },
  async move(body, key) {
    return unwrapForm(await loose.POST<AgencyDay>('/api/v1/agency/movements', { body, headers: keyed(key) }));
  },
  async days(month, branchId) {
    return unwrapForm(await loose.GET<AgencyDayList>('/api/v1/agency/days', { params: { query: { month, branch_id: branchId } } }));
  },
  async day(id) {
    return unwrapForm(await loose.GET<AgencyDay>('/api/v1/agency/days/{day_id}', { params: { path: { day_id: id } } }));
  },
};

export const agencyApi: AgencyApi = guarded(raw);
