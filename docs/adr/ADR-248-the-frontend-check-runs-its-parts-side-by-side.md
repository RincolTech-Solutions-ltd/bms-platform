# ADR-248: The frontend check runs its parts side by side

## Status: Accepted

Issue #1678. Follows the backend's split (ADR-006, amendment of 16 Dec 2026, issue #1167).

## Context

The required check "Frontend (types, tests, build)" was one job that did everything in turn: the types, the unit tests, the layout
checks in Chromium, the layout checks in WebKit, the build and the offline checks through the real service worker. On a good runner it
took 32 minutes. On a slow one it took 42 to 44, and on 29 Dec 2026 its limit of 45 minutes cancelled it while every test it had
reached was passing. A second try costs the full time again, and every test we add brings the limit nearer.

## Decision

1. **Three kinds of part, each in two halves, run at the same time**, each on a runner of its own:

   | Job in `ci.yml` | Does |
   |---|---|
   | `frontend-unit` | Half of the unit tests, after fetching the help videos. The second half also checks the typed API client and the types. |
   | `frontend-layout` | Half of the layout checks in Chromium. |
   | `frontend-app` | Half of the layout checks in WebKit, the help videos, the build with the check of its list of offline files, and half of the offline checks. |

2. **Vitest's own `--shard` makes the halves.** It sorts the test files by a hash of their path and cuts the list, so each file is in
   one half, the same one on every run, and a new file needs no change of the workflow. The WebKit files are now found by their name
   (`*.webkit.layout.test.ts`) and no longer listed one by one.
3. **The required check only collects.** The job `frontend` keeps the exact name, needs the parts, always runs, and passes only when
   every result is `success`. Failed, cancelled and skipped are all red. A pull request with prose only still passes quickly: each part
   starts, sees it, skips its steps and succeeds (issue #549).
4. **No more tests at the same time than before.** A half has the same number of Vitest workers as the whole suite had, and the offline
   checks still run one file at a time. More runners are used, never more work on one, so tests that measure time keep their limits.
5. **Each half of `frontend-app` builds the app itself.** The build takes about a minute. Handing it over would use artifact storage,
   which is limited, and make one half wait for another job.
6. **A test guards the split**: `.github/scripts/test_ci_parts.py`, in the check "Workflows, scripts and compose files", also on a prose
   change. It fails when a job is not in the `needs` of its collecting job and when a part's matrix is not exactly its halves (the
   backend's too). For the frontend it also holds the exact commands and conditions of each part, the npm scripts behind them and the
   files each Vitest settings file looks for, and it fails when a test file belongs to no suite. It does not read what a test does: one
   marked as skipped in its own file is for the review to see.
7. **The videos are fetched before the build in `frontend-app` too**, as the web image does. `check-help-precache.mjs` makes sure that no
   video is saved for offline, which proves nothing about a build that holds none, so it now fails on such a build.

## Consequences

**Better:** the first run in parts took 8 and a half minutes, the longest part 8, where one job took 32. A slow runner is far from the
limit (now 30 minutes for each part), and a red part can be re-run alone. Six halves say at once what is red, where one job stopped at its first red step.

**Found on the way:** `bar-wait.webkit.layout.test.ts` (issue #1506) was never added to the list in the workflow, so CI had not run it.
Finding the files by name runs its 8 tests.

**Worse:** the setup and the build are done more than once, so one run uses about 42 runner minutes in all where it used 32, and 6
runners at once where it used 1. When several pull requests run at once some parts wait for a runner.

**Watch for:**

- A half is cut by the number of files, not by their time, so one half is longer than the other. When one passes 15 minutes, raise
  the number of parts: `shard: [1, 2, 3]`, the `/2` of its commands, the "of 2" of its name, and the same in `test_ci_parts.py`.
- A change of a frontend command in `ci.yml` needs the same change in `test_ci_parts.py`. That is meant: it is the second look.
- One file cannot be cut. The longest layout file takes over 5 minutes alone; split it before adding much to it.
- On self-hosted runners (`CI_RUNS_ON` not set) several parts can share one machine, and point 4 no longer holds there.

## Alternatives

- **Raise the limit.** The wait stays, and it grows with every test.
- **A list of files for each part, by time.** Better balanced, but someone must keep it, and a file missing from it does not run.
- **Hand the build over as an artifact.** See decision 5.
- **More Vitest workers in one job.** The tests that measure time would have more neighbours and fail now and then.
