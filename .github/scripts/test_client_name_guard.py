#!/usr/bin/env python3
"""Tests of client_name_guard.py. Every name here is invented."""
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
SCRIPT = HERE / "client_name_guard.py"
WORKFLOW = HERE.parent / "workflows" / "client-name-guard.yml"
sys.path.insert(0, str(HERE))
import client_name_guard  # noqa: E402

PATTERNS = "\n".join([
    "# invented names",
    "",
    r"\bzorblat\b",
    r"\bquibble[\s*/#]+hardware\b",
    r"(?-i:\bPlumtree\b)",
    r"\bvexo-?\w*",
])


class ClientNameGuardTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self._tmp.name)
        self.git("init", "-q")
        self.write("README.md", "A shop sells cable.\n")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def git(self, *args: str) -> None:
        subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True)

    def write(self, name: str, text: "str | bytes", add: bool = True) -> None:
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text if isinstance(text, bytes) else text.encode())
        if add:
            self.git("add", "-f", name)

    def run_guard(self, patterns: "str | None" = PATTERNS) -> subprocess.CompletedProcess:
        env = {"PATH": os.environ.get("PATH", "")}
        if patterns is not None:
            env["CLIENT_NAME_PATTERNS"] = patterns
        return subprocess.run([sys.executable, str(SCRIPT)], cwd=self.root, env=env, capture_output=True, text=True, check=False)

    def assert_silent(self, result: subprocess.CompletedProcess) -> None:
        """Neither a name nor a pattern in the log."""
        log = (result.stdout + result.stderr).lower()
        for secret in ("zorblat", "quibble", "plumtree", "vexo", r"\b", "(?-i"):
            self.assertNotIn(secret, log)

    def test_a_clean_tree_passes(self) -> None:
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("No client name in 1 tracked files", result.stdout)

    def test_a_name_in_any_case_fails_with_the_file_and_line_only(self) -> None:
        self.write("docs/a.md", "one\ntwo\nfor ZORBLAT, and Zorblat again\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("::error file=docs/a.md,line=3::docs/a.md:3 ", result.stdout)
        self.assertEqual(result.stdout.count("::error"), 1, "one line is reported once")
        self.assert_silent(result)

    def test_a_name_wrapped_over_two_lines_is_found_where_it_starts(self) -> None:
        self.write("A.java", "/**\n * For Quibble\n * Hardware.\n */\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("A.java:2 ", result.stdout)
        self.assert_silent(result)

    def test_a_pattern_may_keep_its_case(self) -> None:
        self.write("a.txt", "plumtree\n")
        self.assertEqual(self.run_guard().returncode, 0)
        self.write("a.txt", "Plumtree\n")
        self.assertEqual(self.run_guard().returncode, 1)

    def test_a_path_that_holds_a_name_fails_and_shows_it_masked(self) -> None:
        self.write("shots/vexo-shop/home.png", b"\x89PNG\0\0")
        self.write("vexo-notes.md", "hello\nzorblat\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("::error::shots/***/home.png", result.stdout)
        self.assertIn("::error file=***.md,line=2::***.md:2 ", result.stdout)
        self.assert_silent(result)

    def test_a_binary_file_and_an_untracked_file_are_not_read(self) -> None:
        self.write("a.bin", b"zorblat\0")
        self.write("scratch.md", "zorblat\n", add=False)
        self.assertEqual(self.run_guard().returncode, 0)

    def test_text_that_is_not_utf_8_is_still_read(self) -> None:
        self.write("old.csv", b"caf\xe9\nzorblat\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("old.csv:2 ", result.stdout)

    def test_without_the_list_it_passes_and_says_nothing_was_checked(self) -> None:
        self.write("a.md", "zorblat\n")
        for patterns in (None, "", "\n# only a comment\n"):
            result = self.run_guard(patterns)
            self.assertEqual(result.returncode, 0, result.stdout)
            self.assertIn("::notice", result.stdout)
            self.assertIn("no file was checked", result.stdout)

    def test_a_line_that_is_no_usable_pattern_fails_by_its_number_only(self) -> None:
        for bad in ("zorblat(", "zorblat|", "vexo*|x*"):
            result = self.run_guard("# list\n" + bad)
            self.assertEqual(result.returncode, 1, bad)
            self.assertIn("line 2 is not a usable", result.stdout)
            self.assert_silent(result)

    def test_windows_line_ends_in_the_secret_change_nothing(self) -> None:
        self.write("a.md", "zorblat\n")
        self.assertEqual(self.run_guard(PATTERNS.replace("\n", "\r\n")).returncode, 1)

    def test_only_the_applied_migrations_are_excepted(self) -> None:
        for path in client_name_guard.APPLIED_MIGRATIONS:
            self.write(path, "-- zorblat\n")
        self.assertEqual(self.run_guard().returncode, 0)
        self.write("backend/src/main/resources/db/migration/V999__new.sql", "-- zorblat\n")
        self.assertEqual(self.run_guard().returncode, 1)


class RepositoryTest(unittest.TestCase):
    def test_every_exception_is_a_versioned_migration_that_exists(self) -> None:
        root = HERE.parent.parent
        for path in client_name_guard.APPLIED_MIGRATIONS:
            self.assertRegex(path, r"^backend/src/main/resources/db/migration/V\d+__\w+\.sql$")
            self.assertTrue((root / path).is_file(), path)

    def test_the_workflow_holds_the_secret_only_where_it_is_safe(self) -> None:
        text = "\n".join(line for line in WORKFLOW.read_text().splitlines() if not line.lstrip().startswith("#"))
        self.assertIn("CLIENT_NAME_PATTERNS: ${{ secrets.CLIENT_NAME_PATTERNS }}", text)
        self.assertNotIn("pull_request_target", text)
        self.assertIn("runs-on: ubuntu-latest", text)
        self.assertNotIn("self-hosted", text)


if __name__ == "__main__":
    unittest.main()
