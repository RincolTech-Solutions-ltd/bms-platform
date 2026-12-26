#!/bin/bash
# Installs the BACKUP image signer on the owner's always-on Linux server (ADR-040 amendment 2026-12-26,
# docs/runbooks/deploy-signer.md, "Backup signer"). Run as root (sudo) from a checkout of this repository; safe to run again
# after the script changes (the service runs the installed copy, not the checkout).
#
# What it sets up:
#   * the user bmssigner (system user, no login shell, no sudo, not in docker, adm or wheel), home /home/bmssigner (700);
#   * /home/bmssigner/keys (700) for the key, its password and the gh token, which a human puts there (never this script);
#   * /home/bmssigner/bms-ops/signer for the signer's state;
#   * /opt/bms-signer (root-owned, read-only to bmssigner): bms_signer.py, signer.env, and the pinned tools cosign v2.4.1 and
#     crane v0.20.6, each downloaded and checked against a hash kept in this file;
#   * /etc/systemd/system/bms-signer.service: a long-running service, MemoryMax=150M, CPUQuota=20%. It is started only once
#     the three key files exist.
#
# cosign must be v2.4.1, the version the staging puller and the pointer job verify with: a newer cosign (v3) writes signatures
# in a format they cannot read, and the puller would then mark every release failed for good. gh comes from the distribution
# (apt install gh); its token comes from a file, not from `gh auth login`.
set -euo pipefail
die() { echo "install-linux.sh: $*" >&2; exit 1; }
[ "$(uname -s)" = "Linux" ] || die "this is the Linux installer; the Mac uses deploy/signer/install.sh"
[ "$(id -u)" = "0" ] || die "run as root (sudo); the signer itself runs as bmssigner, never root"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIGNER_USER="bmssigner"
SIGNER_HOME="/home/${SIGNER_USER}"
OPT="/opt/bms-signer"
UNIT="/etc/systemd/system/bms-signer.service"
COSIGN_VERSION="v2.4.1"
CRANE_VERSION="v0.20.6"
case "$(uname -m)" in
  x86_64)
    COSIGN_ASSET="cosign-linux-amd64"; COSIGN_SHA256="8b24b946dd5809c6bd93de08033bcf6bc0ed7d336b7785787c080f574b89249b"
    CRANE_ASSET="go-containerregistry_Linux_x86_64.tar.gz"; CRANE_SHA256="c1d593d01551f2c9a3df5ca0a0be4385a839bd9b86d4a76e18d7b17d16559127" ;;
  aarch64|arm64)
    COSIGN_ASSET="cosign-linux-arm64"; COSIGN_SHA256="3b2e2e3854d0356c45fe6607047526ccd04742d20bd44afb5be91fa2a6e7cb4a"
    CRANE_ASSET="go-containerregistry_Linux_arm64.tar.gz"; CRANE_SHA256="fc0515857bc38e4ddd2d37a5ab03fb5959449c7b2d4ad759bcc1174ac0cad91b" ;;
  *) die "unsupported architecture $(uname -m)" ;;
esac

for tool in python3 gh curl sha256sum tar systemctl useradd install; do
  command -v "$tool" > /dev/null || die "missing: $tool (gh: apt install gh)"
done
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' || die "python3 3.8 or newer is needed"
[ -x /usr/bin/python3 ] || die "the unit runs /usr/bin/python3, which is missing"

# The user: created once; refused if it already has more than its own group.
if ! id "$SIGNER_USER" > /dev/null 2>&1; then
  useradd --system --user-group --create-home --home-dir "$SIGNER_HOME" --shell /usr/sbin/nologin "$SIGNER_USER"
fi
groups_of="$(id -nG "$SIGNER_USER")"
[ "$groups_of" = "$SIGNER_USER" ] || die "$SIGNER_USER is in more groups than its own ($groups_of); remove it from them (no sudo, docker, adm or wheel)"
[ "$(getent passwd "$SIGNER_USER" | cut -d: -f6)" = "$SIGNER_HOME" ] || die "$SIGNER_USER's home is not $SIGNER_HOME"
chmod 700 "$SIGNER_HOME"
install -d -o "$SIGNER_USER" -g "$SIGNER_USER" -m 700 "$SIGNER_HOME/keys" "$SIGNER_HOME/bms-ops" "$SIGNER_HOME/bms-ops/signer"

# The pinned tools, root-owned so the service user cannot replace them.
install -d -o root -g root -m 755 "$OPT" "$OPT/bin"
work="$(mktemp -d)"
trap 'rm -f "$work"/*; rmdir "$work"' EXIT
if ! "$OPT/bin/cosign" version 2> /dev/null | grep -q "$COSIGN_VERSION"; then
  curl -fsSL -o "$work/cosign" "https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/${COSIGN_ASSET}"
  echo "${COSIGN_SHA256}  $work/cosign" | sha256sum -c - > /dev/null || die "cosign download hash mismatch: refusing"
  install -o root -g root -m 755 "$work/cosign" "$OPT/bin/cosign"
fi
"$OPT/bin/cosign" version 2> /dev/null | grep -q "$COSIGN_VERSION" || die "cosign ${COSIGN_VERSION} did not install"
if [ "$("$OPT/bin/crane" version 2> /dev/null || true)" != "${CRANE_VERSION#v}" ]; then
  curl -fsSL -o "$work/crane.tar.gz" "https://github.com/google/go-containerregistry/releases/download/${CRANE_VERSION}/${CRANE_ASSET}"
  echo "${CRANE_SHA256}  $work/crane.tar.gz" | sha256sum -c - > /dev/null || die "crane download hash mismatch: refusing"
  tar -xzf "$work/crane.tar.gz" -C "$work" crane
  install -o root -g root -m 755 "$work/crane" "$OPT/bin/crane"
fi
[ "$("$OPT/bin/crane" version)" = "${CRANE_VERSION#v}" ] || die "crane ${CRANE_VERSION} did not install"

install -o root -g root -m 644 "$HERE/bms_signer.py" "$OPT/bms_signer.py"
install -o root -g root -m 644 "$HERE/signer.env" "$OPT/signer.env"
install -o root -g root -m 644 "$HERE/bms-signer.service" "$UNIT"
systemctl daemon-reload

# The key files are a human's job (the runbook): generated on this server as bmssigner, never copied from the Mac.
missing=""
for name in cosign.key cosign.password gh-token; do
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
  echo "generate the key pair on this server and add the gh token (docs/runbooks/deploy-signer.md, 'Backup signer'), then run this again"
  exit 0
fi
systemctl enable bms-signer.service > /dev/null
systemctl restart bms-signer.service
echo "installed and started: bms-signer.service with cosign ${COSIGN_VERSION} and crane ${CRANE_VERSION}; log: journalctl -u bms-signer -f"
