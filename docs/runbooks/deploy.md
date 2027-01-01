# Runbook: deploy

**Applies to:** staging and production · **Decisions:** ADR-006, ADR-018, ADR-078 · **Detail:** `docs/sdd/10-cicd-pipeline.md`

## Normal path (no host access needed)

| Target | How |
|---|---|
| Staging | Merge a pull request to `main`. `deploy.yml` builds `sha-<7>` on the deploy runner (docs/runbooks/deploy-runner.md), the signer on the maintainer's Mac signs the three digests (docs/runbooks/deploy-signer.md), and only then `staging-pointer` moves the pointer; the staging host's timer notices within two minutes and deploys it (pull model, ADR-018, ADR-040). Release tags are not deployable through the runner group yet (it admits only `refs/heads/main`; ADR-040). The Mac must be on: if the images and their signatures do not appear within 25 minutes the pointer job fails and staging stays on the last release. |
| Production | On a commit already green on staging: `git tag vX.Y.Z <commit>` then `git push origin vX.Y.Z`. Approve the `production` deployment in the Actions run when asked. |

A merge to `main` deploys to staging within two minutes with no further step, and staging is the shop's live system for
the pilot tenant: merge only in one late-night batch, Kampala time, outside shop hours (08:00 to 20:00 EAT), not
through the working day (issue #1031, operations decision of 5 Dec 2026, not a code change).

Then check:

1. The Actions run is green. On `main` the last job says "staging now names sha-<7>". On a tag, a
   notice "not provisioned" means the production secrets are not set; images were still tagged.
2. A few minutes later, `curl -s https://<platform host>/version` shows the expected `git_sha`
   (`sha-<7>`): `bms-staging.rincoltech.com` on staging, `bms-app.rincoltech.com` in production.
3. `curl -s https://<platform host>/readyz` returns `{"status":"UP"}`.
4. For production, announce the release to the team.

## Staging: what the host did

The staging host cannot be reached from GitHub, so its result is on the host (as `bms`, or root):

```bash
journalctl -u bms-pull.service --since '-30 min' --no-pager   # the puller's and deploy.sh's log
tail -n 20 /opt/bms/state/history.log
cat /opt/bms/state/current_tag /opt/bms/state/last_failed_tag 2>/dev/null
systemctl list-timers bms-pull.timer
```

- Nothing happens after a merge: check the pointer moved (the `Point staging at sha-<7>` job) and
  that `docker pull ghcr.io/rincoltech-solutions-ltd/bms-platform-api:staging` works on the host as
  `bms` (the packages are private; `bms` needs the `read:packages` login of
  `docs/runbooks/provision-host.md` section 8.1a).
- `state/last_failed_tag` holds the tag: that release failed and is not retried. Check
  `state/history.log` for why: `failed-signature` means a cosign verification did not pass (check
  `/opt/bms/cosign.pub` is the real key, not the placeholder, and that `/opt/bms/cosign.d/backup.pub` equals
  `deploy/cosign.d/backup.pub` if the backup signer signed it; the pointer job's notice names the key that verified); `refused-downgrade` means the release
  was built before the one already live (`touch /opt/bms/state/allow_downgrade` to deploy it
  anyway). Fix forward with a new merge (a new tag is tried at once), or retry the same one with
  `rm /opt/bms/state/last_failed_tag`. `releases/<tag>/` on the host keeps that release's files for
  inspection until the next successful deploy cleans it up.
- The log says `an offline restore drill (bms-offline-drill-<n>) is on this host; deploying on a
  later run`, once per drill: the operator's monthly drill (`restore-from-backup.md` section 8.5) is
  running in `bms.slice` and holds `state/pull.lock` and `state/deploy.lock`, so neither the puller
  nor a `./deploy.sh` by hand runs until it ends; the release deploys on the first run after its
  containers are gone (issue #951). Those left by a Mac that died mid-drill (the lock holder
  `bms-offline-drill-<n>-lock` among them) are removed by `monitor.sh` once their label's time passes,
  or by hand with `docker rm -f -v`. `cannot list the containers` means docker did not answer; the
  release waits for that too.
- To pause staging deploys: `systemctl stop bms-pull.timer` (and `start` to resume).

### A release failed (the Telegram alert, ADR-206)

`pull-staging.sh` posts to the same Telegram operator chat as `monitor.sh` (`BMS_TELEGRAM_BOT_TOKEN` and
`BMS_TELEGRAM_OPERATOR_CHAT_ID` in `/opt/bms/.env`):

- `[BMS staging] PROBLEM deploy: sha-<7> did not deploy (<reason>); staging stays on sha-<7>` once, when a
  release fails. Staging keeps running the release it had; nothing is retried.
- `STILL FAILING deploy: ...` every 6 hours while that release is still the failed one
  (`BMS_DEPLOY_ALERT_REPEAT_HOURS` in `.env` changes the 6).
- `RESOLVED deploy: sha-<7> is live` on the next good release, a new merge or the same one retried.
- `PROBLEM deploy: staging cannot deploy (<reason>)` when runs stop before any release is tried and the same
  cause lasts 10 minutes (`BMS_DEPLOY_BLOCK_GRACE_MINUTES`): the `staging` pointer or a release's images cannot
  be pulled (check the `read:packages` login of `bms`, `docs/runbooks/provision-host.md` section 8.1a), the
  pointer has unexpected labels, or `/opt/bms/cosign.pub` is missing. Then STILL FAILING every 6 hours and
  RESOLVED once a run gets past that cause.
- `PROBLEM deploy: staging cannot deploy (a run has held the deploy lock since <time> and not finished ...)` when
  a run has held `state/pull.lock` for 30 minutes (`BMS_DEPLOY_LOCK_ALERT_MINUTES`) and the 10 minutes above have
  passed (issue #1336), so with the defaults the message comes 40 minutes into the hold, not 30: a hung `deploy.sh` or docker command. Find it with `ps -ef | grep -E 'pull-staging|deploy.sh'`,
  read the journal, and stop the hung process; the next run takes the lock and sends RESOLVED. An offline drill holds
  the lock on purpose and is not announced.

`state/deploy_alert` (a release) and `state/block_alert` (a blocked run) hold `<subject> <first failure> <last
sent> <last logged>` (epoch seconds; last sent 0 means not delivered yet), written only when that line changes (issue
#1336, the SD card); remove one to make the next run announce again. A message Telegram did not take, RESOLVED included, is tried on the next run (2 minutes later).
Without the Telegram settings nothing is sent and the journal says so once per problem, again every 6 hours.

To find the cause, read the journal and `state/history.log` (above). `deploy.sh exit <n>` with a migration
error in the journal (`docker compose --project-name bms logs migrate` on the host) is usually the case below.
Fix it, then `rm /opt/bms/state/last_failed_tag` to retry the same release, or merge a fix (a new tag is
tried at once).

### The registry is late, or "Point staging" fails (issue #1822)

After a build the job "Point staging at sha-<7>" reads the digest of each image and waits for its signature, 25 minutes for everything
together. A registry that does not hold an image yet, or does not answer, is asked again every 20 seconds. While that goes on, the log of
the step "Wait for the signatures" says `try <n>: no digest for <image> yet: <the registry's words>`. **Do nothing: it goes on by itself.**

When the job does fail, staging keeps the release it has. The operator chat gets `[BMS staging] PROBLEM deploy: sha-<7> did not reach
staging (its Deploy run stopped at 'Point staging')` with a link to the run, about ten minutes after the run ended at the latest; then
STILL FAILING every 6 hours, and RESOLVED when a later run gets through. The error in the job says what to do:

| The error | What it means | What to do |
|---|---|---|
| `the registry did not give the digest of <image> in time` | The registry was late or down for the whole 25 minutes | Look at githubstatus.com, then re-run the failed job: `gh run rerun <run id> --failed`. Nothing is built again. If it says "not found" again, re-run the whole run, which builds and pushes the images again |
| `the registry refused the sign-in` | The job's own token was not taken | Re-run the failed job once. If it is refused again, check that the repository still has write access to the three packages |
| `was not signed in time` | No signer signed the image in the 25 minutes | `deploy-signer.md`, "When the pointer job times out" |
| `has a signature that could not be read in time` | The image is signed, but the registry did not hand over the signature (429, 404, no answer) for the whole time; nothing is known to be wrong with the key | As for a late registry: githubstatus.com, then re-run the failed job |
| `was not checked` | The registry gave the digest only when the time was nearly over | Re-run the failed job |
| `is signed, but by no trusted key` | To the end of the 25 minutes the only signatures were by keys that are not on main | Do not work around it: find out who signed it. After a change of keys, `deploy-signer.md`, "Rotate the key" |
| `could not read the digest of <image>` | An answer the step does not know | Read it. If it is a passing fault, re-run the failed job |

The staging host sends the message: when it has nothing new to deploy it asks GitHub's public API how the last Deploy runs on `main` ended,
and looks at each one once. A stopped release that a newer one has already overtaken is not announced. `cannot read the Deploy runs from
GitHub` in its journal means that it got no answer it could use, so nothing is announced until it does; that is a fault only when the line
keeps coming (no `python3` on the host gives the same line). `state/run_alert` holds the release that stopped, in the form of
`state/deploy_alert` above, and `state/run_checked` the runs already looked at; without that file only the newest ended run is looked at.

### The migrate step fails with "An I/O error occurred while sending to the backend"

The database dropped the connection. The old release keeps serving. See whether PostgreSQL ran out of its own memory limit:

```bash
sudo journalctl -k --since "-1 hour" | grep -E "memory: usage|oom-kill:|Memory cgroup out of memory"
docker stats --no-stream bms-postgres-1
```

A kill prints three lines: `memory: usage <n>kB, limit <n>kB`, then `oom-kill:constraint=CONSTRAINT_MEMCG`, then the process
that was killed. The constraint is the same for the container's cap and for the slice's; only the `limit` figure tells them
apart. `postgres` killed with `limit` at the container's own cap (327680kB for 320 MB) means PostgreSQL ran out of its own memory
(first seen 27 Dec 2026 at 176 MB, issue #1598); at the slice's 2150400kB the slice was full, and the steps below do not help. If `bms.slice` has room (`cat
/sys/fs/cgroup/bms.slice/memory.current` against `memory.high`), raise it without a restart, then put the same figure in
`compose.pi-staging.yml`, or the next recreation of the container brings the old one back:

```bash
docker update --memory 320m --memory-swap 640m bms-postgres-1
```

The failed release is not tried again until `state/last_failed_tag` is removed; a newer release goes in by itself.

### Maven Central refuses a download (429 Too Many Requests)

The job "Build and push api" or a backend shard fails with `status code: 429, reason phrase: Too Many Requests` and
`Could not transfer artifact ... from/to central`. The code is not at fault: Maven Central refuses that runner's address for a while.
Maven has then already tried that file 6 times more over 3 and a half minutes (`backend/.mvn/maven.config`). When the answer says how
long to wait (`Retry-After`), Maven waits that long instead: up to 5 minutes each time, so up to 30 minutes for one file, and a job that
seems to hang may be doing this. When it asks for more than 5 minutes, Maven gives up at once. Wait a few minutes and re-run the failed
job; it gets another runner.

It should be rare, because a normal run downloads nothing (issue #1499, ADR-226):

- **What the cache is.** One copy of the Maven repository (`~/.m2/repository`) in the GitHub Actions cache, named
  `maven-<kind of runner>-<hash of backend/pom.xml>`. Shard 1 of `ci.yml` saves it after it passed, when there is none for this
  `pom.xml` yet, and only on a GitHub-hosted runner. The other shards, the two on-request jobs and the api image build only read it. On
  `main` only a copy saved on `main` is read, and the image build takes only the copy for exactly its own `pom.xml`.
- **See if it works.** `Downloading from central` in the log of a shard or of "Build and push api" names each file that was fetched. A
  few or none is normal. Hundreds are normal only in the first runs after `pom.xml` changed. In "Build and push api" the step
  "Hand it to the image build" says how many files it got and from which copy; 0 files means the build downloads everything.
- **After a change of `pom.xml`** the release of that merge downloads everything, and so does each later one until shard 1 has passed
  once on `main`. If shard 1 failed there, even on a test that has nothing to do with it, no copy was saved: re-run that failed job.
- **Clear it**, when a file in it is damaged (an error such as `invalid LOC header` or `zip END header not found` that a re-run does
  not cure):

  ```bash
  gh cache list --repo RincolTech-Solutions-ltd/bms-platform --key maven-
  gh cache delete <id> --repo RincolTech-Solutions-ltd/bms-platform
  ```

  The next CI run on `main` downloads everything once and saves a new copy. Until then an image build downloads everything too.
- **Space.** One copy is about 135 MB, of the 10 GB GitHub keeps for the repository. A copy nobody read for 7 days is deleted by itself.

### The Frontend check is red or slow

"Frontend (types, tests, build)" runs nothing itself: it reads the results of six parts (issue #1678, ADR-248). Open the red part:

| Part | Holds | The same on a laptop, in `frontend/` |
|---|---|---|
| Frontend unit tests 1 and 2 of 2 | The unit tests; in 2 also the typed API client and the types | `npm test -- --shard=1/2`, `npm run gen:api`, `npm run lint` |
| Frontend layout checks 1 and 2 of 2 | The layout checks in Chromium | `npm run test:layout -- --shard=1/2` |
| Frontend WebKit, build and offline checks 1 and 2 of 2 | The layout checks in WebKit, the build, the offline checks | the commands of `frontend-app` in `ci.yml` |

- **How long it takes:** a part runs 5 to 11 minutes, but what a person waits counts from the creation of the run, and with busy runners
  the parts first wait for a free one: on 29 Dec 2026 the check then took 20 minutes. Compare a part's own time in its log before
  calling it slow.
- **"help videos not fetched"**: a file was tried 3 times and did not arrive whole; re-run the part. "not asked for" beside a file means
  that the 10 minutes for all files were over first, because GitHub was slow: nothing is wrong with the file, re-run the part later. With 404 the release does not hold the
  file, and a re-run does not help: publish it (`help-videos.md`).
- **Re-run only what failed:** `gh run rerun <run id> --failed`. The parts that passed keep their result, and the required check
  runs again after them.
- **"a frontend part did not pass (... cancelled ...)"**: a newer push cancelled the run, or a part reached its limit of 30 minutes. A
  part takes well under 15. Look for a test that hangs before you re-run it.
- **"a frontend part did not pass (... skipped ...)"**: a part did not start at all. That is a fault in `ci.yml`, never a pass.
- **A part has grown past 15 minutes:** raise its number of parts in `ci.yml`: the `shard` list, the `/2` of its commands and the
  "of 2" of its name, and its commands in `.github/scripts/test_ci_parts.py`, which fails while the two differ. Never change the name of the required
  check: branch protection waits for that exact name.
- **"the build holds no help video"**: `check-help-precache.mjs` needs the videos in the build. On a laptop run
  `npm run help:videos:fetch` before `npm run build`.
- **A new test file** needs nothing here when it ends like the others: `*.test.ts(x)` in `src/`, and `*.layout.test.ts`,
  `*.webkit.layout.test.ts` or `*.sw.test.ts` in `layout/`. Any other place turns "Workflows, scripts and compose files" red.

### Detected resolved migration not applied to database: N

Flyway runs with outOfOrder off. A migration whose version is below one the database already has (V178
merged after V180 and V181 had reached staging, 18 to 21 Dec 2026, issue #1334) is never applied there, and
Flyway's validate refuses every later release with this message. The migration order guard
(`.github/workflows/migration-order-guard.yml` on pull requests, and the first job of `deploy.yml`) stops a
new one; this is the recovery for one that got through. Do not turn on outOfOrder.

When the Deploy run itself fails at "Refuse a migration change that the release on staging cannot take", nothing
reached staging: fix it on main (renumber the new migration, or restore the edited, deleted or renamed one) and
every later commit deploys again. A change made on purpose to an applied migration (edited, deleted or renamed) is
let through only by a `Migration-Repair: <file name>` line in a commit message, and the servers then need the same
repair by hand. The line never lets through a new migration numbered at or below the highest one out: that is always
renumbered (issue #1336).

The same step compares with the commit the `staging` pointer names, read from the registry. It fails closed
(issue #1336) when:

- the pointer cannot be read: the package is missing or renamed, or the tag's manifest or config is missing. Only a
  true first deploy compares with the commit before: the package lists its tags and `staging` is not one, or, for a
  brand new package that does not exist yet, the repository variable `BMS_FIRST_DEPLOY` is `true` (Settings, Secrets
  and variables, Actions, Variables). Delete that variable after the first deploy; while it is left set and the
  pointer exists, every Deploy run shows a warning saying so (issue #1344). A `staging` missing from the tag list is
  fetched once more before the fallback, and used if it still resolves;
- the pointer names a commit that is not on main (a branch build, a force push). Point `staging` at a release built
  from main (`docs/runbooks/rollback.md`, with a `sha-<7>` tag from main), then re-run the Deploy run.

1. **No server has applied version N yet?** (check `flyway_schema_history` on staging and production, query
   below.) Then renumber the file on main above the highest version in a pull request, with its ADR and
   comments. Nothing on the host is needed: the next release applies it in order. Otherwise go on.
2. **Check the migration is expand-only** (adds tables, columns, indexes, grants; no drop, rename or data
   change that a later migration on the server already depends on). If it is not, stop and plan it as a new
   migration above the highest version instead.
3. **Get the exact file** of the failed release, from a clone on a laptop, and copy it to the host:

   ```bash
   git show <sha>:backend/src/main/resources/db/migration/VN__<name>.sql > VN__<name>.sql
   scp VN__<name>.sql bms@<staging host>:/tmp/
   ```

4. **Work out Flyway's checksum**: CRC32 over the file's lines, read as UTF-8 without a leading byte order
   mark and without line endings, as a signed 32-bit number. First run it on a migration the server already
   has and compare with that row's `checksum` (query below); if they differ, do not insert anything.

   ```bash
   python3 - VN__<name>.sql <<'PY'
   import re, sys, zlib
   text = open(sys.argv[1], encoding="utf-8").read().lstrip("\ufeff")
   lines = re.split(r"\r\n|\r|\n", text)
   if lines and lines[-1] == "":
       lines.pop()
   crc = 0
   for line in lines:
       crc = zlib.crc32(line.encode("utf-8"), crc)
   print(crc - 2**32 if crc >= 2**31 else crc)
   PY
   ```

5. **Apply it and record it in one transaction**, the way the migrate step would:
   - As `bms_owner` logged in directly (`-U bms_owner -d bms`), the role the migrate step connects as
     (`BMS_OWNER_USER`), never as `postgres` and without `SET ROLE`, so the new objects get the same owner. Run
     `SHOW search_path;` in that session first: it must be the same as when the migrate step runs (`"$user",
     public` unless the role was given another), so unqualified names land in the schema that holds
     `flyway_schema_history`.
   - psql does not fill in Flyway placeholders. `grep -n '\${' VN__<name>.sql` must find nothing; if it finds
     `${...}`, replace each by hand with the value Flyway would use (`${flyway:user}` is `bms_owner`,
     `${flyway:database}` is `bms`) in the copy you run, but compute the checksum in step 4 on the file as it is
     in git.
   - A Java migration (`V<n>__<Name>.java`) cannot be run this way; renumber it (step 1) instead.
   - `description` is the file name's part after `__` with `_` as spaces.

   ```bash
   docker cp /tmp/VN__<name>.sql bms-postgres-1:/tmp/
   docker exec -i bms-postgres-1 psql -U bms_owner -d bms -v ON_ERROR_STOP=1 --single-transaction <<'SQL'
   \i /tmp/VN__<name>.sql
   INSERT INTO flyway_schema_history
     (installed_rank, version, description, type, script, checksum, installed_by, execution_time, success)
   SELECT max(installed_rank) + 1, 'N', '<name with spaces>', 'SQL', 'VN__<name>.sql', <checksum>,
          'bms_owner', 0, true
   FROM flyway_schema_history;
   SQL
   docker exec bms-postgres-1 psql -U bms_owner -d bms -c \
     "SELECT installed_rank, version, checksum, success FROM flyway_schema_history ORDER BY installed_rank DESC LIMIT 5"
   ```

   The row's `installed_rank` is above the higher versions: that is expected, Flyway only checks that every
   version it knows is in the table with the same checksum.

6. **Retry the release**: `rm /opt/bms/state/last_failed_tag`. The next timer run (within 2 minutes) deploys
   it; the journal shows the migrate step pass and Telegram gets `RESOLVED`. Remove the copied files from
   `/tmp` on the host and in the container.

## Old app copies after a deploy (ADR-078)

Before `web` is replaced, `deploy.sh` copies the outgoing build's hashed files into the volume
`bms_web_assets`, so a phone still on the previous app copy keeps loading its screens. The deploy log
shows `kept <n> hashed files of earlier builds (<size>)`; a line starting `warning: the outgoing web
files were not kept` means only that old copies may need a reload, and the deploy went on (the step
failed, or ran past its 60 seconds, `BMS_KEEP_ASSETS_TIMEOUT`). Files leave the volume 14 days after
they leave the live build (`BMS_KEEP_ASSETS_DAYS` in `.env`, a whole number of days, changes it).

Manual check after a deploy, from any machine (never needed for a normal deploy):

1. Before the deploy, note one hashed name the live build uses:
   `curl -s https://<platform host>/ | grep -o '/assets/index-[^"]*\.js'`.
2. After the deploy, the same command shows a new name, and the old one still loads:
   `curl -sI https://<platform host>/assets/index-<old hash>.js` answers `200` with
   `cache-control: public, max-age=31536000, immutable`. Only a pack (`assets/offline-pack-*`) goes after a day (ADR-150 decision 10).
3. `curl -sI https://<platform host>/` and `curl -sI https://<platform host>/sw.js` answer
   `cache-control: no-cache`.
4. On the host, what is kept: `docker compose --project-name bms -f /opt/bms/compose.yml exec web du -sh /srv/previous`.

The volume holds copies only; deleting it (`docker volume rm bms_web_assets` while `web` is stopped)
loses nothing but those copies. The CI test `deploy/tests/keep-assets-test.sh` runs the same switch
against both compose files with three small builds.

## No gap during the switch (ADR-083)

`deploy.sh` starts the new `api` and `web` container beside the running one and stops the old one
only once the new one is healthy, so the site keeps answering through a deploy and a rollback. The
deploy log shows `starting a new api container beside the running one` and `api switched` (the
same for web), and `proxy unchanged; kept running` when the proxy image holds the same caddy and
Caddyfiles. Lines to know:

- `the new api container is not healthy; removing it, the old one keeps serving`: the release did
  not start. Its last 40 log lines follow; the previous release is still live and the rollback
  finds nothing to change, unless `.env` changed since it started: then the rollback recreates it with the new
  `.env` (`docs/runbooks/rollback.md`, "When the rollback itself is unhealthy").
- `<n> MB free, a second api needs <m> MB; restarting api in place (a short gap)`: the host, or
  `bms.slice` below its `MemoryHigh`, had less than the api's own memory limit plus 64 MB free, so
  the api restarted as before. Caddy holds requests for up to 30 seconds and the app says it is
  updating. On the Pi this is not expected since the slice was raised to 1500/1600 MB (decision
  D37) and then to 2000/2100 MB (D275, 16 Nov 2026): with about 880 MB in the slice, 240 MB of it inactive
  file cache (30 Dec 2026), it has about 1.35 GB free below `MemoryHigh` as this check counts it,
  and a normal deploy runs two `api` containers for the length of the switch. If this line appears,
  check `cat /sys/fs/cgroup/bms.slice/memory.current` and what grew in the slice.
  `BMS_ROLL_MIN_FREE_MB` in `.env` can replace the api's limit with a measured start-up peak plus a
  margin.
- `warning: the incoming web files were not kept; restarting web in place (a short gap)`: the
  new build's hashed files could not be copied into `bms_web_assets` before the switch, so web was
  not overlapped (the old container could not have served them). Nothing else to do; check disk space
  if it repeats.
- During a switch `docker compose ps` shows two `api` (or `web`) containers, numbered on; that is
  expected. Two left after a deploy means it was interrupted: the next deploy removes the extra one.

The CI test `deploy/tests/no-gap-test.sh` drives the same switch on both compose files under GET
and POST traffic and fails on any answer that is not 200 within 3 seconds.

**postgres is not restarted by a deploy.** Before #587 every staging deploy recreated postgres: its `initdb` bind
mount pointed into `releases/<tag>/`, so the path (and the service's config hash) changed with each release. It now mounts
the host's fixed `/opt/bms/postgres/initdb` (`BMS_HOST_ROOT`, default `/opt/bms`), which `pull-staging.sh` seeds on a new
host (or when the folder is empty) and refreshes in place after each good deploy; `deploy.sh` gets the same root as
`BMS_HOST_ROOT`. The first deploy after #587 still recreates postgres once, because the mount path changes that one time. A `Container bms-postgres-1 Recreate` line in the deploy log now means the
postgres image or its settings really changed; check `POSTGRES_IMAGE` in `.env` and the postgres block of the compose file.

## Old apps update by themselves; forcing it (ADR-088)

Every API answer carries `Bms-Build` (the `git_sha` of `/version`). A phone whose app is another
build fetches the new one in the background and changes to it by itself: some seconds after it is opened or
come back to, while nobody has touched it (issue #1519), else when the person leaves the app, comes back or has not touched
it for 3 minutes. "Updating the app" covers the change until a screen is there, about a second on a good line; on a slow one it shows a bar and says that the internet is slow (issue #1622). A cart on Sell or a form with typed changes holds
it. Nothing to do for a normal deploy, nor for a rollback: a phone takes the older build the same way.
Chrome on an iPhone has no service worker: it asks the web server for `/app-build.json` instead (issue #1425). To see which build
the web server serves, `curl -s https://<tenant host>/app-build.json` names the same id as the `bms-build` mark in the page.

**`BMS_MIN_CLIENT_BUILD`** (API, `.env`, empty by default) makes it immediate: an app built before
it is answered 426 `app_too_old` and shows the update screen, "Updating the app" with how much is saved, until the
new app has loaded. Set it only for a release that changes the API in a way the previous screens
cannot handle (a field removed or renamed, a request shape changed, a new required field), never for
an ordinary release.

1. Deploy the release as usual and check that it is live: `curl -s https://<platform host>/version`
   names its sha tag. Setting the value before the new web build is served would send every phone
   to the same old build (one reload a minute stops a loop, but the app would show the update screen).
2. Take the release commit's time, UTC: `TZ=UTC git show -s --date=format-local:%Y%m%d%H%M%S --format=%cd <commit>`
   (for example `20261025140000`). Any other format stops the API at start, and the old release keeps
   serving.
3. Set `BMS_MIN_CLIENT_BUILD=<that time>` in `/opt/bms/.env` and recreate the api the usual way
   (`deploy.sh` with the same tag). Check:
   `curl -s -o /dev/null -w '%{http_code}\n' -H 'Bms-Client-Build: sha-0000000; built=20000101000000' https://<tenant host>/api/v1/me`
   answers `426`.
4. Leave it set. A later release does not need it changed unless it breaks old screens again; then
   raise it to that release's time. Clearing it (empty) serves every build again.
5. **Before a rollback, clear it** (`docs/runbooks/rollback.md` step 5). A minimum later than the
   running API's own build (`BMS_GIT_TIME` in its image) is ignored with a warning in the API log,
   so a rollback with it left in place does not lock phones out, but the setting then means nothing
   until it is cleared or the newer release is back.

The guard compares the minimum with the **API's** build time, which is the web app's too only
because `api` and `web` always deploy from the same tag (ADR-006: build once, one tag for every
image). Never run an api and a web of different releases with `BMS_MIN_CLIENT_BUILD` set. An image
built without `GIT_TIME` (a manual build) cannot guard a rollback, and the API says so with a warning
in its log at start.

Requests without a build time (curl, payment callbacks, apps from before #576) are never refused.
Offline sales queued on a phone stay queued through the update and are sent by the new app.

## Manual deploy (only when the pipeline is unavailable)

Run exactly what the pipeline runs, on the host: as `deploy` in production, as `bms` on staging.

```bash
cd /opt/bms
# production, if the packages are private: a token with read:packages only
echo "$TOKEN" | docker login ghcr.io --username <github-user> --password-stdin
./deploy.sh sha-<7>          # or vX.Y.Z on production
docker logout ghcr.io
```

The files in `/opt/bms` must match the repository at that commit (the production workflow copies
them from `deploy/`; the staging puller installs them from the release's proxy image). Never edit them
on the host. On staging, a manual deploy of a tag other than the pointer's is undone by the next
timer run; stop `bms-pull.timer` first if it must stay.

## Reading the result

- Exit 0: live; `state/current_tag` holds the tag.
- Exit 1 with `failed-signature`: a cosign verification did not pass. Nothing was pulled beyond the
  manifest and nothing changed (ADR-018 finding H2).
- Exit 1 with `refused-downgrade`: the release is older than the one already live and
  `state/allow_downgrade` does not exist (ADR-018 finding L1).
- Exit 1 with `failed-migration` in `state/history.log`: the migration failed and nothing was
  switched. Fix forward with a new migration in a pull request. A `V98:` message about staff
  users sharing a phone is fixed in the data instead: `docs/runbooks/staff-duplicate-phones.md`.
- Exit 0 with a `staff email:` or `operator email:` WARNING in the migrate log: an email still holds a space after V135;
  the deploy is fine, fix the rows the same day with `docs/runbooks/staff-email-left-over.md`.
- Exit 1 with `failed-health` then `rolled-back-to`: the new release did not become ready and the
  previous one is serving again. See `docs/runbooks/rollback.md`.
- Exit 2: invalid tag. Exit 3: another deploy holds the lock.

```bash
tail -n 20 /opt/bms/state/history.log
docker ps -a --filter label=com.docker.compose.project=bms
docker logs --tail 100 "$(docker ps -aq --filter label=com.docker.compose.project=bms --filter label=com.docker.compose.service=api | head -n 1)" 2>&1
```
