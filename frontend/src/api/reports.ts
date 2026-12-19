import { api, problemOf } from './client';
import type { components } from './schema';

// The report runs client (extras slice D1, issue #214; chapter 7 section 7.11.8; ADR-038). A run is queued, then
// executed by a job; the screen polls until it is ready and fetches the file through the signed URL path (FR-DOC-03).
// Money in a file is integer minor units. Error codes are plain codes, never text from the data.

// The generated schema marks every field optional, as for the rest of the API; these are the shapes the server always
// sends (src/main/java/.../core/reporting/internal/ReportsApi.java), so the screen reads them without guards.
export interface ReportCatalogueParam {
  name: string;
  /** date, uuid_list, enum, integer or text */
  type: string;
  required: boolean;
  description: string;
  values: string[];
}

export interface ReportCatalogueEntry {
  key: string;
  title: string;
  description: string;
  permission: string;
  formats: string[];
  params: ReportCatalogueParam[];
}

export interface ReportRun {
  id: string;
  report_key: string;
  title: string;
  format: string;
  /** queued, running, ready, failed or cancelled */
  status: string;
  params: Record<string, unknown>;
  as_of: string;
  snapshot_at: string | null;
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  row_count: number | null;
  size_bytes: number | null;
  document_id: string | null;
  expires_at: string | null;
  expired: boolean;
  cancel_requested: boolean;
  error: string | null;
  /** The files of a ready run that has not expired: one, or for a pack the PDF then the workbook (issue #229). */
  files?: ReportRunFile[];
}

export interface ReportRunFile {
  document_id: string;
  /** json, csv, pdf or xlsx */
  format: string;
}

/** The format of a pack run: one PDF and one workbook (ADR-038 decision 4). */
export const PACK_FORMAT = 'pack';

// Keeps the generated types honest: a change to the contract that drops a field breaks this line, not the screen.
export type GeneratedReportRun = components['schemas']['ReportRun'];

export class ReportsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** What a run's error code means to the person who asked for it. */
const RUN_ERRORS: Record<string, string | undefined> = {
  report_too_large: 'This report is too large to produce. Choose fewer branches or a shorter range and run it again.',
  snapshot_unavailable: 'The loan book was not saved for that date. Choose a later date.',
  report_stale_as_of:
    'The date of this report passed before it was made, and the loan book of that day is not saved yet. Run it again once the nightly snapshot has run, or choose today.',
  timeout: 'The report took too long and was stopped. Choose fewer branches or a later date and run it again.',
  interrupted: 'The report was interrupted by a restart. Run it again.',
  reports_disabled: 'Reports were switched off before this one started.',
  requester_deactivated: 'The report was not run because your access has ended.',
  report_unavailable: 'This report is no longer offered.',
  run_failed: 'The report could not be produced. Try again, and tell your administrator if it keeps failing.',
};

export function runErrorText(code: string | null | undefined): string {
  if (!code) return '';
  return RUN_ERRORS[code] ?? RUN_ERRORS.run_failed ?? '';
}

const MESSAGES: Record<string, string | undefined> = {
  reports_not_enabled: 'Reports are switched off for this business.',
  report_not_found: 'That report is not available to you.',
  rate_limited: 'You have asked for many reports in a minute. Wait a moment and try again.',
  run_finished: 'That report has already finished.',
  report_expired: 'This report was deleted after 30 days. Run it again.',
  snapshot_unavailable: 'The loan book was not saved for that date. Choose a later date.',
  range_in_future: 'Choose today or an earlier date.',
  permission_denied: 'You do not have permission for this report.',
};

function fail(error: unknown, status: number, fallback: string): never {
  const problem = problemOf(error);
  const fields = (problem.errors ?? []).map((e) => e.message).join(' ');
  const message = (problem.code && MESSAGES[problem.code]) || fields || (status === 403 ? MESSAGES.permission_denied ?? fallback : fallback);
  throw new ReportsError(message, status, problem.code);
}

function unwrap<T>(result: { data?: T; error?: unknown; response: Response }, fallback: string): T {
  if (result.data === undefined || result.error !== undefined || !result.response.ok) {
    fail(result.error, result.response.status, fallback);
  }
  return result.data;
}

/** Statuses that will still change: the screen polls while any run is in one. */
export const OPEN_STATUSES = ['queued', 'running'];

export const reports = {
  async catalogue(): Promise<ReportCatalogueEntry[]> {
    return unwrap(await api.GET('/api/v1/reports'), 'Could not load the reports.') as ReportCatalogueEntry[];
  },

  async runs(): Promise<ReportRun[]> {
    return unwrap(await api.GET('/api/v1/report-runs'), 'Could not load your reports.') as ReportRun[];
  },

  async request(reportKey: string, params: Record<string, unknown>, format: string): Promise<ReportRun> {
    // A key per click makes a retry after a lost answer the same request.
    const key = `report-${crypto.randomUUID()}`;
    return unwrap(
      await api.POST('/api/v1/report-runs', {
        params: { header: { 'Idempotency-Key': key } },
        body: { report_key: reportKey, params: params as never, format },
      }),
      'Could not start the report.',
    ) as ReportRun;
  },

  async cancel(runId: string): Promise<ReportRun> {
    return unwrap(
      await api.POST('/api/v1/report-runs/{run_id}/cancel', { params: { path: { run_id: runId } } }),
      'Could not cancel the report.',
    ) as ReportRun;
  },

  /** The signed address of a ready run's file; it works for 5 minutes. */
  async downloadUrl(documentId: string): Promise<string> {
    const result = await api.POST('/api/v1/documents/{document_id}/download-url', {
      params: { path: { document_id: documentId } },
    });
    return unwrap(result, 'Could not prepare the download.').url as string;
  },
};

/** The "Download my data" card of Business set-up (issue #334 step 1, ADR-074). */
export interface DataExportStatus {
  weekly_email: boolean;
  /** Whether the caller is the Owner, who alone may switch the weekly email; other administrators see it only. */
  owner: boolean;
  last_export_at: string | null;
  last_emailed_at: string | null;
  /** The caller's newest full workbook, in any state (never the weekly copy made for the email); null when none. */
  latest: ReportRun | null;
  /** The newest week of the weekly email that has ended (ADR-187); null or absent when none has. */
  last_weekly?: DataExportWeeklyResult | null;
  /** The caller's newest ready workbook still kept, for its date and size (ADR-188); null when none. */
  last_file?: ReportRun | null;
  /** Whether nothing in the business changed since the last file was asked for (ADR-188); null when there is no file. */
  last_file_up_to_date?: boolean | null;
  /** About how many seconds a workbook takes, from the business's last build; 30 when none has finished (ADR-188). */
  estimate_seconds?: number;
}

/** One ended week of the weekly email (ADR-187): emailed, failed with a short reason code, or skipped. */
export interface DataExportWeeklyResult {
  week_of: string;
  status: 'emailed' | 'failed' | 'skipped' | string;
  reason: string | null;
  attached: boolean | null;
  finished_at: string | null;
}

export type GeneratedDataExportStatus = components['schemas']['DataExportStatus'];

/** The days the dated sheets of the workbook hold (ADR-202); this month is the default, lists and stock are always today's. */
export const EXPORT_PERIODS = [
  { code: 'this_month', words: 'This month' },
  { code: 'last_month', words: 'Last month' },
  { code: 'this_year', words: 'This year' },
  { code: 'all_time', words: 'All time' },
] as const;

export type ExportPeriod = (typeof EXPORT_PERIODS)[number]['code'];

/** The period a workbook was made for; one from before the periods held everything (ADR-202). */
export function exportPeriodOf(run: Pick<ReportRun, 'params'> | null | undefined): ExportPeriod {
  return EXPORT_PERIODS.find((p) => p.code === run?.params?.period)?.code ?? 'all_time';
}

export const exportPeriodWords = (code: ExportPeriod): string => EXPORT_PERIODS.find((p) => p.code === code)?.words ?? '';

export const dataExport = {
  async status(): Promise<DataExportStatus> {
    return unwrap(await api.GET('/api/v1/data-export'), 'Could not load the data export.') as DataExportStatus;
  },

  /**
   * Asks for the workbook of a period. The answer is the build already running, or the last file of that period while nothing
   * changed since it was asked for (status ready, saved at once), unless `fresh` asks for a new one anyway (ADR-188, ADR-202).
   */
  async request(period: ExportPeriod, fresh = false): Promise<ReportRun> {
    const key = `data-export-${crypto.randomUUID()}`;
    return unwrap(
      await api.POST('/api/v1/data-export/runs', {
        params: { header: { 'Idempotency-Key': key }, query: { period, ...(fresh ? { fresh: true } : {}) } },
      }),
      'Could not start the export.',
    ) as ReportRun;
  },

  async setWeeklyEmail(on: boolean): Promise<DataExportStatus> {
    return unwrap(
      await api.PUT('/api/v1/data-export/settings', { body: { weekly_email: on } }),
      'Could not change the weekly email.',
    ) as DataExportStatus;
  },
};
