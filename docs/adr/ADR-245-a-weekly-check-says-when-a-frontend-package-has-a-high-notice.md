# ADR-245: A weekly check says when a frontend package has a high notice

## Status: Accepted

Issue #1629. Builds the weekly half of NFR-SEC-06 for the frontend. Follows ADR-185 (one open issue, never one per run) and ADR-226
(no cache saved from `main`).

## Context

GitHub lists security notices for the packages in `frontend/package-lock.json`, but nobody was told of them: 31 were open, two of them
critical, the oldest since October. Nearly all are for packages we never named ourselves, brought in by the build and test tools.

## Decision

1. **`package-notices.yml` runs `npm audit` on the lock file every Monday at 06:00 UTC (09:00 in Kampala)**, on a GitHub-hosted runner. It installs nothing,
   runs no package's code and needs no secret.
2. **Only high and critical count.** A finding opens one issue labelled `security-notice` or updates the one that is open, and the
   run ends green: the issue is the signal, and a red run would only mail one person. A week with none closes it. The run is red only
   when nothing was checked: npm gave no answer, or counts notices the script cannot find in its list. It then touches no issue, so
   silence is never read as all clear.
3. **Nobody has to look on a fixed day.** The open issue is the reminder, taken like any other issue.
4. **A person makes the update** by the steps in `PROCESS.md` section 7.1, so that a new version is read before it is taken: in range
   first, at least two weeks old unless the notice is urgent, a new major version in a pull request of its own.

## Alternatives considered

- **A weekly Dependabot pull request.** It keeps versions fresh, but it brings dozens of indirect packages every week whether or not
  one has a notice, starts the full CI on our own runners each time, carries no `Closes #n` (so `linked-issue-guard` fails it), and
  says nothing about a notice whose fix is out of range. It can still be added later.
- **Reading GitHub's own list of notices from the workflow.** It needs access to the repository's security data. `npm audit` answers from
  the public advisories with none.
- **Failing every pull request on a finding.** A notice published overnight would stop work that has nothing to do with it.

## Consequences

- **Better:** a new high or critical notice is an issue within a week, with the package, the versions and the link.
- **Worse:** `npm audit` also counts notices that GitHub dismissed by itself as low risk for a test tool, so the two lists can differ.
- **Watch for:** medium and low notices open no issue; whoever makes an update takes those in the same pull request. GitHub stops
  schedules in a public repository after 60 days with no activity. Maven packages and the base images are not covered (chapter 10
  section 10.11).
