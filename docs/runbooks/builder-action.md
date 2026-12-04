# Runbook: the builder GitHub Action

The workflow `.github/workflows/claude-build.yml` builds an issue, or applies review fixes, with
Claude Code, inside this repository. It does not depend on a Claude account or on a session
(issue #1002). The review and the merge stay with the normal review in `PROCESS.md`.

## Start a run

- Add the label `build` to an issue: it builds the issue on a branch `feat/<issue>-<slug>` and opens a pull request that closes it.
- Add the label `fix` to a pull request: it reads the latest REVIEW VERDICT comment, fixes the must-fix list and pushes to the same branch.
- Only a collaborator with write access can start a run; anyone else makes the run fail at the first step.
- Only a pull request from a branch of this repository works. A pull request from a fork stops at the third step with a plain error.
- One run per issue or pull request at a time; a second `build` or `fix` label waits for the first. Other labels (`bug`, and so on) never touch a waiting run, because the queue is kept by the job and not by the workflow.

## What the builder may read

The repository is public, so anyone can comment on an issue. Before the builder starts, a step copies
the issue or pull request text and its comments into a file outside the workspace, keeping only
what the owner, members and collaborators wrote (`author_association`). The builder is told to read
only that file. A comment from anyone else never reaches it.

## Turn it on (once)

1. Repository secret `ANTHROPIC_API_KEY`: an API key for the project that pays for builds.
2. Repository secret `BUILDER_TOKEN`: a fine-grained personal access token for this repository with Contents, Pull requests and Issues set to read and write. The default `GITHUB_TOKEN` is not used for the pull request because a pull request it opens does not start CI. The token is not kept in `.git/config` (`persist-credentials: false`); only the builder action holds it for its own pushes.
3. Create the labels `build` and `fix`.
4. **Protect `main` and the tags before the first run.** The token can write contents, so a prompt is not a safeguard:
   - A branch ruleset on `main` that requires a pull request and blocks direct pushes, with no bypass for the token's user.
   - A tag ruleset on `v*` that blocks creation, update and deletion, with no bypass for the token's user.
   As a second line, the last step of the workflow fails the run, with the new sha, if `main` moved or any tag changed during it. That step reports; the rulesets prevent.

Until both secrets exist a run stops at its second step with a plain error.

### Token expiry

A fine-grained token expires (at most one year, or the date chosen when it was made). Put the expiry
date in the calendar when it is created. The Dev Lead (Hillary Arinda) renews it and replaces the secret
`BUILDER_TOKEN` before that date. An expired token fails the run at the checkout with a 401, so a
failed run with that error means renew the token first.

## Limits and cost

- Runs on a GitHub hosted runner (`ubuntu-latest`); this repository is public, so Actions minutes are free.
- Job cap 330 minutes: GitHub ends a hosted job at 360 minutes, so 330 leaves the cap to our own message and keeps the post run check of `main` and the tags inside the limit. At most 300 turns. Model `claude-sonnet-5-5`.
- Cost is the API usage of the run: input tokens, cached input tokens and output tokens, each at the price on the Anthropic pricing page for the model. Read the real figure on the API console under the key's project, per day.
- Planning estimate, to replace with measured figures after the first five runs: a small fix (a few review items) takes 20 to 60 turns and about 2 to 6 million input tokens, most of them cached, and under 100 thousand output tokens. A whole issue takes 100 to 200 turns and about 10 to 30 million input tokens. Cost is those token counts times the price per million tokens of the model.
- Worst case: 300 turns, each re-reading a context of up to 200 thousand tokens, is 60 million input tokens plus the output. Work that out at the current price before raising `--max-turns`.

## Stop a run

The only way is **Cancel workflow** on the run in the Actions tab. Removing the label does nothing: the run was started by the label event and carries on, and a run waiting behind another still starts. A cancelled run can leave a pushed branch or an open pull request behind; look for both and close or delete them.

## What it never does

It never merges, never pushes to `main`, never tags and never prints a secret. The rulesets above stop a push to `main` and a tag; the shell it works in is limited to `git`, `gh`, `mvn`, `make`, `npm`, `npx`, `node` and `python3`, with `curl`, `wget`, `env` and `printenv` refused. The pull request it opens goes through CI and the review like any other.
