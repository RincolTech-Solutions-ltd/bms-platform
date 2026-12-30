import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { retail, type Product } from '../../../api/retail';
import { useStockKnown } from '../../../offline/item-figures';
import { copyReadAt } from '../../../offline/catalogue';
import { useOffline } from '../../../offline/offline-context';
import { useBackCloses } from '../../../app/back';
import { openScreen, ScreenFileLost } from '../../../app/screen-files';
import { PageMustLoad } from '../../../app/stale-app';
import { icons } from '../../../components/icons';
import { useStaff } from '../context';
import { findByBarcodeIn, spreadsheetDamaged } from './barcode-state';
import { holds } from './permissions';
import { CAMERA_NEEDS_PAGE, SCAN_EVENT, cameraSupported, finePointer } from './scan-button';
import { Problem, ProductPicker, useIsPhone } from './ui';

// Scanning on the sale, restock, move stock and stock count forms (ADR-070, issue #345; FR-RET-68). Three ways in,
// one path out: a USB or Bluetooth scanner that types the code into the Scan box and presses Enter, a code typed there
// by hand, or the phone camera. Each looks the code up and hands the form the item and the pack the barcode is on; the
// form adds a line of one or adds one to the line it has. A scanner is read only through the Scan box (D7): keys typed
// into a quantity, price or count field are never watched, so they are never taken for a scan.

const cameraFile = () => lazy(() => openScreen(() => import('./camera-scan'), false).catch((error) => ({ default: error instanceof ScreenFileLost && error.why === 'part' ? CameraNeedsPage : CameraLost })));
let CameraScanner = cameraFile();

/** The camera's own file did not arrive (issue #1670): the form behind it stays as it is, and the next press asks for the file again. */
function CameraLost({ onClose, onType, needsPage = false }: { onClose: () => void; onType?: () => void; needsPage?: boolean }) {
  const leave = (then: () => void) => () => {
    CameraScanner = cameraFile();
    then();
  };
  useBackCloses(true, leave(onClose));
  return (
    <div role="dialog" aria-modal="true" aria-label="Scan with the camera" className="camera-scan">
      {needsPage ? <PageMustLoad words={CAMERA_NEEDS_PAGE} /> : <p role="alert" className="alert alert-info">The camera did not load. Type the barcode, or load the page again.</p>}
      {onType && <button type="button" onClick={leave(onType)}>Type the barcode or use a scanner</button>}
      <button type="button" onClick={leave(onClose)}>Close</button>
    </div>
  );
}

/** The same, when the next press would meet the same (issue #1747): the page has to load again, at a tap and never by itself. */
const CameraNeedsPage = (props: { onClose: () => void; onType?: () => void }) => <CameraLost {...props} needsPage />;

export { cameraSupported } from './scan-button';

// Issue #1407: a phone with a hand scanner keeps the Scan box once it was asked for, until it is hidden again.
const BOX_KEY = 'bms.scan-box';
function boxKept(): boolean {
  try {
    return localStorage.getItem(BOX_KEY) === 'shown';
  } catch {
    return false;
  }
}
function keepBox(shown: boolean) {
  try {
    if (shown) localStorage.setItem(BOX_KEY, 'shown');
    else localStorage.removeItem(BOX_KEY);
  } catch {
    // A phone that keeps nothing hides the box next time; nothing else changes.
  }
}

/** The page is on a plain http address, where a browser never offers the camera. */
export function insecureAddress(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === false;
}

/** A short beep and a buzz on a phone that can, so a scan is noticed without looking; silent where it cannot. */
function feedback(ok: boolean) {
  try {
    navigator.vibrate?.(ok ? 40 : [60, 60, 60]);
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const tone = ctx.createOscillator();
    tone.frequency.value = ok ? 1200 : 300;
    tone.connect(ctx.destination);
    tone.start();
    tone.stop(ctx.currentTime + (ok ? 0.08 : 0.25));
    tone.onended = () => void ctx.close();
  } catch {
    // Sound and vibration are a courtesy; a browser that refuses them still scans.
  }
}

/** The signs checkBarcode refuses in a stored code, which also cannot travel in the lookup's path. */
const UNSTORABLE = /[%;?#/\\]/;

type Outcome = { kind: 'added'; name: string } | { kind: 'refused'; message: string } | { kind: 'unknown'; code: string } | { kind: 'failed'; error: unknown } | null;

/** When the copy a row came from was read (ms), carried on the row while a scan searches the copies; never on the line. */
const READ_AT = Symbol('readAt');
type Dated = Product & { [READ_AT]?: number };

/**
 * The Scan box and the camera button over a form's lines. `onFound` gets the item, with its balance at `branchId` when
 * given, and the pack the barcode is on (absent for the item's own unit); it returns a message instead when the form
 * cannot take the scan (a pack it cannot use, an item not on the sheet), shown in place of Added. A form that raises its own
 * toast for the add (`toasts`, issue #498) says Added there, so it is seen and heard once, with the quantity the line now has.
 */
type OnFound = (product: Product, unitId?: string, readAt?: number) => string | void;
/** A barcode a hand scanner typed into another field of the screen, looked up here as if scanned into the box; a new object each time. */
export interface ScannedElsewhere { code: string; onFound: OnFound }

export function ScanBar({ id, branchId, onFound, autoFocus = false, toasts = false, elsewhere, inSearch = false, live = false }: { id: string; branchId?: string; onFound: OnFound; autoFocus?: boolean; toasts?: boolean; elsewhere?: ScannedElsewhere | null; /** A ScanButton for this bar stands in the item search above (issue #1407), so on a phone the box shows only when asked for. */ inSearch?: boolean; /** As on ProductPicker (issue #1508): offline the item is taken from the newest read, not from the phone's copy first. */ live?: boolean }) {
  const phone = useIsPhone();
  const compact = phone && inSearch && !finePointer();
  const [boxShown, setBoxShown] = useState(boxKept);
  const drawBox = !compact || boxShown;
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const offline = useOffline();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [camera, setCamera] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState<unknown>(null);
  // As on the item form: a code that looks spreadsheet-damaged (a GTIN-14, a UPC-E) is added only as printed (Code 128).
  const [asPrinted, setAsPrinted] = useState(false);
  const canAssign = holds(me, 'retail.catalogue.manage');
  // A scanner types into the Scan box only (ADR-070, D7). With autoFocus the cursor starts there, so the first scan lands
  // in it, but only where there is a mouse or trackpad (a till or a laptop): on a phone it would open the keyboard.
  const box = useRef<HTMLInputElement>(null);
  const holdFocus = autoFocus && finePointer();
  useEffect(() => {
    if (holdFocus) box.current?.focus();
  }, [holdFocus]);
  // After a scan the box keeps the cursor for the next one, unless the person has since moved it to another field.
  const refocus = () => {
    const at = document.activeElement;
    if (at === box.current || ((at === null || at === document.body) && (holdFocus || finePointer()))) box.current?.focus();
  };

  const bar = useRef<HTMLDivElement>(null);
  /** The Scan box with the cursor in it, inside the tap itself, so a phone opens its keyboard. */
  const typeInstead = () => {
    keepBox(true);
    flushSync(() => { setCamera(false); setBoxShown(true); });
    box.current?.focus();
  };
  const toButton = () => document.querySelector<HTMLElement>(`[data-scan-button="${id}"]`)?.focus();
  const openNow = useRef(typeInstead);
  openNow.current = () => (cameraSupported() ? setCamera(true) : typeInstead());
  useEffect(() => {
    const at = bar.current;
    const open = () => openNow.current();
    at?.addEventListener(SCAN_EVENT, open);
    return () => at?.removeEventListener(SCAN_EVENT, open);
  }, []);

  const taking = useRef(onFound);
  const known = useStockKnown(branchId);
  const found = (product: Product, unitId?: string, readAt?: number) => {
    const refused = taking.current(product, unitId, readAt);
    feedback(!refused);
    setOutcome(refused ? { kind: 'refused', message: refused } : { kind: 'added', name: product.description ?? product.code ?? '' });
  };

  const lookUp = async (raw: string, take: OnFound = onFound) => {
    const code = raw.trim();
    if (code === '') return;
    taking.current = take;
    // toast-exempt: saves nothing: looking up a barcode saves nothing; the scan box shows what was found
    setBusy(true);
    setAssigning(false);
    setAsPrinted(false);
    // A foreign Code 128 with a sign no barcode here may hold would be refused in the address; no item can have it.
    if (UNSTORABLE.test(code)) {
      setBusy(false);
      feedback(false);
      setOutcome({ kind: 'unknown', code });
      refocus();
      return;
    }
    try {
      const match = await retail.findByBarcode(code, branchId);
      // Read from the server now; a hit in a copy below has no known read time (issue #769).
      if (match?.product) found(match.product, match.unit_id, Date.now());
      else {
        feedback(false);
        setOutcome({ kind: 'unknown', code });
      }
    } catch (error) {
      // No answer from the server (offline): the items this screen has already read carry their barcodes.
      // The phone's offline catalogue (issue #458) holds the items of each selling branch with their barcodes too.
      const onPhone = offline?.catalogue?.products ?? {};
      // Each copy's item keeps when that copy was read (issue #769): the phone's copy as of its prices, a screen's answer
      // as of its query. Each row carries its own copy's time, so the item found is dated by the copy that matched, even
      // when another copy holds the same item, or the search hands back a copy of the row (issue #776, review of #784);
      // an unknown time stays unknown.
      const dated = (rows: Product[], at: number | undefined): Dated[] => rows.map((p) => ({ ...p, [READ_AT]: at }));
      const phone = dated(branchId ? onPhone[branchId] ?? [] : Object.values(onPhone).flat(), offline?.catalogue?.pricesAsOf ? Date.parse(offline.catalogue.pricesAsOf) || undefined : undefined);
      const screens = queryClient.getQueryCache().findAll({ queryKey: ['retail', 'products'] }).flatMap((q) => {
        const data = q.state.data as Product[] | { items?: Product[] } | undefined;
        return dated(Array.isArray(data) ? data : data?.items ?? [], q.state.dataUpdatedAt || undefined);
      });
      const all = live ? [...phone.map((p) => ({ ...p, [READ_AT]: copyReadAt(offline?.catalogue) })), ...screens].sort((a, b) => (b[READ_AT] ?? 0) - (a[READ_AT] ?? 0)) : [...phone, ...screens];
      const hit = error instanceof TypeError ? findByBarcodeIn(all, code) : null;
      if (hit) {
        const { [READ_AT]: at, ...product } = hit.product as Dated;
        found(known(product), hit.unitId, at);
      }
      else {
        feedback(false);
        setOutcome({ kind: 'failed', error });
      }
    } finally {
      setBusy(false);
      refocus();
    }
  };

  const lookUpNow = useRef(lookUp);
  lookUpNow.current = lookUp;
  useEffect(() => {
    if (elsewhere) void lookUpNow.current(elsewhere.code, elsewhere.onFound);
  }, [elsewhere]);

  const assign = async (product: Product) => {
    if (outcome?.kind !== 'unknown') return;
    setAssignError(null);
    try {
      await retail.addBarcode(product.id ?? '', { code: outcome.code, ...(asPrinted ? { format: 'code128' } : {}) });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'products'] });
      setAssigning(false);
      await lookUp(outcome.code);
    } catch (error) {
      setAssignError(error);
    }
  };

  return (
    <div className={drawBox ? 'scan-bar' : 'scan-bar scan-bar-shut'} ref={bar} data-scan-bar={id} data-tour={compact ? undefined : 'scan-bar'}>
      {drawBox && <>
      <label htmlFor={id}>Scan here</label>
      <div className="rt-row">
        <input
          id={id}
          ref={box}
          data-scan-box=""
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          placeholder="Scan or type a barcode, then Enter"
          aria-describedby={`${id}-hint`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            // Enter here looks the code up; it never submits the form around the box.
            e.preventDefault();
            const code = text;
            setText('');
            void lookUp(code);
          }}
        />
        {!compact && cameraSupported() && (
          <button type="button" className="scan-camera" aria-label="Scan with the camera" title="Scan with the camera" onClick={() => setCamera(true)} data-tour="scan-camera">
            {icons.scan}
          </button>
        )}
      </div>
      <p id={`${id}-hint`} className="hint">A barcode scanner types into this box. You can also type the barcode and press Enter.</p>
      {!cameraSupported() && insecureAddress() && <p className="hint">The camera works only on the secure (https) address.</p>}
      {compact && <button type="button" className="btn-ghost" onClick={() => { keepBox(false); setText(''); setBoxShown(false); toButton(); }}>Hide the Scan box</button>}
      </>}
      <p aria-live="polite" className="hint">
        {busy ? 'Looking up' : outcome?.kind === 'added' && !toasts ? `Added ${outcome.name}.` : ''}
      </p>
      {outcome?.kind === 'unknown' && (
        <div role="alert" className="alert alert-warning" data-testid="scan-unknown">
          <p>No item has the barcode {outcome.code}.{canAssign ? '' : ' Ask an administrator to add it to the item, or find the item by name above.'}</p>
          {canAssign && !assigning && !UNSTORABLE.test(outcome.code) && (
            <button type="button" onClick={() => setAssigning(true)}>
              Add this barcode to a product
            </button>
          )}
          {canAssign && assigning && (
            <>
              {spreadsheetDamaged(outcome.code) && (
                <label>
                  <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={asPrinted} onChange={(e) => setAsPrinted(e.target.checked)} /> This code is exactly as printed (Code 128)
                </label>
              )}
              <ProductPicker id={`${id}-assign`} label="Find the item this barcode belongs to" branchId={branchId} addLabel="Choose" onAdd={(p) => void assign(p)} />
              <Problem error={assignError} />
            </>
          )}
        </div>
      )}
      {outcome?.kind === 'refused' && <p role="alert" className="alert alert-warning" data-testid="scan-refused">{outcome.message}</p>}
      {outcome?.kind === 'failed' && <Problem error={outcome.error} />}
      {camera && (
        <Suspense fallback={<p role="status">Opening the camera</p>}>
          <CameraScanner
            onCode={(code) => {
              setCamera(false);
              void lookUp(code);
            }}
            onClose={() => { setCamera(false); if (compact) setTimeout(toButton); }}
            onType={compact ? typeInstead : undefined}
          />
        </Suspense>
      )}
    </div>
  );
}
