import { afterAll } from 'vitest';

// A dialog that closes leaves zero-delay timers behind (its own step in the history, the focus it gives back). When a test
// file ends on a closing dialog they could run after jsdom was gone, and fail the whole run with every test passed (#1602).
// So each file with a page waits for them. The real timer is kept here, before any test can put a fake one in its place.
const realSetTimeout = globalThis.setTimeout;

/** Resolves once the zero-delay timers already set have run, and the ones those set in turn. */
export async function letTimersFinish(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) await new Promise<void>((done) => void realSetTimeout(done, 1));
}

afterAll(async () => {
  if (typeof document !== 'undefined') await letTimersFinish();
});
