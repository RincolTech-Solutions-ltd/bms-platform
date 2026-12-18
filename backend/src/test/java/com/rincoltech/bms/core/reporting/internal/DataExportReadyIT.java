package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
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

    // ---- helpers
    // ---------------------------------------------------------------------------------------------------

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

    // ---- the ready notice
    // -------------------------------------------------------------------------------------------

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

    // ---- reuse, rebuild and joining
    // ---------------------------------------------------------------------------------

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

        // A change of the business's data, made through its own route (audited like every write).
        s.api().product("DXR-02", 700, 1200);
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isFalse();
        ResponseEntity<JsonNode> changed = ask(s.t(), s.owner(), false);
        assertThat(changed.getStatusCode().value()).as("%s", changed.getBody()).isEqualTo(202);
        assertThat(changed.getBody().get("id").asString()).isNotEqualTo(first);
        drain();
        assertThat(card(s.t(), s.owner()).get("last_file_up_to_date").asBoolean())
                .isTrue();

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
}
