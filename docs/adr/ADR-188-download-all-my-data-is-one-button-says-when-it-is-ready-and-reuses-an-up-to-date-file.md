# ADR-188: Download all my data is one button, says when it is ready, and reuses an up-to-date file

## Status

Accepted (18 Dec 2026; issue #1241, slice A of #1240, a follow-up of #334). Amends ADR-074 (the card of "Download my data")
and builds on ADR-050 (Web Push, the kernel event `PushNotice`), ADR-038 (report runs) and ADR-187 (the weekly copy's
result on the card). One migration, V181: `report_runs.snapshot_ids` keeps the snapshot the run read the books in and
`report_runs.snapshot_audit_rows` the business's data audit rows that snapshot saw (decision 6); the estimate and the last file read `report_runs` as it is, and the change check reads `audit_log` through its existing index.

## Context

The owner tried "Download my data" on a live business (18 Dec 2026) and found three problems. The button did not download: it
started a background build of about 30 seconds for 2.5 MB, and a second button, "Save the workbook", appeared later with no
word of explanation. Nothing told the person when the file was ready if they left the page. And a second tap a few minutes later
built the whole workbook again although nothing in the business had changed. He also asked whether the card was in the right
place: it was one fieldset among the settings of Business set-up, with no menu entry and no link from Reports, and Ask BMS
could not find it.

## Decision

1. **One primary action at a time, in one place.** The card is the section **Your data** of Business set-up (`#your-data`),
   headed on its own after the settings form, named **Download all my data**. Idle, its one primary button is **Get my data in
   Excel**. While the file builds the same place says "Preparing your Excel file, about N seconds" and shows no button and no
   spinner over the page. Ready, its one primary button is **Save to my phone**. Failed, it says why in plain words and offers
   Get my data in Excel again. The last file shows with its date, size and the day it is deleted.
2. **The estimate is the business's last build.** `GET /data-export` returns `estimate_seconds`: the seconds from start to
   finish of the business's newest ready data export, rounded up and kept between 5 and 600; 30 before any has finished.
3. **The save starts by itself where it can.** When this page asked for the file and is still open when it is ready, the card
   fetches the signed link and opens the download without a tap. A browser may still ask first; Save to my phone stays.
4. **Ready while elsewhere: an in-app notice and a push, the same words.** Both say "Your Excel file is ready. Tap to save."
   and open the card. The push is a new template `core.data_export_ready`, published as a `PushNotice` to
   `Users({requester})` in the transaction that marks the run ready (`RunExecutor`), so it exists exactly when the file does,
   for the person who asked only, through the existing devices (`push_subscriptions`) and sender; the outbox row and the device
   are both under RLS, so it never reaches another business. Its text names no business, no person and no figure; its path is
   `/staff/setup#your-data`. The weekly copy made for the email is not announced. The in-app notice is the staff layout's
   `ExportReadyNotice`: the card keeps the run's id in this browser when it asks (`localStorage`, the id only), and while one
   is kept the layout reads the card's status; once that run is ready it shows one quiet information notice on every screen
   but Business set-up, with Save to my phone (which saves at once on arrival) and Not now. A run that is not the caller's
   newest (another person's on a shared phone), or that failed, is dropped without a word. There is no in-app notification
   inbox in the product today; this follows the layout notices of ADR-046 instead of adding one.
5. **An up-to-date file is reused.** `POST /data-export/runs` answers 200 with the caller's last ready file, with no new job,
   while it is dated the business's today (its `as_of` equals today's business date, in the business's time zone) and the
   business holds no change it does not (decision 6). A file of an earlier day is never reused, because some sheets change with
   the date alone: the lending arrears (days overdue) and what each credit buyer owes, by age. The card says "Your Excel file from <time> is up to
   date" and Save to my phone serves it at once, with a small **Make a fresh one** (`?fresh=true`) that always builds. When the
   data changed, the card says "Your data changed since <time>" and the primary button builds a new file; the older file can
   still be saved from a quiet link.
6. **The change signal is the audit log, read against the run's snapshot.** Every write of a business is audited in its own
   transaction (chapter 6 section 6.5), so the audit row commits together with the data it records. When the runner takes
   its one REPEATABLE READ snapshot, the same first statement returns `pg_current_snapshot()`, stored on the run as
   `report_runs.snapshot_ids` (V181) with `snapshot_at`. The next statement, in the same snapshot, counts the business's
   `audit_log` rows from one day before the run's request row on, apart from actions that change nothing the workbook holds:
   `core.auth.*` (sign-in and out), and the subjects `core.report_run`, `core.document`, `core.documents`,
   `core.push_subscription`, `core.feedback`, `core.data_export_settings`, `core.ai` and `core.help`; it is stored as
   `report_runs.snapshot_audit_rows` (V181). The file misses a change exactly when the same count is higher now: `audit_log`
   is append-only, so a higher count is a row the snapshot did not see, whether it committed after the snapshot or was still
   open when it was taken.

   The test is deliberately not `pg_visible_in_snapshot`: a row written inside a savepoint (Spring `NESTED`, the
   `SmsEvents`-style savepoints), a PL/pgSQL `EXCEPTION` block or a JDBC connection with `autosave` carries a subtransaction
   id as its `xmin`, and `pg_current_snapshot()` lists top-level ids only, so such a row of a batch still open at the snapshot
   would be called seen and its batch, once committed, would be missing from a file called up to date (review of #1244,
   must-fix A). The count has no such gap: the open batch's rows are invisible to the snapshot whatever their id. A
   first version compared each row's `xmin` with the snapshot's `xmin` instead. It was meant to be conservative, but any
   transaction open anywhere in the database at the snapshot, of any business, set that `xmin` below the business's own
   writes, so a busy database would call almost every file changed (CI of the merge with main, shard 3, failed on it). The
   count reads only the business's rows through RLS, so another business's transaction changes nothing.

   The row's time is not the test, because `created_at` is `now()`, the time its transaction *started*: an import commit batch
   (up to 10 minutes) that starts before the request and commits after the snapshot writes an audit row older than both, and a
   comparison of times would call the file up to date while it lacks that batch. Time only bounds the scan: the runner and the check each run one
   `count(*)` over the `(tenant_id, created_at DESC)` index from one day before the run's request row (`core.reports.run`) on, a
   margin far longer than any audited write stays open (the connection's statement and idle limits, import batches of
   minutes), so it costs a short range however large the business. A run with no stored snapshot (made before V181) counts as
   changed: that costs one rebuild, never a stale file. This was the cheapest reliable signal: no per-business "last change" stamp exists, and adding one would mean a
   trigger or a write on every table of every module.
7. **A second request joins the build.** A request while the caller's identical build is queued or running returns that run
   (200), under the per-requester lock `RunService.insert` already takes, so taps at once make one job. The open build is
   looked for before the last file, so a request while a Make a fresh one builds joins it instead of getting the older file. The join is per person,
   not per business: a file is fetched by the person it was made for only (FR-DOC-03), so another administrator gets a build of
   their own, which the runner starts after the first one (one run at a time per business).
8. **Easy to find.** The menu's Business group and the More page list **Download all my data** for whoever holds
   `core.data_export.run` (the Owner is always an administrator, who does), the Retail page's Reports group and the lending
   Reports page link it, and feature search and Ask find it by export, excel, backup, download data and sheets. The help
   article How do I download my data to Excel? (`download-my-data`) has its walkthrough script in the house style of ADR-183,
   run on the mock by the walkthrough suite of ADR-185; per-list "Export to Excel" buttons are a separate issue.

## Consequences

**Better:** one obvious button and one obvious next step; the person who leaves the page is told, in the app and on the phone;
a repeat tap costs no build when nothing changed; the copy is one tap from the menu, Reports, search and Ask.

**Worse:** the change check trusts that every write is audited; a write path that forgets its audit row would let an old file
look up to date until the next audited change. The in-app notice is per browser: a person who asked on a laptop and opens the
app on a phone gets the push there, not the notice. Joining is per person, so two administrators asking at once build twice.
The change check counts from the snapshot's oldest open transaction, so a long transaction elsewhere in the database when the
file was built can make a same-day write the file does hold count as a change, and the next request rebuilds.

**Watch for:** a deploy that changes data with no audit row (a Flyway data migration, an operator SQL fix) or changes the
workbook's columns leaves an older file of the same day looking up to date until the next audited change or the next day;
**Make a fresh one** always builds. A new audited action that changes nothing exported (a new kind of sign-in event, a new file kind) only costs an
unneeded rebuild until it is added to the exclusions; never add a data subject there. A browser that blocks a download
without a tap still shows Save to my phone, so the person is never stuck. If an inbox of notifications is built later, the
ready notice moves into it with the same template.
