#!/usr/bin/env python3
"""Tests of staging_revision.py (issue #1336) against a fabricated registry: only a true first deploy falls back, every
other missing piece fails closed."""
import importlib.util
import json
import pathlib
import unittest

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("staging_revision", HERE / "staging_revision.py")
sr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sr)

IMAGE = "example-org/example-api"
COMMIT = "0123456789abcdef0123456789abcdef01234567"
BASE = f"{sr.REGISTRY}/v2/{IMAGE}"


class Registry:
    """URL to (body, headers); a URL it does not hold is a 404."""

    def __init__(self, pages=None, missing=()):
        self.routes = {}
        if pages is not None:
            for i, page in enumerate(pages):
                url = f"{BASE}/tags/list?n=1000" if i == 0 else f"{BASE}/tags/list?n=1000&last={i}"
                link = {} if i == len(pages) - 1 else {"Link": f'</v2/{IMAGE}/tags/list?n=1000&last={i + 1}>; rel="next"'}
                self.routes[url] = (json.dumps({"tags": page}).encode(), link)
        self.routes[f"{BASE}/manifests/staging"] = (json.dumps({"config": {"digest": "sha256:c"}}).encode(), {})
        labels = {"org.opencontainers.image.revision": COMMIT}
        self.routes[f"{BASE}/blobs/sha256:c"] = (json.dumps({"config": {"Labels": labels}}).encode(), {})
        for url in missing:
            self.routes.pop(url)

    def fetch(self, url, token, accept=""):
        if url not in self.routes:
            raise sr.NotFound(url)
        return self.routes[url]


class StagingRevisionTest(unittest.TestCase):
    def run_with(self, registry, first_deploy=False):
        original = sr.fetch
        sr.fetch = registry.fetch
        try:
            return sr.pointer(IMAGE, "staging", "t", first_deploy)
        finally:
            sr.fetch = original

    def test_the_tag_names_its_commit(self):
        self.assertEqual(self.run_with(Registry(pages=[["sha-1", "staging"]])), COMMIT)

    def test_the_tag_on_a_later_page_is_found(self):
        self.assertEqual(self.run_with(Registry(pages=[["sha-1"], ["sha-2"], ["staging"]])), COMMIT)

    def test_a_package_with_no_staging_tag_is_a_first_deploy(self):
        with self.assertRaises(sr.FirstDeploy):
            self.run_with(Registry(pages=[["sha-1"]], missing=[f"{BASE}/manifests/staging"]))

    def test_a_tag_left_off_a_short_list_is_still_used(self):
        # Issue #1344: the list says no staging, but the tag resolves, so it is not taken as a first deploy.
        self.assertEqual(self.run_with(Registry(pages=[["sha-1"]])), COMMIT)

    def test_a_missing_package_fails_closed_unless_first_deploy_is_set(self):
        with self.assertRaises(ValueError):
            self.run_with(Registry(pages=None))
        with self.assertRaises(sr.FirstDeploy):
            self.run_with(Registry(pages=None), first_deploy=True)

    def test_a_listed_tag_whose_manifest_is_missing_fails_closed(self):
        with self.assertRaises(sr.NotFound):
            self.run_with(Registry(pages=[["staging"]], missing=[f"{BASE}/manifests/staging"]))

    def test_a_missing_config_blob_fails_closed(self):
        with self.assertRaises(sr.NotFound):
            self.run_with(Registry(pages=[["staging"]], missing=[f"{BASE}/blobs/sha256:c"]))

    def run_main(self, registry, first_deploy=""):
        """main() against the fabricated registry, with the token request faked; returns the exit code."""
        saved = (sr.fetch, sr.bearer, dict(sr.os.environ))
        sr.fetch = registry.fetch
        sr.bearer = lambda image, user, password: "t"
        sr.os.environ.update({"GHCR_IMAGE": IMAGE, "GHCR_USER": "u", "GHCR_TOKEN": "p", "FIRST_DEPLOY": first_deploy})
        sr.os.environ.pop("GHCR_TAG", None)
        try:
            return sr.main()
        finally:
            sr.fetch, sr.bearer = saved[0], saved[1]
            sr.os.environ.clear()
            sr.os.environ.update(saved[2])

    def test_main_maps_only_a_first_deploy_to_3(self):
        # Issue #1344: run main() itself rather than reading its source. 0 with the commit, 3 only for a true first
        # deploy, 1 for every other failure (the caller fails closed).
        self.assertEqual(self.run_main(Registry(pages=[["staging"]])), 0)
        self.assertEqual(self.run_main(Registry(pages=[["sha-1"]], missing=[f"{BASE}/manifests/staging"])), 3)
        self.assertEqual(self.run_main(Registry(pages=None), first_deploy="true"), 3)
        self.assertEqual(self.run_main(Registry(pages=None)), 1)
        self.assertEqual(self.run_main(Registry(pages=[["staging"]], missing=[f"{BASE}/manifests/staging"])), 1)
        self.assertEqual(self.run_main(Registry(pages=[["staging"]], missing=[f"{BASE}/blobs/sha256:c"])), 1)

        def broken(url, token, accept=""):
            raise OSError("network down")
        broken_registry = Registry(pages=[["staging"]])
        broken_registry.fetch = broken
        self.assertEqual(self.run_main(broken_registry), 1)

if __name__ == "__main__":
    unittest.main()
