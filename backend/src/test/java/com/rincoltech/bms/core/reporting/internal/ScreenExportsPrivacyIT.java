package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.net.URI;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The four real Exports of a screen keep the rules the feature exists for (issue #1243, ADR-196; review of #1280): no profit
 * or buying price for someone who may not see it, their own sales only without {@code retail.sale.all_sellers}, a file
 * refused once the person's access is narrowed, the report runs' rate limit, exports kept out of the report centre's runs,
 * and the ready notice of a large or slow export. Money headings carry the currency, for example "Profit (UGX)". Every
 * business, person and figure is fabricated.
 *
 * <p>Same {@code @Import} and properties as {@link DataExportReadyIT}, so the application context is shared.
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
class ScreenExportsPrivacyIT extends ReportsItSupport {

    static final String SALES = "retail.export.sales";
    static final String CASH = "retail.export.cash_summary";
    static final String EXPENSES = "retail.export.expenses";
    static final String STOCK = "retail.export.stock";

    static final String SALE_READ = "retail.sale.read";
    static final String ALL_SELLERS = "retail.sale.all_sellers";
    static final String PROFIT = "retail.profit.read";
    static final String CASH_READ = "retail.cashbook.read";
    static final String TILL = "retail.till.close";
    static final String STOCK_READ = "retail.stock.read";

    /** A shop with one item sold twice by the test's admin, as fabricated as the rest. */
    record Shop(TestDatabase.Fixture t, RetailTestSupport api, UUID product, String saleNo) {}

    Shop shop() {
        TestDatabase.Fixture t = TestDatabase.tenant("sxp", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        UUID product = api.product("SXP-01", 600, 1000);
        api.stockUp(t.headOffice(), product, "10");
        ResponseEntity<JsonNode> sold = api.sell(t.headOffice(), "cash", product, "2");
        assertThat(sold.getStatusCode().is2xxSuccessful())
                .as("%s", sold.getBody())
                .isTrue();
        return new Shop(t, api, product, sold.getBody().get("sale_no").asString());
    }

    static String perms(String... p) {
        return String.join(",", p);
    }

    ResponseEntity<JsonNode> ask(
            TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> params) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("export_key", key);
        body.put("format", "xlsx");
        body.put("params", params);
        return http.exchange(
                "/api/v1/exports",
                HttpMethod.POST,
                new HttpEntity<>(body, headers(t, user, permissions)),
                JsonNode.class);
    }

    /** Asks, runs the queue and returns the ready export. */
    JsonNode made(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> params)
            throws InterruptedException {
        ResponseEntity<JsonNode> posted = ask(t, user, permissions, key, params);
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

    /** Every cell of the workbook, as text. */
    Set<String> cells(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) throws Exception {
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
                .flatMap(s -> s.rows().stream())
                .flatMap(r -> r.values().stream())
                .map(c -> String.valueOf(c.value()))
                .collect(Collectors.toSet());
    }

    // ---- sales ------------------------------------------------------------------------------------------------------

    @Test
    void salesProfitOnlyForThoseWhoMaySeeItAndOwnSalesOnlyWithoutAllSellers() throws Exception {
        Shop s = shop();
        UUID manager = UUID.randomUUID();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT);
        Set<String> all = cells(s.t(), manager, full, made(s.t(), manager, full, SALES, Map.of("level", "branch")));
        assertThat(all).contains("Profit (UGX)", s.saleNo());

        // No profit-read: no Profit column. No all_sellers: the person's own sales only, so not the admin's sale.
        UUID cashier = UUID.randomUUID();
        String narrow = perms(SALE_READ);
        Set<String> own = cells(s.t(), cashier, narrow, made(s.t(), cashier, narrow, SALES, Map.of("level", "branch")));
        assertThat(own).doesNotContain("Profit (UGX)", s.saleNo());

        // The salesperson level is refused to someone who sees their own sales only.
        assertThat(ask(s.t(), cashier, narrow, SALES, Map.of("level", "seller"))
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
    }

    @Test
    void aSalesFileIsRefusedOnceTheDownloaderLosesAllSellersOrProfit() throws Exception {
        Shop s = shop();
        UUID manager = UUID.randomUUID();
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT);
        JsonNode export = made(s.t(), manager, full, SALES, Map.of("level", "branch"));
        assertThat(downloadUrl(s.t(), manager, full, export).getStatusCode().value())
                .isEqualTo(200);

        // Cut to own sales: every colleague's sales are in the file, so it is theirs no longer.
        assertThat(downloadUrl(s.t(), manager, perms(SALE_READ, PROFIT), export)
                        .getStatusCode()
                        .is4xxClientError())
                .as("refused without all_sellers")
                .isTrue();
        // Profit taken away: the file carries profit, so it is refused too.
        assertThat(downloadUrl(s.t(), manager, perms(SALE_READ, ALL_SELLERS), export)
                        .getStatusCode()
                        .is4xxClientError())
                .as("refused without profit-read")
                .isTrue();
    }

    // ---- cash summary -----------------------------------------------------------------------------------------------

    @Test
    void cashSummaryProfitOnlyWithProfitReadAndTheTillAndRefusedOnceTheTillIsTaken() throws Exception {
        Shop s = shop();
        UUID owner = UUID.randomUUID();
        String full = perms(CASH_READ, TILL, PROFIT);
        JsonNode withProfit = made(s.t(), owner, full, CASH, Map.of("level", "branch"));
        assertThat(cells(s.t(), owner, full, withProfit)).contains("Profit for the day (UGX)");

        UUID clerk = UUID.randomUUID();
        String narrow = perms(CASH_READ, TILL);
        assertThat(cells(s.t(), clerk, narrow, made(s.t(), clerk, narrow, CASH, Map.of("level", "branch"))))
                .doesNotContain("Profit for the day (UGX)", "Closing cash (UGX)");

        // Without the till the screen is not theirs, and neither is its Export.
        assertThat(ask(s.t(), clerk, perms(CASH_READ), CASH, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        // A file with profit is refused once profit-read, or the till, is taken away.
        assertThat(downloadUrl(s.t(), owner, narrow, withProfit).getStatusCode().is4xxClientError())
                .isTrue();
        assertThat(downloadUrl(s.t(), owner, perms(CASH_READ, PROFIT), withProfit)
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
    }

    // ---- expenses ---------------------------------------------------------------------------------------------------

    @Test
    void expensesNeedTheTillAndAreRefusedOnceItIsTaken() throws Exception {
        Shop s = shop();
        CashbookTestSupport cb = new CashbookTestSupport(http, s.t());
        UUID[] rent = cb.categoryWithItem("Test Premises", "Test Rent", false);
        assertThat(cb.expense(s.t().headOffice(), rent[0], rent[1], 2_500, null)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        UUID clerk = UUID.randomUUID();
        String till = perms(CASH_READ, TILL);
        JsonNode export = made(s.t(), clerk, till, EXPENSES, Map.of("level", "category"));
        assertThat(cells(s.t(), clerk, till, export)).contains("Test Premises", "Test Rent");

        assertThat(ask(s.t(), clerk, perms(CASH_READ), EXPENSES, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        assertThat(downloadUrl(s.t(), clerk, perms(CASH_READ), export)
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
    }

    // ---- stock ------------------------------------------------------------------------------------------------------

    @Test
    void stockValuesOnlyForThoseWhoMaySeeCostAndRefusedOnceCostIsTaken() throws Exception {
        Shop s = shop();
        UUID owner = UUID.randomUUID();
        String full = perms(STOCK_READ, PROFIT);
        JsonNode withCost = made(s.t(), owner, full, STOCK, Map.of("level", "branch"));
        assertThat(cells(s.t(), owner, full, withCost)).contains("Value at buying price (UGX)", "SXP-01");

        UUID clerk = UUID.randomUUID();
        String narrow = perms(STOCK_READ);
        assertThat(cells(s.t(), clerk, narrow, made(s.t(), clerk, narrow, STOCK, Map.of("level", "branch"))))
                .contains("SXP-01")
                .doesNotContain("Value at buying price (UGX)", "Value at selling price (UGX)");

        assertThat(downloadUrl(s.t(), owner, narrow, withCost).getStatusCode().is4xxClientError())
                .isTrue();
    }

    /** Issue #1652, ADR-247: buying prices without profit give the value at cost and never the value at the selling price. */
    @Test
    void stockWithBuyingPricesAndNoProfitHasTheValueAtCostAlone() throws Exception {
        Shop s = shop();
        UUID owner = UUID.randomUUID();
        String full = perms(STOCK_READ, PROFIT);
        String costs = perms(STOCK_READ, "retail.sale.create", "retail.cost.read");
        UUID person = UUID.randomUUID();
        JsonNode paid = made(s.t(), person, costs, STOCK, Map.of("level", "branch"));
        assertThat(cells(s.t(), person, costs, paid))
                .contains("Value at buying price (UGX)", "SXP-01")
                .doesNotContain("Value at selling price (UGX)");
        // Without the role, or for someone who sees no selling prices: refused, and a file of their own has no cost.
        String seller = perms(STOCK_READ, "retail.sale.create");
        String keeper = perms(STOCK_READ, "retail.cost.read");
        for (String less : java.util.List.of(seller, keeper)) {
            assertThat(downloadUrl(s.t(), person, less, paid).getStatusCode().is4xxClientError())
                    .as(less)
                    .isTrue();
            UUID other = UUID.randomUUID();
            assertThat(cells(s.t(), other, less, made(s.t(), other, less, STOCK, Map.of("level", "branch"))))
                    .as(less)
                    .doesNotContain("Value at buying price (UGX)", "Value at selling price (UGX)");
        }
        // The owner's file, with the value at the selling price, is not theirs to fetch.
        JsonNode both = made(s.t(), owner, full, STOCK, Map.of("level", "branch"));
        assertThat(downloadUrl(s.t(), owner, costs, both).getStatusCode().is4xxClientError())
                .isTrue();
    }

    // ---- the report runs' rules -------------------------------------------------------------------------------------

    @Test
    void exportsCountTowardsTheReportRunsRateLimit() {
        Shop s = shop();
        UUID user = UUID.randomUUID();
        String p = perms(SALE_READ, ALL_SELLERS);
        // Different days each time, so no request is answered with an identical open run.
        for (int i = 1; i <= RunService.RATE_PER_MINUTE; i++) {
            String from = String.format("2026-09-%02d", i);
            ResponseEntity<JsonNode> r = ask(s.t(), user, p, SALES, Map.of("from", from, "to", "2026-09-30"));
            assertThat(r.getStatusCode().value())
                    .as("request %d: %s", i, r.getBody())
                    .isEqualTo(202);
        }
        ResponseEntity<JsonNode> limited = ask(s.t(), user, p, SALES, Map.of("from", "2026-08-01", "to", "2026-09-30"));
        assertThat(limited.getStatusCode().value()).isEqualTo(429);
        assertThat(limited.getBody().get("code").asString()).isEqualTo("rate_limited");
    }

    @Test
    void exportRunsAreNotTheReportCentresToListReadOrCancel() throws Exception {
        Shop s = shop();
        enable(s.t());
        UUID user = UUID.randomUUID();
        String p = perms(SALE_READ, ALL_SELLERS);
        ResponseEntity<JsonNode> queued = ask(s.t(), user, p, SALES, Map.of());
        assertThat(queued.getStatusCode().value()).as("%s", queued.getBody()).isEqualTo(202);
        String id = queued.getBody().get("id").asString();

        JsonNode list =
                call(HttpMethod.GET, "/api/v1/report-runs", s.t(), user, p).getBody();
        List<String> ids = new java.util.ArrayList<>();
        list.forEach(r -> ids.add(r.get("id").asString()));
        assertThat(ids).doesNotContain(id);
        assertThat(call(HttpMethod.GET, "/api/v1/report-runs/" + id, s.t(), user, p)
                        .getStatusCode()
                        .value())
                .isEqualTo(404);
        assertThat(call(HttpMethod.POST, "/api/v1/report-runs/" + id + "/cancel", s.t(), user, p)
                        .getStatusCode()
                        .value())
                .isEqualTo(404);
        // The export's own route still reads it.
        assertThat(call(HttpMethod.GET, "/api/v1/exports/" + id, s.t(), user, p)
                        .getStatusCode()
                        .value())
                .isEqualTo(200);
    }

    // ---- the ready notice -------------------------------------------------------------------------------------------

    @Test
    void anExportOfTheRowLimitOrMoreIsLarge() {
        // The rule the runner asks (ADR-196 decision 6), at its configured limits: 5,000 rows or 20 seconds.
        java.time.Instant asked = TestReports.START;
        assertThat(limits.notifies(asked, asked.plusSeconds(1), 5_000)).isTrue();
        assertThat(limits.notifies(asked, asked.plusSeconds(1), 4_999)).isFalse();
        assertThat(limits.notifies(asked, asked.plus(Duration.ofSeconds(20)), 1))
                .isTrue();
    }

    @Test
    void aSlowExportTellsItsRequesterAloneWhenReadyAndTheRunStillEndsReady() throws Exception {
        Shop s = shop();
        UUID owner = DataExportIT.owner(s.t());
        UUID colleague = DataExportReadyIT.admin(s.t());
        DataExportReadyIT.device(s.t(), owner);
        DataExportReadyIT.device(s.t(), colleague);
        String p = perms(SALE_READ, ALL_SELLERS);
        ResponseEntity<JsonNode> posted = ask(s.t(), owner, p, SALES, Map.of("level", "branch"));
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        String id = posted.getBody().get("id").asString();

        // The runner takes it up 30 seconds after it was asked: past the 20 second wait, so it is announced.
        clock.set(TestReports.START.plusSeconds(30));
        drain();
        JsonNode done =
                call(HttpMethod.GET, "/api/v1/exports/" + id, s.t(), owner, p).getBody();
        assertThat(done.get("status").asString()).as("%s", done).isEqualTo("ready");

        List<Map<String, Object>> told =
                TestDatabase.owner().sql("""
                    SELECT recipient, params::text AS params FROM notification_outbox
                     WHERE tenant_id = ? AND channel = 'push' AND template_key = 'core.export_ready'
                    """).params(s.t().tenantId()).query().listOfRows();
        assertThat(told).hasSize(1);
        assertThat(String.valueOf(told.getFirst().get("recipient"))).contains(owner.toString());
        // The notice names the report and opens the screen it was asked from.
        assertThat(String.valueOf(told.getFirst().get("params"))).contains("Sales", "/staff/retail/sales?export=" + id);
    }
}
