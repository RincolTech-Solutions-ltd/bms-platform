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
     * Review of #1583, point 1: the same shops as above. Item C sold 2 today, all at branch two, which then closed; the head
     * office still holds 5. Sales analysis counts that sale as sold, so C is neither in "No sales at all in this range" nor a
     * slow mover, though only the head office's stock is counted. A second item held only at the head office and never sold
     * is in both lists with its 3 at the head office.
     */
    @Test
    void aClosedShopsSaleStillCountsAsSoldInSalesAnalysis() {
        UUID quiet = api.product("VAL-Q", 100, 200);
        restock(c, t.headOffice(), "5", 100, today);
        restock(quiet, t.headOffice(), "3", 100, today);
        restock(c, t.secondBranch(), "10", 100, today);
        assertThat(api.sell(t.secondBranch(), "cash", c, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        TestDatabase.owner()
                .sql("UPDATE branches SET status = 'inactive', closed_at = now() WHERE id = ?")
                .params(t.secondBranch())
                .update();

        ResponseEntity<JsonNode> r =
                api.get("/reports/sales-analysis?from=" + today + "&to=" + today + "&slow_days=7", ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode a = r.getBody();
        assertThat(codes(a.get("no_sales"))).as("%s", a).containsExactly("VAL-Q");
        assertThat(a.get("no_sales_total").asInt()).isEqualTo(1);
        assertThat(a.get("no_sales").get(0).get("qty_on_hand").asString()).isEqualTo("3.000");
        assertThat(codes(a.get("slow_movers"))).as("%s", a).containsExactly("VAL-Q");
        assertThat(a.get("slow_movers_total").asInt()).isEqualTo(1);
    }

    /**
     * Review of #1583, point 2: What my stock is worth. Item C sells at 200. The head office bought 5 and sold 1 (400 a sale
     * of 2 is at branch two, which bought 10 and then closed). The stock counted is the head office's 4, 800 at price, so
     * stock_covers says the open shops while covers still counts both. The days of stock are worked from the open shops'
     * sales alone: 800 times 30 over 200 is 120.0 (with branch two's 400 too it would read 40.0). Branch two keeps its card
     * for its sale, named and flagged closed, with no days of stock.
     */
    @Test
    void stockWorthCountsOpenShopsStockAndSaysSo() {
        restock(c, t.headOffice(), "5", 100, today);
        restock(c, t.secondBranch(), "10", 100, today);
        assertThat(api.sell(t.headOffice(), "cash", c, "1").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(api.sell(t.secondBranch(), "cash", c, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        TestDatabase.owner()
                .sql("UPDATE branches SET status = 'inactive', closed_at = now() WHERE id = ?")
                .params(t.secondBranch())
                .update();

        ResponseEntity<JsonNode> r =
                api.get("/reports/business-evaluation?from=" + today + "&to=" + today + "&detail=false", ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode e = r.getBody();
        assertThat(e.get("stock_covers").get("open_only").asBoolean())
                .as("%s", e)
                .isTrue();
        assertThat(e.get("covers").has("open_only")
                        && e.get("covers").get("open_only").asBoolean())
                .isFalse();
        JsonNode total = e.get("total");
        assertThat(total.get("stock").get("at_price_minor").asLong()).isEqualTo(800);
        assertThat(total.get("period").get("sales_minor").asLong()).isEqualTo(600);
        assertThat(total.get("run_rate").get("days_of_stock").asString()).isEqualTo("120.0");
        JsonNode two = branchOf(e.get("branches"), t.secondBranch());
        assertThat(two).as("%s", e).isNotNull();
        assertThat(two.get("branch_name").asString()).isEqualTo("Test Branch Two");
        assertThat(two.get("closed").asBoolean()).isTrue();
        assertThat(two.get("stock").get("at_price_minor").asLong()).isZero();
        assertThat(two.get("run_rate").has("days_of_stock")
                        && !two.get("run_rate").get("days_of_stock").isNull())
                .isFalse();
    }

    static java.util.List<String> codes(JsonNode items) {
        java.util.List<String> codes = new java.util.ArrayList<>();
        items.forEach(i -> codes.add(i.get("code").asString()));
        return codes;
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
