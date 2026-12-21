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
  FIRST_DEPLOY  "true" only for the very first deploy of a new package (a repository variable, unset otherwise)
Prints the 40 character commit and exits 0. Exits 3, for the caller to compare with the commit before, only on a true first
deploy: the package lists its tags and `staging` is not one of them, or, with FIRST_DEPLOY=true, the package does not
exist yet (a tag missing from the list is first fetched once, and used if it still resolves, issue #1344). Every other failure exits 1 and the caller fails closed (issue #1336): a missing package without FIRST_DEPLOY (a
renamed package, a wrong name), a tag whose manifest, image or config blob cannot be found (a missing layer), any other
registry or network error. A 404 is not taken as "first deploy" unless the tag list says so.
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


class FirstDeploy(Exception):
    pass


def fetch(url: str, token: str, accept: str = ""):
    """The body and headers of a GET; NotFound on a 404."""
    request = urllib.request.Request(url)
    # Not sent on to the blob storage a registry redirects to.
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    if accept:
        request.add_header("Accept", accept)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.read(), response.headers
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise NotFound(url) from error
        raise


def get(url: str, token: str, accept: str = "") -> bytes:
    return fetch(url, token, accept)[0]


def tags(image: str, token: str) -> set:
    """Every tag of the package, page by page (the Link header); NotFound when the package does not exist."""
    found = set()
    url = f"{REGISTRY}/v2/{image}/tags/list?n=1000"
    for _ in range(1000):
        body, headers = fetch(url, token)
        found.update(json.loads(body).get("tags") or [])
        link = re.search(r"<([^>]+)>\s*;\s*rel=\"?next\"?", headers.get("Link", "") or "")
        if not link:
            return found
        url = urllib.parse.urljoin(REGISTRY, link.group(1))
    raise ValueError("the tag list did not end")


def pointer(image: str, tag: str, token: str, first_deploy: bool) -> str:
    """The commit the tag names; FirstDeploy only when the package has no such tag yet (issue #1336)."""
    try:
        listed = tags(image, token)
    except NotFound:
        if first_deploy:
            raise FirstDeploy(f"{image} does not exist yet and FIRST_DEPLOY is true")
        raise ValueError(f"the package {image} was not found (renamed or wrong name?); set FIRST_DEPLOY=true only for "
                         "the very first deploy")
    if tag not in listed:
        # Issue #1344: confirm before falling back. A registry that cut the list short (no Link header) would otherwise
        # fail open; if the tag still resolves, it is used.
        try:
            get(f"{REGISTRY}/v2/{image}/manifests/{tag}", token, ", ".join(INDEX_TYPES + MANIFEST_TYPES))
        except NotFound:
            raise FirstDeploy(f"{image}:{tag} does not exist yet")
    # The tag exists, so any 404 from here (its manifest, an image of the index, the config blob) is a fault, not a
    # first deploy: NotFound reaches the caller as an error.
    return revision(image, tag, token)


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
    first_deploy = os.environ.get("FIRST_DEPLOY", "").strip().lower() == "true"
    try:
        token = bearer(image, os.environ["GHCR_USER"], os.environ["GHCR_TOKEN"])
        print(pointer(image, tag, token, first_deploy))
        return 0
    except FirstDeploy as first:
        print(str(first), file=sys.stderr)
        return 3
    except Exception as error:  # noqa: BLE001: any other failure is reported and the caller fails closed
        print(f"could not read {image}:{tag}: {type(error).__name__}: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
