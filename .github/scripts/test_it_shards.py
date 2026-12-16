#!/usr/bin/env python3
"""Tests of it_shards.py: it runs against a scratch test source tree, as Failsafe would see it. Every integration test
runs in exactly one shard, the split is the same on every run, a new IT lands in a shard by itself, the OpenAPI
snapshot stays in shard 1, and an empty shard fails instead of passing by running nothing."""
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
SCRIPT = HERE / "it_shards.py"
REPO_TESTS = HERE.parents[1] / "backend" / "src" / "test" / "java"


class ItShardsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def write(self, fqn: str, body: str = "") -> None:
        parts = fqn.split(".")
        f = self.root.joinpath(*parts[:-1], parts[-1] + ".java")
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(f"package {'.'.join(parts[:-1])};\n\n{body or 'class ' + parts[-1] + ' {}'}\n")

    def run_script(self, shard: int, shards: int = 4, root=None) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(SCRIPT), "--shard", str(shard), "--shards", str(shards), "--root", str(root or self.root)],
            capture_output=True,
            text=True,
        )

    def shard(self, shard: int, shards: int = 4) -> list[str]:
        result = self.run_script(shard, shards)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip().split(",")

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

    def test_an_abstract_it_is_left_out(self) -> None:
        self.write("com.example.BaseIT", "public abstract class BaseIT {}")
        self.write("com.example.RealIT", "class RealIT extends BaseIT {}")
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

    def test_the_real_backend_splits_into_four_shards_covering_every_it(self) -> None:
        # The repository's own test tree: every concrete IT class Failsafe would find is named once across the shards.
        on_disk = {
            ".".join(p.relative_to(REPO_TESTS).with_suffix("").parts)
            for p in REPO_TESTS.rglob("*.java")
            if re.match(r"^(IT\w*|\w*IT|\w*ITCase)\.java$", p.name)
            and not re.search(rf"\babstract\s+(\w+\s+)*class\s+{p.stem}\b", p.read_text(encoding="utf-8"))
        }
        together = []
        for s in range(1, 5):
            result = self.run_script(s, root=REPO_TESTS)
            self.assertEqual(result.returncode, 0, result.stderr)
            together += result.stdout.strip().split(",")
        self.assertEqual(len(together), len(set(together)))
        self.assertEqual(set(together), on_disk)
        self.assertIn("com.rincoltech.bms.OpenApiSnapshotIT", self.run_script(1, root=REPO_TESTS).stdout)


if __name__ == "__main__":
    unittest.main()
