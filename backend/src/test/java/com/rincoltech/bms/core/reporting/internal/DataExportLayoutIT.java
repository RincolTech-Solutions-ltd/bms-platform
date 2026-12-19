package com.rincoltech.bms.core.reporting.internal;

import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.number;
import static com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.table;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.reporting.internal.DataExportAuditIT.Shop;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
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
 * The shop's layout of "Download my data", the default since issue #1272 (ADR-202), read back from the workbook: Read me,
 * then Overview (one row per item, a block per shop, then the totals) and Shops at a glance (one row per shop and one for
 * all), then the detail sheets with a column per shop and a Total; Overview's totals equal the detail sheets; the period
 * chosen on the card (this month by default, last month, this year, all time) decides the dated rows while the stock sheets
 * show today; cost and profit only for someone who sees buying prices, and in the weekly copy only when the Owner ticks it.
 * FR-RPT-18, FR-RPT-19. Every name and figure is fabricated; the clock is the movable one of {@link TestReports} (Thursday 8
 * October 2026).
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
class DataExportLayoutIT extends ReportsItSupport {

    static final String PERM = DataExportIT.PERM;
    static final String WITH_COSTS = DataExportAuditIT.WITH_COSTS;
    static final List<String> SHOPS = List.of("Head Office", "Test Branch Two");

    @Autowired
    DataExportWeekly weekly;

    Shop shop(String slug) {
        TestDatabase.Fixture t = TestDatabase.tenant(slug, false, true);
        return new Shop(t, new RetailTestSupport(http, t));
    }

    /** Asks for the workbook of {@code period} (null: the card's default), runs the queue and reads the file back. */
    XlsxReader export(Shop s, UUID user, String permissions, String period) throws InterruptedException {
        ResponseEntity<JsonNode> posted = http.exchange(
                "/api/v1/data-export/runs" + (period == null ? "" : "?period=" + period),
                HttpMethod.POST,
                new HttpEntity<>(headers(s.t(), user, permissions)),
                JsonNode.class);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        return XlsxReader.read(downloadBytes(s.t(), user, permissions, DataExportAuditIT.document(posted.getBody())));
    }

    /** The Overview row of an item. */
    static Map<String, String> item(XlsxReader x, String code) {
        return table(x, "Overview").stream()
                .filter(r -> code.equals(r.get("Product code")))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no Overview row for " + code));
    }

    /** The sum of a column over the rows of a sheet for one item. */
    static BigDecimal sum(XlsxReader x, String sheet, String code, String column) {
        return table(x, sheet).stream()
                .filter(r -> code.equals(r.get("Product code")))
                .map(r -> number(r.get(column)))
                .reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    /** A saving or a banking of the head office, written as the cash book writes it. */
    static void cash(Shop s, String table, LocalDate day, long amount, boolean voided) {
        UUID by = s.api().userId();
        String extra = table.equals("retail_cash_bankings") ? ", expected_minor, banked_at" : ", occurred_at";
        String values = table.equals("retail_cash_bankings") ? ", 0, ?" : ", ?";
        TestDatabase.owner()
                .sql("INSERT INTO " + table + " (id, tenant_id, branch_id, business_date, amount_minor, currency,"
                        + " recorded_by, voided_at, voided_by, void_reason" + extra + ") VALUES (gen_random_uuid(), ?,"
                        + " ?, ?, ?, (SELECT currency FROM tenants WHERE id = ?), ?, ?, ?, ?" + values + ")")
                .params(
                        s.t().tenantId(),
                        s.hq(),
                        java.sql.Date.valueOf(day),
                        amount,
                        s.t().tenantId(),
                        by,
                        voided ? Timestamp.from(TestReports.START) : null,
                        voided ? by : null,
                        voided ? "Test entered twice" : null,
                        Timestamp.from(TestReports.START))
                .update();
    }

    // ---- the layout --------------------------------------------------------------------------------

    @Test
    void overviewAndShopsAtAGlanceComeFirstWithAColumnPerShopAndTheirTotalsEqualTheDetailSheets() throws Exception {
        Shop s = shop("dxlo");
        RetailTestSupport api = s.api();
        UUID lamp = api.product("DXL-LAMP", 600, 1000);
        UUID plug = api.product("DXL-PLUG", 200, 500);
        api.stockUp(s.hq(), lamp, "10");
        api.stockUp(s.hq(), plug, "6");
        // One restock line split across both shops: 8 to the head office, 12 to branch two.
        DataExportAuditIT.ok(api.postKeyed(
                "/purchases",
                Map.of(
                        "purchased_on",
                        "2026-10-08",
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(Map.of(
                                "product_id",
                                lamp,
                                "cost_minor",
                                600,
                                "qty_by_branch",
                                List.of(
                                        Map.of("branch_id", s.hq(), "qty", "8"),
                                        Map.of("branch_id", s.t().secondBranch(), "qty", "12"))))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString()));
        DataExportAuditIT.ok(api.sell(s.hq(), "cash", lamp, "3"));
        DataExportAuditIT.ok(api.sell(s.hq(), "cash", plug, "2"));
        DataExportAuditIT.ok(api.postKeyed(
                "/usage",
                Map.of(
                        "branch_id",
                        s.hq(),
                        "kind",
                        "damaged",
                        "reason",
                        "Test water damage",
                        "lines",
                        List.of(Map.of("product_id", plug, "qty", "1"))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString()));
        cash(s, "retail_daily_savings", LocalDate.of(2026, 10, 8), 3000, false);
        cash(s, "retail_cash_bankings", LocalDate.of(2026, 10, 8), 20000, false);
        cash(s, "retail_cash_bankings", LocalDate.of(2026, 10, 8), 9000, true);

        XlsxReader x = export(s, api.userId(), WITH_COSTS, null);

        // Read me first, then the two combined sheets, then the detail sheets.
        assertThat(DataExportIT.names(x))
                .startsWith("Parameters", "Read me", "Overview", "Shops at a glance", "Branches", "Staff")
                .containsSubsequence("Shops at a glance", "Products", "Stock balances", "Sales", "Restocks");
        assertThat(table(x, "Read me"))
                .extracting(r -> r.get("Sheet"))
                .containsSubsequence("Period", "Overview", "Shops at a glance", "Branches");

        // Overview: the item, then a block per shop, then the totals; numbers stay numbers, a frozen heading and a
        // filter.
        List<String> head = DataExportIT.header(x.sheet("Overview"));
        assertThat(head)
                .startsWith("Product code", "Category", "Product", "Unit", "Unit cost (UGX)", "Selling price (UGX)")
                .containsSubsequence(
                        "Head Office qty available",
                        "Head Office qty sold",
                        "Head Office qty purchased",
                        "Head Office qty used or spoilt",
                        "Head Office sales (UGX)",
                        "Head Office cost of sales (UGX)",
                        "Head Office profit (UGX)",
                        "Test Branch Two qty available",
                        "Test Branch Two profit (UGX)",
                        "Total qty available",
                        "Total qty sold",
                        "Total qty purchased",
                        "Total qty used or spoilt",
                        "Total sales (UGX)",
                        "Total cost of sales (UGX)",
                        "Total profit (UGX)");
        assertThat(head.getLast()).isEqualTo("Total profit (UGX)");
        XlsxReader.Sheet overview = x.sheet("Overview");
        assertThat(overview.frozenHeader()).isTrue();
        assertThat(overview.autoFilter()).startsWith("A1:");
        assertThat(overview.cell(DataExportIT.col(overview, "Total sales (UGX)") + "2")
                        .t())
                .as("money is a number")
                .isEmpty();

        Map<String, String> lamps = item(x, "DXL-LAMP");
        assertThat(lamps.get("Unit cost (UGX)")).isEqualTo("600");
        assertThat(lamps.get("Selling price (UGX)")).isEqualTo("1000");
        assertThat(number(lamps.get("Head Office qty sold"))).isEqualByComparingTo("3");
        assertThat(number(lamps.get("Test Branch Two qty sold"))).isEqualByComparingTo("0");
        assertThat(number(lamps.get("Head Office qty purchased"))).isEqualByComparingTo("8");
        assertThat(number(lamps.get("Test Branch Two qty purchased"))).isEqualByComparingTo("12");
        assertThat(number(lamps.get("Total qty purchased"))).isEqualByComparingTo("20");
        // 10 counted, 8 restocked, 3 sold at the head office; 12 restocked at branch two.
        assertThat(number(lamps.get("Head Office qty available"))).isEqualByComparingTo("15");
        assertThat(number(lamps.get("Test Branch Two qty available"))).isEqualByComparingTo("12");
        assertThat(lamps.get("Total sales (UGX)")).isEqualTo("3000");
        assertThat(lamps.get("Total cost of sales (UGX)")).isEqualTo("1800");
        assertThat(lamps.get("Total profit (UGX)")).isEqualTo("1200");
        Map<String, String> plugs = item(x, "DXL-PLUG");
        assertThat(number(plugs.get("Head Office qty used or spoilt"))).isEqualByComparingTo("1");
        assertThat(number(plugs.get("Total qty used or spoilt"))).isEqualByComparingTo("1");

        // The detail sheets have a column per shop and a Total, never a Branch column with the shops in one cell.
        for (String sheet : List.of("Stock balances", "Restocks", "Own use and damaged", "Transfers")) {
            assertThat(DataExportIT.header(x.sheet(sheet)))
                    .as(sheet)
                    .contains("Head Office", "Test Branch Two", "Total")
                    .doesNotContain("Branch", "Quantity");
        }
        assertThat(table(x, "Restocks")).singleElement().satisfies(r -> {
            assertThat(number(r.get("Head Office"))).isEqualByComparingTo("8");
            assertThat(number(r.get("Test Branch Two"))).isEqualByComparingTo("12");
            assertThat(number(r.get("Total"))).isEqualByComparingTo("20");
        });

        // Overview's totals equal the detail sheets, item by item and shop by shop.
        for (String code : List.of("DXL-LAMP", "DXL-PLUG")) {
            Map<String, String> o = item(x, code);
            assertThat(number(o.get("Total sales (UGX)")))
                    .as("sales of %s", code)
                    .isEqualByComparingTo(sum(x, "Sale lines", code, "Line total (UGX)"));
            assertThat(number(o.get("Total cost of sales (UGX)")))
                    .as("cost of sales of %s", code)
                    .isEqualByComparingTo(sum(x, "Sale lines", code, "Line cost (UGX)"));
            assertThat(number(o.get("Total qty sold")))
                    .as("sold of %s", code)
                    .isEqualByComparingTo(sum(x, "Sale lines", code, "Quantity"));
            assertThat(number(o.get("Total qty purchased")))
                    .as("purchased of %s", code)
                    .isEqualByComparingTo(sum(x, "Restocks", code, "Total"));
            assertThat(number(o.get("Total qty used or spoilt")))
                    .as("used of %s", code)
                    .isEqualByComparingTo(sum(x, "Own use and damaged", code, "Total"));
            for (String shop : SHOPS) {
                assertThat(number(o.get(shop + " qty available")))
                        .as("%s at %s", code, shop)
                        .isEqualByComparingTo(sum(x, "Stock balances", code, shop));
                assertThat(number(o.get(shop + " qty purchased")))
                        .as("%s bought into %s", code, shop)
                        .isEqualByComparingTo(sum(x, "Restocks", code, shop));
            }
            assertThat(number(o.get("Total qty available")))
                    .isEqualByComparingTo(sum(x, "Stock balances", code, "Total"));
        }

        // Shops at a glance: a row per shop and one for all of them, agreeing with Overview.
        List<Map<String, String>> glance = table(x, "Shops at a glance");
        assertThat(glance)
                .extracting(r -> r.get("Shop"))
                .containsExactly("Head Office", "Test Branch Two", "All shops");
        Map<String, String> hq = glance.getFirst();
        Map<String, String> all = glance.getLast();
        assertThat(hq.get("Sales (UGX)"))
                .as("3 lamps at 1,000 and 2 plugs at 500")
                .isEqualTo("4000");
        assertThat(hq.get("Cost of sales (UGX)")).isEqualTo("2200");
        assertThat(hq.get("Gross profit (UGX)")).isEqualTo("1800");
        assertThat(hq.get("Net profit (UGX)"))
                .as("less the damaged plug at its cost")
                .isEqualTo("1600");
        assertThat(hq.get("Savings (UGX)")).isEqualTo("3000");
        assertThat(hq.get("Banked (UGX)")).as("the voided banking left out").isEqualTo("20000");
        assertThat(hq.get("Cash in hand (UGX)")).isNotNull();
        assertThat(glance.get(1).get("Stock value at cost (UGX)"))
                .as("12 lamps at 600")
                .isEqualTo("7200");
        assertThat(glance.get(1).get("Stock value at selling price (UGX)")).isEqualTo("12000");
        BigDecimal overviewSales = table(x, "Overview").stream()
                .map(r -> number(r.get("Total sales (UGX)")))
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        assertThat(number(all.get("Sales (UGX)"))).isEqualByComparingTo(overviewSales);
        assertThat(number(all.get("Banked (UGX)"))).isEqualByComparingTo("20000");
    }

    // ---- the period --------------------------------------------------------------------------------

    @Test
    void thePeriodDecidesTheDatedRowsAndTheFiguresWhileStockShowsToday() throws Exception {
        Shop s = shop("dxlp");
        RetailTestSupport api = s.api();
        UUID bulb = api.product("DXP-BULB", 600, 1000);
        api.stockUp(s.hq(), bulb, "9");
        // Five bulbs each: last year, last month and this month (8 October 2026 is today).
        DataExportIT.sale(
                s.t(),
                bulb,
                api.userId(),
                "P-2025",
                "Test Buyer 1",
                LocalDate.of(2025, 6, 2),
                Instant.parse("2025-06-02T08:00:00Z"));
        DataExportIT.sale(
                s.t(),
                bulb,
                api.userId(),
                "P-0920",
                "Test Buyer 2",
                LocalDate.of(2026, 9, 20),
                Instant.parse("2026-09-20T08:00:00Z"));
        DataExportIT.sale(
                s.t(),
                bulb,
                api.userId(),
                "P-1005",
                "Test Buyer 3",
                LocalDate.of(2026, 10, 5),
                Instant.parse("2026-10-05T08:00:00Z"));
        UUID user = api.userId();

        Map<String, List<String>> expected = Map.of(
                "this_month", List.of("P-1005"),
                "last_month", List.of("P-0920"),
                "this_year", List.of("P-0920", "P-1005"),
                "all_time", List.of("P-2025", "P-0920", "P-1005"));
        Map<String, String> words = Map.of(
                "this_month", "This month, 1 Oct 2026 to 8 Oct 2026",
                "last_month", "Last month, 1 Sep 2026 to 30 Sep 2026",
                "this_year", "This year, 1 Jan 2026 to 8 Oct 2026",
                "all_time", "All time, up to 8 Oct 2026");
        for (String period : List.of("this_month", "last_month", "this_year", "all_time")) {
            XlsxReader x = export(s, user, PERM, period.equals("this_month") ? null : period);
            List<String> sales = expected.get(period);
            assertThat(table(x, "Sales"))
                    .as(period)
                    .extracting(r -> r.get("Sale no"))
                    .containsExactlyElementsOf(sales);
            Map<String, String> o = item(x, "DXP-BULB");
            assertThat(number(o.get("Total qty sold")))
                    .as("%s: five a sale", period)
                    .isEqualByComparingTo(BigDecimal.valueOf(5L * sales.size()));
            assertThat(number(o.get("Total sales (UGX)")))
                    .as(period)
                    .isEqualByComparingTo(sum(x, "Sale lines", "DXP-BULB", "Line total (UGX)"));
            assertThat(number(table(x, "Shops at a glance").getLast().get("Sales (UGX)")))
                    .isEqualByComparingTo(BigDecimal.valueOf(5000L * sales.size()));
            // Stock shows today whatever the period.
            assertThat(number(o.get("Total qty available"))).as(period).isEqualByComparingTo("9");
            assertThat(number(table(x, "Stock balances").getFirst().get("Total")))
                    .as(period)
                    .isEqualByComparingTo("9");
            assertThat(table(x, "Read me"))
                    .filteredOn(r -> "Period".equals(r.get("Sheet")))
                    .singleElement()
                    .satisfies(r -> assertThat(r.get("What it holds")).startsWith(words.get(period)));
        }

        ResponseEntity<JsonNode> refused = http.exchange(
                "/api/v1/data-export/runs?period=forever",
                HttpMethod.POST,
                new HttpEntity<>(headers(s.t(), user, PERM)),
                JsonNode.class);
        assertThat(refused.getStatusCode().value()).as("%s", refused.getBody()).isEqualTo(422);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("invalid_period");
    }

    // ---- who sees cost and profit ------------------------------------------------------------------

    @Test
    void costAndProfitAreInTheCombinedSheetsOnlyForThoseWhoMaySeeThemAndInTheWeeklyCopyOnlyOnOptIn() throws Exception {
        Shop s = shop("dxlc");
        RetailTestSupport api = s.api();
        UUID cable = api.product("DXK-CABLE", 600, 1000);
        api.stockUp(s.hq(), cable, "5");
        DataExportAuditIT.ok(api.sell(s.hq(), "cash", cable, "1"));

        XlsxReader plain = export(s, UUID.randomUUID(), PERM, null);
        assertThat(DataExportIT.header(plain.sheet("Overview")))
                .contains("Head Office qty sold", "Head Office sales (UGX)", "Total sales (UGX)")
                .doesNotContain("Unit cost (UGX)", "Total cost of sales (UGX)", "Total profit (UGX)")
                .noneMatch(h -> h.endsWith("profit (UGX)") || h.endsWith("cost of sales (UGX)"));
        assertThat(DataExportIT.header(plain.sheet("Shops at a glance")))
                .containsExactly(
                        "Shop", "Stock value at selling price (UGX)", "Sales (UGX)", "Expenses (UGX)", "Banked (UGX)");

        XlsxReader full = export(s, UUID.randomUUID(), WITH_COSTS, null);
        assertThat(DataExportIT.header(full.sheet("Overview"))).contains("Unit cost (UGX)", "Total profit (UGX)");
        assertThat(DataExportIT.header(full.sheet("Shops at a glance")))
                .contains(
                        "Stock value at cost (UGX)",
                        "Gross profit (UGX)",
                        "Net profit (UGX)",
                        "Savings (UGX)",
                        "Cash in hand (UGX)");
        assertThat(item(full, "DXK-CABLE").get("Total profit (UGX)")).isEqualTo("400");

        // The weekly copy: month to date, without cost and profit until the Owner ticks it.
        UUID owner = DataExportIT.owner(s.t());
        weekly.tick();
        drain();
        XlsxReader emailed = XlsxReader.read(downloadBytes(s.t(), owner, PERM, DataExportIT.weeklyDocument(s.t())));
        assertThat(DataExportIT.header(emailed.sheet("Overview"))).doesNotContain("Total profit (UGX)");
        assertThat(table(emailed, "Read me"))
                .filteredOn(r -> "Period".equals(r.get("Sheet")))
                .singleElement()
                .satisfies(r -> assertThat(r.get("What it holds")).startsWith("This month, 1 Oct 2026 to 8 Oct 2026"));

        Shop ticked = shop("dxlw");
        UUID tickedCable = ticked.api().product("DXK-CABLE", 600, 1000);
        ticked.api().stockUp(ticked.hq(), tickedCable, "5");
        DataExportAuditIT.ok(ticked.api().sell(ticked.hq(), "cash", tickedCable, "1"));
        UUID tickedOwner = DataExportIT.owner(ticked.t());
        HttpHeaders h = headers(ticked.t(), tickedOwner, PERM);
        h.add("Content-Type", "application/json");
        assertThat(http.exchange(
                                "/api/v1/data-export/settings",
                                HttpMethod.PUT,
                                new HttpEntity<>(Map.of("weekly_email", true, "weekly_costs", true), h),
                                JsonNode.class)
                        .getStatusCode()
                        .value())
                .isEqualTo(200);
        weekly.tick();
        drain();
        XlsxReader withCosts =
                XlsxReader.read(downloadBytes(ticked.t(), tickedOwner, PERM, DataExportIT.weeklyDocument(ticked.t())));
        assertThat(item(withCosts, "DXK-CABLE").get("Total profit (UGX)")).isEqualTo("400");
    }
}
