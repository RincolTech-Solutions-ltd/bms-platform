package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.notifications.NumberKeys;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The owner replies "excel" or "pdf" to the evening WhatsApp message and gets that day's file (issue #1331, slice 3e-4 of
 * #1317, ADR-205): the reply comes through the relay with its token; only a number on an opened business's evening list,
 * with a message sent lately, is known; the file is the Evening report's own Export of the copy sent, queued for the Owner
 * with no number in its parameters, run or audit rows, and goes back to that number on the sender's next poll; any other
 * word gets one short line, an unknown number nothing; a number over its limit gets nothing; a number taken off the list
 * before its file is ready gets nothing. Every business, number and figure is fabricated; the business date is the movable
 * clock's 8 October 2026.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false",
            "bms.retail.evening-report.tenants=" + EveningReplyIT.OPEN + "," + EveningReplyIT.OPEN_FAILS + ","
                    + EveningReplyIT.OPEN_REKEY + "," + EveningReplyIT.OPEN_AT_ONCE,
            "bms.notifications.whatsapp-relay.token=" + EveningReplyIT.TOKEN
        })
class EveningReplyIT extends ReportsItSupport {

    static final String OPEN = "0e7e0000-0000-4000-8000-000000001331";
    static final String OPEN_FAILS = "0e7e0000-0000-4000-8000-000000001332";
    static final String OPEN_REKEY = "0e7e0000-0000-4000-8000-000000001333";
    static final String OPEN_AT_ONCE = "0e7e0000-0000-4000-8000-000000001344";
    static final String TOKEN = "test-relay-token-" + "fedcba9876543210fedcba9876543210";
    static final String ADMIN = RetailTestSupport.ADMIN;

    /** Fabricated numbers on the evening list, and one on no list. */
    static final String FIRST = "+256700000051";

    static final String SECOND = "+256700000052";
    static final String THIRD = "+256700000054";
    static final String CLOSED_LIST = "+256700000053";
    static final String STRANGER = "+256700000059";
    static final String FAILED_RUN = "+256700000061";
    static final String TOO_LARGE = "+256700000062";
    static final String SLOW = "+256700000063";
    static final String KEPT = "+256700000071";
    static final String TAKEN_OFF = "+256700000072";
    static final String AT_ONCE = "+256700000081";

    ResponseEntity<JsonNode> relay(HttpMethod method, String path, Object body, String token) {
        HttpHeaders h = new HttpHeaders();
        if (token != null) {
            h.add("X-Relay-Token", token);
        }
        h.setContentType(MediaType.APPLICATION_JSON);
        return http.exchange("/api/v1/channels/whatsapp" + path, method, new HttpEntity<>(body, h), JsonNode.class);
    }

    /** What the relay answers a message, as the sender gets it: the WhatsApp address of the number and the text. */
    String reply(String number, String text) {
        return replyFrom(number.substring(1) + "@s.whatsapp.net", text);
    }

    String replyFrom(String from, String text) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("from", from);
        body.put("text", text);
        ResponseEntity<JsonNode> answer = relay(HttpMethod.POST, "/replies", body, TOKEN);
        assertThat(answer.getStatusCode()).as("%s", answer.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode line = answer.getBody().get("reply");
        return line == null || line.isNull() ? null : line.asString();
    }

    /** The rows the sender's poll hands out to this number. */
    List<JsonNode> pendingFor(String number) {
        ResponseEntity<JsonNode> pending = relay(HttpMethod.GET, "/pending?max=20", null, TOKEN);
        assertThat(pending.getStatusCode()).isEqualTo(HttpStatus.OK);
        List<JsonNode> mine = new ArrayList<>();
        for (JsonNode m : pending.getBody()) {
            if (number.equals(m.get("to").asString())) {
                mine.add(m);
            }
        }
        return mine;
    }

    /**
     * A business with an Owner, its two shops' sales, the evening report on for three numbers, and today's copy sent: the
     * page's own report stored as the evening job stores it, queued now.
     */
    TestDatabase.Fixture business(String slug, UUID id, List<String> numbers) {
        TestDatabase.Fixture t = TestDatabase.tenant(slug, false, true, id);
        RetailTestSupport api = new RetailTestSupport(http, t);
        EveningReportExportIT.sales(api, t);
        UUID owner = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', 'Test Owner', ?, 'active')")
                .params(owner, t.tenantId(), "owner-" + owner + "@example.test")
                .update();
        TestDatabase.owner()
                .sql("INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, branch_id, granted_by)"
                        + " VALUES (?, ?, ?, 'tenant_admin', NULL, ?)")
                .params(UUID.randomUUID(), t.tenantId(), owner, owner)
                .update();
        TestDatabase.owner()
                .sql("UPDATE users SET is_owner = true WHERE tenant_id = ? AND id = ?")
                .params(t.tenantId(), owner)
                .update();
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_settings (id, tenant_id, enabled, phones, version)"
                        + " VALUES (?, ?, true, ?::text[], 1)")
                .params(UUID.randomUUID(), t.tenantId(), "{" + String.join(",", numbers) + "}")
                .update();
        ResponseEntity<JsonNode> page = api.get("/evening-report", ADMIN);
        // A business the operator has not opened has no page: a stored copy of any shape still counts as sent.
        String report = page.getStatusCode().is2xxSuccessful() ? page.getBody().toString() : "{}";
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_reports (id, tenant_id, business_date, report, png, pdf, queued_at)"
                        + " VALUES (?, ?, DATE '2026-10-08', CAST(? AS jsonb), '\\x00'::bytea, '\\x00'::bytea, ?)")
                .params(UUID.randomUUID(), t.tenantId(), report, Timestamp.from(clock.instant()))
                .update();
        // A sale after the message went: the live day now differs from the copy sent.
        UUID late = api.product("EVR-LATE", 1_000, 2_000);
        api.stockUp(t.headOffice(), late, "5");
        api.sell(t.headOffice(), "cash", late, "1");
        return t;
    }

    @Test
    void aReplyOfExcelOrPdfGetsThatDaysFileBackOnWhatsApp() throws Exception {
        TestDatabase.Fixture t = business("evr", UUID.fromString(OPEN), List.of(FIRST, SECOND, THIRD));

        // The route is the relay's: no token or a wrong one is 404, as every relay route.
        assertThat(relay(HttpMethod.POST, "/replies", Map.of("from", FIRST, "text", "excel"), null)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(relay(
                                HttpMethod.POST,
                                "/replies",
                                Map.of("from", FIRST, "text", "excel"),
                                "wrong-token-0123456789abcdef0123456789")
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        assertThat(reply(FIRST, " Excel "))
                .isEqualTo("Making the Excel file of your evening report for 8 Oct 2026. It will come here in a few"
                        + " minutes.");
        assertThat(reply(FIRST, "excel")).as("asked again while it is made").startsWith("Making the Excel file");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_replies WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .as("one file, however often it is asked for while made")
                .isEqualTo(1);
        assertThat(reply(FIRST, "PDF")).startsWith("Making the PDF file");

        // Nothing goes before the file is made.
        assertThat(pendingFor(FIRST)).isEmpty();
        drain();
        List<JsonNode> rows = pendingFor(FIRST);
        assertThat(rows).hasSize(2);
        Map<String, JsonNode> byType = new LinkedHashMap<>();
        for (JsonNode row : rows) {
            assertThat(row.get("files")).hasSize(1);
            byType.put(row.get("files").get(0).get("content_type").asString(), row);
        }
        JsonNode xlsx = byType.get(ScreenExportJobsService.XLSX);
        assertThat(xlsx.get("text").asString()).isEqualTo("The Excel file of your evening report for 8 Oct 2026.");
        ResponseEntity<byte[]> book = http.exchange(
                xlsx.get("files").get(0).get("path").asString(), HttpMethod.GET, HttpEntity.EMPTY, byte[].class);
        assertThat(book.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(book.getHeaders().getContentDisposition().getFilename()).contains("Evening report");
        XlsxReader read = XlsxReader.read(book.getBody());
        assertThat(EveningReportExportIT.text(read))
                .contains("Sales", "EVX-1", "The figures as sent to WhatsApp")
                .doesNotContain("EVR-LATE");
        // The list may hold a manager's number, and the file is made with the Owner's access: so it holds nothing
        // beyond
        // the message itself. Every figure of the day is the copy sent's, not the live day's (a sale came after it).
        XlsxReader.Sheet day = ScreenExportsSlice2IT.sheet(read, "The day");
        String total = ScreenExportsSlice3IT.columnOf(day, "Total (UGX)");
        assertThat(ScreenExportsSlice3IT.rowsOf(day, "Sales"))
                .singleElement()
                .satisfies(r -> assertThat(new BigDecimal(r.get(total))).isEqualByComparingTo("4500"));
        Set<String> sent = new HashSet<>();
        numbers(
                JsonMapper.builder()
                        .build()
                        .readTree(TestDatabase.owner()
                                .sql("SELECT report::text FROM retail_evening_reports WHERE tenant_id = ?")
                                .param(t.tenantId())
                                .query(String.class)
                                .single()),
                sent);
        for (Map<String, XlsxReader.Cell> row : day.rows()) {
            for (XlsxReader.Cell c : row.values()) {
                if (!c.isText() && c.value() != null && !c.value().isEmpty()) {
                    assertThat(sent).as("a figure the message did not hold").contains(plain(c.value()));
                }
            }
        }
        JsonNode pdf = byType.get("application/pdf");
        ResponseEntity<byte[]> printed = http.exchange(
                pdf.get("files").get(0).get("path").asString(), HttpMethod.GET, HttpEntity.EMPTY, byte[].class);
        assertThat(new String(printed.getBody(), 0, 5)).isEqualTo("%PDF-");

        // The run is the Export's own, for the Owner, by the system; no number in its parameters, its run, the reply
        // rows,
        // the WhatsApp rows' keys and parameters, or any audit row of the business.
        String digits = FIRST.substring(4);
        assertThat(TestDatabase.owner()
                        .sql("SELECT row_to_json(r)::text FROM report_runs r WHERE r.tenant_id = ?")
                        .param(t.tenantId())
                        .query(String.class)
                        .list())
                .hasSize(2)
                .allSatisfy(run -> assertThat(run)
                        .contains("retail.export.evening_report", "as_sent", "whatsapp_reply")
                        .doesNotContain(digits));
        assertThat(TestDatabase.owner()
                        .sql("SELECT row_to_json(r)::text FROM retail_evening_replies r WHERE r.tenant_id = ?")
                        .param(t.tenantId())
                        .query(String.class)
                        .list())
                .allSatisfy(r -> assertThat(r).contains("\"queued\"").doesNotContain(digits));
        assertThat(TestDatabase.owner()
                        .sql("SELECT idempotency_key || ' ' || params::text FROM notification_outbox"
                                + " WHERE tenant_id = ? AND channel = 'whatsapp'")
                        .param(t.tenantId())
                        .query(String.class)
                        .list())
                .hasSize(2)
                .allSatisfy(r -> assertThat(r).doesNotContain(digits));
        List<String> audit = TestDatabase.owner()
                .sql("SELECT action || ' ' || coalesce(data::text, '') FROM audit_log WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(String.class)
                .list();
        assertThat(audit)
                .anySatisfy(a -> assertThat(a).startsWith("retail.evening_report.reply_asked"))
                .anySatisfy(a -> assertThat(a).startsWith("retail.evening_report.reply_queued"))
                .anySatisfy(a -> assertThat(a).startsWith("core.reports.run"))
                .allSatisfy(a -> assertThat(a).doesNotContain(digits));

        // Sent: the row's file is gone with it, as every relay row's.
        String id = xlsx.get("id").asString();
        assertThat(relay(HttpMethod.POST, "/" + id + "/result", Map.of("outcome", "sent"), TOKEN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(http.exchange(
                                xlsx.get("files").get(0).get("path").asString(),
                                HttpMethod.GET,
                                HttpEntity.EMPTY,
                                byte[].class)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        // Any other word from a listed number: one short line. A number on no list, a WhatsApp internal id, and a
        // number on the list of a business the operator has not opened: nothing.
        // Any other word is chat with us and gets nothing, not even a hint (review of #1332).
        assertThat(reply(SECOND, "thank you")).isNull();
        assertThat(reply(SECOND, "pdf please")).isNull();
        assertThat(reply(SECOND, null)).isNull();
        assertThat(reply(STRANGER, "excel")).isNull();
        assertThat(replyFrom("1234567890123@lid", "excel")).isNull();
        business("evr-closed", UUID.randomUUID(), List.of(CLOSED_LIST));
        assertThat(reply(CLOSED_LIST, "excel")).isNull();

        // A number taken off the list before its file is made gets nothing, and its file is dropped.
        assertThat(reply(THIRD, "pdf")).startsWith("Making the PDF file");
        TestDatabase.owner()
                .sql("UPDATE retail_evening_settings SET phones = ?::text[] WHERE tenant_id = ?")
                .params("{" + FIRST + "," + SECOND + "}", t.tenantId())
                .update();
        drain();
        assertThat(pendingFor(THIRD)).isEmpty();
        assertThat(TestDatabase.owner()
                        .sql("SELECT status || ' ' || reason FROM retail_evening_replies WHERE tenant_id = ?"
                                + " AND status <> 'queued'")
                        .param(t.tenantId())
                        .query(String.class)
                        .single())
                .isEqualTo("dropped number_not_listed");

        // The limit per number: ten messages in ten minutes, then nothing (three so far from the second number).
        for (int i = 0; i < 7; i++) {
            assertThat(reply(SECOND, "excel")).as("message %s", i + 4).startsWith("Making the Excel file");
        }
        assertThat(reply(SECOND, "excel")).as("over the limit").isNull();
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_replies WHERE tenant_id = ? AND status = 'waiting'")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .as("one file for the second number, however often asked")
                .isEqualTo(1);
    }

    /**
     * A file that cannot go gets one plain line instead, never a caption with no file: a run that failed, a file over the
     * size limit, and a run still not made after 30 minutes.
     */
    @Test
    void aFileThatCannotGoGetsOneLineInstead() throws Exception {
        TestDatabase.Fixture t =
                business("evr-fails", UUID.fromString(OPEN_FAILS), List.of(FAILED_RUN, TOO_LARGE, SLOW));

        assertThat(reply(FAILED_RUN, "excel")).startsWith("Making the Excel file");
        TestDatabase.owner()
                .sql("UPDATE report_runs SET status = 'failed', error = 'run_failed', finished_at = now()"
                        + " WHERE tenant_id = ? AND status = 'queued'")
                .param(t.tenantId())
                .update();
        assertThat(pendingFor(FAILED_RUN)).singleElement().satisfies(row -> {
            assertThat(row.get("files")).isEmpty();
            assertThat(row.get("text").asString())
                    .isEqualTo(
                            "The Excel file of your evening report for 8 Oct 2026 could not be made. Reply excel to try"
                                    + " again.");
        });
        assertThat(outcome(t)).containsExactly("failed run_failed");

        assertThat(reply(TOO_LARGE, "pdf")).startsWith("Making the PDF file");
        drain();
        TestDatabase.owner()
                .sql("UPDATE report_runs SET size_bytes = 999999999999 WHERE tenant_id = ? AND format = 'pdf'")
                .param(t.tenantId())
                .update();
        assertThat(pendingFor(TOO_LARGE)).singleElement().satisfies(row -> {
            assertThat(row.get("files")).isEmpty();
            assertThat(row.get("text").asString())
                    .isEqualTo(
                            "The PDF file of your evening report for 8 Oct 2026 is too big for WhatsApp. Open Evening"
                                    + " report in BMS to export it.");
        });
        assertThat(outcome(t)).containsExactlyInAnyOrder("failed run_failed", "failed too_large");

        assertThat(reply(SLOW, "excel")).startsWith("Making the Excel file");
        assertThat(pendingFor(SLOW)).as("still being made").isEmpty();
        Instant before = clock.instant();
        clock.set(before.plus(Duration.ofMinutes(31)));
        try {
            assertThat(pendingFor(SLOW))
                    .singleElement()
                    .satisfies(row -> assertThat(row.get("text").asString())
                            .isEqualTo("The Excel file of your evening report for 8 Oct 2026 could not be made. Reply"
                                    + " excel to try again."));
        } finally {
            clock.set(before);
        }
        assertThat(outcome(t)).containsExactlyInAnyOrder("failed run_failed", "failed too_large", "failed timed_out");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = ?")
                        .params(t.tenantId(), "retail.evening_report.reply_not_sent")
                        .query(Long.class)
                        .single())
                .isEqualTo(3);
        TestDatabase.owner()
                .sql("UPDATE report_runs SET status = 'cancelled', finished_at = now()"
                        + " WHERE tenant_id = ? AND status IN ('queued', 'running')")
                .param(t.tenantId())
                .update();
    }

    /**
     * Issue #1333: a reply row written before the keyed number hash (V186 marks it unkeyed; it holds the unkeyed SHA-256
     * of the number) is re-keyed before it is read, so the owner still gets the answer; a row whose number has left the
     * list gets a key that matches nothing. Neither keeps the unkeyed hash.
     */
    @Test
    void aReplyRowFromBeforeTheKeyedHashIsReKeyedAndStillAnswered() throws Exception {
        TestDatabase.Fixture t = business("evr-rekey", UUID.fromString(OPEN_REKEY), List.of(KEPT));
        UUID kept = UUID.randomUUID();
        UUID takenOff = UUID.randomUUID();
        Map<UUID, String> legacy = Map.of(kept, NumberKeys.legacy(KEPT), takenOff, NumberKeys.legacy(TAKEN_OFF));
        for (Map.Entry<UUID, String> row : legacy.entrySet()) {
            TestDatabase.owner()
                    .sql("INSERT INTO retail_evening_replies (id, tenant_id, business_date, format, number_key, run_id,"
                            + " created_at) VALUES (?, ?, DATE '2026-10-08', 'xlsx', ?, ?, ?)")
                    .params(
                            row.getKey(),
                            t.tenantId(),
                            row.getValue(),
                            UUID.randomUUID(),
                            Timestamp.from(clock.instant()))
                    .update();
        }

        assertThat(pendingFor(KEPT))
                .singleElement()
                .satisfies(row -> assertThat(row.get("text").asString())
                        .isEqualTo("The Excel file of your evening report for 8 Oct 2026 could not be made. Reply excel"
                                + " to try again."));
        assertThat(pendingFor(TAKEN_OFF)).isEmpty();

        for (Map.Entry<UUID, String> row : legacy.entrySet()) {
            Map<String, Object> stored = TestDatabase.owner()
                    .sql("SELECT number_key, keyed, status, reason FROM retail_evening_replies WHERE id = ?")
                    .param(row.getKey())
                    .query()
                    .singleRow();
            assertThat(stored.get("keyed")).isEqualTo(true);
            assertThat((String) stored.get("number_key"))
                    .matches("[0-9a-f]{16}")
                    .isNotEqualTo(row.getValue());
            assertThat(stored.get("status") + " " + stored.get("reason"))
                    .isEqualTo(row.getKey().equals(kept) ? "failed run_gone" : "dropped number_not_listed");
        }
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_replies WHERE tenant_id = ? AND NOT keyed")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
    }

    /**
     * Issue #1344 (review of #1343): replies from one number that arrive together are taken one at a time, so they queue
     * one file, never two, and never pass the daily limit together.
     */
    @Test
    void repliesThatArriveTogetherQueueOneFile() throws Exception {
        TestDatabase.Fixture t = business("evr-at-once", UUID.fromString(OPEN_AT_ONCE), List.of(AT_ONCE));
        int together = 6;
        ExecutorService pool = Executors.newFixedThreadPool(together);
        try {
            CountDownLatch start = new CountDownLatch(1);
            List<Future<String>> lines = new ArrayList<>();
            for (int i = 0; i < together; i++) {
                lines.add(pool.submit(() -> {
                    start.await();
                    return reply(AT_ONCE, "excel");
                }));
            }
            start.countDown();
            for (Future<String> line : lines) {
                assertThat(line.get(60, TimeUnit.SECONDS)).startsWith("Making the Excel file");
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_replies WHERE tenant_id = ? AND status = 'waiting'")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .as("one file for six replies at once")
                .isEqualTo(1);
    }

    static List<String> outcome(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT status || ' ' || coalesce(reason, '') FROM retail_evening_replies WHERE tenant_id = ?"
                        + " AND status <> 'waiting' ORDER BY created_at")
                .param(t.tenantId())
                .query(String.class)
                .list();
    }

    /** Every number in a stored report, written plainly. */
    static void numbers(JsonNode node, Set<String> out) {
        if (node.isNumber()) {
            out.add(plain(node.asString()));
        }
        for (JsonNode child : node) {
            numbers(child, out);
        }
    }

    static String plain(String number) {
        return new BigDecimal(number).stripTrailingZeros().toPlainString();
    }
}
