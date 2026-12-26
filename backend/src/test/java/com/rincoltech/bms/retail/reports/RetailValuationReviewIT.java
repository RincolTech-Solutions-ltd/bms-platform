package com.rincoltech.bms.retail.reports;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Valuation cases from the adversarial review (#68): business dates (F4) and branches that hold no
 * stock but whose inventory account is not zero (F3). Figures fabricated and worked in comments.
 */
class RetailValuationReviewIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID c;
    LocalDate today;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-val", false, true);
        api = new RetailTestSupport(http, t);
        c = api.product("VAL-C", 100, 200);
        today = LocalDate.now(ZoneId.of("Africa/Kampala"));
    }

    /**
     * F4: a restock of 10 at 100 dated three days ago and a sale of 3 dated yesterday. Two days ago
     * the branch held 10 worth 1,000 at cost, and so did the inventory account; yesterday 7 and 700.
     * Four days ago it held nothing. The quantity follows the business date, as the journals do, so
     * the revaluation difference stays zero.
     */
    @Test
    void asOfFollowsTheBusinessDateOfEachMovement() {
        restock(c, t.headOffice(), "10", 100, today.minusDays(3));
        Map<String, Object> sale = new LinkedHashMap<>();
        sale.put("branch_id", t.headOffice());
        sale.put("payment_method", "cash");
        sale.put("sale_date", today.minusDays(1).toString());
        sale.put("lines", List.of(Map.of("product_id", c, "qty", "3")));
        assertThat(api.postKeyed("/sales", sale, ADMIN, "*", UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);

        JsonNode twoDaysAgo = valuation("?as_of=" + today.minusDays(2));
        assertThat(twoDaysAgo.get("rows")).hasSize(1);
        assertThat(twoDaysAgo.get("rows").get(0).get("qty").asString()).isEqualTo("10.000");
        JsonNode branch = twoDaysAgo.get("branches").get(0);
        assertThat(branch.get("value_at_cost_minor").asLong()).isEqualTo(1_000);
        assertThat(branch.get("inventory_account_minor").asLong()).isEqualTo(1_000);
        assertThat(branch.get("revaluation_difference_minor").asLong()).isZero();

        JsonNode yesterday = valuation("?as_of=" + today.minusDays(1));
        assertThat(yesterday.get("rows").get(0).get("qty").asString()).isEqualTo("7.000");
        assertThat(yesterday
                        .get("branches")
                        .get(0)
                        .get("revaluation_difference_minor")
                        .asLong())
                .isZero();

        JsonNode before = valuation("?as_of=" + today.minusDays(4));
        assertThat(before.get("rows")).isEmpty();
        assertThat(before.get("branches")).isEmpty();
    }

    /**
     * F3: restock 10 at 100 at each branch (inventory 1,000 each), carry the stock at 50 (a manual cost edit did this
     * before ADR-079; now only a valuation that drifted from the ledger, as imported history can, does) and sell all
     * 10 at head office (cost relieved at 500). Head office holds nothing but its inventory account
     * still holds 500, so it is reported with value 0 and difference -500. A caller filtered to
     * branch two sees only branch two.
     */
    @Test
    void aBranchWithNoStockButAnInventoryBalanceIsReported() {
        restock(c, t.headOffice(), "10", 100, today);
        restock(c, t.secondBranch(), "10", 100, today);
        TestDatabase.owner()
                .sql("UPDATE retail_stock_balances SET avg_cost_minor = 50 WHERE tenant_id = ? AND product_id = ?")
                .params(t.tenantId(), c)
                .update();
        assertThat(api.sell(t.headOffice(), "cash", c, "10").getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode all = valuation("");
        Map<String, JsonNode> branches = new LinkedHashMap<>();
        all.get("branches").forEach(b -> branches.put(b.get("branch_id").asString(), b));
        JsonNode hq = branches.get(t.headOffice().toString());
        assertThat(hq).as("%s", all).isNotNull();
        assertThat(hq.get("expected_sales_minor").asLong()).isZero();
        assertThat(hq.get("value_at_cost_minor").asLong()).isZero();
        assertThat(hq.get("inventory_account_minor").asLong()).isEqualTo(500);
        assertThat(hq.get("revaluation_difference_minor").asLong()).isEqualTo(-500);
        JsonNode two = branches.get(t.secondBranch().toString());
        assertThat(two.get("value_at_cost_minor").asLong()).isEqualTo(500);
        assertThat(two.get("inventory_account_minor").asLong()).isEqualTo(1_000);
        assertThat(two.get("revaluation_difference_minor").asLong()).isEqualTo(-500);

        JsonNode scoped = api.call(
                        org.springframework.http.HttpMethod.GET,
                        "/reports/valuation",
                        null,
                        ADMIN,
                        t.secondBranch().toString(),
                        Map.of())
                .getBody();
        assertThat(scoped.get("branches")).hasSize(1);
        assertThat(scoped.get("branches").get(0).get("branch_id").asString())
                .isEqualTo(t.secondBranch().toString());
    }

    /**
     * Issue #1582, ADR-041 amendment of 2026-12-26: a closed branch is left out of the stock totals unless asked for. The head
     * office holds 5 bought at 100 (500 at cost, 1,000 at 200). Branch two bought 10 at 100, sold 2 and closed holding 8 (800
     * at cost, 1,600 at price). By default the valuation and the dashboard count the head office alone, 500 and 1,000, and say
     * one closed branch was left out; with include_closed both count 1,300 and 2,600 and branch two is named and flagged
     * closed. Its sale stays in the daily profit and the dashboard's sales either way.
     */
    @Test
    void aClosedBranchIsLeftOutOfStockTotalsUnlessAskedFor() {
        restock(c, t.headOffice(), "5", 100, today);
        restock(c, t.secondBranch(), "10", 100, today);
        assertThat(api.sell(t.secondBranch(), "cash", c, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        TestDatabase.owner()
                .sql("UPDATE branches SET status = 'inactive', closed_at = now() WHERE id = ?")
                .params(t.secondBranch())
                .update();

        JsonNode plain = valuation("");
        assertThat(branchOf(plain.get("branches"), t.secondBranch()))
                .as("%s", plain)
                .isNull();
        for (JsonNode r : plain.get("rows")) {
            assertThat(r.get("branch_id").asString()).isEqualTo(t.headOffice().toString());
        }
        assertThat(plain.get("value_at_cost_minor").asLong()).isEqualTo(500);
        assertThat(plain.get("expected_sales_minor").asLong()).isEqualTo(1_000);
        assertThat(plain.get("closed_branches").asInt()).isEqualTo(1);
        assertThat(plain.get("covers").get("open_only").asBoolean()).isTrue();

        JsonNode all = valuation("?include_closed=true");
        JsonNode two = branchOf(all.get("branches"), t.secondBranch());
        assertThat(two).as("%s", all).isNotNull();
        assertThat(two.get("branch_name").asString()).isEqualTo("Test Branch Two");
        assertThat(two.get("branch_code").asString()).isEqualTo("BR2");
        assertThat(two.get("closed").asBoolean()).isTrue();
        assertThat(two.get("value_at_cost_minor").asLong()).isEqualTo(800);
        assertThat(all.get("value_at_cost_minor").asLong()).isEqualTo(1_300);
        assertThat(all.get("expected_sales_minor").asLong()).isEqualTo(2_600);
        assertThat(all.get("closed_branches").asInt()).isZero();

        // The owner dashboard: the same default for its stock value, and the sale still counted.
        JsonNode dash = dashboard("");
        assertThat(dash.get("stock").get("value_at_cost_minor").asLong()).isEqualTo(500);
        assertThat(dash.get("stock").get("value_at_price_minor").asLong()).isEqualTo(1_000);
        assertThat(dash.get("stock_covers").get("open_only").asBoolean()).isTrue();
        assertThat(dash.get("today").get("sales_minor").asLong()).isEqualTo(400);
        JsonNode shop = branchOf(dash.get("shops"), t.secondBranch());
        assertThat(shop).as("its line stays for the sale").isNotNull();
        assertThat(shop.get("branch_name").asString()).isEqualTo("Test Branch Two");
        assertThat(shop.get("branch_code").asString()).isEqualTo("BR2");
        assertThat(shop.get("closed").asBoolean()).isTrue();
        assertThat(shop.has("stock_at_cost_minor")).isFalse();
        JsonNode dashAll = dashboard("?include_closed=true");
        assertThat(dashAll.get("stock").get("value_at_cost_minor").asLong()).isEqualTo(1_300);
        assertThat(dashAll.get("stock").get("value_at_price_minor").asLong()).isEqualTo(2_600);
        assertThat(branchOf(dashAll.get("shops"), t.secondBranch())
                        .get("stock_at_cost_minor")
                        .asLong())
                .isEqualTo(800);

        ResponseEntity<JsonNode> profit = api.get("/reports/profit/daily?from=" + today + "&to=" + today, ADMIN);
        assertThat(profit.getStatusCode()).as("%s", profit.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode row = branchOf(profit.getBody().get("rows"), t.secondBranch());
        assertThat(row).as("%s", profit.getBody()).isNotNull();
        assertThat(row.get("branch_name").asString()).isEqualTo("Test Branch Two");
        assertThat(row.get("branch_code").asString()).isEqualTo("BR2");
    }

    /**
     * Issue #1582: closed_branches counts closed shops that hold stock, as My stock does. Branch two sold everything and closed;
     * only its inventory account keeps a balance (500, as in the test of a branch with no stock above), so no closed shop with
     * stock was left out. With include_closed its balance still shows.
     */
    @Test
    void aClosedBranchWithNoStockButAnInventoryBalanceIsNotCountedAsLeftOut() {
        restock(c, t.headOffice(), "5", 100, today);
        restock(c, t.secondBranch(), "10", 100, today);
        TestDatabase.owner()
                .sql("UPDATE retail_stock_balances SET avg_cost_minor = 50 WHERE tenant_id = ? AND branch_id = ?")
                .params(t.tenantId(), t.secondBranch())
                .update();
        assertThat(api.sell(t.secondBranch(), "cash", c, "10").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        RetailTestSupport.closeShop(t.secondBranch());

        JsonNode plain = valuation("");
        assertThat(plain.get("closed_branches").asInt()).isZero();
        assertThat(branchOf(plain.get("branches"), t.secondBranch())).isNull();
        JsonNode two = branchOf(valuation("?include_closed=true").get("branches"), t.secondBranch());
        assertThat(two).isNotNull();
        assertThat(two.get("value_at_cost_minor").asLong()).isZero();
        assertThat(two.get("inventory_account_minor").asLong()).isEqualTo(500);
    }

    /**
     * Issue #1582: a past day's stock value is that of the shops open at its end. Branch two holds 10 at 100 since four days ago
     * and closed two days ago: the value three days ago still counts it (1,500 in all), the value of the day it closed and
     * of yesterday does not (500), unless closed shops are asked for.
     */
    @Test
    void aPastDaysValueStillCountsAShopThatClosedLater() {
        restock(c, t.headOffice(), "5", 100, today.minusDays(4));
        restock(c, t.secondBranch(), "10", 100, today.minusDays(4));
        TestDatabase.owner()
                .sql("UPDATE branches SET status = 'inactive',"
                        + " closed_at = (CAST(? AS date) + time '12:00') AT TIME ZONE 'Africa/Kampala' WHERE id = ?")
                .params(today.minusDays(2).toString(), t.secondBranch())
                .update();

        JsonNode open = valuation("?as_of=" + today.minusDays(3));
        assertThat(open.get("value_at_cost_minor").asLong()).isEqualTo(1_500);
        assertThat(open.get("closed_branches").asInt()).isZero();
        assertThat(branchOf(open.get("branches"), t.secondBranch())
                        .get("value_at_cost_minor")
                        .asLong())
                .isEqualTo(1_000);
        for (int daysAgo : List.of(2, 1, 0)) {
            JsonNode closed = valuation("?as_of=" + today.minusDays(daysAgo));
            assertThat(closed.get("value_at_cost_minor").asLong())
                    .as("%s days ago", daysAgo)
                    .isEqualTo(500);
            assertThat(closed.get("closed_branches").asInt()).isEqualTo(1);
        }
        assertThat(valuation("?include_closed=true&as_of=" + today.minusDays(1))
                        .get("value_at_cost_minor")
                        .asLong())
                .isEqualTo(1_500);
    }

    /**
     * Issue #1582: include_closed never goes past the caller's own shops. Branch two closed holding 10; a person kept to the head
     * office who asks for closed shops still gets the head office's 5 alone, and is not told that a closed shop holds stock.
     */
    @Test
    void includeClosedStaysInsideTheCallersOwnShops() {
        restock(c, t.headOffice(), "5", 100, today);
        restock(c, t.secondBranch(), "10", 100, today);
        RetailTestSupport.closeShop(t.secondBranch());
        String hq = t.headOffice().toString();
        String closed = t.secondBranch().toString();

        for (String asked : List.of("", "?include_closed=true")) {
            JsonNode value = as(hq, "/reports/valuation" + asked);
            assertThat(value.get("value_at_cost_minor").asLong()).isEqualTo(500);
            assertThat(value.get("closed_branches").asInt()).isZero();
            JsonNode dash = as(hq, "/reports/dashboard" + asked);
            assertThat(dash.get("stock").get("value_at_cost_minor").asLong()).isEqualTo(500);
            JsonNode byLocation = as(hq, "/reports/stock-by-location" + asked);
            assertThat(byLocation.get("branches")).hasSize(1);
            assertThat(byLocation.get("closed_branches").asInt()).isZero();
            JsonNode item = as(hq, "/stock/items/" + c + asked);
            assertThat(item.get("total_qty").asString()).isEqualTo("5.000");
            assertThat(item.get("closed_branches").asInt()).isZero();
            for (JsonNode answer : List.of(value, dash, byLocation, item)) {
                assertThat(answer.toString()).doesNotContain(closed);
            }
        }
        // Kept to the closed shop: nothing by default, never the other shop's; its own stock when asked for.
        JsonNode mine = as(closed, "/reports/valuation");
        assertThat(mine.get("rows")).isEmpty();
        assertThat(mine.get("closed_branches").asInt()).isEqualTo(1);
        assertThat(as(closed, "/reports/valuation?include_closed=true")
                        .get("value_at_cost_minor")
                        .asLong())
                .isEqualTo(1_000);
    }

    JsonNode as(String branch, String path) {
        ResponseEntity<JsonNode> r =
                api.call(org.springframework.http.HttpMethod.GET, path, null, ADMIN, branch, Map.of());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static JsonNode branchOf(JsonNode lines, UUID branch) {
        for (JsonNode b : lines) {
            if (b.get("branch_id").asString().equals(branch.toString())) {
                return b;
            }
        }
        return null;
    }

    JsonNode dashboard(String query) {
        ResponseEntity<JsonNode> r = api.get("/reports/dashboard" + query, ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    JsonNode valuation(String query) {
        ResponseEntity<JsonNode> r = api.get("/reports/valuation" + query, ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    void restock(UUID product, UUID branch, String qty, long cost, LocalDate on) {
        Map<String, Object> line = Map.of(
                "product_id",
                product,
                "cost_minor",
                cost,
                "qty_by_branch",
                List.of(Map.of("branch_id", branch, "qty", qty)));
        ResponseEntity<JsonNode> r = api.postKeyed(
                "/purchases",
                Map.of("purchased_on", on.toString(), "payment_method", "cash", "lines", List.of(line)),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }
}
