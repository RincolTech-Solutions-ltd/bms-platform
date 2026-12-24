#!/usr/bin/env python3
"""
client_name_guard: no file of this public repository may name a client or a client's staff (ADR-224).

The names are never in the repository: a list here would publish exactly what it protects. They come from the environment variable
CLIENT_NAME_PATTERNS, which the workflow fills from the Actions secret of that name: one Python regular expression per line, blank
lines and lines starting with # ignored. A pattern matches in any case, unless it says otherwise with (?-i:...), which a name that
is also an ordinary word or first name needs.

Every tracked text file is read whole, so a pattern with \\s+ also finds a name wrapped over two lines, and every tracked path is
matched too, those of binary files included. What a picture shows is not read.

The log of a public repository is public, so a finding is a file and a line and nothing else: never the text found, never the
pattern. In a path that itself holds a name, the name is shown as ***.

With no list it fails, so a secret that was deleted or emptied is noticed. Only a pull request from a fork or by Dependabot, which
GitHub gives no secret, passes with a notice that nothing was checked; the run on main after the merge has the list. A line that is
not a usable expression fails, named by its line number only.
"""
import os
import re
import subprocess
import sys
import warnings

# The only files that may hold a name: migrations a server has applied. Flyway checks their checksum, so an edit would stop every
# server from starting (ADR-206). Nothing is ever added here for a new file: a new migration names no client.
APPLIED_MIGRATIONS = frozenset(
    "backend/src/main/resources/db/migration/" + name
    for name in (
        "V75__operator_businesses_and_price_book.sql",
        "V88__referrals_and_commissions.sql",
        "V158__retail_minimum_profit_bands.sql",
        "V159__retail_no_typed_reasons_by_default.sql",
    )
)

# Ordinary text that names nobody: a pattern that matches it (a bare \b, .*, an empty alternative) would flag every file.
HARMLESS = "The shop sold 24 pieces of soap_bar-2 today, paid by MoMo.\n"

# Files with a NUL byte that hold no text to read. Any other file with one is reported, since its text was not checked.
BINARY = frozenset("gif gz ico jar jpeg jpg mp3 mp4 otf pdf png ttf wav webm webp woff woff2 xlsx zip".split())


def compiled(text: str) -> tuple[list[re.Pattern], list[int]]:
    """The patterns, and the line numbers that are no usable pattern (not valid, or matching harmless text)."""
    patterns, bad = [], []
    for number, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        try:
            pattern = re.compile(line, re.IGNORECASE | re.MULTILINE)
        except (re.error, OverflowError, RecursionError):
            bad.append(number)
            continue
        if pattern.search("") or pattern.search(HARMLESS):
            bad.append(number)
        else:
            patterns.append(pattern)
    return patterns, bad


def tracked() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], capture_output=True, check=True).stdout
    return sorted(os.fsdecode(name) for name in out.split(b"\0") if name)


def lines_with_a_name(path: str, patterns: list[re.Pattern]) -> "list[int] | None":
    """The lines that hold a name, or None for a file with a NUL byte, which is not read."""
    if os.path.islink(path):
        text = os.readlink(path)
    elif os.path.isfile(path):
        with open(path, "rb") as file:
            data = file.read()
        if b"\0" in data:
            return None
        text = data.decode("utf-8", errors="replace")
    else:
        return []  # a submodule, or deleted in the working tree
    return sorted({text.count("\n", 0, m.start()) + 1 for p in patterns for m in p.finditer(text)})


def masked(path: str, patterns: list[re.Pattern]) -> str:
    """The path with each name as ***. Every pattern reads the path as it is: one that ran on a path already masked would miss a name
    that stood beside another, or that it knows by its neighbours, and print it."""
    spans = sorted(m.span() for p in patterns for m in p.finditer(path))
    if any(start == end for start, end in spans):
        return "***"  # a pattern of look-arounds only does not say where the name ends
    shown, done = "", 0
    for start, end in spans:
        if start > done or not done:
            shown += path[done:start] + "***"
        done = max(done, end)
    return shown + path[done:]


def escaped(text: str) -> str:
    """A workflow command ends at a line break, and its properties at a comma or a colon."""
    for char, code in (("%", "%25"), ("\r", "%0D"), ("\n", "%0A"), (":", "%3A"), (",", "%2C")):
        text = text.replace(char, code)
    return text


def without_the_secret_by_design() -> bool:
    """True for the runs GitHub gives no secret: a pull request from a fork, and one by Dependabot."""
    if os.environ.get("GITHUB_EVENT_NAME") != "pull_request":
        return False
    head = os.environ.get("HEAD_REPO", "")
    return bool(head) and head != os.environ.get("GITHUB_REPOSITORY") or os.environ.get("GITHUB_ACTOR") == "dependabot[bot]"


def main() -> int:
    warnings.simplefilter("ignore")  # a warning about a pattern may quote it
    patterns, bad = compiled(os.environ.get("CLIENT_NAME_PATTERNS", ""))
    if bad:
        print(f"::error::CLIENT_NAME_PATTERNS: line {', '.join(map(str, bad))} is not a usable regular expression "
              "(not valid, or it matches ordinary text). The line itself is not shown.")
        return 1
    if not patterns:
        if without_the_secret_by_design():
            print("::notice title=Client name guard did not check::A pull request from a fork or by Dependabot gets no secret, so no "
                  "file was checked for client names. The run on main after the merge checks them.")
            return 0
        print("::error::CLIENT_NAME_PATTERNS is empty or not set, so no file was checked for client names. The maintainer sets the "
              "secret from the list kept outside the repository (docs/sdd/10-cicd-pipeline.md, client-name-guard).")
        return 1
    findings = 0
    files = tracked()
    for path in files:
        if path in APPLIED_MIGRATIONS:
            continue
        shown = masked(path, patterns)
        if shown != path:
            findings += 1
            print(f"::error::{escaped(shown)}: the path names a client or a client's staff (shown as ***).")
        lines = lines_with_a_name(path, patterns)
        if lines is None:
            if path.rpartition(".")[2].lower() not in BINARY:
                print(f"::warning::{escaped(shown)} holds a NUL byte and is not a known binary type, so its text was not checked.")
            continue
        for line in lines:
            findings += 1
            print(f"::error file={escaped(shown)},line={line}::{escaped(shown)}:{line} names a client or a client's staff. Say what "
                  "they are instead (a pilot shop, a pilot lender, the owner), or use an invented name (AGENTS.md, Content boundary).")
    if findings:
        print(f"{findings} place(s) name a client. A commit is permanent: rewrite the branch's commit, do not add one on top.")
        return 1
    print(f"No client name in {len(files)} tracked files. Guard passes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
