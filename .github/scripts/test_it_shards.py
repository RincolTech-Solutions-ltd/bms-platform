#!/usr/bin/env python3
"""Tests of it_shards.py: it runs against a scratch test source tree and pom, as Failsafe would see them. Every
integration test runs in exactly one shard, the split is the same on every run, a new IT lands in a shard by itself,
the pom's Failsafe includes and excludes are applied (`-Dit.test` would otherwise override them), on-request ITs never
land in a shard, each class is named with its `@Nested` classes, the OpenAPI snapshot stays in shard 1, and an empty
shard fails instead of passing by running nothing. The real tree tests work out what to expect without the script."""
import fnmatch
import pathlib
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

HERE = pathlib.Path(__file__).resolve().parent
SCRIPT = HERE / "it_shards.py"
REPO_TESTS = HERE.parents[1] / "backend" / "src" / "test" / "java"
REPO_POM = HERE.parents[1] / "backend" / "pom.xml"
M = "{http://maven.apache.org/POM/4.0.0}"

# The integration tests run only on request, by their own jobs or by hand with a system property set. None may run in
# a shard. A new one goes on this list.
ON_REQUEST_ITS = {
    "com.rincoltech.bms.core.reporting.internal.ReportMemoryIT",
    "com.rincoltech.bms.core.imports.internal.ImportBigFileIT",
    "com.rincoltech.bms.lending.insights.InsightsPerformanceIT",
    "com.rincoltech.bms.retail.reports.internal.ControlsQueryPlansIT",
}
# The build plugins of backend/pom.xml. None is a threshold check (JaCoCo check, enforcer) that a shard running a quarter
# of the integration tests and no unit tests would fail; a new plugin must be checked for that before it joins here.
KNOWN_BUILD_PLUGINS = {
    "spring-boot-maven-plugin",
    "git-commit-id-maven-plugin",
    "maven-failsafe-plugin",
    "spotless-maven-plugin",
}

POM = """<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <build><plugins>
    <plugin><artifactId>spotless-maven-plugin</artifactId></plugin>
    <plugin>
      <groupId>org.apache.maven.plugins</groupId>
      <artifactId>maven-failsafe-plugin</artifactId>
      <configuration>{config}</configuration>
    </plugin>
  </plugins></build>
</project>
"""


class ItShardsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self._tmp.name) / "java"
        self.root.mkdir()
        self.pom = pathlib.Path(self._tmp.name) / "pom.xml"
        self.write_pom("")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def write_pom(self, config: str) -> None:
        self.pom.write_text(POM.replace("{config}", config), encoding="utf-8")

    def write(self, fqn: str, body: str = "") -> None:
        parts = fqn.split(".")
        f = self.root.joinpath(*parts[:-1], parts[-1] + ".java")
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(f"package {'.'.join(parts[:-1])};\n\n{body or 'class ' + parts[-1] + ' {}'}\n")

    def run_script(self, shard: int, shards: int = 4, root=None, pom=None) -> subprocess.CompletedProcess:
        return subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                "--shard",
                str(shard),
                "--shards",
                str(shards),
                "--root",
                str(root or self.root),
                "--pom",
                str(pom or self.pom),
            ],
            capture_output=True,
            text=True,
        )

    def classes(self, result: subprocess.CompletedProcess) -> list[str]:
        """The classes of one shard's output, checking each is followed by its nested class pattern."""
        self.assertEqual(result.returncode, 0, result.stderr)
        names = result.stdout.strip().split(",")
        self.assertEqual(len(names) % 2, 0, names)
        outer, nested = names[0::2], names[1::2]
        self.assertEqual(nested, [c + "$*" for c in outer])
        return outer

    def shard(self, shard: int, shards: int = 4) -> list[str]:
        return self.classes(self.run_script(shard, shards))

    def test_every_integration_test_runs_in_exactly_one_shard(self) -> None:
        names = [f"com.example.m{i % 3}.Thing{i:02d}IT" for i in range(11)]
        for n in names:
            self.write(n)
        shards = [self.shard(s) for s in range(1, 5)]
        together = [c for s in shards for c in s]
        self.assertEqual(sorted(together), sorted(names))
        self.assertEqual(len(together), len(set(together)))
        # Round robin over the sorted names: no shard holds more than one class above another.
        self.assertLessEqual(max(map(len, shards)) - min(map(len, shards)), 1)

    def test_the_split_is_the_same_on_every_run(self) -> None:
        for i in range(9):
            self.write(f"com.example.Case{i}IT")
        self.assertEqual([self.shard(s) for s in range(1, 5)], [self.shard(s) for s in range(1, 5)])

    def test_failsafe_default_names_count_and_others_do_not(self) -> None:
        self.write("com.example.AlphaIT")
        self.write("com.example.ITBeta")
        self.write("com.example.GammaITCase")
        self.write("com.example.DeltaTest")
        self.write("com.example.IntegrationTest")
        self.write("com.example.Helper")
        self.assertEqual(
            sorted(self.shard(1, shards=1)), ["com.example.AlphaIT", "com.example.GammaITCase", "com.example.ITBeta"]
        )

    def test_each_class_is_named_with_its_nested_classes_and_no_wider_pattern(self) -> None:
        self.write("com.example.FooIT")
        self.write("com.example.FooITCase")
        result = self.run_script(1, shards=1)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout.strip(), "com.example.FooIT,com.example.FooIT$*,com.example.FooITCase,com.example.FooITCase$*"
        )
        self.assertNotIn("FooIT*", result.stdout)

    def test_the_pom_failsafe_excludes_are_applied(self) -> None:
        self.write_pom("<excludes><exclude>**/Slow*IT.java</exclude><exclude>**/legacy/**</exclude></excludes>")
        self.write("com.example.SlowImportIT")
        self.write("com.example.legacy.OldIT")
        self.write("com.example.FastIT")
        self.assertEqual(self.shard(1, shards=1), ["com.example.FastIT"])

    def test_the_pom_failsafe_includes_replace_the_defaults(self) -> None:
        self.write_pom("<includes><include>**/*Check.java</include></includes>")
        self.write("com.example.LedgerCheck")
        self.write("com.example.LedgerIT")
        self.assertEqual(self.shard(1, shards=1), ["com.example.LedgerCheck"])

    def test_an_execution_level_exclude_is_applied_too(self) -> None:
        self.pom.write_text(
            POM.replace(
                "<configuration>{config}</configuration>",
                "<executions><execution><configuration><excludes><exclude>**/HeavyIT.java</exclude></excludes>"
                "</configuration></execution></executions>",
            ),
            encoding="utf-8",
        )
        self.write("com.example.HeavyIT")
        self.write("com.example.LightIT")
        self.assertEqual(self.shard(1, shards=1), ["com.example.LightIT"])

    def test_a_regex_pattern_in_the_pom_fails_loudly(self) -> None:
        self.write_pom("<excludes><exclude>%regex[.*Slow.*]</exclude></excludes>")
        self.write("com.example.FastIT")
        result = self.run_script(1, shards=1)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("cannot apply", result.stderr)

    def test_an_on_request_it_is_left_out(self) -> None:
        self.write(
            "com.example.MemoryProofIT",
            "import org.junit.jupiter.api.condition.EnabledIfSystemProperty;\n\n"
            "/** Runs with {@code -Dmemory.run=true}. */\n"
            '@EnabledIfSystemProperty(named = "memory.run", matches = "true")\n'
            "class MemoryProofIT extends IntegrationTest {}",
        )
        self.write("com.example.ParkedIT", "@Disabled\nclass ParkedIT {}")
        self.write(
            "com.example.OneSlowCaseIT",
            "class OneSlowCaseIT {\n"
            '    @Test @EnabledIfSystemProperty(named = "slow", matches = "true") void slow() {}\n'
            "    @Test @Disabled void parked() {}\n"
            "}",
        )
        self.write(
            "com.example.MentionsItIT",
            "/** Not {@code @Disabled}, see the {@code @EnabledIfSystemProperty} one. */\nclass MentionsItIT {}",
        )
        self.assertEqual(self.shard(1, shards=1), ["com.example.MentionsItIT", "com.example.OneSlowCaseIT"])

    def test_an_abstract_it_is_left_out(self) -> None:
        self.write("com.example.BaseIT", "public abstract class BaseIT {}")
        self.write("com.example.AnnotatedBaseIT", "public abstract @Deprecated class AnnotatedBaseIT {}")
        self.write(
            "com.example.RealIT", "/** Not an abstract class RealIT, a concrete one. */\nclass RealIT extends BaseIT {}"
        )
        self.assertEqual(self.shard(1, shards=1), ["com.example.RealIT"])

    def test_a_new_integration_test_lands_in_a_shard_by_itself(self) -> None:
        for i in range(8):
            self.write(f"com.example.Old{i}IT")
        self.write("com.example.NewcomerIT")
        together = [c for s in range(1, 5) for c in self.shard(s)]
        self.assertIn("com.example.NewcomerIT", together)

    def test_the_openapi_snapshot_always_runs_in_shard_one(self) -> None:
        self.write("com.rincoltech.bms.OpenApiSnapshotIT")
        for i in range(12):
            self.write(f"com.rincoltech.bms.zz.Late{i:02d}IT")
        self.assertEqual(self.shard(1)[0], "com.rincoltech.bms.OpenApiSnapshotIT")
        for s in range(2, 5):
            self.assertNotIn("com.rincoltech.bms.OpenApiSnapshotIT", self.shard(s))

    def test_an_empty_shard_fails(self) -> None:
        self.write("com.example.OnlyIT")
        self.assertEqual(self.run_script(1).returncode, 0)
        result = self.run_script(2)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no integration tests", result.stderr)

    def test_a_shard_outside_the_range_fails(self) -> None:
        self.write("com.example.OnlyIT")
        for bad in (0, 5):
            with self.subTest(shard=bad):
                self.assertNotEqual(self.run_script(bad).returncode, 0)


class RealBackendTest(unittest.TestCase):
    """The repository's own pom and test tree. What to expect is worked out here from the file names, the pom read with
    ElementTree and the fixed on-request list above, not with the script's own search."""

    def shards(self) -> list[list[str]]:
        out = []
        for s in range(1, 5):
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--shard", str(s), "--shards", "4"], capture_output=True, text=True
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            out.append([c for c in result.stdout.strip().split(",") if not c.endswith("$*")])
        return out

    def failsafe_patterns(self) -> tuple[list[str], list[str]]:
        includes, excludes = [], []
        for plugin in ET.parse(REPO_POM).getroot().iterfind(f"{M}build/{M}plugins/{M}plugin"):
            if plugin.findtext(f"{M}artifactId") == "maven-failsafe-plugin":
                includes += [e.text for e in plugin.iter(f"{M}include")]
                excludes += [e.text for e in plugin.iter(f"{M}exclude")]
        return includes, excludes

    def test_pom_excluded_and_on_request_its_are_in_no_shard_and_every_other_it_is_in_exactly_one(self) -> None:
        includes, excludes = self.failsafe_patterns()
        includes = includes or ["**/IT*.java", "**/*IT.java", "**/*ITCase.java"]

        def matches(rel: str, patterns: list[str]) -> bool:
            # `**/Name*.java` names a file in any folder: match its last part against the file name alone.
            def one(p: str) -> bool:
                tail = p[3:] if p.startswith("**/") else p
                return fnmatch.fnmatchcase(rel.rsplit("/", 1)[-1] if "/" not in tail else rel, tail.replace("**/", "*"))

            return any(one(p) for p in patterns)

        files = {p.relative_to(REPO_TESTS).as_posix(): p for p in REPO_TESTS.rglob("*.java")}
        fqn = {rel: rel[: -len(".java")].replace("/", ".") for rel in files}
        included = {fqn[rel] for rel in files if matches(rel, includes)}
        pom_excluded = {fqn[rel] for rel in files if matches(rel, excludes)}
        abstract = {
            c
            for c in included
            if "abstract class " + c.rsplit(".", 1)[1] in files[c.replace(".", "/") + ".java"].read_text(encoding="utf-8")
        }
        self.assertTrue(ON_REQUEST_ITS <= included, ON_REQUEST_ITS - included)

        shards = self.shards()
        together = [c for s in shards for c in s]
        self.assertEqual(len(together), len(set(together)), "an integration test is in more than one shard")
        for name in pom_excluded | ON_REQUEST_ITS:
            self.assertNotIn(name, together)
        self.assertEqual(set(together), included - pom_excluded - ON_REQUEST_ITS - abstract)
        self.assertIn("com.rincoltech.bms.OpenApiSnapshotIT", shards[0])

    def test_no_build_plugin_needs_skipping_in_the_shards_without_unit_tests(self) -> None:
        plugins = {
            p.findtext(f"{M}artifactId") for p in ET.parse(REPO_POM).getroot().iterfind(f"{M}build/{M}plugins/{M}plugin")
        }
        self.assertEqual(
            plugins,
            KNOWN_BUILD_PLUGINS,
            "backend/pom.xml build plugins changed: a coverage or enforcer check bound to verify must be skipped in "
            "shards 2 to 4 (.github/workflows/ci.yml), then list the plugin here",
        )


if __name__ == "__main__":
    unittest.main()
