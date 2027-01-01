package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.net.URI;
import java.time.LocalDate;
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
 * The Exports of slice 2 (issue #1243, ADR-196 addendum): Banking, Savings, Withdrawals, Advances, the profit drill, the
 * sales analysis, Margins, Item by shop and Credit control. For each: who may ask for it, the filters on screen (one shop
 * leaves the other out), the shops as columns with a Total last when the file covers more than one, and no cost or profit
 * for someone who may not see it, then or at download. Money headings carry the currency, for example "Banked (UGX)"; a shop
 * column of money is headed "Test Branch Two (UGX)". Every business, person and figure is fabricated.
 *
 * <p>Same {@code @Import} and properties as {@link ScreenExportsPrivacyIT}, so the application context is shared.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false"
        })
class ScreenExportsSlice2IT extends ReportsItSupport {

    static final String CASH_READ = "retail.cashbook.read";
    static final String TILL = "retail.till.close";
    static final String PROFIT = "retail.profit.read";
    static final String SALE_READ = "retail.sale.read";
    static final String ALL_SELLERS = "retail.sale.all_sellers";
    static final String STOCK_READ = "retail.stock.read";

    static final String HQ = "Head Office";
    static final String TWO = "Test Branch Two";

    /** The business's today: the test clock's day, never a year written into the test (review of #1302). */
    static final LocalDate TODAY = LocalDate.ofInstant(TestReports.START, BusinessClock.DEFAULT_ZONE);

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

    /** A business with two shops, an item sold in each, and the cash book's records in each. */
    record Biz(TestDatabase.Fixture t, RetailTestSupport api, CashbookTestSupport cb) {}

    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sx2", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        CashbookTestSupport cb = new CashbookTestSupport(http, t);
        UUID product = api.product("SX2-01", 600, 1000);
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            api.stockUp(shop, product, "10");
            ResponseEntity<JsonNode> sold = api.sell(shop, "cash", product, "2");
            assertThat(sold.getStatusCode().is2xxSuccessful())
                    .as("%s", sold.getBody())
                    .isTrue();
        }
        return new Biz(t, api, cb);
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

    /** The workbook's sheet names and every cell, as one text. */
    String text(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) {
        return text(t, user, permissions, export, true);
    }

    /** As {@link #text}; without {@code parameters} the Parameters sheet, which names the shop asked for, is left out. */
    String text(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export, boolean parameters) {
        return workbook(t, user, permissions, export).sheets.stream()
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

    /** The sheet whose name starts with {@code name}. */
    static XlsxReader.Sheet sheet(XlsxReader book, String name) {
        return book.sheets.stream()
                .filter(s -> s.name().startsWith(name))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no sheet " + name + " in "
                        + book.sheets.stream().map(XlsxReader.Sheet::name).toList()));
    }

    static String column(String ref) {
        return ref.replaceAll("[0-9]", "");
    }

    /** The headings of a sheet: the first row holding {@code heading}, by column. */
    static Map<String, String> headings(XlsxReader.Sheet sheet, String heading) {
        for (Map<String, XlsxReader.Cell> row : sheet.rows()) {
            if (row.values().stream().anyMatch(c -> heading.equals(c.value()))) {
                Map<String, String> out = new java.util.TreeMap<>();
                row.forEach((ref, c) -> out.put(column(ref), c.value()));
                return out;
            }
        }
        throw new AssertionError("no heading " + heading + " in " + sheet.name());
    }

    /**
     * A shops-as-columns sheet: each row's shop columns (the headings ending "(UGX)" but Total) add up to its Total column.
     * Returns the shop columns' headings.
     */
    static List<String> addsUp(XlsxReader.Sheet sheet) {
        Map<String, String> heads = headings(sheet, "Total (UGX)");
        String total = heads.entrySet().stream()
                .filter(e -> e.getValue().equals("Total (UGX)"))
                .findFirst()
                .orElseThrow()
                .getKey();
        List<String> shopColumns = heads.entrySet().stream()
                .filter(e -> e.getValue().endsWith("(UGX)") && !e.getKey().equals(total))
                .map(Map.Entry::getKey)
                .toList();
        int rows = 0;
        for (Map<String, XlsxReader.Cell> row : sheet.rows()) {
            Map<String, String> byColumn = new java.util.HashMap<>();
            row.forEach((ref, c) -> byColumn.put(column(ref), c.value()));
            String t = byColumn.get(total);
            if (t == null || !t.matches("-?[0-9.]+")) {
                continue;
            }
            java.math.BigDecimal sum = java.math.BigDecimal.ZERO;
            for (String col : shopColumns) {
                String v = byColumn.get(col);
                sum = sum.add(v == null || v.isBlank() ? java.math.BigDecimal.ZERO : new java.math.BigDecimal(v));
            }
            assertThat(sum.compareTo(new java.math.BigDecimal(t)))
                    .as("%s row %s: shops %s, total %s", sheet.name(), byColumn, sum, t)
                    .isZero();
            rows++;
        }
        assertThat(rows).as("%s has rows", sheet.name()).isPositive();
        return shopColumns.stream().map(heads::get).toList();
    }

    String export(Biz b, UUID user, String permissions, String key, Map<String, Object> p) throws Exception {
        return text(b.t(), user, permissions, made(b.t(), user, permissions, key, p));
    }

    /** The data sheets only: the Parameters sheet names the shop asked for, so a filter test reads past it. */
    String data(Biz b, UUID user, String permissions, String key, Map<String, Object> p) throws Exception {
        return text(b.t(), user, permissions, made(b.t(), user, permissions, key, p), false);
    }

    void post(Biz b, String path, UUID shop, Map<String, Object> extra) {
        Map<String, Object> body = new LinkedHashMap<>(extra);
        body.put("branch_id", shop);
        ResponseEntity<JsonNode> r = b.cb().post(path, body, CashbookTestSupport.ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    // ---- banking
    // -----------------------------------------------------------------------------------------------------

    @Test
    void bankingHasShopsAsColumnsTheExpectedOnlyWithProfitAndKeepsToTheShopOnScreen() throws Exception {
        Biz b = biz();
        post(b, "/bankings", b.t().headOffice(), Map.of("amount_minor", 1_500, "reference", "Test ref HQ"));
        post(b, "/bankings", b.t().secondBranch(), Map.of("amount_minor", 1_200, "reference", "Test ref BR2"));
        String key = "retail.export.banking";

        UUID owner = UUID.randomUUID();
        String full = perms(CASH_READ, TILL, PROFIT);
        JsonNode withProfit = made(b.t(), owner, full, key, params("level", "month"));
        assertThat(text(b.t(), owner, full, withProfit))
                .contains("Test ref HQ", "Test ref BR2", TWO + " (UGX)", "Total (UGX)", "Expected to bank (UGX)");

        UUID clerk = UUID.randomUUID();
        String till = perms(CASH_READ, TILL);
        assertThat(export(b, clerk, till, key, params("level", "branch")))
                .contains("Banked (UGX)", "Test ref HQ")
                .doesNotContain("Expected to bank (UGX)");

        // One shop on screen: the other shop's records are not in the file.
        assertThat(data(
                        b,
                        clerk,
                        till,
                        key,
                        params("branch_id", List.of(b.t().secondBranch().toString()))))
                .contains("Test ref BR2")
                .doesNotContain("Test ref HQ");

        // Without the till the screen is not theirs; a file with the expected amounts is refused once profit is taken.
        assertThat(ask(b.t(), clerk, perms(CASH_READ), key, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        assertThat(downloadUrl(b.t(), owner, till, withProfit).getStatusCode().is4xxClientError())
                .isTrue();

        // The days on screen: a month with no banking has none of these records.
        assertThat(data(b, clerk, till, key, params("from", "2020-01-01", "to", "2020-01-31")))
                .doesNotContain("Test ref HQ", "Test ref BR2");

        // Mixed access: profit read at the head office only, so the expected amounts are blank for the other shop.
        scopes = PROFIT + "=" + b.t().headOffice();
        UUID mixed = UUID.randomUUID();
        assertThat(export(b, mixed, full, key, Map.of()))
                .contains(
                        "Expected to bank (UGX)", "Some figures are blank for the shops whose profit you may not see.");
        scopes = null;

        // A file made over every shop is refused once the person's shops are narrowed to one.
        JsonNode every = made(b.t(), clerk, till, key, Map.of());
        branches = b.t().headOffice().toString();
        assertThat(downloadUrl(b.t(), clerk, till, every).getStatusCode().is4xxClientError())
                .isTrue();
    }

    // ---- withdrawals, advances, savings
    // ------------------------------------------------------------------------------

    @Test
    void withdrawalsAndAdvancesHaveShopsAsColumnsAndKeepToTheShopOnScreen() throws Exception {
        Biz b = biz();
        post(b, "/withdrawals", b.t().headOffice(), Map.of("amount_minor", 4_000, "purpose", "Test float HQ"));
        post(b, "/withdrawals", b.t().secondBranch(), Map.of("amount_minor", 3_000, "purpose", "Test float BR2"));
        UUID staff = b.cb().party("Test Staff 01", "staff");
        JsonNode hqAdvance = advance(b, b.t().headOffice(), staff, 2_000, "Test lunch HQ");
        JsonNode repaid = advance(b, b.t().headOffice(), staff, 500, "Test lunch repaid");
        advance(b, b.t().secondBranch(), staff, 1_000, "Test lunch BR2");
        Map<String, Object> repayment = new LinkedHashMap<>();
        repayment.put("branch_id", b.t().headOffice());
        repayment.put("amount_minor", 500);
        repayment.put("method", "cash");
        ResponseEntity<JsonNode> paid = b.cb().post(
                        "/advances/" + repaid.get("id").asString() + "/repayments", repayment, CashbookTestSupport.ALL);
        assertThat(paid.getStatusCode()).as("%s", paid.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID clerk = UUID.randomUUID();
        String till = perms(CASH_READ, TILL);

        assertThat(export(b, clerk, till, "retail.export.withdrawals", params("level", "day")))
                .contains("Test float HQ", "Test float BR2", TWO + " (UGX)", "Total (UGX)", "Withdrawn (UGX)");
        assertThat(data(
                        b,
                        clerk,
                        till,
                        "retail.export.withdrawals",
                        params("branch_id", List.of(b.t().headOffice().toString()))))
                .contains("Test float HQ")
                .doesNotContain("Test float BR2");

        assertThat(export(b, clerk, till, "retail.export.advances", params("level", "person")))
                .contains("Test lunch HQ", "Test lunch BR2", "Test Staff 01", TWO + " (UGX)", "Still owed (UGX)");
        // Still owing leaves out the advance repaid in full, and the file says the days do not apply.
        JsonNode owing = made(b.t(), clerk, till, "retail.export.advances", params("open_only", "true"));
        assertThat(owing.get("file_name").asString()).contains("Still owing, any day");
        assertThat(owing.get("params").has("from") || owing.get("params").has("to"))
                .as("a Still owing run carries no days: %s", owing.get("params"))
                .isFalse();
        assertThat(text(b.t(), clerk, till, owing, false))
                .contains("Test lunch HQ", "Test lunch BR2")
                .doesNotContain("Test lunch repaid");
        // The person opened above is who recorded the advance, as on the screen: their advances, and no one else's.
        String recorder = hqAdvance.get("by").asString();
        assertThat(data(b, clerk, till, "retail.export.advances", params("level", "day", "person_id", recorder)))
                .contains("Test lunch HQ", "Test lunch BR2");
        assertThat(data(
                        b,
                        clerk,
                        till,
                        "retail.export.advances",
                        params("person_id", UUID.randomUUID().toString())))
                .doesNotContain("Test lunch HQ", "Test lunch BR2");
        assertThat(data(
                        b,
                        clerk,
                        till,
                        "retail.export.advances",
                        params(
                                "open_only",
                                "true",
                                "branch_id",
                                List.of(b.t().secondBranch().toString()))))
                .contains("Test lunch BR2")
                .doesNotContain("Test lunch HQ");
        assertThat(ask(b.t(), clerk, perms(CASH_READ), "retail.export.advances", Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        assertThat(ask(b.t(), clerk, perms(CASH_READ), "retail.export.withdrawals", Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
    }

    JsonNode advance(Biz b, UUID shop, UUID party, long amount, String purpose) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", shop);
        body.put("party_id", party);
        body.put("principal_minor", amount);
        body.put("purpose", purpose);
        ResponseEntity<JsonNode> r = b.cb().post("/advances", body, CashbookTestSupport.ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r.getBody();
    }

    /** Today's suggested savings at a shop, saved by a holder of every cash book permission. */
    void save(Biz b, UUID shop) {
        JsonNode s = b.cb().get("/savings/suggestion?branch_id=" + shop + "&date=" + TODAY, CashbookTestSupport.ALL)
                .getBody();
        Map<String, Object> saving = new LinkedHashMap<>();
        saving.put("branch_id", shop);
        saving.put("business_date", TODAY.toString());
        saving.put("suggestion_token", s.get("suggestion_token").asString());
        ResponseEntity<JsonNode> saved = b.cb().post("/savings", saving, CashbookTestSupport.ALL);
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    @Test
    void savingsCarryTheSavedAmountOnlyForThoseWhoMaySeeIt() throws Exception {
        Biz b = biz();
        save(b, b.t().headOffice());
        save(b, b.t().secondBranch());
        String key = "retail.export.savings";
        UUID owner = UUID.randomUUID();
        String full = perms(CASH_READ, TILL, PROFIT);
        JsonNode withAmounts = made(b.t(), owner, full, key, params("level", "month"));
        assertThat(text(b.t(), owner, full, withAmounts))
                .contains("Saved (UGX)", "Sold that day (UGX)", "Savings by shop", HQ + " (UGX)", TWO + " (UGX)");

        // One shop on screen: the other shop's savings are not in the file, and there are no shop columns.
        assertThat(data(
                        b,
                        owner,
                        full,
                        key,
                        params(
                                "level",
                                "month",
                                "branch_id",
                                List.of(b.t().secondBranch().toString()))))
                .contains("Saved (UGX)", TWO)
                .doesNotContain(HQ, "Savings by shop");

        // No amount may be seen: no Saved column at all, not a column of zeros, and no shop columns of amounts.
        UUID clerk = UUID.randomUUID();
        String till = perms(CASH_READ, TILL);
        assertThat(export(b, clerk, till, key, params("level", "month")))
                .contains("Sold that day (UGX)", "Savings by month")
                .doesNotContain("Saved (UGX)", "Savings by shop");

        // Mixed: the head office's amounts only; the other shop has no column and the file says so.
        scopes = PROFIT + "=" + b.t().headOffice();
        UUID mixed = UUID.randomUUID();
        assertThat(export(b, mixed, full, key, params("level", "month")))
                .contains("Saved (UGX)", "The amounts cover only the shops whose saved amounts you may see")
                .doesNotContain("Savings by shop");
        scopes = null;

        assertThat(downloadUrl(b.t(), owner, till, withAmounts).getStatusCode().is4xxClientError())
                .isTrue();
    }

    // ---- profit drill
    // ------------------------------------------------------------------------------------------------

    @Test
    void theProfitDrillNeedsProfitReadAndHasEachShopsProfitInItsOwnColumn() throws Exception {
        Biz b = biz();
        String key = "retail.export.profit";
        UUID owner = UUID.randomUUID();
        String full = perms(PROFIT);
        JsonNode file = made(b.t(), owner, full, key, params("level", "year"));
        assertThat(text(b.t(), owner, full, file))
                .contains(
                        "Net profit (UGX)",
                        "Gross profit (UGX)",
                        HQ + " (UGX)",
                        TWO + " (UGX)",
                        "Total (UGX)",
                        // The year of the business's day of the export, as the drill's row names it.
                        String.valueOf(LocalDate.parse(
                                        file.get("params").get("exported_on").asString())
                                .getYear()));

        // One shop on screen: one value column, no other shop's column.
        assertThat(data(
                        b,
                        owner,
                        full,
                        key,
                        params(
                                "level",
                                "month",
                                "branch_id",
                                List.of(b.t().headOffice().toString()),
                                "from",
                                TODAY.withDayOfYear(1).toString(),
                                "to",
                                TODAY.toString())))
                .contains("Net profit (UGX)")
                .doesNotContain(TWO);

        UUID clerk = UUID.randomUUID();
        assertThat(ask(b.t(), clerk, perms(SALE_READ), key, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        assertThat(downloadUrl(b.t(), owner, perms(SALE_READ), file)
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
    }

    // ---- sales analysis, margins, item by shop
    // ------------------------------------------------------------------------

    @Test
    void theSalesAnalysisHasShopsAsColumnsAndProfitOnlyForThoseWhoMaySeeIt() throws Exception {
        Biz b = biz();
        String key = "retail.export.sales_analysis";
        UUID owner = UUID.randomUUID();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT);
        JsonNode withProfit = made(b.t(), owner, full, key, params("group", "month"));
        assertThat(text(b.t(), owner, full, withProfit))
                .contains(
                        "SX2-01", "Gross profit (UGX)", HQ + " (UGX)", TWO + " (UGX)", "Total (UGX)", "Sales by month");
        // The grouping on screen: by week, the rows are weeks.
        assertThat(export(b, owner, full, key, params("group", "week"))).contains("Sales by week", "Week of");
        // The days on screen: a month with no sale has no item row.
        assertThat(data(b, owner, full, key, params("from", "2020-01-01", "to", "2020-01-31")))
                .doesNotContain("SX2-01");

        UUID manager = UUID.randomUUID();
        String noProfit = perms(SALE_READ, ALL_SELLERS);
        assertThat(export(b, manager, noProfit, key, Map.of()))
                .contains("SX2-01")
                .doesNotContain("Gross profit (UGX)");
        assertThat(data(
                        b,
                        manager,
                        noProfit,
                        key,
                        params("branch_id", List.of(b.t().secondBranch().toString()))))
                .doesNotContain(HQ);

        // Their own sales only: the screen is refused, and so is its Export; a file with profit is refused without it.
        assertThat(ask(b.t(), manager, perms(SALE_READ), key, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        assertThat(downloadUrl(b.t(), owner, noProfit, withProfit)
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
    }

    @Test
    void marginsNeedProfitReadAndHaveEachShopsProfitInItsOwnColumn() throws Exception {
        Biz b = biz();
        String key = "retail.export.margins";
        UUID owner = UUID.randomUUID();
        String full = perms(PROFIT);
        JsonNode file = made(b.t(), owner, full, key, params("target_bp", 9_000));
        assertThat(text(b.t(), owner, full, file))
                .contains("SX2-01", "Cost of goods (UGX)", "Less damage and use (UGX)", TWO + " (UGX)", "Total (UGX)");
        assertThat(data(
                        b,
                        owner,
                        full,
                        key,
                        params("branch_id", List.of(b.t().headOffice().toString()))))
                .doesNotContain(TWO);
        assertThat(ask(b.t(), owner, perms(SALE_READ), key, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        assertThat(downloadUrl(b.t(), owner, perms(SALE_READ), file)
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
    }

    @Test
    void itemByShopHasAColumnPerShopAndTheBuyingFiguresOnlyWithProfit() throws Exception {
        Biz b = biz();
        String key = "retail.export.item_by_shop";
        UUID owner = UUID.randomUUID();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT, STOCK_READ);
        JsonNode file = made(b.t(), owner, full, key, Map.of());
        assertThat(text(b.t(), owner, full, file))
                .contains("SX2-01", HQ + " (UGX)", TWO + " (UGX)", "Total (UGX)", "Gross profit", "In stock today");

        UUID manager = UUID.randomUUID();
        String noProfit = perms(SALE_READ, ALL_SELLERS);
        assertThat(export(b, manager, noProfit, key, Map.of()))
                .contains("SX2-01", TWO + " (UGX)")
                .doesNotContain("Gross profit", "In stock today", "Stock at buying price");
        assertThat(downloadUrl(b.t(), owner, noProfit, file).getStatusCode().is4xxClientError())
                .isTrue();
        assertThat(ask(b.t(), manager, perms(CASH_READ), key, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
    }

    // ---- credit control
    // ----------------------------------------------------------------------------------------------

    @Test
    void creditControlKeepsToTheShopsTheCallerMayReadAndHasNoCost() throws Exception {
        Biz b = biz();
        UUID product = b.api().product("SX2-02", 600, 1000);
        for (UUID shop : List.of(b.t().headOffice(), b.t().secondBranch())) {
            b.api().stockUp(shop, product, "5");
            ResponseEntity<JsonNode> sold = b.api().sell(shop, "credit", product, "1");
            assertThat(sold.getStatusCode().is2xxSuccessful())
                    .as("%s", sold.getBody())
                    .isTrue();
        }
        String key = "retail.export.credit_control";
        UUID manager = UUID.randomUUID();
        String read = perms(SALE_READ);
        // What each buyer owes, each shop in its own column with a Total.
        assertThat(export(b, manager, read, key, Map.of()))
                .contains("Test Buyer 01", "What buyers owe by shop", HQ + " (UGX)", TWO + " (UGX)", "Total (UGX)");
        assertThat(data(
                        b,
                        manager,
                        read,
                        key,
                        params("branch_id", List.of(b.t().secondBranch().toString()))))
                .contains("Test Buyer 01")
                .doesNotContain(HQ, "What buyers owe by shop");
        assertThat(export(b, manager, read, key, params("sort", "age")))
                .contains("Owed (UGX)", "Over 90 days (UGX)", "Overdue sales", "Payments received")
                .doesNotContain("Cost of goods", "Gross profit");
        assertThat(ask(b.t(), manager, perms(CASH_READ), key, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        assertThat(ask(b.t(), manager, read, key, params("sort", "oldest"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);
    }

    // ---- closed shops, one shop, a hidden saved amount
    // -----------------------------------------------------------------

    /** A shop that sold for cash and on credit, then was closed; and a closed shop that never sold. */
    UUID[] closedShops(Biz b) {
        UUID closed = UUID.randomUUID();
        UUID empty = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO branches (id, tenant_id, code, name) VALUES (?, ?, 'CL3', 'Test Closed Shop')")
                .params(closed, b.t().tenantId())
                .update();
        TestDatabase.owner()
                .sql("INSERT INTO branches (id, tenant_id, code, name) VALUES (?, ?, 'CL4', 'Test Empty Closed')")
                .params(empty, b.t().tenantId())
                .update();
        UUID product = b.api().product("SX2-03", 600, 1000);
        b.api().stockUp(closed, product, "5");
        for (String method : List.of("cash", "credit")) {
            ResponseEntity<JsonNode> sold = b.api().sell(closed, method, product, "1");
            assertThat(sold.getStatusCode().is2xxSuccessful())
                    .as("%s", sold.getBody())
                    .isTrue();
        }
        TestDatabase.owner()
                .sql("UPDATE branches SET status = 'inactive', closed_at = now() WHERE id IN (?, ?)")
                .params(closed, empty)
                .update();
        return new UUID[] {closed, empty};
    }

    @Test
    void aClosedShopWithFiguresKeepsItsColumnAndTheColumnsAddUpToTheTotal() throws Exception {
        Biz b = biz();
        closedShops(b);
        UUID owner = UUID.randomUUID();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT);

        XlsxReader profit =
                workbook(b.t(), owner, full, made(b.t(), owner, full, "retail.export.profit", params("level", "year")));
        XlsxReader analysis =
                workbook(b.t(), owner, full, made(b.t(), owner, full, "retail.export.sales_analysis", Map.of()));
        XlsxReader credit =
                workbook(b.t(), owner, full, made(b.t(), owner, full, "retail.export.credit_control", Map.of()));
        // Each shops-as-columns sheet: the closed shop with figures has its column, the empty one has none, and its
        // Total
        // equals the main table's own total, read from the very sheet the screen's figures are in (a shop left out of
        // the
        // columns would make it short).
        List<Object[]> pairs = List.of(
                new Object[] {sheet(profit, "Net profit by shop"), named(profit, "Profit by year"), "Net profit (UGX)"},
                new Object[] {
                    sheet(profit, "Gross profit by shop"), named(profit, "Profit by year"), "Gross profit (UGX)"
                },
                new Object[] {sheet(analysis, "Item sales by shop"), named(analysis, "Sales by item"), "Sales (UGX)"},
                new Object[] {
                    sheet(analysis, "Category sales by shop"), named(analysis, "Sales by category"), "Sales (UGX)"
                },
                new Object[] {sheet(credit, "What buyers owe by shop"), named(credit, "What buyers owe"), "Owed (UGX)"
                });
        for (Object[] pair : pairs) {
            XlsxReader.Sheet byShop = (XlsxReader.Sheet) pair[0];
            XlsxReader.Sheet main = (XlsxReader.Sheet) pair[1];
            assertThat(addsUp(byShop))
                    .as(byShop.name())
                    .contains("Test Closed Shop (UGX)")
                    .doesNotContain("Test Empty Closed (UGX)");
            java.math.BigDecimal columnsTotal = totalRow(byShop, "Total (UGX)");
            java.math.BigDecimal mainTotal = totalRow(main, (String) pair[2]);
            assertThat(mainTotal.signum()).as("%s has a figure", main.name()).isNotZero();
            assertThat(columnsTotal.compareTo(mainTotal))
                    .as("%s Total %s against %s's %s", byShop.name(), columnsTotal, main.name(), mainTotal)
                    .isZero();
        }
    }

    /** The sheet named exactly {@code name}. */
    static XlsxReader.Sheet named(XlsxReader book, String name) {
        return book.sheets.stream()
                .filter(s -> s.name().equals(name))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no sheet " + name + " in "
                        + book.sheets.stream().map(XlsxReader.Sheet::name).toList()));
    }

    /** The figure under {@code heading} in the sheet's Total row. */
    static java.math.BigDecimal totalRow(XlsxReader.Sheet sheet, String heading) {
        String col = headings(sheet, heading).entrySet().stream()
                .filter(e -> heading.equals(e.getValue()))
                .findFirst()
                .orElseThrow()
                .getKey();
        for (Map<String, XlsxReader.Cell> row : sheet.rows()) {
            Map<String, String> byColumn = new java.util.HashMap<>();
            row.forEach((ref, c) -> byColumn.put(column(ref), c.value()));
            if ("Total".equals(byColumn.get("A")) && byColumn.get(col) != null) {
                return new java.math.BigDecimal(byColumn.get(col));
            }
        }
        throw new AssertionError("no Total row in " + sheet.name());
    }

    @Test
    void itemByShopOverOneShopHasNoTotalColumn() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT, STOCK_READ);
        XlsxReader book = workbook(
                b.t(),
                owner,
                full,
                made(
                        b.t(),
                        owner,
                        full,
                        "retail.export.item_by_shop",
                        params("branch_id", List.of(b.t().headOffice().toString()))));
        Map<String, String> heads = headings(sheet(book, "Sales"), "Item");
        assertThat(heads.values()).contains(HQ + " (UGX)").doesNotContain("Total (UGX)", TWO + " (UGX)");
    }

    @Test
    void aHiddenShopsSavedAmountIsBlankNeverNought() throws Exception {
        Biz b = biz();
        save(b, b.t().headOffice());
        save(b, b.t().secondBranch());
        // Profit read at the head office only: the second shop's saved amounts are not theirs to see.
        scopes = PROFIT + "=" + b.t().headOffice();
        UUID mixed = UUID.randomUUID();
        String full = perms(CASH_READ, TILL, PROFIT);
        XlsxReader book = workbook(
                b.t(), mixed, full, made(b.t(), mixed, full, "retail.export.savings", params("level", "branch")));
        XlsxReader.Sheet groups = sheet(book, "Savings by shop");
        Map<String, String> heads = headings(groups, "Saved (UGX)");
        String saved = heads.entrySet().stream()
                .filter(e -> e.getValue().equals("Saved (UGX)"))
                .findFirst()
                .orElseThrow()
                .getKey();
        Map<String, String> hq = null;
        Map<String, String> two = null;
        for (Map<String, XlsxReader.Cell> row : groups.rows()) {
            Map<String, String> byColumn = new java.util.HashMap<>();
            row.forEach((ref, c) -> byColumn.put(column(ref), c.value()));
            if (HQ.equals(byColumn.get("A"))) {
                hq = byColumn;
            } else if (TWO.equals(byColumn.get("A"))) {
                two = byColumn;
            }
        }
        assertThat(hq).as("the head office's row").isNotNull();
        assertThat(two).as("the second shop's row").isNotNull();
        assertThat(hq.get(saved))
                .as("the head office's saved amount")
                .isNotBlank()
                .isNotEqualTo("0");
        String hidden = two.get(saved);
        assertThat(hidden == null || hidden.isBlank())
                .as("the second shop's saved amount is blank: %s", hidden)
                .isTrue();
    }

    @Test
    void anOwnerWhoSeesEveryShopGetsNoBlankShopsNoteWhenOneShopSavedNothing() throws Exception {
        Biz b = biz();
        // Only the head office saved; the owner may see every shop's amounts, so nothing is hidden and nothing is said.
        save(b, b.t().headOffice());
        UUID owner = UUID.randomUUID();
        String full = perms(CASH_READ, TILL, PROFIT);
        assertThat(export(b, owner, full, "retail.export.savings", params("level", "month")))
                .contains("Saved (UGX)")
                .doesNotContain("The amounts cover only the shops");
    }

    @Test
    void stillOwingIsOneFileWhateverTheDaysOnScreen() {
        Biz b = biz();
        UUID clerk = UUID.randomUUID();
        String till = perms(CASH_READ, TILL);
        // The runner is off in this context, so the first request is still open when the second is asked.
        ResponseEntity<JsonNode> first = ask(
                b.t(),
                clerk,
                till,
                "retail.export.advances",
                params("open_only", "true", "from", "2026-01-01", "to", "2026-01-31"));
        ResponseEntity<JsonNode> second = ask(
                b.t(),
                clerk,
                till,
                "retail.export.advances",
                params("open_only", "true", "from", "2026-02-01", "to", "2026-02-28"));
        assertThat(first.getStatusCode().value()).as("%s", first.getBody()).isEqualTo(202);
        assertThat(second.getStatusCode().value()).as("%s", second.getBody()).isEqualTo(202);
        assertThat(second.getBody().get("id").asString())
                .isEqualTo(first.getBody().get("id").asString());
    }
}
