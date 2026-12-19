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
                "/api/v1/data-export/runs?period=all_time",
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
        assertThat(balances).as("a row per item, the shops as columns").hasSize(2);
        for (Map<String, String> b : balances) {
            BigDecimal total = BigDecimal.ZERO;
            for (String branch : List.of("Head Office", "Test Branch Two")) {
                BigDecimal held = number(b.get("Quantity, " + branch));
                total = total.add(held);
                assertThat(moved.getOrDefault(branch + "|" + b.get("Product code"), BigDecimal.ZERO))
                        .as("movements of %s at %s", b.get("Product code"), branch)
                        .isEqualByComparingTo(held);
            }
            assertThat(number(b.get("Quantity, Total"))).isEqualByComparingTo(total);
        }
        assertThat(table(x, "Stock movements"))
                .extracting(m -> m.get("Movement"))
                .contains("Restock", "Sale", "Damaged", "Sent to another branch", "Received from another branch");
        // 12 counted, 5 restocked, 4 sold, 2 sent away: 11 at the head office.
        assertThat(balances).anySatisfy(b -> {
            assertThat(b.get("Product code")).isEqualTo("DXA-CABLE");
            assertThat(number(b.get("Quantity, Head Office"))).isEqualByComparingTo("11");
            assertThat(number(b.get("Quantity, Test Branch Two"))).isEqualByComparingTo("2");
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
            assertThat(number(u.get("Quantity, Head Office"))).isEqualByComparingTo("1");
            assertThat(number(u.get("Quantity, Test Branch Two"))).isEqualByComparingTo("0");
            assertThat(number(u.get("Quantity, Total"))).isEqualByComparingTo("1");
            assertThat(u.get("Status")).isEqualTo("Active");
        });
        assertThat(table(x, "Transfers")).singleElement().satisfies(t -> {
            assertThat(t.get("From branch")).isEqualTo("Head Office");
            assertThat(t.get("To branch")).isEqualTo("Test Branch Two");
            assertThat(number(t.get("Quantity sent"))).isEqualByComparingTo("2");
            assertThat(number(t.get("Stock change, Head Office"))).isEqualByComparingTo("-2");
            assertThat(number(t.get("Stock change, Test Branch Two"))).isEqualByComparingTo("2");
            assertThat(number(t.get("Stock change, Total"))).isEqualByComparingTo("0");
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
                    // ADR-202: a voided restock adds nothing to its shop and Total columns, as on Overview, and
                    // keeps what it held in Quantity voided.
                    assertThat(number(r.get("Quantity, Total"))).isEqualByComparingTo("0");
                    assertThat(number(r.get("Quantity, Head Office"))).isEqualByComparingTo("0");
                    assertThat(number(r.get("Quantity voided"))).isEqualByComparingTo("4");
                    assertThat(r.get("Void reason")).isEqualTo("Entered twice");
                    assertThat(r.get("Voided on")).as("a real date").matches("\\d+");
                });
        assertThat(restocks)
                .filteredOn(r -> "Active".equals(r.get("Status")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(number(r.get("Quantity, Total"))).isEqualByComparingTo("10");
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

    /**
     * The latest reviews of #1250: an imported row shows the moment the source gave, never one the import made up. The
     * importer records an imported sale at its {@code sold_at} (its {@code created_at}), so that time is kept; a repayment
     * has no moment of its own, and an imported opening balance ({@code legacy_balance}) is dated by the importer, one
     * second before the earliest history or at the run, so both are blank even when stored at 14:37. FR-RPT-14.
     */
    @Test
    void anImportedRowShowsTheSourceTimeAndNeverOneTheImportMadeUp() throws Exception {
        Shop s = shop("dxit");
        named(s, "Test Cashier 21");
        UUID tenantId = s.t().tenantId();
        UUID bulb = s.api().product("DXI-BULB", 300, 800);
        Instant importRan = Instant.parse("2026-10-07T11:37:00Z");
        // Sold at 09:15 Kampala time on 5 October, as the source said.
        DataExportIT.sale(
                s.t(),
                bulb,
                UUID.randomUUID(),
                "IMP-0021",
                "Test Buyer 21",
                LocalDate.of(2026, 10, 5),
                Instant.parse("2026-10-05T06:15:00Z"));
        UUID party = UUID.randomUUID();
        TestDatabase.owner()
                .sql(
                        "INSERT INTO retail_cash_parties (id, tenant_id, name, kind) VALUES (?, ?, 'Test Owner 21', 'owner')")
                .params(party, tenantId)
                .update();
        // The advance and its repayment in one statement, so the repaid total matches when the deferred check runs.
        TestDatabase.owner()
                .sql("""
                    WITH a AS (
                        INSERT INTO retail_advances (id, tenant_id, advance_no, branch_id, party_id, principal_minor,
                            currency, business_date, repaid_minor, occurred_at, recorded_by, historical)
                        VALUES (?, ?, 'ADV-0021', ?, ?, 50000, (SELECT currency FROM tenants WHERE id = ?),
                            DATE '2026-10-01', 20000, ?, ?, true)
                        RETURNING id, tenant_id, branch_id, currency)
                    INSERT INTO retail_advance_repayments (id, tenant_id, created_at, advance_id, branch_id, amount_minor,
                        currency, method, paid_on, recorded_by, historical)
                    SELECT ?, a.tenant_id, ?, a.id, a.branch_id, 20000, a.currency, 'cash', DATE '2026-10-05', ?, true
                      FROM a
                    """)
                .params(
                        UUID.randomUUID(),
                        tenantId,
                        s.hq(),
                        party,
                        tenantId,
                        Timestamp.from(Instant.parse("2026-09-30T21:00:00Z")),
                        UUID.randomUUID(),
                        UUID.randomUUID(),
                        Timestamp.from(importRan),
                        UUID.randomUUID())
                .update();
        // An imported opening balance, stored at the moment the import ran.
        TestDatabase.owner()
                .sql("""
                    INSERT INTO retail_stock_movements (id, tenant_id, occurred_at, business_date, branch_id, product_id,
                        kind, qty, unit_cost_minor, source_type, historical)
                    VALUES (gen_random_uuid(), ?, ?, DATE '2026-10-04', ?, ?, 'legacy_balance', 7, 300, 'retail.import',
                        true)
                    """)
                .params(tenantId, Timestamp.from(importRan), s.hq(), bulb)
                .update();

        XlsxReader x = export(s, s.api().userId(), PERM);

        assertThat(table(x, "Sales"))
                .filteredOn(r -> "IMP-0021".equals(r.get("Sale no")))
                .singleElement()
                .satisfies(r -> {
                    assertThat(hhmm(r.get("Time")))
                            .as("the source's own time of an imported sale")
                            .isEqualTo("09:15");
                    assertThat(r.get("Status"))
                            .as("plain words, not the stored code")
                            .isEqualTo("Completed");
                });
        List<Map<String, String>> cash = table(x, "Cash book");
        assertThat(cash)
                .filteredOn(r -> "Advance repaid".equals(r.get("Entry")))
                .singleElement()
                .satisfies(r -> assertThat(r.get("Time"))
                        .as("an imported repayment, not 14:37 of the import")
                        .isNull());
        assertThat(cash)
                .filteredOn(r -> "Owner advance".equals(r.get("Entry")))
                .singleElement()
                .satisfies(r -> assertThat(r.get("Time")).isNull());
        assertThat(table(x, "Stock movements"))
                .filteredOn(r -> number(r.get("Quantity")).compareTo(new BigDecimal("7")) == 0)
                .singleElement()
                .satisfies(r -> assertThat(r.get("Time"))
                        .as("an imported opening balance, not 14:37 of the import")
                        .isNull());
    }

    /** A Time cell is a real time since ADR-192, the fraction of a day; this reads it back as hh:mm. */
    private static String hhmm(String fraction) {
        if (fraction == null) {
            return null;
        }
        long minutes = Math.round(new BigDecimal(fraction).doubleValue() * 24 * 60);
        return String.format("%02d:%02d", minutes / 60, minutes % 60);
    }

    // JUSTIFICATION-A3: two new tests, one for each must-fix of the review of #1250.

    /**
     * Must-fix 1 of the review of #1250: the cash book reads {@code voided_at}, {@code void_reason} and {@code historical}
     * from every cash table, and those reads only run on a row. A voided entry of savings, banking and withdrawal each says
     * Voided with its reason, and an entry made in the app keeps its time.
     */
    @Test
    void voidedSavingsBankingAndWithdrawalAreMarkedWithTheirReasonAndKeepTheirTime() throws Exception {
        Shop s = shop("dxcv");
        named(s, "Test Cashier 11");
        UUID tenantId = s.t().tenantId();
        Timestamp at = Timestamp.from(Instant.parse("2026-10-07T07:30:00Z"));
        Timestamp voided = Timestamp.from(Instant.parse("2026-10-07T12:00:00Z"));
        UUID by = s.api().userId();
        TestDatabase.owner()
                .sql("""
                    INSERT INTO retail_daily_savings (id, tenant_id, branch_id, business_date, amount_minor, currency,
                        occurred_at, recorded_by, voided_at, voided_by, void_reason)
                    VALUES (?, ?, ?, DATE '2026-10-07', 10000, (SELECT currency FROM tenants WHERE id = ?), ?, ?, ?, ?,
                        'Test wrong day')
                    """)
                .params(UUID.randomUUID(), tenantId, s.hq(), tenantId, at, by, voided, by)
                .update();
        TestDatabase.owner()
                .sql("""
                    INSERT INTO retail_cash_bankings (id, tenant_id, branch_id, business_date, amount_minor, currency,
                        expected_minor, banked_at, reference, recorded_by, voided_at, voided_by, void_reason)
                    VALUES (?, ?, ?, DATE '2026-10-07', 20000, (SELECT currency FROM tenants WHERE id = ?), 20000, ?,
                        'Test slip', ?, ?, ?, 'Test entered twice')
                    """)
                .params(UUID.randomUUID(), tenantId, s.hq(), tenantId, at, by, voided, by)
                .update();
        TestDatabase.owner()
                .sql("""
                    INSERT INTO retail_cash_withdrawals (id, tenant_id, branch_id, business_date, amount_minor, currency,
                        withdrawn_at, purpose, recorded_by, voided_at, voided_by, void_reason)
                    VALUES (?, ?, ?, DATE '2026-10-07', 30000, (SELECT currency FROM tenants WHERE id = ?), ?,
                        'Test float', ?, ?, ?, 'Test wrong amount')
                    """)
                .params(UUID.randomUUID(), tenantId, s.hq(), tenantId, at, by, voided, by)
                .update();

        XlsxReader x = export(s, by, PERM);

        Map<String, String> reasons = new HashMap<>();
        for (Map<String, String> r : table(x, "Cash book")) {
            assertThat(r.get("Voided")).as(r.get("Entry")).isEqualTo("Yes");
            assertThat(hhmm(r.get("Time")))
                    .as("%s made in the app keeps its time", r.get("Entry"))
                    .isEqualTo("10:30");
            assertThat(r.get("Recorded by")).isEqualTo("Test Cashier 11");
            reasons.put(r.get("Entry"), r.get("Void reason"));
        }
        assertThat(reasons)
                .containsExactlyInAnyOrderEntriesOf(Map.of(
                        "Savings set aside", "Test wrong day",
                        "Banked", "Test entered twice",
                        "Withdrawal", "Test wrong amount"));
    }

    /**
     * Must-fix 2 of the review of #1250: the Staff sheet holds the business's own staff and nobody else's, with no member
     * accounts, even with another business's staff in the same database.
     */
    @Test
    void theStaffSheetHoldsOnlyTheBusinessOwnStaff() throws Exception {
        Shop mine = shop("dxsa");
        Shop other = shop("dxsb");
        named(mine, "Test Cashier 21");
        TestDatabase.owner()
                .sql("INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, branch_id,"
                        + " granted_by) VALUES (?, ?, ?, 'cashier', ?, ?)")
                .params(
                        UUID.randomUUID(),
                        mine.t().tenantId(),
                        mine.api().userId(),
                        mine.hq(),
                        mine.api().userId())
                .update();
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, phone_e164, status)"
                        + " VALUES (?, ?, 'member', 'Test Buyer 23', '+256700000023', 'active')")
                .params(UUID.randomUUID(), mine.t().tenantId())
                .update();
        named(other, "Test Cashier 22");
        TestDatabase.owner()
                .sql("INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, granted_by)"
                        + " VALUES (?, ?, ?, 'tenant_admin', ?)")
                .params(
                        UUID.randomUUID(),
                        other.t().tenantId(),
                        other.api().userId(),
                        other.api().userId())
                .update();

        XlsxReader x = export(mine, mine.api().userId(), PERM);

        assertThat(table(x, "Staff")).singleElement().satisfies(r -> {
            assertThat(r.get("Name")).isEqualTo("Test Cashier 21");
            assertThat(r.get("Roles")).isEqualTo("Cashier");
            assertThat(r.get("Branches")).isEqualTo("Head Office");
            assertThat(r.get("Owner")).isEqualTo("No");
            assertThat(r.get("Status")).isEqualTo("Active");
        });
    }

    // JUSTIFICATION-A3: must-fix 3 of the third review of #1250; these sheets were only read on empty tables.

    static final String SETTINGS = "core.settings.manage";
    static final String PAYER =
            RetailTestSupport.ADMIN + ",retail.purchase.approve,retail.payable.manage,retail.cashbook.read";
    static final String RETURNER = RetailTestSupport.ADMIN + ",retail.sale.return,retail.cashbook.read";
    static final String PRICER = RetailTestSupport.ADMIN + ",retail.pricelist.manage,retail.pricelist.use";
    static final String ADMIN = RetailTestSupport.ADMIN;

    /** A request body from name and value pairs, in order. */
    static Map<String, Object> map(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            out.put((String) pairs[i], pairs[i + 1]);
        }
        return out;
    }

    static void capability(Shop s, String key) {
        String etag =
                s.api().get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        Map<String, String> ifMatch = etag == null ? Map.of() : Map.of("If-Match", etag);
        ok(s.api().call(HttpMethod.PUT, "/settings/capabilities", Map.of(key, true), SETTINGS, "*", ifMatch));
    }

    static JsonNode keyed(Shop s, String path, Object body, String permissions) {
        ResponseEntity<JsonNode> r = s.api()
                .postKeyed(path, body, permissions, "*", UUID.randomUUID().toString());
        ok(r);
        return r.getBody();
    }

    static JsonNode posted(Shop s, String path, Object body, String permissions) {
        ResponseEntity<JsonNode> r = s.api().post(path, body, permissions);
        ok(r);
        return r.getBody();
    }

    static String id(JsonNode n) {
        return n.get("id").asString();
    }

    /**
     * Must-fix 3 of the third review of #1250: the Returns, Supplier bills, Supplier payments, Supplier credits, Stocktakes
     * and Price lists sheets read columns, dates ({@code voided_on}, {@code reversed_on}, {@code valid_from}) and codes that
     * only an existing row exercises. Each is made through the app, the voidable ones voided or reversed, and each sheet
     * carries its row with the date, the status in words, the reason and who recorded it.
     */
    @Test
    void returnsSupplierBillsPaymentsCreditsStocktakesAndPriceListsCarryTheirRows() throws Exception {
        Shop s = shop("dxrw");
        named(s, "Test Clerk 31");
        RetailTestSupport api = s.api();
        UUID lamp = api.product("DXR-LAMP", 100, 400);
        UUID fan = api.product("DXR-FAN", 200, 500);
        api.stockUp(s.hq(), fan, "20");
        for (String key : List.of("purchasing", "returns", "price_lists")) {
            capability(s, key);
        }

        // Goods received from a supplier, billed in full, part sent back on a credit note that is then voided, and a
        // payment that is then reversed.
        String supplier = id(posted(s, "/suppliers", map("name", "Test Supplier 31"), PAYER));
        Map<String, Object> received = map("product_id", lamp, "qty", "10", "cost_minor", 100);
        Map<String, Object> receiving = map("supplier_id", supplier, "branch_id", s.hq(), "lines", List.of(received));
        JsonNode receipt = keyed(s, "/goods-receipts", receiving, PAYER);
        String receiptLine = id(receipt.get("lines").get(0));
        Map<String, Object> billLine = map("receipt_line_id", receiptLine, "qty", "10", "unit_price_minor", 100);
        Map<String, Object> bill = map("supplier_id", supplier, "supplier_ref", "TS-INV-31", "total_minor", 1000);
        bill.putAll(map("bill_date", "2026-10-08", "due_date", "2026-11-08", "lines", List.of(billLine)));
        JsonNode billed = keyed(s, "/supplier-bills", bill, PAYER);
        Map<String, Object> creditLine =
                map("bill_line_id", id(billed.get("lines").get(0)), "qty", "2");
        Map<String, Object> credit = map("bill_id", id(billed), "kind", "goods", "supplier_ref", "TS-CN-31");
        credit.putAll(map("credit_date", "2026-10-08", "total_minor", 200, "lines", List.of(creditLine)));
        credit.put("reason", "Test goods damaged on delivery");
        JsonNode credited = keyed(s, "/supplier-credits", credit, PAYER);
        keyed(s, "/supplier-credits/" + id(credited) + "/void", map("reason", "Test credit note withdrawn"), PAYER);
        Map<String, Object> payment = map("supplier_id", supplier, "branch_id", s.hq(), "method", "bank");
        payment.put("amount_minor", 600);
        JsonNode paid = keyed(s, "/supplier-payments", payment, PAYER);
        keyed(s, "/supplier-payments/" + id(paid) + "/reverse", map("reason", "Test paid twice"), PAYER);

        // A sale, part of it brought back onto the shelf, the credit note then voided.
        ResponseEntity<JsonNode> sold = api.sell(s.hq(), "cash", fan, "3");
        ok(sold);
        UUID sale = RetailTestSupport.id(sold);
        String saleLine =
                id(api.get("/sales/" + sale, ADMIN).getBody().get("lines").get(0));
        Map<String, Object> back = map("sale_line_id", saleLine, "qty", "1", "reason", "defective");
        back.put("disposition", "restock");
        Map<String, Object> taking = map("refund_method", "cash", "lines", List.of(back));
        JsonNode returned =
                keyed(s, "/sales/" + sale + "/returns", taking, RETURNER).get("sale_return");
        keyed(s, "/returns/" + id(returned) + "/void", map("reason", "Test returned by mistake"), RETURNER);

        // A count of the fan, confirmed, and a price list with one price.
        Map<String, Object> count = map("product_id", fan, "counted_qty", "15");
        String stocktake = id(posted(s, "/stocktakes", map("branch_id", s.hq(), "lines", List.of(count)), ADMIN));
        posted(s, "/stocktakes/" + stocktake + "/commit", Map.of(), ADMIN);
        String unit =
                api.get("/products/" + fan, ADMIN).getBody().get("unit_id").asString();
        String list = id(posted(s, "/price-lists", map("name", "Test Wholesale 31", "strict", false), PRICER));
        Map<String, Object> price = map("product_id", fan, "unit_id", unit, "min_qty", "10", "price_minor", 450);
        posted(s, "/price-lists/" + list + "/items", price, PRICER);

        XlsxReader x = export(s, api.userId(), WITH_COSTS);

        assertThat(table(x, "Supplier bills")).singleElement().satisfies(r -> {
            assertThat(r.get("Supplier")).isEqualTo("Test Supplier 31");
            assertThat(r.get("Branch")).isEqualTo("Head Office");
            assertThat(r.get("Supplier's number")).isEqualTo("TS-INV-31");
            assertThat(r.get("Due date")).as("a real date").matches("\\d+");
            assertThat(r.get("Kind")).isEqualTo("Goods");
            assertThat(r.get("Total (UGX)")).isEqualTo("1000");
            assertThat(r.get("Status")).isEqualTo("Posted");
            assertThat(r.get("Voided on")).isNull();
            assertThat(r.get("Recorded by")).isEqualTo("Test Clerk 31");
        });
        assertThat(table(x, "Supplier credits")).singleElement().satisfies(r -> {
            assertThat(r.get("Supplier")).isEqualTo("Test Supplier 31");
            assertThat(r.get("Bill no")).isEqualTo(billed.get("bill_no").asString());
            assertThat(r.get("Supplier's number")).isEqualTo("TS-CN-31");
            assertThat(r.get("Kind")).isEqualTo("Goods");
            assertThat(r.get("Total (UGX)")).isEqualTo("200");
            assertThat(r.get("Reason")).isEqualTo("Test goods damaged on delivery");
            assertThat(r.get("Status")).isEqualTo("Voided");
            assertThat(r.get("Voided on")).as("a real date").matches("\\d+");
            assertThat(r.get("Void reason")).isEqualTo("Test credit note withdrawn");
            assertThat(r.get("Recorded by")).isEqualTo("Test Clerk 31");
        });
        assertThat(table(x, "Supplier payments")).singleElement().satisfies(r -> {
            assertThat(r.get("Supplier")).isEqualTo("Test Supplier 31");
            assertThat(r.get("Method")).isEqualTo("Bank");
            assertThat(r.get("Amount (UGX)")).isEqualTo("600");
            assertThat(r.get("Status")).isEqualTo("Reversed");
            assertThat(r.get("Reversed on")).as("a real date").matches("\\d+");
            assertThat(r.get("Reversal reason")).isEqualTo("Test paid twice");
            assertThat(r.get("Recorded by")).isEqualTo("Test Clerk 31");
        });
        assertThat(table(x, "Returns")).singleElement().satisfies(r -> {
            assertThat(r.get("Credit note no"))
                    .isEqualTo(returned.get("credit_note_no").asString());
            assertThat(r.get("Product code")).isEqualTo("DXR-FAN");
            assertThat(number(r.get("Quantity"))).isEqualByComparingTo("1");
            assertThat(r.get("Amount (UGX)")).isEqualTo("500");
            assertThat(r.get("Line cost (UGX)")).isEqualTo("200");
            assertThat(r.get("Goods")).isEqualTo("Back on the shelf");
            assertThat(r.get("Refund method")).isEqualTo("Cash");
            assertThat(r.get("Status")).isEqualTo("Voided");
            assertThat(r.get("Voided on")).as("a real date").matches("\\d+");
            assertThat(r.get("Void reason")).isEqualTo("Test returned by mistake");
            assertThat(r.get("Recorded by")).isEqualTo("Test Clerk 31");
        });
        // Two stocktakes: the stock-up of 20 (RetailTestSupport.stockUp commits a count) and the count of 15.
        List<Map<String, String>> stocktakes = table(x, "Stocktakes");
        assertThat(stocktakes).hasSize(2);
        assertThat(stocktakes)
                .filteredOn(r -> number(r.get("Expected")).signum() == 0)
                .singleElement()
                .satisfies(r -> {
                    assertThat(r.get("Product code")).isEqualTo("DXR-FAN");
                    assertThat(number(r.get("Counted"))).isEqualByComparingTo("20");
                    assertThat(number(r.get("Difference booked"))).isEqualByComparingTo("20");
                });
        assertThat(stocktakes)
                .filteredOn(r -> number(r.get("Expected")).signum() != 0)
                .singleElement()
                .satisfies(r -> {
                    assertThat(r.get("Date")).as("a real date").matches("\\d+");
                    assertThat(r.get("Product code")).isEqualTo("DXR-FAN");
                    assertThat(r.get("Status")).isEqualTo("Done");
                    // 20 stocked, 3 sold, 1 back and then out again with the void: 17 expected, 15 counted.
                    assertThat(number(r.get("Expected"))).isEqualByComparingTo("17");
                    assertThat(number(r.get("Counted"))).isEqualByComparingTo("15");
                    assertThat(number(r.get("Difference booked"))).isEqualByComparingTo("-2");
                    assertThat(r.get("Confirmed by")).isEqualTo("Test Clerk 31");
                });
        assertThat(table(x, "Price lists")).singleElement().satisfies(r -> {
            assertThat(r.get("Price list")).isEqualTo("Test Wholesale 31");
            assertThat(r.get("Active")).isEqualTo("Yes");
            assertThat(r.get("Product code")).isEqualTo("DXR-FAN");
            assertThat(number(r.get("From quantity"))).isEqualByComparingTo("10");
            assertThat(r.get("Price (UGX)")).isEqualTo("450");
            assertThat(r.get("Valid from")).as("a real date").matches("\\d+");
            assertThat(r.get("Valid to")).isNull();
        });
    }

    // ---- cost and profit ---------------------------------------------------------------------------

    /**
     * A file is reused while nothing changed (ADR-188), but only with the same cost scope (ADR-191): someone who now sees
     * buying prices gets a new build with cost and profit, not their earlier copy without them.
     */
    @Test
    void anEarlierCopyWithoutCostIsNotReusedOnceThePersonSeesBuyingPrices() throws Exception {
        Shop s = shop("dxru");
        UUID cable = s.api().product("DXU-CABLE", 600, 1000);
        s.api().stockUp(s.hq(), cable, "4");
        UUID person = UUID.randomUUID();
        XlsxReader without = export(s, person, PERM);
        assertThat(DataExportIT.header(without.sheet("Stock balances"))).doesNotContain("Value at cost, Total (UGX)");

        // export() asks for a 202, a new build: a reused file would answer 200.
        XlsxReader with = export(s, person, WITH_COSTS);
        assertThat(DataExportIT.header(with.sheet("Stock balances"))).contains("Value at cost, Total (UGX)");
    }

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
        assertThat(number(stock.get("Quantity, Total"))).isEqualByComparingTo("9");
        assertThat(stock.get("Average cost, Head Office (UGX)")).isEqualTo("600");
        assertThat(stock.get("Value at cost, Head Office (UGX)")).isEqualTo("5400");
        assertThat(stock.get("Value at cost, Total (UGX)")).isEqualTo("5400");
        assertThat(DataExportIT.header(full.sheet("Stock movements")))
                .contains("Unit cost (UGX)", "Value at cost (UGX)");

        UUID clerk = UUID.randomUUID();
        XlsxReader plain = export(s, clerk, PERM);
        for (String sheet : List.of(
                "Overview",
                "Shops at a glance",
                "Sales",
                "Sale lines",
                "Stock balances",
                "Stock movements",
                "Own use and damaged")) {
            // By word, so a column of one shop ("Value at cost, Head Office") is caught as well.
            assertThat(DataExportIT.header(plain.sheet(sheet)))
                    .as(sheet)
                    .isNotEmpty()
                    .noneMatch(h -> h.toLowerCase(java.util.Locale.ROOT).matches(".*\\b(cost|profit)\\b.*"));
        }
        assertThat(DataExportIT.header(plain.sheet("Overview"))).doesNotContain("Buying price (UGX)");
        String all = plain.parts.values().stream().map(String::new).reduce("", String::concat);
        assertThat(all).contains("Cost and profit are left out of this copy");

        // The file made with cost and profit is not fetched by its maker once they no longer see buying
        // prices.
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
        assertThat(refused.getStatusCode().value()).as("%s", refused.getBody()).isEqualTo(404);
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
        assertThat(with.parts.values().stream().map(String::new).reduce("", String::concat))
                .as("the note says why the weekly copy has them")
                .contains("Cost and profit are included: the Owner asked for them in the weekly copy.");
        assertThat(DataExportIT.header(with.sheet("Sales")))
                .as("the weekly copy still leaves out contacts")
                .doesNotContain("Buyer contact");
    }

    // ---- readable and pivot-ready (issue #1247, ADR-192) -------------------------------------------

    /**
     * FR-RPT-16, FR-RPT-17: a restock split across two branches is one row with the branches as columns (ADR-202); the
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

        assertThat(DataExportIT.names(x))
                .startsWith("Parameters", "Read me", "Overview", "Shops at a glance", "Branches", "Staff");
        assertThat(table(x, "Read me"))
                .extracting(r -> r.get("Sheet"))
                .contains("Sales", "Sale lines", "Restocks", "Stock movements", "Cash book");

        List<Map<String, String>> restocks = table(x, "Restocks");
        assertThat(restocks).singleElement().satisfies(r -> {
            assertThat(number(r.get("Quantity, Head Office"))).isEqualByComparingTo("8");
            assertThat(number(r.get("Quantity, Test Branch Two"))).isEqualByComparingTo("12");
            assertThat(number(r.get("Quantity, Total"))).isEqualByComparingTo("20");
            assertThat(r.get("Amount, Head Office (UGX)")).isEqualTo("5600");
            assertThat(r.get("Amount, Test Branch Two (UGX)")).isEqualTo("8400");
            assertThat(r.get("Amount, Total (UGX)")).as("20 at 700").isEqualTo("14000");
            assertThat(r.get("Year")).isEqualTo("2026");
        });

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
