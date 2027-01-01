import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { Purchase } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { POLL_MS, WAIT_MS, exportsClient, type ExportRun } from '../../../app/ui/ExportButton';
import { Hint } from '../../../app/ui/Hint';
import { download, shareOrDownload } from './receipt-share';
import { Problem, useBranchView } from './ui';

// Send to staff on one opened purchase, and on the page after Buy stock is saved (issue #1881, ADR-196 addendum For staff): the file for staff of Past purchases, for this
// purchase only (and only the shop on screen, when the page is on one), as a PDF: each item, its quantity, unit and selling
// price, the old and the new price where the purchase changed it, and no buying price, supplier or amount paid. The PDF is read
// from the app's own address (GET /exports/{run_id}/file), never from the storage host, which the page may not read. The
// phone's share options open with it, as a receipt's do; a browser that cannot share files downloads it from the file held
// here, without leaving the page. A phone that refuses the share because the PDF took a few seconds to make (the tap is
// over by then) turns the button into Share the PDF: that tap shares the held file at once, inside the tap. The file is held for that tap only:
// afterwards Send to staff makes a new one, so a price changed since is never sent as it was.

export const SEND_TO_STAFF = 'Send to staff';
export const SHARE_PDF = 'Share the PDF';
export const SENT_DOWNLOADED = 'This browser cannot share files, so the PDF was downloaded. Send it from your downloads.';
export const SHARE_REFUSED = 'Your phone would not open its share options, so the PDF was downloaded. Send it from your downloads.';
export const TOO_LONG = 'The PDF is taking long to make. Try again in a minute.';

/** How long the button waits for the file: three times the Export sheet's wait, one purchase is a small file. */
const MOST_MS = WAIT_MS * 3;

type Outcome = 'shared' | 'downloaded' | 'closed' | 'refused';

const nameOf = (e: unknown) => (typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : '');

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The ready run of the file for staff of one purchase, or an error. */
async function madeFile(purchaseId: string, shop: string | undefined): Promise<ExportRun> {
  let run = await exportsClient.create('retail.export.restocks', 'pdf', { purchase_id: purchaseId, for_staff: 'true', branch_id: shop ? [shop] : undefined });
  const started = Date.now();
  while (run.status === 'queued' || run.status === 'running') {
    if (Date.now() - started > MOST_MS) throw new Error(TOO_LONG);
    await pause(POLL_MS);
    run = await exportsClient.get(run.id);
  }
  if (run.status !== 'ready' || !run.document_id) throw new Error(run.error ?? 'Could not make the PDF.');
  return run;
}

/** Hands the file to the share options (or downloads it); a closed sheet and a refused one are answers, not errors. */
async function handOver(file: File, title: string): Promise<Outcome> {
  try {
    return await shareOrDownload(file, title, title);
  } catch (e) {
    if (nameOf(e) === 'AbortError') return 'closed';
    if (nameOf(e) === 'NotAllowedError') return 'refused';
    throw e;
  }
}

/** `everyShop`: the whole purchase whatever shop is on screen, for the page right after it was saved. */
export function SendToStaff({ purchase, everyShop = false }: { purchase: Purchase; everyShop?: boolean }) {
  const { all, branchId } = useBranchView();
  const shop = !everyShop && !all && branchId ? branchId : undefined;
  const title = titleOf(purchase);
  const [note, setNote] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  // The PDF a phone refused to share after the wait, for this shop: the next tap shares it at once, inside the tap.
  const held = useRef<{ shop: string | undefined; file: File } | null>(null);
  const heldFile = () => (held.current && held.current.shop === shop ? held.current.file : null);
  const answered = (how: Outcome) => {
    if (how !== 'refused') held.current = null;
    setRefused(how === 'refused');
    setNote(how === 'downloaded' ? SENT_DOWNLOADED : null);
  };
  // toast-exempt: saves nothing: it makes a file for the person and shares or downloads it, and says which under the button
  const send = useMutation({
    mutationFn: async (): Promise<Outcome> => {
      const run = await madeFile(purchase.id ?? '', shop);
      const blob = await exportsClient.file(run.id);
      const file = new File([blob], run.file_name, { type: 'application/pdf' });
      held.current = { shop, file };
      return handOver(file, title);
    },
    onMutate: () => {
      setNote(null);
      setFailed(null);
    },
    onSuccess: answered,
  });
  const tap = () => {
    const file = heldFile();
    if (!file) {
      send.mutate();
      return;
    }
    setNote(null);
    setFailed(null);
    const second = refused;
    // navigator.share runs now, in this tap, not after a wait.
    handOver(file, title).then((how) => {
      if (how === 'refused' && second) {
        // Refused inside a tap as well: the phone will not share it, so the held file is saved instead.
        download(file);
        held.current = null;
        setRefused(false);
        setNote(SHARE_REFUSED);
        return;
      }
      answered(how);
    }, setFailed);
  };
  return (
    <div className="stack">
      <p className="cluster">
        <BusyButton type="button" className={refused && heldFile() ? 'btn-primary' : 'btn-secondary'} busy={send.isPending} onClick={tap}>
          {refused && heldFile() ? SHARE_PDF : SEND_TO_STAFF}
        </BusyButton>
      </p>
      {note && <Hint full>{note}</Hint>}
      <Problem error={send.error ?? failed} />
    </div>
  );
}

/** "Purchase P0001": what the share options say the file is. */
function titleOf(purchase: Purchase): string {
  return purchase.purchase_no ? `Purchase ${purchase.purchase_no}` : 'Purchase';
}
