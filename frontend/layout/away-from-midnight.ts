import { beforeEach } from 'vitest';
import { NEAR_MS, awayFromMidnight } from '../src/test-utils/away-from-midnight';

// A file of this suite can take minutes, far longer than the wait at its start covers, so every test waits too (issue #1638): a page
// opened just before midnight in Kampala and checked just after it would name two days. Its own time limit, for a hook has 60 seconds.
beforeEach(() => awayFromMidnight('this test'), NEAR_MS + 10_000);
