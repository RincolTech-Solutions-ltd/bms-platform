# Runbook: the builder GitHub Action

The workflow `.github/workflows/claude-build.yml` builds an issue, or applies review fixes, with
Claude Code, inside this repository. It does not depend on a Claude account or on a session
(issue #1002). The review and the merge stay with the normal review in `PROCESS.md`.

## Start a run

- Add the label `build` to an issue: it builds the issue on a branch `feat/<issue>-<slug>` and opens a pull request that closes it.
- Add the label `fix` to a pull request: it reads the latest REVIEW VERDICT comment, fixes the must-fix list and pushes to the same branch.
- Only a collaborator with write access can start a run; anyone else makes the run fail at the first step.
- Only a pull request from a branch of this repository works. A pull request from a fork stops at the third step with a plain error.
- One run per issue or pull request at a time. GitHub keeps only one waiting run per group, so a second `build` or `fix` label waits for the first, and a third cancels the waiting second. Other labels (`bug`, and so on) never touch a waiting run, because the queue is kept by the job and not by the workflow.
- To run again, remove the label and add it again; adding a label that is already on does nothing.

## What the builder may read

The repository is public, so anyone can comment on an issue. Before the builder starts, a step copies
the issue or pull request text, its comments and, for a `fix`, its reviews into a file outside the
workspace. It keeps only what a person with write access (admin, maintain or write, asked of the
collaborators API for each author) wrote, so an organisation member with no role on the repository, or a
read-only collaborator, is left out. The REVIEW VERDICT is found whether it is posted as a comment or as a
review. The review script (`api_review_post.sh`) posts the verdict through `gh` as the repository
owner's own GitHub user, who has admin permission, so it passes the check above. To accept an author that
has no collaborator permission, such as `github-actions[bot]` or a review App (`<app>[bot]`), list the login
in the repository variable `VERDICT_AUTHORS` (Settings, Secrets and variables, Actions, Variables), comma
separated and not case sensitive, for example `owner-login,review-app[bot]`. Set it to the login that posts
verdicts and to any review App. A listed login is read as fully as a writer, so list only accounts you
control. A verdict from any other author is ignored, silently: the fix then finds no verdict, so check
that the variable matches the login on the comment when a `fix` run finds nothing to do.
The builder is told to read only that file, and `gh` is limited (see below) so it cannot fetch other text.

## Turn it on (once)

1. Repository secret `ANTHROPIC_API_KEY`: an API key for the project that pays for builds.
2. Repository secret `BUILDER_TOKEN`, and repository variable `BUILDER_LOGIN` set to the login that owns it (for example `bms-builder`). A run is refused if `BUILDER_LOGIN` is unset or if the person who added the label is that login, so the builder cannot label its own pull request `fix` and start a chain of paid runs. The token is a fine-grained personal access token with Contents, Pull requests and Issues set to read and write, and **not** the Workflows permission (with it the builder could rewrite the guards in `.github/workflows` on its own pull request). A fine-grained token can only select repositories owned by its owner or by an organisation the owner belongs to, so this needs an **organisation-owned repository with the machine user as a member** (with write access); a machine user that is only an outside collaborator on a user-owned repository cannot select it. If the repository is user-owned, use a GitHub App instead: create an App with the same three permissions (and no Workflows permission), install it on this repository, mint an installation token at the start of the job (for example with `actions/create-github-app-token`, pinned to a SHA) and use it in place of `BUILDER_TOKEN`; set `BUILDER_LOGIN` to `<app>[bot]`. Do not use a token owned by the person who approves pull requests, because the pull request's author cannot approve it. Use a machine user, not a person: the pull request's author cannot approve it, so a token owned by the one who must approve pull requests would block every builder pull request. The default `GITHUB_TOKEN` is not used for the pull request because a pull request it opens does not start CI. The token is not kept in `.git/config` (`persist-credentials: false`); only the builder action holds it for its own pushes.
3. Create the labels `build` and `fix`.
4. **Protect `main` and the tags before the first run.** The token can write contents, so a prompt is not a safeguard:
   - A branch ruleset on `main` that requires a pull request with at least one approving review from someone other than the author and the passing status checks, and blocks direct pushes, with no bypass for the token's user. Requiring only a pull request is not enough: the builder could open one and merge it.
   - A tag ruleset on `v*` that blocks creation, update and deletion, with no bypass for the token's user.
   As a second line, the last step of the workflow fails the run if a tag changed during it, or if a commit on `main` made by `BUILDER_LOGIN` has no merged pull request. `main` moving on its own (the review loop merging approved pull requests during a long run) is normal and does not fail the run. That step reports; the rulesets prevent.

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
- In money, as of 2026-12-04, **assuming** 3 dollars per million uncached input tokens, 0.30 per million cached input tokens and 15 per million output tokens (check the pricing page; the figures here are an assumption, not a quote): a small fix is about 1 to 5 dollars, a whole issue about 5 to 20 dollars, and the 300 turn worst case about 30 to 50 dollars. Replace these with the console's figures after the first five runs.

## Stop a run

The only way is **Cancel workflow** on the run in the Actions tab. Removing the label does nothing: the run was started by the label event and carries on, and a run waiting behind another still starts. A cancelled run can leave a pushed branch or an open pull request behind; look for both and close or delete them.

## What it never does

It never merges, never pushes to `main`, never tags and never prints a secret. The rulesets above stop a push to `main` and a tag. The real boundaries are the rulesets and that the builder reads only the words of people with write access. The shell list is not a boundary: `gh` is limited to `pr create`, `pr edit`, `pr comment`, `issue comment`, `pr checks` and `run view` (no `gh api`, no merge, no release, no reading comments), but `git`, `mvn`, `make`, `npm`, `npx`, `node` and `python3` run arbitrary code, and the builder action configures git credentials for its own pushes, so a run is trusted with `BUILDER_TOKEN` and the API key. The refused `curl`, `wget`, `env` and `printenv` only stop honest mistakes. A label the builder adds is refused at the first step of the run it would start, and `gh pr edit` with `--add-label` or `--remove-label` is denied in the tool rules, but only the first is a boundary. The post run check records `main` and the tags as step outputs, so the builder cannot edit what it is compared with. Known paths for text from non-writers: `git fetch` of `refs/pull/*/head` from fork pull requests and `gh run view --log` on fork CI runs both reach text written by anyone. The pull request it opens goes through CI and the review like any other.

Still open: `anthropics/claude-code-action@v1` is a moving tag and the action holds both secrets. Pin it to a full commit SHA (look it up with `gh api repos/anthropics/claude-code-action/git/ref/tags/v1`, and keep `# v1` beside it) when the workflow is next touched with network access; the SHA was not looked up in this change. The versions `actions/checkout@v7`, `actions/setup-java@v6` and `actions/setup-node@v7` are the ones `ci.yml` uses.
