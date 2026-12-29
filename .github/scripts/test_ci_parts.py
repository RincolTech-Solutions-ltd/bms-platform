#!/usr/bin/env python3
"""Tests of how ci.yml splits its required checks into parts (issue #1678, ADR-248). Branch protection asks for "Backend (mvn
verify)" and "Frontend (types, tests, build)", which are collecting jobs: they only read the results of the parts they `need`. A
part missing from `needs` could be red without anybody seeing it, and a part that runs fewer tests stays green. So this fails when a
job is in no `needs`, when a part's matrix is anything but its halves, when the commands of a frontend part or their conditions are
not exactly those listed here or run in a shell of their own, when a Vitest setting leaves files out or one more settings file is
there, and when a frontend test file belongs to no suite. The
commands of the backend shards are not compared (test_it_shards.py checks their split). The workflow is read as text, by its
indentation, because a runner need not have a YAML library."""
import json
import pathlib
import re
import subprocess
import tempfile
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

# Every frontend test file belongs to exactly one of these.
SUITES = {
    "unit": r"src/.+\.test\.tsx?",
    "layout": r"layout/(?!.*\.webkit\.).+\.layout\.test\.ts",
    "webkit": r"layout/.+\.webkit\.layout\.test\.ts",
    "offline": r"layout/.+\.sw\.test\.ts",
}
# What each frontend part runs, in order: the half that runs it (None for both) and the whole script. Compared exactly, because a
# word more ("|| true", a folder, a condition) can stop tests from running while the part stays green. Left out are the prose-only
# step, checked apart, and the system packages for WebKit, without which the WebKit tests cannot start.
COMMANDS = {
    "frontend-unit": [
        (None, "npm ci --no-audit --no-fund"),
        (
            2,
            "npm run gen:api\n"
            "git diff --exit-code -- src/api/schema.d.ts \\\n"
            "  || { echo \"::error::src/api/schema.d.ts is stale; run 'make openapi' and commit it.\"; exit 1; }",
        ),
        (2, "npm run lint"),
        (None, "npm run help:videos:fetch"),
        (None, f"npm test -- --shard={SHARD}/2"),
    ],
    "frontend-layout": [
        (None, "npm ci --no-audit --no-fund"),
        (None, f"npx playwright install chromium\nnpm run test:layout -- --shard={SHARD}/2"),
    ],
    "frontend-app": [
        (None, "npm ci --no-audit --no-fund"),
        (
            None,
            "npx playwright install webkit\n"
            "LAYOUT_WEBKIT=1 npx vitest run --reporter=verbose --config layout/vitest.config.ts "
            f"--shard={SHARD}/2 .webkit.layout.test.ts",
        ),
        (None, "npm run help:videos:fetch"),
        (None, "npm run build"),
        (None, "node scripts/check-help-precache.mjs"),
        (
            None,
            "npx playwright install chromium\n"
            "BMS_BUILD_SALT=next npx vite build --outDir dist-next --emptyOutDir\n"
            f"npx vitest run --config layout/sw.vitest.config.ts --shard={SHARD}/2",
        ),
    ],
}
# The scripts of package.json behind those commands.
NPM_SCRIPTS = {
    "test": "vitest run",
    "test:layout": "vitest run --config layout/vitest.config.ts",
    "lint": "tsc --noEmit",
    "build": "tsc --noEmit && vite build",
}
# Which files each Vitest settings file looks for. A setting that leaves tests out may stand only as written here.
VITEST_INCLUDES = {
    "vite.config.ts": "include: ['src/**/*.test.{ts,tsx}'],",
    "layout/vitest.config.ts": "include: ['layout/**/*.layout.test.ts'],",
    "layout/sw.vitest.config.ts": "include: ['layout/**/*.sw.test.ts'],",
}
LAYOUT_EXCLUDE = (
    "exclude: process.env.LAYOUT_WEBKIT === '1' ? configDefaults.exclude : "
    "[...configDefaults.exclude, 'layout/**/*.webkit.layout.test.ts'],"
)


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


def script(step: str) -> str | None:
    """The whole script of a step, None for a step that runs none."""
    block = re.search(r"^(?:        )?run: \|\n((?:          .*\n?|\n)*)", step, re.M)
    if block:
        return textwrap.dedent(block.group(1)).strip()
    line = re.search(r"^(?:        )?run: (.*)$", step, re.M)
    return line and line.group(1)


def condition(step: str) -> str | None:
    found = re.search(r"^(?:        )?if: (.*)$", step, re.M)
    return found and found.group(1)


def part_faults(all_jobs: dict[str, str]) -> list[str]:
    """Why a part could be green without having run all it should."""
    faults = []
    for name in sorted(set().union(*(needs(all_jobs[c]) for c in COLLECTORS))):
        job = all_jobs[name]
        if job_key(job, "if") is not None or "continue-on-error" in job:
            faults.append(f"{name} can be skipped or forgiven")
        total = re.search(rf"{re.escape(SHARD)} of (\d+)$", job_key(job, "name") or "")
        halves = ", ".join(str(n) for n in range(1, int(total.group(1)) + 1)) if total else "?"
        strategy = f"    strategy:\n      fail-fast: false\n      matrix:\n        shard: [{halves}]\n    defaults:\n"
        if strategy not in job:
            faults.append(f"{name} does not run exactly the shards its name promises")
        if name in COMMANDS and re.search(r"^ *(?:- )?shell:", job, re.M):
            faults.append(f"{name} names a shell of its own, which can go on after a failed command")
        if script(steps(job)[1]) != "python3 .github/scripts/prose_only.py" or condition(steps(job)[1]):
            faults.append(f"{name} does not begin with the prose-only step")
    for name, expected in COMMANDS.items():
        job = all_jobs[name]
        found = []
        for step in steps(job)[2:]:
            only = re.fullmatch(rf"{re.escape(PROSE)}(?: && matrix\.shard == (\d+))?", condition(step) or "")
            if not only:
                faults.append(f"{name}: a step has another condition than the prose-only one: {step.splitlines()[0]}")
                continue
            command = script(step)
            if command is not None and "install-deps webkit" not in command:
                found.append((only.group(1) and int(only.group(1)), command))
        if found != expected:
            faults.append(f"{name} does not run exactly the commands listed in test_ci_parts.py: {found}")
    return faults


def settings_faults(file: str, text: str) -> list[str]:
    """Why a Vitest settings file could leave tests out."""
    text = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("//"))
    text = text[text.index("\n  test: {") :]
    faults = [] if VITEST_INCLUDES[file] in text else [f"{file} looks for other files"]
    if file == "layout/vitest.config.ts":
        if LAYOUT_EXCLUDE not in text:
            faults.append(f"{file} leaves out other files than the WebKit ones")
        text = text.replace(LAYOUT_EXCLUDE, "")
    if len(re.findall(r"\binclude\b", text)) != 1:
        faults.append(f"{file} names the files to look for more than once")
    return faults + [f"{file} sets {w}" for w in ("exclude", "passWithNoTests", "projects", "testNamePattern") if re.search(rf"\b{w}\b", text)]


def files_named(frontend: pathlib.Path, pattern: str) -> list[str]:
    built = ("node_modules", "dist", "dist-next")
    tops = [top for top in frontend.iterdir() if top.name not in built]
    files = [f for top in tops for f in ([top] if top.is_file() else top.rglob("*"))]
    return [f.relative_to(frontend).as_posix() for f in files if re.search(pattern, f.name)]


def test_files(frontend: pathlib.Path) -> list[str]:
    return files_named(frontend, r"\.(test|spec)\.[cm]?[jt]sx?$")


def settings_files(frontend: pathlib.Path) -> list[str]:
    """Vitest prefers a vitest.config.* to the vite.config.* beside it, so one more file can replace what is read here."""
    return files_named(frontend, r"(^|\.)vite(st)?\.(config|workspace)\.\w+$")


def suites_of(file: str) -> list[str]:
    return [name for name, pattern in SUITES.items() if re.fullmatch(pattern, file)]


class CiPartsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.text = WORKFLOW.read_text(encoding="utf-8")
        self.jobs = jobs(self.text)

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
                        ["bash", "-e", "-c", script(steps(job)[0])],
                        env={"PATH": "/usr/bin:/bin", variable: " ".join(results), "NEEDS": "{}"},
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(done.returncode == 0, passes, done.stdout + done.stderr)
        # The results come from `needs` as a whole, so a part added to it is read without another edit.
        self.assertIn("PARTS: ${{ join(needs.*.result, ' ') }}", self.jobs["frontend"])
        self.assertIn("SHARDS: ${{ needs.backend-shard.result }}", self.jobs["backend"])
        self.assertEqual(needs(self.jobs["backend"]), {"backend-shard"})

    def test_every_part_runs_all_it_should(self) -> None:
        self.assertEqual(set(COMMANDS), needs(self.jobs["frontend"]))
        self.assertEqual(part_faults(self.jobs), [])

    def test_a_part_that_would_run_less_is_noticed(self) -> None:
        run = f"        if: {PROSE}\n"
        unit = f"npm test -- --shard={SHARD}/2"
        layout = f"npm run test:layout -- --shard={SHARD}/2"
        videos = f"      - name: Help videos from the release\n{run}        run: npm run help:videos:fetch\n"
        for name, job, old, new in [
            ("one half only", "frontend-unit", f"{unit}\n{run}", f"{unit}\n{run.rstrip()} && matrix.shard == 1\n"),
            ("a condition of its own", "frontend-layout", run, "        if: false\n"),
            ("no condition", "frontend-unit", f"{unit}\n{run}", f"{unit}\n"),
            ("a half excluded", "frontend-layout", "        shard: [1, 2]\n", "        shard: [1, 2]\n        exclude: [{shard: 2}]\n"),
            ("a half included", "backend-shard", "        shard: [1, 2, 3, 4]\n", "        shard: [1, 2, 3, 4]\n        include: [{shard: 5}]\n"),
            ("a half missing", "frontend-app", "shard: [1, 2]", "shard: [1]"),
            ("a wrong total", "frontend-unit", unit, f"npm test -- --shard={SHARD}/3"),
            ("a folder after the half", "frontend-unit", unit, f"{unit} src/help"),
            ("one WebKit file", "frontend-app", " .webkit.layout.test.ts", " layout/stock-list.webkit.layout.test.ts"),
            ("a failure forgiven", "frontend-layout", layout, f"{layout} || true"),
            ("the job forgiven", "frontend-layout", "    timeout-minutes: 30\n", "    timeout-minutes: 30\n    continue-on-error: true\n"),
            ("only echoed", "frontend-unit", "run: npm run lint", "run: echo npm run lint"),
            ("no test is fine", "frontend-app", "layout/sw.vitest.config.ts", "layout/sw.vitest.config.ts --passWithNoTests"),
            ("a shell of its own", "frontend-unit", f"{unit}\n", f"{unit}\n        shell: bash {{0}}\n"),
            ("a shell for all steps", "frontend-layout", "      run:\n", "      run:\n        shell: bash {0}\n"),
            ("a build without videos", "frontend-app", videos, ""),
        ]:
            with self.subTest(name):
                self.assertIn(old, self.jobs[job])
                self.assertNotEqual(part_faults(self.jobs | {job: self.jobs[job].replace(old, new)}), [])

    def test_the_workflow_sets_no_defaults_for_every_job(self) -> None:
        self.assertNotRegex(self.text, r"(?m)^defaults:", "a shell set there would hold for the parts too")

    def test_the_npm_scripts_run_whole_suites(self) -> None:
        scripts = json.loads((FRONTEND / "package.json").read_text(encoding="utf-8"))["scripts"]
        self.assertEqual({name: scripts[name] for name in NPM_SCRIPTS}, NPM_SCRIPTS)

    def test_the_vitest_settings_leave_no_file_out(self) -> None:
        for file, include in VITEST_INCLUDES.items():
            text = (FRONTEND / file).read_text(encoding="utf-8")
            with self.subTest(file):
                self.assertEqual(settings_faults(file, text), [])
                for new in (
                    f"{include}\n    exclude: ['**/help/**'],",
                    f"{include}\n    passWithNoTests: true,",
                    f"{include}\n    include: ['src/help/**/*.test.ts'],",
                    f"{include}\n    projects: ['src/help'],",
                    include.replace("/**/", "/help/**/"),
                ):
                    self.assertNotEqual(settings_faults(file, text.replace(include, new)), [], new)
        text = (FRONTEND / "layout/vitest.config.ts").read_text(encoding="utf-8")
        wider = text.replace("'layout/**/*.webkit.layout.test.ts']", "'layout/**/*.webkit.layout.test.ts', 'layout/a*']")
        self.assertNotEqual(settings_faults("layout/vitest.config.ts", wider), [])

    def test_there_is_no_other_vitest_settings_file(self) -> None:
        self.assertEqual(sorted(settings_files(FRONTEND)), sorted(VITEST_INCLUDES))
        others = ["vitest.config.ts", "vitest.config.mjs", "vitest.workspace.json", "layout/x.vitest.config.ts"]
        with tempfile.TemporaryDirectory() as tmp:
            (pathlib.Path(tmp) / "layout").mkdir()
            for other in others:
                (pathlib.Path(tmp) / other).touch()
            self.assertEqual(sorted(settings_files(pathlib.Path(tmp))), sorted(others))

    def test_every_frontend_test_file_is_in_exactly_one_suite(self) -> None:
        found = dict.fromkeys(SUITES, 0)
        for file in test_files(FRONTEND):
            suites = suites_of(file)
            self.assertEqual(len(suites), 1, f"{file} is run by {suites or 'no part of ci.yml'}")
            found[suites[0]] += 1
        for name, count in found.items():
            self.assertGreater(count, 1, name)

    def test_a_test_file_in_another_place_is_noticed(self) -> None:
        places = ["root.test.ts", "scripts/a.test.mjs", "layout/b.test.ts", "src/c.spec.ts"]
        with tempfile.TemporaryDirectory() as tmp:
            for place in places + ["node_modules/x/d.test.js"]:
                file = pathlib.Path(tmp) / place
                file.parent.mkdir(parents=True, exist_ok=True)
                file.touch()
            self.assertEqual(sorted(test_files(pathlib.Path(tmp))), sorted(places))
        for place in places:
            self.assertEqual(suites_of(place), [])


if __name__ == "__main__":
    unittest.main()
