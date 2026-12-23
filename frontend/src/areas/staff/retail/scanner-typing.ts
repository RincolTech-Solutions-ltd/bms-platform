// A hand scanner is a keyboard: with the cursor in a count it types the barcode there (review of #1477). No person types this many
// characters this fast, so a run of them ended by Enter (or Tab, as some scanners are set) is a scan.

/** The fewest characters of a barcode a scanner types; the shortest printed one, an EAN-8, has eight. */
const FEWEST = 6;
/** The longest a scanner waits between two keys, in ms; a fast typist needs about twice as long. */
const GAP_MS = 50;

export interface KeyTyped { key: string; timeStamp: number }

/** Hears the keys of a field one by one. `starts` is told before the first key of each run, to remember what the field held. */
export function scannerTyping(starts: () => void) {
  let run = '';
  let last = -Infinity;
  /** The barcode when this key ends one, else null. */
  return ({ key, timeStamp }: KeyTyped): string | null => {
    const quick = timeStamp - last <= GAP_MS;
    if (key === 'Enter' || key === 'Tab') {
      const code = quick && run.length >= FEWEST ? run : null;
      run = '';
      return code;
    }
    // Shift and the like come between the characters of a scan and are not part of it.
    if (key.length !== 1) return null;
    if (!quick) {
      run = '';
      starts();
    }
    run += key;
    last = timeStamp;
    return null;
  };
}
