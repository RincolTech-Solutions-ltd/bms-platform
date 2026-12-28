import type { WhatsNewLine } from './WhatsNewLine';
import { optionalFile } from '../app/optional-file';

// The line on Home is a file of its own, which Home does not wait for beyond a moment (issue #1623, ADR-244): it is fetched beside Home's, and
// is on Home only when it is here as Home opens. Later it would push the cards down under a finger; then the next opening has it.

/** The longest Home is held for it, counted from the start of both. */
export const LINE_WAIT_MS = 150;

let line: typeof WhatsNewLine | null = null;

/** Done when the file is here, or did not come: then the next call asks again. */
export async function loadLine(): Promise<void> {
  if (line === null) line = (await optionalFile(import('./WhatsNewLine')))?.WhatsNewLine ?? null;
}

/** The line, when its file is here. */
export const lineNow = () => line;

/** Home's own file with the line beside it, never later than LINE_WAIT_MS for the line's sake. */
export async function withLine<T>(home: Promise<T>): Promise<T> {
  const [page] = await Promise.all([home, Promise.race([loadLine(), new Promise((done) => setTimeout(done, LINE_WAIT_MS))])]);
  return page;
}
