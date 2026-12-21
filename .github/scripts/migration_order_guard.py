#!/usr/bin/env python3
"""
migration_order_guard: a new migration's version must be above every version already on main (issue #1334).

Flyway runs with outOfOrder off. A migration whose version is below one a server has already applied never runs there, and
Flyway's validate then refuses every later release ("Detected resolved migration not applied to database"). On 18 Dec 2026
V178 merged after V180 and V181 had reached staging, and every staging deploy stopped for 2.5 days.

So a migration a change adds (a file name the base does not have) must have a version above the highest version the base has.
Run as:

    migration_order_guard.py <base> <head>

with two git revisions:
  * on a pull request: the base is main as it is now (fetched just before), the head the pull request's commit. A pull request
    that passed can still go stale if another migration merges first, so the push to main checks again:
  * on a push to main and in the deploy workflow's first job: the base is the commit before (HEAD^1), the head HEAD. A failure
    there stops the build, so the staging pointer never moves to a commit whose migration a server could not run.

Only versioned migrations count (V<version>__<name>.sql under resources, V<version>__<Name>.java under src/main/java); the
repeatable (R__) and callback (afterMigrate__ ...) files have no version. A version is compared as Flyway does, part by part:
1.10 is above 1.9. Turning outOfOrder on is not the fix (it would let a migration run in a different order on each server).
"""
import re
import subprocess
import sys

DIRECTORIES = ["backend/src/main/resources/db/migration", "backend/src/main/java/db/migration"]
VERSIONED = re.compile(r"^V(\d+(?:[._]\d+)*)__.+\.(sql|java)$")


def version(name: str):
    match = VERSIONED.match(name)
    if not match:
        return None
    return tuple(int(part) for part in re.split(r"[._]", match.group(1)))


def migrations(revision: str) -> dict:
    """File name to version, for every versioned migration at a revision."""
    out = subprocess.run(
        ["git", "ls-tree", "-r", "--name-only", revision, "--", *DIRECTORIES],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    found = {}
    for path in out.splitlines():
        name = path.rsplit("/", 1)[-1]
        v = version(name)
        if v is not None:
            found[path] = v
    return found


def shown(v) -> str:
    return ".".join(str(p) for p in v)


def main(argv) -> int:
    if len(argv) != 3:
        print("usage: migration_order_guard.py <base revision> <head revision>")
        return 2
    base, head = migrations(argv[1]), migrations(argv[2])
    if not base:
        print(f"No migration at {argv[1]}; nothing to compare. Guard passes.")
        return 0
    highest = max(base.values())
    added = {path: v for path, v in head.items() if path not in base}
    late = sorted((v, path) for path, v in added.items() if v <= highest)
    if not added:
        print(f"No new migration. The highest on the base is V{shown(highest)}. Guard passes.")
        return 0
    if not late:
        print(f"New migration(s) {', '.join('V' + shown(v) for v in sorted(added.values()))} above V{shown(highest)}. "
              "Guard passes.")
        return 0
    for v, path in late:
        print(f"::error file={path}::migration V{shown(v)} is not above V{shown(highest)}, the highest version on main. "
              f"Renumber it to V{highest[0] + 1} (and its ADR and comments) before it merges: Flyway runs with outOfOrder "
              "off, so a server that has applied the higher version never runs this one and refuses every later release.")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
