#!/usr/bin/env python3
"""Keep one GitHub issue open while a frontend package has a high or critical security notice (ADR-245, issue #1629).

Reads `npm audit` of frontend/package-lock.json (nothing is installed) and opens, updates or closes the issue labelled
security-notice. A finding ends green, because the issue is the signal. The run is red only when nothing was checked: npm gave no
answer, or an answer this script cannot read. It then touches no issue, so silence is never taken for all clear."""
import datetime
import json
import os
import subprocess
import sys

LABEL = "security-notice"
SERIOUS = ("critical", "high")


class NotChecked(Exception):
    """npm's answer says nothing we can rely on."""


def findings(audit):
    """The high and critical notices of an `npm audit --json` answer, each once: (package, severity, range, link)."""
    try:
        totals = audit["metadata"]["vulnerabilities"]
        serious = totals["high"] + totals["critical"]
        # A `via` that is a plain name points at another package of the list, which carries the notice itself.
        notices = [via for package in audit["vulnerabilities"].values() for via in package["via"] if isinstance(via, dict)]
        found = {n["url"]: (n["name"], n["severity"], n["range"], n["url"]) for n in notices if n["severity"] in SERIOUS}
    except (KeyError, TypeError, AttributeError) as e:
        raise NotChecked(f"npm audit gave no answer this script can read ({type(e).__name__})") from e
    if serious > 0 and not found:
        raise NotChecked(f"npm audit counts {serious} high or critical but this script finds none of them: its format has changed")
    return sorted(found.values(), key=lambda n: (SERIOUS.index(n[1]), n[0], n[3]))


def body(found, run):
    # Only names, ranges and links: the text of a notice is somebody else's.
    rows = "\n".join(f"| `{name}` | {severity} | `{versions}` | {url} |" for name, severity, versions, url in found)
    return f"""`npm audit` finds these high or critical notices in `frontend/package-lock.json`.

| Package | Severity | Versions with the fault | Notice |
|---|---|---|---|
{rows}

Run: {run}. What to do: PROCESS.md section 7.1. Each Monday updates this issue, and a week with none closes it.
"""


def gh(*args, stdin=None):
    return subprocess.run(["gh", *args], check=True, text=True, input=stdin, stdout=subprocess.PIPE).stdout.strip()


def main():
    repo = os.environ["REPO"]
    run = f"{os.environ['GITHUB_SERVER_URL']}/{repo}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
    # npm audit also exits 1 when it finds something, so it is judged by what it wrote.
    answer = subprocess.run(["npm", "audit", "--package-lock-only", "--json"], cwd="frontend", text=True, stdout=subprocess.PIPE).stdout
    try:
        found = findings(json.loads(answer))
    except (NotChecked, ValueError) as e:
        print(f"::error::Nothing was checked and no issue was touched. {e}")
        return 1
    number = gh("issue", "list", "--repo", repo, "--label", LABEL, "--state", "open", "--json", "number", "--jq", ".[0].number // empty")
    if not found:
        print("No high or critical notice.")
        if number:
            gh("issue", "close", number, "--repo", repo, "--comment", f"No high or critical notice is left: {run}")
        return 0
    text = body(found, run)
    if number:
        gh("issue", "edit", number, "--repo", repo, "--body-file", "-", stdin=text)
        today = datetime.datetime.now(datetime.timezone.utc).date()
        gh("issue", "comment", number, "--repo", repo, "--body", f"Still open on {today}, the list above is up to date: {run}")
    else:
        gh("label", "create", LABEL, "--repo", repo, "--force", "--color", "B60205", "--description", "A package has a high or critical notice (ADR-245)")
        gh("issue", "create", "--repo", repo, "--title", "Frontend packages have high or critical security notices", "--label", LABEL, "--body-file", "-", stdin=text)
    print(text)
    print(f"::warning::{len(found)} high or critical notices; see the issue labelled {LABEL}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
