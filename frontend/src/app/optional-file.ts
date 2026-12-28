// A part of the app that a page can do without (the line about what is new, the page that asks to install): when its file does not come,
// nothing is drawn and the page that is there stays (review of #1632). Vite tells the window of every file that did not come before the
// code that asked hears of it (`vite:preloadError`), and auto-update.tsx answers for a screen by loading the new app; it asks here first.

let asked = 0;
const spared = new WeakSet<object>();

/** The part, or null when its file did not come. */
export async function optionalFile<T>(file: Promise<T>): Promise<T | null> {
  asked += 1;
  try {
    return await file;
  } catch (e) {
    if (typeof e === 'object' && e !== null) spared.add(e);
    return null;
  } finally {
    asked -= 1;
  }
}

/** Calls `gone` unless what did not come was optional. At once when no optional file is on its way; else once its own code has said so. */
export function unlessOptional(error: unknown, gone: () => void): void {
  if (asked === 0) gone();
  else setTimeout(() => (typeof error === 'object' && error !== null && spared.has(error)) || gone(), 0);
}
