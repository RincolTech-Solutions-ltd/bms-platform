#!/usr/bin/env python3
"""Tests for deploy/signer/bms_signer.py (ADR-040 and its amendment of 2026-12-26, issue #1580): the backup signer's key and
token files, the trusted public key check, and that a signer skips a digest only when its OWN key already signed it. No network,
no cosign, no GitHub: gh, cosign and crane are replaced by fakes, and every key below is made up.
Run: python3 deploy/tests/signer-test.py"""
import base64
import contextlib
import importlib.util
import io
import json
import os
import pathlib
import tempfile
import time
import unittest
from unittest import mock

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "signer" / "bms_signer.py"
FAKE_PEM = "-----BEGIN ENCRYPTED SIGSTORE PRIVATE KEY-----\nZmFicmljYXRlZA==\n-----END ENCRYPTED SIGSTORE PRIVATE KEY-----\n"
MAC_PUB = "-----BEGIN PUBLIC KEY-----\nTUFDLWZhYnJpY2F0ZWQ=\n-----END PUBLIC KEY-----\n"
BACKUP_PUB = "-----BEGIN PUBLIC KEY-----\nQkFDS1VQLWZhYnJpY2F0ZWQ=\n-----END PUBLIC KEY-----\n"
SHA = "a" * 40
HEAD = "b" * 40


def load(state_dir: str):
    with mock.patch.dict(os.environ, {"BMS_SIGNER_STATE": state_dir}):
        spec = importlib.util.spec_from_file_location("bms_signer_under_test", SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)
        self.signer = load(str(self.dir / "state"))
        self.logs = io.StringIO()
        self.out = contextlib.redirect_stdout(self.logs)
        self.out.__enter__()
        # The signer refuses root. The tests may run as root in a container, so they say who the "running user" is.
        self.uid = os.getuid()
        self.as_user = mock.patch.object(self.signer.os, "geteuid", return_value=self.uid if self.uid != 0 else 4242)
        self.as_user.start()

    def tearDown(self):
        self.as_user.stop()
        self.out.__exit__(None, None, None)
        self.tmp.cleanup()

    def secret(self, name: str, text: str, mode: int = 0o600) -> str:
        path = self.dir / name
        path.write_text(text)
        os.chmod(path, mode)
        if self.uid == 0:
            os.chown(path, 4242, 4242)
        return str(path)

    def files(self, key: str, password: str):
        self.signer.KEY_FILE, self.signer.PASSWORD_FILE = key, password


class KeyFiles(Base):
    def test_a_pem_key_file_and_password_file_of_mode_600_load(self):
        self.files(self.secret("cosign.key", FAKE_PEM), self.secret("cosign.password", "made-up\n"))
        self.assertEqual(self.signer.load_key(), (FAKE_PEM, "made-up"))

    def test_base64_of_the_pem_also_loads(self):
        self.files(self.secret("cosign.key", base64.b64encode(FAKE_PEM.encode()).decode()), self.secret("pw", "made-up"))
        self.assertEqual(self.signer.load_key(), (FAKE_PEM, "made-up"))

    def test_mode_400_is_strict_enough(self):
        self.files(self.secret("cosign.key", FAKE_PEM, 0o400), self.secret("pw", "made-up", 0o400))
        self.assertIsNotNone(self.signer.load_key())

    def test_a_group_readable_key_is_refused(self):
        self.files(self.secret("cosign.key", FAKE_PEM, 0o640), self.secret("pw", "made-up"))
        self.assertIsNone(self.signer.load_key())
        self.assertIn("readable by others", self.logs.getvalue())

    def test_a_world_readable_password_is_refused(self):
        self.files(self.secret("cosign.key", FAKE_PEM), self.secret("pw", "made-up", 0o644))
        self.assertIsNone(self.signer.load_key())
        self.assertIn("mode 644", self.logs.getvalue())

    def test_a_link_is_refused_even_to_a_good_file(self):
        target = self.secret("real.key", FAKE_PEM)
        link = self.dir / "cosign.key"
        link.symlink_to(target)
        self.files(str(link), self.secret("pw", "made-up"))
        self.assertIsNone(self.signer.load_key())
        self.assertIn("a link?", self.logs.getvalue())

    def test_the_file_is_opened_without_following_links_and_checked_on_the_descriptor(self):
        opened, checked = [], []
        real_open, real_fstat = os.open, os.fstat
        with mock.patch.object(self.signer.os, "open", side_effect=lambda p, f, *a: opened.append(f) or real_open(p, f, *a)), \
                mock.patch.object(self.signer.os, "fstat", side_effect=lambda fd: checked.append(fd) or real_fstat(fd)), \
                mock.patch.object(self.signer.os, "lstat", side_effect=AssertionError("lstat then open is racy")):
            self.assertEqual(self.signer.private_file(self.secret("pw", "made-up"), "password"), "made-up")
        self.assertTrue(opened and opened[0] & os.O_NOFOLLOW)
        self.assertEqual(len(checked), 1)

    def test_a_fifo_is_refused_without_blocking(self):
        fifo = self.dir / "pw"
        os.mkfifo(fifo, 0o600)
        if self.uid == 0:
            os.chown(fifo, 4242, 4242)
        self.assertIsNone(self.signer.private_file(str(fifo), "password"))
        self.assertIn("not a regular file", self.logs.getvalue())

    def test_a_file_owned_by_someone_else_is_refused(self):
        self.files(self.secret("cosign.key", FAKE_PEM), self.secret("pw", "made-up"))
        with mock.patch.object(self.signer.os, "geteuid", return_value=4343):
            self.assertIsNone(self.signer.load_key())
        self.assertIn("not owned by the user running the signer", self.logs.getvalue())

    def test_root_is_refused(self):
        self.files(self.secret("cosign.key", FAKE_PEM), self.secret("pw", "made-up"))
        with mock.patch.object(self.signer.os, "geteuid", return_value=0):
            self.assertIsNone(self.signer.load_key())
        self.assertIn("as root", self.logs.getvalue())

    def test_a_missing_file_is_refused(self):
        self.files(str(self.dir / "absent.key"), self.secret("pw", "made-up"))
        self.assertIsNone(self.signer.load_key())
        self.assertIn("missing", self.logs.getvalue())

    def test_one_of_the_two_variables_alone_is_refused(self):
        self.files(self.secret("cosign.key", FAKE_PEM), "")
        with mock.patch.object(self.signer, "keychain") as keychain:
            self.assertIsNone(self.signer.load_key())
        keychain.assert_not_called()
        self.assertIn("both", self.logs.getvalue())

    def test_a_file_that_is_not_a_cosign_key_is_refused(self):
        self.files(self.secret("cosign.key", "-----BEGIN OPENSSH PRIVATE KEY-----\nx\n"), self.secret("pw", "made-up"))
        self.assertIsNone(self.signer.load_key())
        self.assertIn("not a cosign private key", self.logs.getvalue())

    def test_an_empty_password_is_refused(self):
        self.files(self.secret("cosign.key", FAKE_PEM), self.secret("pw", "\n"))
        self.assertIsNone(self.signer.load_key())

    def test_with_no_files_the_keychain_is_used_as_before(self):
        self.files("", "")
        values = {"bms-cosign-key": base64.b64encode(FAKE_PEM.encode()).decode(), "bms-cosign-password": "made-up"}
        with mock.patch.object(self.signer, "keychain", side_effect=values.get):
            self.assertEqual(self.signer.load_key(), (FAKE_PEM, "made-up"))


class GhToken(Base):
    def test_the_token_file_must_be_private(self):
        self.signer.GH_TOKEN_FILE = self.secret("gh-token", "ghp_fabricated", 0o644)
        self.assertFalse(self.signer.load_gh_token())
        self.assertIsNone(self.signer.GH_TOKEN)

    def test_the_token_goes_to_gh_and_to_nothing_else(self):
        self.signer.GH_TOKEN_FILE = self.secret("gh-token", "ghp_fabricated\n")
        self.assertTrue(self.signer.load_gh_token())
        seen = {}

        def fake_run(cmd, env, **_):
            seen[cmd[0]] = env.get("GH_TOKEN")
            return mock.Mock(returncode=0, stdout="", stderr="")

        with mock.patch.dict(os.environ, {}, clear=False), mock.patch.object(self.signer.subprocess, "run", side_effect=fake_run):
            os.environ.pop("GH_TOKEN", None)
            self.signer.run(["gh", "api", "user"])
            self.signer.run(["cosign", "version"])
        self.assertEqual(seen, {"gh": "ghp_fabricated", "cosign": None})

    def test_the_log_token_file_must_be_private(self):
        self.signer.GH_LOG_TOKEN_FILE = self.secret("gh-log-token", "github_pat_fabricated", 0o644)
        self.assertFalse(self.signer.load_gh_log_token())
        self.assertIsNone(self.signer.GH_LOG_TOKEN)

    def test_an_unusable_log_token_file_never_leaves_an_older_token_in_use(self):
        (self.dir / "folder").mkdir()
        for path in (self.secret("empty", "  \n"), str(self.dir / "absent"), str(self.dir / "folder")):
            self.signer.GH_LOG_TOKEN = "github_pat_older"
            self.signer.GH_LOG_TOKEN_FILE = path
            self.assertFalse(self.signer.load_gh_log_token(), path)
            self.assertFalse(self.signer.GH_LOG_TOKEN, path)

    def test_a_missing_log_token_file_stops_the_pass_before_any_call(self):
        self.signer.GH_TOKEN_FILE = self.secret("gh-token", "ghp_fabricated")
        self.signer.GH_LOG_TOKEN_FILE = str(self.dir / "absent")
        with mock.patch.object(self.signer.subprocess, "run", side_effect=AssertionError("called")):
            self.signer.one_pass(dry=True)

    def test_the_log_token_reads_job_logs_and_nothing_else(self):
        self.signer.GH_TOKEN_FILE = self.secret("gh-token", "ghp_fabricated")
        self.signer.GH_LOG_TOKEN_FILE = self.secret("gh-log-token", "github_pat_fabricated\n")
        self.assertTrue(self.signer.load_gh_token())
        self.assertTrue(self.signer.load_gh_log_token())
        seen = []

        def fake(cmd, env, **_kwargs):
            seen.append((" ".join(cmd), env.get("GH_TOKEN")))
            return self.signer.subprocess.CompletedProcess(cmd, 0, "{}", "")

        with mock.patch.dict(os.environ):
            os.environ.pop("GH_TOKEN", None)
            with mock.patch.object(self.signer.subprocess, "run", fake):
                self.signer.digest_from_log(7, "api", "a" * 40)
                self.signer.gh_api("repos/x/actions/runs/7/jobs")
                self.signer.run(["cosign", "version"])
        self.assertEqual([token for _cmd, token in seen], ["github_pat_fabricated", "ghp_fabricated", None])
        self.assertTrue(seen[0][0].endswith("/actions/jobs/7/logs"))

    def test_without_a_log_token_the_log_is_read_with_the_same_token_as_the_rest(self):
        self.signer.GH_TOKEN_FILE = self.secret("gh-token", "ghp_fabricated")
        self.signer.GH_LOG_TOKEN_FILE = ""
        self.assertTrue(self.signer.load_gh_token())
        self.assertTrue(self.signer.load_gh_log_token())
        with mock.patch.object(self.signer.subprocess, "run") as called:
            called.return_value = self.signer.subprocess.CompletedProcess([], 0, "", "")
            self.signer.digest_from_log(7, "api", "a" * 40)
        self.assertEqual(called.call_args.kwargs["env"]["GH_TOKEN"], "ghp_fabricated")

    def test_without_a_token_file_gh_keeps_its_own_login(self):
        self.signer.GH_TOKEN_FILE = ""
        self.assertTrue(self.signer.load_gh_token())
        self.assertIsNone(self.signer.GH_TOKEN)


class TrustedPub(Base):
    def contents(self, files: dict):
        def fake(path):
            for name, text in files.items():
                if path.startswith(f"repos/{self.signer.REPO}/contents/{name}?ref="):
                    return None if text is None else {"content": base64.b64encode(text.encode()).decode()}
            return None
        return mock.patch.object(self.signer, "gh_api", side_effect=fake)

    def test_the_mac_checks_deploy_cosign_pub_by_default(self):
        self.assertEqual(self.signer.TRUSTED_PUB, "deploy/cosign.pub")
        with self.contents({"deploy/cosign.pub": MAC_PUB, "deploy/cosign.d/backup.pub": BACKUP_PUB}):
            self.assertTrue(self.signer.key_matches_trusted(MAC_PUB, HEAD))
            self.assertFalse(self.signer.key_matches_trusted(BACKUP_PUB, HEAD))

    def test_the_backup_checks_deploy_cosign_d_backup_pub(self):
        self.signer.TRUSTED_PUB = "deploy/cosign.d/backup.pub"
        with self.contents({"deploy/cosign.pub": MAC_PUB, "deploy/cosign.d/backup.pub": BACKUP_PUB}):
            self.assertTrue(self.signer.key_matches_trusted(BACKUP_PUB, HEAD))
            self.assertFalse(self.signer.key_matches_trusted(MAC_PUB, HEAD))

    def test_an_absent_or_empty_backup_pub_matches_nothing(self):
        self.signer.TRUSTED_PUB = "deploy/cosign.d/backup.pub"
        with self.contents({"deploy/cosign.pub": MAC_PUB, "deploy/cosign.d/backup.pub": None}):
            self.assertFalse(self.signer.key_matches_trusted(BACKUP_PUB, HEAD))
        with self.contents({"deploy/cosign.pub": MAC_PUB, "deploy/cosign.d/backup.pub": "\n"}):
            self.assertFalse(self.signer.key_matches_trusted("", HEAD))
            self.assertFalse(self.signer.key_matches_trusted(BACKUP_PUB, HEAD))

    def test_there_is_no_cross_key_shortcut_left(self):
        self.assertFalse(hasattr(self.signer, "trusted_pub_texts"))
        self.assertFalse(hasattr(self.signer, "signed_already"))

    def test_any_other_trusted_pub_path_is_refused(self):
        self.signer.TRUSTED_PUB = "deploy/../somewhere.pub"
        self.assertFalse(self.signer.trusted_pub_ok())
        self.signer.TRUSTED_PUB = "deploy/cosign-backup.pub"   # the old layout is gone
        self.assertFalse(self.signer.trusted_pub_ok())
        self.signer.TRUSTED_PUB = "deploy/cosign.d/backup.pub"
        self.assertTrue(self.signer.trusted_pub_ok())


class SignOnce(Base):
    """One run through process() with fakes: what gets signed, and what is refused."""

    def setUp(self):
        super().setUp()
        self.signer.TRUSTED_PUB = "deploy/cosign.d/backup.pub"
        self.signer.GH_TOKEN = None
        self.signed_by = {}       # ref -> the pub texts it verifies with
        self.sign_calls = []
        self.repo = {"deploy/cosign.pub": MAC_PUB, "deploy/cosign.d/backup.pub": BACKUP_PUB}
        self.key_pub = BACKUP_PUB

    def fake_gh_api(self, path):
        repo = f"repos/{self.signer.REPO}/"
        if path.startswith(repo + "contents/"):
            name = path[len(repo + "contents/"):].split("?")[0]
            text = self.repo.get(name)
            return None if text is None else {"content": base64.b64encode(text.encode()).decode()}
        if path.startswith(repo + "compare/"):
            return {"status": "ahead"}
        if path.endswith("/pulls"):
            return [{"merged_at": "2026-12-26T07:00:00Z", "base": {"ref": "main"}}]
        if "/jobs" in path:
            done = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 3600))
            return {"jobs": [{"name": f"Build and push {image}", "id": n, "status": "completed", "conclusion": "success",
                              "runner_name": "bms-deploy-laptop", "labels": [], "head_sha": SHA, "completed_at": done}
                             for n, image in enumerate(self.signer.IMAGES)]}
        raise AssertionError(path)

    def fake_run(self, cmd, env=None, timeout=120):
        if cmd[:3] == ["gh", "api", "user"]:
            return 0, "made-up-login\n", ""
        if cmd[:3] == ["gh", "auth", "token"]:
            return 0, "ghp_fabricated\n", ""
        if cmd[0] == "crane":
            return 0, '{"config": {"Labels": {"org.opencontainers.image.revision": "%s"}}}' % SHA, ""
        if cmd[1] == "public-key":
            return 0, self.key_pub, ""
        if cmd[1] == "verify":
            text = pathlib.Path(cmd[3]).read_text()
            return (0 if text in self.signed_by.get(cmd[-1], ()) else 1), "", ""
        if cmd[1] == "sign":
            self.sign_calls.append(cmd[-1])
            return 0, "", ""
        raise AssertionError(cmd)

    def process(self):
        state = {"done": {}, "refused": {}}
        run_info = {"id": 7, "run_attempt": 1, "head_sha": SHA, "path": self.signer.WORKFLOW_PATH, "event": "push",
                    "head_branch": "main", "repository": {"full_name": self.signer.REPO}}
        with mock.patch.object(self.signer, "gh_api", side_effect=self.fake_gh_api), \
                mock.patch.object(self.signer, "run", side_effect=self.fake_run), \
                mock.patch.object(self.signer, "digest_from_log", side_effect=lambda job, image, sha: "sha256:" + str(job) * 64):
            self.signer.process(run_info, (FAKE_PEM, "made-up"), state, False, HEAD)
        return state

    def refs(self):
        return [f"{self.signer.IMAGE_PREFIX}-{image}@sha256:{str(n) * 64}" for n, image in enumerate(self.signer.IMAGES)]

    def test_the_backup_signs_what_nobody_signed(self):
        state = self.process()
        self.assertEqual(self.sign_calls, self.refs())
        self.assertIn("7:1", state["done"])

    def test_the_registry_never_sees_the_log_token_and_nothing_prints_a_token(self):
        self.signer.GH_TOKEN, self.signer.GH_LOG_TOKEN = "ghp_fabricated", "github_pat_fabricated"
        passwords = set()
        plain = self.fake_run

        def looking(cmd, env=None, timeout=120):
            if env and "DOCKER_CONFIG" in env:
                config = json.loads(pathlib.Path(env["DOCKER_CONFIG"], "config.json").read_text())
                passwords.add(base64.b64decode(config["auths"]["ghcr.io"]["auth"]).decode().split(":", 1)[1])
                self.assertNotIn("github_pat_fabricated", list(env.values()))
            return plain(cmd, env, timeout)

        self.fake_run = looking
        self.process()
        self.assertEqual(self.sign_calls, self.refs())
        self.assertEqual(passwords, {"ghp_fabricated"})
        self.assertNotIn("fabricated", self.logs.getvalue())

    def test_the_backup_skips_only_what_its_own_key_signed(self):
        refs = self.refs()
        self.signed_by[refs[0]] = (BACKUP_PUB,)
        self.signed_by[refs[1]] = (MAC_PUB,)   # the Mac's signature does not count for the backup
        self.process()
        self.assertEqual(self.sign_calls, refs[1:])

    def test_the_mac_signs_again_what_the_backup_signed(self):
        # Review finding 1 and 2: production or the staging host may not trust the backup key, so the Mac always adds its own.
        self.signer.TRUSTED_PUB, self.key_pub = "deploy/cosign.pub", MAC_PUB
        for ref in self.refs():
            self.signed_by[ref] = (BACKUP_PUB,)
        state = self.process()
        self.assertEqual(self.sign_calls, self.refs())
        self.assertIn("7:1", state["done"])

    def test_the_mac_skips_only_what_its_own_key_signed(self):
        self.signer.TRUSTED_PUB, self.key_pub = "deploy/cosign.pub", MAC_PUB
        refs = self.refs()
        self.signed_by[refs[0]] = (MAC_PUB,)
        self.signed_by[refs[1]] = (MAC_PUB, BACKUP_PUB)
        self.signed_by[refs[2]] = (BACKUP_PUB,)
        self.process()
        self.assertEqual(self.sign_calls, refs[2:])

    def test_only_the_own_public_key_is_ever_given_to_verify(self):
        seen = []
        original = self.fake_run

        def spy(cmd, env=None, timeout=120):
            if cmd[1] == "verify":
                seen.append(pathlib.Path(cmd[3]).read_text())
            return original(cmd, env, timeout)

        self.fake_run = spy
        self.process()
        self.assertEqual(set(seen), {BACKUP_PUB})

    def test_the_backup_refuses_while_its_public_key_is_not_on_main(self):
        del self.repo["deploy/cosign.d/backup.pub"]
        state = self.process()
        self.assertEqual(self.sign_calls, [])
        self.assertIn("does not match deploy/cosign.d/backup.pub on main", state["refused"]["7:1"])

    def test_the_backup_refuses_with_a_key_that_is_not_its_own(self):
        self.key_pub = MAC_PUB   # someone copied the Mac key to the server
        state = self.process()
        self.assertEqual(self.sign_calls, [])
        self.assertIn("does not match", state["refused"]["7:1"])

    def test_the_grace_leaves_a_fresh_build_to_the_mac(self):
        self.signer.GRACE_SECONDS = 7200   # the fake builds finished an hour ago
        state = self.process()
        self.assertEqual(self.sign_calls, [])
        self.assertEqual(state, {"done": {}, "refused": {}})
        self.signer.GRACE_SECONDS = 120
        self.process()
        self.assertEqual(self.sign_calls, self.refs())

    def test_the_existing_checks_still_refuse(self):
        original = self.fake_gh_api
        self.fake_gh_api = lambda path: [] if path.endswith("/pulls") else original(path)
        state = self.process()
        self.assertEqual(self.sign_calls, [])
        self.assertIn("did not come through a merged pull request", state["refused"]["7:1"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
