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

1. **One saved repository, `maven-<hash of backend/pom.xml>`, in the GitHub Actions cache.** Only shard 1 saves it, and only after it
   passed, because shard 1 runs everything the build has: unit tests, integration tests, packaging and Spotless.
2. **When `pom.xml` changes, shard 1 starts empty** and the others start from the last copy. So a copy holds what one `pom.xml` needs
   and does not grow with old versions.
3. **The api image build starts from that copy.** `deploy.yml` restores it and passes it as the build context `m2`. The build no
   longer runs `dependency:go-offline`: packaging is a part of what shard 1 ran, so the copy holds all it needs.
4. **The copy is never required.** With none, or when the cache service fails, the build downloads as before.
5. **Maven retries 6 times**, after 10, 20, 30, 40, 50 and 60 seconds, or after the time the answer asks for (`Retry-After`, up to
   5 minutes). The setting is in `backend/.mvn/maven.config`, so the shards, the image build and a laptop all use it.

### Why this is not the cache ADR-040 refused

ADR-040 refused a layer cache for two reasons, and both were checked again.

- *The cache service can fail a good build.* It failed at the export step. Here nothing is exported from the image build, and the
  restore step may fail or run out of its 3 minutes without failing the job.
- *A poisoned layer could enter a signed image.* A registry cache can be written by a workflow on any branch. An Actions cache can be
  read on `main` only when a run on `main` saved it: a pull request or a branch saves in a place of its own.

## Alternatives considered

- **Retries only.** Smallest, but every release would still ask Maven Central for everything, which is what gets refused.
- **A Docker layer cache.** Refused by ADR-040, and any change of `pom.xml` throws the whole layer away.
- **Keep `setup-java`'s cache and let only shard 1 save.** Its key and path are its own business, and the image build would have to
  copy both. Two plain cache steps with one key are easier to follow.
- **Our own Maven proxy, or a paid one.** One more service to run or to pay for.

## Consequences

- Better: a normal run asks Maven Central for nothing, so it cannot be refused.
- Worse: code that runs on `main` in any workflow could write a bad file into the copy, and Maven does not check a file it already has.
  Such code could already change what is built, so the signature is worth what `main` is worth, as in ADR-040.
- Worse: when Maven Central refuses for long, a job fails after 3 and a half minutes on one file, not after 30 seconds.
- Watch for: a new step that only shards 2 to 4 or the image build run. Shard 1 would not have its files, and they would be fetched on
  every run. The log shows each one as a `Downloading from central` line.
- Watch for: the first run after a change of `pom.xml` still downloads, on the pull request and once more on `main`.
