#!/usr/bin/env python3
"""Names the integration tests one backend CI shard runs (issue #1167, ADR-006 amendment of 16 Dec 2026).

The Backend check runs as four parallel shards. Each shard runs `mvn -B verify -Dit.test=<this script's output>`, so
Failsafe runs only that shard's integration tests. `-Dit.test` overrides the pom's Failsafe `<includes>` and
`<excludes>`, so the script applies them itself: it reads them from `backend/pom.xml` (Failsafe's defaults when the pom
sets none: `**/IT*.java`, `**/*IT.java`, `**/*ITCase.java`, minus `**/*$*`) and matches them against the files under
`backend/src/test/java`. It then leaves out abstract classes and the on-request integration tests, those switched off
at class level with `@Disabled` or `@EnabledIfSystemProperty` (ReportMemoryIT, ImportBigFileIT and the like, run by
their own jobs with the property set; no shard sets one). The rest is sorted by fully qualified name and the class at
position i goes to shard (i mod N) + 1. A new IT therefore lands in a shard by itself, and every IT runs in exactly one
shard. `OpenApiSnapshotIT`, which writes `openapi.generated.json` into the reports, always runs in shard 1, beside the
unit tests and the formatting check.

Each class is named twice, `FQN` and `FQN$*`, so its JUnit 5 `@Nested` classes (`Outer$Inner`) run too. `FQN*` is not
used: it would also pick up `FooITCase` beside `FooIT`.

Usage: it_shards.py --shard 2 [--shards 4] [--root backend/src/test/java] [--pom backend/pom.xml]
Prints one comma separated line of class patterns. Exits non-zero when the shard would be empty, so a broken search can
never turn a shard green by running nothing."""
import argparse
import pathlib
import re
import sys
import xml.etree.ElementTree as ET

HERE = pathlib.Path(__file__).resolve().parent
DEFAULT_ROOT = HERE.parents[1] / "backend" / "src" / "test" / "java"
DEFAULT_POM = HERE.parents[1] / "backend" / "pom.xml"

FAILSAFE_DEFAULT_INCLUDES = ("**/IT*.java", "**/*IT.java", "**/*ITCase.java")
FAILSAFE_DEFAULT_EXCLUDES = ("**/*$*",)
# Kept in shard 1: they write files the job keeps with the reports (the OpenAPI snapshot's generated contract).
PINNED_TO_FIRST = ("com.rincoltech.bms.OpenApiSnapshotIT",)
# A class switched off unless a system property is set (or switched off outright) is an on-request test.
ON_REQUEST = re.compile(r"@(?:org\.junit\.jupiter\.api\.(?:condition\.)?)?(?:Disabled|EnabledIfSystemProperty)\b")


def failsafe_patterns(pom: pathlib.Path) -> tuple[list[str], list[str]]:
    """The Failsafe `<includes>` and `<excludes>` of the pom's build plugins, or Failsafe's defaults."""
    root = ET.parse(pom).getroot()
    ns = {"m": root.tag[1:].split("}")[0]} if root.tag.startswith("{") else {"m": ""}
    p = "m:" if ns["m"] else ""
    includes, excludes = [], []
    for plugin in root.findall(f"./{p}build/{p}plugins/{p}plugin", ns):
        if plugin.findtext(f"{p}artifactId", default="", namespaces=ns).strip() != "maven-failsafe-plugin":
            continue
        for config in [plugin.find(f"{p}configuration", ns)] + plugin.findall(f".//{p}execution/{p}configuration", ns):
            if config is None:
                continue
            includes += [e.text.strip() for e in config.findall(f"{p}includes/{p}include", ns) if e.text]
            excludes += [e.text.strip() for e in config.findall(f"{p}excludes/{p}exclude", ns) if e.text]
    for pattern in includes + excludes:
        if pattern.startswith("%regex[") or pattern.startswith("%ant["):
            sys.exit(f"it_shards.py cannot apply the Failsafe pattern {pattern!r} from {pom}; teach it, or use a plain glob")
    return includes or list(FAILSAFE_DEFAULT_INCLUDES), excludes + list(FAILSAFE_DEFAULT_EXCLUDES)


def _glob_regex(pattern: str) -> re.Pattern:
    """An Ant style Failsafe pattern as a regex over a source path relative to the test root, extension dropped."""
    pattern = re.sub(r"\.(java|class)$", "", pattern.replace("\\", "/"))
    if "/" not in pattern:
        pattern = "**/" + pattern
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif pattern.startswith("**", i):
            out, i = out + ".*", i + 2
        elif pattern[i] == "*":
            out, i = out + "[^/]*", i + 1
        elif pattern[i] == "?":
            out, i = out + "[^/]", i + 1
        else:
            out, i = out + re.escape(pattern[i]), i + 1
    return re.compile(f"^{out}$")


def _without_comments(source: str) -> str:
    return re.sub(r"//[^\n]*", "", re.sub(r"/\*.*?\*/", "", source, flags=re.DOTALL))


def integration_tests(root: pathlib.Path, pom: pathlib.Path) -> list[str]:
    includes, excludes = failsafe_patterns(pom)
    inc = [_glob_regex(x) for x in includes]
    exc = [_glob_regex(x) for x in excludes]
    found = []
    for path in root.rglob("*.java"):
        rel = path.relative_to(root).with_suffix("").as_posix()
        if not any(r.match(rel) for r in inc) or any(r.match(rel) for r in exc):
            continue
        name = path.stem
        source = _without_comments(path.read_text(encoding="utf-8"))
        declaration = re.search(rf"\bclass\s+{re.escape(name)}\b", source)
        if declaration is None:
            continue  # an interface, enum or record of that name: nothing for Failsafe to run
        header = source[: declaration.start()]
        if re.search(r"\babstract\b[^;{}]*$", header) or ON_REQUEST.search(header):
            continue
        found.append(rel.replace("/", "."))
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
    parser.add_argument("--pom", type=pathlib.Path, default=DEFAULT_POM)
    args = parser.parse_args()
    if args.shards < 1 or not 1 <= args.shard <= args.shards:
        sys.exit(f"--shard must be between 1 and --shards ({args.shards}), got {args.shard}")
    mine = shard(integration_tests(args.root, args.pom), args.shard, args.shards)
    if not mine:
        sys.exit(f"shard {args.shard} of {args.shards} has no integration tests under {args.root}")
    print(",".join(f"{c},{c}$*" for c in mine))


if __name__ == "__main__":
    main()
