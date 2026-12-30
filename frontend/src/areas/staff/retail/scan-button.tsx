import { icons } from '../../../components/icons';

// Issue #1407: on a phone the scan button stands inside the item search box, in place of a Scan box of its own under it. It opens
// the ScanBar of the same form (scan.tsx), which holds the camera, the typed barcode and what was found.

/** The camera can be offered: the browser can open it (an https page on a phone or computer with a camera API). */
export function cameraSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

/** A mouse or trackpad is the main pointer (a till or a laptop, not a phone); true where the browser cannot say. */
export function finePointer(): boolean {
  try {
    return window.matchMedia('(pointer: fine)').matches;
  } catch {
    return true;
  }
}

/** The browser opens the camera's own file no more on this page (ScreenFileLost, why 'part'). */
export const CAMERA_NEEDS_PAGE = 'The camera did not load. Load the page again, or type the barcode.';

export const SCAN_EVENT = 'scan-open';

/**
 * What an item search box takes as its `beside` on a form that scans: the button for the ScanBar `bar`. Nothing where a mouse is the
 * main pointer, also in a narrow window: a till keeps its Scan box, with the cursor in it.
 */
export const scanBeside = (bar: string | undefined) => (bar && !finePointer() ? <ScanButton bar={bar} /> : undefined);

function ScanButton({ bar }: { bar: string }) {
  return (
    <button type="button" className="ip-scan" aria-label="Scan a barcode" title="Scan a barcode" data-tour="scan-bar" data-scan-button={bar}
      onClick={() => [...document.querySelectorAll<HTMLElement>('[data-scan-bar]')].find((el) => el.dataset.scanBar === bar)?.dispatchEvent(new CustomEvent(SCAN_EVENT))}>
      {icons.scan}
    </button>
  );
}
