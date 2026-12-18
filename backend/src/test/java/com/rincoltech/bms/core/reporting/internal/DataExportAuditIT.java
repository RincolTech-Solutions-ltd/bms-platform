package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.reporting.internal.XlsxReader.Cell;
import com.rincoltech.bms.core.reporting.internal.XlsxReader.Sheet;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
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
 * The fixes of the forensic audit of a shop's "Download my data" workbook (issue #1246, ADR-191), reconciled on a shop made
 * up for the test: the opening balances plus every stock movement give each stock balance; each sale's total is the sum of
 * its lines; a voided restock is marked void; an imported sale and an imported cash book row say who did them from the
 * import record, with no made-up midnight time; cost and profit are in a copy made for someone who sees buying prices and
 * in no other, and in the weekly email only when the Owner ticked it. FR-RPT-14, FR-RPT-15. Every name and figure is
 * fabricated; the clock is the movable one of {@link TestReports} (Thursday 8 October 2026).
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
class DataExportAuditIT extends ReportsItSupport {

    static final String PERM = DataExportIT.PERM;
    static final String WITH_COSTS = PERM + ",retail.profit.read";

    @Autowired
    DataExportWeekly weekly;

    // ---- helpers -----------------------------------------------------------------------------------

    record Shop(TestDatabase.Fixture t, RetailTestSupport api) {
        UUID hq() {
            return t.headOffice();
        }
    }

    Shop shop(String slug) {
        TestDatabase.Fixture t = TestDatabase.tenant(slug, false, true);
        return new Shop(t, new RetailTestSupport(http, t));
    }

    /** A staff account named {@code name} for the API's own user, so "Sold by" and "Recorded by" have a name to show. */
    static void named(Shop s, String name) {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', ?, ?, 'active')")
                .params(
                        s.api().userId(),
                        s.t().tenantId(),
                        name,
                        "staff-" + s.api().userId() + "@example.test")
                .update();
    }

    static void ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
    }

    static UUID restock(Shop s, UUID product, String qty, long cost) {
        ResponseEntity<JsonNode> r = s.api()
                .postKeyed(
                        "/purchases",
                        Map.of(
                                "purchased_on",
                                "2026-10-08",
                                "payment_method",
                                "cash",
                                "lines",
                                List.of(Map.of(
                                        "product_id",
                                        product,
                                        "cost_minor",
                                        cost,
                                        "qty_by_branch",
                                        List.of(Map.of("branch_id", s.hq(), "qty", qty))))),
                        RetailTestSupport.ADMIN,
                        "*",
                        UUID.randomUUID().toString());
        ok(r);
        return RetailTestSupport.id(r);
    }

    /** Asks for the workbook as {@code user} holding {@code permissions}, runs the queue and reads the file back. */
    XlsxReader export(Shop s, UUID user, String permissions) throws InterruptedException {
        ResponseEntity<JsonNode> posted = http.exchange(
                "/api/v1/data-export/runs",
                HttpMethod.POST,
                new HttpEntity<>(headers(s.t(), user, permissions)),
                JsonNode.class);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        return XlsxReader.read(downloadBytes(s.t(), user, permissions, document(posted.getBody())));
    }

    static String document(JsonNode posted) {
        return TestDatabase.owner()
                .sql("SELECT document_id::text FROM report_runs WHERE id = ?::uuid")
                .param(posted.get("id").asString())
                .query(String.class)
                .single();
    }

    /** A sheet as rows of header to value, every column of every row. */
    static List<Map<String, String>> table(XlsxReader x, String name) {
        Sheet sheet = x.sheet(name);
        List<String> head = DataExportIT.header(sheet);
        List<Map<String, String>> rows = new ArrayList<>();
        for (Map<String, Cell> r : sheet.rows().subList(1, sheet.rows().size())) {
            List<Cell> cells = new ArrayList<>(r.values());
            Map<String, String> row = new LinkedHashMap<>();
            for (int i = 0; i < head.size(); i++) {
                row.put(head.get(i), i < cells.size() ? cells.get(i).value() : null);
            }
            rows.add(row);
        }
        return rows;
    }

    static BigDecimal number(String v) {
        return v == null ? BigDecimal.ZERO : new BigDecimal(v);
    }

    // ---- the reconciliation ------------------------------------------------------------------------

    @Test
    void openingBalancesPlusEveryMovementGiveEachStockBalanceAndEachSaleIsTheSumOfItsLines() throws Exception {
        Shop s = shop("dxau");
        RetailTestSupport api = s.api();
        UUID cable = api.product("DXA-CABLE", 600, 1000);
        UUID plug = api.product("DXA-PLUG", 200, 500);
        api.stockUp(s.hq(), cable, "12");
        api.stockUp(s.hq(), plug, "6");
        restock(s, cable, "5", 600);
        ok(api.sell(s.hq(), "cash", cable, "3"));
        ok(api.postKeyed(
                "/sales",
                Map.of(
                        "branch_id",
                        s.hq(),
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(Map.of("product_id", cable, "qty", "1"), Map.of("product_id", plug, "qty", "2"))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString()));
        ok(api.postKeyed(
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
        ok(api.postKeyed(
                "/transfers",
                Map.of(
                        "from_branch_id",
                        s.hq(),
                        "to_branch_id",
                        s.t().secondBranch(),
                        "lines",
                        List.of(Map.of("product_id", cable, "qty", "2"))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString()));

        XlsxReader x = export(s, api.userId(), PERM);

        // Opening balance plus movements equals the balance, for every branch and item.
        Map<String, BigDecimal> moved = new HashMap<>();
        for (Map<String, String> m : table(x, "Stock movements")) {
            moved.merge(m.get("Branch") + "|" + m.get("Product code"), number(m.get("Quantity")), BigDecimal::add);
        }
        List<Map<String, String>> balances = table(x, "Stock balances");
        assertThat(balances).hasSize(3);
        for (Map<String, String> b : balances) {
            assertThat(moved.get(b.get("Branch") + "|" + b.get("Product code")))
                    .as("movements of %s at %s", b.get("Product code"), b.get("Branch"))
                    .isEqualByComparingTo(number(b.get("Quantity")));
        }
        assertThat(table(x, "Stock movements"))
                .extracting(m -> m.get("Movement"))
                .contains("Restock", "Sale", "Damaged", "Sent to another branch", "Received from another branch");
        // 12 counted, 5 restocked, 4 sold, 2 sent away: 11 at the head office.
        assertThat(balances).anySatisfy(b -> {
            assertThat(b.get("Product code")).isEqualTo("DXA-CABLE");
            assertThat(b.get("Branch")).isEqualTo("Head Office");
            assertThat(number(b.get("Quantity"))).isEqualByComparingTo("11");
        });

        // Each sale's total is the sum of its lines.
        Map<String, BigDecimal> lines = new HashMap<>();
        for (Map<String, String> l : table(x, "Sale lines")) {
            lines.merge(l.get("Sale no"), number(l.get("Line total (UGX)")), BigDecimal::add);
        }
        List<Map<String, String>> sales = table(x, "Sales");
        assertThat(sales).hasSize(2);
        for (Map<String, String> sale : sales) {
            assertThat(lines.get(sale.get("Sale no")))
                    .as("lines of %s", sale.get("Sale no"))
                    .isEqualByComparingTo(number(sale.get("Total (UGX)")));
        }

        List<Map<String, String>> usage = table(x, "Own use and damaged");
        assertThat(usage).singleElement().satisfies(u -> {
            assertThat(u.get("Kind")).isEqualTo("Damaged");
            assertThat(u.get("Reason")).isEqualTo("Test water damage");
            assertThat(number(u.get("Quantity"))).isEqualByComparingTo("1");
            assertThat(u.get("Status")).isEqualTo("Active");
        });
        assertThat(table(x, "Transfers")).singleElement().satisfies(t -> {
            assertThat(t.get("From branch")).isEqualTo("Head Office");
            assertThat(t.get("To branch")).isEqualTo("Test Branch Two");
            assertThat(number(t.get("Quantity sent"))).isEqualByComparingTo("2");
        });
        assertThat(DataExportIT.header(x.sheet("Staff")))
                .contains("Name", "Status")
                .doesNotContain("Email", "Phone", "Contact");
        assertThat(DataExportIT.names(x))
                .contains(
                        "Returns",
                        "Supplier bills",
                        "Supplier payments",
                        "Supplier credits",
                        "Stocktakes",
                        "Price lists");
    }

    // ---- who did it, voids and times ---------------------------------------------------------------

    @Test
    void aVoidedRestockIsMarkedAndImportedRowsSayWhoDidThemWithNoMadeUpMidnight() throws Exception {
        Shop s = shop("dxav");
        named(s, "Test Cashier 01");
        RetailTestSupport api = s.api();
        UUID bulb = api.product("DXV-BULB", 300, 800);
        UUID kept = restock(s, bulb, "10", 300);
        UUID mistake = restock(s, bulb, "4", 300);
        ok(api.postKeyed(
                "/purchases/" + mistake + "/void",
                Map.of("reason", "Entered twice"),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString()));
        ok(api.sell(s.hq(), "cash", bulb, "1"));

        // An imported sale stored at midnight of its day, made by someone who is not a user of the business: the import
        // record keeps the old system's user.
        DataExportIT.sale(
                s.t(),
                bulb,
                UUID.randomUUID(),
                "IMP-0007",
                "Test Buyer 07",
                LocalDate.of(2026, 10, 7),
                Instant.parse("2026-10-06T21:00:00Z"));
        TestDatabase.owner().sql("""
                        INSERT INTO retail_import_refs (tenant_id, source_file, source_ref, target_type, target_id, source_user)
                        SELECT tenant_id, 'sales', 'SAL-0007', 'retail.sale', id, 'Test Seller 07'
                          FROM retail_sales WHERE tenant_id = ? AND sale_no = 'IMP-0007'
                        """).param(s.t().tenantId()).update();
        // An imported banking, also only its day.
        UUID banked = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_cash_bankings (id, tenant_id, branch_id, business_date, amount_minor, currency,
                            expected_minor, banked_at, reference, recorded_by, historical)
                        VALUES (?, ?, ?, DATE '2026-10-07', 40000, (SELECT currency FROM tenants WHERE id = ?), 40000, ?,
                            'Test deposit', ?, true)
                        """)
                .params(
                        banked,
                        s.t().tenantId(),
                        s.hq(),
                        s.t().tenantId(),
                        Timestamp.from(Instant.parse("2026-10-06T21:00:00Z")),
                        UUID.randomUUID())
                .update();
        TestDatabase.owner().sql("""
                        INSERT INTO retail_import_refs (tenant_id, source_file, source_ref, target_type, target_id, source_user)
                        VALUES (?, 'banking', 'BNK-0001', 'retail.banking', ?, 'Test Clerk 03')
                        """).params(s.t().tenantId(), banked).update();

        XlsxReader x = export(s, api.userId(), PERM);

        List<Map<String, String>> restocks = table(x, "Restocks");
        assertThat(restocks).hasSize(2);
        assertThat(restocks)
                .filteredOn(r -> "Voided".equals(r.get("Status")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(number(r.get("Quantity"))).isEqualByComparingTo("4");
                    assertThat(r.get("Void reason")).isEqualTo("Entered twice");
                    assertThat(r.get("Voided on")).as("a real date").matches("\\d+");
                });
        assertThat(restocks)
                .filteredOn(r -> "Active".equals(r.get("Status")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(number(r.get("Quantity"))).isEqualByComparingTo("10");
                    assertThat(r.get("Recorded by")).isEqualTo("Test Cashier 01");
                });
        assertThat(kept).isNotEqualTo(mistake);

        List<Map<String, String>> sales = table(x, "Sales");
        assertThat(sales)
                .filteredOn(r -> "IMP-0007".equals(r.get("Sale no")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(r.get("Sold by")).isEqualTo("Test Seller 07");
                    assertThat(r.get("Time"))
                            .as("an imported day, no made-up 00:00")
                            .isNull();
                });
        assertThat(sales)
                .filteredOn(r -> !"IMP-0007".equals(r.get("Sale no")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(r.get("Sold by")).isEqualTo("Test Cashier 01");
                    assertThat(r.get("Time"))
                            .as("a sale made in the app keeps its time")
                            .isNotNull();
                });

        assertThat(table(x, "Cash book")).singleElement().satisfies(r -> {
            assertThat(r.get("Entry")).isEqualTo("Banked");
            assertThat(r.get("Recorded by")).isEqualTo("Test Clerk 03");
            assertThat(r.get("Time")).isNull();
        });
        assertThat(table(x, "Staff")).extracting(r -> r.get("Name")).contains("Test Cashier 01");
    }

    // ---- cost and profit ---------------------------------------------------------------------------

    @Test
    void costAndProfitAreOnlyInACopyMadeForSomeoneWhoSeesBuyingPrices() throws Exception {
        Shop s = shop("dxac");
        RetailTestSupport api = s.api();
        UUID cable = api.product("DXC-CABLE", 600, 1000);
        api.stockUp(s.hq(), cable, "12");
        ok(api.sell(s.hq(), "cash", cable, "3"));

        UUID owner = UUID.randomUUID();
        XlsxReader full = export(s, owner, WITH_COSTS);
        Map<String, String> sale = table(full, "Sales").getFirst();
        assertThat(sale.get("Total (UGX)")).isEqualTo("3000");
        assertThat(sale.get("Cost (UGX)")).isEqualTo("1800");
        assertThat(sale.get("Profit (UGX)")).isEqualTo("1200");
        Map<String, String> line = table(full, "Sale lines").getFirst();
        assertThat(line.get("Unit cost (UGX)")).isEqualTo("600");
        assertThat(line.get("Line cost (UGX)")).isEqualTo("1800");
        assertThat(line.get("Line profit (UGX)")).isEqualTo("1200");
        Map<String, String> stock = table(full, "Stock balances").getFirst();
        assertThat(number(stock.get("Quantity"))).isEqualByComparingTo("9");
        assertThat(stock.get("Average cost (UGX)")).isEqualTo("600");
        assertThat(stock.get("Value at cost (UGX)")).isEqualTo("5400");
        assertThat(DataExportIT.header(full.sheet("Stock movements")))
                .contains("Unit cost (UGX)", "Value at cost (UGX)");

        UUID clerk = UUID.randomUUID();
        XlsxReader plain = export(s, clerk, PERM);
        for (String sheet :
                List.of("Sales", "Sale lines", "Stock balances", "Stock movements", "Own use and damaged")) {
            assertThat(DataExportIT.header(plain.sheet(sheet)))
                    .as(sheet)
                    .doesNotContain(
                            "Cost (UGX)",
                            "Profit (UGX)",
                            "Unit cost (UGX)",
                            "Line cost (UGX)",
                            "Line profit (UGX)",
                            "Average cost (UGX)",
                            "Value at cost (UGX)");
        }
        String all = plain.parts.values().stream().map(String::new).reduce("", String::concat);
        assertThat(all).contains("Cost and profit are left out of this copy");

        // The file made with cost and profit is not fetched by its maker once they no longer see buying prices.
        String document = TestDatabase.owner()
                .sql("SELECT document_id::text FROM report_runs WHERE tenant_id = ? AND requested_by = ?")
                .params(s.t().tenantId(), owner)
                .query(String.class)
                .single();
        ResponseEntity<JsonNode> refused = http.exchange(
                "/api/v1/documents/" + document + "/download-url",
                HttpMethod.POST,
                new HttpEntity<>(headers(s.t(), owner, PERM)),
                JsonNode.class);
        assertThat(refused.getStatusCode().value()).as("%s", refused.getBody()).isNotEqualTo(200);
    }

    @Test
    void theWeeklyCopyLeavesOutCostAndProfitUnlessTheOwnerTicksIt() throws Exception {
        Shop off = shop("dxwo");
        Shop on = shop("dxwc");
        for (Shop s : List.of(off, on)) {
            UUID cable = s.api().product("DXW-CABLE", 600, 1000);
            s.api().stockUp(s.hq(), cable, "5");
            ok(s.api().sell(s.hq(), "cash", cable, "1"));
        }
        UUID offOwner = DataExportIT.owner(off.t());
        UUID onOwner = DataExportIT.owner(on.t());
        JsonNode card = http.exchange(
                        "/api/v1/data-export",
                        HttpMethod.GET,
                        new HttpEntity<>(headers(off.t(), offOwner, PERM)),
                        JsonNode.class)
                .getBody();
        assertThat(card.get("weekly_costs").asBoolean()).as("off by default").isFalse();

        // Only the Owner ticks it.
        assertThat(settings(on, UUID.randomUUID(), true).getStatusCode().value())
                .isEqualTo(403);
        ResponseEntity<JsonNode> ticked = settings(on, onOwner, true);
        assertThat(ticked.getStatusCode().value()).as("%s", ticked.getBody()).isEqualTo(200);
        assertThat(ticked.getBody().get("weekly_costs").asBoolean()).isTrue();
        assertThat(ticked.getBody().get("weekly_email").asBoolean()).isTrue();

        weekly.tick();
        drain();

        XlsxReader without =
                XlsxReader.read(downloadBytes(off.t(), offOwner, PERM, DataExportIT.weeklyDocument(off.t())));
        assertThat(DataExportIT.header(without.sheet("Sales"))).doesNotContain("Cost (UGX)", "Profit (UGX)");
        assertThat(DataExportIT.header(without.sheet("Sale lines"))).doesNotContain("Line cost (UGX)");

        XlsxReader with = XlsxReader.read(downloadBytes(on.t(), onOwner, PERM, DataExportIT.weeklyDocument(on.t())));
        assertThat(DataExportIT.header(with.sheet("Sales"))).contains("Cost (UGX)", "Profit (UGX)");
        assertThat(table(with, "Sales").getFirst().get("Profit (UGX)")).isEqualTo("400");
        assertThat(DataExportIT.header(with.sheet("Sales")))
                .as("the weekly copy still leaves out contacts")
                .doesNotContain("Buyer contact");
    }

    // ---- readable and pivot-ready (issue #1247, ADR-192) -------------------------------------------

    /**
     * FR-RPT-16, FR-RPT-17: a restock split across two branches is a row per branch whose amounts add up to the line; the
     * cash book says In or Out with a signed amount and a running balance per branch; Sale lines carry the seller, payment
     * and category; Read me lists the sheets; every sheet has its heading frozen and a filter.
     */
    @Test
    void theWorkbookIsOneTablePerSheetWithPlainWordsFiltersAndAReadMe() throws Exception {
        Shop s = shop("dxrd");
        named(s, "Test Cashier 02");
        RetailTestSupport api = s.api();
        UUID lamp = api.product("DXR-LAMP", 700, 1200);
        ResponseEntity<JsonNode> split = api.postKeyed(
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
                                700,
                                "qty_by_branch",
                                List.of(
                                        Map.of("branch_id", s.hq(), "qty", "8"),
                                        Map.of("branch_id", s.t().secondBranch(), "qty", "12"))))),
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString());
        ok(split);
        ok(api.sell(s.hq(), "cash", lamp, "2"));
        // A withdrawal in and a banking out, at the head office, written as the importer writes them.
        for (Object[] row : List.<Object[]>of(
                new Object[] {"retail_cash_withdrawals", "withdrawn_at", "purpose", 50000L},
                new Object[] {"retail_cash_bankings", "banked_at", "reference", 20000L})) {
            String extra = row[0].equals("retail_cash_bankings") ? ", expected_minor" : "";
            String extraValue = row[0].equals("retail_cash_bankings") ? ", 0" : "";
            TestDatabase.owner()
                    .sql("INSERT INTO " + row[0] + " (id, tenant_id, branch_id, business_date, amount_minor, currency, "
                            + row[1] + ", " + row[2] + ", recorded_by" + extra + ") VALUES (gen_random_uuid(), ?, ?,"
                            + " DATE '2026-10-08', ?, (SELECT currency FROM tenants WHERE id = ?), now(), 'Test', ?"
                            + extraValue + ")")
                    .params(
                            s.t().tenantId(),
                            s.hq(),
                            row[3],
                            s.t().tenantId(),
                            s.api().userId())
                    .update();
        }

        XlsxReader x = export(s, api.userId(), PERM);

        assertThat(DataExportIT.names(x)).startsWith("Parameters", "Read me", "Branches", "Staff");
        assertThat(table(x, "Read me"))
                .extracting(r -> r.get("Sheet"))
                .contains("Sales", "Sale lines", "Restocks", "Stock movements", "Cash book");

        List<Map<String, String>> restocks = table(x, "Restocks");
        // A row per branch, in branch code order (BR2 before HQ).
        assertThat(restocks).extracting(r -> r.get("Branch")).containsExactly("Test Branch Two", "Head Office");
        assertThat(restocks)
                .extracting(r -> number(r.get("Quantity")).stripTrailingZeros().toPlainString())
                .containsExactly("12", "8");
        assertThat(restocks.stream().map(r -> number(r.get("Amount (UGX)"))).reduce(BigDecimal.ZERO, BigDecimal::add))
                .as("the branch rows add up to the line: 20 at 700")
                .isEqualByComparingTo("14000");
        assertThat(restocks).allSatisfy(r -> assertThat(r.get("Year")).isEqualTo("2026"));

        List<Map<String, String>> cash = table(x, "Cash book");
        assertThat(cash).extracting(r -> r.get("In or out")).containsExactlyInAnyOrder("In", "Out");
        assertThat(cash).anySatisfy(r -> {
            assertThat(r.get("Entry")).isEqualTo("Banked");
            assertThat(r.get("Signed amount (UGX)")).isEqualTo("-20000");
        });
        assertThat(cash.getLast().get("Running balance (UGX)"))
                .as("50,000 in less 20,000 out")
                .isEqualTo("30000");

        Map<String, String> line = table(x, "Sale lines").getFirst();
        assertThat(line.get("Payment")).as("plain words, not the code").isEqualTo("Cash");
        assertThat(line.get("Sold by")).isEqualTo("Test Cashier 02");
        assertThat(line.get("Category")).isNotBlank();
        assertThat(line.get("Time")).isNotNull();

        for (Sheet sheet : x.sheets.subList(1, x.sheets.size())) {
            assertThat(sheet.frozenHeader())
                    .as("%s frozen heading", sheet.name())
                    .isTrue();
            assertThat(sheet.autoFilter()).as("%s filter", sheet.name()).startsWith("A1:");
        }
        Sheet sales = x.sheet("Sales");
        assertThat(sales.cell(DataExportIT.col(sales, "Total (UGX)") + "2").t())
                .as("money is a number")
                .isEmpty();
        assertThat(sales.cell("A2").t()).as("a date is a number").isEmpty();
    }

    ResponseEntity<JsonNode> settings(Shop s, UUID user, boolean costs) {
        HttpHeaders h = headers(s.t(), user, PERM);
        h.add("Content-Type", "application/json");
        return http.exchange(
                "/api/v1/data-export/settings",
                HttpMethod.PUT,
                new HttpEntity<>(Map.of("weekly_email", true, "weekly_costs", costs), h),
                JsonNode.class);
    }
}
