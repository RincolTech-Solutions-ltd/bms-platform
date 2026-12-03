# Runbook: the builder GitHub Action

The workflow `.github/workflows/claude-build.yml` builds an issue, or applies review fixes, with
Claude Code, inside this repository. It does not depend on a Claude account or on a session
(issue #1002). The review and the merge stay with the normal review in `PROCESS.md`.

## Start a run

- Add the label `build` to an issue: it builds the issue on a branch `feat/<issue>-<slug>` and opens a pull request that closes it.
- Add the label `fix` to a pull request: it reads the latest REVIEW VERDICT comment, fixes the must-fix list and pushes to the same branch.
- Only a collaborator with write access can start a run; anyone else makes the run fail at the first step.
- One run per issue or pull request at a time; a second label waits for the first.

## Turn it on (once)

1. Repository secret `ANTHROPIC_API_KEY`: an API key for the project that pays for builds.
2. Repository secret `BUILDER_TOKEN`: a fine-grained personal access token for this repository with Contents, Pull requests and Issues set to read and write. The default `GITHUB_TOKEN` is not used for the pull request because a pull request it opens does not start CI.
3. Create the labels `build` and `fix`.

Until both secrets exist a run stops at its second step with a plain error.

## Limits and cost

- Runs on a GitHub hosted runner (`ubuntu-latest`); this repository is public, so Actions minutes are free.
- Job cap 330 minutes, at most 300 turns, model `claude-sonnet-5-5`.
- Cost is the API usage of the run; read it on the API console under the key's project, per day.

## Stop a run

Cancel the run in the Actions tab, or remove the label before it starts. The branch it pushed stays and can be deleted.

## What it never does

It never merges, never pushes to `main`, never tags, never prints a secret. The pull request it opens goes through CI and the review like any other.
