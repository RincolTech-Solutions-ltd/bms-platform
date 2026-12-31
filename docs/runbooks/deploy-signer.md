# Runbook: the image signers (the maintainer's Mac, and the backup on the owner's Linux server)

ADR-040. The cosign private key lives only in the maintainer's Keychain. A launchd agent on the Mac signs
the image digests a deploy run built; no GitHub runner can sign. Since the amendment of 2026-12-26 a backup
signer with its OWN key runs on the owner's always-on Linux server and signs what the Mac has not signed two
minutes after the build, so deploys go live while the Mac is off (section "Backup signer" below). Either
signature is enough for the pointer job, the promote job, the staging host and production: all of them trust
`cosign.pub` and every `cosign.d/*.pub` (in git: `deploy/cosign.pub` and `deploy/cosign.d/backup.pub`). Each signer
skips a digest only when its OWN key already signed it, so the Mac also signs what the backup signed.

## What it does

Every 30 seconds `deploy/signer/bms_signer.py` lists the latest `deploy.yml` runs of this repository
(push to `main`). For a run whose three `Build and push api|web|proxy` jobs succeeded on the runner
`bms-deploy-laptop`, it reads each job's own log for the one `bms-image-digest image=... digest=... revision=...`
line and signs `image@digest` with the Keychain key (`cosign sign --tlog-upload=false`). Before signing it
checks that the commit is on `main`, the revision is the run's commit, the image labels name that commit on
both platforms, and the public half of the Keychain key equals `deploy/cosign.pub` on main. The commit must also have come through a merged pull request (a direct push to `main` is refused; set
`BMS_SIGNER_ALLOW_DIRECT=1` in the agent's environment only on purpose). Anything else is
refused and logged once. A signed run attempt is remembered in `~/bms-ops/signer/state.json` (a re-run is a
new attempt and is signed again). The `staging-pointer`
job then sees the signatures (it verifies with `deploy/cosign.pub` or any `deploy/cosign.d/*.pub`) and moves `staging`.

## Install or update

```sh
brew install crane gh               # once
gh auth status                      # a token with write:packages
deploy/signer/install.sh            # downloads the pinned cosign v2.4.1, copies the script, loads the launchd agent
```

Do not use a newer cosign: v3 writes signatures the staging puller (cosign v2.4.1) cannot read, and it would
mark every release failed for good. `install.sh` installs v2.4.1 into `~/bms-ops/signer/bin` with a pinned hash
and the signer refuses to run with any other version. Re-run `install.sh` after the script changes (the agent
runs the copy, not the repository).

## Check it

- `tail -f ~/bms-ops/signer/signer.log`
- `python3 ~/bms-ops/signer/bms_signer.py --once --dry-run` says what it would sign and signs nothing.
- `launchctl print gui/$(id -u)/com.rindzo.bms-signer | head`
- Verify a digest by hand: `cosign verify --key deploy/cosign.pub --insecure-ignore-tlog=true ghcr.io/rincoltech-solutions-ltd/bms-platform-api@sha256:<digest>`

## When the pointer job times out

The pointer job waits 25 minutes for the images and their signatures and then fails, leaving `staging` where it was; the
staging host then says so in the operator chat (`deploy.md`, "The registry is late"). A signature by a key that is not on main is
waited on too, since the other signer's may follow; the error then says "signed, but by no trusted key". For a job to get no signature in time, BOTH signers must be off or refusing. Causes on the Mac, in order: the Mac is off or asleep, the agent is
not loaded, the Keychain is locked, `gh` is logged out, or the signer refused the run (the log says why, for
example "build ran on ... refused"). On the server: `systemctl status bms-signer`, `journalctl -u bms-signer`
(a refused key file, an expired gh token or gh log token, `deploy/cosign.d/backup.pub` not yet on main). Fix the cause, then
re-run the failed `staging-pointer` job (or the whole run) from the Actions page; nothing needs rebuilding.
The job's notice says which key verified each image.

## Rotate the key

1. `~/bms-ops/signer/bin/cosign generate-key-pair` on the Mac (v2.4.1); store `cosign.key` (base64) and the password in the Keychain items
   `bms-cosign-key` and `bms-cosign-password`; delete the local files.
2. Commit the new `cosign.pub` as `deploy/cosign.pub`, and install it as `/opt/bms/cosign.pub` on the staging
   host (docs/runbooks/provision-host.md section 8.4). Do both before the next deploy: the host marks a release
   failed when the signature does not match the key it holds.
3. Re-run `install.sh` is not needed; the signer reads the Keychain at every pass.

## Remove

`launchctl bootout gui/$(id -u)/com.rindzo.bms-signer; rm ~/Library/LaunchAgents/com.rindzo.bms-signer.plist`

To revoke the Mac key while the backup carries on: first remove `deploy/cosign.pub` from main in a pull request, then
delete `/opt/bms/cosign.pub` on the staging host (the host keeps trusting `/opt/bms/cosign.d/backup.pub`).

## Backup signer (the owner's Linux server)

The same `bms_signer.py`, run by systemd as the dedicated user `bmssigner` (no sudo, no group but its own), with its OWN
key pair, generated on the server. Never copy the Mac's key there: the backup's key must match
`deploy/cosign.d/backup.pub`, and the signer refuses any other. It waits two minutes after the last build job
(`BMS_SIGNER_GRACE_SECONDS`), then signs every digest its own key has not signed yet (a signature by the Mac's key does not
count). So it adds a second signature to every release, also those the Mac signed: harmless, and the pointer job, which
tries `deploy/cosign.pub` first, usually moves on the Mac's signature before the backup's exists. Settings are in `deploy/signer/signer.env`; caps in `deploy/signer/bms-signer.service`
(`MemoryMax=150M`, `CPUQuota=20%`).

### Install (once, as root on the server)

```sh
apt install -y python3 curl                         # Debian or Ubuntu; gh is installed pinned by the script, not from apt
git clone https://github.com/RincolTech-Solutions-ltd/bms-platform.git /root/bms-platform   # or pull an existing checkout
sudo /root/bms-platform/deploy/signer/install-linux.sh
```

The script creates `bmssigner` (nologin shell, locked password, no group but its own; an existing account that differs is
refused), `/home/bmssigner/keys` (700) and `/home/bmssigner/bms-ops/signer` (state), installs cosign v2.4.1, crane v0.20.6
and gh v2.83.2 into root-owned `/opt/bms-signer/bin`, checked against the upstream checksums and re-hashed on every run,
copies the script, settings and unit, and stops there with "installed, NOT started" until the four files below exist AND you pass
`--host-key-installed` (step 3 of "Trust the new key, then start").

### Generate the key pair on the server (once)

```sh
sudo -u bmssigner -H bash -c 'cd ~/keys && umask 077 \
  && head -c 32 /dev/urandom | base64 > cosign.password \
  && COSIGN_PASSWORD="$(cat cosign.password)" /opt/bms-signer/bin/cosign generate-key-pair \
  && chmod 600 cosign.key cosign.password && chmod 644 cosign.pub'
sudo cat /home/bmssigner/keys/cosign.pub            # the public half: safe to copy
```

`cosign.key` and `cosign.password` never leave the server: not into git, a chat, a pull request or a backup outside the
server. Losing them only means generating a new pair and replacing the public half in the two places below.

### The two gh tokens (once, and when they expire)

A classic personal access token of an account that may write the organisation's packages, named for this server, with
an expiry: scope `write:packages` and nothing else. Not the Mac's token. Fine-grained tokens cannot write GHCR packages.

```sh
sudo -u bmssigner -H bash -c 'umask 077; cat > ~/keys/gh-token'    # paste the token, Enter, then Ctrl-D
```

That token cannot read the build logs: GitHub answers 403 "Must have admin rights to Repository", also while the
repository is public. Do not give it `repo` or `public_repo` for that; both can change code. Make a second, fine-grained
token instead: resource owner the organisation, only this repository, permission Actions "Read-only" (Metadata comes with
it), and an expiry.

```sh
sudo -u bmssigner -H bash -c 'umask 077; cat > ~/keys/gh-log-token'
```

The signer gives it to the one call that reads a job log and to nothing else. Both tokens made on 2026-12-26 expire on
2027-03-26. When one has expired the backup signs nothing and says so in its journal; the Mac carries on.

This holds while the repository is public. Should it become private, the first token can no longer read its runs, commits,
pull requests and files, and the backup stops signing (safe, the Mac carries on). Then give the fine-grained token
Contents and Pull requests "Read-only" as well, and let the signer use it for every read of the repository (a code change).

### Trust the new key, then start

In this order; the service must not start before step 1 is done, because the pointer job trusts a key as soon as it
is on main, and the staging host marks a release failed for good when no key IT holds verifies.

1. Install `/home/bmssigner/keys/cosign.pub` on the staging host as `/opt/bms/cosign.d/backup.pub` and check it with
   `cmp` (`docs/runbooks/provision-host.md` section 8.1a). A key the host trusts before git does is harmless.
2. Commit the same file as `deploy/cosign.d/backup.pub` in a pull request and merge it. Until then the signer would refuse
   every run ("does not match deploy/cosign.d/backup.pub on main"). Production picks it up at its next deploy.
3. Run `sudo /root/bms-platform/deploy/signer/install-linux.sh --host-key-installed`: the flag is your confirmation that
   step 1 is done. It checks the four files are owned by `bmssigner` and mode 600, then enables and starts
   `bms-signer.service`. Without the flag it stops and disables the service and says why.

### Check it

- `systemctl status bms-signer` and `journalctl -u bms-signer -f`
- A dry run (stop the service first, or it says "another signer is running"):
  `sudo systemctl stop bms-signer; sudo -u bmssigner -H bash -c 'set -a; . /opt/bms-signer/signer.env; set +a; python3 /opt/bms-signer/bms_signer.py --once --dry-run'; sudo systemctl start bms-signer`
- `systemctl show bms-signer -p MemoryMax -p CPUQuotaPerSecUSec` shows the caps; `systemd-analyze security bms-signer`
  scores the sandbox.
- The first time, confirm the sandbox lets it work: after a pass, `/home/bmssigner/bms-ops/signer/state.json` exists and
  the journal shows no "Operation not permitted" or "Read-only file system". If it does, report it with the line; the
  unit's sandbox (`SystemCallFilter`, `PrivateUsers`, `BindPaths` with `ReadWritePaths`) was checked with
  `systemd-analyze verify`, not on a running systemd.
- To prove it end to end, stop the Mac agent before a merge and watch the pointer job's notice name
  `deploy/cosign.d/backup.pub`.

### Update

Pull the repository and run `install-linux.sh --host-key-installed` again; it re-checks the hashes of cosign, crane and gh,
the `bmssigner` account (groups, home, nologin shell, locked password), replaces the script and the unit and restarts the
service.

### Revoke the backup key

In this order, so no release is stranded between the pointer job (main's keys) and the host (its own keys):

1. `sudo systemctl disable --now bms-signer` on the server.
2. Remove `deploy/cosign.d/backup.pub` from main in a pull request and merge it. From then on the pointer job and promote
   no longer accept the backup key, and production drops it at its next deploy, whatever tag that deploys: both read the
   keys of main's HEAD (`deploy/main-keys.sh`), never the tag's, so releasing an older tag does not re-trust the key.
3. Then delete `/opt/bms/cosign.d/backup.pub` on the staging host.
4. Delete `/home/bmssigner/keys/cosign.key`.

The Mac keeps signing. If the key is compromised, do step 3 at once as well, and if no production deploy is due soon,
delete `/opt/bms/cosign.d/backup.pub` on production by hand too (no later deploy puts it back): a release only the backup
signed then fails closed, which is the safe failure. To rotate instead, generate a new pair as above and replace the two
public copies in the order of "Trust the new key, then start".
