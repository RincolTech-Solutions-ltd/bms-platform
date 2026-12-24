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

    def run_guard(self, patterns: "str | None" = PATTERNS, **run: str) -> subprocess.CompletedProcess:
        # Only what the test sets: the event of the run these tests are in must not change the answer.
        env = {"PATH": os.environ.get("PATH", ""), "GITHUB_REPOSITORY": "our/repo", **run}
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

    def test_every_name_in_a_path_is_masked_whatever_stands_beside_it(self) -> None:
        # Two glued names, a name known only by its neighbour, names that overlap, and a name at each end.
        patterns = "\n".join([
            r"(?-i:Plumtree(?![a-z]))", r"(?-i:(?<=[a-z])Vexley)", r"(?<=vexley-)zorblat", r"umtreevex", r"quibble(?=/zorblat)", r"(?<=quibble/)zorblat",
        ])
        for path, shown in (
            ("PlumtreeVexley.md", "***.md"),
            ("docs/PlumtreeVexley-zorblat.md", "docs/***-***.md"),
            ("quibble/zorblat/a.md", "***/***/a.md"),
            ("a/b-PlumtreeVexley", "a/b-***"),
        ):
            for lines in (patterns, "\n".join(reversed(patterns.split("\n")))):
                compiled, bad = client_name_guard.compiled(lines)
                self.assertEqual(bad, [])
                self.assertEqual(client_name_guard.masked(path, compiled), shown)
            self.write(path, "hello\n")
        result = self.run_guard(patterns)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.count("::error"), 4)
        self.assertNotIn("vexley", result.stdout.lower())
        self.assert_silent(result)

    def test_a_pattern_of_look_arounds_only_hides_the_whole_path(self) -> None:
        self.write("notes/zorblat.md", "hello\n")
        result = self.run_guard("(?=zorblat)")
        self.assertEqual(result.returncode, 1)
        self.assertIn("::error::***: the path", result.stdout)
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

    def without_a_list(self, code: int, level: str, **run: str) -> None:
        for patterns in (None, "", "\n# only a comment\n"):
            result = self.run_guard(patterns, **run)
            self.assertEqual(result.returncode, code, (run, result.stdout))
            self.assertIn(f"::{level}", result.stdout)
            self.assertIn("no file was checked", result.stdout)

    def test_without_the_list_a_push_to_main_fails(self) -> None:
        self.without_a_list(1, "error", GITHUB_EVENT_NAME="push")
        self.without_a_list(1, "error", GITHUB_EVENT_NAME="push", GITHUB_ACTOR="dependabot[bot]")

    def test_without_the_list_a_run_by_hand_fails(self) -> None:
        self.without_a_list(1, "error", GITHUB_EVENT_NAME="workflow_dispatch")
        self.without_a_list(1, "error")

    def test_without_the_list_a_pull_request_of_this_repository_fails(self) -> None:
        self.without_a_list(1, "error", GITHUB_EVENT_NAME="pull_request", HEAD_REPO="our/repo", GITHUB_ACTOR="someone")
        self.without_a_list(1, "error", GITHUB_EVENT_NAME="pull_request", HEAD_REPO="")

    def test_without_the_list_a_pull_request_from_a_fork_passes_with_a_notice(self) -> None:
        self.without_a_list(0, "notice", GITHUB_EVENT_NAME="pull_request", HEAD_REPO="other/repo", GITHUB_ACTOR="someone")

    def test_without_the_list_a_pull_request_by_dependabot_passes_with_a_notice(self) -> None:
        self.without_a_list(0, "notice", GITHUB_EVENT_NAME="pull_request", HEAD_REPO="our/repo", GITHUB_ACTOR="dependabot[bot]")

    def test_with_the_list_a_fork_is_checked_like_any_other(self) -> None:
        self.write("a.md", "zorblat\n")
        self.assertEqual(self.run_guard(GITHUB_EVENT_NAME="pull_request", HEAD_REPO="other/repo").returncode, 1)

    def test_a_file_with_a_nul_byte_that_is_no_known_binary_is_reported(self) -> None:
        self.write("a.png", b"\0")
        self.write("notes-vexo-1.csv", "zorblat\n".encode("utf-16"))
        result = self.run_guard()
        self.assertIn("::warning::notes-***.csv holds a NUL byte", result.stdout)
        self.assertNotIn("a.png", result.stdout)
        self.assert_silent(result)

    def test_a_line_that_is_no_usable_pattern_fails_by_its_number_only(self) -> None:
        for bad in ("zorblat(", "zorblat|", "vexo*|x*", r"\b", ".", "zorblat{99999999999999999999}", "(" * 5000 + "zorblat" + ")" * 5000):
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
        self.assertIn("HEAD_REPO: ${{ github.event.pull_request.head.repo.full_name }}", text)
        self.assertIn("runs-on: ubuntu-latest", text)
        self.assertNotIn("self-hosted", text)


if __name__ == "__main__":
    unittest.main()
