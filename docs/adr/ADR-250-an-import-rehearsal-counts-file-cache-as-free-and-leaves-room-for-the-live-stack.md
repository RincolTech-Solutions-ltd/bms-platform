# ADR-250: An import rehearsal counts file cache as free and leaves room for the live stack

## Status: Accepted

Issue #1600. Amends ADR-129 decision 5 (how the rehearsal checks for room on staging). Follows ADR-018 (the amendments of 16 Nov 2026,
the slice at 2,000/2,100 MB, and of 27 Dec 2026, PostgreSQL at 320 MB).

## Context

On staging an import rehearsal starts only while `bms.slice` has room for its throwaway database and its API by their limits: 704 MB
plus one and a half times the live database. "Free" was `memory.high` less `memory.current`, plus the inactive file cache only.
PostgreSQL's active file cache counted as used. Since PostgreSQL has 320 MB it can hold much more of that cache, and whether the
kernel calls a page active or inactive changes with what was read last. So the same host with the same database could pass the check
in the morning and be refused at noon, with nothing really short.

Measured on the staging host on 30 Dec 2026, read only:

| What | MB |
|---|---|
| Live database | 211 (206 three days before) |
| `bms.slice`: in use, `MemoryHigh`, `MemoryMax` | 884, 2000, 2100 (highest ever 1431) |
| Of the 884: process memory, shared memory, inactive file cache, active file cache, kernel slab | 462, 56, 238, 23, 95 |
| `postgres` container: in use, limit | 249, 320 (highest 320) |
| `api` container: in use, limit | 400, 448 |
| Host: total, available while a CI runner worked | 7820, 4502 to 5119 |
| The host's other workloads at that time | about 6000 in use, much of it file cache |

A rehearsal of today's database needs 1020 MB. By the old count there were 1354 MB free, so it would have passed that night. With
PostgreSQL's memory full of active cache and the API at its limit, the old check refuses at a live database of about 250 MB; the issue's
own worst case, with less left in the slice, says 194 MB, which the database has already passed.

## Decision

1. **File cache counts as free, active and inactive.** The kernel drops it before it ends any process. Shared memory (PostgreSQL's
   buffers, a tmpfs), process memory and kernel memory stay counted as used, because without swap they cannot be dropped, or not surely.
   If `memory.stat` cannot be read, no cache is counted.
2. **128 MB more must be free, for the live stack** (`RH_LIVE_MB`): what the live API and PostgreSQL can still grow by while the
   rehearsal runs, and some file cache to work with. On 30 Dec the two were 119 MB below their limits together. It is asked before the first container and again before the API.
3. **Every container of the rehearsal runs with `--oom-score-adj 1000`**, not only its database. If the slice fills up all the same,
   the kernel ends the rehearsal and not the live database or API. A rehearsal that is ended stores nothing and can be run again.
4. **The slice stays at 2,000/2,100 MB.** The memory limits of the host's other workloads and ours already add up to more than the
   host has. A bigger slice would promise memory that may not be there, and a host short of memory is worse than a refused rehearsal.
5. The host check (`MemAvailable`), `deploy.sh`'s check for a second API and the offline drill's check do not change. The last two count
   inactive cache only; both ask for less and have room.

## Why the live shops stay safe

The rehearsal's two containers cannot take more than their limits, and all of that is counted before the first one starts. What is
left can only be filled by the live stack growing: it has the 128 MB, and the 100 MB between `MemoryHigh` and `MemoryMax`. PostgreSQL
could in theory need more than that, if it filled its whole limit with memory that cannot be dropped. Then decision 3 applies. What a rehearsal can do is slow the live database: with less file cache it reads more from the card. That was
so before too, and ends with the rehearsal.

## When the check refuses again

Free, counted the new way, was 2000 - 884 + 261 = 1377 MB, and the need is 704 + 128 + 1.5 times the live database.

| Live stack | Largest live database that passes |
|---|---|
| As measured on 30 Dec 2026 | 363 MB |
| The API at its full 448 MB | 331 MB |

The figure hardly moves with what is in the cache. At the growth of those three days (under 2 MB a day) that is more than two months away,
but one large import can use it up at once, so look at the size after each. Past it, waiting does not help. The choices then are to
raise the slice (after counting the neighbours again) or to make the throwaway database smaller than one and a half times the live one.

## Consequences

- A rehearsal is no longer refused because the live database has read a lot.
- For a database whose cache is mostly inactive the check asks 128 MB more than before.
- The puller installs the changed script with the next release. The slice file changes only in its comments: the limits in force stay
  right without a step by hand, but the puller logs a notice that the file differs until it is copied.
- `user.slice`, which older records call capped at 5,500 MB, had no cap in force on the host on 30 Dec 2026. The rehearsal does not
  rely on it: it asks the host for its need and 256 MB more. Whether the cap should come back is a matter for the host, not for this record.

## Alternatives considered

- **Raise the slice.** Simple, but see decision 4, and it leaves a check whose answer depends on which pages were read last.
- **Count cache as free with nothing kept back.** Passes at a larger database, but lets a rehearsal squeeze the live database to no cache.
- **Lower the need** (one and a half times the live size). The highest use of a real rehearsal has not been compared with its cap
  since the database grew, so there is no figure to lower it by yet. `docs/runbooks/restore-from-backup.md` says how to note it.
