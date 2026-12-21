# ADR-206: A migration must be above every version on main, and a failed staging deploy is announced

## Status

Accepted (2026-12-21, issue #1334). Builds on ADR-006 (migrations run as bms_owner before the switch), ADR-018 (the staging
puller) and the V99 placeholder guard (`.github/scripts/placeholder_migration_guard.py`).

## Context

Flyway runs with outOfOrder off. V178 merged on 18 Dec 2026 after V180 and V181 had already reached staging. From then on
every staging release stopped at Flyway's validate ("Detected resolved migration not applied to database: 178"), staging
stayed on the release of 18 Dec, and nothing said so for 2.5 days: `pull-staging.sh` only wrote `state/last_failed_tag`, and
bms-monitor.timer is not installed on staging. It was fixed by hand on 21 Dec.

Two gaps: nothing checked a pull request's migration number against main at merge time (two pull requests can each take the
next free number, or one can sit while others merge), and a failed deploy was silent.

## Decision

1. **A new migration's version must be above the highest version on main.** `.github/scripts/migration_order_guard.py
   <base> <head>` fails when a versioned migration (V<version>__ under `db/migration` in resources or Java) that the head
   adds is not above the highest version in the base, comparing part by part as Flyway does, and names the number to use.
   - `.github/workflows/migration-order-guard.yml` runs it on every pull request against main as it is at that moment, and
     again on the push to main against the commit(s) before the push.
   - Branch protection is not available on this plan, so the first job of `deploy.yml` restates the rule in plain shell
     (HEAD^1 against HEAD, as the V99 step does). Every other job needs it: a commit that breaks the order is never built and
     the staging pointer never moves.
   - outOfOrder stays off: it would let migrations run in a different order on each server.
2. **A failed staging deploy is announced on Telegram** by `pull-staging.sh`, on the operator chat `monitor.sh` uses:
   one PROBLEM when a release fails (deploy.sh failed or a signature did not verify), STILL FAILING every 6 hours
   (`BMS_DEPLOY_ALERT_REPEAT_HOURS`) while that release is still the failed one, and RESOLVED on the next good release.
   `state/deploy_alert` remembers what was sent; a message Telegram did not take is sent on the next run. The alert never
   changes what the puller does.
3. **The recovery is written down**: `docs/runbooks/deploy.md`, "Detected resolved migration not applied to database: N":
   renumber if no server has the version yet, otherwise apply the expand-only file by hand and insert its history row with
   Flyway's CRC32 line checksum, checked first against a row the server already has.

## Consequences

- Better: the V178 case fails on its pull request, on main and before the build; the guard run over main's last 40 commits
  flags exactly that merge. A stuck staging is known within 2 minutes, not days.
- Worse: a pull request that passed can fail on main when another migration merged first; the author renumbers in a follow-up.
  The pull request check only sees main when it last ran, so re-run it after a rebase.
- Watch: staging's `.env` must hold the Telegram settings, or the puller logs "Telegram is not configured" and sends nothing.
  bms-monitor.timer is still not installed on staging (a separate gap).
