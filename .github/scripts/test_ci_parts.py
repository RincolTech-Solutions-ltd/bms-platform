#!/usr/bin/env python3
"""Tests of how ci.yml splits its required checks into parts (issue #1678, ADR-248). Branch protection asks for "Backend (mvn
verify)" and "Frontend (types, tests, build)", which are collecting jobs: they only read the results of the parts they `need`. So a
part missing from `needs` could be red without anybody seeing it, a half that nobody runs would drop its tests in silence, and a
test file no part looks for would never run. Each of these fails here. The workflow is read as text, by its indentation, because a
runner need not have a YAML library."""
import pathlib
import re
import subprocess
import textwrap
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"
FRONTEND = ROOT / "frontend"

# The collecting jobs and the names branch protection lists. A changed name would leave every pull request waiting for ever.
COLLECTORS = {"backend": "Backend (mvn verify)", "frontend": "Frontend (types, tests, build)"}
# The jobs no collecting job waits for: a required check itself, and the two that run only by hand. A new job is a part of a
# collecting job unless it is added here.
ON_THEIR_OWN = {"delivery", "report-memory", "import-big-file"}

PROSE = "steps.scope.outputs.run == 'true'"
SHARD = "${{ matrix.shard }}"

# Every frontend test file belongs to exactly one of these, and each is run by a command with that part of ci.yml.
SUITES = {
    "unit": (r"src/.+\.test\.tsx?", f"npm test -- --shard={SHARD}/"),
    "layout": (r"layout/(?!.*\.webkit\.).+\.layout\.test\.ts", f"npm run test:layout -- --shard={SHARD}/"),
    "webkit": (
        r"layout/.+\.webkit\.layout\.test\.ts",
        "LAYOUT_WEBKIT=1 npx vitest run --reporter=verbose --config layout/vitest.config.ts "
        f"--shard={SHARD}/",
    ),
    "offline": (r"layout/.+\.sw\.test\.ts", f"npx vitest run --config layout/sw.vitest.config.ts --shard={SHARD}/"),
}
# What else the one job did before it was split.
OTHER_CHECKS = [
    "npm run gen:api",
    "npm run lint",
    "npm run help:videos:fetch",
    "npm run build",
    "node scripts/check-help-precache.mjs",
    "BMS_BUILD_SALT=next npx vite build --outDir dist-next --emptyOutDir",
]


def jobs(text: str) -> dict[str, str]:
    """Each job's lines without its comments, by its id."""
    body = "\n".join(line for line in text.split("\njobs:\n", 1)[1].splitlines() if not line.lstrip().startswith("#"))
    pieces = re.split(r"^  ([\w-]+):\n", body, flags=re.M)
    return dict(zip(pieces[1::2], pieces[2::2]))


def job_key(job: str, key: str) -> str | None:
    """The value of a key of the job itself, never one of its steps."""
    found = re.search(rf"^    {key}: *(.*)$", job, re.M)
    return found and found.group(1).strip()


def needs(job: str) -> set[str]:
    return set(re.findall(r"[\w-]+", job_key(job, "needs") or ""))


def steps(job: str) -> list[str]:
    return re.split(r"^      - ", job, flags=re.M)[1:]


def unwaited(all_jobs: dict[str, str]) -> set[str]:
    """The jobs that no collecting job waits for and that are not meant to stand on their own."""
    waited = set().union(*(needs(all_jobs[c]) for c in COLLECTORS))
    return set(all_jobs) - waited - set(COLLECTORS) - ON_THEIR_OWN


class CiPartsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.text = WORKFLOW.read_text(encoding="utf-8")
        self.jobs = jobs(self.text)
        self.parts = {name: self.jobs[name] for c in COLLECTORS for name in needs(self.jobs[c])}
        self.frontend_parts = {name: self.jobs[name] for name in needs(self.jobs["frontend"])}

    def test_the_collecting_jobs_keep_the_names_branch_protection_lists(self) -> None:
        for job, name in COLLECTORS.items():
            self.assertEqual(job_key(self.jobs[job], "name"), name)

    def test_a_collecting_job_waits_for_every_part(self) -> None:
        self.assertEqual(unwaited(self.jobs), set(), "add the job to the `needs` of its collecting job in ci.yml")
        for name in self.jobs:
            for collector in COLLECTORS:
                if name.startswith(collector + "-"):
                    self.assertIn(name, needs(self.jobs[collector]))

    def test_each_part_taken_out_of_needs_is_noticed(self) -> None:
        for collector in COLLECTORS:
            for part in needs(self.jobs[collector]):
                with self.subTest(part=part):
                    line = re.search(r"^    needs: .*$", self.jobs[collector], re.M).group()
                    left = ", ".join(sorted(needs(self.jobs[collector]) - {part}))
                    broken = self.jobs | {collector: self.jobs[collector].replace(line, f"    needs: [{left}]")}
                    self.assertEqual(unwaited(broken), {part})

    def test_a_collecting_job_always_runs_and_passes_only_when_every_part_succeeded(self) -> None:
        for collector, variable in (("backend", "SHARDS"), ("frontend", "PARTS")):
            job = self.jobs[collector]
            self.assertEqual(job_key(job, "if"), "always()")
            self.assertEqual(len(steps(job)), 1)
            script = textwrap.dedent(job.split("        run: |\n", 1)[1])
            count = len(needs(job))
            for results, passes in [
                (["success"] * count, True),
                ([], False),
                *(
                    (["success"] * at + [bad] + ["success"] * (count - at - 1), False)
                    for bad in ("failure", "cancelled", "skipped")
                    for at in range(count)
                ),
            ]:
                with self.subTest(collector=collector, results=results):
                    done = subprocess.run(
                        ["bash", "-e", "-c", script],
                        env={"PATH": "/usr/bin:/bin", variable: " ".join(results), "NEEDS": "{}"},
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(done.returncode == 0, passes, done.stdout + done.stderr)
        # The results come from `needs` as a whole, so a part added to it is read without another edit.
        self.assertIn("PARTS: ${{ join(needs.*.result, ' ') }}", self.jobs["frontend"])
        self.assertIn("SHARDS: ${{ needs.backend-shard.result }}", self.jobs["backend"])
        self.assertEqual(needs(self.jobs["backend"]), {"backend-shard"})

    def test_a_part_cannot_be_skipped_or_forgiven(self) -> None:
        for name, job in self.parts.items():
            with self.subTest(part=name):
                self.assertIsNone(job_key(job, "if"), "a part skipped as a whole job turns the required check red")
                self.assertNotIn("continue-on-error", job)
                self.assertRegex(job, r"\n      fail-fast: false\n")
                self.assertIn("run: python3 .github/scripts/prose_only.py", job)
        for name, job in self.frontend_parts.items():
            for step in steps(job)[2:]:
                with self.subTest(part=name, step=step.splitlines()[0]):
                    condition = re.search(r"^        if: (.*)$", step, re.M)
                    self.assertIsNotNone(condition, "only a change with prose only skips a step, so the step says so")
                    self.assertRegex(condition.group(1), rf"^{re.escape(PROSE)}( && matrix\.shard == \d+)?$")

    def test_every_half_that_is_named_runs(self) -> None:
        for name, job in self.parts.items():
            with self.subTest(part=name):
                shards = [int(n) for n in re.search(r"^        shard: \[(.*)\]$", job, re.M).group(1).split(",")]
                self.assertEqual(shards, list(range(1, len(shards) + 1)))
                self.assertTrue(job_key(job, "name").endswith(f"{SHARD} of {len(shards)}"))
                totals = re.findall(r'--shard=\$\{\{ matrix\.shard \}\}/(\d+)|--shards (\d+)', job)
                self.assertTrue(totals)
                self.assertEqual({int(a or b) for a, b in totals}, {len(shards)})
                for only in re.findall(r"matrix\.shard == (\d+)", job):
                    self.assertIn(int(only), shards)

    def test_every_check_of_the_old_job_runs_in_exactly_one_part(self) -> None:
        for command in [c for _, c in SUITES.values()] + OTHER_CHECKS:
            with self.subTest(command=command):
                self.assertEqual(sum(job.count(command) for job in self.frontend_parts.values()), 1)

    def test_every_frontend_test_file_is_in_exactly_one_suite(self) -> None:
        files = [
            f.relative_to(FRONTEND).as_posix()
            for top in FRONTEND.iterdir()
            if top.is_dir() and top.name not in ("node_modules", "dist", "dist-next")
            for f in top.rglob("*")
            if re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", f.name)
        ]
        found = dict.fromkeys(SUITES, 0)
        for file in files:
            suites = [name for name, (pattern, _) in SUITES.items() if re.fullmatch(pattern, file)]
            self.assertEqual(len(suites), 1, f"{file} is run by {suites or 'no part of ci.yml'}")
            found[suites[0]] += 1
        # Vitest refuses a half with no file, but only when it is asked for it.
        for name, count in found.items():
            self.assertGreater(count, 1, name)

    def test_the_vitest_settings_look_for_the_same_files(self) -> None:
        for file, include in (
            ("vite.config.ts", "include: ['src/**/*.test.{ts,tsx}']"),
            ("layout/vitest.config.ts", "include: ['layout/**/*.layout.test.ts']"),
            ("layout/sw.vitest.config.ts", "include: ['layout/**/*.sw.test.ts']"),
        ):
            self.assertIn(include, (FRONTEND / file).read_text(encoding="utf-8"), file)


if __name__ == "__main__":
    unittest.main()
