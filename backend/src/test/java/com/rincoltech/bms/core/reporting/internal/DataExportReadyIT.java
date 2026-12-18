package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Download all my data, one button (issue #1241, ADR-188, FR-RPT-12 and FR-RPT-13): when the workbook is ready the person who
 * asked, and nobody else, in this business only, gets a push whose text names nobody and nothing and opens the card; the
 * weekly copy made for the email is not announced; the card estimates the build from the business's last one; a ready file
 * is handed back with no new build while nothing in the business changed since it was asked for, a change or Make a fresh one
 * builds a new one, and two requests at once join one build. Every business, person and device is fabricated; nothing is sent
 * (the scheduler is off), the test reads the outbox rows.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false"
        })
class DataExportReadyIT extends ReportsItSupport {

    static final String PERM = DataExportIT.PERM;
    static final String TEMPLATE = "core.data_export_ready";

    @Autowired
    DataExportWeekly weekly;

    // ---- helpers ---------------------------------------------------------------------------------------------------

    /** A shop with one item, and its Owner (a tenant administrator with a user row). */
    record Shop(TestDatabase.Fixture t, RetailTestSupport api, UUID owner) {}

    Shop shop() {
        TestDatabase.Fixture t = TestDatabase.tenant("dxr", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        api.product("DXR-01", 600, 1000);
        return new Shop(t, api, DataExportIT.owner(t));
    }

    /** Another active administrator of the business. */
    static UUID admin(TestDatabase.Fixture t) {
        UUID id = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                    INSERT INTO users (id, tenant_id, kind, full_name, email, status)
                    VALUES (?, ?, 'staff', 'Test Admin', ?, 'active')
                    """)
                .params(id, t.tenantId(), "admin-" + id + "@example.test")
                .update();
        TestDatabase.owner()
                .sql("INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, granted_by)"
                        + " VALUES (?, ?, ?, 'tenant_admin', ?)")
                .params(UUID.randomUUID(), t.tenantId(), id, id)
                .update();
        return id;
    }

    /** A device row for the person, as the owner (the routes are covered by PushIT); the values only satisfy the checks. */
    static void device(TestDatabase.Fixture t, UUID user) throws Exception {
        String endpoint = "https://fcm.googleapis.com/fcm/send/test-" + UUID.randomUUID();
        String hash = HexFormat.of()
                .formatHex(MessageDigest.getInstance("SHA-256").digest(endpoint.getBytes(StandardCharsets.UTF_8)));
        TestDatabase.owner()
                .sql("""
                    INSERT INTO push_subscriptions (id, tenant_id, user_id, endpoint, endpoint_hash, p256dh, auth, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, now())
                    """)
                .params(UUID.randomUUID(), t.tenantId(), user, endpoint, hash, "A".repeat(87), "A".repeat(22))
                .update();
    }

    ResponseEntity<JsonNode> ask(TestDatabase.Fixture t, UUID user, boolean fresh) {
        return call(HttpMethod.POST, "/api/v1/data-export/runs" + (fresh ? "?fresh=true" : ""), t, user, PERM);
    }

    JsonNode card(TestDatabase.Fixture t, UUID user) {
        ResponseEntity<JsonNode> card = call(HttpMethod.GET, "/api/v1/data-export", t, user, PERM);
        assertThat(card.getStatusCode().value()).as("%s", card.getBody()).isEqualTo(200);
        return card.getBody();
    }

    /** Asks, runs the queue and returns the run's id. */
    String exportReady(Shop s) throws InterruptedException {
        ResponseEntity<JsonNode> posted = ask(s.t(), s.owner(), false);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        JsonNode latest = card(s.t(), s.owner()).get("latest");
        assertReady(latest, "the data export");
        return latest.get("id").asString();
    }

    /** The push rows of the ready notice, by tenant: recipient and params. */
    static List<Map<String, Object>> told(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("""
                    SELECT recipient, params::text AS params FROM notification_outbox
                     WHERE tenant_id = ? AND channel = 'push' AND template_key = ?
                    """)
                .params(t.tenantId(), TEMPLATE)
                .query()
                .listOfRows();
    }

    static long runs(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM report_runs WHERE tenant_id = ? AND report_key ="
                        + " 'core.data_export' AND params->>'copy' IS DISTINCT FROM 'weekly'")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    // ---- the ready notice -------------------------------------------------------------------------------------------

    @Test
    void frRpt13_theReadyPushGoesToTheRequesterAloneInTheirBusinessNamesNothingAndOpensTheCard() throws Exception {
        Shop s = shop();
        UUID colleague = admin(s.t());
        device(s.t(), s.owner());
        device(s.t(), colleague);
        Shop other = shop();
        device(other.t(), other.owner());

        String run = exportReady(s);

        List<Map<String, Object>> rows = told(s.t());
        assertThat(rows).hasSize(1);
        assertThat(rows.getFirst().get("recipient")).isEqualTo("user:" + s.owner());
        String params = String.valueOf(rows.getFirst().get("params"));
        assertThat(params).contains("/staff/setup#your-data").doesNotContain("Test Owner", "DXR-01", "example.test");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM notification_outbox WHERE idempotency_key = ?")
                        .param("push:" + TEMPLATE + ":" + run + ":" + s.owner())
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        assertThat(told(other.t())).as("another business hears nothing").isEmpty();
    }

    @Test
    void frRpt13_theWeeklyCopyMadeForTheEmailIsNotAnnounced() throws Exception {
        Shop s = shop();
        device(s.t(), s.owner());
        weekly.tick();
        drain();
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM report_runs WHERE tenant_id = ? AND params->>'copy' =" + " 'weekly'")
                        .param(s.t().tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        assertThat(told(s.t())).isEmpty();
    }

    // ---- the estimate and the last file
    // ------------------------------------------------------------------------------

    @Test
    void frRpt12_theCardEstimatesFromTheLastBuildAndShowsTheLastFileWithItsSize() throws Exception {
        Shop s = shop();
        JsonNode before = card(s.t(), s.owner());
        assertThat(before.get("estimate_seconds").asLong()).isEqualTo(30);
        assertThat(before.get("last_file").isNull()).isTrue();
        assertThat(before.get("last_file_up_to_date").isNull()).isTrue();

        String run = exportReady(s);
        TestDatabase.owner()
                .sql("UPDATE report_runs SET started_at = finished_at - interval '42.3 seconds' WHERE id ="
                        + " ?::uuid")
                .param(run)
                .update();
        JsonNode after = card(s.t(), s.owner());
        assertThat(after.get("estimate_seconds").asLong()).isEqualTo(43);
        assertThat(after.get("last_file").get("id").asString()).isEqualTo(run);
        assertThat(after.get("last_file").get("size_bytes").asLong()).isPositive();
        assertThat(DataExportService.estimateSeconds(1L)).isEqualTo(5);
        assertThat(DataExportService.estimateSeconds(9000L)).isEqualTo(600);
    }

    // ---- reuse, rebuild and joining ---------------------------------------------------------------------------------

    @Test
    void frRpt12_anUpToDateFileIsHandedBackWithNoNewBuild() throws Exception {
        Shop s = shop();
        String run = exportReady(s);
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isTrue();

        ResponseEntity<JsonNode> again = ask(s.t(), s.owner(), false);
        assertThat(again.getStatusCode().value()).as("%s", again.getBody()).isEqualTo(200);
        assertThat(again.getBody().get("id").asString()).isEqualTo(run);
        assertThat(again.getBody().get("status").asString()).isEqualTo("ready");
        assertThat(runs(s.t())).isEqualTo(1);
    }

    @Test
    void frRpt12_aChangeInTheBusinessOrMakeAFreshOneBuildsANewFile() throws Exception {
        Shop s = shop();
        String first = exportReady(s);
        // The test clock is pinned, so without a step both files would finish at the same instant and the card's last
        // file (newest finished_at, then id) would be either one, by the order of two random ids (issue #1283). Time
        // passes between two builds, as it does in a real business; the business day stays the same.
        clock.set(TestReports.START.plus(Duration.ofMinutes(1)));

        // A change of the business's data, made through its own route (audited like every write).
        s.api().product("DXR-02", 700, 1200);
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isFalse();
        ResponseEntity<JsonNode> changed = ask(s.t(), s.owner(), false);
        assertThat(changed.getStatusCode().value()).as("%s", changed.getBody()).isEqualTo(202);
        assertThat(changed.getBody().get("id").asString()).isNotEqualTo(first);
        drain();
        JsonNode rebuilt = card(s.t(), s.owner());
        assertThat(rebuilt.get("last_file").get("id").asString())
                .as("the card's last file is the new build")
                .isEqualTo(changed.getBody().get("id").asString());
        assertThat(rebuilt.get("last_file_up_to_date").asBoolean()).isTrue();

        // Make a fresh one: a new build although nothing changed.
        ResponseEntity<JsonNode> fresh = ask(s.t(), s.owner(), true);
        assertThat(fresh.getStatusCode().value()).as("%s", fresh.getBody()).isEqualTo(202);
        drain();
        assertThat(runs(s.t())).isEqualTo(3);
    }

    @Test
    void frRpt12_anotherBusinessesChangeDoesNotMakeThisFileOutOfDate() throws Exception {
        Shop s = shop();
        exportReady(s);
        shop().api().product("DXR-09", 700, 1200);
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isTrue();
    }

    @Test
    void frRpt12_requestsAtOnceJoinOneBuild() throws Exception {
        Shop s = shop();
        int n = 6;
        CountDownLatch go = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(n);
        try {
            List<Callable<ResponseEntity<JsonNode>>> calls = java.util.Collections.nCopies(n, () -> {
                go.await();
                return ask(s.t(), s.owner(), false);
            });
            List<Future<ResponseEntity<JsonNode>>> futures =
                    calls.stream().map(c -> pool.submit(c)).toList();
            go.countDown();
            java.util.Set<String> ids = new java.util.HashSet<>();
            int created = 0;
            for (Future<ResponseEntity<JsonNode>> f : futures) {
                ResponseEntity<JsonNode> r = f.get();
                assertThat(r.getStatusCode().is2xxSuccessful())
                        .as("%s", r.getBody())
                        .isTrue();
                ids.add(r.getBody().get("id").asString());
                if (r.getStatusCode().value() == 202) {
                    created++;
                }
            }
            assertThat(ids).hasSize(1);
            assertThat(created).isEqualTo(1);
            assertThat(runs(s.t())).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
        drain();
    }

    // ---- what the file holds: the run's snapshot and its business date (review of #1244) ----------------------------

    // JUSTIFICATION-A3: the review of #1244 asks for one IT per must-fix; these are new tests, not
    // new mechanism.
    /** An audit row of a data change in the business, as a write's own transaction leaves it (chapter 6 section 6.5). */
    static UUID audited(Connection c, TestDatabase.Fixture t) throws Exception {
        UUID id = UUID.randomUUID();
        try (PreparedStatement insert =
                c.prepareStatement("INSERT INTO audit_log (id, tenant_id, actor_kind, branch_id, action, entity_type)"
                        + " VALUES (?, ?, 'system', ?, 'retail.product.import', 'retail.product')")) {
            insert.setObject(1, id);
            insert.setObject(2, t.tenantId());
            insert.setObject(3, t.headOffice());
            insert.executeUpdate();
        }
        return id;
    }

    /** On the connection that wrote it: whether the audit row's xmin differs from the open top-level transaction's id. */
    static boolean writtenInASubtransaction(Connection c, UUID audit) throws Exception {
        try (PreparedStatement q =
                c.prepareStatement("SELECT a.xmin::text <> (pg_current_xact_id()::text::bigint % 4294967296)::text"
                        + " FROM audit_log a WHERE a.id = ?")) {
            q.setObject(1, audit);
            try (java.sql.ResultSet r = q.executeQuery()) {
                assertThat(r.next()).isTrue();
                return r.getBoolean(1);
            }
        }
    }

    @Test
    void frRpt12_aWriteThatStartedBeforeTheRequestAndCommittedAfterTheSnapshotMakesTheFileOutOfDate() throws Exception {
        Shop s = shop();
        try (Connection before = TestDatabase.ownerDataSource().getConnection();
                Connection batch = TestDatabase.ownerDataSource().getConnection()) {
            // A write committed before the request: the snapshot sees it, so it is in the file.
            audited(before, s.t());
            // An import commit batch that starts now, stamps its audit row now (created_at is its start), and is still
            // open when the export is asked for and when the runner takes its snapshot.
            batch.setAutoCommit(false);
            audited(batch, s.t());

            String run = exportReady(s);
            assertThat(TestDatabase.owner()
                            .sql("SELECT snapshot_ids IS NOT NULL FROM report_runs WHERE id = ?::uuid")
                            .param(run)
                            .query(Boolean.class)
                            .single())
                    .as("the run keeps the snapshot it read the books in")
                    .isTrue();
            assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                    .as("the committed write is in the file; the open one is not yet in the business either")
                    .isTrue();

            // The batch commits after the snapshot: its audit row is older than the request, but the file
            // lacks it.
            batch.commit();
            assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                    .isFalse();
            ResponseEntity<JsonNode> again = ask(s.t(), s.owner(), false);
            assertThat(again.getStatusCode().value()).as("%s", again.getBody()).isEqualTo(202);
            assertThat(again.getBody().get("id").asString()).isNotEqualTo(run);
        }
        drain();
    }

    // JUSTIFICATION-A3: the review of #1244 (must-fix A) asks for an IT that writes the audit row
    // after a SAVEPOINT; a new test, not new mechanism.
    @Test
    void frRpt12_aWriteMadeInsideASavepointThatCommitsAfterTheSnapshotMakesTheFileOutOfDate() throws Exception {
        Shop s = shop();
        try (Connection batch = TestDatabase.ownerDataSource().getConnection()) {
            // An import commit batch that writes its audit row after a SAVEPOINT (as NESTED, a PL/pgSQL EXCEPTION
            // block or JDBC autosave do): the row's xmin is a subtransaction id, which a snapshot does not list.
            batch.setAutoCommit(false);
            java.sql.Savepoint row = batch.setSavepoint("import_row");
            UUID audit = audited(batch, s.t());
            batch.releaseSavepoint(row);
            assertThat(writtenInASubtransaction(batch, audit))
                    .as("the audit row carries a subtransaction id, not the top-level one")
                    .isTrue();

            // The batch is still open when the export is asked for and when the runner takes its snapshot.
            String run = exportReady(s);
            assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                    .as("the open write is not yet in the business")
                    .isTrue();

            // The batch commits after the snapshot: the file lacks its write.
            batch.commit();
            assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                    .as("a write the snapshot did not see, made inside a savepoint, still makes the file out of date")
                    .isFalse();
            ResponseEntity<JsonNode> again = ask(s.t(), s.owner(), false);
            assertThat(again.getStatusCode().value()).as("%s", again.getBody()).isEqualTo(202);
            assertThat(again.getBody().get("id").asString()).isNotEqualTo(run);
        }
        drain();
    }

    // JUSTIFICATION-A3: CI of the merge with main failed while another test context held a transaction open; a new
    // test,
    // not new mechanism.
    @Test
    void frRpt12_aTransactionOfAnotherBusinessOpenAtTheSnapshotLeavesTheFileUpToDate() throws Exception {
        Shop other = shop();
        try (Connection elsewhere = TestDatabase.ownerDataSource().getConnection()) {
            // Another business's write that starts before this business's own data is written and is still open when
            // the
            // runner takes its snapshot: the oldest open transaction of the database, so below this business's writes.
            elsewhere.setAutoCommit(false);
            audited(elsewhere, other.t());
            Shop s = shop();

            String run = exportReady(s);
            assertThat(TestDatabase.owner()
                            .sql("SELECT snapshot_audit_rows FROM report_runs WHERE id = ?::uuid")
                            .param(run)
                            .query(Long.class)
                            .single())
                    .as("the run counts the data audit rows its snapshot saw")
                    .isPositive();
            assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                    .as("every write of this business is in the file; an open transaction elsewhere changes nothing")
                    .isTrue();

            elsewhere.commit();
            assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                    .as("another business's write, committed after the snapshot, is not a change of this one")
                    .isTrue();
            ResponseEntity<JsonNode> again = ask(s.t(), s.owner(), false);
            assertThat(again.getStatusCode().value()).as("%s", again.getBody()).isEqualTo(200);
            assertThat(again.getBody().get("id").asString()).isEqualTo(run);
            assertThat(runs(s.t())).isEqualTo(1);
        }
    }

    @Test
    void frRpt12_aRunWithNoStoredSnapshotIsNeverCalledUpToDate() throws Exception {
        Shop s = shop();
        String run = exportReady(s);
        TestDatabase.owner()
                .sql("UPDATE report_runs SET snapshot_ids = NULL WHERE id = ?::uuid")
                .param(run)
                .update();
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isFalse();
        assertThat(ask(s.t(), s.owner(), false).getStatusCode().value()).isEqualTo(202);
        drain();
    }

    @Test
    void frRpt12_aFileOfAnEarlierBusinessDayIsNeverReused() throws Exception {
        Shop s = shop();
        String run = exportReady(s);
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isTrue();

        // Nothing is written, but the business's day turns: arrears and what credit buyers owe change with the date
        // alone.
        clock.set(TestReports.START.plus(Duration.ofDays(1)));
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isFalse();
        ResponseEntity<JsonNode> next = ask(s.t(), s.owner(), false);
        assertThat(next.getStatusCode().value()).as("%s", next.getBody()).isEqualTo(202);
        assertThat(next.getBody().get("id").asString()).isNotEqualTo(run);
        drain();
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .as("the new file is dated the new day")
                .isTrue();
        assertThat(runs(s.t())).isEqualTo(2);
    }

    @Test
    void frRpt12_aRequestWhileAFreshBuildRunsJoinsItInsteadOfGettingTheOlderFile() throws Exception {
        Shop s = shop();
        String old = exportReady(s);
        ResponseEntity<JsonNode> fresh = ask(s.t(), s.owner(), true);
        assertThat(fresh.getStatusCode().value()).as("%s", fresh.getBody()).isEqualTo(202);

        ResponseEntity<JsonNode> other = ask(s.t(), s.owner(), false);
        assertThat(other.getStatusCode().value()).as("%s", other.getBody()).isEqualTo(200);
        assertThat(other.getBody().get("id").asString())
                .isEqualTo(fresh.getBody().get("id").asString())
                .isNotEqualTo(old);
        assertThat(runs(s.t())).isEqualTo(2);
        drain();
    }
}
