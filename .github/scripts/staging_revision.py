#!/usr/bin/env python3
"""
staging_revision: print the commit the staging pointer names (issue #1334).

The staging host deploys whatever the `staging` tag of the api image names, and reads the commit from the image's
org.opencontainers.image.revision label (deploy/pull-staging.sh). The migration order guard in deploy.yml compares a new
commit with that one, the last release that went out, so a commit after a refused one is refused too while it still carries
the bad migration.

Reads the registry over HTTPS with the workflow's token (packages: read); no Docker needed. Environment:
  GHCR_IMAGE   e.g. rincoltech-solutions-ltd/bms-platform-api (lower case)
  GHCR_TAG     default staging
  GHCR_USER, GHCR_TOKEN
Prints the 40 character commit and exits 0; prints nothing and exits 3 when the tag does not exist yet; exits 1 on any other
error (the caller fails closed).
"""
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

REGISTRY = "https://ghcr.io"
INDEX_TYPES = (
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
)
MANIFEST_TYPES = (
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
)


class NotFound(Exception):
    pass


def get(url: str, token: str, accept: str = "") -> bytes:
    request = urllib.request.Request(url)
    # Not sent on to the blob storage a registry redirects to.
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    if accept:
        request.add_header("Accept", accept)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise NotFound(url) from error
        raise


def bearer(image: str, user: str, password: str) -> str:
    query = urllib.parse.urlencode({"scope": f"repository:{image}:pull", "service": "ghcr.io"})
    request = urllib.request.Request(f"{REGISTRY}/token?{query}")
    request.add_header("Authorization", "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode())
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)["token"]


def revision(image: str, tag: str, token: str) -> str:
    accept = ", ".join(INDEX_TYPES + MANIFEST_TYPES)
    manifest = json.loads(get(f"{REGISTRY}/v2/{image}/manifests/{tag}", token, accept))
    if manifest.get("mediaType") in INDEX_TYPES or "manifests" in manifest:
        images = [m for m in manifest["manifests"] if (m.get("platform") or {}).get("os") not in (None, "unknown")]
        if not images:
            raise ValueError("the index names no image")
        manifest = json.loads(get(f"{REGISTRY}/v2/{image}/manifests/{images[0]['digest']}", token, accept))
    config = json.loads(get(f"{REGISTRY}/v2/{image}/blobs/{manifest['config']['digest']}", token))
    labels = (config.get("config") or {}).get("Labels") or {}
    value = labels.get("org.opencontainers.image.revision", "")
    if not re.fullmatch(r"[0-9a-f]{40}", value):
        raise ValueError(f"unexpected revision label {value!r}")
    return value


def main() -> int:
    image = os.environ["GHCR_IMAGE"].lower()
    tag = os.environ.get("GHCR_TAG", "staging")
    try:
        token = bearer(image, os.environ["GHCR_USER"], os.environ["GHCR_TOKEN"])
        print(revision(image, tag, token))
        return 0
    except NotFound:
        print(f"{image}:{tag} does not exist yet", file=sys.stderr)
        return 3
    except Exception as error:  # noqa: BLE001: any other failure is reported and the caller fails closed
        print(f"could not read {image}:{tag}: {type(error).__name__}: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
