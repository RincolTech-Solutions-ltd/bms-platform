import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { Purchase } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { POLL_MS, WAIT_MS, exportsClient, type ExportRun } from '../../../app/ui/ExportButton';
import { Hint } from '../../../app/ui/Hint';
import { shareOrDownload } from './receipt-share';
import { Problem, useBranchView } from './ui';

// Send to staff on one opened purchase (issue #1881, ADR-196 addendum For staff): the file for staff of Past purchases, for this
// purchase only (and only the shop on screen, when the page is on one), as a PDF: each item, its quantity, unit and selling
// price, the old and the new price where the purchase changed it, and no buying price, supplier or amount paid. The phone's
// share options open with it, as a receipt's do; a browser that cannot share files downloads it.

export const SEND_TO_STAFF = 'Send to staff';
export const SENT_DOWNLOADED = 'This browser cannot share files, so the PDF was downloaded. Send it from your downloads.';
export const SEND_AGAIN = 'The PDF is ready. Tap Send to staff again to send it.';
export const TOO_LONG = 'The PDF is taking long to make. Try again in a minute.';

/** How long the button waits for the file: three times the Export sheet's wait, one purchase is a small file. */
const MOST_MS = WAIT_MS * 3;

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

export function SendToStaff({ purchase }: { purchase: Purchase }) {
  const { all, branchId } = useBranchView();
  const shop = !all && branchId ? branchId : undefined;
  const [note, setNote] = useState<string | null>(null);
  // The PDF once made, for this shop: a second tap shares it at once, inside the tap, which a phone that refused the first asks for.
  const held = useRef<{ shop: string | undefined; file: File } | null>(null);
  // toast-exempt: saves nothing: it makes a file for the person and shares or downloads it, and says which under the button
  const send = useMutation({
    mutationFn: async (): Promise<'shared' | 'downloaded' | 'closed' | 'again'> => {
      let file = held.current && held.current.shop === shop ? held.current.file : null;
      if (!file) {
        const run = await madeFile(purchase.id ?? '', shop);
        const url = await exportsClient.fileUrl(run.document_id ?? '');
        const answer = await fetch(url).catch(() => null);
        if (!answer?.ok) {
          // The file could not be read here to share it: the signed address downloads it instead.
          window.location.assign(url);
          return 'downloaded';
        }
        file = new File([await answer.blob()], run.file_name, { type: 'application/pdf' });
        held.current = { shop, file };
      }
      try {
        return await shareOrDownload(file, titleOf(purchase), titleOf(purchase));
      } catch (e) {
        if (nameOf(e) === 'AbortError') return 'closed';
        if (nameOf(e) === 'NotAllowedError') return 'again';
        throw e;
      }
    },
    onMutate: () => setNote(null),
    onSuccess: (how) => setNote(how === 'downloaded' ? SENT_DOWNLOADED : how === 'again' ? SEND_AGAIN : null),
  });
  return (
    <div className="stack">
      <p className="cluster">
        <BusyButton type="button" className="btn-secondary" busy={send.isPending} onClick={() => send.mutate()}>{SEND_TO_STAFF}</BusyButton>
      </p>
      {note && <Hint full>{note}</Hint>}
      <Problem error={send.error} />
    </div>
  );
}

/** "Purchase P0001": what the share options say the file is. */
function titleOf(purchase: Purchase): string {
  return purchase.purchase_no ? `Purchase ${purchase.purchase_no}` : 'Purchase';
}
