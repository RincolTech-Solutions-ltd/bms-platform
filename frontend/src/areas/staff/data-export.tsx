import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  dataExport,
  EXPORT_PERIODS,
  exportPeriodOf,
  exportPeriodWords,
  OPEN_STATUSES,
  reports,
  runErrorText,
  type DataExportStatus,
  type DataExportWeeklyResult,
  type ExportPeriod,
  type ReportRun,
} from '../../api/reports';
import { SettingRow } from '../../app/ui/SettingRow';
import { BusyButton } from '../../app/ui/BusyButton';
import { clearExportPending, DATA_EXPORT_QUERY, markExportPending, takeSaveOnOpen } from './export-notice';

// "Download all my data", the Your data section of Business set-up (issue #334 step 1, ADR-074; one button, issue #1241,
// ADR-188): the whole business as one Excel workbook, a sheet per table, made in the background and kept for 30 days; and the
// weekly copy emailed to the Owner, which can be switched off. Read only: it changes none of the business's data, so it works
// while the subscription has ended.
//
// ADR-188: one primary action at a time in one place. Idle, Get my data in Excel. While it builds, "Preparing your Excel file,
// about N seconds" (N from the business's last build) and no button. Ready, Save to my phone, and the save starts by itself
// when the person watched it build on this page (a browser may still ask). The last file shows with its date and size. A person
// who left the page is told by the layout's ExportReadyNotice and by a push.
//
// ADR-202 (issue #1272): the person picks the period of the dated sheets, This month unless they choose another. The last file
// is offered as up to date only for the period it was made for; for another period it can still be saved from its own line.

const QUERY = DATA_EXPORT_QUERY;

/** A moment as the business's own date and time (its time zone, not the device's), or "never". */
export function when(at: string | null, zone?: string | null): string {
  if (!at) return 'never';
  return new Date(at).toLocaleString('en-GB', {
    timeZone: zone || 'Africa/Kampala',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Why a week's copy was not sent, in plain words, from the reason code the server keeps (ADR-187). */
const WEEKLY_REASONS: Record<string, string | undefined> = {
  not_on_staging_allowlist: 'this test server only emails the addresses on its list',
  recipient_suppressed: 'email to the owner\'s address is stopped after a bounce or a spam report',
  no_owner_email: 'the owner has no email address',
  switched_off: 'the weekly email was switched off',
  smtp_timeout: 'the email server did not answer in time',
  smtp_connect_failed: 'the email server could not be reached',
  smtp_tls_failed: 'the secure link to the email server failed',
  smtp_auth_failed: 'the email server refused our sign-in',
  resend_too_large: 'the workbook was too large to email',
  attachment_unavailable: 'the workbook could not be read',
  expired: 'the copy expired before it could be sent',
  timeout: 'the workbook took too long to make',
  run_failed: 'the workbook could not be made',
  cancelled: 'the workbook was cancelled',
};

/** The day a week ended, as the business's own date: "14 Dec". */
function day(at: string, zone?: string | null): string {
  return new Date(at).toLocaleDateString('en-GB', { timeZone: zone || 'Africa/Kampala', day: 'numeric', month: 'short' });
}

/** "sent 14 Dec", "not sent: the email server did not answer in time", or "never" (ADR-187). */
export function weeklyResultText(result: DataExportWeeklyResult | null | undefined, zone?: string | null): string {
  if (!result) return 'never';
  const on = result.finished_at ? ` ${day(result.finished_at, zone)}` : '';
  if (result.status === 'emailed') return `sent${on}${result.attached === false ? ' as a link' : ''}`;
  const code = result.reason ?? '';
  const why = WEEKLY_REASONS[code] ?? (code.startsWith('smtp_rejected') ? 'the email server refused it' : 'the email could not be sent');
  return `not sent${on}: ${why}`;
}

/** The tables the workbook holds, for the modules the business has on (all of them when not known). */
export function exportWording(modules: string[] | null | undefined): string {
  const retail = !modules || modules.includes('retail');
  const lending = !modules || modules.includes('lending');
  const tables = [
    ...(retail ? ['sales, stock, purchases, customers who owe, the cash book, customers and products'] : []),
    ...(lending ? ['members, loans, repayments and arrears'] : []),
  ];
  return tables.length === 0 ? 'your branches' : tables.join('; ');
}

/** What a business with shops finds first in the workbook (ADR-202); nothing to say without retail. */
function shopsWording(modules: string[] | null | undefined): string {
  return !modules || modules.includes('retail') ? 'The first sheets sum up every item and every shop, with a column for each shop. ' : '';
}

/** A file size in plain words: "850 KB", "2.4 MB". */
export function sizeText(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || bytes < 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "about 30 seconds", or "about 3 minutes" from two minutes up (ADR-188). */
export function estimateText(seconds: number | null | undefined): string {
  const s = seconds && seconds > 0 ? Math.round(seconds) : 30;
  if (s < 120) return `about ${s} seconds`;
  return `about ${Math.round(s / 60)} minutes`;
}

/** The file a person can save: the newest ready workbook that is still kept, else none. */
function savable(run: ReportRun | null | undefined): ReportRun | null {
  return run && run.status === 'ready' && !run.expired && run.document_id ? run : null;
}

export function DataExportCard({ modules, zone }: { modules?: string[] | null; zone?: string | null }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [period, setPeriod] = useState<ExportPeriod>('this_month');
  const status = useQuery({
    queryKey: QUERY,
    queryFn: dataExport.status,
    refetchInterval: (query) => (OPEN_STATUSES.includes(query.state.data?.latest?.status ?? '') ? 3000 : false),
  });
  const set = (next: DataExportStatus) => queryClient.setQueryData(QUERY, next);
  const fail = (e: unknown) => setMessage(e instanceof Error ? e.message : 'Something went wrong. Try again.');
  // Set when this page saw the file being built, so the save starts by itself once it is ready (ADR-188).
  const watched = useRef<string | null>(null);
  // toast-exempt: saves nothing: it only fetches a link and opens the file download, nothing is saved
  const download = useMutation({
    mutationFn: (documentId: string) => reports.downloadUrl(documentId),
    onMutate: () => setMessage(null),
    onSuccess: (url) => window.location.assign(url),
    onError: fail,
  });
  // `fresh` asks for a new file even while the last one is up to date (Make a fresh one). The answer may be the build already
  // running (joined, no second job) or the last file while nothing changed (saved at once, no build), ADR-188.
  const ask = useMutation({
    mutationFn: (fresh: boolean) => dataExport.request(period, fresh),
    onMutate: () => setMessage(null),
    onSuccess: (run) => {
      const ready = savable(run);
      if (ready) download.mutate(ready.document_id as string);
      else {
        watched.current = run.id;
        markExportPending(run.id);
      }
      return queryClient.invalidateQueries({ queryKey: QUERY });
    },
    onError: fail,
    meta: { success: (run: ReportRun) => (savable(run) ? 'Saving your Excel file' : 'Preparing your Excel file'), what: 'The request for your Excel file' },
  });
  // busy-exempt: a checkbox, disabled while the change saves
  const weekly = useMutation({
    mutationFn: dataExport.setWeeklyEmail,
    onMutate: () => setMessage(null),
    onSuccess: set,
    onError: fail,
    meta: { success: (next: DataExportStatus) => (next.weekly_email ? 'Weekly email on' : 'Weekly email off'), what: 'The change to the weekly email' },
  });

  const data = status.data;
  const latest = data?.latest ?? null;
  const open = latest !== null && OPEN_STATUSES.includes(latest.status);
  const failed = latest !== null && (latest.status === 'failed' || latest.status === 'cancelled');
  // The file Save serves: the last one still kept (none while a build runs or after one failed, when the line says so).
  const file = open || failed ? null : (savable(data?.last_file) ?? savable(latest));
  // Up to date: nothing in the business changed since it was asked for, so Save is the one primary action (ADR-188).
  // Only for the period it was made for: another period is another file (ADR-202).
  const samePeriod = file !== null && exportPeriodOf(file) === period;
  const upToDate = samePeriod && data?.last_file_up_to_date !== false;
  // A build this page watched: start the save once it is ready, and say nothing more in the layout (it is on screen here).
  const run = latest?.id ?? null;
  const readyId = savable(latest)?.id ?? null;
  const readyDoc = savable(latest)?.document_id ?? null;
  useEffect(() => {
    if (run !== null && open && watched.current === null) watched.current = run;
    if (readyId === null || readyDoc === null) return;
    // Seen here, so the layout's notice has nothing left to say about it.
    clearExportPending(readyId);
    // Watched on this page, or opened by the tap of the notice: the save starts by itself.
    if (watched.current !== readyId && !takeSaveOnOpen(readyId)) return;
    watched.current = null;
    download.mutate(readyDoc);
    // Only the change of state starts it; the mutation object is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, open, readyId, readyDoc]);
  useEffect(() => {
    if (failed && run !== null) clearExportPending(run);
  }, [failed, run]);

  return (
    <fieldset data-tour="setup-data-export" className="stack">
      <legend>Download all my data</legend>
      <p>
        Every table of the business in one Excel file, a sheet each: {exportWording(modules)}. {shopsWording(modules)}It changes
        nothing and is kept for 30 days.
      </p>
      {status.isError && <p role="alert">Could not load the data export.</p>}
      {data && (
        <>
          {!open && (
            <>
              <label htmlFor="data-export-period">Period</label>
              <select id="data-export-period" value={period} onChange={(e) => setPeriod(e.target.value as ExportPeriod)}>
                {EXPORT_PERIODS.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.words}
                  </option>
                ))}
              </select>
              <p className="hint">Stock and lists are always as they are today.</p>
            </>
          )}
          {open ? (
            <p role="status" data-testid="data-export-preparing">
              Preparing your Excel file, {estimateText(data.estimate_seconds)}. You can leave this page: we tell you when it is ready.
            </p>
          ) : file && upToDate ? (
            <>
              <p data-testid="data-export-state">
                Your Excel file from <strong>{when(file.finished_at, zone)}</strong> is up to date.
              </p>
              <BusyButton className="btn-primary" busy={download.isPending} onClick={() => download.mutate(file.document_id as string)}>
                Save to my phone
              </BusyButton>
            </>
          ) : (
            <>
              {file && samePeriod && (
                <p data-testid="data-export-state">
                  Your data changed since <strong>{when(file.finished_at, zone)}</strong>.
                </p>
              )}
              <BusyButton className="btn-primary" busy={ask.isPending} onClick={() => ask.mutate(false)}>
                Get my data in Excel
              </BusyButton>
            </>
          )}
          {failed && <p role="alert">{runErrorText(latest.error) || 'The Excel file was not made. Try again.'}</p>}
          {file && (
            <p data-testid="data-export-last-file">
              Last file: {exportPeriodWords(exportPeriodOf(file)).toLowerCase()}, <strong>{when(file.finished_at, zone)}</strong>
              {file.size_bytes ? `, ${sizeText(file.size_bytes)}` : ''}
              {file.expires_at ? `, kept until ${when(file.expires_at, zone)}` : ''}.{' '}
              {upToDate ? (
                <BusyButton className="btn-ghost btn-sm" busy={ask.isPending} onClick={() => ask.mutate(true)}>
                  Make a fresh one
                </BusyButton>
              ) : (
                <BusyButton className="btn-ghost btn-sm" busy={download.isPending} onClick={() => download.mutate(file.document_id as string)}>
                  {samePeriod ? 'Save this older file' : 'Save this file'}
                </BusyButton>
              )}
            </p>
          )}
          <p data-testid="data-export-last-weekly">
            Last weekly copy: <strong>{weeklyResultText(data.last_weekly, zone)}</strong>
            {data.last_weekly && data.last_weekly.status !== 'emailed' ? '. Use Get my data in Excel above to get a copy.' : '.'}
          </p>
          <SettingRow
            title="Email the Owner a copy every week"
            hint="With no contact details or ID numbers; a link when it is too large."
            checked={data.weekly_email}
            disabled={weekly.isPending || !data.owner}
            onChange={(e) => weekly.mutate(e.target.checked)}
          />
          {!data.owner && <p>Only the Owner of the business can switch the weekly email on or off.</p>}
        </>
      )}
      {message && <p role="status">{message}</p>}
    </fieldset>
  );
}
