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

With no list (a pull request from a fork gets no secret, and neither does Dependabot) it says so and passes; the run on main after
the merge has the list. A line that is not a valid expression fails, named by its line number only.
"""
import os
import re
import subprocess
import sys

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


def compiled(text: str) -> tuple[list[re.Pattern], list[int]]:
    """The patterns, and the line numbers that are no usable pattern (not valid, or matching the empty text, so every line)."""
    patterns, bad = [], []
    for number, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        try:
            pattern = re.compile(line, re.IGNORECASE | re.MULTILINE)
        except re.error:
            bad.append(number)
            continue
        if pattern.search(""):
            bad.append(number)
        else:
            patterns.append(pattern)
    return patterns, bad


def tracked() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], capture_output=True, check=True).stdout
    return sorted(os.fsdecode(name) for name in out.split(b"\0") if name)


def lines_with_a_name(path: str, patterns: list[re.Pattern]) -> list[int]:
    if os.path.islink(path):
        text = os.readlink(path)
    elif os.path.isfile(path):
        with open(path, "rb") as file:
            data = file.read()
        if b"\0" in data:
            return []  # binary
        text = data.decode("utf-8", errors="replace")
    else:
        return []  # a submodule, or deleted in the working tree
    return sorted({text.count("\n", 0, m.start()) + 1 for p in patterns for m in p.finditer(text)})


def masked(path: str, patterns: list[re.Pattern]) -> str:
    for pattern in patterns:
        path = pattern.sub("***", path)
    return path


def escaped(text: str) -> str:
    """A workflow command ends at a line break, and its properties at a comma or a colon."""
    for char, code in (("%", "%25"), ("\r", "%0D"), ("\n", "%0A"), (":", "%3A"), (",", "%2C")):
        text = text.replace(char, code)
    return text


def main() -> int:
    patterns, bad = compiled(os.environ.get("CLIENT_NAME_PATTERNS", ""))
    if bad:
        print(f"::error::CLIENT_NAME_PATTERNS: line {', '.join(map(str, bad))} is not a usable regular expression "
              "(not valid, or it matches the empty text). The line itself is not shown.")
        return 1
    if not patterns:
        print("::notice title=Client name guard did not check::CLIENT_NAME_PATTERNS is empty here (a pull request from a fork, or "
              "the secret is not set), so no file was checked for client names. The run on main checks them once the secret is set.")
        return 0
    findings = 0
    files = tracked()
    for path in files:
        if path in APPLIED_MIGRATIONS:
            continue
        shown = masked(path, patterns)
        if shown != path:
            findings += 1
            print(f"::error::{escaped(shown)}: the path names a client or a client's staff (shown as ***).")
        for line in lines_with_a_name(path, patterns):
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
