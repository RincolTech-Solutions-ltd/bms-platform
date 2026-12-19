package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.testsupport.KeyOwnership;
import java.net.URI;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The Export button's endpoint family over the report-run engine (issue #1243, ADR-196), with a synthetic screen export so
 * the framework is proved without any retail data: no reports switch needed, not in the report centre, refused by its route,
 * xlsx and pdf only, the requester's alone, and saved under a name for people. Every name and figure is fabricated.
 */
@Import({TestReports.class, ExportsIT.TestExports.class})
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.data-export.weekly-enabled=false"
        })
class ExportsIT extends ReportsItSupport {

    static final String KEY = "test.export";

    /** A screen's export of two fabricated shops' figures, a column each and the Total last. */
    @TestConfiguration
    static class TestExports {

        @Bean
        ReportDefinition testScreenExport(BusinessClock clock) {
            return new ScreenExport() {
                @Override
                public String key() {
                    return KEY;
                }

                @Override
                public String fileReport() {
                    return "Test export";
                }

                @Override
                public String screenPath() {
                    return "/staff/test";
                }

                @Override
                public String module() {
                    return "lending";
                }

                @Override
                public String permission() {
                    return PORTFOLIO;
                }

                @Override
                public List<Param> params() {
                    return ScreenExports.common(List.of("month"), true, List.of());
                }

                @Override
                public Prepared prepare(Map<String, Object> params) {
                    LocalDate today = clock.today(ZoneId.of("Africa/Kampala"));
                    LocalDate from = ReportParams.date(params, ScreenExports.FROM, null);
                    LocalDate to = ReportParams.date(params, ScreenExports.TO, null);
                    Map<String, Object> normal = new LinkedHashMap<>();
                    if (from != null) {
                        normal.put(ScreenExports.FROM, from.toString());
                    }
                    if (to != null) {
                        normal.put(ScreenExports.TO, to.toString());
                    }
                    ScreenExports.stamp(normal, "All shops", ScreenExports.periodWords(from, to, today), today);
                    return new Prepared(normal, Map.of(), today);
                }

                @Override
                public void query(Prepared prepared, ReportOutput out) {
                    UUID a = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
                    UUID b = UUID.fromString("00000000-0000-4000-8000-0000000000b2");
                    ShopColumns table = new ShopColumns(
                            List.of(new ShopColumns.Shop(a, "Test Shop A"), new ShopColumns.Shop(b, "Test Shop B")),
                            List.of(new Column("group", "Month", Kind.TEXT)),
                            "Amount sold",
                            Kind.MONEY,
                            100);
                    table.add("2026-10", List.of("Oct 2026"), a, 8_000L);
                    table.add("2026-10", List.of("Oct 2026"), b, 12_000L);
                    table.write(out, "by_shop", "Amount sold by shop", "Total");
                }
            };
        }
    }

    private ResponseEntity<JsonNode> export(
            TestDatabase.Fixture t, UUID user, String format, Map<String, Object> params, String... idempotencyKey) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("export_key", KEY);
        body.put("format", format);
        body.put("params", params);
        HttpHeaders h = headers(t, user, PORTFOLIO);
        for (String key : idempotencyKey) {
            h.add("Idempotency-Key", key);
        }
        return http.exchange("/api/v1/exports", HttpMethod.POST, new HttpEntity<>(body, h), JsonNode.class);
    }

    @Test
    void anExportIsMadeWithTheReportsSwitchOffAndSavedUnderANameForPeople() throws Exception {
        TestDatabase.Fixture t = tenant(false);
        UUID user = UUID.randomUUID();
        ResponseEntity<JsonNode> posted = export(t, user, "xlsx", Map.of("from", "2026-10-01", "to", "2026-10-08"));
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        assertThat(posted.getBody().get("status").asString()).isEqualTo("queued");
        String id = posted.getBody().get("id").asString();

        drain();
        JsonNode done = call(HttpMethod.GET, "/api/v1/exports/" + id, t, user, PORTFOLIO)
                .getBody();
        assertThat(done.get("status").asString()).as("%s", done).isEqualTo("ready");
        String name = done.get("file_name").asString();
        // A month that runs to today is named as the month; the exported date is the business day of the request.
        assertThat(name).endsWith(" Test export All shops Oct 2026 (exported 8 Oct 2026).xlsx");
        assertThat(done.get("params").get("exported_on").asString()).isEqualTo("2026-10-08");

        // The signed download is saved under that name, and the workbook holds the shops as columns, the Total last.
        ResponseEntity<JsonNode> url = http.exchange(
                "/api/v1/documents/" + done.get("document_id").asString() + "/download-url",
                HttpMethod.POST,
                new HttpEntity<>(headers(t, user, PORTFOLIO)),
                JsonNode.class);
        assertThat(url.getStatusCode().value()).as("%s", url.getBody()).isEqualTo(200);
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        ResponseEntity<byte[]> file = http.exchange(
                URI.create(http.getRootUri() + url.getBody().get("url").asString()),
                HttpMethod.GET,
                new HttpEntity<>(h),
                byte[].class);
        assertThat(file.getStatusCode().value()).isEqualTo(200);
        assertThat(file.getHeaders().getFirst("Content-Disposition")).contains(name);
        String sheets = XlsxReader.read(file.getBody()).sheets.stream()
                .flatMap(s -> s.rows().stream())
                .flatMap(r -> r.values().stream())
                .map(c -> String.valueOf(c.value()))
                .collect(java.util.stream.Collectors.joining(" | "));
        assertThat(sheets).contains("Test Shop A", "Test Shop B", "Total", "Oct 2026");
    }

    @Test
    void anExportIsNotInTheReportCentreAndItsRouteRefusesIt() {
        TestDatabase.Fixture t = tenant(true);
        UUID user = UUID.randomUUID();
        JsonNode catalogue =
                call(HttpMethod.GET, "/api/v1/reports", t, user, PORTFOLIO).getBody();
        List<String> keys = new java.util.ArrayList<>();
        for (JsonNode entry : catalogue) {
            keys.add(entry.get("key").asString());
        }
        assertThat(keys).contains("test.rows").doesNotContain(KEY);
        assertThat(post(t, user, PORTFOLIO, KEY, Map.of(), "xlsx")
                        .getStatusCode()
                        .value())
                .isEqualTo(404);
    }

    @Test
    void anExportIsExcelOrPdfAndTheRequestersAlone() throws Exception {
        TestDatabase.Fixture t = tenant(false);
        UUID user = UUID.randomUUID();
        ResponseEntity<JsonNode> csv = export(t, user, "csv", Map.of());
        assertThat(csv.getStatusCode().value()).isEqualTo(422);

        ResponseEntity<JsonNode> pdf = export(t, user, "pdf", Map.of());
        assertThat(pdf.getStatusCode().value()).as("%s", pdf.getBody()).isEqualTo(202);
        String id = pdf.getBody().get("id").asString();
        drain();
        assertThat(call(HttpMethod.GET, "/api/v1/exports/" + id, t, UUID.randomUUID(), PORTFOLIO)
                        .getStatusCode()
                        .value())
                .as("another person cannot read it")
                .isEqualTo(404);
        JsonNode done = call(HttpMethod.GET, "/api/v1/exports/" + id, t, user, PORTFOLIO)
                .getBody();
        assertThat(done.get("file_name").asString())
                .endsWith(" Test export All shops All days (exported 8 Oct 2026).pdf");

        // Without the export's permission the request is refused, as a report's is.
        ResponseEntity<JsonNode> refused = http.exchange(
                "/api/v1/exports",
                HttpMethod.POST,
                new HttpEntity<>(
                        Map.of("export_key", KEY, "format", "xlsx", "params", Map.of()),
                        headers(t, user, "retail.sale.read")),
                JsonNode.class);
        assertThat(refused.getStatusCode().value()).isEqualTo(403);
    }

    // JUSTIFICATION-A3: IdempotencyCallersTest asks each Idempotency.once caller for a cross-person test of its module.
    @Test
    void anIdempotencyKeyReplaysTheFirstExportAndRefusesAnotherPerson() {
        TestDatabase.Fixture t = tenant(false);
        UUID user = UUID.randomUUID();
        String key = "export-key-" + UUID.randomUUID();
        Map<String, Object> month = Map.of("from", "2026-10-01", "to", "2026-10-08");

        ResponseEntity<JsonNode> first = export(t, user, "xlsx", month, key);
        ResponseEntity<JsonNode> replay = export(t, user, "xlsx", month, key);
        assertThat(first.getStatusCode().value()).as("%s", first.getBody()).isEqualTo(202);
        assertThat(replay.getBody().get("id").asString())
                .isEqualTo(first.getBody().get("id").asString());

        // Issue #852: another person with the key is refused, sees none of the export and queues nothing.
        ResponseEntity<JsonNode> theirs = export(t, UUID.randomUUID(), "xlsx", month, key);
        KeyOwnership.refused(theirs, first, Map.of("export_key", KEY, "format", "xlsx", "params", month));
        assertThat(KeyOwnership.holders(t.tenantId(), key)).containsExactly(user);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*)::int FROM report_runs WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Integer.class)
                        .single())
                .isEqualTo(1);
    }
}
