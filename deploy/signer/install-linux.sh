#!/bin/bash
# Installs the BACKUP image signer on the owner's always-on Linux server (ADR-040 amendment 2026-12-26,
# docs/runbooks/deploy-signer.md, "Backup signer"). Run as root (sudo) from a checkout of this repository; safe to run again
# after the script changes (the service runs the installed copy, not the checkout).
#
#   sudo deploy/signer/install-linux.sh                       installs, never starts the service
#   sudo deploy/signer/install-linux.sh --host-key-installed  also starts it, once the four files of keys/ exist AND the
#                                                             operator has installed the backup public key on the staging
#                                                             host as /opt/bms/cosign.d/backup.pub (runbook step 4)
#
# The service must not sign before the staging host trusts its key: the pointer job trusts deploy/cosign.d/backup.pub on
# main, so a backup signature there would move `staging` to a release the host then marks failed for good.
#
# What it sets up:
#   * the user bmssigner (system user, shell nologin, password locked, no sudo, not in docker, adm or wheel), home
#     /home/bmssigner (700);
#   * /home/bmssigner/keys (700) for the key, its password and the two gh tokens, which a human puts there (never this script);
#   * /home/bmssigner/bms-ops/signer for the signer's state;
#   * /opt/bms-signer (root-owned, read-only to bmssigner): bms_signer.py, signer.env, and the pinned tools cosign v2.4.1,
#     crane v0.20.6 and gh v2.83.2, each checked against a hash kept in this file on EVERY run (also when already
#     installed), and downloaded again (and checked against the upstream checksum) when the installed file does not match;
#   * /etc/systemd/system/bms-signer.service: a long-running service, MemoryMax=150M, CPUQuota=20%. It is started only with
#     --host-key-installed and once the four files of keys/ exist; otherwise it is stopped and disabled.
#
# cosign must be v2.4.1, the version the staging puller and the pointer job verify with: a newer cosign (v3) writes signatures
# in a format they cannot read, and the puller would then mark every release failed for good. gh holds a token that may write
# packages, so it is pinned the same way, not taken from the distribution; its token comes from a file, not `gh auth login`.
set -euo pipefail
die() { echo "install-linux.sh: $*" >&2; exit 1; }
[ "$(uname -s)" = "Linux" ] || die "this is the Linux installer; the Mac uses deploy/signer/install.sh"
[ "$(id -u)" = "0" ] || die "run as root (sudo); the signer itself runs as bmssigner, never root"
HOST_KEY_INSTALLED=""
for arg in "$@"; do
  case "$arg" in
    --host-key-installed) HOST_KEY_INSTALLED=yes ;;
    *) die "unknown argument: $arg (the only one is --host-key-installed)" ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIGNER_USER="bmssigner"
SIGNER_HOME="/home/${SIGNER_USER}"
OPT="/opt/bms-signer"
UNIT="/etc/systemd/system/bms-signer.service"
COSIGN_VERSION="v2.4.1"
CRANE_VERSION="v0.20.6"
GH_VERSION="v2.83.2"
# The archive hashes equal the upstream release checksum files (cosign_checksums.txt of cosign v2.4.1, checksums.txt of
# go-containerregistry v0.20.6, gh_2.83.2_checksums.txt), checked 2026-12-26. *_BIN_SHA256 is the binary inside that verified
# archive, so an installed binary can be checked on every run without downloading again. cosign's asset is the binary itself.
case "$(uname -m)" in
  x86_64)
    COSIGN_ASSET="cosign-linux-amd64"; COSIGN_SHA256="8b24b946dd5809c6bd93de08033bcf6bc0ed7d336b7785787c080f574b89249b"
    CRANE_ASSET="go-containerregistry_Linux_x86_64.tar.gz"; CRANE_SHA256="c1d593d01551f2c9a3df5ca0a0be4385a839bd9b86d4a76e18d7b17d16559127"
    CRANE_BIN_SHA256="37bb5678107d75ef368793655ac8a6885d984733a1d5696150207ed3befd3ed3"
    GH_ARCH="amd64"; GH_SHA256="ca6e7641214fbd0e21429cec4b64a7ba626fd946d8f9d6d191467545b092015e"
    GH_BIN_SHA256="acfb606678483e6bff6f7de4598036351d907ba088a72903b69bff57268d596c" ;;
  aarch64|arm64)
    COSIGN_ASSET="cosign-linux-arm64"; COSIGN_SHA256="3b2e2e3854d0356c45fe6607047526ccd04742d20bd44afb5be91fa2a6e7cb4a"
    CRANE_ASSET="go-containerregistry_Linux_arm64.tar.gz"; CRANE_SHA256="fc0515857bc38e4ddd2d37a5ab03fb5959449c7b2d4ad759bcc1174ac0cad91b"
    CRANE_BIN_SHA256="5b4a1b2f1f52335e07530c73a820b89c6194c426724eb92bc074a890eb357aac"
    GH_ARCH="arm64"; GH_SHA256="b1a0c0a0fcf18524e36996caddc92a062355ed014defc836203fe20fba75a38e"
    GH_BIN_SHA256="dc2f00fea6f54a2287f1fc2955fb0c592c20d1f1127933c24a8a80ddee47bf8a" ;;
  *) die "unsupported architecture $(uname -m)" ;;
esac

for tool in python3 curl sha256sum tar systemctl useradd install passwd getent; do
  command -v "$tool" > /dev/null || die "missing: $tool"
done
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' || die "python3 3.8 or newer is needed"
[ -x /usr/bin/python3 ] || die "the unit runs /usr/bin/python3, which is missing"

# The user: created once; refused if it already has more than its own group.
if ! id "$SIGNER_USER" > /dev/null 2>&1; then
  useradd --system --user-group --create-home --home-dir "$SIGNER_HOME" --shell /usr/sbin/nologin "$SIGNER_USER"
  passwd -l "$SIGNER_USER" > /dev/null
fi
groups_of="$(id -nG "$SIGNER_USER")"
[ "$groups_of" = "$SIGNER_USER" ] || die "$SIGNER_USER is in more groups than its own ($groups_of); remove it from them (no sudo, docker, adm or wheel)"
[ "$(getent passwd "$SIGNER_USER" | cut -d: -f6)" = "$SIGNER_HOME" ] || die "$SIGNER_USER's home is not $SIGNER_HOME"
case "$(getent passwd "$SIGNER_USER" | cut -d: -f7)" in
  /usr/sbin/nologin|/sbin/nologin|/usr/bin/nologin|/bin/false|/usr/bin/false) ;;
  *) die "$SIGNER_USER has a login shell; give it none: usermod --shell /usr/sbin/nologin $SIGNER_USER" ;;
esac
# passwd -S prints the status as its second field; only L (locked) passes. A new account is locked right after useradd;
# an existing one with a usable (P) or empty (NP) password is refused, not changed behind the operator's back.
[ "$(passwd -S "$SIGNER_USER" 2> /dev/null | awk '{print $2}')" = "L" ] || die "$SIGNER_USER's password is not locked: passwd -l $SIGNER_USER"
chmod 700 "$SIGNER_HOME"
install -d -o "$SIGNER_USER" -g "$SIGNER_USER" -m 700 "$SIGNER_HOME/keys" "$SIGNER_HOME/bms-ops" "$SIGNER_HOME/bms-ops/signer"

# The pinned tools, root-owned so the service user cannot replace them.
install -d -o root -g root -m 755 "$OPT" "$OPT/bin"
work="$(mktemp -d)"
trap 'rm -f "$work"/*; rmdir "$work"' EXIT
# hash_ok FILE SHA256: the file exists and has exactly that hash. Checked on every run, never trusted from a version string.
hash_ok() { [ -f "$1" ] && echo "$2  $1" | sha256sum -c --status -; }
# pinned <name> <binary sha256> <url> <download sha256> [<member of the tar.gz> <components to strip>]
pinned() {
  local name="$1" bin_sha="$2" url="$3" sha="$4" member="${5:-}" strip="${6:-0}"
  if ! hash_ok "$OPT/bin/$name" "$bin_sha"; then
    curl -fsSL -o "$work/$name.download" "$url"
    hash_ok "$work/$name.download" "$sha" || die "$name download hash mismatch: refusing"
    if [ -n "$member" ]; then
      tar -xzf "$work/$name.download" -C "$work" --strip-components="$strip" "$member"
      mv "$work/$(basename "$member")" "$work/$name.bin"
    else
      mv "$work/$name.download" "$work/$name.bin"
    fi
    hash_ok "$work/$name.bin" "$bin_sha" || die "$name binary hash mismatch: refusing"
    install -o root -g root -m 755 "$work/$name.bin" "$OPT/bin/$name"
  fi
  hash_ok "$OPT/bin/$name" "$bin_sha" || die "the installed $name does not match its pinned hash"
}
pinned cosign "$COSIGN_SHA256" "https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/${COSIGN_ASSET}" "$COSIGN_SHA256"
pinned crane "$CRANE_BIN_SHA256" "https://github.com/google/go-containerregistry/releases/download/${CRANE_VERSION}/${CRANE_ASSET}" \
  "$CRANE_SHA256" crane 0
pinned gh "$GH_BIN_SHA256" "https://github.com/cli/cli/releases/download/${GH_VERSION}/gh_${GH_VERSION#v}_linux_${GH_ARCH}.tar.gz" \
  "$GH_SHA256" "gh_${GH_VERSION#v}_linux_${GH_ARCH}/bin/gh" 2
"$OPT/bin/cosign" version 2> /dev/null | grep -q "$COSIGN_VERSION" || die "cosign ${COSIGN_VERSION} does not run"
[ "$("$OPT/bin/crane" version)" = "${CRANE_VERSION#v}" ] || die "crane ${CRANE_VERSION} does not run"

install -o root -g root -m 644 "$HERE/bms_signer.py" "$OPT/bms_signer.py"
install -o root -g root -m 644 "$HERE/signer.env" "$OPT/signer.env"
install -o root -g root -m 644 "$HERE/bms-signer.service" "$UNIT"
systemctl daemon-reload

# The key files are a human's job (the runbook): generated on this server as bmssigner, never copied from the Mac.
missing=""
for name in cosign.key cosign.password gh-token gh-log-token; do
  file="$SIGNER_HOME/keys/$name"
  if [ ! -s "$file" ]; then
    missing="$missing $name"
  elif [ "$(stat -c '%U %a' "$file")" != "$SIGNER_USER 600" ] && [ "$(stat -c '%U %a' "$file")" != "$SIGNER_USER 400" ]; then
    die "$file must be owned by $SIGNER_USER and mode 600 (the signer refuses it otherwise): chown $SIGNER_USER: $file; chmod 600 $file"
  fi
done
if [ -n "$missing" ]; then
  systemctl disable --now bms-signer.service > /dev/null 2>&1 || true
  echo "installed, NOT started: missing in $SIGNER_HOME/keys:$missing"
  echo "generate the key pair on this server and add the two gh tokens (docs/runbooks/deploy-signer.md, 'Backup signer'), then run this again"
  exit 0
fi
if [ -z "$HOST_KEY_INSTALLED" ]; then
  systemctl disable --now bms-signer.service > /dev/null 2>&1 || true
  echo "installed, NOT started: the backup public key must be on the staging host first."
  echo "install $SIGNER_HOME/keys/cosign.pub on the staging host as /opt/bms/cosign.d/backup.pub and check it with cmp"
  echo "(docs/runbooks/deploy-signer.md, 'Backup signer', step 4), then run this again with --host-key-installed"
  exit 0
fi
systemctl enable bms-signer.service > /dev/null
systemctl restart bms-signer.service
echo "installed and started: bms-signer.service with cosign ${COSIGN_VERSION}, crane ${CRANE_VERSION} and gh ${GH_VERSION}; log: journalctl -u bms-signer -f"
