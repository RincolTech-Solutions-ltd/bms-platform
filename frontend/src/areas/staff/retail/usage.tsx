import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useRef, useState, type KeyboardEvent } from 'react';
import { retail, type Product, type Usage, type UsageRequest } from '../../../api/retail';
import { useStaff } from '../context';
import { ClearForm, SaveButton, SentEarlier } from './clear-form';
import { usePersistedDraft, useWhenRestored } from './idempotency';
import { parseQty, qtyString } from './maths';
import { BranchRequired, Gate, Problem, ProductPicker, useIsPhone, useStockingBranch } from './ui';
import { UNITS, canUse, capabilityOn, needsOf } from './permissions';
import { useWhereNow } from './entry-location';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ActionBar } from '../../../app/ui/ActionBar';
import { AddItemBelow } from '../../../app/ui/ItemCombobox';
import { RowChevron } from '../../../app/ui/ListRow';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { Segmented } from '../../../app/ui/Segmented';
import { Stepper } from '../../../app/ui/Stepper';
import { EmptyState } from '../../../components/states';
import { PACK_UNUSABLE, plusOne, scanInto } from './barcode-state';
import { LineHead, LinesTitle } from './entry-lines';
import { ScanBar, type ScannedElsewhere } from './scan';
import { scannerTyping } from './scanner-typing';
import { useItemAdded, useSayDone } from './toast';
import { chosenPack } from './units-state';
import { KeptOnPhone, OfflineFormNote, isKept, useEntrySave } from '../../../offline/keep-entry';
import { newItemsOf } from '../../../offline/catalogue';
import { useOutbox } from '../../../offline/offline-context';
import { RECEIPT_KEPT, RECEIPT_KEPT_NOTE, ReceiptPhotoChoice, receiptRowValue, sendReceiptPhotoAfter, useFormPhoto } from './receipt-photo';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';
import { useFromTheTop } from '../../../app/ui/kept-place';
import { useLateWords, useTypedBox } from '../../../app/ui/late-words';

// Usage and damage (FR-RET-07): items taken out of stock for use in the shop or because they are
// damaged, with a reason. Valued at cost by the server; no cost is shown here.

const KINDS = [{ value: 'used', label: 'Used in the shop' }, { value: 'damaged', label: 'Damaged or lost' }] as const;

/** The digits of the shortest printed barcode (EAN-8). No shop uses that many of an item at once. */
const BARCODE_DIGITS = 8;
/** Why a quantity cannot be sent, or null. A barcode a scanner typed into the box is never a quantity (issue #1508). */
export function usageQtyProblem(qty: string): string | null {
  if (qty.replace(/[\s,]/g, '').split('.')[0]!.length >= BARCODE_DIGITS) return 'This looks like a barcode, not a quantity. Type how many.';
  return parseQty(qty) === null ? 'Enter a quantity above zero.' : null;
}

interface Line { product: Product; qty: string }

function UsageQty({ index, line, onChange }: { index: number; line: Line; onChange: (qty: string) => void }) {
  const typed = useTypedBox();
  const problem = usageQtyProblem(line.qty);
  const said = useLateWords(typed, problem, /^uq-/);
  return (
    <div {...typed.on}>
      <Stepper id={`uq-${index}`} label={`Quantity (${line.product.unit})`} name={line.product.description} value={line.qty} min={1} inputMode="decimal" invalid={said !== null} needed={problem !== null} onChange={onChange} />
      {said && <p role="alert" className="rt-flag">{said}</p>}
    </div>
  );
}

export function buildUsage(input: { branchId: string; kind: 'used' | 'damaged'; reason: string; lines: Line[] }): UsageRequest {
  return {
    branch_id: input.branchId,
    kind: input.kind,
    reason: input.reason.trim(),
    lines: input.lines.map((l) => ({ product_id: l.product.id ?? '', qty: qtyString(parseQty(l.qty) ?? 0) })),
  };
}

export function UsageForm({ branchId, onSaved }: { branchId: string; onSaved?: (u: Usage) => void }) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const { key, draft, setDraft, finish, discard, name } = usePersistedDraft<{ kind: 'used' | 'damaged'; reason: string; lines: Line[] }>(
    `usage:${me.user_id ?? ''}:${branchId}`,
    { kind: 'used', reason: '', lines: [] },
  );
  const { kind, reason, lines } = draft;
  const setKind = (k: 'used' | 'damaged') => setDraft((d) => ({ ...d, kind: k }));
  const setReason = (r: string) => setDraft((d) => ({ ...d, reason: r }));
  const setLines = (f: (ls: Line[]) => Line[]) => setDraft((d) => ({ ...d, lines: f(d.lines) }));
  // Issue #1508: an add or a scan says so and flashes its line, as on Sell and Move stock. The lines as of the last add are kept, so a
  // scan answered after a render, or two before one, sees the latest.
  const { added, already, flashOf, toast } = useItemAdded();
  const current = useRef(lines);
  current.current = lines;
  const land = (p: Product, next: Line[]) => {
    current.current = next;
    setLines(() => next);
    added(p.id ?? '', p.description, next.find((l) => l.product.id === p.id)?.qty);
  };
  const outbox = useOutbox();
  const add = (picked: Product) => {
    // As on Move stock (ADR-154): what a new item added on this phone holds is not known here, so nothing is said of its stock.
    const p = newItemsOf(outbox.items).some((n) => n.id === picked.id) ? { ...picked, qty: undefined } : picked;
    if (current.current.some((l) => l.product.id === p.id)) return already(`${p.description} is already on the list. Change its quantity below.`);
    land(p, [...current.current, { product: p, qty: '1' }]);
  };
  // Counted in the item's own unit, so a barcode on a pack adds what the pack holds; one that cannot be used is refused, never taken as one.
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const scanAdd = (p: Product, unitId?: string) => {
    const pack = unitsOn ? chosenPack(p, unitId) : undefined;
    if (unitId && !pack) return PACK_UNUSABLE;
    const step = pack ? (parseQty(pack.factor ?? '') ?? 1000) : 1000;
    land(p, scanInto(current.current, p, undefined, (l) => ({ ...l, qty: plusOne(l.qty, step) }), () => ({ product: p, qty: plusOne('', step) })));
    return undefined;
  };
  // Issue #1508: a hand scanner with the cursor in a quantity or in Reason types the barcode there, and with a button of a line in focus
  // its Enter would press that. As on Count stock, the form goes back to what it was and the barcode is looked up as if scanned into
  // the box. Enter in those boxes never saves the form.
  const [scannedHere, setScannedHere] = useState<ScannedElsewhere | null>(null);
  const beforeScan = useRef({ lines, reason });
  const reasonNow = useRef(reason);
  reasonNow.current = reason;
  const [heard] = useState(() => scannerTyping(() => { beforeScan.current = { lines: current.current, reason: reasonNow.current }; }));
  const scannedOver = (e: KeyboardEvent) => {
    const code = heard(e);
    if ((e.key === 'Enter' && e.target instanceof HTMLInputElement) || code !== null) e.preventDefault();
    if (code === null) return;
    e.stopPropagation();
    const before = beforeScan.current;
    current.current = before.lines;
    setDraft((d) => ({ ...d, ...before }));
    setScannedHere({ code, onFound: scanAdd });
  };
  // ADR-122: where the phone is goes with the entry when it says; nothing waits for it.
  const where = useWhereNow();
  // success-screen: with onSaved the Usage and damage page opens its Saved screen, and the toast says it too (#824)
  // Issue #812: offline, or when the network drops, the usage or damage is kept on the phone and sent later.
  const entries = useEntrySave();
  useFromTheTop(entries.kept);
  // Issue #819: the optional receipt photo goes after the entry is saved and said, never holding the form; it is cleared on every
  // save, also one kept on the phone, so it never goes with the next entry.
  const { photo: receipt, setPhoto: setReceipt, sending: photoGoes, sent: photoWent } = useFormPhoto(name);
  const [photoRefused, setPhotoRefused] = useState(false);
  const sayPhoto = useSayDone();
  // Issue #1739: said on the panel of the entry kept on the phone too, which stays when the toast has gone.
  const [photoLeft, setPhotoLeft] = useState(false);
  const save = useMutation({
    onMutate: photoGoes,
    mutationFn: async () => {
      // ADR-122: where the phone was, read as it saves; kept with the entry when it waits on the phone.
      const body = { ...buildUsage({ branchId, kind, reason, lines }), ...where.now() };
      return entries.save(
        {
          kind: 'usage', body, key, branchId,
          detail: `${kind === 'damaged' ? 'damaged' : 'used'}, ${lines.length} ${lines.length === 1 ? 'item' : 'items'}`,
          fix: { to: '/staff/retail/usage', draftName: name, draft },
        },
        () => retail.createUsage(body, key),
      );
    },
    onSuccess: (u) => {
      const replaced = entries.replaced();
      const went = photoWent();
      if (!isKept(u)) sendReceiptPhotoAfter('usage', u.id, went, sayPhoto);
      if (isKept(u)) {
        setPhotoLeft(went !== null);
        if (went) sayPhoto(RECEIPT_KEPT);
        if (!replaced) discard();
        return;
      }
      if (!replaced) finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (!replaced) onSaved?.(u);
    },
    meta: { success: (u: Usage) => (u?.kind === 'damaged' ? 'Damage recorded, stock reduced' : 'Usage recorded, stock reduced'), what: kind === 'damaged' ? 'The damaged stock' : 'The stock used', key },
  });
  const reasonsAsked = useChangeReasons();
  const valid = lines.length > 0 && reasonGiven(reasonsAsked, reason.trim() !== '') && lines.every((l) => usageQtyProblem(l.qty) === null);

  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} note={photoLeft ? RECEIPT_KEPT_NOTE : null} />;
  const thisEntry = { save, formKey: key, onClear: () => { discard(); setReceipt(null); setPhotoRefused(false); save.reset(); } };
  return (
    <form className="sale-form" onSubmit={(e) => { e.preventDefault(); if (valid && !save.isPending) save.mutate(); }}>
      <SentEarlier {...thisEntry} />
      {entries.offlineMode && <OfflineFormNote what="usage or damage record" />}

      <Segmented label="What happened?" heading equal arrowsChoose tour="usage-kind" value={kind} onChange={setKind} options={KINDS} />

      <div data-tour="usage-search">
      {/* Issue #1055 (ADR-154): a new item added on this phone may be used or damaged too; the usage route resolves it. */}
      <ProductPicker id="usage-search" scanBar="usage-scan" branchId={branchId} showPrice warnStock newItems onAdd={add} />
      </div>
      <ScanBar id="usage-scan" inSearch branchId={branchId} onFound={scanAdd} autoFocus toasts elsewhere={scannedHere} />

      <LinesTitle count={lines.length} on="on the list" />
      {lines.length === 0 && <EmptyState title="No items yet.">Search or scan to add.</EmptyState>}
      {lines.length > 0 && <div className="line-cards" onKeyDownCapture={scannedOver}>
      {lines.map((l, i) => (
        <div key={l.product.id} className="rt-card line-card">
          {flashOf(l.product.id ?? '')}
          <LineHead product={l.product} warnStock leftTestId={`line-left-${i}`} onRemove={() => setLines((ls) => ls.filter((_, n) => n !== i))} />
          <UsageQty index={i} line={l} onChange={(v) => setLines((ls) => ls.map((x, n) => (n === i ? { ...x, qty: v } : x)))} />
        </div>
      ))}
      </div>}
      {/* Issue #1048: the next item is added right here. */}
      <AddItemBelow picker="usage-search" lines={lines.map((l) => l.product.id ?? '')} focus={(i) => `uq-${i}`} />

      <div data-tour="usage-reason" onKeyDownCapture={scannedOver}>
      <ReasonField id="usage-reason" label="Reason" value={reason} onChange={setReason} asked={reasonsAsked} />
      </div>

      <FoldedRows label="More about this record">
        <FoldedRow label="Receipt photo" forced={photoRefused} value={receiptRowValue(receipt, entries.offlineMode)}>
          <ReceiptPhotoChoice id="usage-receipt" file={receipt} onChange={setReceipt} onRefused={setPhotoRefused} />
        </FoldedRow>
        {(lines.length > 0 || reason !== '') && (
          <ClearForm row {...thisEntry} />
        )}
      </FoldedRows>
      <Problem error={save.error} />
      <ActionBar>
        <SaveButton {...thisEntry} button={
          <BusyButton type="submit" className="rt-primary" data-tour="usage-save" busy={save.isPending} notReady={!valid}>{kind === 'damaged' ? 'Record damage' : 'Record usage'}</BusyButton>
        } />
      </ActionBar>
      {toast}
    </form>
  );
}

export function UsagePage() {
  const { me } = useStaff();
  const { branchId } = useStockingBranch();
  const [done, setDone] = useState<Usage | null>(null);
  useFromTheTop(done);
  useWhenRestored((name) => name.startsWith('usage:'), () => setDone(null));
  const [round, setRound] = useState(0);
  // Issue #1407: on a phone the first box comes first, and the way to the past ones stands after the form.
  const phone = useIsPhone();
  const past = canUse(me, 'stock') && <Link className="link-row" data-tour="usage-past" to="/staff/retail/usage-history">Past usage and damage<RowChevron /></Link>;
  return (
    <Gate screen="usage" title="Usage and damage">
      {!phone && past}
      {branchId === null ? (
        <BranchRequired permissions={needsOf('usage')} stocking />
      ) : done ? (
        <section aria-label="Saved">
          <h2>Saved</h2>
          <p>{done.kind === 'used' ? 'Usage' : 'Damage'} recorded for {(done.lines ?? []).length} items. Stock is reduced. {canUse(me, 'stock') && <Link to="/staff/retail/stock">See the stock</Link>}</p>
          <button type="button" className="rt-primary" onClick={() => { setDone(null); setRound((n) => n + 1); }}>Record another</button>
        </section>
      ) : (
        <>
          <UsageForm key={`${branchId}-${round}`} branchId={branchId} onSaved={setDone} />
        </>
      )}
      {phone && past}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/usage')({ component: UsagePage });
