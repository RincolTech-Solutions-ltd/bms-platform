#!/usr/bin/env python3
"""Names the integration tests one backend CI shard runs (issue #1167, ADR-006 amendment of 16 Dec 2026).

The Backend check runs as four parallel shards. Each shard runs `mvn -B verify -Dit.test=<this script's output>`, so
Failsafe runs only that shard's integration tests. The script finds every integration test class the way Failsafe's
default includes do (`IT*.java`, `*IT.java`, `*ITCase.java` under `backend/src/test/java`, abstract classes left
out), sorts them by fully qualified name and gives the class at position i to shard (i mod N) + 1. A new IT therefore
lands in a shard by itself, and every IT runs in exactly one shard. `OpenApiSnapshotIT`, which writes
`openapi.generated.json` into the reports, always runs in shard 1, beside the unit tests and the formatting check.

Usage: it_shards.py --shard 2 [--shards 4] [--root backend/src/test/java]
Prints one comma separated line of class names. Exits non-zero when the shard would be empty, so a broken search can
never turn a shard green by running nothing."""
import argparse
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
DEFAULT_ROOT = HERE.parents[1] / "backend" / "src" / "test" / "java"

# Failsafe's default includes.
IT_NAME = re.compile(r"^(IT\w*|\w*IT|\w*ITCase)\.java$")
# Kept in shard 1: they write files the job keeps with the reports (the OpenAPI snapshot's generated contract).
PINNED_TO_FIRST = ("com.rincoltech.bms.OpenApiSnapshotIT",)


def integration_tests(root: pathlib.Path) -> list[str]:
    found = []
    for path in root.rglob("*.java"):
        if not IT_NAME.match(path.name):
            continue
        name = path.stem
        if re.search(rf"\babstract\s+(\w+\s+)*class\s+{re.escape(name)}\b", path.read_text(encoding="utf-8")):
            continue
        found.append(".".join(path.relative_to(root).with_suffix("").parts))
    return sorted(found)


def shard(classes: list[str], index: int, total: int) -> list[str]:
    pinned = [c for c in classes if c in PINNED_TO_FIRST]
    rest = [c for c in classes if c not in PINNED_TO_FIRST]
    mine = [c for i, c in enumerate(rest) if i % total == index - 1]
    return (pinned + mine) if index == 1 else mine


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--shard", type=int, required=True)
    parser.add_argument("--shards", type=int, default=4)
    parser.add_argument("--root", type=pathlib.Path, default=DEFAULT_ROOT)
    args = parser.parse_args()
    if args.shards < 1 or not 1 <= args.shard <= args.shards:
        sys.exit(f"--shard must be between 1 and --shards ({args.shards}), got {args.shard}")
    mine = shard(integration_tests(args.root), args.shard, args.shards)
    if not mine:
        sys.exit(f"shard {args.shard} of {args.shards} has no integration tests under {args.root}")
    print(",".join(mine))


if __name__ == "__main__":
    main()
