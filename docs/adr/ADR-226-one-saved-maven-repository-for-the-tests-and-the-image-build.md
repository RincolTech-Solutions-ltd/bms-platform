# ADR-226: One saved Maven repository for the tests and the image build, and longer retries

## Status: Accepted

Issue #1499. Amends ADR-040 for the Maven files of the api build only: there is still no Docker layer cache.

## Context

On 24 Dec 2026 Maven Central answered "429 Too Many Requests" to an api image build and to backend shard 1. Nothing was wrong with
the code. Both went to Maven Central for files that an earlier run had already fetched:

- **The image build kept nothing.** Its `--mount=type=cache` lives in the BuildKit of one runner, and a hosted runner is new for every
  job, so every release fetched every plugin and library again. It also ran `dependency:go-offline`, which fetches plugins the build
  never runs.
- **The shards shared a copy that was not complete.** `setup-java` saves its cache once per `pom.xml`, from whichever job finishes
  first. Shards 2 to 4 skip Spotless, so the saved copy had no formatter in it. A saved copy is never changed, so shard 1 fetched the
  formatter on every run.
- **Maven already retried, but not for long enough.** It tries a 429 or a 503 again 3 times, after 5, 10 and 15 seconds. The image
  build failed 31 seconds after it began.

## Decision

1. **One saved repository per `backend/pom.xml` in the GitHub Actions cache**, named `maven-<kind of runner>-<hash of pom.xml>`. Only
   shard 1 saves it, and only after it passed, because shard 1 runs everything the build has: unit tests, integration tests, packaging
   and Spotless. The kind of runner (hosted or not, system, processor) is in the name because a copy unpacks to a path relative to the
   work folder, which differs between them.
2. **Only a GitHub-hosted runner saves it.** Such a runner is new for each job. A self-hosted runner keeps `~/.m2` between jobs, and
   pull requests run there: a run on `main` would save what they left, and the release would build from it.
3. **When `pom.xml` changes, shard 1 starts empty** and the other shards start from the last copy. So a copy holds what one `pom.xml`
   needs and does not grow with old versions.
4. **The api image build starts from the copy for exactly its own `pom.xml`**, never from an older one. `deploy.yml` restores it and
   passes it as the build context `m2`. The build no longer runs `dependency:go-offline`: packaging is a part of what shard 1 ran, so
   the copy holds all it needs.
5. **The copy is never required.** With none, or when the cache service fails, the build downloads as before.
6. **Workflows that need no cache of their own may not save one.** `claude-build.yml`, `sms-sandbox-contract.yml` and
   `walkthrough-e2e.yml` have `cache-mode: read`, which GitHub enforces in the token the job gets.
7. **Maven retries up to 6 times**, after 10, 20, 30, 40, 50 and 60 seconds. When the answer says how long to wait (`Retry-After`),
   Maven waits that long instead, up to 5 minutes each time; when it asks for more, Maven does not retry. The setting is in
   `backend/.mvn/maven.config`, so the shards, the image build and a laptop all use it. It needs Maven 3.9.5: older ones ignore the
   pause, and 3.9.0 to 3.9.2 refuse a file with `#` lines, so the file has none.

### The two reasons of ADR-040

ADR-040 refused a layer cache for two reasons. The first does not hold here. The second holds in part, and that part is accepted.

- *The cache service can fail a good build.* It failed at the export step. Here nothing is exported from the image build, and the
  restore step may fail or run out of its 3 minutes without failing the job.
- *Something poisoned could enter a signed image.* **This is a new way into the api image.** Maven does not check a file it already
  has, so a bad file in the copy is built in, and the image is signed. Before this decision the build read no such copy.

Who can write a copy that a release reads:

| Who | Can it? |
|---|---|
| A pull request or a branch | No. GitHub keeps what they save in a place of their own, which `main` does not read. |
| A run on `main` started by a push, a schedule or by hand | Yes, unless it has `cache-mode: read`. Saving needs no write permission, so `contents: read` does not stop it. These are the jobs of `ci.yml`, `deploy.yml` and `help-videos.yml`, with the npm, Maven and Python packages they run. The guards, `architecture-model.yml` and `db-bench.yml` can too; they run little beyond our own scripts. |
| `claude-build.yml`, started by a label on an issue; it builds unreviewed code in the place of `main`; not active, its secrets are not set | No. GitHub gives such a start read access only, and `cache-mode: read` now says so in the file. |
| `sms-sandbox-contract.yml`, `walkthrough-e2e.yml` | No, `cache-mode: read`. |

A saved copy cannot be overwritten under its name, so a bad one must come before the good one: after a change of `pom.xml`, or after
the copy was deleted or ran out.

**Accepted:** a package that merged code already uses, and that turned bad, could plant a file from a test job. Before, it could reach
the api image only if the api itself used it. Closing this takes checksums kept in git, which Maven can check against files it already
has, and a restore in a job of its own: the cache action unpacks to any path the archive names, before anything can be checked, so
checksums alone would not be enough. That is about 1,000 lines to renew on each change of `pom.xml`, and is left to issue #1504.

## Alternatives considered

- **Retries only.** Smallest, but every release would still ask Maven Central for everything, which is what gets refused.
- **A Docker layer cache.** Refused by ADR-040, and any change of `pom.xml` throws the whole layer away.
- **Keep `setup-java`'s cache and let only shard 1 save.** Its key and path are its own business, and the image build would have to
  copy both. Two plain cache steps with one key are easier to follow.
- **Our own Maven proxy, or a paid one.** One more service to run or to pay for.

## Consequences

- Better: a normal run asks Maven Central for nothing, so it cannot be refused.
- Worse: a new way into the signed api image, for code that runs on `main` (above).
- Worse: when Maven Central refuses for long, a job fails after 3 and a half minutes on one file, not after 30 seconds. With
  `Retry-After` one file can take up to 30 minutes, half of what the image build may take.
- Worse: a self-hosted runner gets no saved copy. It has its own `~/.m2`, unless its hooks clear it.
- Watch for: a new step that only shards 2 to 4 or the image build run. Shard 1 would not have its files, and they would be fetched on
  every run. The log shows each one as a `Downloading from central` line.
- Watch for: after a change of `pom.xml` everything is downloaded once on the pull request and once more on `main`, and by each release
  until shard 1 has passed on `main`. One flaky test there is enough to delay the copy.
- Watch for: a new workflow that runs on `main`. Give it `cache-mode: read` unless it must save a cache.
