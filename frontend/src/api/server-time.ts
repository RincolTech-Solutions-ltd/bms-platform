// What time it is on the server (issue #1734). A key is good for 7 days of the server's, and a phone's clock can be wrong or be moved, so
// the time is taken from the Date header of the server's own answers and counted on by whatever clock of the phone says that more has passed.

/** A moment by the phone's two clocks: the date, which can be moved, and the time the page has been open, which can stop while the phone sleeps. */
export interface Both { date: number; page: number }
export const bothNow = (): Both => ({ date: Date.now(), page: performance.now() });
/** The most that can have passed since `then`. */
export const sinceBoth = (then: Both): number => Math.max(0, Date.now() - then.date, performance.now() - then.page);

let heard: { server: number; at: Both } | null = null;

/** The server's time now, or null while this page has heard no answer of its own server. */
export const serverNow = (): number | null => (heard === null ? null : Math.round(heard.server + sinceBoth(heard.at)));

/** Hears the Date header of an answer. It never goes back: an answer kept somewhere on the way carries an old one. */
export function hearServerTime(header: string | null): void {
  const server = header === null ? Number.NaN : Date.parse(header);
  if (Number.isNaN(server) || server < (serverNow() ?? 0) - 60_000) return;
  heard = { server: Math.max(server, serverNow() ?? 0), at: bothNow() };
}

const ASK_MS = 4_000;
/** Asks the server for its time; without an answer it stays unknown. */
export async function learnServerTime(): Promise<void> {
  try {
    const answer = await fetch('/healthz', { cache: 'no-store', signal: AbortSignal.timeout(ASK_MS) });
    if (answer.ok) hearServerTime(answer.headers.get('Date'));
  } catch {
    // Not known, which counts as too old.
  }
}
