package com.rincoltech.bms.core.reporting.internal;

import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.number;
import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.ok;
import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.table;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Download all my data with the shops as columns (issue #1272, ADR-202, FR-RPT-18 and FR-RPT-19): the Overview, Shops at a
 * glance, and the period of the copy. The combined sheets are held against the app's own reports, not against sums written
 * here, so they cannot drift from them.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT10S",
            "bms.reports.xlsx-row-cap=500",
            "bms.reports.pdf-row-cap=200",
            "bms.reports.max-file-bytes=1048576",
            "bms.reports.cancel-poll=PT0.2S",
            "bms.reports.heartbeat=PT0.1S",
            "bms.reports.runner-enabled=false"
        })
class DataExportShopsIT extends ReportsItSupport {

    static final String WITH_COSTS = DataExportAuditIT.WITH_COSTS;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    void shop(String slug) {
        t = TestDatabase.tenant(slug, false, true);
        api = new RetailTestSupport(http, t);
    }

    LocalDate today() {
        return LocalDate.ofInstant(clock.instant(), BusinessClock.DEFAULT_ZONE);
    }

    ResponseEntity<JsonNode> ask(UUID user, String period) {
        return http.exchange(
                "/api/v1/data-export/runs" + (period == null ? "" : "?period=" + period),
                HttpMethod.POST,
                new HttpEntity<>(headers(t, user, WITH_COSTS)),
                JsonNode.class);
    }

    XlsxReader export(String period) throws InterruptedException {
        // Each file a minute after the one before, so "the last file" is one file.
        clock.set(clock.instant().plusSeconds(60));
        ResponseEntity<JsonNode> posted = ask(api.userId(), period);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        return XlsxReader.read(
                downloadBytes(t, api.userId(), WITH_COSTS, DataExportAuditIT.document(posted.getBody())));
    }

    void restock(LocalDate on, UUID product, String here, String there) {
        ok(api.postKeyed(
                "/purchases",
                Map.of(
                        "purchased_on",
                        on.toString(),
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(Map.of(
                                "product_id",
                                product,
                                "cost_minor",
                                600,
                                "qty_by_branch",
                                List.of(
                                        Map.of("branch_id", t.headOffice(), "qty", here),
                                        Map.of("branch_id", t.secondBranch(), "qty", there))))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString()));
    }

    void damaged(UUID product, String qty) {
        ok(api.postKeyed(
                "/usage",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "kind",
                        "damaged",
                        "reason",
                        "Test water damage",
                        "lines",
                        List.of(Map.of("product_id", product, "qty", qty))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString()));
    }

    /** A banking or savings row of the head office, entered by itself, with no journal. */
    void cash(String table, String columns, String values, LocalDate on, long amount, boolean voided) {
        TestDatabase.owner()
                .sql("INSERT INTO " + table + " (id, tenant_id, branch_id, business_date, amount_minor, currency,"
                        + " recorded_by, historical" + columns + (voided ? ", voided_at, voided_by, void_reason" : "")
                        + ") SELECT gen_random_uuid(), x.id, ?, ?, ?, x.currency, ?, false" + values
                        + (voided ? ", now(), gen_random_uuid(), 'Test void'" : "") + " FROM tenants x WHERE x.id = ?")
                .params(t.headOffice(), on, amount, api.userId(), t.tenantId())
                .update();
    }

    JsonNode report(String path) {
        ResponseEntity<JsonNode> r = api.get(path, RetailTestSupport.ADMIN + ",retail.cashbook.read");
        ok(r);
        return r.getBody();
    }

    @Test
    void frRpt18OverviewHasARowPerItemAndShopsAtAGlanceAgreesWithTheReports() throws Exception {
        shop("dxsh");
        UUID cable = api.product("DXS-CABLE", 600, 1000);
        UUID plug = api.product("DXS-PLUG", 200, 500);
        api.product("DXS-NEVER", 100, 300);
        restock(today(), cable, "8", "12");
        api.stockUp(t.headOffice(), plug, "6");
        ok(api.sell(t.headOffice(), "cash", cable, "2"));
        ok(api.sell(t.secondBranch(), "credit", cable, "5"));
        ok(api.sell(t.headOffice(), "cash", plug, "1"));
        damaged(plug, "2");
        cash("retail_cash_bankings", ", expected_minor, banked_at", ", 0, now()", today(), 1500, false);
        cash("retail_cash_bankings", ", expected_minor, banked_at", ", 0, now()", today(), 9000, true);

        XlsxReader x = export("this_month");

        List<Map<String, String>> overview = table(x, "Overview");
        assertThat(overview)
                .as("every item, also one never stocked or sold")
                .extracting(r -> r.get("Product code"))
                .containsExactlyInAnyOrder("DXS-CABLE", "DXS-PLUG", "DXS-NEVER");
        assertThat(overview)
                .filteredOn(r -> "DXS-CABLE".equals(r.get("Product code")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(r.get("Buying price (UGX)")).isEqualTo("600");
                    assertThat(r.get("Selling price (UGX)")).isEqualTo("1000");
                    assertThat(number(r.get("In stock today, Head Office"))).isEqualByComparingTo("6");
                    assertThat(number(r.get("In stock today, Test Branch Two"))).isEqualByComparingTo("7");
                    assertThat(number(r.get("In stock today, Total"))).isEqualByComparingTo("13");
                    assertThat(number(r.get("Sold, Head Office"))).isEqualByComparingTo("2");
                    assertThat(number(r.get("Sold, Total"))).isEqualByComparingTo("7");
                    assertThat(number(r.get("Bought, Test Branch Two"))).isEqualByComparingTo("12");
                    assertThat(number(r.get("Bought, Total"))).isEqualByComparingTo("20");
                    assertThat(r.get("Sales, Total (UGX)")).isEqualTo("7000");
                    assertThat(r.get("Cost of goods, Total (UGX)")).isEqualTo("4200");
                    assertThat(r.get("Gross profit, Head Office (UGX)")).isEqualTo("800");
                    assertThat(r.get("Gross profit, Total (UGX)")).isEqualTo("2800");
                });
        assertThat(overview)
                .filteredOn(r -> "DXS-PLUG".equals(r.get("Product code")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(number(r.get("Used or damaged, Head Office"))).isEqualByComparingTo("2");
                    assertThat(number(r.get("Bought, Total")))
                            .as("a stock count is not a purchase")
                            .isEqualByComparingTo("0");
                });

        List<Map<String, String>> shops = table(x, "Shops at a glance");
        assertThat(shops).extracting(r -> r.get("Shop")).containsExactly("Test Branch Two", "Head Office", "All shops");
        String range = "&from=" + today().withDayOfMonth(1) + "&to=" + today();
        JsonNode evaluation = report("/reports/business-evaluation?detail=false" + range);
        for (int i = 0; i < shops.size(); i++) {
            Map<String, String> row = shops.get(i);
            UUID id = List.of(t.secondBranch(), t.headOffice()).get(Math.min(i, 1));
            boolean all = i == 2;
            JsonNode figures = report(
                            "/reports/business-evaluation/profit?group=day" + range + (all ? "" : "&branch_id=" + id))
                    .get("statement")
                    .get("figures");
            assertThat(row.get("Sales (UGX)"))
                    .isEqualTo(figures.get("sales_minor").asString());
            assertThat(row.get("Gross profit (UGX)"))
                    .isEqualTo(figures.get("gross_minor").asString());
            assertThat(row.get("Net profit (UGX)"))
                    .as("the net profit of #1255 for %s", row.get("Shop"))
                    .isEqualTo(figures.get("net_minor").asString());
            JsonNode stock = all ? evaluation.get("total").get("stock") : null;
            for (JsonNode b : evaluation.get("branches")) {
                if (!all && b.get("branch_id").asString().equals(id.toString())) {
                    stock = b.get("stock");
                }
            }
            assertThat(row.get("Stock today at cost (UGX)"))
                    .isEqualTo(stock.get("at_cost_minor").asString());
            assertThat(row.get("Stock today at selling price (UGX)"))
                    .isEqualTo(stock.get("at_price_minor").asString());
        }
        assertThat(shops.get(1).get("Own use and damage (UGX)")).isEqualTo("400");
        assertThat(shops.get(1).get("Banked (UGX)"))
                .as("a voided banking counts nowhere")
                .isEqualTo("1500");
        // The closing of the same day on the cash summary, each shop's and then both.
        long closing = 0;
        for (JsonNode day :
                report("/reports/cash/daily?from=" + today() + "&to=" + today()).get("items")) {
            long at = day.get("closing_minor").asLong()
                    + day.get("other_movements_minor").asLong();
            boolean headOffice =
                    day.get("branch_id").asString().equals(t.headOffice().toString());
            assertThat(shops.get(headOffice ? 1 : 0).get("Cash in hand at the end (UGX)"))
                    .isEqualTo(Long.toString(at));
            closing += at;
        }
        assertThat(closing).as("the day moved cash").isNotZero();
        assertThat(shops.get(2).get("Cash in hand at the end (UGX)")).isEqualTo(Long.toString(closing));
    }

    @Test
    void frRpt19ThePeriodCutsTheDatedSheetsAndNeverTheStock() throws Exception {
        shop("dxpe");
        UUID cable = api.product("DXE-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "20");
        ok(api.sell(t.headOffice(), "cash", cable, "3"));
        clock.set(clock.instant().plus(Duration.ofDays(31)));
        ok(api.sell(t.headOffice(), "cash", cable, "5"));

        // No period asked for is this month (the card's default).
        XlsxReader now = export(null);
        assertThat(table(now, "Sales"))
                .singleElement()
                .satisfies(s -> assertThat(s.get("Total (UGX)")).isEqualTo("5000"));
        assertThat(table(now, "Read me").stream()
                        .filter(r -> "Period".equals(r.get("Sheet")))
                        .findFirst()
                        .orElseThrow()
                        .get("What it holds"))
                .startsWith("This month: rows dated 1 ");
        XlsxReader last = export("last_month");
        assertThat(table(last, "Sales"))
                .singleElement()
                .satisfies(s -> assertThat(s.get("Total (UGX)")).isEqualTo("3000"));
        assertThat(table(last, "Overview").getFirst().get("Sales, Total (UGX)")).isEqualTo("3000");
        XlsxReader all = export("all_time");
        assertThat(table(all, "Sales")).hasSize(2);
        for (XlsxReader x : List.of(now, last, all)) {
            assertThat(number(table(x, "Stock balances").getFirst().get("Quantity, Total")))
                    .as("stock is today's in every copy")
                    .isEqualByComparingTo("12");
            assertThat(number(table(x, "Overview").getFirst().get("In stock today, Total")))
                    .isEqualByComparingTo("12");
        }

        // The last file was all time: asked for again it is handed back; another period is a new file.
        assertThat(ask(api.userId(), "all_time").getStatusCode().value()).isEqualTo(200);
        assertThat(ask(api.userId(), "this_year").getStatusCode().value()).isEqualTo(202);
        ResponseEntity<JsonNode> unknown = ask(api.userId(), "last_week");
        assertThat(unknown.getStatusCode().value()).isEqualTo(422);
        assertThat(unknown.getBody().get("code").asString()).isEqualTo("unknown_period");
    }
}
