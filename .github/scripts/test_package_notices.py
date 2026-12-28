#!/usr/bin/env python3
"""Tests of package_notices.py (ADR-245) with a stand-in npm and gh: what each answer of npm does to the issue and to the run."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent / "package_notices.py"
NPM = '#!/bin/sh\ncat "$STAND_IN/audit.json"\nexit 1\n'
GH = """#!/bin/sh
echo "$1 $2 $3" >> "$STAND_IN/calls"
if [ "$GH_FAILS" = "$1 $2" ]; then exit 1; fi
if [ "$1 $2" = "issue list" ]; then echo "$OPEN_ISSUE"; fi
case "$*" in *"--body-file -"*) cat > "$STAND_IN/body" ;; esac
"""


def notice(severity, name="example-package", number=1):
    return {"name": name, "severity": severity, "range": "<2.0.0", "url": f"https://github.com/advisories/GHSA-{number}", "title": "Not to be copied"}


def audit(*notices, high=0, critical=0):
    packages = {n["name"]: {"via": [n]} for n in notices}
    packages["parent"] = {"via": [n["name"] for n in notices]}
    return {"vulnerabilities": packages, "metadata": {"vulnerabilities": {"moderate": 0, "high": high, "critical": critical}}}


class PackageNotices(unittest.TestCase):
    def run_with(self, answer, open_issue="", gh_fails=""):
        with tempfile.TemporaryDirectory() as folder:
            box = pathlib.Path(folder)
            (box / "frontend").mkdir()
            (box / "audit.json").write_text(answer if isinstance(answer, str) else json.dumps(answer))
            for name, text in (("npm", NPM), ("gh", GH)):
                (box / name).write_text(text)
                (box / name).chmod(0o755)
            env = {**os.environ, "PATH": f"{box}:{os.environ['PATH']}", "STAND_IN": folder, "OPEN_ISSUE": open_issue, "GH_FAILS": gh_fails,
                   "REPO": "example/repo", "GITHUB_SERVER_URL": "https://github.com", "GITHUB_RUN_ID": "1"}
            done = subprocess.run([sys.executable, str(SCRIPT)], cwd=box, env=env, capture_output=True, text=True)
            read = lambda name: (box / name).read_text() if (box / name).exists() else ""
            return done.returncode, read("calls").splitlines(), read("body"), done.stdout

    def test_a_finding_opens_one_issue_and_ends_green(self):
        code, calls, body, _ = self.run_with(audit(notice("high"), notice("critical", "other", 2), high=2, critical=1))
        self.assertEqual((0, ["issue list --repo", "label create security-notice", "issue create --repo"]), (code, calls))
        self.assertLess(body.index("`other` | critical"), body.index("`example-package` | high"))
        self.assertNotIn("Not to be copied", body)

    def test_a_finding_updates_the_open_issue_and_ends_green(self):
        code, calls, body, _ = self.run_with(audit(notice("high"), high=1), open_issue="77")
        self.assertEqual((0, ["issue list --repo", "issue edit 77", "issue comment 77"]), (code, calls))
        self.assertIn("GHSA-1", body)

    def test_a_week_with_none_closes_the_open_issue(self):
        code, calls, _, _ = self.run_with(audit(notice("moderate")), open_issue="77")
        self.assertEqual((0, ["issue list --repo", "issue close 77"]), (code, calls))

    def test_a_week_with_none_and_no_issue_does_nothing(self):
        code, calls, _, _ = self.run_with(audit())
        self.assertEqual((0, ["issue list --repo"]), (code, calls))

    def test_totals_that_the_list_does_not_show_are_red_and_touch_no_issue(self):
        for answer in (audit(notice("HIGH"), high=1), audit(critical=1)):
            code, calls, _, out = self.run_with(answer, open_issue="77")
            self.assertEqual((1, []), (code, calls))
            self.assertIn("::error::Nothing was checked", out)

    def test_no_answer_is_red_and_touches_no_issue(self):
        unreachable = {"message": "connect ECONNREFUSED", "error": {"summary": "", "detail": ""}}
        for answer in ("", "[]", unreachable, {"metadata": {"vulnerabilities": {"high": 0, "critical": 0}}}, {"vulnerabilities": {}, "metadata": {"vulnerabilities": {}}}):
            code, calls, _, _ = self.run_with(answer, open_issue="77")
            self.assertEqual((1, []), (code, calls), answer)

    def test_an_issue_that_cannot_be_filed_is_red(self):
        code, _, _, _ = self.run_with(audit(notice("high"), high=1), gh_fails="issue create")
        self.assertNotEqual(0, code)


if __name__ == "__main__":
    unittest.main()
