import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, problemOf } from '../../api/client';
import { icons } from '../../components/icons';
import { type BarExport, addExport, useBarExports, useBarTools } from './bar-tools';
import { PickRows } from './PickMenu';
import { showDate } from './DateField';
import { ReportTool, showRange } from './PeriodPicker';
import { Sheet } from './Sheet';
import { SettingRow } from './SettingRow';

// Export on every report and list (issue #1243, ADR-196): one small icon button on the report's days line (rule 50) opens a
// sheet with two choices, Excel and PDF. The file is exactly the level and the filters on screen: the screen passes them as
// `params`, read from its drill-down where it stands now. The server makes the file with the report-run engine (ADR-038) and
// names it for people ("Mango Tree Shop Sales Shop A 2026 (exported 18 Dec 2026).xlsx"). A small file is ready while the sheet
// waits; after WAIT_MS the sheet says the file is on its way and a notice will say when it is ready (the server sends one for
// an export that took that long or is large), opening this screen with `?export=<id>`, where the sheet offers it again.

export type ExportFormat = 'xlsx' | 'pdf';

/** A screen's Export as the server returns it (ExportsApi.ExportView). */
export interface ExportRun {
  id: string;
  export_key: string;
  format: string;
  /** queued, running, ready, failed or cancelled */
  status: string;
  document_id?: string | null;
  file_name: string;
  notifies?: boolean;
  expired?: boolean;
  error?: string | null;
}

/** How long the sheet waits for the file: the server's own 20 seconds before it sends a notice (ADR-196 decision 6). */
export const WAIT_MS = 20_000;
export const POLL_MS = 1_000;

/** The two choices, Excel first: most people take the figures on into a sheet (the owner's AppSheet habit). */
export const EXPORT_CHOICES: { format: ExportFormat; label: string; hint: string }[] = [
  { format: 'xlsx', label: 'Excel', hint: 'To work with the numbers' },
  { format: 'pdf', label: 'PDF', hint: 'To print or send' },
];

/** What the sheet shows for a run: still being made, ready, failed, or on its way after the wait. */
export type ExportStep = 'choose' | 'making' | 'later' | 'ready' | 'failed';

export function stepOf(run: ExportRun | null, waitedMs: number): ExportStep {
  if (!run) return 'choose';
  if (run.status === 'ready' && run.document_id && !run.expired) return 'ready';
  if (run.status === 'queued' || run.status === 'running') return waitedMs >= WAIT_MS ? 'later' : 'making';
  return 'failed';
}

/** The parameters as the server takes them: nothing empty, one shop as a list of one. */
export function exportParams(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === '' || value === false) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

/** A failed export request, with the HTTP status: only a 404 means the file is gone. */
export class ExportError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function unwrapExport<T>(result: { data?: T; error?: unknown; response: Response }, words: string): T {
  if (result.data === undefined || result.error !== undefined || !result.response.ok) {
    const problem = problemOf(result.error);
    throw new ExportError(problem.detail ?? words, result.response.status);
  }
  return result.data;
}

export const exportsClient = {
  async create(exportKey: string, format: ExportFormat, params: Record<string, unknown>): Promise<ExportRun> {
    // A key per tap makes a retry after a lost answer the same request.
    // toast-exempt: saves nothing: an export makes a file for the person and changes no record
    const result = await api.POST('/api/v1/exports', {
      params: { header: { 'Idempotency-Key': `export-${crypto.randomUUID()}` } },
      body: { export_key: exportKey, format, params: exportParams(params) as never },
    });
    return unwrapExport(result, 'Could not start the export.') as ExportRun;
  },
  async get(id: string): Promise<ExportRun> {
    return unwrapExport(await api.GET('/api/v1/exports/{run_id}', { params: { path: { run_id: id } } }), 'Could not read the export.') as ExportRun;
  },
  async fileUrl(documentId: string): Promise<string> {
    // toast-exempt: saves nothing: a signed address to download the file, nothing is changed
    const result = await api.POST('/api/v1/documents/{document_id}/download-url', { params: { path: { document_id: documentId } } });
    return (unwrapExport(result, 'Could not prepare the download.') as { url?: string }).url ?? '';
  },
  /** The file of a ready export, from the app's own address (issue #1881), so the page may read it and share it. */
  async file(runId: string): Promise<Blob> {
    // Untyped until the lead regenerates schema.d.ts from CI's openapi.json; then this becomes api.GET('/api/v1/exports/{run_id}/file', ...).
    const get = api.GET as unknown as (path: string, init: { params: { path: { run_id: string } }; parseAs: 'blob' }) => Promise<{ data?: Blob; error?: unknown; response: Response }>;
    return unwrapExport(await get('/api/v1/exports/{run_id}/file', { params: { path: { run_id: runId } }, parseAs: 'blob' }), 'Could not read the file.');
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The export a ready notice opened this screen for (`?export=<id>`), read once. */
function exportInAddress(): string | null {
  const id = new URLSearchParams(globalThis.location?.search ?? '').get('export');
  return id && UUID.test(id) ? id : null;
}

/**
 * Takes `?export=<id>` out of the address once it is read, so a remount of the screen (a new record re-keys the list) does
 * not open the sheet again with an old file. Replaces the entry, keeping the router's own state and the rest of the address.
 */
export function forgetExportInAddress(): void {
  const loc = globalThis.location;
  const history = globalThis.history;
  if (!loc || !history?.replaceState) return;
  const search = new URLSearchParams(loc.search ?? '');
  if (!search.has('export')) return;
  search.delete('export');
  const rest = search.toString();
  history.replaceState(history.state, '', `${loc.pathname}${rest ? `?${rest}` : ''}${loc.hash ?? ''}`);
}

/**
 * The notices a button of the mounted page has already answered with a failure, so two Exports on a page (Business evaluation)
 * say it once. A button's claim ends when it unmounts, so the set holds only the page on screen.
 */
const failedNoticesShown = new Set<string>();

/** A page of paper with its corner folded and the file's three letters: drawn here, no company's own mark. */
function FileIcon({ format }: { format: ExportFormat }) {
  return (
    <svg className="file-icon" data-format={format} viewBox="0 0 34 42" aria-hidden="true">
      <path d="M4 0h20l10 10v28a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4z" />
      <path className="file-icon-fold" d="M24 0l10 10h-8a2 2 0 0 1-2-2z" />
      <text x="17" y="31" textAnchor="middle">{format === 'xlsx' ? 'XLS' : 'PDF'}</text>
    </svg>
  );
}

/** Names the shops of an export's `branch_id` as the bar does; given by the page around the button (Gate, the lender's lists). */
export const ExportPlaces = createContext<(params: Record<string, unknown>) => string | undefined>(() => undefined);

const words = (v: unknown) => (typeof v === 'string' ? v : '');

/** What an export is told that filters nothing: the level, the shops and days (said on their own), the order and the sums a report works with. */
const NO_FILTER = new Set(['level', 'group', 'branch_id', 'from', 'to', 'date', 'sort', 'basis', 'figures', 'target_bp', 'lead_days', 'cover_days', 'slow_days']);

const SEARCHES = new Set(['q', 'query', 'buyer']);

/** The filters in words. One whose value is an id is named for what it is; the value of any other is said. */
const FILTERS: Record<string, string> = {
  category_id: 'one category', item_id: 'one item', product_id: 'one item', seller_id: 'one salesperson', person_id: 'one person', unit_id: 'one single unit',
  open_only: 'only what is still owed', hidden: 'with the hidden items', negative_only: 'only below zero', include_inactive: 'with inactive items', include_closed: 'with closed shops',
};
const VALUES: Record<string, string> = { 'active true': 'without deleted items', 'active false': 'only deleted items', 'status posted': 'without the undone ones' };

/** Every filter an export carries, in words: one no list here knows is still named, so the line never passes a part off as the whole. */
export function filtersOf(params: Record<string, unknown>): string[] {
  return Object.entries(exportParams(params)).filter(([key]) => !NO_FILTER.has(key)).map(([key, value]) => {
    if (SEARCHES.has(key)) return `search "${String(value)}"`;
    const plain = key.replace(/_/g, ' ');
    const said = String(value).replace(/_/g, ' ');
    return VALUES[`${key} ${String(value)}`] ?? FILTERS[key] ?? (UUID.test(String(value)) ? `one ${plain.replace(/ id$/, '')}` : key === 'status' || key === 'show' || key === 'owing' ? `only ${said}` : `${plain} ${said}`);
  });
}

/** The list by its name: "Stock health". */
const nameOf = (what: string): string => {
  const name = what.replace(/^the /, '').replace(/ on screen/, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
};

/** "Sales, one salesperson, Shop One, 1 to 21 Dec 2026": what is in the file, from what the export itself is told. The days only where it has days. */
export function aboutExport(what: string, params: Record<string, unknown>, places: string | undefined): string {
  const days = params.date ? showDate(words(params.date)) : params.to ? showRange(words(params.from), words(params.to)) : undefined;
  return [nameOf(what), ...filtersOf(params), places, days].filter(Boolean).join(', ');
}

/** Issue #1881: the switch of a file to send to staff, and the one line under it. */
export const FOR_STAFF = 'For staff';
export const FOR_STAFF_HINT = 'Leaves out buying prices and profit';

export function ExportButton({ exportKey, params, what, about, staff = false }: {
  /** The screen's export on the server, for example retail.export.sales. */
  exportKey: string;
  /** The level and filters on screen now: level, branch_id, from, to and the screen's own. */
  params: Record<string, unknown>;
  /** What is exported, in a few words, for the sheet: "the sales on screen". */
  what: string;
  /** The whole line under the title, where the screen knows more than `what` and `params` say (its filters and grouping). */
  about?: string;
  /** Offer For staff (issue #1881): only where the person would otherwise get the buying price or the profit in the file. */
  staff?: boolean;
}) {
  const [forStaff, setForStaff] = useState(false);
  const bar = useBarTools();
  const places = useContext(ExportPlaces);
  const [noticeId] = useState(exportInAddress);
  const fromNotice = useRef(noticeId);
  // A notice's sheet opens once its run is known to be this button's (two Exports on a page never both flash open).
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<ExportRun | null>(null);
  const [started, setStarted] = useState(0);
  const [now, setNow] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const downloaded = useRef<string | null>(null);
  const step = problem ? 'failed' : stepOf(run, now - started);
  const line = about ?? aboutExport(what, params, places(params));
  // In the bar the page's Exports share one icon. Each keeps its own list, days and sheet.
  const said = useRef({ name: '', about: '' });
  said.current = { name: nameOf(what), about: line };
  const mine = useRef<BarExport>({ name: () => said.current.name, about: () => said.current.about, open: () => setOpen(true) });
  useEffect(() => (bar ? addExport(mine.current) : undefined), [bar]);
  const all = useBarExports();
  const [asking, setAsking] = useState(false);
  const first = !bar || all.length === 0 || all[0] === mine.current;

  // A notice's link: the export it named, offered at once.
  useEffect(() => {
    const id = fromNotice.current;
    if (!id) return;
    let claimed = false;
    forgetExportInAddress();
    setStarted(Date.now());
    setNow(Date.now());
    // A page with two Exports (Business evaluation: the profit and the items by shop) opens only the one the notice named.
    exportsClient.get(id).then((r) => {
      if (r.export_key !== exportKey) return;
      setRun(r);
      setOpen(true);
    }, (e: unknown) => {
      // One button of the page says it, never both: the run could not be read, so no key tells whose it was.
      if (failedNoticesShown.has(id)) return;
      failedNoticesShown.add(id);
      claimed = true;
      // Only a 404 means the file is gone; any other failure says what went wrong.
      const gone = e instanceof ExportError && e.status === 404;
      setProblem(gone ? 'That file is no longer here. Export it again.' : e instanceof Error ? e.message : 'Could not read the export.');
      setOpen(true);
    });
    return () => {
      if (claimed) failedNoticesShown.delete(id);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll while the file is being made; keep polling after the wait, more slowly, while the sheet is open.
  useEffect(() => {
    if (!open || !run || (run.status !== 'queued' && run.status !== 'running')) return;
    const timer = setTimeout(() => {
      setNow(Date.now());
      exportsClient.get(run.id).then(setRun, (e: unknown) => setProblem(e instanceof Error ? e.message : 'Could not read the export.'));
    }, step === 'later' ? POLL_MS * 5 : POLL_MS);
    return () => clearTimeout(timer);
  }, [open, run, step]);

  const download = async (r: ExportRun) => {
    if (!r.document_id) return;
    try {
      const url = await exportsClient.fileUrl(r.document_id);
      if (url) window.location.assign(url);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Could not prepare the download.');
    }
  };

  // A file made while the sheet waited downloads by itself, once; one opened from a notice waits for a tap.
  useEffect(() => {
    if (step !== 'ready' || !run || fromNotice.current === run.id || downloaded.current === run.id) return;
    downloaded.current = run.id;
    void download(run);
  }, [step, run]);

  const choose = async (format: ExportFormat) => {
    setProblem(null);
    setStarted(Date.now());
    setNow(Date.now());
    try {
      setRun(await exportsClient.create(exportKey, format, staff && forStaff ? { ...params, for_staff: 'true' } : params));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Could not start the export.');
    }
  };

  const close = () => {
    setOpen(false);
    // The choices again next time; a file still being made goes on, and its notice brings it back.
    if (step !== 'making' && step !== 'later') setRun(null);
    setProblem(null);
    setForStaff(false);
  };

  const opener = (
    <button type="button" className="btn-ghost report-tool" data-tour="report-export" aria-haspopup="dialog" aria-label="Export" title="Export" onClick={() => (bar && all.length > 1 ? setAsking(true) : setOpen(true))}>
      {icons.export}
    </button>
  );
  return (
    <>
      {first && (bar ? createPortal(opener, bar) : <ReportTool>{opener}</ReportTool>)}
      <Sheet open={asking} onClose={() => setAsking(false)} title="Export which list?">
        <PickRows
          picks={all.map((e, i) => ({ value: String(i), label: e.name(), hint: e.about().replace(`${e.name()}, `, '') }))} value={undefined}
          onPick={(i) => { setAsking(false); all[Number(i)]?.open(); }}
        />
      </Sheet>
      <Sheet open={open} onClose={close} title="Export this list">
        {step === 'choose' && (
          <>
            <p className="hint export-about">{line}</p>
            {staff && <SettingRow type="switch" title={FOR_STAFF} hint={FOR_STAFF_HINT} checked={forStaff} onChange={(e) => setForStaff(e.target.checked)} />}
            <ul className="export-choices">
              {EXPORT_CHOICES.map((c) => (
                <li key={c.format}>
                  <button type="button" className="rt-export-choice" onClick={() => void choose(c.format)}>
                    <FileIcon format={c.format} />
                    <span><strong>{c.label}</strong> <span className="hint">{c.hint}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {step === 'making' && <p role="status">Making your file.</p>}
        {step === 'later' && (
          <p role="status">Your file is still being made. You will get a notice when it is ready, and it will be here. You can close this.</p>
        )}
        {step === 'ready' && run && (
          <>
            <p role="status">Your file is ready: {run.file_name}</p>
            <button type="button" className="btn-secondary" onClick={() => void download(run)}>Download</button>
          </>
        )}
        {step === 'failed' && (
          <>
            <p role="alert">{problem ?? 'Could not make the file.'}</p>
            <button type="button" className="btn-secondary" onClick={() => { setRun(null); setProblem(null); }}>Try again</button>
          </>
        )}
      </Sheet>
    </>
  );
}
