package com.rincoltech.bms.core.reporting.internal;

import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.number;
import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.ok;
import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.table;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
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

    @Autowired
    DataExportWeekly weekly;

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
            assertThat(row.get("Stock today at buying price (UGX)"))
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

    // ---- the hard cases of the review of #1291 -------------------------------------------------------

    static Map<String, String> row(List<Map<String, String>> sheet, String code) {
        return sheet.stream()
                .filter(r -> code.equals(r.get("Product code")))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no row " + code));
    }

    static long money(String v) {
        return v == null ? 0 : Long.parseLong(v);
    }

    /** The sums of one figure over a detail sheet, by product code. */
    static Map<String, BigDecimal> sums(List<Map<String, String>> sheet, String column) {
        Map<String, BigDecimal> out = new HashMap<>();
        for (Map<String, String> r : sheet) {
            out.merge(r.get("Product code"), number(r.get(column)), BigDecimal::add);
        }
        return out;
    }

    JsonNode keyed(String path, Object body, String permissions) {
        ResponseEntity<JsonNode> r =
                api.postKeyed(path, body, permissions, "*", UUID.randomUUID().toString());
        ok(r);
        return r.getBody();
    }

    /**
     * Must-fixes 3 to 5 of the review of #1291: Overview agrees with Item by shop (ADR-197) item by item and shop by shop,
     * and with the detail sheets' totals, through a restock in packs, a voided restock, a goods receipt, a customer return, an
     * undone usage report, an expense, a written-off credit sale, a negative balance and a closed shop with nothing in it.
     * Fabricated data, all of it today.
     */
    @Test
    void overviewAgreesWithItemByShopAndTheDetailSheetsInTheHardCases() throws Exception {
        shop("dxhc");
        DataExportAuditIT.Shop s = new DataExportAuditIT.Shop(t, api);
        for (String key : List.of("purchasing", "returns", "units")) {
            DataExportAuditIT.capability(s, key);
        }
        TestDatabase.owner()
                .sql("INSERT INTO branches (id, tenant_id, code, name, status, closed_at)"
                        + " VALUES (gen_random_uuid(), ?, 'BR3', 'Test Branch Three', 'inactive', now())")
                .param(t.tenantId())
                .update();
        UUID cable = api.product("DXH-CABLE", 600, 1000);
        UUID plug = api.product("DXH-PLUG", 200, 500);
        UUID lamp = api.product("DXH-LAMP", 100, 400);
        UUID fan = api.product("DXH-FAN", 300, 700);

        // 2 boxes of 10 into the head office and 1 into branch two, at 6,000 a box: 30 cables.
        UUID box = api.unit("Test box");
        ok(api.post("/products/" + cable + "/units", Map.of("unit_id", box, "factor", "10"), RetailTestSupport.ADMIN));
        Map<String, Object> packs = new LinkedHashMap<>();
        packs.put("product_id", cable);
        packs.put("cost_minor", 6000);
        packs.put("unit_id", box);
        packs.put(
                "qty_by_branch",
                List.of(
                        Map.of("branch_id", t.headOffice(), "qty", "2"),
                        Map.of("branch_id", t.secondBranch(), "qty", "1")));
        keyed(
                "/purchases",
                Map.of("purchased_on", today().toString(), "payment_method", "cash", "lines", List.of(packs)),
                RetailTestSupport.ADMIN);

        // 10 plugs counted (not bought), 4 restocked and the restock voided.
        api.stockUp(t.headOffice(), plug, "10");
        Map<String, Object> plugs = Map.of(
                "product_id",
                plug,
                "cost_minor",
                200,
                "qty_by_branch",
                List.of(Map.of("branch_id", t.headOffice(), "qty", "4")));
        JsonNode mistake = keyed(
                "/purchases",
                Map.of("purchased_on", today().toString(), "payment_method", "cash", "lines", List.of(plugs)),
                RetailTestSupport.ADMIN);
        keyed(
                "/purchases/" + mistake.get("id").asString() + "/void",
                Map.of("reason", "Test entered twice"),
                RetailTestSupport.ADMIN);

        // 5 lamps received from a supplier against no order: a goods receipt.
        String supplier = DataExportAuditIT.id(
                DataExportAuditIT.posted(s, "/suppliers", Map.of("name", "Test Supplier 41"), DataExportAuditIT.PAYER));
        keyed(
                "/goods-receipts",
                Map.of(
                        "supplier_id",
                        supplier,
                        "branch_id",
                        t.headOffice(),
                        "lines",
                        List.of(Map.of("product_id", lamp, "qty", "5", "cost_minor", 100))),
                DataExportAuditIT.PAYER);

        // A fan balance below zero, as the importer can leave one.
        api.importedBalance(t.headOffice(), fan, "-2");

        // 3 cables sold at the head office, 1 brought back onto the shelf; 2 on credit at branch two, written off.
        ResponseEntity<JsonNode> sold = api.sell(t.headOffice(), "cash", cable, "3");
        ok(sold);
        UUID sale = RetailTestSupport.id(sold);
        String saleLine = api.get("/sales/" + sale, RetailTestSupport.ADMIN)
                .getBody()
                .get("lines")
                .get(0)
                .get("id")
                .asString();
        Map<String, Object> back = new LinkedHashMap<>(
                Map.of("sale_line_id", saleLine, "qty", "1", "reason", "defective", "disposition", "restock"));
        keyed(
                "/sales/" + sale + "/returns",
                Map.of("refund_method", "cash", "lines", List.of(back)),
                DataExportAuditIT.RETURNER);
        ResponseEntity<JsonNode> credit = api.sell(t.secondBranch(), "credit", cable, "2");
        ok(credit);
        keyed(
                "/sales/" + RetailTestSupport.id(credit) + "/write-off",
                Map.of("reason", "Test buyer left town"),
                RetailTestSupport.ADMIN + ",retail.credit.manage,retail.credit.write_off,core.approvals.read");
        ok(api.sell(t.headOffice(), "cash", plug, "3"));

        // 1 plug damaged, 1 used and then undone; 300 of rent at the head office.
        damaged(plug, "1");
        ResponseEntity<JsonNode> used = api.postKeyed(
                "/usage",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "kind",
                        "used",
                        "reason",
                        "Test entered by mistake",
                        "lines",
                        List.of(Map.of("product_id", plug, "qty", "1"))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString());
        ok(used);
        ok(api.post(
                "/usage/" + RetailTestSupport.id(used) + "/undo",
                Map.of("reason", "Test wrong entry"),
                RetailTestSupport.ADMIN));
        CashbookTestSupport cb = new CashbookTestSupport(http, t);
        UUID[] rent = cb.categoryWithItem("Test Rent", "Test Shop rent", false);
        ok(cb.expense(t.headOffice(), rent[0], rent[1], 300, null));

        XlsxReader x = export("all_time");

        List<Map<String, String>> overview = table(x, "Overview");
        assertThat(DataExportIT.header(x.sheet("Overview")))
                .as("a closed shop with no figure has no column")
                .noneMatch(h -> h.contains("Test Branch Three"));
        assertThat(table(x, "Shops at a glance")).extracting(r -> r.get("Shop")).doesNotContain("Test Branch Three");

        // Exact values worked by hand.
        Map<String, String> c = row(overview, "DXH-CABLE");
        assertThat(number(c.get("Bought, Head Office"))).as("2 boxes of 10").isEqualByComparingTo("20");
        assertThat(number(c.get("Bought, Total"))).isEqualByComparingTo("30");
        assertThat(number(c.get("Sold, Head Office"))).as("3 sold, 1 returned").isEqualByComparingTo("2");
        assertThat(c.get("Sales, Head Office (UGX)")).isEqualTo("2000");
        assertThat(c.get("Gross profit, Total (UGX)")).as("4 x 400").isEqualTo("1600");
        Map<String, String> p = row(overview, "DXH-PLUG");
        assertThat(number(p.get("Bought, Total")))
                .as("a voided restock and a count buy nothing")
                .isEqualByComparingTo("0");
        assertThat(number(p.get("Used or damaged, Head Office")))
                .as("the undone report counts nowhere")
                .isEqualByComparingTo("1");
        assertThat(p.get("Gross profit, Head Office (UGX)")).isEqualTo("900");
        assertThat(p.get("Used or damaged at cost, Head Office (UGX)")).isEqualTo("200");
        assertThat(p.get("Profit after damage, Head Office (UGX)")).isEqualTo("700");
        assertThat(number(row(overview, "DXH-LAMP").get("Bought, Head Office")))
                .as("a goods receipt is bought")
                .isEqualByComparingTo("5");
        assertThat(number(row(overview, "DXH-FAN").get("In stock today, Head Office")))
                .isEqualByComparingTo("-2");

        // Item by shop for the same days, item by item and shop by shop.
        String range = "?from=" + today().minusDays(30) + "&to=" + today();
        JsonNode ibs = report("/reports/item-by-shop" + range);
        JsonNode branches = ibs.get("branches");
        assertThat(ibs.get("by_product_branch")).hasSize(4);
        for (JsonNode item : ibs.get("by_product_branch")) {
            Map<String, String> o = row(overview, item.get("code").asString());
            for (int i = 0; i < branches.size(); i++) {
                String shop = branches.get(i).get("name").asString();
                JsonNode cell = item.get("shops").get(i);
                String what = item.get("code").asString() + " at " + shop;
                assertThat(number(o.get("Sold, " + shop)))
                        .as(what)
                        .isEqualByComparingTo(cell.get("qty_sold").asString());
                assertThat(number(o.get("Bought, " + shop)))
                        .as(what)
                        .isEqualByComparingTo(cell.get("qty_purchased").asString());
                assertThat(number(o.get("Used or damaged, " + shop)))
                        .as(what)
                        .isEqualByComparingTo(cell.get("qty_used_or_spoilt").asString());
                assertThat(number(o.get("In stock today, " + shop)))
                        .as(what)
                        .isEqualByComparingTo(cell.get("qty_in_stock").asString());
                assertThat(money(o.get("Sales, " + shop + " (UGX)")))
                        .as(what)
                        .isEqualTo(cell.get("sales_minor").asLong());
                assertThat(money(o.get("Gross profit, " + shop + " (UGX)")))
                        .as(what)
                        .isEqualTo(cell.get("gross_profit_minor").asLong());
                assertThat(money(o.get("Used or damaged at cost, " + shop + " (UGX)")))
                        .as(what)
                        .isEqualTo(cell.get("used_or_spoilt_cost_minor").asLong());
                assertThat(money(o.get("Profit after damage, " + shop + " (UGX)")))
                        .as(what)
                        .isEqualTo(cell.get("profit_after_damage_minor").asLong());
            }
            assertThat(money(o.get("Profit after damage, Total (UGX)")))
                    .isEqualTo(
                            item.get("total").get("profit_after_damage_minor").asLong());
        }

        // The detail sheets add up to Overview: Restocks and Goods receipts to Bought, Own use and damaged to Used.
        List<Map<String, String>> restocks = table(x, "Restocks");
        Map<String, String> boxes = row(restocks, "DXH-CABLE");
        assertThat(number(boxes.get("Quantity, Head Office")))
                .as("in the item's own unit")
                .isEqualByComparingTo("20");
        assertThat(number(boxes.get("Quantity, Total"))).isEqualByComparingTo("30");
        assertThat(boxes.get("Unit")).isEqualTo(row(overview, "DXH-CABLE").get("Unit"));
        assertThat(number(boxes.get("Packs bought"))).isEqualByComparingTo("3");
        assertThat(boxes.get("Pack")).isEqualTo("Test box");
        assertThat(boxes.get("Price per pack (UGX)")).isEqualTo("6000");
        assertThat(boxes.get("Buying price (UGX)")).isEqualTo("600");
        Map<String, String> voided = row(restocks, "DXH-PLUG");
        assertThat(voided.get("Status")).isEqualTo("Voided");
        assertThat(number(voided.get("Quantity, Total"))).isEqualByComparingTo("0");
        assertThat(number(voided.get("Quantity voided"))).isEqualByComparingTo("4");
        Map<String, BigDecimal> bought = sums(restocks, "Quantity, Total");
        sums(table(x, "Goods receipts"), "Quantity").forEach((k, v) -> bought.merge(k, v, BigDecimal::add));
        Map<String, BigDecimal> usedQty = sums(table(x, "Own use and damaged"), "Quantity, Total");
        assertThat(table(x, "Own use and damaged"))
                .filteredOn(r -> "Undone".equals(r.get("Status")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(number(r.get("Quantity, Total"))).isEqualByComparingTo("0");
                    assertThat(number(r.get("Quantity undone"))).isEqualByComparingTo("1");
                });
        for (Map<String, String> o : overview) {
            String code = o.get("Product code");
            assertThat(number(o.get("Bought, Total")))
                    .as("Bought of %s", code)
                    .isEqualByComparingTo(bought.getOrDefault(code, BigDecimal.ZERO));
            assertThat(number(o.get("Used or damaged, Total")))
                    .as("Used of %s", code)
                    .isEqualByComparingTo(usedQty.getOrDefault(code, BigDecimal.ZERO));
        }

        // Shops at a glance: gross profit less own use is the sum of the items' profit after damage, and the net
        // profit, with an expense and a bad debt, is the profit drill's.
        List<Map<String, String>> glance = table(x, "Shops at a glance");
        for (Map<String, String> g : glance) {
            String shop = g.get("Shop");
            String column = "All shops".equals(shop) ? "Total" : shop;
            long afterDamage = overview.stream()
                    .mapToLong(o -> money(o.get("Profit after damage, " + column + " (UGX)")))
                    .sum();
            assertThat(money(g.get("Gross profit (UGX)")) - money(g.get("Own use and damage (UGX)")))
                    .as("profit after damage of %s", shop)
                    .isEqualTo(afterDamage);
            UUID id = "Head Office".equals(shop) ? t.headOffice() : t.secondBranch();
            JsonNode drill = report("/reports/business-evaluation/profit?group=day&from=" + today().minusDays(30)
                            + "&to=" + today() + ("All shops".equals(shop) ? "" : "&branch_id=" + id))
                    .get("statement")
                    .get("figures");
            assertThat(g.get("Net profit (UGX)"))
                    .as(shop)
                    .isEqualTo(drill.get("net_minor").asString());
        }
        assertThat(glance)
                .filteredOn(g -> "Head Office".equals(g.get("Shop")))
                .singleElement()
                .satisfies(g -> assertThat(g.get("Expenses (UGX)")).isEqualTo("300"));
        assertThat(glance)
                .filteredOn(g -> "Test Branch Two".equals(g.get("Shop")))
                .singleElement()
                .satisfies(g -> assertThat(g.get("Bad debts (UGX)")).isEqualTo("2000"));
    }

    /**
     * Must-fix 3 of the review of #1291: a restock counts in its own period until a void dated by that period's last day,
     * as on Item by shop (ADR-197): voided next month, it is still in Last month's Overview and Restocks.
     */
    @Test
    void aRestockVoidedAfterThePeriodStillCountsInIt() throws Exception {
        shop("dxvl");
        UUID cable = api.product("DXL-CABLE", 600, 1000);
        restock(today(), cable, "8", "2");
        UUID purchase = TestDatabase.owner()
                .sql("SELECT id FROM retail_purchases WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(UUID.class)
                .single();
        clock.set(clock.instant().plus(Duration.ofDays(31)));
        keyed("/purchases/" + purchase + "/void", Map.of("reason", "Test entered twice"), RetailTestSupport.ADMIN);

        XlsxReader last = export("last_month");
        assertThat(number(row(table(last, "Overview"), "DXL-CABLE").get("Bought, Total")))
                .isEqualByComparingTo("10");
        assertThat(table(last, "Restocks")).singleElement().satisfies(r -> {
            assertThat(number(r.get("Quantity, Total"))).isEqualByComparingTo("10");
            assertThat(r.get("Status")).isEqualTo("Voided");
        });
        LocalDate first = today().withDayOfMonth(1).minusMonths(1);
        LocalDate end = today().withDayOfMonth(1).minusDays(1);
        JsonNode ibs = report("/reports/item-by-shop?from=" + first + "&to=" + end);
        assertThat(ibs.get("by_product_branch")
                        .get(0)
                        .get("total")
                        .get("qty_purchased")
                        .asString())
                .isEqualTo("10.000");

        XlsxReader all = export("all_time");
        assertThat(number(row(table(all, "Overview"), "DXL-CABLE").get("Bought, Total")))
                .isEqualByComparingTo("0");
        assertThat(number(table(all, "Restocks").getFirst().get("Quantity, Total")))
                .isEqualByComparingTo("0");
    }

    /**
     * Must-fix 2 of the review of #1291: the weekly copy made in a month's first 7 days starts on the 1st of last month, so
     * the days after last month's last copy are in this one.
     */
    @Test
    void theWeeklyCopyInAMonthsFirstWeekHoldsLastMonthToo() throws Exception {
        shop("dxwk");
        UUID cable = api.product("DXK-CABLE", 600, 1000);
        clock.set(Instant.parse("2026-09-29T10:00:00Z"));
        api.stockUp(t.headOffice(), cable, "20");
        ok(api.sell(t.headOffice(), "cash", cable, "1"));
        clock.set(Instant.parse("2026-10-30T10:00:00Z"));
        ok(api.sell(t.headOffice(), "cash", cable, "2"));
        // Wednesday 4 November: the copy of the week of Monday 2 November.
        clock.set(Instant.parse("2026-11-04T10:00:00Z"));
        UUID owner = DataExportIT.owner(t);
        HttpHeaders h = headers(t, owner, DataExportAuditIT.PERM);
        h.add("Content-Type", "application/json");
        ResponseEntity<JsonNode> on = http.exchange(
                "/api/v1/data-export/settings",
                HttpMethod.PUT,
                new HttpEntity<>(Map.of("weekly_email", true, "weekly_costs", false), h),
                JsonNode.class);
        assertThat(on.getStatusCode().value()).as("%s", on.getBody()).isEqualTo(200);

        weekly.tick();
        drain();

        XlsxReader x = XlsxReader.read(downloadBytes(t, owner, DataExportAuditIT.PERM, DataExportIT.weeklyDocument(t)));
        assertThat(table(x, "Sales"))
                .as("30 October, after last month's last copy, and not September")
                .singleElement()
                .satisfies(r -> assertThat(r.get("Total (UGX)")).isEqualTo("2000"));
        assertThat(table(x, "Read me").stream()
                        .filter(r -> "Period".equals(r.get("Sheet")))
                        .findFirst()
                        .orElseThrow()
                        .get("What it holds"))
                .startsWith("Month to date, with last month in its first week: rows dated 1 Oct 2026 to 4 Nov 2026.");
    }

    /**
     * The period is the business's own days: in a time zone ahead of the default one, a sale at 00:30 on the 1st is this
     * month's and one at 23:30 the evening before is last month's, though both are 31 October in the default zone.
     */
    @Test
    void thePeriodEdgeIsLocalMidnightInTheBusinesssTimeZone() throws Exception {
        shop("dxtz");
        TestDatabase.owner()
                .sql("UPDATE tenants SET timezone = 'Asia/Tokyo' WHERE id = ?")
                .param(t.tenantId())
                .update();
        UUID cable = api.product("DXZ-CABLE", 600, 1000);
        clock.set(Instant.parse("2026-10-31T14:30:00Z"));
        api.stockUp(t.headOffice(), cable, "20");
        ok(api.sell(t.headOffice(), "cash", cable, "1"));
        clock.set(Instant.parse("2026-10-31T15:30:00Z"));
        ok(api.sell(t.headOffice(), "cash", cable, "2"));

        XlsxReader now = export("this_month");
        assertThat(table(now, "Sales"))
                .singleElement()
                .satisfies(r -> assertThat(r.get("Total (UGX)")).isEqualTo("2000"));
        assertThat(row(table(now, "Overview"), "DXZ-CABLE").get("Sales, Total (UGX)"))
                .isEqualTo("2000");
        XlsxReader last = export("last_month");
        assertThat(table(last, "Sales"))
                .singleElement()
                .satisfies(r -> assertThat(r.get("Total (UGX)")).isEqualTo("1000"));
        assertThat(row(table(last, "Overview"), "DXZ-CABLE").get("Sales, Total (UGX)"))
                .isEqualTo("1000");
    }

    /**
     * Must-fix 1 of the second review of #1291: a branch that keeps no goods is not an open shop, as on Item by shop
     * (ADR-197): it has no column of zeros and no all-zero row when it has no figure.
     */
    @Test
    void aBranchThatKeepsNoGoodsHasNoColumnAndNoRow() throws Exception {
        shop("dxng");
        TestDatabase.owner()
                .sql("INSERT INTO branches (id, tenant_id, code, name, stocks_goods)"
                        + " VALUES (gen_random_uuid(), ?, 'BR0', 'Test Office', false)")
                .param(t.tenantId())
                .update();
        UUID cable = api.product("DXN-CABLE", 600, 1000);
        restock(today(), cable, "8", "2");
        ok(api.sell(t.headOffice(), "cash", cable, "1"));

        XlsxReader x = export("this_month");

        for (String sheet : List.of("Overview", "Stock balances", "Restocks")) {
            assertThat(DataExportIT.header(x.sheet(sheet))).as(sheet).noneMatch(h -> h.contains("Test Office"));
        }
        assertThat(table(x, "Shops at a glance"))
                .extracting(r -> r.get("Shop"))
                .containsExactly("Test Branch Two", "Head Office", "All shops");
        assertThat(number(row(table(x, "Overview"), "DXN-CABLE").get("Bought, Total")))
                .isEqualByComparingTo("10");
    }

    UUID dispatch(UUID product, String qty) {
        JsonNode sent = keyed(
                "/transfers",
                Map.of(
                        "from_branch_id",
                        t.headOffice(),
                        "to_branch_id",
                        t.secondBranch(),
                        "lines",
                        List.of(Map.of("product_id", product, "qty", qty))),
                RetailTestSupport.ADMIN);
        return UUID.fromString(sent.get("id").asString());
    }

    static Map<String, String> sent(List<Map<String, String>> transfers, String qty) {
        return transfers.stream()
                .filter(r -> number(r.get("Quantity sent")).compareTo(new BigDecimal(qty)) == 0)
                .findFirst()
                .orElseThrow(() -> new AssertionError("no transfer of " + qty));
    }

    /**
     * Must-fix 2 of the second review of #1291: Transfers' stock change per shop for a transfer still on its way, one
     * received short, and one voided after the period, which still counts in it as received, as a restock voided after the
     * period does.
     */
    @Test
    void transfersInTransitShortAndVoidedAfterThePeriod() throws Exception {
        shop("dxtr");
        DataExportAuditIT.capability(new DataExportAuditIT.Shop(t, api), "transfer_receipt");
        UUID cable = api.product("DXT-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "20");
        dispatch(cable, "3");
        UUID shortOne = dispatch(cable, "4");
        keyed(
                "/transfers/" + shortOne + "/receive",
                Map.of("lines", List.of(Map.of("product_id", cable, "qty", "3"))),
                RetailTestSupport.ADMIN);
        UUID later = dispatch(cable, "5");
        keyed("/transfers/" + later + "/receive", Map.of(), RetailTestSupport.ADMIN);
        clock.set(clock.instant().plus(Duration.ofDays(31)));
        ok(api.post(
                "/transfers/" + later + "/void", Map.of("reason", "Test sent by mistake"), RetailTestSupport.ADMIN));

        List<Map<String, String>> last = table(export("last_month"), "Transfers");
        assertThat(last).hasSize(3);
        Map<String, String> onTheWay = sent(last, "3");
        assertThat(number(onTheWay.get("Stock change, Head Office"))).isEqualByComparingTo("-3");
        assertThat(number(onTheWay.get("Stock change, Test Branch Two"))).isEqualByComparingTo("0");
        assertThat(number(onTheWay.get("Stock change, Total")))
                .as("still on its way")
                .isEqualByComparingTo("-3");
        Map<String, String> shortRow = sent(last, "4");
        assertThat(number(shortRow.get("Stock change, Head Office"))).isEqualByComparingTo("-4");
        assertThat(number(shortRow.get("Stock change, Test Branch Two"))).isEqualByComparingTo("3");
        assertThat(number(shortRow.get("Stock change, Total")))
                .as("1 went missing")
                .isEqualByComparingTo("-1");
        Map<String, String> voidedLater = sent(last, "5");
        assertThat(voidedLater.get("Status")).isEqualTo("Voided");
        assertThat(number(voidedLater.get("Stock change, Head Office")))
                .as("voided after the period: received as it stood then")
                .isEqualByComparingTo("-5");
        assertThat(number(voidedLater.get("Stock change, Test Branch Two"))).isEqualByComparingTo("5");
        assertThat(number(voidedLater.get("Stock change, Total")))
                .as("a move between shops changes no stock in all")
                .isEqualByComparingTo("0");

        Map<String, String> now = sent(table(export("all_time"), "Transfers"), "5");
        assertThat(number(now.get("Stock change, Head Office"))).isEqualByComparingTo("0");
        assertThat(number(now.get("Stock change, Test Branch Two"))).isEqualByComparingTo("0");
        assertThat(number(now.get("Stock change, Total"))).isEqualByComparingTo("0");
    }

    /** ADR-022 decision 13, ADR-202 decision 6: without profit, Shops at a glance leaves out savings and cash in hand. */
    @Test
    void savingsAndCashInHandAreLeftOutOfACopyWithoutProfit() throws Exception {
        shop("dxsv");
        UUID cable = api.product("DXV-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "5");
        ok(api.sell(t.headOffice(), "cash", cable, "1"));
        cash("retail_cash_bankings", ", expected_minor, banked_at", ", 0, now()", today(), 700, false);
        ResponseEntity<JsonNode> posted = http.exchange(
                "/api/v1/data-export/runs?period=this_month",
                HttpMethod.POST,
                new HttpEntity<>(headers(t, api.userId(), DataExportAuditIT.PERM)),
                JsonNode.class);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        XlsxReader x = XlsxReader.read(
                downloadBytes(t, api.userId(), DataExportAuditIT.PERM, DataExportAuditIT.document(posted.getBody())));

        assertThat(DataExportIT.header(x.sheet("Shops at a glance")))
                .contains("Shop", "Sales (UGX)", "Banked (UGX)")
                .doesNotContain(
                        "Savings set aside (UGX)",
                        "Cash in hand at the end (UGX)",
                        "Net profit (UGX)",
                        "Gross profit (UGX)",
                        "Stock today at buying price (UGX)");
        assertThat(DataExportIT.header(x.sheet("Overview")))
                .noneMatch(h -> h.startsWith("Profit after damage") || h.startsWith("Used or damaged at cost"));
    }

    /** The Excel serial number of a day, as a date cell reads back. */
    static String serial(LocalDate day) {
        return String.valueOf(ChronoUnit.DAYS.between(LocalDate.of(1899, 12, 30), day));
    }

    /**
     * Issue #1299 (review of #1291): a transfer still on its way at the end of the period that was received after it, and one
     * cancelled after it. Last month's copy counts each as it stood on the period's last day, by the business days of their
     * stock movements: sent from the head office, not yet at branch two. Today's copy counts the receipt and the cancel.
     */
    @Test
    void aTransferReceivedOrCancelledAfterThePeriodCountsAsItStoodThen() throws Exception {
        shop("dxrc");
        DataExportAuditIT.capability(new DataExportAuditIT.Shop(t, api), "transfer_receipt");
        UUID cable = api.product("DXR-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "20");
        UUID receivedLater = dispatch(cable, "2");
        UUID cancelledLater = dispatch(cable, "6");
        clock.set(clock.instant().plus(Duration.ofDays(31)));
        keyed("/transfers/" + receivedLater + "/receive", Map.of(), RetailTestSupport.ADMIN);
        keyed("/transfers/" + cancelledLater + "/cancel", Map.of("reason", "Test not needed"), RetailTestSupport.ADMIN);

        List<Map<String, String>> last = table(export("last_month"), "Transfers");
        for (String qty : List.of("2", "6")) {
            Map<String, String> row = sent(last, qty);
            assertThat(number(row.get("Stock change, Head Office"))).as(qty).isEqualByComparingTo("-" + qty);
            assertThat(number(row.get("Stock change, Test Branch Two")))
                    .as("%s: not there by the period's last day", qty)
                    .isEqualByComparingTo("0");
            assertThat(number(row.get("Stock change, Total"))).as(qty).isEqualByComparingTo("-" + qty);
        }

        List<Map<String, String>> now = table(export("all_time"), "Transfers");
        Map<String, String> received = sent(now, "2");
        assertThat(number(received.get("Stock change, Head Office"))).isEqualByComparingTo("-2");
        assertThat(number(received.get("Stock change, Test Branch Two"))).isEqualByComparingTo("2");
        assertThat(number(received.get("Stock change, Total"))).isEqualByComparingTo("0");
        Map<String, String> cancelled = sent(now, "6");
        assertThat(cancelled.get("Status")).isEqualTo("Cancelled");
        assertThat(number(cancelled.get("Stock change, Head Office"))).isEqualByComparingTo("0");
        assertThat(number(cancelled.get("Stock change, Test Branch Two"))).isEqualByComparingTo("0");
        assertThat(number(cancelled.get("Stock change, Total"))).isEqualByComparingTo("0");
    }

    /**
     * Issue #1299: "Voided on" of a transfer is the business day of the void's stock movements, the day its stock change is
     * judged by, not the stamp of when it was keyed in.
     */
    @Test
    void aVoidedTransfersVoidedOnIsTheBusinessDayOfItsMovements() throws Exception {
        shop("dxvo");
        DataExportAuditIT.capability(new DataExportAuditIT.Shop(t, api), "transfer_receipt");
        UUID cable = api.product("DXO-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "20");
        UUID moved = dispatch(cable, "7");
        keyed("/transfers/" + moved + "/receive", Map.of(), RetailTestSupport.ADMIN);
        ok(api.post(
                "/transfers/" + moved + "/void", Map.of("reason", "Test sent by mistake"), RetailTestSupport.ADMIN));
        LocalDate booked = today().minusDays(1);
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_stock_movements SET business_date = DATE '" + booked + "'"
                        + " WHERE tenant_id = '" + t.tenantId() + "' AND source_id = '" + moved + "'"
                        + " AND source_type = 'retail.transfer_void'; END $$")
                .update();

        Map<String, String> row = sent(table(export("all_time"), "Transfers"), "7");
        assertThat(row.get("Status")).isEqualTo("Voided");
        assertThat(row.get("Voided on")).isEqualTo(serial(booked));
    }

    /**
     * Issue #1299: a business with one shop and an office that keeps no goods and has nothing recorded is a business with one
     * shop: every figure is a single column with no Total, and Shops at a glance has the shop's row and no All shops row.
     */
    @Test
    void oneShopAndAnOfficeIsOneShop() throws Exception {
        shop("dxon");
        TestDatabase.owner()
                .sql("UPDATE branches SET stocks_goods = false WHERE id = ?")
                .param(t.secondBranch())
                .update();
        UUID cable = api.product("DXN1-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "5");
        ok(api.sell(t.headOffice(), "cash", cable, "1"));

        XlsxReader x = export("this_month");

        List<String> overview = DataExportIT.header(x.sheet("Overview"));
        assertThat(overview).contains("In stock today", "Sold", "Bought");
        for (String sheet : List.of("Overview", "Stock balances")) {
            assertThat(DataExportIT.header(x.sheet(sheet)))
                    .as(sheet)
                    .noneMatch(
                            h -> h.contains("Test Branch Two") || h.contains(", Total") || h.contains("Head Office"));
        }
        assertThat(table(x, "Shops at a glance")).extracting(r -> r.get("Shop")).containsExactly("Head Office");
        assertThat(number(row(table(x, "Overview"), "DXN1-CABLE").get("Sold"))).isEqualByComparingTo("1");
    }

    /**
     * Issue #1299: the largest sheets read only the period's rows in their query; a sale and a stock movement of last month
     * are in last month's copy and not in this month's, and the cash book's running balance still counts every day before.
     */
    @Test
    void theLargeSheetsReadOnlyThePeriod() throws Exception {
        shop("dxpq");
        UUID cable = api.product("DXQ-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "9");
        ok(api.sell(t.headOffice(), "cash", cable, "2"));
        cash("retail_cash_bankings", ", expected_minor, banked_at", ", 0, now()", today(), 700, false);
        clock.set(clock.instant().plus(Duration.ofDays(31)));
        ok(api.sell(t.headOffice(), "cash", cable, "3"));
        cash("retail_cash_bankings", ", expected_minor, banked_at", ", 0, now()", today(), 500, false);

        XlsxReader lastMonth = export("last_month");
        assertThat(table(lastMonth, "Sales")).hasSize(1);
        assertThat(table(lastMonth, "Sale lines"))
                .singleElement()
                .satisfies(r -> assertThat(number(r.get("Quantity"))).isEqualByComparingTo("2"));
        assertThat(table(lastMonth, "Stock movements"))
                .noneMatch(r -> number(r.get("Quantity")).compareTo(new BigDecimal("-3")) == 0);

        XlsxReader thisMonth = export("this_month");
        assertThat(table(thisMonth, "Sales")).hasSize(1);
        assertThat(table(thisMonth, "Sale lines"))
                .singleElement()
                .satisfies(r -> assertThat(number(r.get("Quantity"))).isEqualByComparingTo("3"));
        assertThat(table(thisMonth, "Stock movements"))
                .noneMatch(r -> number(r.get("Quantity")).compareTo(new BigDecimal("-2")) == 0);
        List<Map<String, String>> book = table(thisMonth, "Cash book");
        assertThat(book).hasSize(1);
        // The balance runs on from last month's banking of 700: 700 + 500 out of the drawer is -1,200.
        assertThat(number(book.get(0).get("Running balance (UGX)"))).isEqualByComparingTo("-1200");
    }

    /**
     * Issue #1340: the period's first and last days are in it, the days either side are not, on every sheet that reads the
     * period in its query (sales, sale lines, stock movements, the cash book), and the cash book's running balance still
     * starts from every day before.
     */
    @Test
    void thePeriodsFirstAndLastDaysAreInItAndTheDaysEitherSideAreNot() throws Exception {
        shop("dxpe");
        UUID cable = api.product("DXE-CABLE", 600, 1000);
        clock.set(Instant.parse("2026-09-29T08:00:00Z"));
        api.stockUp(t.headOffice(), cable, "20");
        Map<LocalDate, String> sold = new LinkedHashMap<>();
        sold.put(LocalDate.of(2026, 9, 30), "1");
        sold.put(LocalDate.of(2026, 10, 1), "2");
        sold.put(LocalDate.of(2026, 10, 31), "3");
        sold.put(LocalDate.of(2026, 11, 1), "4");
        long banked = 100;
        for (Map.Entry<LocalDate, String> day : sold.entrySet()) {
            clock.set(day.getKey()
                    .atTime(11, 0)
                    .atZone(BusinessClock.DEFAULT_ZONE)
                    .toInstant());
            ok(api.sell(t.headOffice(), "cash", cable, day.getValue()));
            cash("retail_cash_bankings", ", expected_minor, banked_at", ", 0, now()", day.getKey(), banked, false);
            banked *= 2;
        }
        clock.set(Instant.parse("2026-11-15T08:00:00Z"));

        XlsxReader october = export("last_month");
        assertThat(table(october, "Sales")).hasSize(2);
        assertThat(table(october, "Sale lines"))
                .extracting(r -> number(r.get("Quantity")).stripTrailingZeros().toPlainString())
                .containsExactlyInAnyOrder("2", "3");
        assertThat(table(october, "Stock movements"))
                .extracting(r -> number(r.get("Quantity")).stripTrailingZeros().toPlainString())
                .containsExactlyInAnyOrder("-2", "-3");
        List<Map<String, String>> book = table(october, "Cash book");
        assertThat(book).hasSize(2);
        // 100 banked on the day before counts in the balance: 100 + 200 + 400 out of the drawer by October's last day.
        assertThat(number(book.get(1).get("Running balance (UGX)"))).isEqualByComparingTo("-700");
    }

    /**
     * Issue #1340: "Voided on" of a cancelled transfer is the business day of the cancel's stock movements, as for a void,
     * not the stamp of when the cancel was keyed in.
     */
    @Test
    void aCancelledTransfersVoidedOnIsTheBusinessDayOfItsMovements() throws Exception {
        shop("dxco");
        DataExportAuditIT.capability(new DataExportAuditIT.Shop(t, api), "transfer_receipt");
        UUID cable = api.product("DXC-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "20");
        UUID moved = dispatch(cable, "5");
        keyed("/transfers/" + moved + "/cancel", Map.of("reason", "Test not needed"), RetailTestSupport.ADMIN);
        LocalDate booked = today().minusDays(1);
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_stock_movements SET business_date = DATE '" + booked + "'"
                        + " WHERE tenant_id = '" + t.tenantId() + "' AND source_id = '" + moved + "'"
                        + " AND source_type = 'retail.transfer_cancel'; END $$")
                .update();

        Map<String, String> row = sent(table(export("all_time"), "Transfers"), "5");
        assertThat(row.get("Status")).isEqualTo("Cancelled");
        assertThat(row.get("Voided on")).isEqualTo(serial(booked));
    }

    /**
     * Issue #1340: a branch that is not an open shop and holds only stock kept for orders (none on hand) still has a record,
     * so it is not left out: its kept stock has a column.
     */
    @Test
    void aClosedBranchHoldingOnlyStockKeptForOrdersIsNotLeftOut() throws Exception {
        shop("dxrs");
        TestDatabase.owner()
                .sql("UPDATE branches SET stocks_goods = false WHERE id = ?")
                .param(t.secondBranch())
                .update();
        UUID cable = api.product("DXS-CABLE", 600, 1000);
        api.stockUp(t.headOffice(), cable, "5");
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " INSERT INTO retail_stock_balances (tenant_id, branch_id, product_id, qty, reserved_qty)"
                        + " VALUES ('" + t.tenantId() + "', '" + t.secondBranch() + "', '" + cable + "', 0, 2); END $$")
                .update();

        XlsxReader x = export("all_time");
        assertThat(DataExportIT.header(x.sheet("Stock balances"))).contains("Kept for orders, Test Branch Two");
        assertThat(table(x, "Stock balances"))
                .anySatisfy(r -> assertThat(number(r.get("Kept for orders, Test Branch Two")))
                        .isEqualByComparingTo("2"));
    }
}
