import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import type { Me } from '../../api/client';
import { dataExport, OPEN_STATUSES } from '../../api/reports';

// The in-app notice that Download all my data is ready (issue #1241, ADR-188). When a person asks for the Excel file, the card
// keeps the run's id in this browser. If they go to another screen, or close the app and come back, the staff layout asks for the
// card's status while that id is kept, and once that very run is ready it shows one quiet notice on every screen but Business
// set-up: "Your Excel file is ready. Tap to save.", whose link opens the card (#your-data), where Save to my phone is the one
// primary action. The push of the same words reaches a person who is not in the app (RunExecutor.tellExportReady). Only the
// run's id is kept, never a name or a figure; the status route answers with the caller's own runs only, so a run id left by
// someone else on a shared phone never matches and is dropped.

/** The card's query key, shared so the card and this notice read one answer. */
export const DATA_EXPORT_QUERY = ['data-export'];

/** The address of the card: the Your data section of Business set-up. */
export const YOUR_DATA = { to: '/staff/setup', hash: 'your-data' } as const;

const KEY = 'bms.dataExport.pending';
const CHANGED = 'bms-data-export-pending';

export const NOTICE_WORDS = 'Your Excel file is ready. Tap to save.';

/** The run this browser is waiting for, or null; null too when storage is blocked. */
export function pendingExport(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function tell() {
  window.dispatchEvent(new Event(CHANGED));
}

/** Keeps the run the person just asked for, so the layout can tell them when it is ready. */
export function markExportPending(runId: string): void {
  try {
    window.localStorage.setItem(KEY, runId);
  } catch {
    // Storage blocked: the push and the card still say it.
  }
  tell();
}

/** Forgets the run, only when it is the one kept (`runId`), or whatever is kept when none is named. */
export function clearExportPending(runId?: string): void {
  try {
    if (runId === undefined || window.localStorage.getItem(KEY) === runId) window.localStorage.removeItem(KEY);
  } catch {
    // Nothing kept.
  }
  tell();
}

const SAVE = 'bms.dataExport.saveOnOpen';

/** The notice's tap: the card saves this run as soon as it opens, so one tap saves the file (ADR-188). */
export function saveOnOpen(runId: string): void {
  try {
    window.sessionStorage.setItem(SAVE, runId);
  } catch {
    // The card still shows Save to my phone.
  }
  clearExportPending(runId);
}

/** True once for the run the notice's tap named; forgotten after it is read. */
export function takeSaveOnOpen(runId: string): boolean {
  try {
    if (window.sessionStorage.getItem(SAVE) !== runId) return false;
    window.sessionStorage.removeItem(SAVE);
    return true;
  } catch {
    return false;
  }
}

function usePending(): string | null {
  const [pending, setPending] = useState(pendingExport);
  useEffect(() => {
    const read = () => setPending(pendingExport());
    window.addEventListener(CHANGED, read);
    window.addEventListener('storage', read);
    return () => {
      window.removeEventListener(CHANGED, read);
      window.removeEventListener('storage', read);
    };
  }, []);
  return pending;
}

export function ExportReadyNotice({ me, pathname }: { me: Me; pathname: string }) {
  const allowed = (me.permissions ?? []).includes('core.data_export.run');
  const pending = usePending();
  const status = useQuery({
    queryKey: DATA_EXPORT_QUERY,
    queryFn: dataExport.status,
    enabled: allowed && pending !== null,
    refetchInterval: (query) => (OPEN_STATUSES.includes(query.state.data?.latest?.status ?? 'queued') ? 5000 : false),
  });
  const latest = status.data?.latest ?? null;
  const ours = pending !== null && latest !== null && latest.id === pending;
  const ready = ours && latest.status === 'ready' && !latest.expired && latest.document_id !== null;
  // Another person's run, a newer one of ours, or one that failed: nothing to tell; the card says what happened.
  const stale = status.data !== undefined && pending !== null && (!ours || (!ready && !OPEN_STATUSES.includes(latest?.status ?? '')));
  useEffect(() => {
    if (stale && pending !== null) clearExportPending(pending);
  }, [stale, pending]);

  if (!allowed || !ready || pathname === YOUR_DATA.to) return null;
  return (
    <div role="status" className="alert alert-info stack" data-testid="export-ready-notice">
      <p>{NOTICE_WORDS}</p>
      <p className="cluster">
        <Link to={YOUR_DATA.to as never} hash={YOUR_DATA.hash} className="btn btn-sm" onClick={() => saveOnOpen(latest.id)}>
          Save to my phone
        </Link>
        <button type="button" className="btn-ghost btn-sm" onClick={() => clearExportPending(pending)}>
          Not now
        </button>
      </p>
    </div>
  );
}
