// A test file that starts just before midnight in the shop's zone waits until it is past (issue #1627). Many files read "today" once, at
// the top, and the page reads it again: with the day turning in between, one says Sunday and the other Monday. So on the real clock no
// file has midnight in the middle; at most one wait of this length in a run. A test of midnight itself pins the clock and moves it.

/** The longest a test file takes on the CI machines, with room to spare. */
export const NEAR_MS = 90_000;
const DAY_MS = 86_400_000;
/** Africa/Kampala, UTC+3 all year. */
const ZONE_MS = 3 * 3_600_000;

/** How long to wait before a test file starts at `now`: nothing, or until one second past midnight in Kampala. */
export function waitPastMidnight(now: number): number {
  const left = DAY_MS - ((now + ZONE_MS) % DAY_MS);
  return left <= NEAR_MS ? left + 1000 : 0;
}

const wait = waitPastMidnight(Date.now());
if (wait > 0) {
  console.info(`Midnight in Kampala is near: this test file starts in ${Math.ceil(wait / 1000)} s (issue #1627).`);
  await new Promise<void>((done) => void setTimeout(done, wait));
}
