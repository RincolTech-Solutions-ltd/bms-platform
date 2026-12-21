#!/usr/bin/env python3
"""Tests of migration_order_guard.py (issue #1334), each in a scratch git repository with fabricated migration names; and
the workflows that run it."""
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
        self.add(f"{SQL}/V1__foundation.sql", f"{SQL}/V180__a.sql", f"{SQL}/V181__b.sql", f"{SQL}/afterMigrate__x.sql",
                 f"{SQL}/R__views.sql", f"{JAVA}/V120__Backfill.java")
        self.base = self.commit("main")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def git(self, *args: str) -> str:
        return subprocess.run(["git", *args], cwd=self.repo, capture_output=True, text=True, check=True).stdout.strip()

    def add(self, *paths: str, text: str = "-- fabricated\n") -> None:
        for path in paths:
            file = self.repo / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(text)

    def commit(self, message: str) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")

    def guard(self, base: str, head: str = "HEAD") -> subprocess.CompletedProcess:
        env = {"PATH": os.environ.get("PATH", "")}
        return subprocess.run(
            [sys.executable, str(SCRIPT), base, head], cwd=self.repo, env=env, capture_output=True, text=True, check=False
        )

    def refused(self, result: subprocess.CompletedProcess, *texts: str) -> None:
        self.assertEqual(result.returncode, 1, result.stdout)
        for text in texts:
            self.assertIn(text, result.stdout)

    def passed(self, result: subprocess.CompletedProcess) -> None:
        self.assertEqual(result.returncode, 0, result.stdout)

    # New migrations

    def test_a_new_migration_above_the_highest_passes(self) -> None:
        self.add(f"{SQL}/V182__c.sql")
        self.commit("c")
        self.passed(self.guard(self.base))

    def test_the_v178_case_fails_and_names_the_next_number(self) -> None:
        self.add(f"{SQL}/V178__data_export_weekly_costs.sql")
        self.commit("late")
        self.refused(self.guard(self.base), "V178 is not above V181", "Renumber it to V182")

    def test_a_bad_commit_then_an_unrelated_one_is_refused_against_the_release_that_went_out(self) -> None:
        self.add(f"{SQL}/V178__late.sql")
        bad = self.commit("bad, refused by the deploy guard, never built")
        self.add("README.md")
        unrelated = self.commit("an unrelated merge")
        # Against the commit before (what the guard used to do), the unrelated commit would pass and ship V178.
        self.passed(self.guard(bad, unrelated))
        # Against the release on staging, it is refused until V178 is renumbered.
        self.refused(self.guard(self.base, unrelated), "V178__late.sql")
        self.git("mv", f"{SQL}/V178__late.sql", f"{SQL}/V182__late.sql")
        self.passed(self.guard(self.base, self.commit("renumbered")))

    def test_a_version_equal_to_one_out_fails(self) -> None:
        self.add(f"{SQL}/V181__same_number.sql")
        self.commit("same")
        self.refused(self.guard(self.base), "takes V181, which V181__b.sql already has", "Renumber it to V182")

    def test_v181_0_is_v181(self) -> None:
        self.add(f"{SQL}/V181.0__same.sql")
        self.commit("same")
        self.refused(self.guard(self.base), "takes V181")

    def test_a_low_java_migration_fails(self) -> None:
        self.add(f"{JAVA}/V100__Backfill.java")
        self.commit("java")
        self.refused(self.guard(self.base))

    def test_versions_compare_part_by_part(self) -> None:
        self.add(f"{SQL}/V181.10__minor.sql")
        dotted = self.commit("dotted")
        self.passed(self.guard(self.base))
        self.add(f"{SQL}/V181.9__lower_minor.sql")
        self.commit("lower")
        self.passed(self.guard(self.base))  # V181.9 is above V181 too
        self.refused(self.guard(dotted))  # but below V181.10

    def test_only_sql_and_java_files_are_migrations(self) -> None:
        self.add(f"{SQL}/V100__notes.md", f"{SQL}/V100__x.sql.orig")
        self.commit("not migrations")
        self.passed(self.guard(self.base))

    def test_repeatable_and_callback_files_may_be_added_and_changed(self) -> None:
        self.add(f"{SQL}/R__more_views.sql", f"{SQL}/afterMigrate__another.sql")
        self.add(f"{SQL}/R__views.sql", f"{SQL}/afterMigrate__x.sql", text="-- changed\n")
        self.commit("unversioned")
        self.passed(self.guard(self.base))

    def test_a_change_with_no_migration_passes(self) -> None:
        self.add("README.md")
        self.commit("docs")
        self.passed(self.guard(self.base))

    def test_a_pull_request_gone_stale_fails_against_main_now(self) -> None:
        self.git("checkout", "-q", "-b", "feature")
        self.add(f"{SQL}/V182__branch.sql")
        branch = self.commit("branch")
        self.git("checkout", "-q", "main")
        self.add(f"{SQL}/V182__other.sql", f"{SQL}/V183__other.sql")
        main_now = self.commit("others merged")
        self.passed(self.guard(self.base, branch))
        self.refused(self.guard(main_now, branch))

    # Migrations that went out

    def test_an_edited_sql_migration_fails(self) -> None:
        self.add(f"{SQL}/V180__a.sql", text="-- changed after it went out\n")
        self.commit("edit")
        self.refused(self.guard(self.base), "V180__a.sql was edited", "new migration above V181")

    def test_an_edited_java_migration_passes(self) -> None:
        # Flyway keeps no checksum for a Java migration; refactors that touch one must stay possible.
        self.add(f"{JAVA}/V120__Backfill.java", text="// refactored\n")
        self.commit("java refactor")
        self.passed(self.guard(self.base))

    def test_a_deleted_migration_fails(self) -> None:
        self.git("rm", "-q", f"{SQL}/V180__a.sql")
        self.commit("delete")
        self.refused(self.guard(self.base), "V180__a.sql was deleted, renamed or moved", "Restore it")

    def test_a_renamed_old_migration_says_restore_not_renumber(self) -> None:
        self.git("mv", f"{SQL}/V180__a.sql", f"{SQL}/V180__a_better_name.sql")
        self.commit("rename")
        result = self.guard(self.base)
        self.refused(result, "V180__a.sql was deleted, renamed or moved (it is now", "V180__a_better_name.sql", "Restore it")
        self.assertNotIn("Renumber", result.stdout)

    def test_an_old_migration_moved_to_a_new_low_name_fails(self) -> None:
        self.git("mv", f"{SQL}/V180__a.sql", f"{SQL}/V179__a.sql")
        self.commit("moved low")
        self.refused(self.guard(self.base), "V180__a.sql was deleted", "V179 is not above V181")

    def test_a_moved_folder_counts_as_moved(self) -> None:
        (self.repo / SQL / "sub").mkdir()
        self.git("mv", f"{SQL}/V180__a.sql", f"{SQL}/sub/V180__a.sql")
        self.commit("subfolder")
        self.refused(self.guard(self.base), "was deleted, renamed or moved (it is now")

    def test_a_planned_repair_is_let_through_by_a_trailer_naming_the_file(self) -> None:
        self.add(f"{SQL}/V180__a.sql", text="-- repaired\n")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "repair V180\n\nMigration-Repair: V180__a.sql")
        result = self.guard(self.base)
        self.passed(result)
        self.assertIn("::warning", result.stdout)
        self.add(f"{SQL}/V181__b.sql", text="-- not named\n")
        self.commit("another edit")
        self.refused(self.guard(self.base), "V181__b.sql was edited")

    def test_a_repair_trailer_never_lets_a_new_low_migration_through(self) -> None:
        # Issue #1336: a repair covers an applied migration edited, deleted or renamed, never a new one numbered too low.
        self.add(f"{SQL}/V179__late.sql")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "late\n\nMigration-Repair: V179__late.sql")
        self.refused(self.guard(self.base), "V179 is not above V181", "does not apply")
        self.assertNotIn("::warning", self.guard(self.base).stdout)

    def test_a_repair_trailer_never_lets_a_duplicate_version_through(self) -> None:
        self.add(f"{SQL}/V181__again.sql")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "dup\n\nMigration-Repair: V181__again.sql")
        self.refused(self.guard(self.base), "takes V181", "does not apply")

    def test_a_repair_trailer_lets_a_deleted_migration_through(self) -> None:
        self.git("rm", "-q", f"{SQL}/V180__a.sql")
        self.git("commit", "-q", "-m", "drop\n\nMigration-Repair: V180__a.sql")
        result = self.guard(self.base)
        self.passed(result)
        self.assertIn("::warning", result.stdout)

    # Workflows

    def test_the_workflows_run_it(self) -> None:
        deploy = DEPLOY.read_text()
        self.assertIn("python3 .github/scripts/staging_revision.py", deploy)
        self.assertIn('python3 .github/scripts/migration_order_guard.py "$base" HEAD', deploy)
        self.assertIn("packages: read", deploy)
        guard = GUARD.read_text()
        self.assertIn("python3 .github/scripts/test_migration_order_guard.py", guard)
        self.assertIn('python3 .github/scripts/migration_order_guard.py "$base" HEAD', guard)

    def test_the_deploy_guard_fails_closed_on_a_pointer_off_main(self) -> None:
        # Issue #1336: a pointer commit main does not hold stops the build; FIRST_DEPLOY comes from a repository variable.
        deploy = DEPLOY.read_text()
        self.assertIn('git merge-base --is-ancestor "$deployed" origin/main', deploy)
        self.assertIn("which is not on main; nothing is built", deploy)
        self.assertIn("FIRST_DEPLOY: ${{ vars.BMS_FIRST_DEPLOY }}", deploy)
        self.assertIn("python3 .github/scripts/test_staging_revision.py", GUARD.read_text())

    def test_the_deploy_guard_runs_before_anything_is_built(self) -> None:
        deploy = DEPLOY.read_text()
        meta = deploy[deploy.index("  meta:"): deploy.index("  build:")]
        self.assertIn("Refuse a migration change that the release on staging cannot take", meta)
        self.assertIn("needs: meta", deploy[deploy.index("  build:"):])


if __name__ == "__main__":
    unittest.main()
