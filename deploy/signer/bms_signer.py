#!/usr/bin/env python3
"""Signs the images a deploy run built, with a cosign key that lives only on the machine that runs this.

ADR-040. This runs on the maintainer's Mac under launchd, with the key in the Keychain, and (ADR-040 amendment
2026-12-26) as a backup signer on the owner's always-on Linux server under systemd, as the user `bmssigner`,
with its OWN key pair in files. It is NOT a GitHub runner and no runner ever holds a key. Every pass it asks GitHub for the latest deploy runs and signs the three image digests of a
run only when ALL of these hold:

  * the run is this repository's `.github/workflows/deploy.yml`, event `push`, branch `main` (the runner
    group that serves `bms-deploy-laptop` also admits nothing else);
  * its head commit is on main (an ancestor of, or equal to, main);
  * the three `Build and push <image>` jobs finished with success, ran on the dedicated runner
    (`bms-deploy-laptop`) and at that commit;
  * each job's own LOG holds exactly one `bms-image-digest image=... digest=... revision=...` line, and the
    revision is the run's head commit. A log cannot be edited after the fact and no other run can write to it;
    annotations are not used because a check run can be updated through the API;
  * the image behind that digest carries the label `org.opencontainers.image.revision` equal to the commit,
    on both the arm64 and the amd64 manifest;
  * the commit came through a merged pull request (GitHub cannot forbid a direct push to main on the free plan);
  * the public half of the signing key equals the trusted public key file on main: `deploy/cosign.pub` for
    the Mac, `deploy/cosign.d/backup.pub` for the backup (BMS_SIGNER_TRUSTED_PUB). A wrong key would make the
    staging host mark every release failed for good.

A signer skips a digest only when it already verifies with its OWN key; a signature by the other signer's key
never counts, because a verifier (the staging host, production) may not trust that key yet or any more, and a
second signature is harmless: cosign keeps both next to the image and every verifier accepts any key it trusts.
So the Mac always adds its signature, even after the backup has signed, and the backup adds its own to what the Mac
signed. The backup waits BMS_SIGNER_GRACE_SECONDS after the last build job before it signs, so on a normal day the
pointer job has already moved on the Mac's signature by then.

It signs `image@digest`, never a tag. The tools are pinned: cosign v2.4.1 is what the staging puller and the
pointer job verify with, and a newer cosign writes a signature format they cannot read.

Secrets are read at signing time and passed to cosign through the environment only: the key and password
come from the Keychain (items bms-cosign-key, base64 of the PEM, and bms-cosign-password), or, when
BMS_SIGNER_KEY_FILE and BMS_SIGNER_PASSWORD_FILE are set, from those two files, which must be regular files of
mode 600 (or stricter) owned by the running user, and never root; the registry login is the `gh` token (from
BMS_SIGNER_GH_TOKEN_FILE when set, under the same rule), written to a private temporary Docker config that is
removed afterwards. Job logs are read with the token of BMS_SIGNER_GH_LOG_TOKEN_FILE when set, which signs in to nothing else. Nothing secret is printed or logged.

Usage:
  bms_signer.py --once            one pass, then exit
  bms_signer.py --loop 30         pass every 30 seconds (launchd KeepAlive)
  bms_signer.py --once --dry-run  say what would be signed, sign nothing
"""
from __future__ import annotations

import argparse
import base64
import calendar
import fcntl
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO = "RincolTech-Solutions-ltd/bms-platform"
WORKFLOW_PATH = ".github/workflows/deploy.yml"
RUNNER_NAME = "bms-deploy-laptop"   # the deploy runner on Jerome's laptop (ADR-040, amendment 2026-10-18)
# GitHub-hosted runners are also trusted while DEPLOY_RUNS_ON points the deploy jobs at them (ADR-040 amendment
# 2026-10-21): a fresh GitHub VM per job, recognised by its runner name AND by labels carrying no "self-hosted".
HOSTED_PREFIX = "GitHub Actions "


def trusted_runner(job: dict) -> bool:
    name = job.get("runner_name") or ""
    labels = job.get("labels") or []
    if name == RUNNER_NAME:
        return True
    return name.startswith(HOSTED_PREFIX) and "self-hosted" not in labels and labels == ["ubuntu-latest"]

IMAGE_PREFIX = "ghcr.io/rincoltech-solutions-ltd/bms-platform"
IMAGES = ("api", "web", "proxy")
MAX_RUN_AGE_SECONDS = 48 * 3600
STATE_DIR = Path(os.environ.get("BMS_SIGNER_STATE", str(Path.home() / "bms-ops" / "signer")))
COSIGN = os.environ.get("BMS_COSIGN", str(STATE_DIR / "bin" / "cosign"))
COSIGN_VERSION = "v2.4.1"
KEY_ITEM = "bms-cosign-key"
PASSWORD_ITEM = "bms-cosign-password"
# The backup signer (ADR-040 amendment 2026-12-26) reads its own key from files instead of the Keychain.
KEY_FILE = os.environ.get("BMS_SIGNER_KEY_FILE", "")
PASSWORD_FILE = os.environ.get("BMS_SIGNER_PASSWORD_FILE", "")
GH_TOKEN_FILE = os.environ.get("BMS_SIGNER_GH_TOKEN_FILE", "")
# A second token, only for reading job logs: GitHub refuses them to a token that holds nothing but write:packages.
GH_LOG_TOKEN_FILE = os.environ.get("BMS_SIGNER_GH_LOG_TOKEN_FILE", "")
# The public key file on main that this signer's key must match, and every key a verifier trusts.
TRUSTED_PUB = os.environ.get("BMS_SIGNER_TRUSTED_PUB", "deploy/cosign.pub")
TRUSTED_PUB_FILES = ("deploy/cosign.pub", "deploy/cosign.d/backup.pub")
GRACE_SECONDS = int(os.environ.get("BMS_SIGNER_GRACE_SECONDS", "0"))   # wait after the last build job (backup: 120)
ALLOW_DIRECT = os.environ.get("BMS_SIGNER_ALLOW_DIRECT") == "1"   # sign a commit that did not come through a merged PR
DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
LOG_LINE_RE = re.compile(r"bms-image-digest image=(\S+) digest=(sha256:[0-9a-f]{64}) revision=([0-9a-f]{40})")


def log(message: str) -> None:
    print(time.strftime("%Y-%m-%dT%H:%M:%S%z"), message, flush=True)


GH_TOKEN: str | None = None   # read from GH_TOKEN_FILE each pass; given to gh only
GH_LOG_TOKEN: str | None = None   # read from GH_LOG_TOKEN_FILE each pass; given only to the call that reads a job log


def run(cmd: list[str], env: dict[str, str] | None = None, timeout: int = 120) -> tuple[int, str, str]:
    merged = dict(os.environ)
    if GH_TOKEN and cmd and cmd[0] == "gh":
        merged["GH_TOKEN"] = GH_TOKEN
    if env:
        merged.update(env)
    try:
        proc = subprocess.run(cmd, env=merged, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return 124, "", "timeout"
    return proc.returncode, proc.stdout, proc.stderr


def gh_api(path: str) -> object | None:
    code, out, err = run(["gh", "api", path])
    if code != 0:
        log(f"gh api {path.split('?')[0]} failed: {err.strip()[:160]}")
        return None
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        return None


def keychain(item: str) -> str | None:
    code, out, _ = run(["security", "find-generic-password", "-s", item, "-w"])
    return out.strip() if code == 0 and out.strip() else None


def private_file(path: str, what: str) -> str | None:
    """The text of a secret file, or None (logged) unless it is a regular file, not a link, of mode 600 or
    stricter, owned by the running user, and that user is not root. The file is opened with O_NOFOLLOW and the
    checks run on the open descriptor (fstat), so a swap between check and read cannot slip a link in."""
    if os.geteuid() == 0:
        log(f"refusing to read the {what} as root: run the signer as its own user (bmssigner)")
        return None
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, "O_CLOEXEC", 0))
    except FileNotFoundError:
        log(f"the {what} file {path} is missing")
        return None
    except OSError:
        log(f"the {what} file {path} cannot be opened (a link?); refusing")
        return None
    refusal = ""
    info = os.fstat(fd)   # before fdopen, which raises on a directory
    if not stat.S_ISREG(info.st_mode):
        refusal = "is not a regular file"
    elif info.st_uid != os.geteuid():
        refusal = "is not owned by the user running the signer"
    elif stat.S_IMODE(info.st_mode) & 0o077:
        refusal = f"is mode {stat.S_IMODE(info.st_mode):o}, readable by others; chmod 600 it"
    if refusal:
        os.close(fd)
        log(f"the {what} file {path} {refusal}; refusing")
        return None
    with os.fdopen(fd, "rb") as handle:
        try:
            return handle.read().decode("utf-8")
        except (OSError, UnicodeDecodeError):
            log(f"the {what} file {path} cannot be read")
            return None


def load_key_files() -> tuple[str, str] | None:
    if not KEY_FILE or not PASSWORD_FILE:
        log("set both BMS_SIGNER_KEY_FILE and BMS_SIGNER_PASSWORD_FILE, or neither (the Keychain)")
        return None
    raw, password = private_file(KEY_FILE, "key"), private_file(PASSWORD_FILE, "password")
    if raw is None or password is None:
        return None
    password = password.rstrip("\r\n")
    if not password:
        log("the password file is empty")
        return None
    pem = raw
    if "BEGIN" not in raw:   # also take base64 of the PEM, as the Keychain item holds it
        try:
            pem = base64.b64decode(raw.strip(), validate=True).decode()
        except Exception:
            pem = ""
    if "BEGIN ENCRYPTED SIGSTORE PRIVATE KEY" not in pem and "BEGIN ENCRYPTED COSIGN PRIVATE KEY" not in pem:
        log("the key file is not a cosign private key")
        return None
    return pem, password


def load_key() -> tuple[str, str] | None:
    if KEY_FILE or PASSWORD_FILE:
        return load_key_files()
    raw, password = keychain(KEY_ITEM), keychain(PASSWORD_ITEM)
    if not raw or not password:
        log("Keychain items for the cosign key are missing or locked")
        return None
    try:
        pem = base64.b64decode(raw).decode()
    except Exception:
        log("the Keychain key is not base64 of a PEM")
        return None
    if "BEGIN ENCRYPTED SIGSTORE PRIVATE KEY" not in pem:
        log("the Keychain key is not a cosign private key")
        return None
    return pem, password


def load_gh_token() -> bool:
    """With BMS_SIGNER_GH_TOKEN_FILE set, the token gh uses comes from that file (else gh's own login)."""
    global GH_TOKEN
    if not GH_TOKEN_FILE:
        return True
    token = private_file(GH_TOKEN_FILE, "gh token")
    GH_TOKEN = token.strip() if token else None
    if not GH_TOKEN:
        log("no gh token: BMS_SIGNER_GH_TOKEN_FILE is unusable or empty")
        return False
    return True


def load_gh_log_token() -> bool:
    """With BMS_SIGNER_GH_LOG_TOKEN_FILE set, job logs are read with that token (else with the same one as the rest)."""
    global GH_LOG_TOKEN
    GH_LOG_TOKEN = None   # never the one of an earlier pass
    if not GH_LOG_TOKEN_FILE:
        return True
    token = private_file(GH_LOG_TOKEN_FILE, "gh log token")
    GH_LOG_TOKEN = token.strip() if token else None
    if not GH_LOG_TOKEN:
        log("no gh log token: BMS_SIGNER_GH_LOG_TOKEN_FILE is unusable or empty")
        return False
    return True


def trusted_pub_ok() -> bool:
    if TRUSTED_PUB not in TRUSTED_PUB_FILES:
        log(f"BMS_SIGNER_TRUSTED_PUB must be one of {', '.join(TRUSTED_PUB_FILES)}, not {TRUSTED_PUB!r}; refusing to sign")
        return False
    return True


def cosign_ok() -> bool:
    code, out, _ = run([COSIGN, "version"])
    if code != 0 or COSIGN_VERSION not in out:
        log(f"cosign {COSIGN_VERSION} is required at {COSIGN} (deploy/signer/install.sh installs it); refusing to sign")
        return False
    return True


def main_sha() -> str | None:
    data = gh_api(f"repos/{REPO}/git/ref/heads/main")
    sha = (data or {}).get("object", {}).get("sha") if isinstance(data, dict) else None
    return sha if isinstance(sha, str) and SHA_RE.match(sha) else None


def is_on_main(sha: str, head: str) -> bool:
    data = gh_api(f"repos/{REPO}/compare/{sha}...{head}")
    return isinstance(data, dict) and data.get("status") in ("ahead", "identical")


def from_merged_pr(sha: str) -> bool:
    """The commit reached main through a merged pull request, not a direct push (the repository is on the free
    plan, so GitHub cannot forbid a direct push to main; the signer refuses to sign one)."""
    data = gh_api(f"repos/{REPO}/commits/{sha}/pulls")
    return isinstance(data, list) and any(p.get("merged_at") and (p.get("base") or {}).get("ref") == "main" for p in data)


def main_public_key(head: str, path: str = "deploy/cosign.pub") -> str | None:
    data = gh_api(f"repos/{REPO}/contents/{path}?ref={head}")
    if not isinstance(data, dict) or "content" not in data:
        return None
    try:
        return base64.b64decode(data["content"]).decode()
    except Exception:
        return None


def squash(text: str) -> str:
    return re.sub(r"\s+", "", text)


def key_matches_trusted(pub: str, head: str) -> bool:
    """The signing key's public half equals TRUSTED_PUB on main; an absent or empty file never matches."""
    published = main_public_key(head, TRUSTED_PUB)
    return bool(published and squash(published) and squash(pub) == squash(published))


def digest_from_log(job_id: int, image: str, sha: str) -> str | None:
    code, out, err = run(["gh", "api", f"repos/{REPO}/actions/jobs/{job_id}/logs"], timeout=180,
                         env={"GH_TOKEN": GH_LOG_TOKEN} if GH_LOG_TOKEN else None)
    if code != 0:
        log(f"job {job_id}: could not read the log: {err.strip()[:120]}")
        return None
    found = LOG_LINE_RE.findall(out)
    if len(found) != 1:
        return None
    found_image, digest, revision = found[0]
    if found_image != image or revision != sha:
        return None
    return digest


def build_digests(run_info: dict, refuse) -> dict[str, str] | None:
    """The three digests the build jobs of this run recorded, or None while anything is missing or wrong."""
    sha = run_info["head_sha"]
    jobs = gh_api(f"repos/{REPO}/actions/runs/{run_info['id']}/jobs?per_page=100&filter=latest")
    if not isinstance(jobs, dict):
        return None
    by_name = {job["name"]: job for job in jobs.get("jobs", [])}
    digests: dict[str, str] = {}
    finished = 0
    for image in IMAGES:
        job = by_name.get(f"Build and push {image}")
        if not job or job.get("status") != "completed" or job.get("conclusion") != "success":
            return None
        if not trusted_runner(job) or job.get("head_sha") != sha:
            refuse(f"{image} build ran on {job.get('runner_name')!r} at {str(job.get('head_sha'))[:7]}")
            return None
        digest = digest_from_log(job["id"], image, sha)
        if digest is None:
            refuse(f"the log of the {image} build does not hold exactly one matching digest line")
            return None
        digests[image] = digest
        try:
            finished = max(finished, calendar.timegm(time.strptime(job.get("completed_at") or "", "%Y-%m-%dT%H:%M:%SZ")))
        except ValueError:
            finished = int(time.time())
    if GRACE_SECONDS and time.time() - finished < GRACE_SECONDS:
        return None   # the backup leaves the first minutes to the Mac; nothing is remembered, the next pass looks again
    return digests


def label_revision(ref: str, platform: str, docker_config: str) -> str | None:
    code, out, _ = run(["crane", "config", "--platform", platform, ref], env={"DOCKER_CONFIG": docker_config})
    if code != 0:
        return None
    try:
        return (json.loads(out).get("config") or {}).get("Labels", {}).get("org.opencontainers.image.revision")
    except json.JSONDecodeError:
        return None


def signed_by_own_key(ref: str, own_pub_file: str, docker_config: str) -> bool:
    """The digest already verifies with THIS signer's own public key. Another signer's signature never counts
    (ADR-040 amendment 2026-12-26): a verifier may not trust that key, and a second signature is harmless."""
    code, _, _ = run(
        [COSIGN, "verify", "--key", own_pub_file, "--insecure-ignore-tlog=true", ref],
        env={"DOCKER_CONFIG": docker_config},
    )
    return code == 0


def process(run_info: dict, key: tuple[str, str], state: dict, dry: bool, head: str) -> None:
    run_id, sha = run_info["id"], run_info["head_sha"]
    marker = f"{run_id}:{run_info.get('run_attempt', 1)}"
    if marker in state["done"]:
        return

    def refuse(reason: str) -> None:
        if state["refused"].get(marker) != reason:
            log(f"run {marker}: {reason}: refused")
            state["refused"][marker] = reason

    if run_info.get("path") != WORKFLOW_PATH or run_info.get("event") != "push" or run_info.get("head_branch") != "main":
        return
    if (run_info.get("repository") or {}).get("full_name") != REPO or not SHA_RE.match(sha):
        return
    digests = build_digests(run_info, refuse)
    if digests is None:
        return
    if not is_on_main(sha, head):
        refuse(f"commit {sha[:7]} is not on main")
        return
    if not ALLOW_DIRECT and not from_merged_pr(sha):
        refuse(f"commit {sha[:7]} did not come through a merged pull request (BMS_SIGNER_ALLOW_DIRECT=1 overrides)")
        return
    pem, password = key
    user_code, user_out, _ = run(["gh", "api", "user", "--jq", ".login"])
    tok_code, token, _ = (0, GH_TOKEN, "") if GH_TOKEN else run(["gh", "auth", "token"])
    if user_code != 0 or tok_code != 0:
        log("no gh login for the registry")
        return
    workdir = tempfile.mkdtemp(prefix="bms-signer-")
    os.chmod(workdir, 0o700)
    try:
        docker_config = os.path.join(workdir, "docker")
        os.makedirs(docker_config, mode=0o700)
        auth = base64.b64encode(f"{user_out.strip()}:{token.strip()}".encode()).decode()
        Path(docker_config, "config.json").write_text(json.dumps({"auths": {"ghcr.io": {"auth": auth}}}))
        os.chmod(Path(docker_config, "config.json"), 0o600)
        env = {"COSIGN_KEY": pem, "COSIGN_PASSWORD": password, "DOCKER_CONFIG": docker_config}
        code, pub, _ = run([COSIGN, "public-key", "--key", "env://COSIGN_KEY"], env=env)
        if code != 0:
            log("cosign could not read the key")
            return
        if not key_matches_trusted(pub, head):
            refuse(f"the signing key does not match {TRUSTED_PUB} on main (rotation not finished, or the public key not committed yet?)")
            return
        own_pub_file = os.path.join(workdir, "own.pub")
        Path(own_pub_file).write_text(pub)
        refs = {image: f"{IMAGE_PREFIX}-{image}@{digest}" for image, digest in digests.items()}
        for image, ref in refs.items():
            for platform in ("linux/arm64", "linux/amd64"):
                if label_revision(ref, platform, docker_config) != sha:
                    refuse(f"{image} {platform} image labels do not name {sha[:7]}")
                    return
        for image, ref in refs.items():
            if signed_by_own_key(ref, own_pub_file, docker_config):
                continue
            if dry:
                log(f"DRY RUN: would sign {ref}")
                continue
            code, _, err = run([COSIGN, "sign", "--key", "env://COSIGN_KEY", "--tlog-upload=false", "--yes", ref], env=env, timeout=300)
            if code != 0:
                log(f"run {marker}: signing {image} failed: {err.strip()[-200:]}")
                return
            log(f"run {marker}: signed {image} {digests[image][:19]} for {sha[:7]}")
        if not dry:
            state["done"][marker] = {"sha": sha, "at": int(time.time()), "digests": digests}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def one_pass(dry: bool) -> None:
    state_file = STATE_DIR / "state.json"
    state: dict = {"done": {}, "refused": {}}
    if state_file.exists():
        try:
            state.update(json.loads(state_file.read_text()))
        except json.JSONDecodeError:
            pass
    if not load_gh_token() or not load_gh_log_token():
        return
    listing = gh_api(f"repos/{REPO}/actions/workflows/deploy.yml/runs?event=push&branch=main&per_page=10")
    if not isinstance(listing, dict):
        return
    if not cosign_ok() or not trusted_pub_ok():
        return
    key = load_key()
    if key is None:
        return
    head = main_sha()
    if head is None:
        return
    now = time.time()
    for run_info in listing.get("workflow_runs", []):
        if run_info.get("conclusion") in ("failure", "cancelled", "skipped"):
            continue
        created = run_info.get("created_at", "")
        try:
            age = now - calendar.timegm(time.strptime(created, "%Y-%m-%dT%H:%M:%SZ"))
        except ValueError:
            continue
        if age > MAX_RUN_AGE_SECONDS:
            continue
        try:
            process(run_info, key, state, dry, head)
        except Exception as exc:  # one bad run must not stop the others
            log(f"run {run_info.get('id')}: {type(exc).__name__}: {str(exc)[:160]}")
    if not dry:
        state["done"] = dict(list(state["done"].items())[-50:])
        state["refused"] = dict(list(state["refused"].items())[-50:])
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(state))
        tmp.replace(state_file)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--loop", type=int, metavar="SECONDS")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if not args.once and not args.loop:
        parser.error("give --once or --loop SECONDS")
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    lock = open(STATE_DIR / "signer.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log("another signer is running")
        return 1
    while True:
        try:
            one_pass(args.dry_run)
        except Exception as exc:  # a bad pass must not stop the loop
            log(f"pass failed: {type(exc).__name__}: {str(exc)[:160]}")
        if args.once:
            return 0
        time.sleep(args.loop)


if __name__ == "__main__":
    sys.exit(main())
