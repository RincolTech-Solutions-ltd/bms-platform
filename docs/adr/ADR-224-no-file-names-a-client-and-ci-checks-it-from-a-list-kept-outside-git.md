# ADR-224: No file names a client, and CI checks it from a list kept outside git

## Status: Accepted

Issue #1479. Makes the content boundary of `AGENTS.md` a check. Builds on ADR-005 (guards as their own workflows), ADR-018 finding
H1 (the shared self-hosted runner never holds a secret) and ADR-206 (an applied migration is never edited).

## Context

The repository is public. `AGENTS.md` always said that no client and no client's staff is named in it, but only a reviewer's eye
held that, and names came in with the records of what a pilot shop's owner had asked for: decision records, the requirements, the
screen notes, comments and a few tests. One test held a readable list of the names it looked for, which published them. Another
(`frontend/src/app/client-names.test.ts`) looks for one shop name, in `frontend/src`, `frontend/layout` and `docs` only.

## Decision

1. **The current files name no client.** They say what the person or business is: the pilot shop, the pilot lender, the owner. A name
   in a test is invented.
2. **`client-name-guard` checks every tracked file**, on each pull request and each push to main
   (`.github/scripts/client_name_guard.py`): the text of every text file, read whole so that a name wrapped over two lines is found,
   and the path of every file.
3. **The list is the Actions secret `CLIENT_NAME_PATTERNS`**, one regular expression per line, in any case unless the line says
   otherwise. The maintainer keeps the source of it outside the repository and adds a line when a client signs up.
4. **The log says a file and a line, never the text or the pattern**, because the log of a public repository is public. A name in a
   path is shown as `***`, and a line of the list that is not a valid expression is told by its number.
5. **With no list it fails**, on main, by hand and on a pull request of this repository, so a secret that was deleted or emptied is
   noticed. Only a pull request from a fork or by Dependabot, which GitHub gives no secret, passes with a notice that nothing was
   checked; the run on main after the merge has the list. `pull_request_target`, which would hand the secret to a fork's code, is not used.
6. **It runs on a GitHub-hosted runner**, whatever `CI_RUNS_ON` says, because it holds a secret.
7. **The only exceptions are four applied migrations**: `V75`, `V88`, `V158` and `V159`. Flyway checks their checksum, so an edit
   would stop every server from starting. They are listed in the script by their full path, and a test refuses an exception that is
   not a versioned migration. `V158` also keeps the amounts it seeded, for the same reason: an applied migration cannot change. A test
   that needs a value from one of them reads it from the file.

## Alternatives considered

- **A list of hashes in the repository.** Nothing to set up, and it works for a fork, but a short name is found from its hash by trying
  names, and a hash cannot say "this first name only with a capital letter".
- **A list in the repository.** It would publish what it protects.
- **Editing the migrations and repairing the checksum on each server.** A risk to live data for a comment and a slug.
- **A check on the maintainer's machine only.** It does not see a teammate's or an agent's pull request.

## Consequences

- Better: a name fails the pull request, before the merge puts it on main for good.
- Worse: a contributor who trips it sees where but not what, and asks the maintainer if the line does not make it plain. A common first
  name on the list also refuses an invented person of that name: choose another.
- Watch for: a name that was pushed is public from that moment, even when the guard then fails, so rewrite the branch's commit rather
  than adding one on top. The guard does not read what a picture shows, a commit message, or the text of an issue or a pull request.
  The older test stays until the guard has run on main; then it can go. A file with a NUL byte that is not a known binary type is
  told in a warning, since its text was not read.
- Accepted risk: a pull request of this repository runs its own copy of the workflow and the script with the secret, so a person who
  can push a branch could make a run print the list. Running the script from the base commit would not close that, because the
  workflow file comes from the pull request too. Only the team can push a branch, and the `claude-build` builder, which a member of
  the team starts; a fork never gets the secret.
