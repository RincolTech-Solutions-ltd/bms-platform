package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The Export of the Evening report (issue #1307, slice 3b of #1243, ADR-196 and ADR-204): the day with each shop in its own
 * column and the report's own all-shops figure last, then its lists; only for someone with profit access in every shop, at
 * the request and again at download; nothing for a business the operator has not opened the evening report for. Every
 * business, person and figure is fabricated; the business date is the movable clock's 8 October 2026.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false",
            "bms.retail.evening-report.tenants=" + EveningReportExportIT.OPEN + "," + EveningReportExportIT.OPEN_RULES
        })
class EveningReportExportIT extends ReportsItSupport {

    static final String OPEN = "0e7e0000-0000-4000-8000-000000001307";
    static final String OPEN_RULES = "0e7e0000-0000-4000-8000-000000001308";
    static final String KEY = "retail.export.evening_report";
    static final String ADMIN = RetailTestSupport.ADMIN;
    static final String TWO = "Test Branch Two";

    /** The branches every permission of the next request covers; {@code *} for all. */
    String branches = "*";

    @Override
    HttpHeaders headers(TestDatabase.Fixture t, UUID user, String permissions) {
        HttpHeaders h = super.headers(t, user, permissions);
        h.set("X-Dev-Branch-Ids", branches);
        return h;
    }

    ResponseEntity<JsonNode> ask(TestDatabase.Fixture t, UUID user, String permissions, Map<String, Object> p) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("export_key", KEY);
        body.put("format", "xlsx");
        body.put("params", p);
        return http.exchange(
                "/api/v1/exports",
                HttpMethod.POST,
                new HttpEntity<>(body, headers(t, user, permissions)),
                JsonNode.class);
    }

    JsonNode made(TestDatabase.Fixture t, UUID user, String permissions, Map<String, Object> p)
            throws InterruptedException {
        ResponseEntity<JsonNode> posted = ask(t, user, permissions, p);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        JsonNode done = call(
                        HttpMethod.GET,
                        "/api/v1/exports/" + posted.getBody().get("id").asString(),
                        t,
                        user,
                        permissions)
                .getBody();
        assertThat(done.get("status").asString()).as("%s", done).isEqualTo("ready");
        return done;
    }

    ResponseEntity<JsonNode> downloadUrl(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) {
        return http.exchange(
                "/api/v1/documents/" + export.get("document_id").asString() + "/download-url",
                HttpMethod.POST,
                new HttpEntity<>(headers(t, user, permissions)),
                JsonNode.class);
    }

    XlsxReader workbook(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) {
        ResponseEntity<JsonNode> url = downloadUrl(t, user, permissions, export);
        assertThat(url.getStatusCode().value()).as("%s", url.getBody()).isEqualTo(200);
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        ResponseEntity<byte[]> file = http.exchange(
                URI.create(http.getRootUri() + url.getBody().get("url").asString()),
                HttpMethod.GET,
                new HttpEntity<>(h),
                byte[].class);
        assertThat(file.getStatusCode().value()).isEqualTo(200);
        return XlsxReader.read(file.getBody());
    }

    static String text(XlsxReader book) {
        return book.sheets.stream()
                .flatMap(s -> Stream.concat(
                        Stream.of(s.name()),
                        s.rows().stream().flatMap(r -> r.values().stream()).map(c -> String.valueOf(c.value()))))
                .collect(Collectors.joining(" | "));
    }

    /** Two shops: head office sells 2 EVX-1 for cash (3,000), branch two 1 EVX-1 by mobile money (1,500). */
    static void sales(RetailTestSupport api, TestDatabase.Fixture t) {
        UUID item = api.product("EVX-1", 1_000, 1_500);
        api.stockUp(t.headOffice(), item, "20");
        api.stockUp(t.secondBranch(), item, "20");
        assertThat(api.sell(t.headOffice(), "cash", item, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(api.sell(t.secondBranch(), "mobile_money", item, "1").getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
    }

    @Test
    void theOwnerExportsTheDayWithAColumnPerShopAndTheReportsOwnTotal() throws Exception {
        TestDatabase.Fixture t = TestDatabase.tenant("evx", false, true, UUID.fromString(OPEN));
        RetailTestSupport api = new RetailTestSupport(http, t);
        sales(api, t);

        UUID owner = UUID.randomUUID();
        XlsxReader book = workbook(t, owner, ADMIN, made(t, owner, ADMIN, Map.of()));
        assertThat(text(book))
                .contains(
                        "Head Office (UGX)",
                        TWO + " (UGX)",
                        "Total (UGX)",
                        "Sales",
                        "Profit",
                        "Top items",
                        "EVX-1",
                        "The figures now; a sale recorded later for this day is in them.");
        // The Total column is the report's own all-shops figure: the two shops' sales, 3,000 and 1,500.
        XlsxReader.Sheet day = ScreenExportsSlice2IT.sheet(book, "The day");
        String total = ScreenExportsSlice3IT.columnOf(day, "Total (UGX)");
        assertThat(ScreenExportsSlice3IT.rowsOf(day, "Sales"))
                .singleElement()
                .satisfies(
                        r -> assertThat(new java.math.BigDecimal(r.get(total))).isEqualByComparingTo("4500"));

        // No copy was sent: the copy as sent is refused at the button, not as a failed file.
        assertThat(ask(t, owner, ADMIN, Map.of("figures", "as_sent")).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(ask(t, owner, ADMIN, Map.of("date", "2999-01-01")).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void onlySomeoneWithProfitInEveryShopMayAskOrDownload() throws Exception {
        TestDatabase.Fixture t = TestDatabase.tenant("evx", false, true, UUID.fromString(OPEN_RULES));
        RetailTestSupport api = new RetailTestSupport(http, t);
        sales(api, t);

        // Profit in one shop only: refused at the request, as the page is.
        branches = t.headOffice().toString();
        ResponseEntity<JsonNode> oneShop = ask(t, UUID.randomUUID(), ADMIN, Map.of());
        assertThat(oneShop.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(oneShop.getBody().toString()).contains("evening_report_owner_only");
        branches = "*";
        assertThat(ask(t, UUID.randomUUID(), RetailTestSupport.SALES, Map.of()).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);

        // A file made by the owner is refused at download once profit is narrowed to one shop, or taken away.
        UUID owner = UUID.randomUUID();
        JsonNode file = made(t, owner, ADMIN, Map.of());
        branches = t.headOffice().toString();
        assertThat(downloadUrl(t, owner, ADMIN, file).getStatusCode())
                .as("a refused file is hidden, as one that does not exist (issue #1313)")
                .isEqualTo(HttpStatus.NOT_FOUND);
        branches = "*";
        String withoutProfit = java.util.Arrays.stream(ADMIN.split(","))
                .filter(p -> !p.equals("retail.profit.read"))
                .collect(Collectors.joining(","));
        assertThat(downloadUrl(t, owner, withoutProfit, file).getStatusCode())
                .as("a refused file is hidden, as one that does not exist (issue #1313)")
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void aBusinessTheOperatorHasNotOpenedHasNoExport() {
        TestDatabase.Fixture t = TestDatabase.tenant("evx", false, true);
        ResponseEntity<JsonNode> closed = ask(t, UUID.randomUUID(), ADMIN, Map.of());
        assertThat(closed.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(closed.getBody().toString()).contains("evening_report_not_open");
    }
}
