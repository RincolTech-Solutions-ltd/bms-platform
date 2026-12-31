# ADR-206: A migration must be above every version on main, and a failed staging deploy is announced

## Status

Accepted (2026-12-21, issue #1334; amended 2027-01-01, issue #1822, see the end). Builds on ADR-006 (migrations run as bms_owner before the switch), ADR-018 (the staging
puller) and the V99 placeholder guard (`.github/scripts/placeholder_migration_guard.py`).

## Context

Flyway runs with outOfOrder off. V178 merged on 18 Dec 2026 after V180 and V181 had already reached staging. From then on
every staging release stopped at Flyway's validate ("Detected resolved migration not applied to database: 178"), staging
stayed on the release of 18 Dec, and nothing said so for 2.5 days: `pull-staging.sh` only wrote `state/last_failed_tag`, and
bms-monitor.timer is not installed on staging. It was fixed by hand on 21 Dec.

Two gaps: nothing checked a pull request's migration number against main at merge time (two pull requests can each take the
next free number, or one can sit while others merge), and a failed deploy was silent.

## Decision

1. **Migrations only grow at the top.** `.github/scripts/migration_order_guard.py <base> <head>` fails when, between the
   two revisions:
   - a versioned migration (V<version>__ .sql under resources or .java under `db/migration`) is added whose version is not
     above the highest version in the base (compared part by part as Flyway does; it names the number to use);
   - an SQL migration of the base is edited (Flyway's checksum would no longer match). A Java one may be edited: Flyway
     keeps no checksum for it;
   - a migration of the base is deleted, renamed or moved (the message says to restore it, not to renumber).
   A planned repair is let through, as a warning, by a `Migration-Repair: <file name>` line in a commit message between the
   two revisions. outOfOrder stays off: it would let migrations run in a different order on each server.
2. **Where it runs.**
   - `.github/workflows/migration-order-guard.yml`: every pull request against main as it is at that moment, and every push
     to main against the commit(s) before the push.
   - Branch protection is not available on this plan, so the gate is the first job of `deploy.yml`. Its base is the commit
     the `staging` pointer names (the image's revision label, read over the registry API by
     `.github/scripts/staging_revision.py` with the job's `packages: read` token), not the commit before. A commit with a
     bad migration is refused, and so is every later commit while the bad migration is still there, so nothing is built and
     the pointer never moves until it is fixed. With no pointer yet, or a re-run of a commit older than the pointer, the base
     is the commit before; when the pointer cannot be read the job fails closed.
3. **A stuck staging is announced on Telegram** by `pull-staging.sh`, on the operator chat `monitor.sh` uses:
   - a failed release (deploy.sh failed or a signature did not verify): PROBLEM once, STILL FAILING every 6 hours
     (`BMS_DEPLOY_ALERT_REPEAT_HOURS`) while the pointer names it, RESOLVED when a release is live (`state/deploy_alert`);
   - a run that stops before any release is tried (the pointer or the release's images cannot be pulled, unexpected
     pointer labels, no `cosign.pub`): the same, once the same cause has lasted 10 minutes
     (`BMS_DEPLOY_BLOCK_GRACE_MINUTES`), so a one-off network blip stays quiet (`state/block_alert`);
   - a message Telegram did not take, RESOLVED included, is tried on the next run; with no Telegram settings, one log line
     per problem and again every 6 hours. The alerts never change what the puller does.
4. **The recovery is written down**: `docs/runbooks/deploy.md`, "Detected resolved migration not applied to database: N":
   renumber if no server has the version yet, otherwise apply the expand-only file by hand as `bms_owner` with the migrate
   step's search path and no Flyway placeholders left, and insert its history row with Flyway's CRC32 line checksum,
   checked first against a row the server already has.
5. **Hardened after the review (issue #1336).**
   - The base falls back to the commit before only on a true first deploy: the package lists its tags and `staging` is
     not one, or the repository variable `BMS_FIRST_DEPLOY` is `true` for a package that does not exist yet. A missing
     or renamed package, or a listed tag whose manifest, image or config blob is missing, fails closed.
   - A pointer that names a commit main does not hold fails closed.
   - `Migration-Repair` covers only an applied migration edited, deleted or renamed; a new migration at or below the
     highest version out is always renumbered.
   - The alert state files are written only when their line changes (SD card wear).
   - A run that has held `state/pull.lock` for 30 minutes (`BMS_DEPLOY_LOCK_ALERT_MINUTES`) is announced like any other
     block: a hung deploy no longer stops staging in silence. An offline drill, which holds it on purpose, is not.
     Being a block, it waits the block grace as well, so the message comes at 40 minutes with the defaults (30 + 10).
   - Follow-ups (issue #1344): a `staging` tag missing from the tag list is fetched once more before falling back,
     and used if it still resolves (a list cut short no longer fails open); a Deploy run warns while `BMS_FIRST_DEPLOY`
     is still `true` and the pointer exists; the test runs `main()` for its exit codes instead of reading its source.

## Consequences

- Better: the V178 case fails on its pull request, on main and before the build, and stays refused on every later commit
  until it is renumbered; run over main's last 60 commits the guard flags exactly that merge and nothing else. A stuck
  staging is known within minutes, not days.
- Worse: a pull request that passed can fail on main when another migration merged first, and then every deploy waits for
  the renumbering follow-up. The pull request check only sees main when it last ran, so re-run it after a rebase. The deploy
  job now reads the registry before building; a registry outage stops it, as it would stop the build anyway.
- Watch: staging's `.env` must hold the Telegram settings, or the puller only logs. bms-monitor.timer is still not installed
  on staging (a separate gap). A `Migration-Repair` line is for a repair the servers get by hand too; without that, the
  servers refuse the release just the same.

## Amendment 2027-01-01: a late registry is asked again, and a release that stops before the pointer is announced (issue #1822)

**Context.** On 31 Dec 2026 the job "Point staging" read the digest of the web image once, a few minutes after a good push. The
registry answered "not found", and the release ended there. The same job passed when it was run again. Nobody was told: the alerts
of decision 3 come from the staging host, and the host only sees a release once the pointer names it.

**Decision.**

6. **The digest reads share the step's 25 minutes with the signatures.** The step "Wait for the signatures" asks for the digest of
   the api, web and proxy images again every 20 seconds while the answer is a missing manifest or a network fault (a read
   that hangs is cut off after 60 seconds). No check is weaker: the pointer still moves only to the exact digests that a trusted
   key verified. A refused sign-in, for a digest or for a signature, fails at the first answer, and so does an answer to a digest read
   that nobody foresaw. **A signature is waited for to the end of the 25 minutes, whatever cosign says.** cosign v2.4.1 ends with 12 for a
   signature by another key, but also when the registry answered 429 or 404 for the content of a good one; and a first signature by a key
   that main no longer trusts may be followed two minutes later by the second signer's. Only when the time is over does the error say
   which it was: not signed, signed by no trusted key, or a signature that could not be read. Each question to cosign or the registry
   takes 60 seconds at most, and never more than what is left; the step has a limit of its own, 27 minutes, under the job's 30, so a hang
   fails the job and does not cancel it.
7. **A release that stops at "Point staging" is announced by the staging host**, with the same messages and rhythm as a failed
   release (`release_stopped_check` in `pull-staging.sh`, state in `state/run_alert`): PROBLEM once with a link to the run, STILL
   FAILING every six hours, RESOLVED when the release or a newer one gets through. The host asks GitHub's public API, without a token, how
   the last 20 Deploy runs of main ended, and looks once at each that ended since the last look (`state/run_checked`), so a stopped release is
   not hidden by a newer run that failed in its build. Runs of pull requests do not count: a fork may have a branch called main. It asks
   only when the pointer names nothing new, with 5 seconds a question, so it never holds up a release. The answer only
   decides whether a message is sent, never what is deployed.

**Not chosen.** A message sent by the workflow: the Telegram token would have to become a secret of a runner that must hold none
(ADR-040). A marker tag in the registry: the job could write it with the permission it has, but not while the registry is the fault.

**Consequences.**

- **Better:** a registry that is late by minutes no longer costs a release, and one that stops here is known within about ten minutes
  of the end of its run.
- **Worse:** an image that never arrives now fails after 25 minutes, not at once; an image signed by a wrong key fails after 25
  minutes, as before. The host depends on one more address, api.github.com;
  when it does not answer there is a log line and no message.
- **Watch for:** the API answers without a token only while the repository is public. If it becomes private these announcements stop,
  and the journal says "cannot read the Deploy runs". Only the job "Point staging" is covered: a run that fails earlier (a
  refused migration, a build) is still seen only on the Actions page. The host finds the job by the start of its name, "Point staging at", so
  rename both together. A stopped release that a newer one has already overtaken when the host looks is not announced: its commit is on
  staging with the newer one. With two stopped releases, STILL FAILING and RESOLVED speak of the one announced last. The announcement starts with the first release that deploys after this change, because the host's own copy
  of the script is replaced only then.
