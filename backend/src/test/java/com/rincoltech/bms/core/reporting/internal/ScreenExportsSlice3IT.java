package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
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
 * The Exports of slice 3a (issue #1243, ADR-196 addendum): Stock health, Customer ageing (the customers who owe), What I owe
 * suppliers, and the lending registers Loans and Members. For each: who may ask for it, the filters on screen (one shop
 * leaves the other out), the shops as columns with a Total last when the file covers more than one, no cost for someone who
 * may not see it, and refusal at download once the shops are narrowed. Every business, person and figure is fabricated; the
 * business date is the movable clock's 8 October 2026.
 *
 * <p>Same {@code @Import} as {@link ScreenExportsSlice2IT}; the lists are cut at two rows and the registers read two rows a
 * page here, so a cut and a paging loop that crosses a page are both seen with a handful of rows.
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
            "bms.exports.register-page=2"
        })
class ScreenExportsSlice3IT extends LendingBookSupport {

    static final String PROFIT = "retail.profit.read";
    static final String SALE_READ = "retail.sale.read";
    static final String STOCK_READ = "retail.stock.read";
    static final String PAYABLE = "retail.payable.manage";
    static final String ADMIN = RetailTestSupport.ADMIN;
    static final String LOANS = "lending.loans.read";
    static final String MEMBERS = "lending.members.read";

    static final String TWO = "Test Branch Two";

    /** The branches every permission of the next request covers ({@code *} for all) and any permission's own scope. */
    String branches = "*";

    String scopes = null;

    @BeforeEach
    void everyBranch() {
        branches = "*";
        scopes = null;
    }

    @Override
    HttpHeaders headers(TestDatabase.Fixture t, UUID user, String permissions) {
        HttpHeaders h = super.headers(t, user, permissions);
        h.set("X-Dev-Branch-Ids", branches);
        if (scopes != null) {
            h.set("X-Dev-Scopes", scopes);
        }
        return h;
    }

    static String perms(String... p) {
        return String.join(",", p);
    }

    static Map<String, Object> params(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            out.put(String.valueOf(pairs[i]), pairs[i + 1]);
        }
        return out;
    }

    ResponseEntity<JsonNode> ask(
            TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("export_key", key);
        body.put("format", "xlsx");
        body.put("params", p);
        return http.exchange(
                "/api/v1/exports",
                HttpMethod.POST,
                new HttpEntity<>(body, headers(t, user, permissions)),
                JsonNode.class);
    }

    JsonNode made(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws InterruptedException {
        ResponseEntity<JsonNode> posted = ask(t, user, permissions, key, p);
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

    /** The data sheets and every cell, as one text; the Parameters sheet, which names the shop asked for, is left out. */
    String data(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws Exception {
        return text(t, user, permissions, key, p, false);
    }

    /** As {@link #data}, with the Parameters sheet, where the file's notes are printed. */
    String withNotes(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws Exception {
        return text(t, user, permissions, key, p, true);
    }

    String text(
            TestDatabase.Fixture t,
            UUID user,
            String permissions,
            String key,
            Map<String, Object> p,
            boolean parameters)
            throws Exception {
        return text(workbook(t, user, permissions, made(t, user, permissions, key, p)), parameters);
    }

    static String text(XlsxReader book, boolean parameters) {
        return book.sheets.stream()
                .filter(s -> parameters || !s.name().equals(XlsxWriter.ABOUT))
                .flatMap(s -> Stream.concat(
                        Stream.of(s.name()),
                        s.rows().stream().flatMap(r -> r.values().stream()).map(c -> String.valueOf(c.value()))))
                .collect(Collectors.joining(" | "));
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

    XlsxReader workbook(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws InterruptedException {
        return workbook(t, user, permissions, made(t, user, permissions, key, p));
    }

    /**
     * Everywhere a search could be kept: the whole file with its Parameters sheet (the PDF heading prints the same
     * parameters), the run's stored parameters and scope, and its audit entry, as one text.
     */
    String everywhere(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws Exception {
        JsonNode export = made(t, user, permissions, key, p);
        String file = text(workbook(t, user, permissions, export), true);
        UUID id = UUID.fromString(export.get("id").asString());
        String run = TestDatabase.owner()
                .sql("SELECT params::text || ' ' || scope::text FROM report_runs WHERE id = ?")
                .param(id)
                .query(String.class)
                .single();
        String audit = TestDatabase.owner()
                .sql("SELECT string_agg(data::text, ' ') FROM audit_log WHERE entity_id = ?")
                .param(id)
                .query(String.class)
                .single();
        assertThat(audit).as("the request is audited").isNotNull().contains("\"q\"");
        return file + " || " + run + " || " + audit;
    }

    /** The cells of a sheet's rows whose first column is {@code first}, by column letter. */
    static List<Map<String, String>> rowsOf(XlsxReader.Sheet sheet, String first) {
        List<Map<String, String>> out = new java.util.ArrayList<>();
        for (Map<String, XlsxReader.Cell> row : sheet.rows()) {
            Map<String, String> byColumn = new java.util.HashMap<>();
            row.forEach((ref, c) -> byColumn.put(ScreenExportsSlice2IT.column(ref), c.value()));
            if (first.equals(byColumn.get("A"))) {
                out.add(byColumn);
            }
        }
        return out;
    }

    /** The column letter of a heading. */
    static String columnOf(XlsxReader.Sheet sheet, String heading) {
        return ScreenExportsSlice2IT.headings(sheet, heading).entrySet().stream()
                .filter(e -> heading.equals(e.getValue()))
                .findFirst()
                .orElseThrow()
                .getKey();
    }

    /** The sum of a money column over the rows that are not the Total. */
    static java.math.BigDecimal sumOf(XlsxReader.Sheet sheet, String heading) {
        String col = columnOf(sheet, heading);
        java.math.BigDecimal sum = java.math.BigDecimal.ZERO;
        boolean below = false;
        for (Map<String, XlsxReader.Cell> row : sheet.rows()) {
            Map<String, String> byColumn = new java.util.HashMap<>();
            row.forEach((ref, c) -> byColumn.put(ScreenExportsSlice2IT.column(ref), c.value()));
            if (heading.equals(byColumn.get(col))) {
                below = true;
            } else if (below && !"Total".equals(byColumn.get("A")) && byColumn.get(col) != null) {
                sum = sum.add(new java.math.BigDecimal(byColumn.get(col)));
            }
        }
        return sum;
    }

    /** A file made over every shop is refused at download once the person's shops are narrowed to the head office. */
    void refusedOnceNarrowed(TestDatabase.Fixture t, String permissions, String key, Map<String, Object> p)
            throws Exception {
        UUID user = UUID.randomUUID();
        JsonNode every = made(t, user, permissions, key, p);
        branches = t.headOffice().toString();
        assertThat(downloadUrl(t, user, permissions, every).getStatusCode().is4xxClientError())
                .isTrue();
        branches = "*";
    }

    // ---- retail
    // ------------------------------------------------------------------------------------------------------

    /** A shop business: an item sold in each shop, and an item in each shop that never sold. */
    record Biz(TestDatabase.Fixture t, RetailTestSupport api, UUID product) {}

    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        UUID product = api.product("SX3-01", 600, 1000);
        UUID still = api.product("SX3-QUIET", 400, 700);
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            api.stockUp(shop, product, "10");
            api.stockUp(shop, still, "5");
            ResponseEntity<JsonNode> sold = api.sell(shop, "cash", product, "2");
            assertThat(sold.getStatusCode().is2xxSuccessful())
                    .as("%s", sold.getBody())
                    .isTrue();
        }
        return new Biz(t, api, product);
    }

    @Test
    void stockHealthListsWhatRunsLowAndWhatDoesNotSellWithCostOnlyForThoseWhoMaySeeIt() throws Exception {
        Biz b = biz();
        String key = "retail.export.stock_health";
        // A long lead time makes the item that sells run low in both shops.
        Map<String, Object> rule = params("lead_days", 365, "cover_days", 365);

        UUID owner = UUID.randomUUID();
        String full = perms(STOCK_READ, PROFIT);
        assertThat(data(b.t(), owner, full, key, rule))
                .contains(
                        "Running low",
                        "SX3-01",
                        "Not selling",
                        "SX3-QUIET",
                        "Worth at cost (UGX)",
                        TWO,
                        "Total",
                        "Shrinkage by shop");

        // Without profit read: no cost, no stock value.
        UUID clerk = UUID.randomUUID();
        assertThat(data(b.t(), clerk, STOCK_READ, key, rule))
                .contains("SX3-01", "SX3-QUIET")
                .doesNotContain("Worth at cost (UGX)", "Money tied up at cost (UGX)");

        // Cost in the head office only: the other shop's figures are blank, and the file says so.
        scopes = PROFIT + "=" + b.t().headOffice();
        UUID partner = UUID.randomUUID();
        XlsxReader mixed = workbook(b.t(), partner, full, key, rule);
        assertThat(text(mixed, true))
                .contains("Worth at cost (UGX)", "Some figures are blank for the shops whose profit you may not see.");
        XlsxReader.Sheet notSelling = ScreenExportsSlice2IT.sheet(mixed, "Not selling");
        String atCost = columnOf(notSelling, "Worth at cost (UGX)");
        String atPrice = columnOf(notSelling, "Worth at selling price (UGX)");
        assertThat(rowsOf(notSelling, "Head Office"))
                .isNotEmpty()
                .allSatisfy(r -> assertThat(r.get(atCost)).isNotBlank());
        assertThat(rowsOf(notSelling, TWO)).isNotEmpty().allSatisfy(r -> {
            assertThat(r.get(atCost)).as("the second shop's cost").isNullOrEmpty();
            assertThat(r.get(atPrice)).as("the second shop's value").isNullOrEmpty();
        });
        scopes = null;

        // A file made with profit read is refused at download once profit read is taken away.
        UUID manager = UUID.randomUUID();
        JsonNode withCost = made(b.t(), manager, full, key, rule);
        assertThat(downloadUrl(b.t(), manager, STOCK_READ, withCost)
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();

        // One shop on screen: the other shop is not in the file.
        assertThat(data(
                        b.t(),
                        clerk,
                        STOCK_READ,
                        key,
                        params(
                                "lead_days",
                                365,
                                "cover_days",
                                365,
                                "branch_id",
                                List.of(b.t().secondBranch().toString()))))
                .contains(TWO)
                .doesNotContain("Head Office");

        // Not their screen without stock read; a cover below the lead time is refused as on the screen.
        assertThat(ask(b.t(), clerk, SALE_READ, key, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        assertThat(ask(b.t(), clerk, STOCK_READ, key, params("lead_days", 30, "cover_days", 7))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);

        refusedOnceNarrowed(b.t(), STOCK_READ, key, rule);

        // A third item that does not sell: the list is cut at two rows here, the file says so, and its Total is every
        // row's, not only the two kept.
        UUID third = b.api().product("SX3-STILL", 50, 100);
        b.api().stockUp(b.t().headOffice(), third, "1");
        XlsxReader cut = workbook(b.t(), UUID.randomUUID(), full, key, rule);
        assertThat(text(cut, true))
                .contains(
                        "Not selling: the first 2 of 3 rows are in this file. Narrow the shop or the filters for the rest.");
        XlsxReader.Sheet dead = ScreenExportsSlice2IT.sheet(cut, "Not selling");
        assertThat(ScreenExportsSlice2IT.totalRow(dead, "Worth at cost (UGX)"))
                .isGreaterThan(sumOf(dead, "Worth at cost (UGX)"));
    }

    @Test
    void customerAgeingHasEachCustomerAndAColumnPerShop() throws Exception {
        Biz b = biz();
        String settings = perms(ADMIN, "core.settings.manage");
        String etag =
                b.api().get("/settings/capabilities", settings).getHeaders().getETag();
        ResponseEntity<JsonNode> on = b.api()
                .call(
                        HttpMethod.PUT,
                        "/settings/capabilities",
                        Map.of("customer_accounts", true),
                        settings,
                        "*",
                        etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(on.getStatusCode()).as("%s", on.getBody()).isEqualTo(HttpStatus.OK);
        UUID buyerA = RetailTestSupport.id(b.api().post("/customers", Map.of("name", "Test Buyer Alpha"), ADMIN));
        UUID buyerB = RetailTestSupport.id(b.api().post("/customers", Map.of("name", "Test Buyer Beta"), ADMIN));
        creditSale(b, b.t().headOffice(), buyerA);
        creditSale(b, b.t().secondBranch(), buyerA);
        creditSale(b, b.t().secondBranch(), buyerB);
        String key = "retail.export.customer_ageing";

        UUID clerk = UUID.randomUUID();
        assertThat(data(b.t(), clerk, SALE_READ, key, Map.of()))
                .contains(
                        "Test Buyer Alpha",
                        "Test Buyer Beta",
                        "Owed (UGX)",
                        "What customers owe by shop",
                        TWO + " (UGX)",
                        "Total (UGX)");

        // The search on screen, and one shop: the head office has only the first buyer.
        assertThat(data(b.t(), clerk, SALE_READ, key, params("q", "beta")))
                .contains("Test Buyer Beta")
                .doesNotContain("Test Buyer Alpha");
        assertThat(data(
                        b.t(),
                        clerk,
                        SALE_READ,
                        key,
                        params("branch_id", List.of(b.t().headOffice().toString()))))
                .contains("Test Buyer Alpha")
                .doesNotContain("Test Buyer Beta", "What customers owe by shop");

        assertThat(ask(b.t(), clerk, STOCK_READ, key, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), SALE_READ, key, Map.of());

        // A third customer: the list is cut at two rows here. The file says so, its Total is the report's own (every
        // customer's), and a search runs before the cut, so each customer is found whichever was cut.
        UUID buyerC = RetailTestSupport.id(b.api().post("/customers", Map.of("name", "Test Buyer Gamma"), ADMIN));
        creditSale(b, b.t().headOffice(), buyerC);
        XlsxReader cut = workbook(b.t(), UUID.randomUUID(), SALE_READ, key, Map.of());
        assertThat(text(cut, true))
                .contains(
                        "Customers who owe: the first 2 of 3 rows are in this file. Narrow the shop or the filters for"
                                + " the rest.");
        XlsxReader.Sheet owed = ScreenExportsSlice2IT.sheet(cut, "Customers who owe");
        assertThat(ScreenExportsSlice2IT.totalRow(owed, "Owed (UGX)")).isGreaterThan(sumOf(owed, "Owed (UGX)"));
        assertThat(data(b.t(), clerk, SALE_READ, key, params("q", "beta"))).contains("Test Buyer Beta");
        assertThat(data(b.t(), clerk, SALE_READ, key, params("q", "GAMMA"))).contains("Test Buyer Gamma");
        // Accents folded as on screen.
        assertThat(data(b.t(), clerk, SALE_READ, key, params("q", "gámma"))).contains("Test Buyer Gamma");
        // Issue #1326: a search that may be a phone number is run at the request and kept only masked, in the file, the
        // stored run and the audit rows read straight from the database.
        assertThat(everywhere(b.t(), clerk, SALE_READ, key, params("q", "Test 0700000909")))
                .contains("0909")
                .doesNotContain("700000909", "Test Buyer");
        assertThat(everywhere(b.t(), clerk, SALE_READ, key, params("q", "alpha")))
                .contains("Test Buyer Alpha")
                .doesNotContain("Test Buyer Beta");

        // Slice 2's Credit control is cut the same way and says so.
        assertThat(withNotes(b.t(), UUID.randomUUID(), SALE_READ, "retail.export.credit_control", Map.of()))
                .contains("What buyers owe: the first 2 of 3 rows are in this file.");
        // Issue #1310: and its Total is every buyer's, from the report's own ageing, not the sum of the two rows kept.
        XlsxReader control = workbook(b.t(), UUID.randomUUID(), SALE_READ, "retail.export.credit_control", Map.of());
        XlsxReader.Sheet controlBuyers = ScreenExportsSlice2IT.sheet(control, "What buyers owe");
        assertThat(ScreenExportsSlice2IT.totalRow(controlBuyers, "Owed (UGX)"))
                .isGreaterThan(sumOf(controlBuyers, "Owed (UGX)"));

        // Customer accounts switched off: a file made before is refused at download, as the screen is gone.
        UUID late = UUID.randomUUID();
        JsonNode before = made(b.t(), late, SALE_READ, key, Map.of());
        String now =
                b.api().get("/settings/capabilities", settings).getHeaders().getETag();
        ResponseEntity<JsonNode> off = b.api()
                .call(
                        HttpMethod.PUT,
                        "/settings/capabilities",
                        Map.of("customer_accounts", false),
                        settings,
                        "*",
                        now == null ? Map.of() : Map.of("If-Match", now));
        assertThat(off.getStatusCode()).as("%s", off.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(downloadUrl(b.t(), late, SALE_READ, before).getStatusCode().is4xxClientError())
                .isTrue();
    }

    void creditSale(Biz b, UUID shop, UUID customer) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", shop);
        body.put("payment_method", "credit");
        body.put("customer_id", customer);
        body.put("lines", List.of(Map.of("product_id", b.product(), "qty", "1")));
        ResponseEntity<JsonNode> r =
                b.api().postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
    }

    @Test
    void supplierPayablesHaveEachSupplierAndAColumnPerShop() throws Exception {
        Biz b = biz();
        String owner = perms(ADMIN, PAYABLE);
        UUID supplierA = RetailTestSupport.id(b.api().post("/suppliers", Map.of("name", "Test Supplier Alpha"), owner));
        UUID supplierB = RetailTestSupport.id(b.api().post("/suppliers", Map.of("name", "Test Supplier Beta"), owner));
        buyOnCredit(b, owner, supplierA, b.t().headOffice());
        buyOnCredit(b, owner, supplierB, b.t().secondBranch());
        String key = "retail.export.supplier_payables";

        UUID payer = UUID.randomUUID();
        assertThat(data(b.t(), payer, PAYABLE, key, Map.of()))
                .contains(
                        "Test Supplier Alpha",
                        "Test Supplier Beta",
                        "Received, not invoiced (UGX)",
                        "What I owe suppliers by shop",
                        TWO + " (UGX)",
                        "Total (UGX)");

        // Only the head office in the person's scope: the other shop's supplier is not in the file.
        branches = b.t().headOffice().toString();
        assertThat(data(b.t(), UUID.randomUUID(), PAYABLE, key, Map.of()))
                .contains("Test Supplier Alpha")
                .doesNotContain("Test Supplier Beta");
        branches = "*";

        assertThat(ask(b.t(), payer, STOCK_READ, key, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), PAYABLE, key, Map.of());
    }

    void buyOnCredit(Biz b, String perms, UUID supplier, UUID shop) {
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", b.product());
        line.put("cost_minor", 600);
        line.put("qty_by_branch", List.of(Map.of("branch_id", shop, "qty", "3")));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("purchased_on", TODAY.toString());
        body.put("payment_method", "credit");
        body.put("supplier_id", supplier);
        body.put("lines", List.of(line));
        ResponseEntity<JsonNode> r = b.api()
                .postKeyed("/purchases", body, perms, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    // ---- lending
    // -----------------------------------------------------------------------------------------------------

    /** The fixture's national ID for a member number. */
    static String nationalId(TestDatabase.Fixture t, String memberNo) {
        return TestDatabase.owner()
                .sql("SELECT national_id FROM lending_members WHERE tenant_id = ? AND member_no = ?")
                .params(t.tenantId(), memberNo)
                .query(String.class)
                .single();
    }

    @Test
    void theLoansRegisterKeepsToTheShopStatusAndSearchOnScreenWithAColumnPerShop() throws Exception {
        Book book = goldenBook();
        TestDatabase.Fixture t = book.t();
        String key = "lending.export.loans";
        String read = perms(LOANS, MEMBERS);

        UUID officer = UUID.randomUUID();
        // Two loans a page here: the file pages through all seven.
        assertThat(data(t, officer, read, key, Map.of()))
                .contains(
                        "LN0001",
                        "LN0002",
                        "LN0003",
                        "LN0004",
                        "LN0005",
                        "LN0006",
                        "LN0007",
                        "7 loans",
                        "Test Borrower LN0004",
                        "Written off",
                        "Outstanding (UGX)",
                        "Outstanding by status and shop",
                        TWO + " (UGX)",
                        "Total (UGX)");

        // One shop, a status and a search: only what the list on screen shows.
        assertThat(data(
                        t,
                        officer,
                        read,
                        key,
                        params("branch_id", List.of(t.secondBranch().toString()))))
                .contains("LN0004", "LN0005", "LN0006")
                .doesNotContain("LN0001", "Outstanding by status and shop");
        assertThat(data(t, officer, read, key, params("status", "written_off")))
                .contains("LN0007")
                .doesNotContain("LN0001");
        // Issue #1404: the groups the list shows, the ended loans apart from the ones not finished.
        assertThat(data(t, officer, read, key, params("show", "ended")))
                .contains("LN0007")
                .doesNotContain("LN0001");
        assertThat(data(t, officer, read, key, params("show", "live")))
                .contains("LN0001")
                .doesNotContain("LN0007");
        assertThat(data(t, officer, read, key, params("q", "LN0003")))
                .contains("LN0003")
                .doesNotContain("LN0002");

        // A search by a member's national ID or phone finds the loan, and neither is kept anywhere: not in the file
        // (nor
        // its Parameters sheet, which the PDF heading prints), the run, or the audit log.
        String nin = nationalId(t, "MLN0003");
        assertThat(everywhere(t, officer, read, key, params("q", nin)))
                .contains("LN0003", nin.substring(nin.length() - 4))
                .doesNotContain("LN0002", nin, "CMTEST");
        assertThat(everywhere(t, officer, read, key, params("q", "+256700000001")))
                .contains("LN0001", "LN0007", "7 loans")
                .doesNotContain("256700000001");

        // Loans read without members read: a phone or a national ID matches no loan (ADR-039).
        UUID loansOnly = UUID.randomUUID();
        assertThat(data(t, loansOnly, LOANS, key, params("q", nin)))
                .contains("0 loans")
                .doesNotContain("LN0003");
        assertThat(data(t, loansOnly, LOANS, key, params("q", "+256700000001")))
                .contains("0 loans")
                .doesNotContain("LN0001");
        // A search made with members read is refused at download once members read is taken away.
        UUID searcher = UUID.randomUUID();
        JsonNode searched = made(t, searcher, read, key, params("q", nin));
        assertThat(downloadUrl(t, searcher, LOANS, searched).getStatusCode().is4xxClientError())
                .isTrue();

        assertThat(ask(t, officer, MEMBERS, key, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        assertThat(ask(t, officer, read, key, params("status", "lost"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);
        refusedOnceNarrowed(t, read, key, Map.of());
    }

    @Test
    void theMembersRegisterIsMaskedAndKeepsToTheShopOnScreenWithAColumnPerShop() throws Exception {
        Book book = goldenBook();
        TestDatabase.Fixture t = book.t();
        String key = "lending.export.members";

        UUID clerk = UUID.randomUUID();
        String file = withNotes(t, clerk, MEMBERS, key, Map.of());
        assertThat(file)
                .contains(
                        "MLN0001",
                        "MLN0002",
                        "MLN0003",
                        "MLN0004",
                        "MLN0005",
                        "MLN0006",
                        "MLN0007",
                        "7 members",
                        "Test Borrower LN0005",
                        "Members by status and shop",
                        TWO,
                        "Phone numbers and national IDs are masked, as the list shows them.")
                // The fixture's full phone and national ID never reach the file.
                .doesNotContain("+256700000001", "CMTEST");

        assertThat(data(
                        t,
                        clerk,
                        MEMBERS,
                        key,
                        params("branch_id", List.of(t.headOffice().toString()))))
                .contains("MLN0001")
                .doesNotContain("MLN0004", "Members by status and shop");
        assertThat(data(t, clerk, MEMBERS, key, params("q", "MLN0002")))
                .contains("MLN0002")
                .doesNotContain("MLN0001");

        // A search by national ID or phone: the member is found, and neither is kept in the file, the run or the audit
        // log.
        String nin = nationalId(t, "MLN0005");
        assertThat(everywhere(t, clerk, MEMBERS, key, params("q", nin)))
                .contains("MLN0005", "1 member")
                .doesNotContain("MLN0004", nin, "CMTEST", "1 members");
        assertThat(everywhere(t, clerk, MEMBERS, key, params("q", "+256700000001")))
                .contains("MLN0001", "MLN0007", "7 members")
                .doesNotContain("256700000001");

        assertThat(ask(t, clerk, LOANS, key, Map.of()).getStatusCode().value()).isEqualTo(403);
        refusedOnceNarrowed(t, MEMBERS, key, Map.of());
    }
}
