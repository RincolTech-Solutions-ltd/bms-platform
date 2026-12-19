package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.List;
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
        return XlsxReader.read(file.getBody()).sheets.stream()
                .filter(s -> parameters || !s.name().equals("Parameters"))
                .flatMap(s -> Stream.concat(
                        Stream.of(s.name()),
                        s.rows().stream().flatMap(r -> r.values().stream()).map(c -> String.valueOf(c.value()))))
                .collect(Collectors.joining(" | "));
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
    }

    // ---- withdrawals, advances, savings
    // ------------------------------------------------------------------------------

    @Test
    void withdrawalsAndAdvancesHaveShopsAsColumnsAndKeepToTheShopOnScreen() throws Exception {
        Biz b = biz();
        post(b, "/withdrawals", b.t().headOffice(), Map.of("amount_minor", 4_000, "purpose", "Test float HQ"));
        post(b, "/withdrawals", b.t().secondBranch(), Map.of("amount_minor", 3_000, "purpose", "Test float BR2"));
        UUID staff = b.cb().party("Test Staff 01", "staff");
        post(
                b,
                "/advances",
                b.t().headOffice(),
                Map.of("party_id", staff, "principal_minor", 2_000, "purpose", "Test lunch HQ"));
        post(
                b,
                "/advances",
                b.t().secondBranch(),
                Map.of("party_id", staff, "principal_minor", 1_000, "purpose", "Test lunch BR2"));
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
    }

    @Test
    void savingsCarryTheSavedAmountOnlyForThoseWhoMaySeeIt() throws Exception {
        Biz b = biz();
        String key = "retail.export.savings";
        UUID owner = UUID.randomUUID();
        String full = perms(CASH_READ, TILL, PROFIT);
        JsonNode withAmounts = made(b.t(), owner, full, key, params("level", "month"));
        assertThat(text(b.t(), owner, full, withAmounts)).contains("Saved (UGX)", "Sold that day (UGX)");

        UUID clerk = UUID.randomUUID();
        String till = perms(CASH_READ, TILL);
        assertThat(export(b, clerk, till, key, Map.of()))
                .contains("Sold that day (UGX)")
                .doesNotContain("Saved (UGX)");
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
                        "Net profit (UGX)", "Gross profit (UGX)", HQ + " (UGX)", TWO + " (UGX)", "Total (UGX)", "2026");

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
                                "2026-01-01",
                                "to",
                                "2026-12-31")))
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
                .contains("SX2-01", "Gross profit (UGX)", HQ + " (UGX)", TWO + " (UGX)", "Total (UGX)");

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
    }

    // ---- credit control
    // ----------------------------------------------------------------------------------------------

    @Test
    void creditControlKeepsToTheShopsTheCallerMayReadAndHasNoCost() throws Exception {
        Biz b = biz();
        String key = "retail.export.credit_control";
        UUID manager = UUID.randomUUID();
        String read = perms(SALE_READ);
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
}
