#!/usr/bin/env python3
"""Tests of migration_order_guard.py (issue #1334), each in a scratch git repository with fabricated migration names; and the
deploy workflow's first job holds the same rule in shell."""
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
SCRIPT = HERE / "migration_order_guard.py"
DEPLOY = HERE.parent / "workflows" / "deploy.yml"
GUARD = HERE.parent / "workflows" / "migration-order-guard.yml"
SQL = "backend/src/main/resources/db/migration"
JAVA = "backend/src/main/java/db/migration"


class MigrationOrderGuardTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.repo = pathlib.Path(self._tmp.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "guard@example.test")
        self.git("config", "user.name", "Guard Test")
        self.add(f"{SQL}/V1__foundation.sql", f"{SQL}/V180__a.sql", f"{SQL}/V181__b.sql", f"{SQL}/afterMigrate__x.sql")
        self.base = self.commit("main")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def git(self, *args: str) -> str:
        return subprocess.run(["git", *args], cwd=self.repo, capture_output=True, text=True, check=True).stdout.strip()

    def add(self, *paths: str) -> None:
        for path in paths:
            file = self.repo / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("-- fabricated\n")

    def commit(self, message: str) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")

    def run_guard(self, base: str, head: str) -> subprocess.CompletedProcess:
        env = {"PATH": os.environ.get("PATH", "")}
        return subprocess.run(
            [sys.executable, str(SCRIPT), base, head], cwd=self.repo, env=env, capture_output=True, text=True, check=False
        )

    def test_a_new_migration_above_the_highest_passes(self) -> None:
        self.add(f"{SQL}/V182__c.sql")
        result = self.run_guard(self.base, self.commit("c"))
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_the_v178_case_fails_and_names_the_next_number(self) -> None:
        self.add(f"{SQL}/V178__data_export_weekly_costs.sql")
        result = self.run_guard(self.base, self.commit("late"))
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("V178__data_export_weekly_costs.sql", result.stdout)
        self.assertIn("not above V181", result.stdout)
        self.assertIn("Renumber it to V182", result.stdout)

    def test_a_version_equal_to_the_highest_fails(self) -> None:
        self.add(f"{SQL}/V181__same_number.sql")
        self.assertEqual(self.run_guard(self.base, self.commit("same")).returncode, 1)

    def test_a_java_migration_counts(self) -> None:
        self.add(f"{JAVA}/V100__Backfill.java")
        self.assertEqual(self.run_guard(self.base, self.commit("java")).returncode, 1)

    def test_versions_compare_part_by_part(self) -> None:
        self.add(f"{SQL}/V181.10__minor.sql")
        self.assertEqual(self.run_guard(self.base, self.commit("dotted")).returncode, 0)
        self.add(f"{SQL}/V181.9__lower_minor.sql")
        head = self.commit("lower")
        self.assertEqual(self.run_guard(self.base, head).returncode, 0, "V181.9 is above V181 too")
        self.assertEqual(self.run_guard(self.git("rev-parse", "HEAD~1"), head).returncode, 1, "but below V181.10")

    def test_repeatable_and_callback_files_have_no_version(self) -> None:
        self.add(f"{SQL}/R__views.sql", f"{SQL}/afterMigrate__another.sql")
        self.assertEqual(self.run_guard(self.base, self.commit("unversioned")).returncode, 0)

    def test_a_change_with_no_migration_passes(self) -> None:
        self.add("README.md")
        self.assertEqual(self.run_guard(self.base, self.commit("docs")).returncode, 0)

    def test_a_pull_request_gone_stale_fails_against_main_now(self) -> None:
        # The branch adds V182 while main was at V181; then V182 and V183 merge to main first.
        self.git("checkout", "-q", "-b", "feature")
        self.add(f"{SQL}/V182__branch.sql")
        branch = self.commit("branch")
        self.git("checkout", "-q", "main")
        self.add(f"{SQL}/V182__other.sql", f"{SQL}/V183__other.sql")
        main_now = self.commit("others merged")
        self.assertEqual(self.run_guard(self.base, branch).returncode, 0)
        self.assertEqual(self.run_guard(main_now, branch).returncode, 1)

    def deploy_step(self) -> subprocess.CompletedProcess:
        """Runs the shell of deploy.yml's step in the scratch repository, comparing HEAD^1 with HEAD."""
        # JUSTIFICATION-A3: deploy.yml restates the rule in shell, so the test runs that shell rather than trusting a grep.
        lines = DEPLOY.read_text().splitlines()
        start = next(i for i, line in enumerate(lines) if "Refuse a migration numbered below one already on main" in line)
        run = next(i for i in range(start, len(lines)) if lines[i].strip() == "run: |")
        indent = len(lines[run + 1]) - len(lines[run + 1].lstrip())
        body = []
        for line in lines[run + 1:]:
            if line.strip() and len(line) - len(line.lstrip()) < indent:
                break
            body.append(line[indent:])
        return subprocess.run(["bash", "-e", "-c", "\n".join(body)], cwd=self.repo, capture_output=True, text=True, check=False)

    def test_the_deploy_step_holds_the_same_rule(self) -> None:
        self.add(f"{SQL}/V182__c.sql")
        self.commit("in order")
        result = self.deploy_step()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.add(f"{SQL}/V178__late.sql")
        self.commit("late")
        result = self.deploy_step()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("V178__late.sql are not above V182", result.stdout)
        self.add(f"{SQL}/V182.1__dotted.sql", f"{SQL}/R__views.sql")
        self.commit("dotted and repeatable")
        self.assertEqual(self.deploy_step().returncode, 0)
        self.add(f"{SQL}/V182.0__below_the_dotted.sql")
        self.commit("not above")
        self.assertEqual(self.deploy_step().returncode, 1)
        self.add("README.md")
        self.commit("no migration")
        self.assertEqual(self.deploy_step().returncode, 0)

    def test_the_workflows_run_it(self) -> None:
        deploy = DEPLOY.read_text()
        self.assertIn("Refuse a migration numbered below one already on main", deploy)
        self.assertIn("git diff --name-only --diff-filter=A HEAD^1 HEAD", deploy)
        guard = GUARD.read_text()
        self.assertIn("test_migration_order_guard.py", guard)
        self.assertIn("migration_order_guard.py", guard)


if __name__ == "__main__":
    unittest.main()
