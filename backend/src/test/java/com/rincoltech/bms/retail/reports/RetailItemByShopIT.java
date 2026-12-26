package com.rincoltech.bms.retail.reports;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * The item by shop matrix (issue #1275, ADR-197): shops as columns and a total, worked by hand. Fabricated data, all of it
 * today. ITB-1 costs 100 and sells at 150, ITB-2 costs 200 and sells at 300.
 *
 * <p>Head office: 10 ITB-1 delivered (1,000) and 4 more delivered and voided; 3 sold (450, cost 300); 1 damaged (100), and 1
 * used and then undone. Stock left: 6, at cost 600, at price 900. Gross profit 150; after damage 450 - 300 - 100 = 50.
 *
 * <p>Branch two: 6 ITB-1 delivered (600); 1 sold (150, cost 100); 5 left (500, 750); profit 50. 5 ITB-2 counted in (a count,
 * not a delivery); 2 sold (600, cost 400); 3 left (600, 900); profit 200.
 *
 * <p>Items: ITB-1 sold 4 for 600, 16 delivered for 1,600, 1 spoilt for 100, profit 100, 11 left (1,100, 1,650); ITB-2 sold 2
 * for 600, profit 200, 3 left (600, 900). Both sold 600, so ITB-1 leads on its larger stock at cost. Every shop: 6 sold for
 * 1,200, 1,600 delivered, 100 spoilt, profit 300, 14 left (1,700, 2,550).
 */
class RetailItemByShopIT extends IntegrationTest {

    static final String PATH = "/reports/item-by-shop";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID p1;
    UUID p2;
    LocalDate today;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-ibs", false, true);
        api = new RetailTestSupport(http, t);
        today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        p1 = api.product("ITB-1", 100, 150);
        p2 = api.product("ITB-2", 200, 300);
        restock(t.headOffice(), p1, "10");
        UUID voided = restock(t.headOffice(), p1, "4");
        ResponseEntity<JsonNode> v = api.postKeyed(
                "/purchases/" + voided + "/void",
                Map.of("reason", "Typed the wrong delivery"),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(v.getStatusCode()).as("%s", v.getBody()).isEqualTo(HttpStatus.OK);
        restock(t.secondBranch(), p1, "6");
        api.stockUp(t.secondBranch(), p2, "5");
        sell(t.headOffice(), p1, "3");
        sell(t.secondBranch(), p1, "1");
        sell(t.secondBranch(), p2, "2");
        usage(t.headOffice(), "damaged", p1, "1");
        UUID undone = usage(t.headOffice(), "used", p1, "1");
        ResponseEntity<JsonNode> u = api.call(
                HttpMethod.POST, "/usage/" + undone + "/undo", Map.of("reason", "Entered twice"), ADMIN, "*", Map.of());
        assertThat(u.getStatusCode()).as("%s", u.getBody()).isEqualTo(HttpStatus.OK);
    }

    UUID restock(UUID branch, UUID product, String qty) {
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", product);
        line.put("cost_minor", 100);
        line.put("qty_by_branch", List.of(Map.of("branch_id", branch, "qty", qty)));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("purchased_on", today.toString());
        body.put("payment_method", "cash");
        body.put("lines", List.of(line));
        ResponseEntity<JsonNode> r =
                api.postKeyed("/purchases", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    void sell(UUID branch, UUID product, String qty) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", branch);
        body.put("sale_date", today.toString());
        body.put("payment_method", "cash");
        body.put("lines", List.of(Map.of("product_id", product, "qty", qty)));
        ResponseEntity<JsonNode> r =
                api.postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
    }

    UUID usage(UUID branch, String kind, UUID product, String qty) {
        ResponseEntity<JsonNode> r = api.postKeyed(
                "/usage",
                RetailDamageShareIT.usageBody(branch, kind, Map.of("product_id", product, "qty", qty)),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    JsonNode report(String query, String permissions, String branch) {
        ResponseEntity<JsonNode> r = api.call(HttpMethod.GET, PATH + query, null, permissions, branch, Map.of());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    String todayOnly() {
        return "?from=" + today + "&to=" + today;
    }

    /** The column of a shop: its place in branches, which every row's shops follow. */
    static int column(JsonNode report, UUID branch) {
        JsonNode branches = report.get("branches");
        for (int i = 0; i < branches.size(); i++) {
            if (branches.get(i).get("id").asString().equals(branch.toString())) {
                return i;
            }
        }
        throw new AssertionError("no column for " + branch);
    }

    static JsonNode item(JsonNode report, String code) {
        for (JsonNode row : report.get("by_product_branch")) {
            if (row.get("code").asString().equals(code)) {
                return row;
            }
        }
        throw new AssertionError("no row " + code);
    }

    @Test
    void everyShopIsAColumnWithATotalLast() {
        JsonNode r = report(todayOnly(), ADMIN, "*");
        assertThat(r.get("profit_visible").asBoolean()).isTrue();
        assertThat(r.get("stock_visible").asBoolean()).isTrue();
        assertThat(r.get("items_total").asInt()).isEqualTo(2);
        int hq = column(r, t.headOffice());
        int two = column(r, t.secondBranch());
        int shops = r.get("branches").size();
        assertThat(r.get("shop_totals")).hasSize(shops);
        // Largest sales first; a tie goes to the larger stock at cost.
        assertThat(r.get("by_product_branch").get(0).get("code").asString()).isEqualTo("ITB-1");
        assertThat(r.get("by_product_branch").get(1).get("code").asString()).isEqualTo("ITB-2");
        for (JsonNode row : r.get("by_product_branch")) {
            assertThat(row.get("shops")).hasSize(shops);
            assertThat(row.get("total").has("branch_id")).isFalse();
        }

        JsonNode a = item(r, "ITB-1");
        JsonNode atHq = a.get("shops").get(hq);
        assertThat(atHq.get("branch_id").asString()).isEqualTo(t.headOffice().toString());
        assertThat(atHq.get("qty_sold").asString()).isEqualTo("3.000");
        assertThat(atHq.get("sales_minor").asLong()).isEqualTo(450);
        // The voided delivery is not a purchase.
        assertThat(atHq.get("qty_purchased").asString()).isEqualTo("10.000");
        assertThat(atHq.get("purchases_minor").asLong()).isEqualTo(1_000);
        // The undone entry counts nowhere.
        assertThat(atHq.get("qty_used_or_spoilt").asString()).isEqualTo("1.000");
        assertThat(atHq.get("used_or_spoilt_cost_minor").asLong()).isEqualTo(100);
        assertThat(atHq.get("gross_profit_minor").asLong()).isEqualTo(150);
        assertThat(atHq.get("profit_after_damage_minor").asLong()).isEqualTo(50);
        // Bad debts and expenses belong to a shop, not an item: an item cell has no net profit.
        assertThat(atHq.has("net_profit_minor")).isFalse();
        assertThat(atHq.has("expenses_minor")).isFalse();
        assertThat(atHq.get("qty_in_stock").asString()).isEqualTo("6.000");
        assertThat(atHq.get("stock_at_cost_minor").asLong()).isEqualTo(600);
        assertThat(atHq.get("stock_at_price_minor").asLong()).isEqualTo(900);
        JsonNode atTwo = a.get("shops").get(two);
        assertThat(atTwo.get("sales_minor").asLong()).isEqualTo(150);
        assertThat(atTwo.get("profit_after_damage_minor").asLong()).isEqualTo(50);
        assertThat(atTwo.get("qty_in_stock").asString()).isEqualTo("5.000");
        JsonNode aTotal = a.get("total");
        assertThat(aTotal.get("qty_sold").asString()).isEqualTo("4.000");
        assertThat(aTotal.get("sales_minor").asLong()).isEqualTo(600);
        assertThat(aTotal.get("qty_purchased").asString()).isEqualTo("16.000");
        assertThat(aTotal.get("purchases_minor").asLong()).isEqualTo(1_600);
        assertThat(aTotal.get("used_or_spoilt_cost_minor").asLong()).isEqualTo(100);
        assertThat(aTotal.get("gross_profit_minor").asLong()).isEqualTo(200);
        assertThat(aTotal.get("profit_after_damage_minor").asLong()).isEqualTo(100);
        assertThat(aTotal.get("qty_in_stock").asString()).isEqualTo("11.000");
        assertThat(aTotal.get("stock_at_cost_minor").asLong()).isEqualTo(1_100);
        assertThat(aTotal.get("stock_at_price_minor").asLong()).isEqualTo(1_650);

        // A shop with nothing of an item still has its cell, all zeros.
        JsonNode b = item(r, "ITB-2");
        JsonNode bAtHq = b.get("shops").get(hq);
        assertThat(bAtHq.get("sales_minor").asLong()).isZero();
        assertThat(bAtHq.get("qty_in_stock").asString()).isEqualTo("0.000");
        assertThat(bAtHq.get("profit_after_damage_minor").asLong()).isZero();
        JsonNode bAtTwo = b.get("shops").get(two);
        // A count is not a delivery.
        assertThat(bAtTwo.get("qty_purchased").asString()).isEqualTo("0.000");
        assertThat(bAtTwo.get("sales_minor").asLong()).isEqualTo(600);
        assertThat(bAtTwo.get("profit_after_damage_minor").asLong()).isEqualTo(200);
        assertThat(bAtTwo.get("stock_at_cost_minor").asLong()).isEqualTo(600);
        assertThat(bAtTwo.get("stock_at_price_minor").asLong()).isEqualTo(900);

        // The shops' totals and the grand total.
        JsonNode hqTotal = r.get("shop_totals").get(hq);
        assertThat(hqTotal.get("sales_minor").asLong()).isEqualTo(450);
        assertThat(hqTotal.get("profit_after_damage_minor").asLong()).isEqualTo(50);
        // No bad debts or expenses here, so the shop's net profit is its profit after damage.
        assertThat(hqTotal.get("bad_debts_minor").asLong()).isZero();
        assertThat(hqTotal.get("expenses_minor").asLong()).isZero();
        assertThat(hqTotal.get("net_profit_minor").asLong()).isEqualTo(50);
        assertThat(hqTotal.get("stock_at_cost_minor").asLong()).isEqualTo(600);
        JsonNode twoTotal = r.get("shop_totals").get(two);
        // Pieces, kilograms and litres do not add up: a total over every item carries money only.
        for (String key : List.of("qty_sold", "qty_purchased", "qty_used_or_spoilt", "qty_in_stock")) {
            assertThat(twoTotal.has(key)).as(key).isFalse();
            assertThat(r.get("total").has(key)).as(key).isFalse();
        }
        assertThat(twoTotal.get("sales_minor").asLong()).isEqualTo(750);
        assertThat(twoTotal.get("purchases_minor").asLong()).isEqualTo(600);
        assertThat(twoTotal.get("profit_after_damage_minor").asLong()).isEqualTo(250);
        assertThat(twoTotal.get("stock_at_price_minor").asLong()).isEqualTo(1_650);
        JsonNode total = r.get("total");
        assertThat(total.get("sales_minor").asLong()).isEqualTo(1_200);
        assertThat(total.get("purchases_minor").asLong()).isEqualTo(1_600);
        assertThat(total.get("used_or_spoilt_cost_minor").asLong()).isEqualTo(100);
        assertThat(total.get("gross_profit_minor").asLong()).isEqualTo(400);
        assertThat(total.get("profit_after_damage_minor").asLong()).isEqualTo(300);
        assertThat(total.get("net_profit_minor").asLong()).isEqualTo(300);
        assertThat(total.get("stock_at_cost_minor").asLong()).isEqualTo(1_700);
        assertThat(total.get("stock_at_price_minor").asLong()).isEqualTo(2_550);
    }

    @Test
    void theRowLimitCutsTheItemsNotTheTotals() {
        JsonNode r = report(todayOnly() + "&top=1", ADMIN, "*");
        assertThat(r.get("top").asInt()).isEqualTo(1);
        assertThat(r.get("items_total").asInt()).isEqualTo(2);
        assertThat(r.get("by_product_branch")).hasSize(1);
        assertThat(r.get("total").get("sales_minor").asLong()).isEqualTo(1_200);
        assertThat(r.get("shop_totals")
                        .get(column(r, t.secondBranch()))
                        .get("sales_minor")
                        .asLong())
                .isEqualTo(750);
    }

    @Test
    void aPeriodBeforeTheFiguresStillShowsTodaysStock() {
        JsonNode r = report("?from=" + today.minusDays(40) + "&to=" + today.minusDays(10), ADMIN, "*");
        assertThat(r.get("total").get("sales_minor").asLong()).isZero();
        assertThat(r.get("total").get("purchases_minor").asLong()).isZero();
        assertThat(r.get("total").get("used_or_spoilt_cost_minor").asLong()).isZero();
        assertThat(r.get("total").get("stock_at_cost_minor").asLong()).isEqualTo(1_700);
        assertThat(item(r, "ITB-1").get("total").get("qty_in_stock").asString()).isEqualTo("11.000");
        assertThat(r.get("items_total").asInt()).isEqualTo(2);
    }

    @Test
    void oneShopIsOneColumn() {
        JsonNode r = report(todayOnly(), ADMIN, t.secondBranch().toString());
        assertThat(r.get("branches")).hasSize(1);
        assertThat(r.get("branches").get(0).get("id").asString())
                .isEqualTo(t.secondBranch().toString());
        assertThat(r.get("total").get("sales_minor").asLong()).isEqualTo(750);
        assertThat(item(r, "ITB-1").get("shops")).hasSize(1);
    }

    @Test
    void withoutProfitOrStockTheirFiguresAreLeftOut() {
        JsonNode r = report(todayOnly(), "retail.sale.read,retail.sale.all_sellers", "*");
        assertThat(r.get("profit_visible").asBoolean()).isFalse();
        assertThat(r.get("stock_visible").asBoolean()).isFalse();
        assertThat(r.get("total").get("sales_minor").asLong()).isEqualTo(1_200);
        assertThat(item(r, "ITB-1").get("total").get("qty_sold").asString()).isEqualTo("4.000");
        // What was delivered and what was used or spoilt are restock and damage figures: profit readers only (ADR-127).
        for (String key : List.of(
                "qty_purchased",
                "qty_used_or_spoilt",
                "purchases_minor",
                "used_or_spoilt_cost_minor",
                "gross_profit_minor",
                "profit_after_damage_minor",
                "bad_debts_minor",
                "expenses_minor",
                "net_profit_minor",
                "qty_in_stock",
                "stock_at_cost_minor",
                "stock_at_price_minor")) {
            assertThat(AnalyticsData.hasKey(r, key)).as(key).isFalse();
        }
        assertThat(AnalyticsData.figures(r)).doesNotContain("1600", "1700", "2550", "300");

        // Stock read without profit: the quantities on hand and no value.
        JsonNode stock = report(todayOnly(), "retail.sale.read,retail.sale.all_sellers,retail.stock.read", "*");
        assertThat(stock.get("stock_visible").asBoolean()).isTrue();
        assertThat(item(stock, "ITB-1").get("total").get("qty_in_stock").asString())
                .isEqualTo("11.000");
        assertThat(AnalyticsData.hasKey(stock, "stock_at_cost_minor")).isFalse();
        assertThat(AnalyticsData.hasKey(stock, "qty_purchased")).isFalse();
        assertThat(AnalyticsData.hasKey(stock, "qty_used_or_spoilt")).isFalse();
    }

    @Test
    void costNeverOrdersTheRowsOfSomeoneWhoMayNotSeeIt() {
        // Two items with the same sales, above the others: the one first by code holds less stock, and less at cost.
        UUID small = api.product("ITA-1", 100, 1_000);
        UUID large = api.product("ITA-2", 100, 1_000);
        api.stockUp(t.headOffice(), small, "2");
        api.stockUp(t.headOffice(), large, "9");
        sell(t.headOffice(), small, "1");
        sell(t.headOffice(), large, "1");
        String top1 = todayOnly() + "&top=1";
        // A reader of costs and stock: the larger stock at cost. Of stock only: the larger quantity. Of sales only: by
        // code.
        assertThat(first(report(top1, ADMIN, "*"))).isEqualTo("ITA-2");
        assertThat(first(report(top1, "retail.sale.read,retail.sale.all_sellers,retail.stock.read", "*")))
                .isEqualTo("ITA-2");
        assertThat(first(report(top1, "retail.sale.read,retail.sale.all_sellers", "*")))
                .isEqualTo("ITA-1");
    }

    @Test
    void anItemWithoutSalesShowsOnlyToWhoMaySeeWhyItIsThere() {
        // Before the figures the items are there only by their stock: none for a sale-only reader, and none counted.
        String before = "?from=" + today.minusDays(40) + "&to=" + today.minusDays(10) + "&top=1";
        JsonNode sales = report(before, "retail.sale.read,retail.sale.all_sellers", "*");
        assertThat(sales.get("by_product_branch")).isEmpty();
        assertThat(sales.get("items_total").asInt()).isZero();
        JsonNode stock = report(before, "retail.sale.read,retail.sale.all_sellers,retail.stock.read", "*");
        assertThat(stock.get("items_total").asInt()).isEqualTo(2);
        assertThat(first(stock)).isEqualTo("ITB-1");
    }

    static String first(JsonNode report) {
        return report.get("by_product_branch").get(0).get("code").asString();
    }

    @Test
    void aSellerIsRefusedAndTheRangeIsBounded() {
        long audit = AnalyticsData.auditRows();
        ResponseEntity<JsonNode> denied = api.get(PATH, SALES);
        assertThat(denied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(AnalyticsData.figures(denied.getBody())).doesNotContain("1200", "1600", "2550");
        assertThat(api.get(PATH, "retail.profit.read").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(AnalyticsData.auditRows()).isEqualTo(audit);
        assertThat(api.get(PATH + "?from=" + today.minusDays(366) + "&to=" + today, ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void anotherBusinessSeesNoneOfTheseFigures() {
        TestDatabase.Fixture other = TestDatabase.tenant("retail-ibs2", false, true);
        RetailTestSupport otherApi = new RetailTestSupport(http, other);
        ResponseEntity<JsonNode> theirs = otherApi.call(HttpMethod.GET, PATH + todayOnly(), null, ADMIN, "*", Map.of());
        assertThat(theirs.getStatusCode()).as("%s", theirs.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode body = theirs.getBody();
        assertThat(body.get("by_product_branch")).isEmpty();
        assertThat(body.get("items_total").asInt()).isZero();
        assertThat(body.get("total").get("sales_minor").asLong()).isZero();
        assertThat(body.get("total").get("purchases_minor").asLong()).isZero();
        assertThat(body.get("total").get("stock_at_cost_minor").asLong()).isZero();
        assertThat(body.toString())
                .doesNotContain("ITB-")
                .doesNotContain(t.headOffice().toString())
                .doesNotContain(t.secondBranch().toString());
        // Naming this business's shop from the other one reads nothing of it.
        ResponseEntity<JsonNode> asked = otherApi.call(
                HttpMethod.GET, PATH + todayOnly() + "&branch_id=" + t.headOffice(), null, ADMIN, "*", Map.of());
        assertThat(asked.getBody().toString()).doesNotContain("ITB-");
        assertThat(AnalyticsData.figures(asked.getBody())).doesNotContain("1200", "1600", "2550");
    }

    /** Issue #1582, ADR-041 amendment: branch two closed holding 5 ITB-1 and 3 ITB-2. Its sales stay, its stock does not. */
    @Test
    void aClosedShopKeepsItsSalesAndItsStockIsLeftOut() {
        RetailTestSupport.closeShop(t.secondBranch());
        JsonNode r = report(todayOnly(), ADMIN, "*");
        JsonNode one = item(r, "ITB-1").get("total");
        assertThat(one.get("sales_minor").asLong()).isEqualTo(600);
        assertThat(one.get("qty_in_stock").asString()).isEqualTo("6.000");
        assertThat(item(r, "ITB-2").get("total").get("qty_in_stock").asString()).isEqualTo("0.000");
        assertThat(r.get("total").get("sales_minor").asLong()).isEqualTo(1_200);
        assertThat(r.get("total").get("stock_at_cost_minor").asLong()).isEqualTo(600);
        assertThat(r.get("total").get("stock_at_price_minor").asLong()).isEqualTo(900);
        JsonNode two = r.get("shop_totals").get(column(r, t.secondBranch()));
        assertThat(two.get("sales_minor").asLong()).isEqualTo(750);
        assertThat(two.get("stock_at_cost_minor").asLong()).isZero();
    }
}
