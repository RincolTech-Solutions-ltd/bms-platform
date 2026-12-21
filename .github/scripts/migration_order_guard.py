#!/usr/bin/env python3
"""
migration_order_guard: migrations only ever grow at the top (issue #1334).

Flyway runs with outOfOrder off and validates every release against what the server has applied. Three changes stop every
later release on a server that has the base's migrations:
  * a new migration whose version is not above the highest one there ("Detected resolved migration not applied to
    database"; V178 merged after V180 and V181 had reached staging on 18 Dec 2026 and stopped staging for 2.5 days);
  * an applied SQL migration whose content changed ("Migration checksum mismatch");
  * an applied migration deleted, renamed or moved to another version ("applied migration not resolved locally").

Run as:

    migration_order_guard.py <base> <head>

with two git revisions:
  * on a pull request: the base is main as it is now (fetched just before), the head the pull request's merge commit;
  * on a push to main: the commit before the push;
  * in the deploy workflow's first job: the commit the staging pointer names, the last release that went out
    (staging_revision.py). Every commit after a refused one is then refused too while it still carries the problem, and
    nothing is built or pointed at staging.

Only versioned migrations count: V<version>__<name>.sql under resources, V<version>__<Name>.java under src/main/java. The
repeatable (R__) and callback (afterMigrate__ ...) files have no version and may change. A versioned Java migration may be
edited (Flyway keeps no checksum for one), not deleted or renamed. Versions compare as Flyway's do, part by part: 1.10 is
above 1.9, and V099 is V99. Turning outOfOrder on is not the fix (it would let a migration run in a different order on each
server).

A planned repair (an applied migration changed on purpose, with the servers repaired by hand as docs/runbooks/deploy.md
says) is let through by a line in a commit message between the base and the head:

    Migration-Repair: V178__data_export_weekly_costs.sql

naming the file's name; only that file's change becomes a warning. A repair covers only an applied migration that was
edited, deleted or renamed (issue #1336): a new migration numbered at or below the highest one out is never let through,
whatever the trailer says, since no repair on a server can make Flyway run it; it is renumbered.
"""
import re
import subprocess
import sys

DIRECTORIES = ["backend/src/main/resources/db/migration", "backend/src/main/java/db/migration"]
VERSIONED = re.compile(r"^V(\d+(?:[._]\d+)*)__.+\.(sql|java)$")
REPAIR = re.compile(r"^Migration-Repair:\s*(\S+)\s*$", re.M)


def version(name: str):
    match = VERSIONED.match(name)
    if not match:
        return None
    parts = [int(part) for part in re.split(r"[._]", match.group(1))]
    while len(parts) > 1 and parts[-1] == 0:
        parts.pop()  # Flyway reads 1.0 as 1
    return tuple(parts)


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def migrations(revision: str) -> dict:
    """Path to (version, blob id), for every versioned migration at a revision."""
    found = {}
    for line in git("ls-tree", "-r", revision, "--", *DIRECTORIES).splitlines():
        meta, path = line.split("\t", 1)
        v = version(path.rsplit("/", 1)[-1])
        if v is not None:
            found[path] = (v, meta.split()[2])
    return found


def repairs(base: str, head: str) -> set:
    try:
        return set(REPAIR.findall(git("log", "--format=%B", f"{base}..{head}")))
    except subprocess.CalledProcessError:
        return set()


def shown(v) -> str:
    return ".".join(str(p) for p in v)


def name(path: str) -> str:
    return path.rsplit("/", 1)[-1]


def main(argv) -> int:
    if len(argv) != 3:
        print("usage: migration_order_guard.py <base revision> <head revision>")
        return 2
    base, head = migrations(argv[1]), migrations(argv[2])
    if not base:
        print(f"No migration at {argv[1]}; nothing to compare. Guard passes.")
        return 0
    allowed = repairs(argv[1], argv[2])
    highest = max(v for v, _ in base.values())
    base_versions = {v: path for path, (v, _) in base.items()}
    problems = []  # (path, message, repairable): only an applied migration changed can be repaired (issue #1336)

    for path, (v, blob) in sorted(base.items()):
        if path not in head:
            moved = [p for p, (hv, _) in head.items() if hv == v and p not in base]
            where = f" (it is now {moved[0]})" if moved else ""
            problems.append((path, f"applied migration {name(path)} was deleted, renamed or moved{where}. Restore it as it "
                                   "was: a server that applied it refuses every later release (applied migration not "
                                   "resolved locally).", True))
        elif head[path][1] != blob and path.endswith(".sql"):
            problems.append((path, f"applied migration {name(path)} was edited. Restore it as it was and put the change in "
                                   f"a new migration above V{shown(highest)}: a server that applied it refuses every later "
                                   "release (migration checksum mismatch).", True))

    for path, (v, _) in sorted(head.items(), key=lambda item: item[1][0]):
        if path in base or v > highest:
            continue
        if v in base_versions and base_versions[v] not in head:
            continue  # the rename of an applied migration, reported above
        if v in base_versions:
            problems.append((path, f"migration {name(path)} takes V{shown(v)}, which {name(base_versions[v])} already has. "
                                   f"Renumber it to V{highest[0] + 1} (and its ADR and comments).", False))
        else:
            problems.append((path, f"migration V{shown(v)} is not above V{shown(highest)}, the highest version already "
                                   f"out. Renumber it to V{highest[0] + 1} (and its ADR and comments) before it merges: "
                                   "Flyway runs with outOfOrder off, so a server that has the higher version never runs "
                                   "this one and refuses every later release.", False))

    failed = False
    for path, message, repairable in problems:
        if repairable and name(path) in allowed:
            print(f"::warning file={path}::{message} Let through by 'Migration-Repair: {name(path)}'.")
        elif name(path) in allowed:
            print(f"::error file={path}::{message} 'Migration-Repair: {name(path)}' does not apply: a repair covers an "
                  "applied migration edited, deleted or renamed, never a new one numbered too low.")
            failed = True
        else:
            print(f"::error file={path}::{message}")
            failed = True
    if failed:
        return 1
    added = sorted(v for path, (v, _) in head.items() if path not in base)
    if added:
        print(f"New migration(s) {', '.join('V' + shown(v) for v in added)} above V{shown(highest)}. Guard passes.")
    else:
        print(f"No new migration. The highest at the base is V{shown(highest)}. Guard passes.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
