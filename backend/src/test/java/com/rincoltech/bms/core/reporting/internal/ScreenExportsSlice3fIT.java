package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The Export of Credit sales (issue #1319, slice 3f of #1243, ADR-196 addendum): credit sales only, the Show filter on screen,
 * each sale's due date, the shops as columns, a buyer search run once at the request and kept only masked, a list of debts
 * that is every seller's to collect, and refusal at download once the shops are narrowed. Every business, person, phone
 * number and figure is fabricated; the business date is the movable clock's 8 October 2026.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false",
            "bms.exports.list-rows=2",
            "bms.exports.search-matches=2"
        })
class ScreenExportsSlice3fIT extends ScreenExportsItSupport {

    static final String PROFIT = "retail.profit.read";
    static final String SALE_READ = "retail.sale.read";
    static final String ALL_SELLERS = "retail.sale.all_sellers";
    static final String STOCK_READ = "retail.stock.read";
    static final String ADMIN = RetailTestSupport.ADMIN;
    static final String TWO = "Test Branch Two";
    static final String KEY = "retail.export.credit_sales";
    /** A fabricated phone number of the second buyer, and the digits a search types for it. */
    static final String PHONE = "+256700000202";

    static final String SEARCHED = "0700000202";

    record Biz(TestDatabase.Fixture t, RetailTestSupport api) {}

    /**
     * Three credit sales of one item at 1,000: Buyer 01 at the head office, overdue; Buyer 02 there, still owing and not due;
     * Buyer 03 at the second shop, paid. And a cash sale at the head office, which is not a credit sale.
     */
    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3f", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        UUID item = api.product("SX3F-01", 600, 1000);
        api.stockUp(t.headOffice(), item, "20");
        api.stockUp(t.secondBranch(), item, "20");
        UUID overdue = credit(api, t.headOffice(), item, "Test Buyer 01", "+256700000101");
        credit(api, t.headOffice(), item, "Test Buyer 02", PHONE);
        UUID paid = credit(api, t.secondBranch(), item, "Test Buyer 03", "+256700000303");
        assertThat(api.postKeyed(
                                "/sales/" + paid + "/payments",
                                Map.of("amount_minor", 1_000, "method", "cash"),
                                ADMIN,
                                "*",
                                UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> cash = api.sell(t.headOffice(), "cash", item, "1");
        assertThat(cash.getStatusCode().is2xxSuccessful())
                .as("%s", cash.getBody())
                .isTrue();
        // Buyer 01's sale fell due three days ago. The sale is guarded against edits, so it is moved with the guard's
        // opt-in.
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_sales SET due_date = DATE '2026-10-05' WHERE id = '" + overdue + "'; END $$")
                .update();
        return new Biz(t, api);
    }

    static UUID credit(RetailTestSupport api, UUID shop, UUID item, String buyer, String phone) {
        return credit(api, shop, item, buyer, phone, "2026-10-15");
    }

    static UUID credit(RetailTestSupport api, UUID shop, UUID item, String buyer, String phone, String due) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", shop);
        body.put("payment_method", "credit");
        body.put("buyer_name", buyer);
        body.put("buyer_contact", phone);
        body.put("due_date", due);
        body.put("lines", List.of(Map.of("product_id", item, "qty", "1")));
        ResponseEntity<JsonNode> r =
                api.postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    /** The buyers named in a file's Credit sales sheet. */
    static List<String> buyers(XlsxReader book) {
        return rows(ScreenExportsSlice2IT.sheet(book, "Credit sales")).stream()
                .flatMap(r -> r.values().stream())
                .filter(v -> v != null && v.startsWith("Test Buyer"))
                .sorted()
                .toList();
    }

    @Test
    void creditSalesHoldOnlyCreditSalesWithTheShowFilterAndTheirDueDates() throws Exception {
        Biz b = biz();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT);
        UUID owner = UUID.randomUUID();

        XlsxReader book = workbook(b.t(), owner, full, KEY, Map.of());
        assertThat(buyers(book)).containsExactly("Test Buyer 01", "Test Buyer 02", "Test Buyer 03");
        XlsxReader.Sheet sales = ScreenExportsSlice2IT.sheet(book, "Credit sales");
        assertThat(ScreenExportsSlice2IT.headings(sales, "Due")).containsValue("Due");
        // The report's own total of what is still owed: Buyer 03 paid, the two others owe 1,000 each.
        assertThat(figure(sales, "Total of completed sales", "Still owed (UGX)"))
                .isEqualByComparingTo("2000");

        // The Show filter on screen.
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("owing", "overdue"))))
                .containsExactly("Test Buyer 01");
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("owing", "owing"))))
                .containsExactly("Test Buyer 01", "Test Buyer 02");
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("owing", "paid"))))
                .containsExactly("Test Buyer 03");
        assertThat(ask(b.t(), owner, full, KEY, params("owing", "everything"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);

        // A level with more than one shop: each shop in its own column.
        assertThat(data(b.t(), owner, full, KEY, params("level", "month")))
                .contains("Amount sold by shop", TWO + " (UGX)");

        // Not their screen without sales read.
        assertThat(ask(b.t(), owner, STOCK_READ, KEY, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), perms(SALE_READ, ALL_SELLERS), KEY, Map.of());
    }

    @Test
    void aBuyerSearchIsRunAtTheRequestAndKeptOnlyMasked() throws Exception {
        Biz b = biz();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT);
        UUID owner = UUID.randomUUID();

        // A search by phone finds Buyer 02; the run and the file keep the number masked, never in full.
        JsonNode file = made(b.t(), owner, full, KEY, params("buyer", SEARCHED, "level", "branch"));
        assertThat(file.toString()).doesNotContain("700000202");
        XlsxReader book = workbook(b.t(), owner, full, file);
        assertThat(buyers(book)).containsExactly("Test Buyer 02");
        assertThat(text(book, true)).doesNotContain("700000202");
        // The level's groups are those of the sales found: the head office only.
        assertThat(text(book, false)).contains("Sales by shop").doesNotContain(TWO);

        // All sales keeps its search masked the same way (issue #1319).
        JsonNode all = made(b.t(), owner, full, "retail.export.sales", params("buyer", SEARCHED));
        assertThat(all.toString()).doesNotContain("700000202");
        XlsxReader allBook = workbook(b.t(), owner, full, all);
        assertThat(text(allBook, true)).doesNotContain("700000202").contains("Test Buyer 02");
        assertThat(text(allBook, false)).doesNotContain("Test Buyer 01", "Test Buyer 03");

        // Read straight from the database (review of #1322): the stored run and the audit rows of the export hold the
        // number masked, never in full.
        String run = TestDatabase.owner()
                .sql("SELECT row_to_json(r)::text FROM report_runs r WHERE r.id = ?")
                .param(UUID.fromString(file.get("id").asString()))
                .query(String.class)
                .single();
        assertThat(run).contains("0202").doesNotContain("700000202");
        List<String> audit = TestDatabase.owner()
                .sql("SELECT data::text FROM audit_log WHERE tenant_id = ? AND data IS NOT NULL"
                        + " AND (action LIKE 'core.reports.%' OR action LIKE 'core.documents.%')")
                .param(b.t().tenantId())
                .query(String.class)
                .list();
        assertThat(audit).isNotEmpty().noneMatch(a -> a.contains("700000202"));

        // A search wider than bms.exports.search-matches (2 here) is refused, with a request to narrow it.
        ResponseEntity<JsonNode> wide = ask(b.t(), owner, full, KEY, params("buyer", "Test Buyer"));
        assertThat(wide.getStatusCode().value()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");
    }

    @Test
    void debtsStillOwingAreEverySellersToCollectAndTheRestTheirOwnSales() throws Exception {
        Biz b = biz();
        // A salesperson who made none of these sales and may see only their own.
        String seller = perms(SALE_READ);
        UUID clerk = UUID.randomUUID();
        assertThat(buyers(workbook(b.t(), clerk, seller, KEY, Map.of()))).isEmpty();
        JsonNode debts = made(b.t(), clerk, seller, KEY, params("owing", "owing"));
        assertThat(buyers(workbook(b.t(), clerk, seller, debts))).containsExactly("Test Buyer 01", "Test Buyer 02");

        // Paid sales are not debts: a salesperson exporting them gets their own sales only (review of #1322). Buyer
        // 04's
        // sale is theirs and paid; Buyer 03's, paid too, is another person's.
        RetailTestSupport theirs = new RetailTestSupport(http, b.t());
        UUID item = TestDatabase.owner()
                .sql("SELECT id FROM retail_products WHERE tenant_id = ? AND code = 'SX3F-01'")
                .param(b.t().tenantId())
                .query(UUID.class)
                .single();
        UUID own = credit(theirs, b.t().headOffice(), item, "Test Buyer 04", "+256700000404");
        assertThat(theirs.postKeyed(
                                "/sales/" + own + "/payments",
                                Map.of("amount_minor", 1_000, "method", "cash"),
                                ADMIN,
                                "*",
                                UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(buyers(workbook(b.t(), theirs.userId(), seller, KEY, params("owing", "paid"))))
                .containsExactly("Test Buyer 04");

        // A file of every seller's credit sales is refused to a downloader who now sees only their own.
        UUID manager = UUID.randomUUID();
        JsonNode every = made(b.t(), manager, perms(SALE_READ, ALL_SELLERS), KEY, Map.of());
        assertThat(downloadUrl(b.t(), manager, seller, every).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /**
     * Issue #1509: the file of the customers who owe holds what the screen shows for its chip. Buyer 01 owes a late sale and one due
     * later, and both are in the late file; Buyer 02 is due within 7 days, Buyer 05 after that, Buyer 03 has paid.
     */
    @Test
    void theCustomersWhoOweAreExportedAsTheChipOnScreenShowsThem() throws Exception {
        Biz b = biz();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT);
        UUID owner = UUID.randomUUID();
        UUID item = TestDatabase.owner()
                .sql("SELECT id FROM retail_products WHERE tenant_id = ? AND code = 'SX3F-01'")
                .param(b.t().tenantId())
                .query(UUID.class)
                .single();
        UUID later = credit(b.api(), b.t().secondBranch(), item, "Test Buyer 01", "+256700000101", "2026-10-30");
        credit(b.api(), b.t().headOffice(), item, "Test Buyer 05", "+256700000505", "2026-10-16");

        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("due", "all"))))
                .containsExactly("Test Buyer 01", "Test Buyer 01", "Test Buyer 02", "Test Buyer 05");
        XlsxReader late = workbook(b.t(), owner, full, KEY, params("due", "late"));
        assertThat(buyers(late)).containsExactly("Test Buyer 01", "Test Buyer 01");
        assertThat(figure(
                        ScreenExportsSlice2IT.sheet(late, "Credit sales"),
                        "Total of completed sales",
                        "Still owed (UGX)"))
                .isEqualByComparingTo("2000");
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("due", "soon"))))
                .containsExactly("Test Buyer 02");
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("due", "later"))))
                .containsExactly("Test Buyer 05");
        // The search on screen goes with the chip.
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("due", "soon", "buyer", SEARCHED))))
                .containsExactly("Test Buyer 02");
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("due", "late", "buyer", SEARCHED))))
                .isEmpty();

        // One sale searched for brings its customer with everything they owe, as on the screen (review of #1524).
        String no =
                b.api().get("/sales/" + later, ADMIN).getBody().get("sale_no").asString();
        assertThat(buyers(workbook(b.t(), owner, full, KEY, params("due", "late", "buyer", no))))
                .containsExactly("Test Buyer 01", "Test Buyer 01");

        // At one shop a customer is late only for what they owe there, as on the screen.
        assertThat(buyers(workbook(
                        b.t(),
                        owner,
                        full,
                        KEY,
                        params(
                                "due",
                                "late",
                                "branch_id",
                                List.of(b.t().secondBranch().toString())))))
                .isEmpty();

        // Someone who sees only their own sales gets the customers of those, as on the screen.
        assertThat(buyers(workbook(b.t(), UUID.randomUUID(), perms(SALE_READ), KEY, params("due", "all"))))
                .isEmpty();
        assertThat(buyers(workbook(b.t(), b.api().userId(), perms(SALE_READ), KEY, params("due", "late"))))
                .containsExactly("Test Buyer 01", "Test Buyer 01");

        for (Map<String, Object> wrong : List.of(
                params("due", "never"),
                params("due", "late", "owing", "owing"),
                params("due", "late", "level", "month"))) {
            assertThat(ask(b.t(), owner, full, KEY, wrong).getStatusCode().value())
                    .as("%s", wrong)
                    .isEqualTo(422);
        }
    }
}
